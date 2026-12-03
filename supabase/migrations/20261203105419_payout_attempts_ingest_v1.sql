-- One authoritative observation per source, business day and denomination.
create table private.payout_attempt_runs (
  id uuid primary key,
  source text not null check (source in ('AR','NEWAR','YASH')),
  country_code text not null, platform text not null, local_date date not null,
  timezone text not null, currency text not null check (currency ~ '^[A-Z][A-Z0-9]{1,11}$'),
  observed_at timestamptz not null, source_order_count bigint, source_attempt_count bigint,
  complete boolean not null default false, superseded boolean not null default false,
  unique(source,country_code,platform,local_date,currency,observed_at)
);
create index payout_attempt_report_scope on private.payout_attempt_runs(local_date,country_code,platform,currency,observed_at desc) where not superseded;
create table private.payout_attempt_orders (
  run_id uuid not null references private.payout_attempt_runs(id), order_id text not null,
  applied_at timestamptz not null, amount numeric(28,8) check (amount>=0),
  status text, expected_attempt_count integer check (expected_attempt_count>=0),
  primary key(run_id,order_id)
);
create table private.payout_attempts (
  run_id uuid not null, order_id text not null, attempt_id text not null,
  provider text, channel text, sub_order_no text, third_party_order_no text,
  status text not null check(status in ('success','failed','pending','other')),
  source_status text, operator_name text, submitted_at timestamptz, status_at timestamptz,
  amount numeric(28,8) check(amount>=0), failure_reason text,
  primary key(run_id,order_id,attempt_id),
  foreign key(run_id,order_id) references private.payout_attempt_orders(run_id,order_id) on delete cascade
);
create index payout_attempt_provider on private.payout_attempts(run_id,provider,status);
create table private.payout_attempt_receipts (
  batch_id uuid primary key, run_id uuid not null references private.payout_attempt_runs(id),
  payload_sha256 text not null, ack jsonb not null, received_at timestamptz not null default now()
);
alter table private.payout_attempt_runs enable row level security;
alter table private.payout_attempt_orders enable row level security;
alter table private.payout_attempts enable row level security;
alter table private.payout_attempt_receipts enable row level security;
revoke all on private.payout_attempt_runs, private.payout_attempt_orders, private.payout_attempts, private.payout_attempt_receipts from public,anon,authenticated,service_role;

-- Exact native write grant and authoritative local timezone; never accept a tenant timezone from the wire.
create function private.payout_attempt_scope(p_hash text,p_source text,p_country text,p_platform text,p_currency text)
returns text language plpgsql set search_path='' as $$
declare grants jsonb; zone text; native_currency text; route jsonb;
begin
  if p_source='AR' then
    select c.allowed_scopes into grants from public.ar_business_direct_credentials c
      where c.token_hash=p_hash and not c.revoked and c.expires_at>clock_timestamp() for share;
    if not found then raise exception 'PAYOUT_AUTH' using errcode='28000'; end if;
    if grants @> jsonb_build_array(jsonb_build_object('country_code',p_country,'platform',p_platform)) then
      route:=private.collector_resolve_exact_route_v1('ar_business_direct',p_hash,jsonb_build_object('country_code',p_country,'platform',p_platform));
      if route->>'routing_status'='resolved' and route->>'source_system'='AR' and route->>'country_code'=p_country then zone:=route->>'timezone'; end if;
    end if;
    native_currency:=case p_country when 'BR' then 'BRL' when 'IN' then 'INR' when 'PK' then 'PKR' when 'VN' then 'VND' when 'MM' then 'MMK' when 'MY' then 'MYR' when 'ID' then 'IDR' when 'NG' then 'NGN' end;
    if p_country in ('IN','VN') and p_currency='USDT' then native_currency:='USDT'; end if;
  elsif p_source='NEWAR' then
    select c.allowed_scopes into grants from private.newar_detail_credentials c
      where c.token_hash=p_hash and not c.revoked and c.expires_at>clock_timestamp() for share;
    if not found then raise exception 'PAYOUT_AUTH' using errcode='28000'; end if;
    if grants @> jsonb_build_array(jsonb_build_object('platform',p_platform,'dataset','withdraw')) then
      select p.timezone,p.currency into zone,native_currency from public.newar_detail_platforms p
        where p.enabled and p.platform=p_platform and p.country_code=p_country for share;
    end if;
  elsif p_source='YASH' then
    perform 1 from private.yash_ingest_credentials c where c.token_hash=p_hash and c.revoked_at is null and c.expires_at>clock_timestamp() for share;
    if not found then raise exception 'PAYOUT_AUTH' using errcode='28000'; end if;
    if p_country='IN' and p_platform='YASHBET' then zone:='Asia/Kolkata'; native_currency:='INR'; end if;
  end if;
  if zone is null or native_currency is null or native_currency is distinct from p_currency then raise exception 'PAYOUT_SCOPE' using errcode='42501'; end if;
  return zone;
