-- Apply the entire migration in a single transaction. ALTER holds the run-table
-- lock through the legacy backfill and replacement writer. Replaying this SQL
-- preserves the current published pointer and in-progress intersection counts.
alter table private.payout_attempt_runs
  add column if not exists report_visible boolean,
  add column if not exists stored_orders bigint not null default 0,
  add column if not exists stored_attempts bigint not null default 0,
  add column if not exists baseline_orders_seen bigint not null default 0,
  add column if not exists baseline_attempts_seen bigint not null default 0;

-- v1 kept at most one complete and one unfinished observation per scope. It
-- displayed the complete one first. Only existing, uninitialized rows qualify.
with live as (
  select r.id, row_number() over (
    partition by source,country_code,platform,local_date,currency
    order by complete desc,observed_at desc,id
  ) as priority
  from private.payout_attempt_runs r where r.report_visible is null and not r.superseded
)
update private.payout_attempt_runs r
set report_visible = live.priority=1,
    stored_orders = (select count(*) from private.payout_attempt_orders o where o.run_id=r.id),
    stored_attempts = (select count(*) from private.payout_attempts a where a.run_id=r.id)
from live where live.id=r.id;
update private.payout_attempt_runs set report_visible=false where report_visible is null;
alter table private.payout_attempt_runs alter column report_visible set default false,
  alter column report_visible set not null;
create unique index if not exists payout_attempt_one_visible_scope
  on private.payout_attempt_runs(source,country_code,platform,local_date,currency) where report_visible;

