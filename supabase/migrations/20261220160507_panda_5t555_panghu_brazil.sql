-- Add 5T555 as a separate Brazil merchant. 5V555 supplies only the
-- approved Panghu audience and existing Panda collector identities.
-- All inserts, grants to existing collectors and catalog changes are atomic.
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '25s';
DO $enroll$
DECLARE
  c record;
  ref_count int;
  was jsonb;
  updated_roster jsonb;
  old_tokens jsonb;
  new_tokens jsonb;
  old_provider text;
  old_contract boolean;
  old_perms jsonb;
  new_perms jsonb;
  old_live constant text := '9423bd69a95d21c9e6740c6709492395';
  accepted text := '';
  branches text := '';
  attrs jsonb;
  marker constant text := ' -- Exact recent-query serving policy does not change financial computation.';
  new_live text;
  before_helper text;
  after_helper text;
  ddl text;
  signature regprocedure;
  previous text;
  key_name constant text := 'platform_5t555';
  label constant text := '5T555';
  src_tenant constant bigint := 5333674;
BEGIN
  IF EXISTS (SELECT 1 FROM panda_private.order_scopes
      WHERE lower(platform) IN (key_name,'platform_16562') OR upper(btrim(platform_label))=label OR tenant_id=src_tenant)
     OR EXISTS (SELECT 1 FROM public.panda_config_targets WHERE upper(btrim(platform))=label OR source_tenant_id=src_tenant)
     OR EXISTS (SELECT 1 FROM public.dashboard_platform_team_map WHERE upper(btrim(platform_name))=label OR upper(btrim(source_platform))=label)
     OR EXISTS (SELECT 1 FROM private.prepared_aggregate_native_catalog() WHERE upper(btrim(name))=label OR upper(btrim(source_name))=label)
  THEN RAISE EXCEPTION '5T555 already registered or merchant identities conflict'; END IF;

  IF NOT EXISTS (SELECT 1 FROM panda_private.order_scopes WHERE platform='platform_985'
      AND platform_label='5V555' AND tenant_id=4965667 AND region_id=1 AND currency='BRL' AND country_code='BR')
     OR NOT EXISTS (SELECT 1 FROM public.panda_config_targets WHERE platform='5V555'
      AND country_code='BR' AND source_tenant_id=4965667 AND source_region_id=1 AND timezone='Etc/GMT+3')
  THEN RAISE EXCEPTION '5V555 reference changed'; END IF;
  SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) INTO was
    FROM private.prepared_aggregate_native_catalog() t WHERE source='panda';
  IF jsonb_array_length(was) IS DISTINCT FROM 54 THEN RAISE EXCEPTION 'Panda roster changed'; END IF;
  SELECT jsonb_object_agg(s,private.prepared_aggregate_dependency_common(s)) INTO old_tokens
    FROM unnest(array['BR','BR_PANGHU','IN','ID','VN']) s;
  old_provider := private.provider_snapshot_dependency_token('{}'::jsonb);
  old_contract := private.provider_snapshot_kernel_contract_current();

  SELECT jsonb_object_agg(oid::text,to_jsonb(p)-ARRAY['prosrc']) INTO old_perms
    FROM pg_proc p WHERE pronamespace='private'::regnamespace AND proname=ANY(ARRAY[
     'dashboard_data_group','dashboard_admin_live_is_panghu_platform','dashboard_admin_live_platforms',
     'prepared_aggregate_native_catalog','provider_snapshot_kernel_contract_current','submission_cohort_semantic',
     'prepared_aggregate_dependency_common','provider_snapshot_dependency_token','dashboard_withdraw_status_dependency_md5']);
  INSERT INTO panda_private.order_scopes(platform,platform_label,country_code,tenant_id,region_id,currency)
    VALUES(key_name,label,'BR',src_tenant,1,'BRL');
  INSERT INTO public.panda_config_targets(country_code,platform,country_name,timezone,currency,source_tenant_id,source_region_id)
    VALUES('BR',label,'巴西','Etc/GMT+3','BRL',src_tenant,1);
  INSERT INTO public.dashboard_platform_team_map(team_name,system_name,source_system,country_name,country_code,
        source_country,platform_name,source_platform,active,metadata)
    SELECT team_name,system_name,source_system,country_name,country_code,source_country,label,label,true,
      jsonb_build_object('assignment_scope','source_ownership','country_iso_code','BR','permission_group','BR_PANGHU',
        'source_basis','explicit_panghu_5t555','assignment_confirmation','owner_2026-12-20') ||
      CASE WHEN source_system='PANDA' THEN jsonb_build_object('collector_country_code','BR')
           ELSE jsonb_build_object('native_system_verified',false) END
    FROM public.dashboard_platform_team_map
    WHERE active AND team_name='胖虎' AND country_code='BR_PANGHU' AND country_name='巴西'
     AND source_platform='5V555' AND platform_name='5V555'
     AND (source_system,source_country,system_name) IN (('PANDA','巴西','熊猫后台'),('REPORT','胖虎巴西','源日报'));
  GET DIAGNOSTICS ref_count=ROW_COUNT;
  IF ref_count<>2 THEN RAISE EXCEPTION 'Missing Panda or daily Panghu mapping'; END IF;

  -- Do not issue a new secret, modify account permissions or enable expired clients.
  INSERT INTO panda_private.order_credential_scopes(credential_id,platform,direction)
    SELECT s.credential_id,key_name,s.direction FROM panda_private.order_credential_scopes s
    JOIN panda_private.order_credentials a USING(credential_id)
    WHERE a.enabled AND (a.expires_at IS NULL OR a.expires_at>now())
      AND s.platform='platform_985' AND s.direction IN ('deposit','reviewed_withdrawal');
  GET DIAGNOSTICS ref_count=ROW_COUNT;
  IF ref_count<>2 OR (SELECT count(DISTINCT credential_id) FROM panda_private.order_credential_scopes
      WHERE platform=key_name)<>1 THEN RAISE EXCEPTION 'Expected one active Panda order collector with two directions'; END IF;
  UPDATE public.panda_config_credentials SET allowed_targets=array_append(allowed_targets,'BR:5T555'::text)
    WHERE active AND (expires_at IS NULL OR expires_at>now()) AND 'BR:5V555'=ANY(allowed_targets)
      AND NOT ('BR:5T555'=ANY(allowed_targets));
  GET DIAGNOSTICS ref_count=ROW_COUNT;
  IF ref_count<>1 THEN RAISE EXCEPTION 'Expected one active Panda config collector'; END IF;
  UPDATE public.withdraw_reasons_credentials
    SET allowed_scopes=allowed_scopes||'[{"platform":"5T555","country_code":"BR"}]'::jsonb
    WHERE source_system='PANDA' AND NOT revoked AND (expires_at IS NULL OR expires_at>now())
      AND allowed_scopes @> '[{"platform":"5V555","country_code":"BR"}]'::jsonb
      AND NOT allowed_scopes @> '[{"platform":"5T555","country_code":"BR"}]'::jsonb;
  GET DIAGNOSTICS ref_count=ROW_COUNT;
  IF ref_count<>1 THEN RAISE EXCEPTION 'Expected one active Panda reasons collector'; END IF;

  -- Only the enrolled name is added to the two scope checks and two signed catalogs.
  -- Pin the revised live catalog in both strict consumers without changing any other pin.
  FOR c IN SELECT * FROM (VALUES
    (1,'private.dashboard_data_group(text,text)','05cccb401a8b4981ef2ab837567bb5a1',
     $a$'5V555','58EE'$a$,$a$'5V555','5T555','58EE'$a$,true),
    (2,'private.dashboard_admin_live_is_panghu_platform(text)','58bf8e9909145a4fc20287cf1962298f',
     $a$'5V555','58EE'$a$,$a$'5V555','5T555','58EE'$a$,false),
    (3,'private.dashboard_admin_live_platforms()',old_live,
     $a$'platform_985','platform_987'$a$,$a$'platform_985','platform_5t555','platform_987'$a$,true),
    (4,'private.prepared_aggregate_native_catalog()','4b8e641209627af9e5a19c18b5af3213',
     $a$'platform_985','platform_987'$a$,$a$'platform_985','platform_5t555','platform_987'$a$,true),
    (5,'private.provider_snapshot_kernel_contract_current()','ca71c9502e56d6ed439f069a9bb0be1d',old_live,NULL,true),
    (6,'private.submission_cohort_semantic(jsonb)','90ca1e06e4a2d2254118e58951698e65',old_live,NULL,false)
  ) x(seq,sig,expected,needle,replacement,per_target) ORDER BY seq LOOP
    signature:=c.sig::regprocedure;
    SELECT pg_get_functiondef(p.oid),md5(p.prosrc) INTO STRICT ddl,previous FROM pg_proc p WHERE p.oid=signature;
    IF previous<>c.expected OR length(ddl)-length(replace(ddl,c.needle,''))<>length(c.needle)
       OR coalesce(c.replacement,new_live) IS NULL THEN RAISE EXCEPTION 'Review changed routine %',signature; END IF;
    EXECUTE replace(ddl,c.needle,coalesce(c.replacement,new_live));
    SELECT jsonb_build_object('bodyMd5',md5(p.prosrc),'owner',pg_get_userbyid(p.proowner),'acl',p.proacl::text,'config',p.proconfig,'securityDefiner',p.prosecdef,'volatility',p.provolatile,'strict',p.proisstrict,'parallel',p.proparallel,'leakproof',p.proleakproof,'cost',p.procost,'rows',p.prorows,'language',(select lanname from pg_language where oid=p.prolang),'args',pg_get_function_arguments(p.oid),'result',pg_get_function_result(p.oid)) INTO STRICT attrs FROM pg_proc p WHERE p.oid=signature;
    IF c.seq=3 THEN new_live:=attrs->>'bodyMd5'; END IF;
    -- Preserve the already computed per-platform results only for this exact
    -- catalog addition. A different source, owner, signature or grants must miss.
    -- The new merchant always has its own UUID. The common token is not a scope.
    IF c.per_target THEN
      accepted:=accepted||format('to_regprocedure(%L),',c.sig);
      branches:=branches||format(E' IF p.oid=to_regprocedure(%L) AND actual=%L::jsonb THEN RETURN %L; END IF;\n',
                                 c.sig,attrs,previous);
    END IF;
  END LOOP;

  signature:='private.dashboard_withdraw_status_dependency_md5(pg_catalog.pg_proc)'::regprocedure;
  SELECT pg_get_functiondef(oid),md5(prosrc) INTO STRICT ddl,before_helper FROM pg_proc WHERE oid=signature;
  IF before_helper<>'4fb5915669754ca50d6fe8a7e3660f6d' OR length(ddl)-length(replace(ddl,marker,''))<>length(marker)
  THEN RAISE EXCEPTION 'Review changed exact cache compatibility definitions'; END IF;
  ddl:=replace(ddl,'IF NOT coalesce(p.oid=ANY(ARRAY[','IF NOT coalesce(p.oid=ANY(ARRAY['||accepted);
  EXECUTE replace(ddl,marker,E' -- 5T555: additive catalog only. Unrecognized definitions retain real revisions.\n'||branches||marker);
  SELECT md5(prosrc) INTO STRICT after_helper FROM pg_proc WHERE oid=signature;

  FOR c IN SELECT * FROM (VALUES
    ('private.prepared_aggregate_dependency_common(text)','83d1eb11fb3c22e72859e51ed04f4473'),
    ('private.provider_snapshot_dependency_token(jsonb)','674044461463d0aeadd58c86349396e8')
  ) x(sig,expected) LOOP
    signature:=c.sig::regprocedure;
    SELECT pg_get_functiondef(oid),md5(prosrc) INTO STRICT ddl,previous FROM pg_proc WHERE oid=signature;
    IF previous<>c.expected OR length(ddl)-length(replace(ddl,before_helper,''))<>length(before_helper)
    THEN RAISE EXCEPTION 'Review changed dependency caller %',signature; END IF;
    EXECUTE replace(ddl,before_helper,after_helper);
  END LOOP;

  SELECT jsonb_object_agg(oid::text,to_jsonb(p)-ARRAY['prosrc']) INTO new_perms
    FROM pg_proc p WHERE pronamespace='private'::regnamespace AND proname=ANY(ARRAY[
     'dashboard_data_group','dashboard_admin_live_is_panghu_platform','dashboard_admin_live_platforms',
     'prepared_aggregate_native_catalog','provider_snapshot_kernel_contract_current','submission_cohort_semantic',
     'prepared_aggregate_dependency_common','provider_snapshot_dependency_token','dashboard_withdraw_status_dependency_md5']);
  IF old_perms IS DISTINCT FROM new_perms THEN RAISE EXCEPTION 'Function attributes changed'; END IF;
  SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) INTO updated_roster
    FROM private.prepared_aggregate_native_catalog() t WHERE source='panda' AND name IS DISTINCT FROM label;
  IF was IS DISTINCT FROM updated_roster OR
    (SELECT count(*) FROM private.prepared_aggregate_native_catalog() WHERE name=label)<>1 OR
    NOT EXISTS (SELECT 1 FROM private.prepared_aggregate_native_catalog() WHERE name=label AND source_name=label
      AND source='panda' AND team='胖虎' AND scope_group='BR_PANGHU' AND currency='BRL' AND timezone='America/Sao_Paulo'
      AND id=md5('panda:BR:'||key_name)::uuid)
  THEN RAISE EXCEPTION 'Expected exactly one independent new Panghu target'; END IF;

  IF private.dashboard_admin_live_is_panghu_platform(label) IS NOT TRUE
     OR private.dashboard_data_group('BR',label) IS DISTINCT FROM 'BR_PANGHU'
     OR private.dashboard_scope_allows('{"mode":"selected","countries":["BR_PANGHU"]}','BR',label) IS NOT TRUE
     OR private.dashboard_scope_allows('{"mode":"selected","countries":["BR"]}','BR',label) IS NOT FALSE
     OR private.dashboard_scope_allows('{"mode":"selected","countries":["BR_PANGHU"],"platforms":[{"country":"BR_PANGHU","platform":"5V555"}]}','BR',label) IS NOT FALSE
     OR private.dashboard_scope_allows('{"mode":"selected","countries":["BR_PANGHU"],"platforms":[{"country":"BR_PANGHU","platform":"5T555"}]}','BR',label) IS NOT TRUE
  THEN RAISE EXCEPTION '5T555 scope leak or authorization mismatch'; END IF;

  SELECT jsonb_object_agg(s,private.prepared_aggregate_dependency_common(s)) INTO new_tokens
    FROM unnest(array['BR','BR_PANGHU','IN','ID','VN']) s;
  IF new_tokens IS DISTINCT FROM old_tokens OR
     private.provider_snapshot_dependency_token('{}'::jsonb) IS DISTINCT FROM old_provider OR
     private.provider_snapshot_kernel_contract_current() IS DISTINCT FROM old_contract
  THEN RAISE EXCEPTION 'Unexpected change to pre-existing platform dependencies'; END IF;
END;
$enroll$;
