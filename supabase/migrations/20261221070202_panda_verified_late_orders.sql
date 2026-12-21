-- Reconcile creation snapshots with later finalized updates without rewriting receipts.
-- Diagnostics contain counts only. Never infer pending withdrawals or a completion time.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';
-- Apply atomically. Any dependency or permission drift aborts the migration.
-- No job, artifact, lease, refresh, source data or grant is touched.
CREATE TEMP TABLE panda_cache_pins ON COMMIT DROP AS
 SELECT p.oid AS id, x.sig, x.pin, to_jsonb(p)-'prosrc' AS attrs
 FROM (VALUES
  ('private.dashboard_admin_panda_range_evidence(text,text,timestamptz,timestamptz)','af178a64713eccb10f42a6df964863ec'),
  ('panda_private.prepared_window(text,text,timestamptz,timestamptz)','4746da53b3fc94c105fe30adf638e0eb'),
  ('private.prepared_aggregate_dependency(jsonb,text)','c7791080b66afb43efea1558170ec6d2'),
  ('private.dashboard_withdraw_status_dependency_md5(pg_catalog.pg_proc)','dd91def8b3f351bd256975048c4c0929'),
  ('private.prepared_aggregate_dependency_common(text)','7d717359cb5b862abfbfb75d9ef75a96'),
  ('private.provider_snapshot_dependency_token(jsonb)','0ad56a8697477ed62dcfea4f167876cc')
 ) x(sig,pin) JOIN pg_proc p ON p.oid=x.sig::regprocedure
 WHERE md5(p.prosrc)=x.pin AND pg_get_userbyid(p.proowner)='postgres'
   AND p.proacl::text='{postgres=X/postgres}' AND NOT p.prosecdef AND p.provolatile='s';
DO $guard$
BEGIN
 IF (SELECT count(*) FROM pg_temp.panda_cache_pins)<>6 THEN
  RAISE EXCEPTION 'Panda cache contract drift';
 END IF;
END;$guard$;

-- Evaluate each common token once. The provider snapshot catalog has no Panda target.
CREATE TEMP VIEW panda_cache_state AS
 WITH targets AS MATERIALIZED (
  SELECT to_jsonb(n) AS t, CASE WHEN source='game66' THEN 'IN' ELSE scope_group END AS scope
  FROM private.prepared_aggregate_native_catalog() n
 ), scopes AS MATERIALIZED (
  SELECT scope,private.prepared_aggregate_dependency_common(scope) AS token
  FROM (SELECT DISTINCT scope FROM targets) s
 )
 SELECT 'common' AS kind,scope AS k,token,false AS affected FROM scopes
 UNION ALL SELECT 'target',t::text,private.prepared_aggregate_dependency(t,token),t->>'source'='panda'
 FROM targets JOIN scopes USING(scope)
 UNION ALL SELECT 'provider','IN',private.provider_snapshot_dependency_token('{}'::jsonb),false;
CREATE TEMP TABLE panda_cache_before ON COMMIT DROP AS TABLE pg_temp.panda_cache_state;