create or replace function private.payout_attempt_ingest_v1(p_token_hash text,p_payload_sha256 text,p_request jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  req jsonb:=p_request; kind text:=req->>'action'; src text:=req->>'source'; country text:=req->>'country_code'; plat text:=req->>'platform';
  day date:=(req->>'local_date')::date; cur text:=req->>'currency'; observation timestamptz:=(req->>'observed_at')::timestamptz;
  rid uuid:=(req->>'run_id')::uuid; bid uuid:=(req->>'batch_id')::uuid; zone text;
  report_head private.payout_attempt_runs;
  inserted_orders bigint; inserted_attempts bigint; matched_orders bigint; matched_attempts bigint;
  promote boolean:=false;
  existing private.payout_attempt_runs; receipt private.payout_attempt_receipts; so bigint; sa bigint; no bigint; na bigint; answer jsonb;
begin
  zone:=private.payout_attempt_scope(p_token_hash,src,country,plat,cur);
  if req->'version' is distinct from '1'::jsonb or kind not in ('batch','seal') or kind is null or rid is null or bid is null
      or p_payload_sha256 is null or p_payload_sha256 !~ '^[a-f0-9]{64}$' or observation is null or not isfinite(observation)
      or observation>statement_timestamp()+interval '5 minutes' or day is null or not isfinite(day) or day>(observation at time zone zone)::date then
    raise exception 'PAYOUT_INVALID' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('payout_batch:'||bid::text,0));
  select * into receipt from private.payout_attempt_receipts where batch_id=bid;
  if found then
    if receipt.payload_sha256<>p_payload_sha256 or receipt.run_id<>rid then raise exception 'PAYOUT_BATCH_CONFLICT' using errcode='23505'; end if;
    return receipt.ack||jsonb_build_object('status','unchanged');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('payout_scope:'||jsonb_build_array(src,country,plat,day,cur)::text,0));
  -- Once a newer observation starts, freeze the previous baseline. Exact
  -- committed receipt replays above still succeed without changing anything.
  if exists(select 1 from private.payout_attempt_runs r
      where (r.source,r.country_code,r.platform,r.local_date,r.currency)=(src,country,plat,day,cur)
        and r.observed_at>observation) then
    raise exception 'PAYOUT_STALE_RUN' using errcode='23505';
  end if;
  select * into report_head from private.payout_attempt_runs r
    where (r.source,r.country_code,r.platform,r.local_date,r.currency)=(src,country,plat,day,cur)
      and r.report_visible;
  select * into existing from private.payout_attempt_runs where id=rid;
  if found then
    if (existing.source,existing.country_code,existing.platform,existing.local_date,existing.currency,existing.observed_at)
        is distinct from (src,country,plat,day,cur,observation) or existing.complete or existing.superseded then
      raise exception 'PAYOUT_RUN_CONFLICT' using errcode='23505'; end if;
  else
    insert into private.payout_attempt_runs(id,source,country_code,platform,local_date,currency,timezone,observed_at)
      values(rid,src,country,plat,day,cur,zone,observation);
    -- The latest candidate replaces only an unpublished candidate, never the
    -- snapshot currently displayed. Retain all immutable delivery receipts.
    with retired as (
      update private.payout_attempt_runs r set superseded=true
      where r.id<>rid and (r.source,r.country_code,r.platform,r.local_date,r.currency)=(src,country,plat,day,cur)
        and not r.superseded and not r.report_visible returning id
    ) delete from private.payout_attempt_orders o using retired where o.run_id=retired.id;
  end if;
  if kind='batch' then
    no:=jsonb_array_length(req->'orders'); na:=jsonb_array_length(req->'attempts');
    if no is null or na is null or no>200 or na>500 or no+na=0 then raise exception 'PAYOUT_INVALID' using errcode='22023'; end if;
    if exists(select 1 from jsonb_to_recordset(req->'orders') as o(applied_at timestamptz) where (o.applied_at at time zone zone)::date is distinct from day or o.applied_at>observation) then
      raise exception 'PAYOUT_DAY_MISMATCH' using errcode='22023'; end if;
    -- Count an overlap only once, on first insert of the exact business key.
    -- The only overlap probes are primary-key lookups for this bounded batch.
    with inserted as (
      insert into private.payout_attempt_orders select rid,o.order_id,o.applied_at,o.amount,o.status,o.expected_attempt_count
        from jsonb_to_recordset(req->'orders') as o(order_id text,applied_at timestamptz,amount numeric,status text,expected_attempt_count integer)
        on conflict do nothing returning order_id
    )
    select count(*),count(prior.present) into inserted_orders,matched_orders
    from inserted i left join lateral (
      select 1 as present from private.payout_attempt_orders old
      where report_head.id<>rid and not report_head.complete and old.run_id=report_head.id and old.order_id=i.order_id
      limit 1
    ) prior on true;
    if exists(select 1 from jsonb_to_recordset(req->'orders') as i(order_id text,applied_at timestamptz,amount numeric,status text,expected_attempt_count integer)
      join private.payout_attempt_orders o on (o.run_id,o.order_id)=(rid,i.order_id)
      where (i.applied_at,i.amount,i.status,i.expected_attempt_count) is distinct from (o.applied_at,o.amount,o.status,o.expected_attempt_count)) then
      raise exception 'PAYOUT_ORDER_CONFLICT' using errcode='23505'; end if;
    with inserted as (
      insert into private.payout_attempts select rid,i.order_id,i.attempt_id,i.provider,i.channel,i.sub_order_no,i.third_party_order_no,i.status,i.source_status,i.operator_name,i.submitted_at,i.status_at,i.amount,i.failure_reason
        from jsonb_to_recordset(req->'attempts') as i(order_id text,attempt_id text,provider text,channel text,sub_order_no text,third_party_order_no text,status text,source_status text,operator_name text,submitted_at timestamptz,status_at timestamptz,amount numeric,failure_reason text)
        on conflict do nothing returning order_id,attempt_id
    )
    select count(*),count(prior.present) into inserted_attempts,matched_attempts
    from inserted i left join lateral (
      select 1 as present from private.payout_attempts old
      where report_head.id<>rid and not report_head.complete and old.run_id=report_head.id
        and old.order_id=i.order_id and old.attempt_id=i.attempt_id limit 1
    ) prior on true;
    if exists(select 1 from jsonb_to_recordset(req->'attempts') as i(order_id text,attempt_id text,provider text,channel text,sub_order_no text,third_party_order_no text,status text,source_status text,operator_name text,submitted_at timestamptz,status_at timestamptz,amount numeric,failure_reason text)
      join private.payout_attempts a on (a.run_id,a.order_id,a.attempt_id)=(rid,i.order_id,i.attempt_id)
      where (i.provider,i.channel,i.sub_order_no,i.third_party_order_no,i.status,i.source_status,i.operator_name,i.submitted_at,i.status_at,i.amount,i.failure_reason)
        is distinct from (a.provider,a.channel,a.sub_order_no,a.third_party_order_no,a.status,a.source_status,a.operator_name,a.submitted_at,a.status_at,a.amount,a.failure_reason)) then
      raise exception 'PAYOUT_ATTEMPT_CONFLICT' using errcode='23505'; end if;
    update private.payout_attempt_runs r
      set stored_orders=r.stored_orders+inserted_orders, stored_attempts=r.stored_attempts+inserted_attempts,
          baseline_orders_seen=r.baseline_orders_seen+matched_orders,
          baseline_attempts_seen=r.baseline_attempts_seen+matched_attempts
      where r.id=rid returning r.* into existing;
    promote:=report_head.id is null or (
      report_head.id<>rid and not report_head.complete
      and existing.baseline_orders_seen=report_head.stored_orders
      and existing.baseline_attempts_seen=report_head.stored_attempts
    );

  else
    so:=(req->>'source_order_count')::bigint; sa:=(req->>'source_attempt_count')::bigint;
    if req->'orders_enumerated' is distinct from 'true'::jsonb or req->'details_enumerated' is distinct from 'true'::jsonb or
       day>=(observation at time zone zone)::date or so is null or sa is null or so<0 or sa<0 then raise exception 'PAYOUT_INVALID_SEAL' using errcode='22023'; end if;
    select count(*) into no from private.payout_attempt_orders where run_id=rid;
    select count(*) into na from private.payout_attempts where run_id=rid;
    if no<>so or na<>sa or exists(select 1 from private.payout_attempt_orders o left join (select order_id,count(*) n from private.payout_attempts where run_id=rid group by order_id) a using(order_id)
        where o.run_id=rid and o.expected_attempt_count is distinct from coalesce(a.n,0)) then raise exception 'PAYOUT_COVERAGE_MISMATCH' using errcode='23505'; end if;
    update private.payout_attempt_runs set complete=true,source_order_count=so,source_attempt_count=sa where id=rid;
    -- A fully reconciled closed day may legitimately remove previously
    -- observed orders or attempts. This is the only subset replacement.
    promote:=true;
  end if;
  if promote then
    if report_head.id is not null and report_head.id<>rid then
      update private.payout_attempt_runs set superseded=true,report_visible=false where id=report_head.id;
      delete from private.payout_attempt_orders where run_id=report_head.id;
    end if;
    update private.payout_attempt_runs set report_visible=true where id=rid;
  end if;
  answer:=jsonb_build_object('ok',true,'status','accepted','action',kind,'run_id',rid,'batch_id',bid,'payload_sha256',p_payload_sha256,
                            'order_count',no,'attempt_count',na,'complete',kind='seal');
  insert into private.payout_attempt_receipts(batch_id,run_id,payload_sha256,ack) values(bid,rid,p_payload_sha256,answer);
  return answer;
end $$;
revoke all on function private.payout_attempt_ingest_v1(text,text,jsonb) from public,anon,authenticated;
grant execute on function private.payout_attempt_ingest_v1(text,text,jsonb) to service_role;
