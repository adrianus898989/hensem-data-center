-- Apply after the old-AR master stage columns and the payout attempt publication contract.
begin;

create or replace function private.payout_stage_seconds(first_at timestamptz,last_at timestamptz)
returns numeric language sql immutable parallel safe
return case when pg_catalog.isfinite(first_at) and pg_catalog.isfinite(last_at)
             and last_at operator(pg_catalog.>=) first_at
       then pg_catalog.extract('epoch',last_at operator(pg_catalog.-) first_at) end;

-- Original AR master clocks can have second precision; never loosen a clock that has fractions.
create or replace function private.payout_stage_clock_matches(native_at timestamp,observed timestamptz,zone text)
returns boolean language sql stable strict parallel safe set search_path='' as $$
  select native_at=(observed at time zone zone) or
         (native_at=date_trunc('second',native_at) and native_at=date_trunc('second',observed at time zone zone))
$$;
create or replace function private.payout_stage_stat(records bigint,samples bigint,mean_seconds numeric)
returns jsonb language sql immutable parallel safe set search_path='' as $$
  select jsonb_build_object('samples',samples,'missing',records-samples,'avgSeconds',round(mean_seconds,3))
$$;
revoke all on function private.payout_stage_seconds(timestamptz,timestamptz),
  private.payout_stage_clock_matches(timestamp,timestamptz,text),
  private.payout_stage_stat(bigint,bigint,numeric) from public,anon,authenticated,service_role;

