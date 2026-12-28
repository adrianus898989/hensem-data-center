-- Source-backed AR Brazil PIX names for the eight verified recharge ledgers.
-- Retain raw channel, permissions and real H88Pay orders. See operations/duoli-uang-deposit-methods.sql
-- for the existing scope-specific report revision policy. No jobs, orders or rates are written.
BEGIN;
SET LOCAL lock_timeout='1500ms';
SET LOCAL statement_timeout='20s';
SET LOCAL jit=off;
CREATE TEMP TABLE pix_targets ON COMMIT DROP AS
 SELECT to_jsonb(c) t,c.scope_group scope,coalesce(c.source='ar' and c.team='M8' and c.scope_group='BR' and c.currency='BRL' and c.timezone='America/Sao_Paulo' and c.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG'),false) affected
 FROM private.prepared_aggregate_native_catalog() c;
CREATE TEMP VIEW pix_revisions AS
 WITH common AS MATERIALIZED (select scope,private.prepared_aggregate_dependency_common(scope) rev from (select distinct scope from pix_targets) s)
 SELECT t->>'id' id,affected,private.prepared_aggregate_dependency(t,rev) dep,rev,
 case when affected or t->>'source_name'='91CLUB' then private.provider_snapshot_dependency_token(t) end snap
 FROM pix_targets join common using(scope);
CREATE TEMP TABLE pix_prev ON COMMIT DROP AS TABLE pix_revisions;
DO $scope$
BEGIN
 IF (select count(*) from pix_prev where affected)<>8 THEN RAISE EXCEPTION 'unexpected AR BR scope'; END IF;
END $scope$;
DO $source$
BEGIN
 IF EXISTS(
   WITH verified AS (
    SELECT b.native_platform site,btrim(c.channel_data->>'channel_name') code,
           min(btrim(c.channel_data->>'provider')) provider,count(distinct btrim(c.channel_data->>'provider')) variants
    FROM pix_targets p JOIN private.ar_middle_channel_platforms b
     ON p.affected AND b.enabled AND b.dashboard_platform_id=(p.t->>'id')::uuid
      AND b.country_code=p.scope AND b.native_platform=p.t->>'source_name'
    JOIN private.ar_middle_channels c USING(source_origin,source_tenant_id)
    JOIN private.ar_middle_channel_sync_state s USING(source_origin,source_tenant_id,order_type,snapshot_id,observed_at)
    WHERE c.is_present AND c.order_type='deposit' AND c.observed_at >= timestamptz '2026-12-28 03:00Z'
    GROUP BY 1,2
   )
   SELECT 1 FROM pix_targets t CROSS JOIN (VALUES ('PIX35','UnivePayBRL'),('PIX16','BestPayBRL'),('PIX34','GdpPayBRL'),('PIX41','QQPayBRL')) x(code,provider)
   LEFT JOIN verified v ON v.site=t.t->>'source_name' AND v.code=x.code
   WHERE t.affected AND (v.variants IS DISTINCT FROM 1 OR v.provider IS DISTINCT FROM x.provider
     OR EXISTS(SELECT FROM private.dashboard_admin_provider_overrides o WHERE o.country IN ('BR','巴西') AND o.platform=t.t->>'source_name' AND o.raw_provider=x.code))
 ) THEN RAISE EXCEPTION 'unconfirmed or conflicting AR merchant channels';END IF;
END $source$;
DO $patch$
DECLARE f regprocedure; src text;
BEGIN
  f:='private.prepared_aggregate_raw_kernel(jsonb,jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='6aff981bebaecb757c7266f2a0921c7c' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
    -- ar_local_amount_known_inline_v1: only the fingerprinted native rule is$old$,$new$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
    -- ar_local_amount_known_inline_v1: only the fingerprinted native rule is$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '80d1aae4ea0e0060cb4dcc49263ee1b4' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_query_raw(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='acb2d504332b9ef631896b45efbbf74c' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
    -- ar_local_amount_known_inline_v1: only the fingerprinted native rule is$old$,$new$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
    -- ar_local_amount_known_inline_v1: only the fingerprinted native rule is$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'f348db0db180aa0070174349c9545fdb' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_analysis_orders_raw(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='cc38a60f9b8391024ded4674dc4d16d6' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
    -- custom_ar_date_union_v1: latency already reads only its successful clock.$old$,$new$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
    -- custom_ar_date_union_v1: latency already reads only its successful clock.$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '2b2b01fe5afeac1f4c6d7011977a8bfd' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_drilldown_raw(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='c3f1089d451d269f385dab8193ca30ae' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
    -- provider_amount_ar_known_inline_v1: only amount matrices expand the$old$,$new$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
    -- provider_amount_ar_known_inline_v1: only amount matrices expand the$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '5df1d180634d38df444fed9b22b86f84' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_member_daily(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='a08d9ef854dfc0e5d51e26cc05e69d79' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
      if v_basis='success' then v_source:=v_source||$q$ and ((a.order_kind='recharge' and a.status='已支付') or (a.order_kind='withdraw' and a.status='已通过'))$q$;end if;$old$,$new$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
      if v_basis='success' then v_source:=v_source||$q$ and ((a.order_kind='recharge' and a.status='已支付') or (a.order_kind='withdraw' and a.status='已通过'))$q$;end if;$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '1831d0dfc702ac7eccb047b5a962a866' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_provider_options(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='95b0912432e86ecec10e8422dcfc1fe5' AND proowner='postgres'::regrole;
  src:=replace(src,$old$nullif(btrim(c.channel_data->>'channel_name'),'') as raw_provider$old$,$new$case when c.order_type='deposit' and p.source='ar' and p.team='M8' and p.scope_group='BR' and p.currency='BRL' and p.timezone='America/Sao_Paulo' and p.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG')
        and btrim(c.channel_data->>'channel_name') in ('PIX35','PIX16','PIX34','PIX41')
        and nullif(btrim(c.channel_data->>'provider'),'') is not null
        then btrim(c.channel_data->>'provider') else nullif(btrim(c.channel_data->>'channel_name'),'') end as raw_provider$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '8970bdb3aaf42dd18199d91d046b1979' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.prepared_aggregate_dependency(jsonb,text)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='8077fc7edfc5668aa5597810bac4376b' AND proowner='postgres'::regrole;
  src:=replace(src,$old$ else previous.token end$old$,$new$ when p_target->>'source'='ar' and p_target->>'team'='M8' and p_target->>'scope_group'='BR' and p_target->>'currency'='BRL' and p_target->>'timezone'='America/Sao_Paulo' and p_target->>'source_name' in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then md5(jsonb_build_array(previous.token,'ar-br-recharge-pix-20261227-v1','80d1aae4ea0e0060cb4dcc49263ee1b4')::text)
 else previous.token end$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'b9ced53b77addd7cc844907d534f0feb' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_withdraw_status_dependency_md5(pg_catalog.pg_proc)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='2618d48681580d6d89e89a100f0529c9' AND proowner='postgres'::regrole;
  src:=replace(src,$old$ -- Only this byte-exact clock lookup$old$,$new$ -- The changed BR recharge projections have a separate target revision.
 -- This compatibility case is specific to the reviewed live detail reader.
 IF p.oid=to_regprocedure('private.dashboard_admin_live_query_raw(jsonb)')
    AND md5(p.prosrc)='f348db0db180aa0070174349c9545fdb' AND pg_get_userbyid(p.proowner)='postgres'
    AND p.proacl::text='{postgres=X/postgres}' AND p.proconfig=ARRAY['search_path=""','jit=off']
    AND p.prolang=(SELECT oid FROM pg_language WHERE lanname='plpgsql') AND p.prosecdef
    AND p.provolatile='s' AND NOT p.proisstrict AND p.proparallel='u' AND NOT p.proleakproof
    AND p.procost=100 AND p.prorows=0 AND NOT p.proretset AND p.pronargdefaults=1
    AND pg_get_function_arguments(p.oid)='p_request jsonb DEFAULT ''{"action": "catalog"}''::jsonb'
    AND pg_get_function_result(p.oid)='jsonb'
 THEN RETURN 'acb2d504332b9ef631896b45efbbf74c'; END IF;
 -- Only this byte-exact clock lookup$new$);
  src:=replace(src,$old$6aff981bebaecb757c7266f2a0921c7c$old$,$new$80d1aae4ea0e0060cb4dcc49263ee1b4$new$);
  src:=replace(src,$old$8077fc7edfc5668aa5597810bac4376b$old$,$new$b9ced53b77addd7cc844907d534f0feb$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'f4b61682f70b5eccf830d03223a40e47' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.prepared_aggregate_dependency_common(text)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='cbef950fb42c7bcbc3233e77c0aadfa3' AND proowner='postgres'::regrole;
  src:=replace(src,$old$2618d48681580d6d89e89a100f0529c9$old$,$new$f4b61682f70b5eccf830d03223a40e47$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '19ce268f0287a6793b224035715e0691' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.provider_snapshot_dependency_token(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='94ef9f460bdcfa3a1804841e0a67f8da' AND proowner='postgres'::regrole;
  src:=replace(src,$old$2618d48681580d6d89e89a100f0529c9$old$,$new$f4b61682f70b5eccf830d03223a40e47$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'ea7ca26fe4759fffe97a6f1ce540fd04' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
END $patch$;
DO $check$
BEGIN
 IF EXISTS (SELECT FROM pix_prev b FULL JOIN pix_revisions a USING(id)
   WHERE b.id IS NULL OR a.id IS NULL OR a.affected IS DISTINCT FROM b.affected
   OR b.rev IS DISTINCT FROM a.rev OR b.snap IS DISTINCT FROM a.snap
   OR b.affected IS DISTINCT FROM (b.dep IS DISTINCT FROM a.dep))
 THEN RAISE EXCEPTION 'non-target revisions changed or old PIX names still current'; END IF;
END $check$;
-- Prove equivalence using submitted counts and amounts from the same order snapshot.
-- Includes payment status, merged providers, nulls and the unchanged raw PIX code.
DO $verify_read$
BEGIN
 IF EXISTS(
 with sites as materialized (select t from pix_targets where affected), grouped as materialized (select s.t->>'source_name' site,private.prepared_aggregate_compute(private.prepared_aggregate_canonical_request(jsonb_build_object('action','aggregate','view','providers','startAt','2026-12-28T03:00:00.000Z','endAt','2026-12-28T08:30:00.000Z','platformId',s.t->>'id','direction','charge','status','all','currency','BRL','offset',0,'limit',20,'successBasis','created'),s.t),s.t) res from sites s), totals as (select site,u.leaf->>'provider' as label,(u.leaf->>'all_count')::bigint n,(u.leaf->>'all_amount')::numeric amt,(u.leaf->>'success_count')::bigint ok,(u.leaf->>'success_amount')::numeric oamt from grouped g cross join lateral jsonb_array_elements(g.res#>'{groups,provider}') u(leaf) where u.leaf->>'direction'='charge'), ledger AS (
 SELECT platform site,case btrim(raw_channel)
   when 'PIX35' then 'UnivePay' when 'PIX16' then 'BestPay'
   when 'PIX34' then 'GDP支付' when 'PIX41' then 'QQPay'
   else private.dashboard_admin_live_provider_canonical('巴西',platform,raw_channel) end label,
   count(*) n,sum(amount) amt,count(*) filter(where status='已支付') ok,coalesce(sum(amount) filter(where status='已支付'),0) oamt
 FROM public.ar_collected_orders
 WHERE country_code='BR' and source_system='AR' and order_kind='recharge'
  and applied_at>=timestamp '2026-12-28' and applied_at<timestamp '2026-12-28 05:30'
  and platform in (select t->>'source_name' from sites)
  and raw_channel in ('PIX35','PIX16','PIX34','PIX41')
 GROUP BY 1,2
 )
 SELECT FROM ledger d FULL JOIN (select * from totals where label in ('UnivePay','BestPay','GDP支付','QQPay')) r using(site,label)
 WHERE (d.n,d.amt,d.ok,d.oamt) IS DISTINCT FROM (r.n,r.amt,r.ok,r.oamt)
 ) THEN RAISE EXCEPTION 'BR PIX source rows do not reconcile by platform and provider'; END IF;
END $verify_read$;
DROP VIEW pix_revisions;
COMMIT;
