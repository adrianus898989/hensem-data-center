-- Install after the attempt intake tables, payout-attempt-source-evidence.sql and dashboard permission catalog.
begin;

-- Keep a channel-only attribution distinct from a provider with the same name.
-- The attempt drilldown continues to expose the two original fields separately.
create or replace view private.payout_attempt_attribution with (security_invoker=true) as
  select a.run_id,a.order_id,a.status,a.amount,
         coalesce(private.dashboard_global_exact_provider_alias(coalesce(names.provider,names.channel)),
                  names.provider,names.channel) as provider,
         case when names.provider is not null then 'provider'
              when names.channel is not null then 'channel' else 'unknown' end as provider_kind,
         a.attempt_id, coalesce(a.status_at,a.submitted_at) as event_at,
         nullif(btrim(a.failure_reason),'') is not null as has_reason
  from private.payout_attempts a
  cross join lateral (values (nullif(btrim(a.provider),''),nullif(btrim(a.channel),''))) names(provider,channel);
revoke all on private.payout_attempt_attribution from public,anon,authenticated,service_role;

-- Called only after the report has selected the account's visible run and order.
create or replace function private.payout_attempt_parent_state(p_run_id uuid, p_order_id text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $fn$
declare
  parent_order record;
  evidence jsonb;
begin
  select r.platform, r.country_code, r.currency, r.local_date, r.timezone, r.observed_at,
         o.applied_at, o.amount, o.status
    into parent_order
    from private.payout_attempt_runs r
    join private.payout_attempt_orders o on o.run_id=r.id
   where r.id=p_run_id and r.source='NEWAR' and o.order_id=p_order_id;
  if not found then return null; end if;
  if parent_order.status is not null then
    return jsonb_build_object('state',parent_order.status,'observedAt',parent_order.observed_at,
                              'afterAttemptSnapshot',false);
  end if;

  -- Count identity matches before examining their status. A conflicting second
  -- record is still ambiguous even if only one of the two has a known state.
  with matches as materialized (
    select n.raw->'withdrawState' as native, n.raw->'withdrawDisplayState' as display, n.captured_at
      from public.newar_detail_platforms p
      join public.newar_detail_records n on n.platform=p.platform
     where p.platform=parent_order.platform and p.country_code=parent_order.country_code
       and p.timezone=parent_order.timezone and n.dataset='withdraw' and n.order_number=p_order_id
       and n.currency=parent_order.currency and n.amount=parent_order.amount
       and n.created_at=parent_order.applied_at
       and (n.created_at at time zone p.timezone)::date=parent_order.local_date
     limit 2
  ), source_state as (
    select native #>> '{}' as native, display #>> '{}' as display, captured_at
      from matches
     where (select count(*) from matches)=1
       and (native is null or jsonb_typeof(native) in ('null','string'))
       and (display is null or jsonb_typeof(display) in ('null','string'))
  )
  select jsonb_build_object('state',coalesce(native,display),'observedAt',captured_at,
                            'afterAttemptSnapshot',captured_at>parent_order.observed_at)
    into evidence from source_state
   where (native is null or display is null or native=display) and captured_at is not null
     and lower(coalesce(native,display)) in
       ('pass','success','paid','reject','rejected','cancel','canceled','cancelled',
        'fail','failed','submitted','processing','process','systemprocessing','system_processing');
  return evidence;
end;
$fn$;
revoke all on function private.payout_attempt_parent_state(uuid,text) from public,anon,authenticated,service_role;

-- One stable snapshot covers the selected heads, coverage, counts and drilldown.
-- Only the authenticated wrapper below may supply the platform catalog.
create or replace function private.payout_attempt_report(p_request jsonb, p_catalog jsonb)
returns jsonb language plpgsql stable security invoker set search_path = '' as $fn$
declare
  op text := p_request->>'operation';
  day_from date;
  day_to date;
  platform_id uuid := (p_request->>'platformId')::uuid;
  requested_run uuid := (p_request->>'runId')::uuid;
  provider_filter text := coalesce(private.dashboard_global_exact_provider_alias(p_request->>'provider'),p_request->>'provider');
  kind_filter text := p_request->>'providerKind';
  unknown_only boolean := coalesce((p_request->>'unknownProvider')::boolean, false);
  requested_order text := p_request->>'orderId';
  page_limit integer := coalesce((p_request->>'limit')::integer, 30);
  page_offset integer := coalesce((p_request->>'offset')::integer, 0);
  targets jsonb;
  heads jsonb;
  visible_ids uuid[];
  scope_currencies jsonb;
  coverage jsonb;
  result jsonb;
begin
  if p_request is null or jsonb_typeof(p_request) <> 'object'
      or octet_length(p_request::text) > 8192
      or p_request-array['operation','dateFrom','dateTo','country','platformId','currency','provider',
                         'providerKind','unknownProvider','orderId','runId','limit','offset'] <> '{}'::jsonb
      or op is null or op not in ('summary','orders','attempts','failures')
      or (op='failures' and p_request ? 'runId')
      or exists (select 1 from jsonb_each(p_request - array['unknownProvider','limit','offset']) e
                 where jsonb_typeof(e.value) not in ('string','null') or length(e.value #>> '{}') > 256
                    or (e.value #>> '{}') ~ '[[:cntrl:]]')
      or (p_request ? 'unknownProvider' and jsonb_typeof(p_request->'unknownProvider') <> 'boolean')
      or (kind_filter is not null and kind_filter not in ('provider','channel','unknown'))
      or (unknown_only and kind_filter is not null and kind_filter<>'unknown')
      or ((unknown_only or kind_filter='unknown') and provider_filter is not null)
      or (p_request ? 'limit' and coalesce((p_request->'limit')::text,'') !~ '^[0-9]{1,3}$')
      or (p_request ? 'offset' and coalesce((p_request->'offset')::text,'') !~ '^[0-9]{1,10}$')
      or page_limit not between 1 and 100 or page_offset < 0
      or (op = 'attempts' and (requested_run is null or nullif(requested_order,'') is null))
      or coalesce(p_request->>'dateFrom','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or coalesce(p_request->>'dateTo','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception using errcode='22023', message='invalid_payout_attempt_request';
  end if;
  day_from := (p_request->>'dateFrom')::date;
  day_to := (p_request->>'dateTo')::date;
  if day_to - day_from not between 0 and 30 then
    raise exception using errcode='22023', message='invalid_local_date_range';
  end if;

  -- Raw source spelling and country come from the already-scoped signed catalog.
  with native as (
    select (p->>'id')::uuid as id, p->>'name' as name, p->>'scopeGroup' as country,
           p->>'currency' as currency, p->>'timezone' as timezone,
           case p->>'source' when 'ar' then 'AR' when 'newar' then 'NEWAR'
             when 'kb' then 'YASH' end as source,
           case when p->>'source'='kb' then 'YASHBET' else p->>'sourceName' end as platform
    from jsonb_array_elements(p_catalog->'platforms') p
    where (p->>'source' in ('ar','newar') or
           (p->>'source'='kb' and p->>'scopeGroup'='IN' and p->>'sourceName'='YASH.BET'))
      and coalesce(p->>'reportOnly','false') <> 'true'
      and nullif(p->>'sourceName','') is not null
      and (platform_id is null or p->>'id'=platform_id::text)
      and (p_request->>'country' is null or p->>'scopeGroup'=p_request->>'country')
  )
  select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) into targets
    from (select distinct on (source,country,platform) * from native
          order by source,country,platform,id) t;
  if platform_id is not null and targets='[]'::jsonb then
    raise exception using errcode='42501', message='platform_denied';
  end if;

  -- Country/platform/date and currency are all part of the capture identity.
  with sites as materialized (
    select * from jsonb_to_recordset(targets) as t(id uuid,name text,country text,source text,
                                                   platform text,currency text,timezone text)
  ), candidates as (
    select s.id, r.id as run_id, r.local_date, r.currency, r.complete, r.source_attempt_count,
           r.observed_at,
           -- During the rolling upgrade a v1 row has no publication column.
           -- Its existing head selection remains in force until v2 is installed.
           coalesce((to_jsonb(r)->>'report_visible')::boolean, true) as published
    from sites s join private.payout_attempt_runs r
      on r.source=s.source and r.country_code=s.country and r.platform=s.platform
    where r.local_date between day_from and day_to and not r.superseded
  ), latest as materialized (
    select distinct on (id,local_date,currency)
           id,local_date,currency,case when published then run_id end as run_id,
           published and complete as complete,source_attempt_count,
           case when published then observed_at end as observed_at,
           max(observed_at) over w as latest_observed_at
    from candidates
    window w as (partition by id,local_date,currency)
    order by id,local_date,currency,published desc,complete desc,observed_at desc,run_id desc
  ), currencies as (
    select s.id,s.currency from sites s where s.currency is not null
    union
    select s.id,'USDT' from sites s where s.source='AR' and s.country in ('IN','VN')
    union select l.id,l.currency from latest l
  ), day_scopes as (
    select s.id as platform_id,s.name as platform,s.country,s.timezone,s.source,c.currency,
           day_from+days.n as local_date,l.run_id,l.complete,l.source_attempt_count,
           l.observed_at,l.latest_observed_at,
           l.observed_at < l.latest_observed_at as revising
    from currencies c join sites s on s.id=c.id
    cross join generate_series(0,day_to-day_from) days(n)
    left join latest l on l.id=c.id and l.currency=c.currency and l.local_date=day_from+days.n
    where p_request->>'currency' is null or c.currency=p_request->>'currency'
  )
  select coalesce(jsonb_agg(to_jsonb(d)) filter (where run_id is not null),'[]'::jsonb),
         coalesce(array_agg(run_id) filter (where run_id is not null),'{}'::uuid[]),
         jsonb_build_object('state', case when count(latest_observed_at)=0 then 'uncollected'
                                     when count(*)=count(*) filter(where complete) then 'complete'
                                     else 'partial' end,
           'expectedDays',count(*),'observedDays',count(run_id),
           'completeDays',count(*) filter(where complete),
           'zeroDays',count(*) filter(where complete and source_attempt_count=0),
           'revisingDays',count(*) filter(where complete and revising),
           'partialRevisingDays',count(*) filter(where not complete and revising),
           'receivingDays',count(*) filter(where latest_observed_at is not null and run_id is null),
           'servedFrom',min(observed_at),'servedThrough',max(observed_at),
           'latestObservedAt',max(latest_observed_at)),
         (select coalesce(jsonb_agg(distinct currency order by currency),'[]'::jsonb) from currencies)
    into heads,visible_ids,coverage,scope_currencies from day_scopes d;

  if op='summary' then
    -- A master can hit a provider several times. Aggregate its attempts before
    -- joining its face amount, which is counted exactly once per provider.
    with matched_orders as (
      select a.run_id,a.order_id,a.provider,a.provider_kind,
             count(*) as submitted,
             count(*) filter(where a.status='success') as success,
             count(*) filter(where a.status='failed') as failed,
             count(*) filter(where a.status='pending') as pending,
             count(*) filter(where a.status='other') as other,
             sum(a.amount) filter(where a.status='success') as success_amount,
             sum(a.amount) filter(where a.status='failed') as failed_amount,
             count(*) filter(where a.status='success' and a.amount is null) as missing_success,
             count(*) filter(where a.status='failed' and a.amount is null) as missing_failed
      from private.payout_attempt_attribution a where a.run_id=any(visible_ids)
      group by a.run_id,a.order_id,a.provider,a.provider_kind
    ), providers as (
      select m.provider,m.provider_kind,r.currency,
             sum(m.submitted) as submitted,sum(m.success) as success,sum(m.failed) as failed,
             sum(m.pending) as pending,sum(m.other) as other,
             count(*) as orders,count(*) filter(where m.failed>0) as failed_orders,
             sum(m.success_amount) as success_amount,sum(m.failed_amount) as failed_amount,
             sum(o.amount) as order_amount,sum(o.amount) filter(where m.failed>0) as failed_order_amount,
             sum(m.missing_success) as missing_success,sum(m.missing_failed) as missing_failed,
             count(*) filter(where o.amount is null) as missing_orders,
             count(*) filter(where m.failed>0 and o.amount is null) as missing_failed_orders
      from matched_orders m join private.payout_attempt_orders o using(run_id,order_id)
      join private.payout_attempt_runs r on r.id=m.run_id
      group by m.provider,m.provider_kind,r.currency
    ), shares as materialized (
      select p.*, sum(failed) over() as all_failures from providers p
    )
    select jsonb_build_object('coverage',coverage,'currencies',scope_currencies,
      'verifiedZero',coverage->>'state'='complete' and coverage->'zeroDays'=coverage->'expectedDays'
        and (coverage->>'revisingDays')::integer=0 and not exists(select 1 from shares),
      'providers',coalesce((select jsonb_agg(distinct provider order by provider) from shares where provider is not null),'[]'::jsonb),
      'unknownProviderAvailable',exists(select 1 from shares where provider is null),
      'rows',coalesce((select jsonb_agg(jsonb_build_object(
        'provider',provider,'providerKind',provider_kind,'currency',currency,'submitted',submitted,'success',success,'failed',failed,
        'pending',pending,'other',other,'orders',orders,'failedOrders',failed_orders,
        'failureRate',failed/nullif(success+failed,0),'failureShare',failed/nullif(all_failures,0),
        'allFailures',all_failures,
        'successAmount',case when missing_success=0 then coalesce(success_amount,0)::text end,
        'failedAmount',case when missing_failed=0 then coalesce(failed_amount,0)::text end,
        'orderAmount',case when missing_orders=0 then coalesce(order_amount,0)::text end,
        'failedOrderAmount',case when missing_failed_orders=0 then coalesce(failed_order_amount,0)::text end,
        'successAmountMissing',missing_success,'failedAmountMissing',missing_failed,
        'orderAmountMissing',missing_orders,'failedOrderAmountMissing',missing_failed_orders)
        order by currency,failed desc,provider nulls last,provider_kind) from shares
        where (provider_filter is null or provider=provider_filter) and (kind_filter is null or provider_kind=kind_filter) and (not unknown_only or provider is null)
      ),'[]'::jsonb)) into result;
    return result;
  end if;

  if requested_run is not null and not (requested_run=any(visible_ids)) then
    raise exception using errcode='42501', message='platform_denied';
  end if;
  if op='failures' then
    -- Count only confirmed failed attempts in the same published heads as the
    -- summary. Keep the full scope counts even for pages past the last row.
    with matched as materialized (
      select a.run_id,a.order_id,a.attempt_id,a.provider,a.provider_kind,a.event_at,a.has_reason,
             count(*) over (partition by a.run_id,a.order_id) as order_failures
      from private.payout_attempt_attribution a
      where a.run_id=any(visible_ids) and a.status='failed'
        and (requested_order is null or a.order_id=requested_order)
        and (provider_filter is null or a.provider=provider_filter)
        and (kind_filter is null or a.provider_kind=kind_filter)
        and (not unknown_only or a.provider is null)
    ), totals as (
      select count(*) as total,count(distinct (run_id,order_id)) as failed_orders,
             count(*) filter (where has_reason) as with_reason from matched
    ), page as materialized (
      select * from matched order by event_at desc nulls last,run_id,order_id,attempt_id
      limit page_limit offset page_offset
    ), details as (
      select p.event_at,p.run_id,p.order_id,p.attempt_id,
             jsonb_build_object('runId',p.run_id,'orderId',p.order_id,'attemptId',p.attempt_id,
               'platformId',h.platform_id,'platform',h.platform,'country',h.country,'currency',h.currency,
               'localDate',h.local_date,'timezone',h.timezone,'source',h.source,'appliedAt',o.applied_at,
               'orderAmount',o.amount::text,'orderFailedAttempts',p.order_failures,
               'provider',p.provider,'providerKind',p.provider_kind,'rawProvider',a.provider,
               'channel',a.channel,'subOrderNo',a.sub_order_no,'thirdPartyOrderNo',a.third_party_order_no,
               'status',a.status,'sourceStatus',a.source_status,'operator',a.operator_name,
               'submittedAt',a.submitted_at,'statusAt',a.status_at,'amount',a.amount::text,
               'failureReason',nullif(btrim(a.failure_reason),''))
               ||jsonb_strip_nulls(jsonb_build_object('providerDetailMessage',e.provider_detail_message)) as row_data
      from page p
      join jsonb_to_recordset(heads) as h(run_id uuid,platform_id uuid,platform text,country text,
           currency text,local_date date,timezone text,source text) on h.run_id=p.run_id
      join private.payout_attempt_orders o on (o.run_id,o.order_id)=(p.run_id,p.order_id)
      join private.payout_attempts a on (a.run_id,a.order_id,a.attempt_id)=(p.run_id,p.order_id,p.attempt_id)
      left join private.payout_attempt_matched_source_evidence e
        on (e.run_id,e.order_id,e.attempt_id)=(a.run_id,a.order_id,a.attempt_id)
    )
    select jsonb_build_object('coverage',coverage,'total',t.total,'failedOrders',t.failed_orders,
      'withReason',t.with_reason,'hasMore',t.total>page_offset::bigint+page_limit,
      'rows',coalesce((select jsonb_agg(row_data order by event_at desc nulls last,run_id,order_id,attempt_id)
                      from details),'[]'::jsonb)) into result from totals t;
  elsif op='orders' then
    with first_page as materialized (
      select o.*,h.platform_id,h.platform,h.country,h.currency,h.local_date,h.timezone,h.source
      from jsonb_to_recordset(heads) as h(run_id uuid,platform_id uuid,platform text,country text,
                                         currency text,local_date date,timezone text,source text)
      join private.payout_attempt_orders o on o.run_id=h.run_id
      where (requested_order is null or o.order_id=requested_order)
        and (requested_run is null or o.run_id=requested_run)
        and ((provider_filter is null and kind_filter is null and not unknown_only) or exists(
          select 1 from private.payout_attempt_attribution a where a.run_id=o.run_id and a.order_id=o.order_id
            and (provider_filter is null or a.provider=provider_filter)
            and (kind_filter is null or a.provider_kind=kind_filter)
            and (not unknown_only or a.provider is null)))
      order by o.applied_at desc,o.run_id,o.order_id limit page_limit+1 offset page_offset
    ), page as (
      select * from first_page order by applied_at desc,run_id,order_id limit page_limit
    )
    select jsonb_build_object('hasMore',(select count(*)>page_limit from first_page),
      'rows',coalesce(jsonb_agg(jsonb_build_object('runId',p.run_id,'orderId',p.order_id,
        'platformId',p.platform_id,'platform',p.platform,'country',p.country,'currency',p.currency,
        'localDate',p.local_date,'timezone',p.timezone,'appliedAt',p.applied_at,'amount',p.amount::text,
        'status',p.status,'source',p.source,'parentStateEvidence',case when p.source='NEWAR'
          then private.payout_attempt_parent_state(p.run_id,p.order_id) end,
        'expectedAttempts',p.expected_attempt_count,'attemptCount',a.total,
        'failedAttempts',a.failed) order by p.applied_at desc,p.run_id,p.order_id),'[]'::jsonb))
      into result from page p cross join lateral (
        select count(*) as total,count(*) filter(where a.status='failed') as failed
        from private.payout_attempts a where a.run_id=p.run_id and a.order_id=p.order_id) a;
  else
    with first_page as materialized (
      select a.*,r.currency from private.payout_attempts a join private.payout_attempt_runs r on r.id=a.run_id
      where a.run_id=requested_run and a.order_id=requested_order
      order by a.submitted_at nulls last,a.status_at nulls last,a.attempt_id limit page_limit+1 offset page_offset
    ), page as (
      select * from first_page order by submitted_at nulls last,status_at nulls last,attempt_id limit page_limit
    )
    select jsonb_build_object('hasMore',(select count(*)>page_limit from first_page),
      'rows',coalesce(jsonb_agg(jsonb_build_object('attemptId',a.attempt_id,'provider',a.provider,
        'channel',a.channel,'subOrderNo',a.sub_order_no,'thirdPartyOrderNo',a.third_party_order_no,
        'status',a.status,'sourceStatus',a.source_status,'operator',a.operator_name,
        'submittedAt',a.submitted_at,'statusAt',a.status_at,'amount',a.amount::text,
        'currency',a.currency,'failureReason',a.failure_reason)
        ||jsonb_strip_nulls(jsonb_build_object('providerDetailMessage',e.provider_detail_message))
        order by a.submitted_at nulls last,a.status_at nulls last,a.attempt_id),'[]'::jsonb))
      into result from page a left join private.payout_attempt_matched_source_evidence e
        on (e.run_id,e.order_id,e.attempt_id)=(a.run_id,a.order_id,a.attempt_id);
    select result || jsonb_build_object('source',r.source,'parentStateEvidence',case when r.source='NEWAR'
      then private.payout_attempt_parent_state(requested_run,requested_order) end)
      ||jsonb_strip_nulls(jsonb_build_object('parentBackendNote',(
        select e.parent_backend_note from private.payout_attempt_matched_source_evidence e
        where e.run_id=requested_run and e.order_id=requested_order)))
      into result from private.payout_attempt_runs r where r.id=requested_run;
  end if;
  return result;
end;
$fn$;
revoke all on function private.payout_attempt_report(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function private.dashboard_payout_attempt_failures(p_page text,p_request jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $fn$
declare
  access jsonb;
  catalog jsonb;
  required text[];
begin
  if p_page is distinct from 'payout_attempt_failures'
     or private.application_current_session_allowed('dashboard') is not true then
    raise exception using errcode='42501',message='page_action_denied';
  end if;
  access:=private.dashboard_role_access();
  if coalesce(access->>'canView','') <> 'true' or coalesce(access->>'mode','') not in ('owner','assigned')
     or not exists (select 1 from jsonb_array_elements(private.dashboard_role_catalog()->'pages') as p
                    where p->>'id'=p_page and p->'requests' ?& array['catalog','payoutAttempts']) then
    raise exception using errcode='42501',message='page_action_denied';
  end if;
  if access->>'mode'='assigned' then
    required:=array[p_page||'.view',p_page||'.query'];
    if p_request->>'operation' is distinct from 'summary' then required:=array_append(required,p_page||'.detail'); end if;
    if not coalesce((access->'permissions') ?& required,false) then
      raise exception using errcode='42501',message='role_permission_denied';
    end if;
    catalog:=public.dashboard_admin_execute(p_page,'{"action":"catalog"}'::jsonb);
  else
    catalog:=public.dashboard_admin_live_query('{"action":"catalog"}'::jsonb);
  end if;
  if jsonb_typeof(catalog->'platforms') is distinct from 'array' then
    raise exception using errcode='42501',message='platform_catalog_unavailable';
  end if;
  return private.payout_attempt_report(p_request,catalog);
end;
$fn$;
revoke all on function private.dashboard_payout_attempt_failures(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.dashboard_payout_attempt_failures(text,jsonb) to authenticated;

create or replace function public.dashboard_payout_attempt_failures(p_page text,p_request jsonb)
returns jsonb language sql volatile security invoker set search_path = ''
as $fn$ select private.dashboard_payout_attempt_failures(p_page,p_request) $fn$;
revoke all on function public.dashboard_payout_attempt_failures(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.dashboard_payout_attempt_failures(text,jsonb) to authenticated;
commit;
