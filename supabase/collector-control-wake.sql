-- Apply after collector-control-restart.sql. No process, order or report
-- is touched by this migration. Known definitions only, including replay.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
do $guard$
declare item record; proc pg_proc%rowtype;
begin
 for item in select * from (values
  ('public.collector_control_overview()','42e702c5c3264b0640a840a795ffedcf','e355f58aa182a0d3349b9dd9e8f8c11e'),
  ('public.collector_control_revoke(uuid,uuid)','f8197e9454574d14c284ed11eaf2cf96','8982d2ec72fb1c2fa92092b87c6b5cb9'),
  ('public.collector_control_set_desired(uuid,uuid,text,text,bigint)','02c6433afd7d9793f2259d22182a76e2','9d883b1fbdd8fdcb55b8847cc942f500'),
  ('public.collector_control_poll(uuid,text,text,jsonb)','1e38349c1ecb7a8ebc3ad8923876ec2a','00d68625d14e001cb720fb732be16dba'),
  ('public.collector_control_request_restart(uuid,uuid,text,bigint,text)','89cde6972f531a1ebd5ab100598b4d67','89cde6972f531a1ebd5ab100598b4d67'),
  ('public.collector_control_set_policy(uuid,uuid,text,bigint,jsonb)','f2ffed59deddc15f90f545c44a765800','e9760461db88869ca0b7e21fbf9cea69'),
  ('public.collector_control_request_wake(uuid,uuid,text,bigint,text)',null,'2b4909702bd62db59f50a9c2f783c2a0')
 ) as known(signature,baseline,upgraded)
 loop
  select * into proc from pg_proc where oid=to_regprocedure(item.signature);
  if not found and item.baseline is null then continue;end if;
  if not found or proc.prosecdef or proc.proconfig is distinct from array['search_path=""']
    or (md5(proc.prosrc) is distinct from item.baseline and md5(proc.prosrc)<>item.upgraded)
    or has_function_privilege('anon',proc.oid,'EXECUTE')
    or has_function_privilege('authenticated',proc.oid,'EXECUTE')
    or not has_function_privilege('service_role',proc.oid,'EXECUTE')
  then raise exception 'collector_control_baseline_drift %',item.signature;end if;
 end loop;
 if not exists (select 1 from pg_constraint where conrelid='private.collector_control_audit'::regclass
   and conname='collector_control_audit_action_check' and pg_get_constraintdef(oid) in (
    $policy$CHECK ((action = ANY (ARRAY['pairing_created'::text, 'paired'::text, 'revoked'::text, 'running'::text, 'stopped'::text, 'restart'::text, 'policy'::text])))$policy$,
    $wake$CHECK ((action = ANY (ARRAY['pairing_created'::text, 'paired'::text, 'revoked'::text, 'running'::text, 'stopped'::text, 'restart'::text, 'policy'::text, 'wake'::text])))$wake$))
 then raise exception 'collector_control_audit_constraint_drift';end if;
end $guard$;

alter table private.collector_control_tasks
 add column if not exists wake_instance text check (wake_instance ~ '^[a-f0-9]{32}$'),
 add column if not exists wake_until timestamptz,
 add column if not exists wake_revision bigint check (wake_revision between 0 and 9007199254740991);
alter table private.collector_control_audit
 drop constraint if exists collector_control_audit_action_check,
 add constraint collector_control_audit_action_check
 check (action in ('pairing_created','paired','revoked','running','stopped','restart','policy','wake'));

create or replace function public.collector_control_overview()
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('ok',true,'devices',coalesce(jsonb_agg(jsonb_build_object(
  'id',d.id,'name',d.name,'lastSeenAt',d.last_seen_at,'revokedAt',d.revoked_at,'agentVersion',d.agent_version,
  'tasks',coalesce((select jsonb_agg(jsonb_build_object('id',t.task_id,'label',t.label,'desiredState',t.desired_state,
   'revision',t.revision,'observedState',t.observed_state,'pid',t.pid,'updatedAt',t.updated_at,'detailCode',t.detail_code,
   'policy',t.policy,'policyRevision',t.policy_revision,'policyApplied',t.policy_applied,
   'wakeInstance',case when d.revoked_at is null and d.last_seen_at between statement_timestamp()-interval '90 seconds' and statement_timestamp()
     and t.available and t.desired_state='stopped' and t.observed_state='stopped' and t.pid is null
     and t.detail_code='external_running' and t.wake_revision is null then t.wake_instance end,
   'wakePending',coalesce(d.revoked_at is null and d.last_seen_at between statement_timestamp()-interval '90 seconds' and statement_timestamp()
     and t.wake_revision=t.revision and t.wake_until>statement_timestamp(),false),
   'restartInstance',case when d.revoked_at is null then t.restart_instance end,
   'restartPending',coalesce(d.revoked_at is null and d.last_seen_at between statement_timestamp()-interval '90 seconds' and statement_timestamp()
     and t.available and t.desired_state='running' and t.restart_instance is not null and t.restart_until>statement_timestamp(),false)) order by t.label,t.task_id)
   from private.collector_control_tasks t where t.device_id=d.id),'[]'::jsonb)) order by d.name,d.id),'[]'::jsonb))
 from (select * from private.collector_control_devices order by (revoked_at is null) desc,created_at desc limit 200) d;