CREATE OR REPLACE FUNCTION private.dashboard_admin_panda_range_evidence(p_label text, p_direction text, p_start timestamp with time zone, p_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare v_platform text;v_type text;v_count bigint;v_seen timestamptz;v_covered boolean;v_receipts bigint;v_observed timestamptz;v_budget boolean; v_missing bigint; v_extra bigint; v_late bigint; v_gap boolean; v_mismatch boolean;
begin
 if p_direction not in('charge','withdraw') or p_start is null or p_end is null
  or not isfinite(p_start) or not isfinite(p_end) or p_start>=p_end then
  raise exception using errcode='22023',message='invalid_panda_coverage_scope';end if;
 select platform into strict v_platform from panda_private.order_scopes
  where platform_label=p_label and country_code='BR' and region_id=1 and currency='BRL';
 v_type:=case p_direction when 'charge' then 'deposit' else 'reviewed_withdrawal' end;
 select count(*),max(received_at) into v_count,v_seen from (select received_at from public.panda_order_details
  where platform=v_platform and direction=v_type and created_at>=p_start and created_at<p_end limit 250001) bounded;
 if v_count>250000 then return jsonb_build_object('direction',p_direction,'startAt',p_start,'endAt',p_end,
  'timeBasis','created_at','statisticBasis','current_stored_status','count',null,'rowCountLowerBound',250001,
  'received',true,'complete',false,'zeroConfirmed',false,'latestCollectedAt',null,'seen',null,
  'createdCoverageAvailable',true,'verificationBudgetExceeded',true,'status','received',
  'coverageScope',case when p_direction='withdraw' then 'reviewed_withdrawal_list_only' else 'deposit_orders' end,
  'evidence','panda_coverage_verification_budget_exceeded');end if;
 with received as materialized (
  select r.* from public.panda_order_coverage_receipts r join panda_private.order_scans s on s.scan_id=r.scan_id
   and s.platform=r.platform and s.direction=r.direction and s.window_axis=r.window_axis
   and s.window_start=r.window_start and s.window_end=r.window_end and s.observed_at=r.observed_at
  where r.platform=v_platform and r.direction=v_type and r.window_axis='created_at'
   and r.row_axis_bounds_verified and r.coverage_kind='row_axis_verified' and s.finalized_at<=statement_timestamp()
   and r.expected_count>=0 and r.window_start<r.window_end and r.window_start<p_end and r.window_end>p_start
   and isfinite(r.window_start) and isfinite(r.window_end) and r.window_end<=r.observed_at
   and r.observed_at<=statement_timestamp() and r.received_at<=statement_timestamp()
 ), candidates as materialized (
  -- Cumulative half-hour receipts overlap. Prefer a containing, newer/equal
  -- scan and reconcile it once. If it fails, return partial rather than retry
  -- hundreds of redundant historical scans during the same page read.
  select c.* from received c where not exists(select 1 from received n
   where n.scan_id<>c.scan_id and n.window_start<=c.window_start and n.window_end>=c.window_end
    and n.observed_at>=c.observed_at
    and (n.window_start<c.window_start or n.window_end>c.window_end or n.observed_at>c.observed_at or n.scan_id>c.scan_id))
 ), budget as (
  select count(*)<=64 and coalesce(sum(expected_count),0)<=250000 as allowed,
   not coalesce(range_agg(tstzrange(window_start,window_end,'[)')) @> tstzrange(p_start,p_end,'[)'),false) as gap
  from candidates
 ), scoped as materialized (
  select c.* from candidates c where (select allowed from budget)
 ), checks as materialized (
  -- Keep the creation scan immutable. Rebuild the exact sorted member digest
  -- used at ingestion. A missing member list is not a missing business order.
  select c.scan_id, x.* from scoped c cross join lateral (
   with members as materialized (
    select order_id,axis_value from panda_private.order_scan_members
    where scan_id=c.scan_id limit c.expected_count+1
   ), manifest as (
    select count(*)=c.expected_count and
     encode(sha256(convert_to('['||coalesce(string_agg(to_jsonb(m.order_id)::text,',' order by m.order_id collate "C"),'')||']','UTF8')),'hex')=c.member_ids_hash
     and count(*) filter(where m.axis_value is null or m.axis_value<c.window_start or m.axis_value>=c.window_end)=0 as ok
    from members m
   ), actual as (
    select d.order_id,d.created_at,d.source_updated_at,d.observed_at,d.row_hash
    from public.panda_order_details d where d.platform=v_platform and d.direction=v_type
     and d.created_at>=c.window_start and d.created_at<c.window_end limit c.expected_count+8193
   ), diff as materialized (
    -- Compare both ways even when the two counts agree.
    select m.order_id as original,d.order_id as stored,m.axis_value
    from members m full join actual d on d.order_id=m.order_id
    where m.order_id is null or d.order_id is null or m.axis_value is distinct from d.created_at
   )
   select (select ok from manifest) as trusted,
    (select count(*) from diff where original is null)>8192 as excess,
    array(select original from diff where original is not null and stored is null and axis_value>=p_start and axis_value<p_end and not exists (
     select 1 from public.panda_order_details o
     where o.platform=v_platform and o.direction=v_type and o.order_id=original
    )) as missing_ids,
    (select count(*) from diff where original is not null) as original_diffs,
    array(select stored from diff where original is null) as extra_ids
  ) x
 ), limits as (
  select allowed and not exists(select from checks where excess)
   and (select coalesce(sum(cardinality(extra_ids)),0)<=8192 from checks) as allowed,gap from budget
 ), extras as materialized (
  select c.scan_id,id,d.created_at>=p_start and d.created_at<p_end as in_scope,
   -- The ingestion hash binds the entire current row, including the original
   -- creation time, currency, amount and observation. A newer detail alone,
   -- an open batch, or a later scan for another merchant is not proof.
   case when d.observed_at>c.observed_at then exists(
    select 1 from public.panda_order_coverage_receipts r
    join panda_private.order_scans s on s.scan_id=r.scan_id and s.platform=r.platform
     and s.direction=r.direction and s.window_axis=r.window_axis and s.observed_at=r.observed_at
     and s.window_start=r.window_start and s.window_end=r.window_end
    join panda_private.order_scan_members m on m.scan_id=r.scan_id and m.order_id=d.order_id and m.row_hash=d.row_hash
    where r.platform=v_platform and r.direction=v_type and r.observed_at=d.observed_at
     and r.observed_at<=statement_timestamp() and r.received_at<=statement_timestamp()
     and s.finalized_at<=statement_timestamp() and r.expected_count>0
     and r.window_start<r.window_end and r.window_end<=r.observed_at and r.window_end>d.created_at
     and r.window_start>d.created_at-interval '768 hours' and r.window_start<d.observed_at
     and r.window_axis=case when v_type='deposit' then 'source_updated_at' else 'completed_at' end
     and case when v_type='deposit' then
      r.row_axis_bounds_verified and r.coverage_kind='row_axis_verified'
      and m.axis_value=d.source_updated_at and m.axis_value>=r.window_start and m.axis_value<r.window_end
     else
      -- Reviewed-list membership only. This is not a completion timestamp.
      not r.row_axis_bounds_verified and r.coverage_kind='source_query_membership' and m.axis_value is null
     end
   ) else false end as proved
  from scoped c join checks k using(scan_id) cross join lateral unnest(k.extra_ids) id
  join public.panda_order_details d on d.platform=v_platform and d.direction=v_type and d.order_id=id
  where k.trusted and (select allowed from limits)
 ), invalid as materialized (
  select scan_id from checks where trusted is not true or original_diffs>0
  union select scan_id from extras where not proved
 ), valid as (
  select c.* from scoped c where (select allowed from limits)
   and not exists(select from invalid i where i.scan_id=c.scan_id)
 )
 select (select not gap and allowed from limits) and not exists(select from invalid),
  count(*),max(observed_at),greatest(v_seen,max(received_at)),
  (select allowed from limits),(select gap from limits),
  exists(select from checks where trusted is not true or original_diffs<>cardinality(missing_ids)) or exists(select from extras where not proved and not in_scope),
  (select count(distinct id) from checks cross join lateral unnest(missing_ids) id where trusted),
  (select count(distinct id) from extras where proved and in_scope),(select count(distinct id) from extras where not proved and in_scope)
 into v_covered,v_receipts,v_observed,v_seen,v_budget,v_gap,v_mismatch,v_missing,v_late,v_extra from valid;
 return jsonb_build_object('direction',p_direction,'startAt',p_start,'endAt',p_end,
 'timeBasis','created_at','statisticBasis','current_stored_status','count',v_count,'received',v_count>0 or v_covered,
 'complete',v_covered,'zeroConfirmed',v_covered and v_count=0,'latestCollectedAt',v_seen,'seen',v_seen,
 'lastVerifiedObservationAt',v_observed,'verifiedReceipts',v_receipts,'verificationBudgetExceeded',not v_budget,
 'createdCoverageAvailable',true,'coverageScope',case when p_direction='withdraw' then 'reviewed_withdrawal_list_only' else 'deposit_orders' end,
 'missingOrderCount',case when v_budget then v_missing end,
 'lateOrderCount',case when v_budget then v_late end,
 'unmatchedOrderCount',case when v_budget then v_extra end,
 'receiptGap',v_gap,'receiptMismatch',case when v_budget then v_mismatch end,
 'status',case when v_covered and v_count=0 then 'zero_complete' when v_covered then 'complete' when v_count>0 then 'received' else 'unverified' end,
 'evidence',case when v_covered and v_count=0 then 'panda_created_receipts_zero_confirmed'
  when v_covered then 'panda_created_receipts_complete' when not v_budget then 'panda_coverage_verification_budget_exceeded' else 'panda_created_receipts_incomplete' end);
end;$function$;


-- Version the Panda target only. Keep the pre-existing strict normalization of
-- shared dependencies for precisely these reviewed definitions and attributes.
DO $cache$
DECLARE
 evidence CONSTANT text:='private.dashboard_admin_panda_range_evidence(text,text,timestamptz,timestamptz)';
 target CONSTANT text:='private.prepared_aggregate_dependency(jsonb,text)';
 helper CONSTANT text:='private.dashboard_withdraw_status_dependency_md5(pg_catalog.pg_proc)';
 marker CONSTANT text:=' IF p.oid=to_regprocedure(''private.prepared_aggregate_dependency(jsonb,text)'') THEN';
 old_helper CONSTANT text:='dd91def8b3f351bd256975048c4c0929';
 ddl text; new_evidence text; new_target text; new_helper text; attr_hash text; c record;
BEGIN
 SELECT md5(prosrc),md5((to_jsonb(p)-ARRAY['oid','prosrc'])::text)
 INTO STRICT new_evidence,attr_hash FROM pg_proc p WHERE oid=evidence::regprocedure;
 IF new_evidence='af178a64713eccb10f42a6df964863ec' THEN RAISE EXCEPTION 'Panda verifier unchanged'; END IF;
 IF EXISTS(SELECT FROM pg_temp.panda_cache_pins x LEFT JOIN pg_proc p ON p.oid=x.id
  WHERE x.attrs IS DISTINCT FROM to_jsonb(p)-'prosrc' OR x.sig<>evidence AND x.pin IS DISTINCT FROM md5(p.prosrc))
 THEN RAISE EXCEPTION 'Unexpected cache function or permission change'; END IF;

 ddl:=pg_get_functiondef(target::regprocedure);
 EXECUTE replace(ddl,'''pandaPrefixContract'',1,',format('''pandaPrefixContract'',2,''createdReceiptVerifier'',%L,',new_evidence));
 SELECT md5(prosrc) INTO STRICT new_target FROM pg_proc WHERE oid=target::regprocedure;
 ddl:=pg_get_functiondef(helper::regprocedure);
 ddl:=replace(ddl,'c7791080b66afb43efea1558170ec6d2',new_target);
 EXECUTE replace(ddl,marker,format($branch$ IF p.oid=to_regprocedure(%L) THEN
  IF md5(p.prosrc)=%L AND md5((to_jsonb(p)-ARRAY['oid','prosrc'])::text)=%L
  THEN RETURN 'af178a64713eccb10f42a6df964863ec'; END IF;
  RETURN md5(p.prosrc);
 END IF;
$branch$,evidence,new_evidence,attr_hash)||marker);
 SELECT md5(prosrc) INTO STRICT new_helper FROM pg_proc WHERE oid=helper::regprocedure;
 FOR c IN SELECT * FROM pg_temp.panda_cache_pins WHERE sig IN
   ('private.prepared_aggregate_dependency_common(text)','private.provider_snapshot_dependency_token(jsonb)')
 LOOP
  ddl:=pg_get_functiondef(c.id);
  IF length(ddl)-length(replace(ddl,old_helper,''))<>32 THEN RAISE EXCEPTION 'Cache caller drift %',c.sig; END IF;
  EXECUTE replace(ddl,old_helper,new_helper);
 END LOOP;
 IF EXISTS(SELECT FROM pg_temp.panda_cache_pins x LEFT JOIN pg_proc p ON p.oid=x.id
  WHERE x.attrs IS DISTINCT FROM to_jsonb(p)-'prosrc')
 THEN RAISE EXCEPTION 'Cache function attributes changed'; END IF;
 IF NOT EXISTS(SELECT FROM pg_temp.panda_cache_before WHERE affected)
 OR EXISTS(SELECT FROM pg_temp.panda_cache_before b FULL JOIN pg_temp.panda_cache_state a USING(kind,k)
  WHERE b.token IS NULL OR a.token IS NULL OR b.affected IS DISTINCT FROM a.affected
  OR b.affected IS DISTINCT FROM (b.token<>a.token))
 THEN RAISE EXCEPTION 'Expected only Panda target dependency changes'; END IF;
END;$cache$;
DROP VIEW pg_temp.panda_cache_state;
