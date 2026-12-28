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
DO $patch$
DECLARE f regprocedure; src text;
BEGIN
  f:='private.prepared_aggregate_raw_kernel(jsonb,jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='80d1aae4ea0e0060cb4dcc49263ee1b4' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
    -- ar_local_amount_known_inline_v1: only the fingerprinted native rule is$old$,$new$$q$;
    -- ar_local_amount_known_inline_v1: only the fingerprinted native rule is$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '6aff981bebaecb757c7266f2a0921c7c' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_query_raw(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='f348db0db180aa0070174349c9545fdb' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
    -- ar_local_amount_known_inline_v1: only the fingerprinted native rule is$old$,$new$$q$;
    -- ar_local_amount_known_inline_v1: only the fingerprinted native rule is$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'acb2d504332b9ef631896b45efbbf74c' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_analysis_orders_raw(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='2b2b01fe5afeac1f4c6d7011977a8bfd' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
    -- custom_ar_date_union_v1: latency already reads only its successful clock.$old$,$new$$q$;
    -- custom_ar_date_union_v1: latency already reads only its successful clock.$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'cc38a60f9b8391024ded4674dc4d16d6' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_drilldown_raw(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='5df1d180634d38df444fed9b22b86f84' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
    -- provider_amount_ar_known_inline_v1: only amount matrices expand the$old$,$new$$q$;
    -- provider_amount_ar_known_inline_v1: only amount matrices expand the$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'c3f1089d451d269f385dab8193ca30ae' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_member_daily(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='1831d0dfc702ac7eccb047b5a962a866' AND proowner='postgres'::regrole;
  src:=replace(src,$old$$q$;
    -- br_ar_pix_dec27: route by local application day before fees, joins and filters.
    if v_platform.source='ar' and v_platform.team='M8' and v_platform.scope_group='BR' and v_platform.currency='BRL' and v_platform.timezone='America/Sao_Paulo' and v_platform.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then
      v_source:=replace(v_source,$pix_raw$else coalesce(nullif(btrim(a.raw_channel),''),$pix_raw$,
        $pix_name$when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX35' then 'UnivePay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX16' then 'BestPay'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX34' then 'GDP支付'
          when a.order_kind='recharge' and a.applied_at>=timestamp '2026-12-27' and btrim(a.raw_channel)='PIX41' then 'QQPay'
          else coalesce(nullif(btrim(a.raw_channel),''),$pix_name$);
    end if;
      if v_basis='success' then v_source:=v_source||$q$ and ((a.order_kind='recharge' and a.status='已支付') or (a.order_kind='withdraw' and a.status='已通过'))$q$;end if;$old$,$new$$q$;
      if v_basis='success' then v_source:=v_source||$q$ and ((a.order_kind='recharge' and a.status='已支付') or (a.order_kind='withdraw' and a.status='已通过'))$q$;end if;$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'a08d9ef854dfc0e5d51e26cc05e69d79' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_admin_live_provider_options(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='8970bdb3aaf42dd18199d91d046b1979' AND proowner='postgres'::regrole;
  src:=replace(src,$old$case when c.order_type='deposit' and p.source='ar' and p.team='M8' and p.scope_group='BR' and p.currency='BRL' and p.timezone='America/Sao_Paulo' and p.source_name in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG')
        and btrim(c.channel_data->>'channel_name') in ('PIX35','PIX16','PIX34','PIX41')
        and nullif(btrim(c.channel_data->>'provider'),'') is not null
        then btrim(c.channel_data->>'provider') else nullif(btrim(c.channel_data->>'channel_name'),'') end as raw_provider$old$,$new$nullif(btrim(c.channel_data->>'channel_name'),'') as raw_provider$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '95b0912432e86ecec10e8422dcfc1fe5' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.prepared_aggregate_dependency(jsonb,text)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='b9ced53b77addd7cc844907d534f0feb' AND proowner='postgres'::regrole;
  src:=replace(src,$old$ when p_target->>'source'='ar' and p_target->>'team'='M8' and p_target->>'scope_group'='BR' and p_target->>'currency'='BRL' and p_target->>'timezone'='America/Sao_Paulo' and p_target->>'source_name' in ('POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG') then md5(jsonb_build_array(previous.token,'ar-br-recharge-pix-20261227-v1','80d1aae4ea0e0060cb4dcc49263ee1b4')::text)
 else previous.token end$old$,$new$ else previous.token end$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '8077fc7edfc5668aa5597810bac4376b' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.dashboard_withdraw_status_dependency_md5(pg_catalog.pg_proc)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='f4b61682f70b5eccf830d03223a40e47' AND proowner='postgres'::regrole;
  src:=replace(src,$old$ -- The changed BR recharge projections have a separate target revision.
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
 -- Only this byte-exact clock lookup$old$,$new$ -- Only this byte-exact clock lookup$new$);
  src:=replace(src,$old$80d1aae4ea0e0060cb4dcc49263ee1b4$old$,$new$6aff981bebaecb757c7266f2a0921c7c$new$);
  src:=replace(src,$old$b9ced53b77addd7cc844907d534f0feb$old$,$new$8077fc7edfc5668aa5597810bac4376b$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '2618d48681580d6d89e89a100f0529c9' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.prepared_aggregate_dependency_common(text)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='19ce268f0287a6793b224035715e0691' AND proowner='postgres'::regrole;
  src:=replace(src,$old$f4b61682f70b5eccf830d03223a40e47$old$,$new$2618d48681580d6d89e89a100f0529c9$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM 'cbef950fb42c7bcbc3233e77c0aadfa3' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
  f:='private.provider_snapshot_dependency_token(jsonb)'::regprocedure;
  SELECT pg_get_functiondef(f) INTO STRICT src FROM pg_proc
   WHERE oid=f AND md5(prosrc)='ea7ca26fe4759fffe97a6f1ce540fd04' AND proowner='postgres'::regrole;
  src:=replace(src,$old$f4b61682f70b5eccf830d03223a40e47$old$,$new$2618d48681580d6d89e89a100f0529c9$new$);
  EXECUTE src;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=f) IS DISTINCT FROM '94ef9f460bdcfa3a1804841e0a67f8da' THEN RAISE EXCEPTION 'unexpected revision of %', f; END IF;
END $patch$;
DO $check$
BEGIN
 IF EXISTS (SELECT FROM pix_prev b FULL JOIN pix_revisions a USING(id)
   WHERE b.id IS NULL OR a.id IS NULL OR a.affected IS DISTINCT FROM b.affected
   OR b.rev IS DISTINCT FROM a.rev OR b.snap IS DISTINCT FROM a.snap
   OR b.affected IS DISTINCT FROM (b.dep IS DISTINCT FROM a.dep))
 THEN RAISE EXCEPTION 'non-target revisions changed or old PIX names still current'; END IF;
END $check$;
DROP VIEW pix_revisions;
COMMIT;