create or replace function private.payout_stage_report(req jsonb,catalog jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $report$
declare
  op text:=req->>'operation';
  detail_type text:=req->>'detailType';
  summary_section text:=coalesce(req->>'section','stages');
  day_from date;
  day_to date;
  min_amount numeric;
  max_amount numeric;
  bands constant text[]:=array['under100','100to1000','1000to5000','5000plus','unknown'];
  platform_id uuid:=(req->>'platformId')::uuid;
  provider_filter text:=coalesce(private.dashboard_global_exact_provider_alias(req->>'provider'),req->>'provider');
  page_size integer:=coalesce((req->>'limit')::integer,30);
  page_offset integer:=coalesce((req->>'offset')::integer,0);
  sites jsonb;
  result jsonb;
begin
  if jsonb_typeof(req) is distinct from 'object' or op is null or op not in ('summary','details')
     or (req - array['operation','dateFrom','dateTo','country','platformId','currency','amountMin','amountMax',
                     'amountBand','detailType','provider','providerKind','limit','offset','section'])<>'{}'::jsonb
     or coalesce(req->>'dateFrom','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(req->>'dateTo','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or (op='details' and (detail_type is null or detail_type not in ('orders','attempts')))
     or summary_section not in ('stages','providers') or (op='details' and req ? 'section')
     or (op='summary' and req ?| array['detailType','provider','providerKind','offset','limit'])
     or (detail_type='orders' and req ?| array['provider','providerKind'])
     or page_size not between 1 and 100 or page_offset<0
     or req->>'country' !~ '^[A-Z]{2}$' or req->>'currency' !~ '^[A-Z][A-Z0-9]{1,11}$'
     or req->>'providerKind' not in ('provider','channel','unknown')
     or length(req->>'provider')>140
     or not ((req->>'amountBand')=any(bands))
     or req->>'amountMin' !~ '^[0-9]{1,24}(\.[0-9]{1,12})?$'
     or req->>'amountMax' !~ '^[0-9]{1,24}(\.[0-9]{1,12})?$' then
    raise exception 'invalid_stage_request' using errcode='22023';
  end if;
  day_from:=(req->>'dateFrom')::date;
  day_to:=(req->>'dateTo')::date;
  min_amount:=(req->>'amountMin')::numeric;
  max_amount:=(req->>'amountMax')::numeric;
  if day_to-day_from not between 0 and 30 or max_amount<=min_amount then
    raise exception 'invalid_stage_range' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into sites from (
    select distinct on (p->>'scopeGroup',p->>'sourceName') (p->>'id')::uuid id,p->>'name' label,
           p->>'scopeGroup' country,p->>'sourceName' native,p->>'currency' currency,p->>'timezone' zone
    from jsonb_array_elements(catalog->'platforms') p
    where p->>'source'='ar' and coalesce(p->>'reportOnly','false')<>'true'
      and nullif(p->>'sourceName','') is not null and nullif(p->>'timezone','') is not null
      and nullif(p->>'currency','') is not null
      and (platform_id is null or p->>'id'=platform_id::text)
      and (req->>'country' is null or p->>'scopeGroup'=req->>'country')
    order by p->>'scopeGroup',p->>'sourceName',p->>'id'
  ) x;
  if platform_id is not null and sites='[]'::jsonb then
    raise exception 'platform_denied' using errcode='42501';
  end if;

  with targets as materialized (
    select * from jsonb_to_recordset(sites) as s(id uuid,label text,country text,native text,currency text,zone text)
  ), native_rows as (
    select s.id,s.label,s.country,s.native,s.zone,o.order_no,o.applied_at,o.dispatched_at,o.submitted_at,o.completed_at,o.status,
           case when upper(btrim(o.channel_type))='USDT' then 'USDT' else s.currency end currency,
           money.native_amount
    from targets s cross join lateral (
      select a.order_no,a.applied_at,a.dispatched_at,a.submitted_at,a.completed_at,a.status,a.channel_type,
             a.amount,a.amount_usdt,a.amount_local,a.currency_local,a.country_code,a.order_kind,
             a.money_format_version,a.money_issue_code
      from public.ar_collected_orders a
      where a.source_system='AR' and a.order_kind='withdraw' and a.country_code=s.country and a.platform=s.native
        and a.applied_at>=day_from::timestamp and a.applied_at<(day_to+1)::timestamp
      offset 0
    ) o
    cross join lateral (
      select case when upper(btrim(o.channel_type))='USDT' then o.amount_usdt else
             private.dashboard_admin_ar_local_amount(o.country_code,o.order_kind,o.channel_type,o.money_format_version,
                                                     o.amount_local,o.currency_local,o.money_issue_code,o.amount) end native_amount offset 0
    ) money
  ), priced as (
    -- Withdrawals with an invalid native amount have no verified principal to sum or attribute.
    select n.*,case when native_amount>=0 and native_amount<'Infinity'::numeric then native_amount end amount
    from native_rows n
  ), classified as (
    select n.id,n.label,n.country,n.native,n.zone,n.order_no,n.applied_at,n.dispatched_at,n.submitted_at,n.completed_at,n.status,
           n.currency,n.amount,(n.native_amount is null or n.amount is not null) comparable,case when amount is null then 'unknown' when amount<100 then 'under100' when amount<1000 then '100to1000'
                    when amount<5000 then '1000to5000' else '5000plus' end band
    from priced n where (req->>'currency' is null or currency=req->>'currency')
      and (min_amount is null or amount>=min_amount) and (max_amount is null or amount<max_amount)
  ), scored as not materialized (
    select c.*,
      private.payout_stage_seconds(applied_at at time zone zone,dispatched_at at time zone zone) ad,
      private.payout_stage_seconds(dispatched_at at time zone zone,submitted_at at time zone zone) ds,
      private.payout_stage_seconds(submitted_at at time zone zone,completed_at at time zone zone) sc,
      private.payout_stage_seconds(applied_at at time zone zone,completed_at at time zone zone) ac
    from classified c where req->>'amountBand' is null or band=req->>'amountBand'
  ), orders as materialized (
    -- Provider/detail requests reuse these rows; the default aggregate consumes scored directly
    -- so a month of wide order records is not spooled before computing a few group totals.
    select * from scored
  ), heads as materialized (
    select r.id run_id,s.id,r.local_date,r.currency,r.complete
    from targets s join private.payout_attempt_runs r on r.source='AR' and r.platform=s.native and r.country_code=s.country
      and r.timezone=s.zone and r.local_date between day_from and day_to and r.report_visible and not r.superseded
      and (req->>'currency' is null or r.currency=req->>'currency')
  ), matched as (
    select m.*,h.run_id,p.expected_attempt_count
    from orders m join heads h on h.id=m.id and h.currency=m.currency and h.local_date=m.applied_at::date
      join private.payout_attempt_orders p on p.run_id=h.run_id and p.order_id=m.order_no
      -- Both records have a unique scoped primary key, matching currency and the native application clock.
      -- An absent amount limits the monetary total only; a known conflicting amount rejects the match.
      and m.comparable and (p.amount is null or (p.amount>=0 and p.amount<'Infinity'::numeric))
      and (m.amount is null or p.amount is null or p.amount=m.amount)
      and private.payout_stage_clock_matches(m.applied_at,p.applied_at,m.zone)
  ), observed as (
    select m.*,a.attempt_id,a.status attempt_status,a.submitted_at attempt_submit,a.status_at attempt_status_at,a.channel,
           coalesce(private.dashboard_global_exact_provider_alias(coalesce(names.p,names.ch)),names.p,names.ch) provider,
           case when names.p is not null then 'provider' when names.ch is not null then 'channel' else 'unknown' end provider_kind,
           count(*) over(partition by a.run_id,a.order_id) observed_count,
           private.payout_stage_seconds(a.submitted_at,a.status_at) own_seconds
    from matched m join private.payout_attempts a on a.run_id=m.run_id and a.order_id=m.order_no
      cross join lateral(values(nullif(btrim(a.provider),''),nullif(btrim(a.channel),''))) names(p,ch)
  ), measured as (
    select a.*,case when attempt_status not in ('success','failed') then null
       when own_seconds is not null then 'attempt'
       when (attempt_submit is null or attempt_status_at is null) and sc is not null
        and expected_attempt_count=1 and observed_count=1 and provider is not null
        and ((attempt_status='success' and status='已通过') or (attempt_status='failed' and status in ('未通过','拒绝','驳回','已拒绝','已驳回','失败','提现失败','出款失败')))
        and (attempt_submit is null or private.payout_stage_clock_matches(submitted_at,attempt_submit,zone))
        and (attempt_status_at is null or private.payout_stage_clock_matches(completed_at,attempt_status_at,zone))
        then 'master_single' end basis
    from observed a
  ), attempts as materialized (
    select m.*,case basis when 'attempt' then own_seconds when 'master_single' then sc end seconds
    from measured m
  ), stage_inputs as materialized (
    -- Only measures, grouping dimensions and principal; each observed interval is computed once.
    select id,label,country,currency,band,amount,ad,ds,sc,ac from scored
  ), stage_aggregates as (
    select id,label,country,currency,band,grouping(id,band) level,
      jsonb_build_object('orders',count(*),'orderAmount',sum(amount)::text,'amountMissing',count(*)-count(amount),
        'stages',jsonb_build_object(
          'applyToDispatch',private.payout_stage_stat(count(*),count(ad),avg(ad)),
          'dispatchToSubmit',private.payout_stage_stat(count(*),count(ds),avg(ds)),
          'submitToComplete',private.payout_stage_stat(count(*),count(sc),avg(sc)),
          'applyToComplete',private.payout_stage_stat(count(*),count(ac),avg(ac)))) stats
    from stage_inputs group by grouping sets((id,label,country,currency),(currency,band),(currency))
  ), band_names as (select band,ordinal from unnest(bands) with ordinality b(band,ordinal)),
  empty_band as (
    select jsonb_build_object('orders',0,'orderAmount','0','amountMissing',0,'stages',
       (select jsonb_object_agg(k,private.payout_stage_stat(0,0,null))
        from unnest(array['applyToDispatch','dispatchToSubmit','submitToComplete','applyToComplete']) k)) stats
  ), per_order_provider as (
    select id,label,country,currency,provider,provider_kind,order_no,amount,count(*) n,
      count(*) filter(where attempt_status='success') successes,count(*) filter(where attempt_status='failed') failures,
      count(*) filter(where basis='attempt') own_n,count(*) filter(where basis='master_single') master_n,
      count(seconds) sample_n,sum(seconds) seconds_sum
    from attempts group by id,label,country,currency,provider,provider_kind,order_no,amount
  ), provider_aggregates as (
    select id,label,country,currency,provider,provider_kind,jsonb_build_object(
      'platformId',id,'platform',label,'country',country,'currency',currency,'provider',provider,'providerKind',provider_kind,
      'orders',count(*),'orderAmount',sum(amount)::text,'amountMissing',count(*)-count(amount),'attempts',sum(n),
      'success',sum(successes),'failed',sum(failures),'other',sum(n-successes-failures),
      'attemptClockSamples',sum(own_n),'masterClockSamples',sum(master_n),'submitToComplete',
      private.payout_stage_stat(sum(n)::bigint,sum(sample_n)::bigint,sum(seconds_sum)/nullif(sum(sample_n),0))) payload
    from per_order_provider group by id,label,country,currency,provider,provider_kind
  ), denominations as (
    select id,currency from targets where req->>'currency' is null or currency=req->>'currency'
    union select id,currency from orders union select id,currency from heads
  ), coverage as (
    select s.id,s.label,s.country,d.currency,day_to-day_from+1 days,
           coalesce(h.published,0) published,coalesce(h.verified,0) verified,
           coalesce(o.orders,0) orders,coalesce(a.attempt_orders,0) attempt_orders,coalesce(a.attempts,0) attempts
    from denominations d join targets s on s.id=d.id
      left join (select id,currency,count(*) published,count(*) filter(where complete) verified from heads group by id,currency) h on h.id=d.id and h.currency=d.currency
      left join (select id,currency,count(*) orders from orders group by id,currency) o on o.id=d.id and o.currency=d.currency
      left join (select id,currency,count(distinct order_no) attempt_orders,count(*) attempts
                   from attempts group by id,currency) a on a.id=d.id and a.currency=d.currency
  ), detail_attempts as (
    select * from attempts where (provider_filter is null or provider=provider_filter)
      and (req->>'providerKind' is null or provider_kind=req->>'providerKind')
  ), page_rows as (
    select paged.*,null::text attempt_id,null::text provider,null::text provider_kind,null::text channel,null::text attempt_status,
           null::timestamptz attempt_submit,null::timestamptz attempt_status_at,null::text basis,null::numeric seconds
    from (select * from orders where detail_type='orders' order by applied_at desc,id,order_no limit page_size offset page_offset) paged
    union all
    select p.id,p.label,p.country,p.native,p.zone,p.order_no,p.applied_at,p.dispatched_at,p.submitted_at,p.completed_at,p.status,
           p.currency,p.amount,p.comparable,p.band,p.ad,p.ds,p.sc,p.ac,p.attempt_id,p.provider,p.provider_kind,p.channel,p.attempt_status,
           p.attempt_submit,p.attempt_status_at,p.basis,p.seconds
    from (select * from detail_attempts where detail_type='attempts' order by applied_at desc,id,order_no,attempt_id
          limit page_size offset page_offset) p
  ), detail_total as (
    select case detail_type when 'orders' then (select count(*) from orders) else (select count(*) from detail_attempts) end n
  )
  select case when op='summary' and summary_section='stages' then jsonb_build_object(
    'platforms',coalesce((select jsonb_agg(stats||jsonb_build_object('platformId',id,'platform',label,'country',country,'currency',currency)
                           order by country,label,currency,id) from stage_aggregates where level=1),'[]'::jsonb),
    'totals',coalesce((select jsonb_agg(stats||jsonb_build_object('currency',currency) order by currency)
                         from stage_aggregates where level=3),'[]'::jsonb),
    'amountBands',coalesce((select jsonb_agg(coalesce(b.stats,e.stats)||jsonb_build_object('currency',t.currency,'band',d.band)
                               order by t.currency,d.ordinal) from stage_aggregates t cross join band_names d cross join empty_band e
                             left join stage_aggregates b on b.currency=t.currency and b.band=d.band and b.level=2
                             where t.level=3),'[]'::jsonb),
    'providers','[]'::jsonb,'coverage','[]'::jsonb)
  when op='summary' then jsonb_build_object('platforms','[]'::jsonb,'totals','[]'::jsonb,'amountBands','[]'::jsonb,
    'coverage',coalesce((select jsonb_agg(jsonb_build_object('platformId',id,'platform',label,'country',country,'currency',currency,
                     'expectedDays',days,'publishedDays',published,'completeDays',verified,'partialDays',published-verified,
                     'unobservedDays',days-published,'orders',orders,'attemptOrders',attempt_orders,'attempts',attempts,
                     'headCoverage',case when published=0 then 'unobserved' when verified=days then 'complete' else 'partial' end)
                     order by country,label,currency,id) from coverage),'[]'::jsonb),
    'providers',coalesce((select jsonb_agg(payload order by country,label,currency,provider nulls last,provider_kind,id) from provider_aggregates),'[]'::jsonb))
  else (select jsonb_build_object('total',n,'hasMore',n>page_offset::bigint+page_size,
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'platformId',id,'platform',label,'country',country,'currency',currency,'timezone',zone,'orderId',order_no,'orderAmount',amount::text,
      'appliedAt',applied_at,'dispatchedAt',dispatched_at,'submittedAt',submitted_at,'completedAt',completed_at,
      'status',case when detail_type='attempts' then attempt_status else status end,
      'stages',jsonb_build_object('applyToDispatch',ad,'dispatchToSubmit',ds,'submitToComplete',sc,'applyToComplete',ac))
      ||case when detail_type='attempts' then jsonb_build_object('attemptId',attempt_id,'provider',provider,'providerKind',provider_kind,
            'channel',channel,'attemptSubmittedAt',attempt_submit,'attemptStatusAt',attempt_status_at,'clockBasis',basis,
            'submitToCompleteSeconds',seconds) else '{}'::jsonb end order by applied_at desc,id,order_no,attempt_id) from page_rows),'[]'::jsonb))
    from detail_total) end into result;
  return result;
