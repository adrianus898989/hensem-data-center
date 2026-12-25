BEGIN;
-- NEWAR only. No changes to raw facts, business classifications, payload
-- caps, source vectors, public functions, authorizations, clocks or schedules.
-- Big sealed label indexes repeat the rule and details keys once per membership.
-- Run as one transaction. Refuse schema drift or competing worker claims.
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='12s';
DO $install$
DECLARE
 before_token text; after_token text; before_finance jsonb;
 f record; oid_before oid; body text; codec constant text:='private.withdraw_reason_newar_codec(jsonb,boolean)';
 codec_hash constant text:='358f6891a2ba78058c5bf3b852f7a3fa';
 already boolean; conf private.withdraw_prepared_reason_compat%rowtype;
BEGIN
 IF current_user<>'postgres' OR private.withdraw_reason_parent_current() IS NOT TRUE THEN RAISE EXCEPTION 'unexpected_reason_reader'; END IF;
 -- Wait briefly for the current publisher to finish without holding the claim lock.
 FOR i IN 1..40 LOOP
  EXIT WHEN pg_try_advisory_xact_lock(hashtextextended('provider_snapshot_shadow_worker_v1',0));
  IF i=40 THEN RAISE EXCEPTION 'withdraw_reason_worker_busy'; END IF;
  PERFORM pg_sleep(0.15);
 END LOOP;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('provider_snapshot_claim_v1',0)) THEN RAISE EXCEPTION 'withdraw_reason_claim_busy'; END IF;
 SELECT * INTO STRICT conf FROM private.withdraw_prepared_reason_compat WHERE singleton FOR UPDATE;
 before_token:=private.withdraw_reason_dependency();
 before_finance:=jsonb_build_array(private.withdraw_prepared_dependency(),private.prepared_aggregate_dependency_common('IN'));
 already:=to_regprocedure(codec) IS NOT NULL;
 IF to_regprocedure(codec) IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM pg_proc WHERE oid=to_regprocedure(codec) AND md5(pg_get_functiondef(oid))=codec_hash
    AND proowner='postgres'::regrole AND proacl::text='{postgres=X/postgres}'
 ) THEN RAISE EXCEPTION 'unexpected_reason_codec'; END IF;
 IF NOT already THEN
  EXECUTE $def$CREATE FUNCTION private.withdraw_reason_newar_codec(payload jsonb, pack boolean)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = ''