end $$;
revoke all on function private.payout_attempt_scope(text,text,text,text,text) from public,anon,authenticated,service_role;

create function private.payout_attempt_ingest_v1(p_token_hash text,p_payload_sha256 text,p_request jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  req jsonb:=p_request; kind text:=req->>'action'; src text:=req->>'source'; country text:=req->>'country_code'; plat text:=req->>'platform';
  day date:=(req->>'local_date')::date; cur text:=req->>'currency'; observation timestamptz:=(req->>'observed_at')::timestamptz;
  rid uuid:=(req->>'run_id')::uuid; bid uuid:=(req->>'batch_id')::uuid; zone text;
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
  select * into existing from private.payout_attempt_runs where id=rid;
  if found then
    if (existing.source,existing.country_code,existing.platform,existing.local_date,existing.currency,existing.observed_at)
        is distinct from (src,country,plat,day,cur,observation) or existing.complete or existing.superseded then
      raise exception 'PAYOUT_RUN_CONFLICT' using errcode='23505'; end if;
  else
    if exists(select 1 from private.payout_attempt_runs r where (r.source,r.country_code,r.platform,r.local_date,r.currency)=(src,country,plat,day,cur) and r.observed_at>=observation) then
      raise exception 'PAYOUT_STALE_RUN' using errcode='23505'; end if;
    insert into private.payout_attempt_runs(id,source,country_code,platform,local_date,currency,timezone,observed_at)
      values(rid,src,country,plat,day,cur,zone,observation);
    -- Retain the previous completed snapshot while this new one is being assembled.
    with retired as (update private.payout_attempt_runs r set superseded=true
      where r.id<>rid and (r.source,r.country_code,r.platform,r.local_date,r.currency)=(src,country,plat,day,cur) and not r.superseded and not r.complete returning id)
    delete from private.payout_attempt_orders o using retired where o.run_id=retired.id;
  end if;
  if kind='batch' then
    no:=jsonb_array_length(req->'orders'); na:=jsonb_array_length(req->'attempts');
    if no is null or na is null or no>200 or na>500 or no+na=0 then raise exception 'PAYOUT_INVALID' using errcode='22023'; end if;
    if exists(select 1 from jsonb_to_recordset(req->'orders') as o(applied_at timestamptz) where (o.applied_at at time zone zone)::date is distinct from day or o.applied_at>observation) then
      raise exception 'PAYOUT_DAY_MISMATCH' using errcode='22023'; end if;
    insert into private.payout_attempt_orders select rid,o.order_id,o.applied_at,o.amount,o.status,o.expected_attempt_count
      from jsonb_to_recordset(req->'orders') as o(order_id text,applied_at timestamptz,amount numeric,status text,expected_attempt_count integer)
      on conflict do nothing;
    if exists(select 1 from jsonb_to_recordset(req->'orders') as i(order_id text,applied_at timestamptz,amount numeric,status text,expected_attempt_count integer)
      join private.payout_attempt_orders o on (o.run_id,o.order_id)=(rid,i.order_id)
      where (i.applied_at,i.amount,i.status,i.expected_attempt_count) is distinct from (o.applied_at,o.amount,o.status,o.expected_attempt_count)) then
      raise exception 'PAYOUT_ORDER_CONFLICT' using errcode='23505'; end if;
    insert into private.payout_attempts select rid,i.order_id,i.attempt_id,i.provider,i.channel,i.sub_order_no,i.third_party_order_no,i.status,i.source_status,i.operator_name,i.submitted_at,i.status_at,i.amount,i.failure_reason
      from jsonb_to_recordset(req->'attempts') as i(order_id text,attempt_id text,provider text,channel text,sub_order_no text,third_party_order_no text,status text,source_status text,operator_name text,submitted_at timestamptz,status_at timestamptz,amount numeric,failure_reason text)
      on conflict do nothing;
    if exists(select 1 from jsonb_to_recordset(req->'attempts') as i(order_id text,attempt_id text,provider text,channel text,sub_order_no text,third_party_order_no text,status text,source_status text,operator_name text,submitted_at timestamptz,status_at timestamptz,amount numeric,failure_reason text)
      join private.payout_attempts a on (a.run_id,a.order_id,a.attempt_id)=(rid,i.order_id,i.attempt_id)
      where (i.provider,i.channel,i.sub_order_no,i.third_party_order_no,i.status,i.source_status,i.operator_name,i.submitted_at,i.status_at,i.amount,i.failure_reason)
        is distinct from (a.provider,a.channel,a.sub_order_no,a.third_party_order_no,a.status,a.source_status,a.operator_name,a.submitted_at,a.status_at,a.amount,a.failure_reason)) then
      raise exception 'PAYOUT_ATTEMPT_CONFLICT' using errcode='23505'; end if;
  else
    so:=(req->>'source_order_count')::bigint; sa:=(req->>'source_attempt_count')::bigint;
    if req->'orders_enumerated' is distinct from 'true'::jsonb or req->'details_enumerated' is distinct from 'true'::jsonb or
       day>=(observation at time zone zone)::date or so is null or sa is null or so<0 or sa<0 then raise exception 'PAYOUT_INVALID_SEAL' using errcode='22023'; end if;
    select count(*) into no from private.payout_attempt_orders where run_id=rid;
    select count(*) into na from private.payout_attempts where run_id=rid;
    if no<>so or na<>sa or exists(select 1 from private.payout_attempt_orders o left join (select order_id,count(*) n from private.payout_attempts where run_id=rid group by order_id) a using(order_id)
        where o.run_id=rid and o.expected_attempt_count is distinct from coalesce(a.n,0)) then raise exception 'PAYOUT_COVERAGE_MISMATCH' using errcode='23505'; end if;
    update private.payout_attempt_runs set complete=true,source_order_count=so,source_attempt_count=sa where id=rid;
    with retired as (update private.payout_attempt_runs r set superseded=true
      where r.id<>rid and (r.source,r.country_code,r.platform,r.local_date,r.currency)=(src,country,plat,day,cur) and not r.superseded returning id)
    delete from private.payout_attempt_orders o using retired where o.run_id=retired.id;
  end if;
  answer:=jsonb_build_object('ok',true,'status','accepted','action',kind,'run_id',rid,'batch_id',bid,'payload_sha256',p_payload_sha256,
                            'order_count',no,'attempt_count',na,'complete',kind='seal');
  insert into private.payout_attempt_receipts(batch_id,run_id,payload_sha256,ack) values(bid,rid,p_payload_sha256,answer);
  return answer;
end $$;
revoke all on function private.payout_attempt_ingest_v1(text,text,jsonb) from public,anon,authenticated;
grant execute on function private.payout_attempt_ingest_v1(text,text,jsonb) to service_role;
create function public.payout_attempt_ingest_v1(p_token_hash text,p_payload_sha256 text,p_request jsonb)
returns jsonb language sql security invoker set search_path='' as $$select private.payout_attempt_ingest_v1(p_token_hash,p_payload_sha256,p_request)$$;
revoke all on function public.payout_attempt_ingest_v1(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.payout_attempt_ingest_v1(text,text,jsonb) to service_role;