end;
$report$;
revoke all on function private.payout_stage_report(jsonb,jsonb) from public,anon,authenticated,service_role;

-- On-demand reference for the normal creation-day row in Auto Withdrawal. Use the same
-- NEWAR withdrawal facts as that row. The two timestamps retain the source milliseconds.
create or replace function private.payout_6e_submission_reference(req jsonb,catalog jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $reference$
declare
  requested_site uuid;
  site_zone text;
  launched_at timestamptz;
  first_day date;
  last_day date;
  previous_first date;
  start_at timestamptz;
  previous_at timestamptz;
  end_at timestamptz;
  result jsonb;
begin
  if jsonb_typeof(req) is distinct from 'object' or req->>'operation' is distinct from 'submissionReference'
     or (req-array['operation','platformId','country','dateFrom','dateTo'])<>'{}'::jsonb
     or coalesce(req->>'platformId','')!~*'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     or (req?'country' and req->>'country' is distinct from 'IN')
     or coalesce(req->>'dateFrom','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(req->>'dateTo','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'invalid_submission_reference' using errcode='22023';
  end if;
  requested_site:=(req->>'platformId')::uuid;
  first_day:=(req->>'dateFrom')::date;
  last_day:=(req->>'dateTo')::date;
  if last_day-first_day not between 0 and 30 then
    raise exception 'invalid_stage_range' using errcode='22023';
  end if;
  select cfg.timezone,cfg.launch_at into site_zone,launched_at
    from public.newar_detail_platforms cfg
   where cfg.platform='6ECLUB' and cfg.country_code='IN' and cfg.enabled and cfg.timezone='Asia/Kolkata'
     and exists(select 1 from jsonb_array_elements(catalog->'platforms') p
                 where p->>'id'=requested_site::text and p->>'source'='newar' and p->>'sourceName'=cfg.platform
                   and p->>'scopeGroup'=cfg.country_code and p->>'timezone'=cfg.timezone
                   and coalesce(p->>'reportOnly','false')<>'true');
  if not found then raise exception 'platform_denied' using errcode='42501'; end if;
  previous_first:=first_day-(last_day-first_day+1);
  previous_at:=previous_first::timestamp at time zone site_zone;
  start_at:=first_day::timestamp at time zone site_zone;
  end_at:=(last_day+1)::timestamp at time zone site_zone;

  with periods(label,starts,ends) as (
    values ('current',first_day,last_day),('previous',previous_first,first_day-1)
  ), observed as (
    -- One contiguous index range for both periods. All creation-cohort orders contribute
    -- to total, irrespective of current status or whether a submission has been observed.
    select case when f.created_at>=start_at then 'current' else 'previous' end label,
           case when isfinite(f.created_at) and isfinite(f.submitted_at) and isfinite(f.captured_at)
                  and f.submitted_at>=f.created_at and f.submitted_at<=f.captured_at
                  and f.captured_at<=statement_timestamp()
                then extract(epoch from f.submitted_at-f.created_at) end elapsed
    from private.newar_withdraw_facts f
    where f.platform='6ECLUB' and f.created_at>=greatest(previous_at,launched_at) and f.created_at<end_at
  ), stats as (
    select label,count(*) total,count(elapsed) samples,round(avg(elapsed),3) mean
    from observed group by label
  )
  select jsonb_object_agg(p.label,jsonb_build_object('dateFrom',p.starts,'dateTo',p.ends,'total',coalesce(s.total,0),
           'count',coalesce(s.samples,0),'missing',coalesce(s.total-s.samples,0),'avgSeconds',s.mean))
    into result from periods p left join stats s using(label);
  return result||jsonb_build_object('platformId',requested_site,'platform','6ECLUB','country','IN',
                                    'timezone',site_zone,'basis','source_application_to_submission');
end;
$reference$;
revoke all on function private.payout_6e_submission_reference(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function private.dashboard_payout_stage_analysis_v1(p_page text,p_request jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $entry$
declare
  access jsonb;
  registry jsonb;
  catalog jsonb;
  origin_catalog jsonb;
  required text[]:=array['payout_stage_analysis.view','payout_stage_analysis.query'];
begin
  if p_page is null or p_page not in ('auto_withdraw','payout_stage_analysis')
     or private.application_current_session_allowed('dashboard') is not true
     or (p_page='auto_withdraw' and (coalesce(p_request->>'operation','') not in ('summary','submissionReference')
                                       or coalesce(p_request->>'section','stages')<>'stages'))
     or (p_page<>'auto_withdraw' and p_request->>'operation'='submissionReference') then
    raise exception 'page_action_denied' using errcode='42501';
  end if;
  access:=private.dashboard_role_access();
  registry:=private.dashboard_role_catalog()->'pages';
  if coalesce(access->>'canView','')<>'true' or coalesce(access->>'mode','') not in ('owner','assigned')
     or not exists(select 1 from jsonb_array_elements(registry) p where p->>'id'='payout_stage_analysis'
                   and p->'requests' ?& array['catalog','payoutStageAnalysis'])
     or (p_page='auto_withdraw' and not exists(select 1 from jsonb_array_elements(registry) p where p->>'id'=p_page
                   and p->'requests' ?& array['catalog','autoWithdraw'])) then
    raise exception 'page_action_denied' using errcode='42501';
  end if;
  if access->>'mode'='assigned' then
    if p_request->>'operation'='details' then required:=array_append(required,'payout_stage_analysis.detail'); end if;
    if p_page='auto_withdraw' then required:=required||array['auto_withdraw.view','auto_withdraw.query']; end if;
    if not coalesce((access->'permissions') ?& required,false) then raise exception 'role_permission_denied' using errcode='42501'; end if;
    catalog:=public.dashboard_admin_execute('payout_stage_analysis','{"action":"catalog"}'::jsonb);
    if p_page='auto_withdraw' then
      origin_catalog:=public.dashboard_admin_execute('auto_withdraw','{"action":"catalog"}'::jsonb);
      if jsonb_typeof(catalog->'platforms') is distinct from 'array' or jsonb_typeof(origin_catalog->'platforms') is distinct from 'array' then
        raise exception 'platform_catalog_unavailable' using errcode='42501';
      end if;
      select jsonb_build_object('platforms',coalesce(jsonb_agg(p),'[]'::jsonb)) into catalog
        from jsonb_array_elements(catalog->'platforms') p
        where exists(select 1 from jsonb_array_elements(origin_catalog->'platforms') q
          where q->>'id'=p->>'id' and q->>'scopeGroup'=p->>'scopeGroup' and q->>'source'=p->>'source'
            and q->>'sourceName'=p->>'sourceName' and coalesce(q->>'reportOnly','false')<>'true');
    end if;
  else catalog:=public.dashboard_admin_live_query('{"action":"catalog"}'::jsonb); end if;
  if jsonb_typeof(catalog->'platforms') is distinct from 'array' then raise exception 'platform_catalog_unavailable' using errcode='42501'; end if;
  if p_request->>'operation'='submissionReference' then
    return private.payout_6e_submission_reference(p_request,catalog);
  end if;
  return private.payout_stage_report(p_request,catalog);
end;
$entry$;
revoke all on function private.dashboard_payout_stage_analysis_v1(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.dashboard_payout_stage_analysis_v1(text,jsonb) to authenticated;
create or replace function public.dashboard_payout_stage_analysis_v1(p_page text,p_request jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.dashboard_payout_stage_analysis_v1(p_page,p_request)
$$;
revoke all on function public.dashboard_payout_stage_analysis_v1(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.dashboard_payout_stage_analysis_v1(text,jsonb) to authenticated;
commit;