AS $codec$
DECLARE idx jsonb:=payload->'_newarLabelIndex'; result jsonb;
BEGIN
 IF idx->>'format' IS DISTINCT FROM (CASE WHEN pack THEN 'newar-label-index-v2' ELSE 'newar-label-index-v3' END)
 OR jsonb_typeof(idx->'rows') IS DISTINCT FROM 'array' THEN RETURN NULL; END IF;
 -- Keep the original v2 integrity seal. Decode must reproduce the entire
 -- v2 object, in label and membership order, before the original verifier runs.
 IF NOT pack AND EXISTS (
   SELECT 1 FROM jsonb_array_elements(idx->'rows') l(x)
   WHERE CASE WHEN jsonb_typeof(x) IS DISTINCT FROM 'array' THEN true ELSE
    jsonb_array_length(x)<>9 OR jsonb_typeof(x->3) IS DISTINCT FROM 'array'
    OR x->3='[]'::jsonb END
 ) THEN RETURN NULL; END IF;
 SELECT jsonb_set(payload, '{_newarLabelIndex}',
  (payload->'_newarLabelIndex') || jsonb_build_object(
    'format', CASE WHEN pack THEN 'newar-label-index-v3' ELSE 'newar-label-index-v2' END,
    'rows', coalesce(jsonb_agg(jsonb_set(x,'{3}',(
      SELECT jsonb_agg(CASE
        WHEN pack THEN jsonb_build_array(m->'reason',m#>'{details,actualField}',m#>'{details,threshold}',m#>'{details,actualValue}')
        WHEN jsonb_typeof(m)='array' AND jsonb_array_length(m)=4 THEN jsonb_build_object(
          'reason',m->0,'reasonKey',md5(jsonb_build_array('atomic_rules_v1','newar',x->>2,m->>0)::text),
          'details',jsonb_build_object('actualField',m->1,'threshold',m->2,'actualValue',m->3))
        ELSE 'null'::jsonb END ORDER BY mi)
      FROM jsonb_array_elements(x->3) WITH ORDINALITY mem(m,mi)
    )) ORDER BY xi),'[]'::jsonb)
  ))
INTO result
FROM jsonb_array_elements(payload#>'{_newarLabelIndex,rows}') WITH ORDINALITY lbl(x,xi);
 RETURN result;
EXCEPTION WHEN invalid_parameter_value OR invalid_text_representation THEN RETURN NULL;
END;
$codec$;$def$;
  REVOKE ALL ON FUNCTION private.withdraw_reason_newar_codec(jsonb,boolean) FROM PUBLIC;
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=to_regprocedure(codec) AND md5(pg_get_functiondef(oid))=codec_hash
    AND proowner='postgres'::regrole AND proacl::text='{postgres=X/postgres}') THEN RAISE EXCEPTION 'codec_identity_mismatch'; END IF;
 END IF;
 FOR f IN SELECT * FROM (VALUES
  ('private.withdraw_reason_newar_index_valid(jsonb)','14a5dcc177a14ebf7caf58c3a843066e','e6525284dde8d6128b89547ec9b22507',
   $old$BEGIN
 IF payload->>'reasonGrouping'$old$,
   $new$BEGIN
 IF payload#>>'{_newarLabelIndex,format}'='newar-label-index-v3' THEN
  payload:=private.withdraw_reason_newar_codec(payload,false);
  IF payload IS NULL THEN RETURN false; END IF;
  idx:=payload->'_newarLabelIndex';
 END IF;
 IF payload->>'reasonGrouping'$new$),
  ('private.withdraw_reason_newar_detail_page(jsonb,jsonb,jsonb,jsonb)','f31362f1f979864d198ba8d1a2333bcb','f281842ef1d0b5ebaafb8c19c78045e2',
   $old$IF kind NOT IN('blockingVariants','blockingOrders')$old$,
   $new$IF payload#>>'{_newarLabelIndex,format}'='newar-label-index-v3' THEN
  payload:=private.withdraw_reason_newar_codec(payload,false);
  IF payload IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='withdraw_reason_label_index_invalid'; END IF;
 END IF;
 IF kind NOT IN('blockingVariants','blockingOrders')$new$),
  ('private.withdraw_reason_newar_reclassify(jsonb)','5b8537cd95deb73aeb830ef1ef3770d2','d2d6de862ddd15fb009ed97404780e3f',
   $old$BEGIN
 IF private.withdraw_reason_newar_index_valid(payload)$old$,
   $new$BEGIN
 IF payload#>>'{_newarLabelIndex,format}'='newar-label-index-v3' THEN
  payload:=private.withdraw_reason_newar_codec(payload,false);
  IF payload IS NULL THEN RETURN NULL; END IF;
 END IF;
 IF private.withdraw_reason_newar_index_valid(payload)$new$),
  ('private.withdraw_reason_compute(jsonb,jsonb,jsonb,text)','0235f6bb47cacabadc0c66f9fa80defa','d460afc2759c9c40ce9dc8ea777e72d0',
   $old$IF octet_length(result::text)>4000000$old$,
   $new$IF c->'native'->>'source'='newar' AND result#>>'{_newarLabelIndex,format}'='newar-label-index-v2'
 AND octet_length(result::text)>2800000 THEN
  cached_result:=private.withdraw_reason_newar_codec(result,true);
  IF cached_result IS NULL OR private.withdraw_reason_newar_codec(cached_result,false) IS DISTINCT FROM result
   THEN RAISE EXCEPTION 'withdraw_reason_label_index_incomplete';END IF;
  result:=cached_result;
 END IF;
 IF octet_length(result::text)>4000000$new$)
 ) AS x(signature,expected,replacement,needle,patch) LOOP
  oid_before:=to_regprocedure(f.signature);
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid=oid_before AND proowner='postgres'::regrole
    AND proacl::text='{postgres=X/postgres}' AND NOT prosecdef) THEN RAISE EXCEPTION 'unexpected_acl %',f.signature; END IF;
  body:=pg_get_functiondef(oid_before);
  IF already AND md5(body)=f.replacement THEN CONTINUE; END IF;
  IF already OR md5(body)<>f.expected OR position(f.needle IN body)=0 THEN RAISE EXCEPTION 'definition_drift %',f.signature; END IF;
  EXECUTE replace(body,f.needle,f.patch);
  IF to_regprocedure(f.signature) IS DISTINCT FROM oid_before OR md5(pg_get_functiondef(oid_before)) IS DISTINCT FROM f.replacement
    THEN RAISE EXCEPTION 'unexpected_definition %',f.signature; END IF;
 END LOOP;
 IF already THEN RETURN; END IF;

 after_token:=private.withdraw_reason_dependency();
 IF before_token IS NOT DISTINCT FROM after_token OR private.withdraw_reason_parent_current() IS NOT TRUE
 OR before_finance IS DISTINCT FROM jsonb_build_array(private.withdraw_prepared_dependency(),private.prepared_aggregate_dependency_common('IN'))
 THEN RAISE EXCEPTION 'unexpected_cache_dependency'; END IF;
 -- Let the existing stale-marked fallback serve the immediately previous
 -- sealed generation while it refreshes. Never enable a disabled fallback.
 IF conf.enabled THEN
  UPDATE private.withdraw_prepared_reason_compat SET old_token=before_token,new_token=after_token WHERE singleton;
 END IF;
END;
$install$;
COMMIT;
