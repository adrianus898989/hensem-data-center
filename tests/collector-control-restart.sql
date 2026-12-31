-- Run with psql -X -v ON_ERROR_STOP=1 on a disposable, empty test database
-- after installing collector-control.sql or its upgrade. No collectors involved.
begin;
set local plpgsql.check_asserts=on;
do $acl$
declare rpc regprocedure:='public.collector_control_request_restart(uuid,uuid,text,bigint,text)'::regprocedure;
begin
 assert not has_function_privilege('anon',rpc,'execute');
 assert not has_function_privilege('authenticated',rpc,'execute');
 assert has_function_privilege('service_role',rpc,'execute');
 assert (select not prosecdef and proconfig=array['search_path=""'] from pg_proc where oid=rpc);
 assert not has_table_privilege('authenticated','private.collector_control_tasks','update');
 assert not has_table_privilege('anon','private.collector_control_tasks','select');
end $acl$;
set local role service_role;
do $test$
declare
 human constant uuid:=gen_random_uuid();
 dev constant uuid:=gen_random_uuid();
 agent constant text:=repeat('a',64);
 first_instance constant text:=repeat('b',32);
 other_instance constant text:=repeat('c',32);
 a constant jsonb:=jsonb_build_object('id','a','label','Demo A','pid',42,'detailCode','ok','observedState','running','restartInstance',first_instance);
 legacy constant jsonb:='{"id":"b","label":"Demo B","pid":null,"detailCode":"stopped","observedState":"stopped"}';
 both_tasks constant jsonb:=jsonb_build_array(a,legacy);
 response jsonb;
 overview jsonb;
 t_before jsonb;
 other_before jsonb;
 requested jsonb;
 rev bigint;
 example jsonb;
 i int;
