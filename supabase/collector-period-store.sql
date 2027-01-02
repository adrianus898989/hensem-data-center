-- Apply explicitly after collector-control.sql and dashboard scope helpers.
-- No device, task, human ACL or sender is enabled here. No changes to business tables.
begin;
set local lock_timeout='2s';
set local statement_timeout='30s';

-- Explicit, independent gates. Neither Edge configuration nor a paired
-- device alone opens this feature. No HTTP setter or default activation.
create table if not exists private.collector_period_release (
 singleton boolean primary key default true check(singleton),
 read_enabled boolean not null default false,
 ingest_enabled boolean not null default false
);
alter table private.collector_period_release enable row level security;
revoke all on private.collector_period_release from public,anon,authenticated,service_role;
insert into private.collector_period_release(singleton) values(true) on conflict do nothing;

-- A registered collector is not implicitly trusted for every merchant it names.
create table if not exists private.collector_period_routes (
 task_id text not null check (task_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
 platform text not null check (platform ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
 business text not null check (business ~ '^[a-z][a-z0-9_]{0,47}$'),
 device_id uuid not null,
 country text not null,
 zone text not null check (zone ~ '^[A-Za-z][A-Za-z0-9_+/-]{0,79}$'),
 groups_allowed text[] not null default '{}' check(cardinality(groups_allowed)<=64),
 allow_ungrouped boolean not null default false,
 enabled boolean not null default false,
 -- The heartbeat prunes unavailable tasks. A foreign key would block that
 -- cleanup or destroy evidence. Both operations join the current registration.
 primary key(task_id,platform,business)
);
-- Upgrade an existing review installation as well as a new installation.
-- Existing rows receive a fresh lower bound. BR_PANGHU is a distinct scope.
alter table private.collector_period_routes
 add column if not exists team_name text not null default '' check (team_name=btrim(team_name)),
 add column if not exists enabled_from timestamptz not null default clock_timestamp() check (isfinite(enabled_from)),
 drop constraint if exists collector_period_routes_country_check;
alter table private.collector_period_routes add constraint collector_period_routes_country_check
 check (country ~ '^[A-Z]{2}$' or country='BR_PANGHU');

-- Viewers and evidence refer to this immutable binding. Activating/deactivating
-- a route or narrowing its allowed groups must never transfer its identity.
create or replace function private.collector_period_route_guard()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if (new.device_id,new.task_id,new.platform,new.business,new.country,new.team_name,new.zone,new.enabled_from)
    is distinct from
    (old.device_id,old.task_id,old.platform,old.business,old.country,old.team_name,old.zone,old.enabled_from)
 then raise exception using errcode='23514',message='immutable_route_identity';end if;
 return new;
end $$;
revoke all on function private.collector_period_route_guard() from public,anon,authenticated,service_role;
create or replace trigger collector_period_route_identity before update on private.collector_period_routes
 for each row execute function private.collector_period_route_guard();

create table if not exists private.collector_period_viewers (
 actor uuid not null, task_id text not null, platform text not null, business text not null,
 primary key(actor,task_id,platform,business),
 foreign key(task_id,platform,business) references private.collector_period_routes
);
-- A period owns the metrics. A target owns only the planned and observed delivery.
create table if not exists private.collector_periods (
 id bigint generated always as identity primary key,
 task_id text not null, platform text not null, business text not null,
 period_key text not null check (period_key ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$'),
 zone text not null, starts_at timestamptz not null, ends_at timestamptz not null,
 source_totals jsonb, last_source_input jsonb, source_seen timestamptz not null,
 constraint collector_period_time check(starts_at<ends_at and isfinite(starts_at) and isfinite(ends_at) and isfinite(source_seen)),
 unique(id,task_id),
 unique(task_id,platform,business,period_key),
 unique(task_id,platform,business,starts_at,ends_at),
 foreign key(task_id,platform,business) references private.collector_period_routes
);
create index if not exists collector_periods_recent on private.collector_periods (task_id,platform,business,ends_at desc,id desc);
create table if not exists private.collector_period_targets (
 period_id bigint not null, task_id text not null,
 foreign key(period_id,task_id) references private.collector_periods(id,task_id),
 group_alias text not null check(group_alias='' or group_alias ~ '^[A-Za-z][A-Za-z0-9_-]{0,47}$'),
 due_at timestamptz, delivery jsonb, observed_at timestamptz not null,
 primary key(period_id,group_alias),
 check (group_alias<>'' or (due_at is null and delivery is null)),
 check(isfinite(observed_at) and (due_at is null or isfinite(due_at)))
);
create unique index if not exists collector_period_confirmed_proof on private.collector_period_targets
 (period_id,(delivery->>'proof')) where delivery->>'status'='confirmed';

-- Message aliases must be distinct within a task and destination, even
-- if a second period is submitted separately or has no timestamp yet.
create unique index if not exists collector_period_message_proof on private.collector_period_targets
 (task_id,group_alias,(delivery->>'proof')) where delivery->>'proof' is not null;

-- Only a trusted database-side reconciliation may populate this relation.
-- No device or HTTP operation can supply the M8 side, including via a combined snapshot.
create table if not exists private.collector_period_m8 (
 period_id bigint primary key references private.collector_periods,
 checked_at timestamptz not null check(isfinite(checked_at)),
 evidence jsonb not null
);
alter table private.collector_period_routes enable row level security;
alter table private.collector_period_viewers enable row level security;
alter table private.collector_periods enable row level security;
alter table private.collector_period_targets enable row level security;
alter table private.collector_period_m8 enable row level security;
revoke all on private.collector_period_routes,private.collector_period_viewers,private.collector_periods,
 private.collector_period_targets,private.collector_period_m8 from public,anon,authenticated,service_role;
revoke all on sequence private.collector_periods_id_seq from public,anon,authenticated,service_role;

-- Strict allowlists also apply at the database boundary, independently of the Edge.
create or replace function private.collector_period_fields(v jsonb, k text[])
returns boolean language sql immutable set search_path='' as $$
 select coalesce(jsonb_typeof(v)='object' and v ?& k and v-k='{}'::jsonb,false)
$$;
create or replace function private.collector_period_time(v jsonb)
returns timestamptz language plpgsql stable set search_path='' as $$
declare s text:=v#>>'{}';
begin
 if jsonb_typeof(v) is distinct from 'string' or s !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,6})?(Z|[+-]((0[0-9]|1[0-3]):[0-5][0-9]|14:00))$' then
  raise exception using errcode='22007',message='invalid_time';
 end if;
 return s::timestamptz;
end $$;
create or replace function private.collector_period_totals(v jsonb)
returns boolean language plpgsql immutable set search_path='' as $$
declare pair record; n int:=0;
begin
 if not private.collector_period_fields(v,array['count','amounts']) then return false;end if;
 if v->'count'<>'null'::jsonb and (jsonb_typeof(v->'count')<>'number' or v->>'count' !~ '^(0|[1-9][0-9]{0,15})$'
    or (v->>'count')::numeric>9007199254740991) then return false;end if;
 if v->'amounts'='null'::jsonb then return true;end if;
 if jsonb_typeof(v->'amounts')<>'object' then return false;end if;
 for pair in select * from jsonb_each(v->'amounts') loop
  n:=n+1;
  if n>16 or pair.key !~ '^[A-Z]{3,8}$' or (pair.value<>'null'::jsonb and
     (jsonb_typeof(pair.value)<>'string' or pair.value#>>'{}' !~ '^(0|[1-9][0-9]{0,19})([.][0-9]{1,8})?$')) then return false;end if;
 end loop;
 return true;
end $$;
create or replace function private.collector_period_proof(v jsonb, cutoff timestamptz)
returns boolean language plpgsql stable set search_path='' as $$
begin
 if not private.collector_period_fields(v,array['status','at','proof','reason'])
    or v->>'status' is null or v->>'status' not in ('confirmed','pending','partial','failed') then return false;end if;
 if v->'at'<>'null'::jsonb then
  if private.collector_period_time(v->'at')>cutoff then return false;end if;
 end if;
 if v->'proof'<>'null'::jsonb and (jsonb_typeof(v->'proof')<>'string'
   or v->>'proof' !~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$'
   or v->>'proof' ~* '([0-9]{6,}:[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]+[.]|^WD[0-9]{14})') then return false;end if;
 if v->>'reason' is not null and v->>'reason' not in
   ('auth','timeout','rate_limit','network','rejected','missing_source','no_receipt','low_disk','unknown') then return false;end if;
 return case v->>'status' when 'confirmed' then v->>'at' is not null and v->>'proof' is not null and v->>'reason' is null
   when 'failed' then v->>'at' is not null and v->>'reason' is not null else true end;
end $$;
revoke all on function private.collector_period_fields(jsonb,text[]),private.collector_period_time(jsonb),
 private.collector_period_totals(jsonb),private.collector_period_proof(jsonb,timestamptz)
 from public,anon,authenticated,service_role;

-- No DML rights are granted to the HTTP role. The private implementation
-- acquires one route at a time, in stable order. An exception rolls back
-- the entire envelope, including rows preceding an unauthorized row.
create or replace function private.collector_business_report(p_device_id uuid,p_token_hash text,p_snapshot jsonb)
returns jsonb language plpgsql security definer set search_path='' set lock_timeout='750ms' as $$
declare
 row_data jsonb; cutoff timestamptz; left_at timestamptz; right_at timestamptz; due timestamptz;
 route private.collector_period_routes%rowtype; period private.collector_periods%rowtype;
 target private.collector_period_targets%rowtype;
 incoming jsonb; proof jsonb; grp text; changed boolean; accepted int:=0; total int;
begin
 if not exists(select 1 from private.collector_period_release where ingest_enabled) then raise sqlstate 'C0002';end if;
 if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then raise sqlstate 'C0001'; end if;
 perform 1 from private.collector_control_devices
  where id=p_device_id and token_hash=p_token_hash and revoked_at is null;
 if not found then raise sqlstate 'C0001'; end if;
 if not private.collector_period_fields(p_snapshot,array['version','asOf','partial','records'])
   or p_snapshot->'version'<>'1'::jsonb or jsonb_typeof(p_snapshot->'partial')<>'boolean'
   or jsonb_typeof(p_snapshot->'records')<>'array' or octet_length(p_snapshot::text)>131072 then raise sqlstate '22023';end if;
 total:=jsonb_array_length(p_snapshot->'records');
 cutoff:=private.collector_period_time(p_snapshot->'asOf');
 if total not between 1 and 100 or cutoff>statement_timestamp()+interval '2 minutes' then raise sqlstate '22023';end if;
 if exists(select 1 from jsonb_array_elements(p_snapshot->'records') r where r->>'taskId' is distinct from p_snapshot->'records'->0->>'taskId') then raise sqlstate '22023';end if;
 if exists(select 1 from jsonb_array_elements(p_snapshot->'records') r
    group by r->>'taskId',r->>'platform',r->>'business',r->>'periodKey',r->>'group' having count(*)>1)
   then raise sqlstate '22023';end if;
 for row_data in select value from jsonb_array_elements(p_snapshot->'records')
  order by value->>'taskId',value->>'platform',value->>'business',value->>'periodKey',value->>'group' loop
  if not private.collector_period_fields(row_data,array['taskId','platform','business','periodKey','zone','start','end','dueAt','group','source','m8','delivery'])
    or row_data->'m8'<>'null'::jsonb
    or jsonb_typeof(row_data->'periodKey')<>'string' or row_data->>'periodKey' !~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$'
    or row_data->>'periodKey' ~* '([0-9]{6,}:[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]+[.]|^WD[0-9]{14})'
    or jsonb_typeof(row_data->'taskId')<>'string' or jsonb_typeof(row_data->'platform')<>'string'
    or jsonb_typeof(row_data->'business')<>'string' or jsonb_typeof(row_data->'zone')<>'string'
    then raise sqlstate '22023'; end if;
  -- Authentication is independent of the registration reported by the user agent.
  select b.* into route from private.collector_period_routes b
   join private.collector_control_tasks t using(device_id,task_id)
   where b.device_id=p_device_id and b.task_id=row_data->>'taskId' and b.platform=row_data->>'platform'
     and b.business=row_data->>'business' and b.zone=row_data->>'zone' and b.enabled and t.available
   for update of b;
  if not found or cutoff<route.enabled_from then raise sqlstate 'C0002';end if;
  if row_data->'group'='null'::jsonb then
   if not route.allow_ungrouped or row_data->'dueAt'<>'null'::jsonb or row_data->'delivery'<>'null'::jsonb then raise sqlstate 'C0002';end if;
   grp:='';
  else
   grp:=row_data->>'group';
   if jsonb_typeof(row_data->'group')<>'string' or grp !~ '^[A-Za-z][A-Za-z0-9_-]{0,47}$'
     or (grp=any(route.groups_allowed)) is not true then raise sqlstate 'C0002';end if;
  end if;
  left_at:=private.collector_period_time(row_data->'start');right_at:=private.collector_period_time(row_data->'end');
  if left_at>=right_at or right_at>cutoff then raise sqlstate '22023';end if;
  -- Daily cumulative periods may start before authorization. A fresh envelope
  -- must not make a historical period eligible.
  if right_at<route.enabled_from then raise sqlstate 'C0002';end if;
  due:=case when row_data->'dueAt'<>'null'::jsonb then private.collector_period_time(row_data->'dueAt') end;
  incoming:=nullif(row_data->'source','null'::jsonb);proof:=nullif(row_data->'delivery','null'::jsonb);
  if (incoming is not null and not private.collector_period_totals(incoming)) or
     (proof is not null and not private.collector_period_proof(proof,cutoff)) then raise sqlstate '22023';end if;
  if proof->>'status'='confirmed' and (proof->>'at')::timestamptz<right_at then raise sqlstate '22023';end if;
  changed:=false;
  select * into period from private.collector_periods p where p.task_id=route.task_id and p.platform=route.platform
   and p.business=route.business and p.period_key=row_data->>'periodKey' for update;
  if not found then
   insert into private.collector_periods(task_id,platform,business,period_key,zone,starts_at,ends_at,source_totals,last_source_input,source_seen)
    values(route.task_id,route.platform,route.business,row_data->>'periodKey',route.zone,left_at,right_at,incoming,incoming,cutoff)
    returning * into period;
   changed:=true;
  else
   if (period.zone,period.starts_at,period.ends_at) is distinct from (route.zone,left_at,right_at) then raise sqlstate 'C0003';end if;
   if period.source_seen=cutoff and period.last_source_input is distinct from incoming then raise sqlstate 'C0003';end if;
   if cutoff>period.source_seen then
    -- Never erase confirmed per-currency numbers with missing data.
    if incoming is null or (period.source_totals->>'count' is not null and incoming->>'count' is null)
     or exists(select 1 from jsonb_each_text(nullif(period.source_totals->'amounts','null'::jsonb)) kv
               where kv.value is not null and incoming->'amounts'->>kv.key is null) then
     -- Missing-only observations may carry a fresh delivery. Refuse to
     -- combine changed figures with old amounts or silently discard a change.
     if (incoming->>'count' is not null and incoming->>'count' is distinct from period.source_totals->>'count')
       or exists(select 1 from jsonb_each_text(nullif(incoming->'amounts','null'::jsonb)) kv
          where kv.value is not null and kv.value::numeric is distinct from (period.source_totals->'amounts'->>kv.key)::numeric)
     then raise sqlstate 'C0003';end if;
     incoming:=period.source_totals;
    end if;
    changed:=period.source_totals is distinct from incoming;
    update private.collector_periods set source_seen=cutoff,source_totals=incoming,
      last_source_input=nullif(row_data->'source','null'::jsonb) where id=period.id;
   end if;
  end if;
  select * into target from private.collector_period_targets where period_id=period.id and group_alias=grp;
  if not found then
   insert into private.collector_period_targets(period_id,task_id,group_alias,due_at,delivery,observed_at)
    values(period.id,route.task_id,grp,due,proof,cutoff);
   changed:=true;
  elsif cutoff>=target.observed_at then
   if target.due_at is not null and due is not null and target.due_at<>due then raise sqlstate 'C0003';end if;
   due:=coalesce(due,target.due_at);
   if target.delivery->>'status'='confirmed' then
    if proof->>'status'='confirmed' and proof is distinct from target.delivery then raise sqlstate 'C0003';end if;
    proof:=target.delivery;
   elsif proof is null or (target.delivery->>'at' is not null and
      (proof->>'at' is null or (proof->>'at')::timestamptz<(target.delivery->>'at')::timestamptz)) then
    proof:=target.delivery;
   end if;
   if (due,proof) is distinct from (target.due_at,target.delivery) then
    if cutoff=target.observed_at then raise sqlstate 'C0003';end if;
    changed:=true;
   end if;
   if cutoff>target.observed_at then
    update private.collector_period_targets set observed_at=cutoff,due_at=due,delivery=proof
     where period_id=period.id and group_alias=grp;
   end if;
  end if;
  if changed then accepted:=accepted+1;end if;
 end loop;
 -- Avoid holding any heartbeat locks while validating/writing a batch.
 -- If the registration is being changed, roll back and let the caller retry.
 perform 1 from private.collector_control_devices
   where id=p_device_id and token_hash=p_token_hash and revoked_at is null for share nowait;
 if not found then raise sqlstate 'C0001';end if;
 perform 1 from private.collector_control_tasks
   where device_id=p_device_id and task_id=route.task_id and available for share nowait;
 if not found then raise sqlstate 'C0002';end if;
 return jsonb_build_object('ok',true,'accepted',accepted,'unchanged',total-accepted);
exception
 when sqlstate 'C0001' then return '{"ok":false,"code":"device_denied"}'::jsonb;
 when sqlstate 'C0002' then return '{"ok":false,"code":"permission_denied"}'::jsonb;
 when sqlstate 'C0003' or unique_violation then return '{"ok":false,"code":"revision_conflict"}'::jsonb;
 when data_exception or check_violation or not_null_violation then return '{"ok":false,"code":"invalid_request"}'::jsonb;
end $$;

-- Deliberately private and database-owner-only. This is the trusted reconciliation
-- boundary. A verification time does not manufacture an original receipt time.
create or replace function private.collector_period_reconcile(p_record jsonb,p_checked_at timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
declare pid bigint; ev jsonb:=p_record->'m8'; prev private.collector_period_m8%rowtype;
begin
 if not private.collector_period_fields(p_record,array['taskId','platform','business','periodKey','zone','start','end','m8'])
  or exists(select 1 from unnest(array['taskId','platform','business','periodKey','zone']) as f
            where jsonb_typeof(p_record->f) is distinct from 'string')
  or p_checked_at is null or not isfinite(p_checked_at) or p_checked_at>statement_timestamp()+interval '2 minutes'
  or not private.collector_period_fields(ev,array['status','at','proof','reason','count','amounts'])
  or not private.collector_period_totals(ev-array['status','at','proof','reason'])
  or not private.collector_period_proof(ev-array['count','amounts'],p_checked_at) then raise exception 'invalid_check';end if;
 select id into pid from private.collector_periods p
  where p.task_id=p_record->>'taskId' and p.platform=p_record->>'platform' and p.business=p_record->>'business'
    and p.period_key=p_record->>'periodKey' and p.zone=p_record->>'zone'
    and p.starts_at=private.collector_period_time(p_record->'start') and p.ends_at=private.collector_period_time(p_record->'end')
    for update;
 if not found then raise exception 'unknown_period';end if;
 select * into prev from private.collector_period_m8 where period_id=pid;
 if found then
  if prev.checked_at>p_checked_at or (prev.checked_at=p_checked_at and prev.evidence=ev) then return false;end if;
  if prev.checked_at=p_checked_at or (prev.evidence->>'status'='confirmed' and ev->>'status'<>'confirmed')
    or (prev.evidence->>'count' is not null and ev->>'count' is null)
    or exists(select 1 from jsonb_each_text(nullif(prev.evidence->'amounts','null'::jsonb)) kv
              where kv.value is not null and ev->'amounts'->>kv.key is null)
    -- A partial check can carry the observation time. A subsequent check
    -- may establish an earlier actual receipt. Never backdate a confirmation.
    or (not (prev.evidence->>'status'='partial' and ev->>'status'='confirmed')
        and prev.evidence->>'at' is not null and (ev->>'at' is null or (ev->>'at')::timestamptz<(prev.evidence->>'at')::timestamptz))
    then raise exception 'check_conflict';end if;
 end if;
 insert into private.collector_period_m8(period_id,checked_at,evidence) values(pid,p_checked_at,ev)
  on conflict(period_id) do update set checked_at=excluded.checked_at,evidence=excluded.evidence;
 return true;
end $$;
revoke all on function private.collector_period_reconcile(jsonb,timestamptz) from public,anon,authenticated,service_role;

-- The underlying dashboard actor helpers are private and deliberately not
-- granted directly to service_role. ACL filtering precedes ordering and LIMIT.
create or replace function private.collector_business_records(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare actor_scope jsonb; result jsonb;
begin
 if p_actor is null or not exists(select 1 from public.dashboard_profiles
    where auth_user_id=p_actor and active is true and role='owner') then
   return '{"ok":false,"code":"permission_denied"}'::jsonb;
 end if;
 if not exists(select 1 from private.collector_period_release where read_enabled) then
   return '{"ok":true,"recordsSnapshot":null}'::jsonb;
 end if;
 actor_scope:=private.dashboard_actor_data_scope(p_actor);
 with routes as materialized (
   select r.* from private.collector_period_viewers v
    join private.collector_period_routes r using(task_id,platform,business)
    join private.collector_control_tasks t using(device_id,task_id)
    join private.collector_control_devices d on d.id=r.device_id
   where v.actor=p_actor and r.enabled and t.available and d.revoked_at is null
    and private.dashboard_scope_allows(actor_scope,r.country,r.platform) is true
 ), visible as (
   select w.* from routes r cross join lateral (
     select p.*,t.group_alias,t.observed_at,t.due_at,t.delivery
     from private.collector_periods p join private.collector_period_targets t on t.period_id=p.id
     where (p.task_id,p.platform,p.business,p.zone)=(r.task_id,r.platform,r.business,r.zone)
      and p.ends_at>=r.enabled_from and p.source_seen>=r.enabled_from
      and ((t.group_alias='' and r.allow_ungrouped) or (t.group_alias<>'' and t.group_alias=any(r.groups_allowed)))
     order by p.ends_at desc,p.id desc,t.group_alias limit 500
   ) w order by w.ends_at desc,w.id desc,w.group_alias limit 500
 ), recent as (
   select v.*,c.evidence,c.checked_at from visible v left join private.collector_period_m8 c on c.period_id=v.id
 )
 select case when exists(select 1 from routes) then jsonb_build_object(
   'version',1,'partial',true,'asOf',coalesce(max(greatest(observed_at,source_seen,checked_at)),statement_timestamp()),
   'records',coalesce(jsonb_agg(jsonb_build_object(
     'taskId',task_id,'platform',platform,'business',business,'periodKey',period_key,
     'zone',zone,'start',starts_at,'end',ends_at,'dueAt',due_at,'group',nullif(group_alias,''),
     'source',source_totals,'delivery',delivery,'m8',evidence
   ) order by ends_at desc,id desc,group_alias),'[]'::jsonb)) end into result from recent;
 return jsonb_build_object('ok',true,'recordsSnapshot',result);
end $$;

create or replace function public.collector_control_business_report(p_device_id uuid,p_token_hash text,p_snapshot jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
 select private.collector_business_report(p_device_id,p_token_hash,p_snapshot)
$$;
create or replace function public.collector_control_business_records(p_actor uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
 select private.collector_business_records(p_actor)
$$;
revoke all on function private.collector_business_report(uuid,text,jsonb),private.collector_business_records(uuid),
 public.collector_control_business_report(uuid,text,jsonb),public.collector_control_business_records(uuid)
 from public,anon,authenticated,service_role;
grant execute on function private.collector_business_report(uuid,text,jsonb),private.collector_business_records(uuid),
 public.collector_control_business_report(uuid,text,jsonb),public.collector_control_business_records(uuid)
 to service_role;
commit;
