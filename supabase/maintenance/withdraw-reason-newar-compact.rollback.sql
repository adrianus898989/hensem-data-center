BEGIN;
-- NEWAR only. No changes to raw facts, business classifications, payload
-- caps, source vectors, public functions, authorizations, clocks or schedules.
-- Reverse the exact reader/writer changes. Compact heads remain immutable and are not compatible with the old version.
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
 already:=to_regprocedure(codec) IS NULL;
 IF to_regprocedure(codec) IS NOT NULL AND NOT EXISTS (
   SELECT 1 FROM pg_proc WHERE oid=to_regprocedure(codec) AND md5(pg_get_functiondef(oid))=codec_hash
    AND proowner='postgres'::regrole AND proacl::text='{postgres=X/postgres}'
 ) THEN RAISE EXCEPTION 'unexpected_reason_codec'; END IF;

 FOR f IN SELECT * FROM (VALUES
  ('private.withdraw_reason_newar_index_valid(jsonb)','e6525284dde8d6128b89547ec9b22507','14a5dcc177a14ebf7caf58c3a843066e',
   $old$BEGIN
 IF payload#>>'{_newarLabelIndex,format}'='newar-label-index-v3' THEN
  payload:=private.withdraw_reason_newar_codec(payload,false);
  IF payload IS NULL THEN RETURN false; END IF;
  idx:=payload->'_newarLabelIndex';
 END IF;
 IF payload->>'reasonGrouping'$old$,
   $new$BEGIN
 IF payload->>'reasonGrouping'$new$),
  ('private.withdraw_reason_newar_detail_page(jsonb,jsonb,jsonb,jsonb)','f281842ef1d0b5ebaafb8c19c78045e2','f31362f1f979864d198ba8d1a2333bcb',
   $old$IF payload#>>'{_newarLabelIndex,format}'='newar-label-index-v3' THEN
  payload:=private.withdraw_reason_newar_codec(payload,false);
  IF payload IS NULL THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='withdraw_reason_label_index_invalid'; END IF;
 END IF;
 IF kind NOT IN('blockingVariants','blockingOrders')$old$,
   $new$IF kind NOT IN('blockingVariants','blockingOrders')$new$),
  ('private.withdraw_reason_newar_reclassify(jsonb)','d2d6de862ddd15fb009ed97404780e3f','5b8537cd95deb73aeb830ef1ef3770d2',
   $old$BEGIN
 IF payload#>>'{_newarLabelIndex,format}'='newar-label-index-v3' THEN
  payload:=private.withdraw_reason_newar_codec(payload,false);
  IF payload IS NULL THEN RETURN NULL; END IF;
 END IF;
 IF private.withdraw_reason_newar_index_valid(payload)$old$,
   $new$BEGIN
 IF private.withdraw_reason_newar_index_valid(payload)$new$),
  ('private.withdraw_reason_compute(jsonb,jsonb,jsonb,text)','d460afc2759c9c40ce9dc8ea777e72d0','0235f6bb47cacabadc0c66f9fa80defa',
   $old$IF c->'native'->>'source'='newar' AND result#>>'{_newarLabelIndex,format}'='newar-label-index-v2'
 AND octet_length(result::text)>2800000 THEN
  cached_result:=private.withdraw_reason_newar_codec(result,true);
  IF cached_result IS NULL OR private.withdraw_reason_newar_codec(cached_result,false) IS DISTINCT FROM result
   THEN RAISE EXCEPTION 'withdraw_reason_label_index_incomplete';END IF;
  result:=cached_result;
 END IF;
 IF octet_length(result::text)>4000000$old$,
   $new$IF octet_length(result::text)>4000000$new$)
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
 DROP FUNCTION private.withdraw_reason_newar_codec(jsonb,boolean);
 after_token:=private.withdraw_reason_dependency();
 IF before_token IS NOT DISTINCT FROM after_token OR private.withdraw_reason_parent_current() IS NOT TRUE
 OR before_finance IS DISTINCT FROM jsonb_build_array(private.withdraw_prepared_dependency(),private.prepared_aggregate_dependency_common('IN'))
 THEN RAISE EXCEPTION 'unexpected_cache_dependency'; END IF;
 -- Never authorize compact heads for the previous decoder.
 IF conf.enabled AND conf.new_token=before_token AND conf.old_token=after_token THEN
  UPDATE private.withdraw_prepared_reason_compat SET old_token=after_token,new_token=NULL WHERE singleton;
 END IF;
END;
$install$;
COMMIT;