$$;

create or replace function public.collector_control_revoke(p_actor uuid,p_device_id uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare device private.collector_control_devices%rowtype;
begin
 if p_actor is null or p_device_id is null then return jsonb_build_object('ok',false,'code','invalid_request');end if;
 select * into device from private.collector_control_devices where id=p_device_id for update;
 if not found then return jsonb_build_object('ok',false,'code','device_not_found');end if;
 if device.revoked_at is null then
  update private.collector_control_devices set revoked_at=clock_timestamp() where id=p_device_id;
  update private.collector_control_tasks set restart_instance=null,restart_until=null,wake_instance=null,wake_until=null,wake_revision=null
   where device_id=p_device_id and (restart_instance is not null or restart_until is not null or wake_instance is not null);
  perform private.collector_control_audit_event(p_actor,p_device_id,null,'revoked');
 end if;
 -- Desired states are retained as history. This does not claim local processes stopped.
 return jsonb_build_object('ok',true);
end;$$;

create or replace function public.collector_control_set_desired(p_actor uuid,p_device_id uuid,p_task_id text,p_desired_state text,p_expected_revision bigint)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare device private.collector_control_devices%rowtype; task private.collector_control_tasks%rowtype;
begin
 if p_actor is null or p_device_id is null or p_task_id is null or p_task_id !~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$' or p_desired_state is null or p_desired_state not in ('running','stopped') or p_expected_revision is null or p_expected_revision<0 or p_expected_revision>9007199254740991 then return jsonb_build_object('ok',false,'code','invalid_request');end if;
 -- Same lock order as poll/revoke prevents an instruction racing past revocation.
 select * into device from private.collector_control_devices where id=p_device_id for update;
 if not found then return jsonb_build_object('ok',false,'code','device_not_found');end if;
 if device.revoked_at is not null then return jsonb_build_object('ok',false,'code','device_revoked');end if;
 select * into task from private.collector_control_tasks where device_id=p_device_id and task_id=p_task_id for update;
 if not found then return jsonb_build_object('ok',false,'code','task_not_found');end if;
 if not task.available or task.observed_state='external_running' or task.detail_code in ('external_running','low_disk') then return jsonb_build_object('ok',false,'code','task_unavailable');end if;
 if task.revision<>p_expected_revision or task.revision>=9007199254740991 then return jsonb_build_object('ok',false,'code','revision_conflict');end if;
 -- An unchanged request at the current revision adds neither a revision nor audit.
 if task.desired_state=p_desired_state then return jsonb_build_object('ok',true,'revision',task.revision);end if;
 update private.collector_control_tasks set desired_state=p_desired_state,restart_until=null,revision=revision+1,requested_by=p_actor where device_id=p_device_id and task_id=p_task_id returning revision into task.revision;
 perform private.collector_control_audit_event(p_actor,p_device_id,p_task_id,p_desired_state,task.revision);
 return jsonb_build_object('ok',true,'revision',task.revision);
end;$$;

create or replace function public.collector_control_set_policy(
 p_actor uuid,p_device_id uuid,p_task_id text,p_expected_revision bigint,p_policy jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
 device private.collector_control_devices%rowtype;
 task private.collector_control_tasks%rowtype;
begin
 if p_actor is null or p_device_id is null or p_task_id is null or p_task_id !~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'
   or p_expected_revision is null or p_expected_revision not between 0 and 9007199254740991
   or jsonb_typeof(p_policy) is distinct from 'object'
 then return jsonb_build_object('ok',false,'code','invalid_request');end if;
 if p_policy-array['autoLogin','intervalSeconds','notifyGroup']<>'{}'::jsonb
    or not p_policy ?& array['autoLogin','intervalSeconds','notifyGroup']
    or jsonb_typeof(p_policy->'autoLogin') not in ('boolean','null')
    or (p_policy->>'intervalSeconds' is not null and
       (jsonb_typeof(p_policy->'intervalSeconds')<>'number' or p_policy->>'intervalSeconds' !~ '^[0-9]{2,5}$'))
    or (p_policy->>'notifyGroup' is not null and
       (jsonb_typeof(p_policy->'notifyGroup')<>'string' or p_policy->>'notifyGroup' !~ '^[A-Za-z0-9_-]{1,48}$'
        or p_policy->>'notifyGroup' ~ '^-?[0-9]+$'))
 then return jsonb_build_object('ok',false,'code','invalid_request');end if;
 if (p_policy->>'intervalSeconds')::integer not between 60 and 86400
 then return jsonb_build_object('ok',false,'code','invalid_request');end if;
 select * into device from private.collector_control_devices where id=p_device_id for update;
 if not found then return jsonb_build_object('ok',false,'code','device_not_found');end if;
 if device.revoked_at is not null then return jsonb_build_object('ok',false,'code','device_revoked');end if;
 select * into task from private.collector_control_tasks where device_id=p_device_id and task_id=p_task_id for update;
 if not found then return jsonb_build_object('ok',false,'code','task_not_found');end if;
 if not task.available then return jsonb_build_object('ok',false,'code','task_unavailable');end if;
 if task.revision<>p_expected_revision or task.revision>=9007199254740990 or task.restart_until>clock_timestamp() or task.wake_until>clock_timestamp()
 then return jsonb_build_object('ok',false,'code','revision_conflict');end if;
 if task.policy is distinct from p_policy then
  update private.collector_control_tasks set policy=p_policy,policy_revision=policy_revision+1,revision=revision+1,requested_by=p_actor
   where device_id=p_device_id and task_id=p_task_id returning * into task;
  perform private.collector_control_audit_event(p_actor,p_device_id,p_task_id,'policy',task.revision);
 end if;
 return jsonb_build_object('ok',true,'revision',task.revision,'policyRevision',task.policy_revision);
end;$$;

create or replace function public.collector_control_request_wake(
 p_actor uuid,p_device_id uuid,p_task_id text,p_expected_revision bigint,p_wake_instance text)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
 device private.collector_control_devices%rowtype;
 task private.collector_control_tasks%rowtype;
 stamp timestamptz;
begin
 if p_actor is null or p_device_id is null or p_task_id is null or p_task_id !~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$'
   or p_expected_revision is null or p_expected_revision not between 0 and 9007199254740991
   or p_wake_instance is null or p_wake_instance !~ '^[a-f0-9]{32}$'
 then return jsonb_build_object('ok',false,'code','invalid_request');end if;
 select * into device from private.collector_control_devices where id=p_device_id for update;
 if not found then return jsonb_build_object('ok',false,'code','device_not_found');end if;
 if device.revoked_at is not null then return jsonb_build_object('ok',false,'code','device_revoked');end if;
 select * into task from private.collector_control_tasks where device_id=p_device_id and task_id=p_task_id for update;
 if not found then return jsonb_build_object('ok',false,'code','task_not_found');end if;
 stamp:=clock_timestamp();
 if task.revision<>p_expected_revision or task.revision>=9007199254740990 or task.wake_revision is not null
 then return jsonb_build_object('ok',false,'code','revision_conflict');end if;
 if device.last_seen_at is null or device.last_seen_at not between stamp-interval '90 seconds' and stamp
   or not task.available or task.desired_state<>'stopped' or task.observed_state<>'stopped'
   or task.pid is not null or task.detail_code<>'external_running' or task.wake_instance is distinct from p_wake_instance
 then return jsonb_build_object('ok',false,'code','task_unavailable');end if;
 update private.collector_control_tasks set wake_until=stamp+interval '90 seconds',wake_revision=revision+1,
  revision=revision+1,requested_by=p_actor
  where device_id=p_device_id and task_id=p_task_id returning revision into task.revision;
 perform private.collector_control_audit_event(p_actor,p_device_id,p_task_id,'wake',task.revision);
 return jsonb_build_object('ok',true,'revision',task.revision);
end;$$;

create or replace function public.collector_control_poll(p_device_id uuid,p_token_hash text,p_agent_version text,p_tasks jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare device private.collector_control_devices%rowtype; item jsonb; ids text[]:='{}'; result jsonb; stamp timestamptz;
 supports_wake boolean:=p_agent_version ~ '^(1[.]2[.][1-9][0-9]*|1[.]([3-9]|[1-9][0-9]+)[.][0-9]+|([2-9]|[1-9][0-9]+)[.][0-9]+[.][0-9]+)([-+].*)?$';
 supports_policy boolean:=p_agent_version ~ '^([2-9]|[1-9][0-9]+|1[.]([2-9]|[1-9][0-9]+))[.]';
begin
 if p_device_id is null or p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then return jsonb_build_object('ok',false,'code','device_denied');end if;
 select * into device from private.collector_control_devices where id=p_device_id for update;
 if not found or device.token_hash<>p_token_hash or device.revoked_at is not null then return jsonb_build_object('ok',false,'code','device_denied');end if;
 if p_agent_version is null or p_agent_version !~ '^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,39}$' or jsonb_typeof(p_tasks) is distinct from 'array' then return jsonb_build_object('ok',false,'code','invalid_request');end if;
 if jsonb_array_length(p_tasks)>100 or octet_length(p_tasks::text)>65536 then return jsonb_build_object('ok',false,'code','invalid_request');end if;
 for item in select value from jsonb_array_elements(p_tasks) loop
  if jsonb_typeof(item) is distinct from 'object' then return jsonb_build_object('ok',false,'code','invalid_request');end if;
  if item-array['id','label','observedState','pid','detailCode','restartInstance','policyApplied','wakeInstance']<>'{}'::jsonb or not item ?& array['id','label','observedState','pid','detailCode']
   or jsonb_typeof(item->'id') is distinct from 'string' or item->>'id' !~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$' or item->>'id'=any(ids)
   or jsonb_typeof(item->'label') is distinct from 'string' or length(btrim(item->>'label')) not between 1 and 80 or item->>'label' ~ '[[:cntrl:]]'
   or jsonb_typeof(item->'observedState') is distinct from 'string' or item->>'observedState' not in ('stopped','starting','running','stopping','failed','blocked','external_running')
   or jsonb_typeof(item->'detailCode') is distinct from 'string' or item->>'detailCode' not in ('ok','starting','stopped','stop_requested','spawn_failed','exited','restart_backoff','restart_limit','stop_timeout','local_lock','external_running','low_disk','unavailable','config_invalid','manager_restarted','orphaned_process','auth_unavailable','network_unavailable')
   or (item->>'detailCode'='low_disk' and item->>'observedState'<>'blocked')
   or (item ? 'policyApplied' and (not supports_policy
       or jsonb_typeof(item->'policyApplied') is distinct from 'number' or item->>'policyApplied' !~ '^[0-9]{1,16}$'))
   or (item ? 'wakeInstance' and (not supports_wake
       or jsonb_typeof(item->'wakeInstance') is distinct from 'string' or item->>'wakeInstance' !~ '^[a-f0-9]{32}$'
       or item->>'observedState'<>'stopped' or item->>'detailCode'<>'external_running' or jsonb_typeof(item->'pid') is distinct from 'null'))
   or (item ? 'restartInstance' and (
       jsonb_typeof(item->'restartInstance') is distinct from 'string' or item->>'restartInstance' !~ '^[a-f0-9]{32}$'
       or item->>'observedState'<>'running' or item->>'detailCode'<>'ok' or jsonb_typeof(item->'pid') is distinct from 'number'))
   or (jsonb_typeof(item->'pid') is distinct from 'null' and (jsonb_typeof(item->'pid') is distinct from 'number' or item->>'pid' !~ '^[1-9][0-9]{0,9}$'))
  then return jsonb_build_object('ok',false,'code','invalid_request');end if;
  if item->>'pid' is not null and (item->>'pid')::bigint>2147483647 then return jsonb_build_object('ok',false,'code','invalid_request');end if;
  if item ? 'policyApplied' and (item->>'policyApplied')::bigint>coalesce(
    (select policy_revision from private.collector_control_tasks where device_id=p_device_id and task_id=item->>'id'),0)
  then return jsonb_build_object('ok',false,'code','invalid_request');end if;
  ids:=array_append(ids,item->>'id');
 end loop;
 stamp:=clock_timestamp();
 if device.last_seen_at>stamp-interval '5 seconds' then return jsonb_build_object('ok',false,'code','poll_too_soon');end if;
 update private.collector_control_devices set last_seen_at=stamp,agent_version=p_agent_version where id=p_device_id;
 -- An absent task cannot keep a latent start instruction that fires on re-add.
 update private.collector_control_tasks set available=false,observed_state='blocked',detail_code='unavailable',pid=null,restart_instance=null,restart_until=null,policy_applied=null,
  wake_instance=null,wake_until=null,wake_revision=null,
  desired_state='stopped',revision=revision+case when desired_state='running' then 1 else 0 end,updated_at=stamp
  where device_id=p_device_id and available and not task_id=any(ids);
 for item in select value from jsonb_array_elements(p_tasks) loop
  insert into private.collector_control_tasks as t(device_id,task_id,label,observed_state,pid,detail_code,updated_at,restart_instance,wake_instance)
   values(p_device_id,item->>'id',item->>'label',item->>'observedState',(item->>'pid')::integer,item->>'detailCode',stamp,item->>'restartInstance',item->>'wakeInstance')
   on conflict(device_id,task_id) do update set label=excluded.label,observed_state=excluded.observed_state,
    pid=excluded.pid,detail_code=excluded.detail_code,available=true,updated_at=excluded.updated_at,
    wake_instance=excluded.wake_instance,wake_until=null,
    wake_revision=case when t.wake_instance=excluded.wake_instance then t.wake_revision end,
    restart_instance=excluded.restart_instance,restart_until=null
   where (t.label,t.observed_state,t.pid,t.detail_code,t.available,t.restart_instance,t.wake_instance)
    is distinct from (excluded.label,excluded.observed_state,excluded.pid,excluded.detail_code,true,excluded.restart_instance,excluded.wake_instance)
    or (t.restart_until is not null and (t.restart_until<=stamp or device.last_seen_at<stamp-interval '90 seconds'));
 end loop;
 -- A policy receipt alone must never cancel a pending instance-bound restart.
 -- Devices may acknowledge an earlier version during an in-flight change.
 update private.collector_control_tasks t set policy_applied=(r.report->>'policyApplied')::bigint
  from jsonb_array_elements(p_tasks) r(report)
  where t.device_id=p_device_id and t.task_id=r.report->>'id'
   and t.policy_applied is distinct from (r.report->>'policyApplied')::bigint;
 -- Retain up to 100 unavailable entries in addition to the current <=100 tasks.
 delete from private.collector_control_tasks where device_id=p_device_id and task_id in
  (select task_id from private.collector_control_tasks where device_id=p_device_id and not available order by updated_at desc,task_id offset 100);
 -- Never return a new key on a legacy poll. A repeated poll before expiry
 -- may redeliver only the same version and instance after a lost response.
 select coalesce(jsonb_agg(jsonb_build_object('id',task_id,'desiredState',desired_state,'revision',revision)
   || case when supports_policy then jsonb_build_object('policy',policy,'policyRevision',policy_revision) else '{}'::jsonb end
   || case when supports_wake and desired_state='stopped' and observed_state='stopped' and detail_code='external_running'
      and pid is null and wake_instance is not null and wake_revision=revision and wake_until>clock_timestamp()
      and device.last_seen_at between stamp-interval '90 seconds' and stamp
      then jsonb_build_object('wakeInstance',wake_instance) else '{}'::jsonb end
   || case when desired_state='running' and restart_until>clock_timestamp() and restart_instance is not null
      then jsonb_build_object('restartInstance',restart_instance) else '{}'::jsonb end order by task_id),'[]'::jsonb)
  into result from private.collector_control_tasks where device_id=p_device_id and available and task_id=any(ids);
 -- Consume in this locked transaction even if the response is lost. Keep
 -- wake_revision to prevent a second request for the same observed absence.
 update private.collector_control_tasks set wake_until=null where device_id=p_device_id and wake_until is not null;
 return jsonb_build_object('ok',true,'tasks',result);
end;$$;

revoke all on function public.collector_control_request_wake(uuid,uuid,text,bigint,text) from public,anon,authenticated;
grant execute on function public.collector_control_request_wake(uuid,uuid,text,bigint,text) to service_role;
notify pgrst,'reload schema';
commit;