begin
 assert not exists(select 1 from private.collector_control_devices), 'Empty test cluster required';
 insert into private.collector_control_devices(id,name,token_hash,agent_version,created_by) values(dev,'Test',agent,'test',human);
 assert public.collector_control_poll(dev,repeat('f',64),'test',both_tasks)->>'code'='device_denied';
 for example in select value from jsonb_array_elements(jsonb_build_array(
  '{"restartInstance":null}'::jsonb, '{"restartInstance":1}'::jsonb, '{"restartInstance":""}'::jsonb,
  jsonb_build_object('restartInstance',upper(first_instance)), jsonb_build_object('restartInstance',first_instance||'0'),
  '{"observedState":"external_running"}'::jsonb,'{"observedState":"stopped"}'::jsonb,
  '{"pid":null}'::jsonb,'{"pid":0}'::jsonb,'{"detailCode":"stop_timeout"}'::jsonb,'{"command":"not_allowed"}'::jsonb))
 loop
  assert public.collector_control_poll(dev,agent,'test',jsonb_build_array(a||example))->>'code'='invalid_request';
 end loop;
 assert not exists(select 1 from private.collector_control_tasks);
 response:=public.collector_control_poll(dev,agent,'test',both_tasks);
 assert response='{"ok":true,"tasks":[{"id":"a","desiredState":"stopped","revision":0},{"id":"b","desiredState":"stopped","revision":0}]}'::jsonb;
 assert public.collector_control_request_restart(human,dev,'a',0,first_instance)->>'code'='task_unavailable';
 assert public.collector_control_set_desired(human,dev,'a','running',0)->>'revision'='1';
 assert public.collector_control_request_restart(human,dev,'a',1,first_instance||'x')->>'code'='invalid_request';
 assert public.collector_control_request_restart(human,dev,'a',1,null)->>'code'='invalid_request';
 assert public.collector_control_request_restart(null,dev,'a',1,first_instance)->>'code'='invalid_request';
 assert public.collector_control_request_restart(human,dev,'missing',1,first_instance)->>'code'='task_not_found';
 assert public.collector_control_request_restart(human,gen_random_uuid(),'a',1,first_instance)->>'code'='device_not_found';
 assert public.collector_control_request_restart(human,dev,'a',1,other_instance)->>'code'='task_unavailable';
 update private.collector_control_devices set last_seen_at=clock_timestamp()-interval '91 seconds' where id=dev;
 assert public.collector_control_request_restart(human,dev,'a',1,first_instance)->>'code'='task_unavailable';
 perform public.collector_control_poll(dev,agent,'test',both_tasks);
 select to_jsonb(t) into other_before from private.collector_control_tasks t where device_id=dev and task_id='b';
 assert public.collector_control_request_restart(human,dev,'a',1,first_instance)='{"ok":true,"revision":2}'::jsonb;
 assert public.collector_control_request_restart(human,dev,'a',1,first_instance)->>'code'='revision_conflict';
 assert public.collector_control_request_restart(human,dev,'a',2,first_instance)->>'code'='revision_conflict';
 assert (select count(*)=1 from private.collector_control_audit where actor_id=human and device_id=dev and task_id='a' and action='restart' and revision=2);
 -- statement_timestamp() predates this DO block. Use an earlier heartbeat
 -- to model a separate overview call for the pending flag.
 update private.collector_control_devices set last_seen_at=statement_timestamp()-interval '6 seconds' where id=dev;
 overview:=public.collector_control_overview()#>'{devices,0,tasks}';
 assert overview->0->>'restartInstance'=first_instance and overview->0->>'restartPending'='true';
 assert overview->1->'restartInstance'='null'::jsonb and overview->1->>'restartPending'='false';
 select to_jsonb(t) into t_before from private.collector_control_tasks t where device_id=dev and task_id='a';
 requested:=jsonb_build_object('id','a','desiredState','running','revision',2,'restartInstance',first_instance);
 for i in 1..2 loop
  response:=public.collector_control_poll(dev,agent,'test',both_tasks);
  assert response->'tasks'->0=requested;
  assert response->'tasks'->1='{"id":"b","desiredState":"stopped","revision":0}'::jsonb;
  assert (select to_jsonb(t)=t_before from private.collector_control_tasks t where device_id=dev and task_id='a');
  assert (select to_jsonb(t)=other_before from private.collector_control_tasks t where device_id=dev and task_id='b');
  update private.collector_control_devices set last_seen_at=clock_timestamp()-interval '6 seconds' where id=dev;
 end loop;
 -- Removal of opt-in, changed instance, changed PID and stop confirmations each
 -- irreversibly cancel pending work, even if the same identity reappears.
 rev:=2;
 for example in select value from jsonb_array_elements(jsonb_build_array(
   a-'restartInstance',a||jsonb_build_object('restartInstance',other_instance),
   a||'{"pid":43}'::jsonb,(a-'restartInstance')||'{"observedState":"stopping","detailCode":"stop_requested"}'::jsonb,
   (a-'restartInstance')||'{"observedState":"stopped","pid":null,"detailCode":"stopped"}'::jsonb))
 loop
  response:=public.collector_control_poll(dev,agent,'test',jsonb_build_array(example,legacy));
  assert response->'tasks'->0=jsonb_build_object('id','a','revision',rev,'desiredState','running');
  assert (select restart_until is null from private.collector_control_tasks where device_id=dev and task_id='a');
  update private.collector_control_devices set last_seen_at=clock_timestamp()-interval '6 seconds' where id=dev;
  response:=public.collector_control_poll(dev,agent,'test',both_tasks);
  assert response->'tasks'->0=requested-'restartInstance'||jsonb_build_object('revision',rev);
  rev:=rev+1;
  assert public.collector_control_request_restart(human,dev,'a',rev-1,first_instance)->>'revision'=rev::text;
  update private.collector_control_devices set last_seen_at=clock_timestamp()-interval '6 seconds' where id=dev;
 end loop;
 -- Explicit cancellation, elapsed time, offline gap and omitted task.
 assert public.collector_control_set_desired(human,dev,'a','stopped',rev)->>'revision'=(rev+1)::text;
 assert public.collector_control_set_desired(human,dev,'a','running',rev+1)->>'revision'=(rev+2)::text;
 response:=public.collector_control_poll(dev,agent,'test',both_tasks);
 assert response->'tasks'->0=jsonb_build_object('id','a','revision',rev+2,'desiredState','running');
 rev:=rev+2;
 for i in 1..3 loop
  assert public.collector_control_request_restart(human,dev,'a',rev,first_instance)->>'revision'=(rev+1)::text;
  rev:=rev+1;
  update private.collector_control_devices set last_seen_at=statement_timestamp()-case when i=2 then interval '91 seconds' else interval '6 seconds' end where id=dev;
  if i=1 then
   update private.collector_control_tasks set restart_until=statement_timestamp()-interval '1 second' where device_id=dev and task_id='a';
  end if;
  if i<>3 then
   assert public.collector_control_overview()#>>'{devices,0,tasks,0,restartPending}'='false';
   response:=public.collector_control_poll(dev,agent,'test',both_tasks);
   assert response->'tasks'->0=jsonb_build_object('id','a','revision',rev,'desiredState','running');
  else
   response:=public.collector_control_poll(dev,agent,'test',jsonb_build_array(legacy));
   assert response->'tasks'='[{"id":"b","desiredState":"stopped","revision":0}]'::jsonb;
   rev:=rev+1;
   assert public.collector_control_request_restart(human,dev,'a',rev,first_instance)->>'code'='task_unavailable';
   update private.collector_control_devices set last_seen_at=clock_timestamp()-interval '6 seconds' where id=dev;
   response:=public.collector_control_poll(dev,agent,'test',both_tasks);
   assert response->'tasks'->0=jsonb_build_object('id','a','revision',rev,'desiredState','stopped');
  end if;
  assert (select restart_until is null from private.collector_control_tasks where device_id=dev and task_id='a');
 end loop;
 assert public.collector_control_set_desired(human,dev,'a','running',rev)->>'revision'=(rev+1)::text;
 assert public.collector_control_request_restart(human,dev,'a',rev+1,first_instance)->>'revision'=(rev+2)::text;
 assert public.collector_control_revoke(human,dev)->>'ok'='true';
 assert public.collector_control_request_restart(human,dev,'a',rev+2,first_instance)->>'code'='device_revoked';
 assert public.collector_control_poll(dev,agent,'test',both_tasks)->>'code'='device_denied';
 assert (select restart_until is null and restart_instance is null from private.collector_control_tasks where device_id=dev and task_id='a');
 assert (select to_jsonb(t)=other_before from private.collector_control_tasks t where device_id=dev and task_id='b');
end $test$;
rollback;
select 'collector-control restart SQL tests passed';
