-- A separate evidence receipt. Normal batch publication and ordinary order fields retain their existing owners.
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';

create table private.ar_exact_withdraw_time_receipts (
  token_hash text not null check(token_hash ~ '^[a-f0-9]{64}$'),
  observation_id uuid not null,
  payload_hash bytea not null check(octet_length(payload_hash)=32),
  fields jsonb not null,
  received_at timestamptz not null default clock_timestamp(),
  primary key(token_hash,observation_id)
);
alter table private.ar_exact_withdraw_time_receipts enable row level security;
revoke all on private.ar_exact_withdraw_time_receipts from public,anon,authenticated,service_role;

create function public.observe_ar_withdraw_times_v1(p_token_hash text,p_payload jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $observation$
declare
  grants jsonb;
  site text:=p_payload->>'platform';
  country text:=p_payload->>'country_code';
  denomination text;
  zone text;
  fiat_channels text[];
  observation uuid;
  fingerprint bytea;
  prior private.ar_exact_withdraw_time_receipts%rowtype;
  parent record;
  amount_value numeric;
  stamp timestamptz;
  local_application timestamp;
  key text;
  candidate timestamp;
  current_value timestamp;
  field_clock timestamptz;
  outcome text;
  fields jsonb:='{}'::jsonb;
begin
  select c.allowed_scopes into grants from public.ar_business_direct_credentials c
    where c.token_hash=p_token_hash and not c.revoked and c.expires_at>clock_timestamp() for share;
  if not found then raise exception 'ARO_TIME_AUTH_INVALID' using errcode='28000'; end if;
  if jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text)>4096
    or p_payload->>'action' is distinct from 'observe_withdraw_times' or p_payload->'version' is distinct from '1'::jsonb
    or not (p_payload ?| array['dispatched_at','submitted_at'])
    or p_payload-array['action','version','observation_id','country_code','platform','order_no','applied_at','currency','amount',
                       'observed_at','dispatched_at','submitted_at'] <> '{}'::jsonb then
    raise exception 'ARO_TIME_INVALID_PAYLOAD' using errcode='22023';
  end if;
  foreach key in array array['observation_id','country_code','platform','order_no','applied_at','currency','amount','observed_at'] loop
    if jsonb_typeof(p_payload->key) is distinct from 'string' then raise exception 'ARO_TIME_INVALID_PAYLOAD' using errcode='22023'; end if;
  end loop;
  if p_payload->>'observation_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or public.ar_order_valid_text(p_payload->'order_no',160,false,true) is not true
     or p_payload->>'amount' !~ '^(0|[1-9][0-9]{0,13})[.][0-9]{2}$' then
    raise exception 'ARO_TIME_INVALID_PAYLOAD' using errcode='22023';
  end if;
  amount_value:=(p_payload->>'amount')::numeric;
  if amount_value>90071992547409.91 then raise exception 'ARO_TIME_INVALID_PAYLOAD' using errcode='22023'; end if;

  -- Exact v10 native grants + the same four local denominations and timezones as the live catalog.
  -- A future configuration conflict must be investigated before accepting another observation.
  select b.currency,b.zone,b.channels into denomination,zone,fiat_channels
    from (values ('ID','55FIVE','IDR','Asia/Jakarta',array['Rekening Bank']), ('MY','MZPLAY','MYR','Asia/Kuala_Lumpur',array['TNG DUITNOW ID']),
                 ('MM','6LOTTERY','MMK','Asia/Yangon',array['KBZPay','WavePay']), ('NG','FB999','NGN','Africa/Lagos',array['BANK CARD'])) b(c,p,currency,zone,channels)
    join public.ar_config_targets t on t.source_system='AR' and t.country_code=b.c and t.platform=b.p
   where b.c=country and b.p=site and b.currency=p_payload->>'currency'
     and coalesce(nullif(t.currency,''),b.currency)=b.currency and coalesce(nullif(t.timezone,''),b.zone)=b.zone
     and grants @> jsonb_build_array(jsonb_build_object('country_code',b.c,'platform',b.p))
   for share of t;
  if not found then raise exception 'ARO_TIME_SCOPE_DENIED' using errcode='42501'; end if;
  if p_payload->>'observed_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?(Z|[+-]((0[0-9]|1[0-3]):[0-5][0-9]|14:00))$'
    or public.ar_order_valid_local_time(to_jsonb(replace(left(p_payload->>'observed_at',19),'T',' '))) is not true then
    raise exception 'ARO_TIME_INVALID_TIME' using errcode='22023';
  end if;
  stamp:=(p_payload->>'observed_at')::timestamptz;
  if stamp<timestamptz '2020-01-01T00:00:00Z' or stamp>clock_timestamp()+interval '5 minutes' then
    raise exception 'ARO_TIME_INVALID_TIME' using errcode='22023';
  end if;
  foreach key in array array['applied_at','dispatched_at','submitted_at'] loop
    if p_payload ? key then
      if jsonb_typeof(p_payload->key) is distinct from 'string' or public.ar_order_valid_local_time(p_payload->key) is not true then
        raise exception 'ARO_TIME_INVALID_TIME' using errcode='22023';
      end if;
      candidate:=(p_payload->>key)::timestamp;
      if key='applied_at' then local_application:=candidate; end if;
      if candidate<local_application or (candidate at time zone zone)>stamp then
        raise exception 'ARO_TIME_INVALID_TIME' using errcode='22023';
      end if;
    end if;
  end loop;
  observation:=(p_payload->>'observation_id')::uuid;
  fingerprint:=sha256(convert_to(p_payload::text,'UTF8'));
  -- Serializes only replays of the same credential/receipt. The native row lock below
  -- coordinates other observation IDs and v10 ON CONFLICT updates to the same order.
  perform pg_advisory_xact_lock(hashtextextended('ar-exact-withdraw-time:'||p_token_hash||':'||observation::text,0));
  select * into prior from private.ar_exact_withdraw_time_receipts r where r.token_hash=p_token_hash and r.observation_id=observation;
  if found then
    if prior.payload_hash<>fingerprint then raise exception 'ARO_TIME_OBSERVATION_CONFLICT' using errcode='23505'; end if;
    return jsonb_build_object('ok',true,'observation_id',observation,'status','unchanged','fields',prior.fields);
  end if;

  select o.applied_at,o.amount,o.amount_text,o.channel_type,o.raw_channel,o.amount_usdt,o.currency_local,
         o.amount_local,o.money_issue_code,o.observed_at,o.dispatched_at,o.submitted_at,o.dispatched_at_observed_at,o.submitted_at_observed_at
    into parent from public.ar_collected_orders o
   where o.source_system='AR' and o.country_code=country and o.platform=site and o.order_kind='withdraw' and o.order_no=p_payload->>'order_no'
   for update;
  if not found then raise exception 'ARO_TIME_ORDER_NOT_FOUND' using errcode='P0002'; end if;
  if parent.applied_at is distinct from local_application or parent.amount is distinct from amount_value
     or parent.amount_usdt is not null or parent.money_issue_code is not null
     or (parent.currency_local is not null and parent.currency_local<>denomination)
     or (parent.amount_local is not null and parent.amount_local<>amount_value)
     or concat_ws(' ',parent.channel_type,parent.raw_channel,parent.amount_text) ~* '(USDT|USDC|TRC[- ]?20|ERC[- ]?20|BEP[- ]?20|CRYPTO|BITCOIN|ETHEREUM)'
     or replace(upper(coalesce(parent.raw_channel,'')),denomination,'') ~ '(USD|EUR|GBP|CNY|SGD|INR|IDR|MYR|MMK|NGN|BTC|ETH)'
     -- These legacy rows store a plain amount with no currency column. Only the site's
     -- verified local rail plus a matching single amount proves the denomination.
     or (btrim(parent.channel_type)=any(fiat_channels)) is not true
     or (parent.currency_local is null and (
       case when btrim(parent.amount_text) ~ '^([0-9]+|[0-9]{1,3}(,[0-9]{3})+)([.][0-9]{1,2})?$'
            then replace(btrim(parent.amount_text),',','')::numeric is distinct from amount_value else true end)) then
    raise exception 'ARO_TIME_IDENTITY_MISMATCH' using errcode='P0002';
  end if;

  foreach key in array array['dispatched_at','submitted_at'] loop
    if not (p_payload ? key) then outcome:='not_provided';
    else
      candidate:=(p_payload->>key)::timestamp;
      if key='dispatched_at' then current_value:=parent.dispatched_at; field_clock:=parent.dispatched_at_observed_at;
      else current_value:=parent.submitted_at; field_clock:=parent.submitted_at_observed_at; end if;
      if current_value is not null then field_clock:=coalesce(field_clock,parent.observed_at); end if;
      if field_clock>stamp then outcome:='stale';
      elsif field_clock=stamp then
        if current_value is distinct from candidate then raise exception 'ARO_TIME_CLOCK_CONFLICT' using errcode='23505'; end if;
        outcome:='unchanged';
      elsif current_value is not distinct from candidate then outcome:='confirmed';
      else outcome:='updated'; end if;
    end if;
    fields:=fields||jsonb_build_object(key,outcome);
  end loop;
  if fields->>'dispatched_at' in ('updated','confirmed') or fields->>'submitted_at' in ('updated','confirmed') then
    update public.ar_collected_orders o set
      dispatched_at=case when fields->>'dispatched_at' in ('updated','confirmed') then (p_payload->>'dispatched_at')::timestamp else o.dispatched_at end,
      dispatched_at_observed_at=case when fields->>'dispatched_at' in ('updated','confirmed') then stamp else o.dispatched_at_observed_at end,
      submitted_at=case when fields->>'submitted_at' in ('updated','confirmed') then (p_payload->>'submitted_at')::timestamp else o.submitted_at end,
      submitted_at_observed_at=case when fields->>'submitted_at' in ('updated','confirmed') then stamp else o.submitted_at_observed_at end
    where o.source_system='AR' and o.country_code=country and o.platform=site and o.order_kind='withdraw' and o.order_no=p_payload->>'order_no';
  end if;
  insert into private.ar_exact_withdraw_time_receipts(token_hash,observation_id,payload_hash,fields)
    values(p_token_hash,observation,fingerprint,fields);
  return jsonb_build_object('ok',true,'observation_id',observation,'status','accepted','fields',fields);
end;
$observation$;
revoke all on function public.observe_ar_withdraw_times_v1(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.observe_ar_withdraw_times_v1(text,jsonb) to service_role;
commit;
