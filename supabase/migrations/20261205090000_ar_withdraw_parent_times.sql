-- Ordinary AR parent withdrawal times use the platform's local wall clock.
-- Each non-null clock has independent UTC observation evidence. Added columns
-- are nullable without defaults; existing rows need no rewrite or backfill.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';
DO $guard$
DECLARE
 p record;
BEGIN
 SELECT * INTO STRICT p FROM pg_proc WHERE oid='public.publish_ar_collected_orders(text,jsonb)'::regprocedure;
 IF md5(p.prosrc) NOT IN ('1b5e263efd62a5983871d2a7680d8e00','c5a556595417dc432672492712068624') OR p.prosecdef
    OR p.proconfig IS DISTINCT FROM ARRAY['search_path=""'] THEN
   RAISE EXCEPTION 'ar_parent_time_definition_drift';
 END IF;
 IF p.proacl IS NULL OR NOT EXISTS (SELECT FROM aclexplode(p.proacl) WHERE grantee='service_role'::regrole AND privilege_type='EXECUTE' AND NOT is_grantable)
    OR EXISTS (SELECT FROM aclexplode(p.proacl) WHERE grantee NOT IN (p.proowner,'service_role'::regrole) OR is_grantable) THEN
   RAISE EXCEPTION 'ar_parent_time_permission_drift';
 END IF;
END;
$guard$;
-- Take the brief metadata lock between active reads, without queuing them.
DO $quiet_lock$
DECLARE tried integer;
BEGIN
 FOR tried IN 1..48 LOOP
  BEGIN
   LOCK TABLE public.ar_collected_orders IN ACCESS EXCLUSIVE MODE NOWAIT;
   RETURN;
  EXCEPTION WHEN lock_not_available THEN NULL;
  END;
  PERFORM pg_sleep(0.25);
 END LOOP;
 RAISE EXCEPTION USING ERRCODE='55P03', MESSAGE='No idle interval for AR clock migration';
END;
$quiet_lock$;
ALTER TABLE public.ar_collected_orders
  ADD COLUMN IF NOT EXISTS dispatched_at timestamp without time zone,
  ADD COLUMN IF NOT EXISTS submitted_at timestamp without time zone,
  ADD COLUMN IF NOT EXISTS applied_at_observed_at timestamptz,
  ADD COLUMN IF NOT EXISTS dispatched_at_observed_at timestamptz,
  ADD COLUMN IF NOT EXISTS submitted_at_observed_at timestamptz,
  ADD COLUMN IF NOT EXISTS completed_at_observed_at timestamptz;

-- A same-name incompatible column must not silently coerce a local clock.
DO $columns$
BEGIN
 IF EXISTS (
   SELECT 1 FROM pg_attribute a
   WHERE a.attrelid='public.ar_collected_orders'::regclass AND NOT a.attisdropped
     AND a.attname IN ('dispatched_at','submitted_at','applied_at_observed_at','dispatched_at_observed_at','submitted_at_observed_at','completed_at_observed_at')
     AND (a.attnotnull OR a.atthasdef OR a.atttypmod<>-1 OR a.atttypid <>
       CASE WHEN a.attname IN ('dispatched_at','submitted_at') THEN 'timestamp'::regtype ELSE 'timestamptz'::regtype END)
 ) THEN RAISE EXCEPTION 'ar_parent_time_column_drift'; END IF;
END;
$columns$;

CREATE OR REPLACE FUNCTION public.publish_ar_collected_orders(p_token_hash text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
 cred jsonb; scope_count integer; allowed constant jsonb := '[{"country_code":"PK","platform":"92PKR"},{"country_code":"PK","platform":"92R"},{"country_code":"PK","platform":"92DADU"},{"country_code":"PK","platform":"92GO"},{"country_code":"PK","platform":"92COCO"},{"country_code":"PK","platform":"92GLORY"},{"country_code":"PK","platform":"92STRIKE"},{"country_code":"PK","platform":"92STAR"},{"country_code":"PK","platform":"92.GAME"},{"country_code":"PK","platform":"YAYWIN"},{"country_code":"BR","platform":"POPBRA"},{"country_code":"BR","platform":"POPPG"},{"country_code":"BR","platform":"POP555"},{"country_code":"BR","platform":"POP678"},{"country_code":"BR","platform":"POP888"},{"country_code":"BR","platform":"POPLUA"},{"country_code":"BR","platform":"POPBEM"},{"country_code":"BR","platform":"POPCEU"},{"country_code":"VN","platform":"92LOTTERY"},{"country_code":"VN","platform":"VN168"},{"country_code":"VN","platform":"66CLUB"},{"country_code":"VN","platform":"82VN"},{"country_code":"ID","platform":"55FIVE"},{"country_code":"MY","platform":"MZPLAY"},{"country_code":"MM","platform":"6LOTTERY"},{"country_code":"NG","platform":"FB999"},{"country_code":"IN","platform":"91CLUB"},{"country_code":"IN","platform":"55CLUB"},{"country_code":"IN","platform":"IN999"},{"country_code":"IN","platform":"OKWIN"},{"country_code":"IN","platform":"JALWA"},{"country_code":"IN","platform":"BIGMUMBAI"},{"country_code":"IN","platform":"82LOTTERY"},{"country_code":"IN","platform":"LOTTERY7"},{"country_code":"IN","platform":"51GAME"},{"country_code":"IN","platform":"6CLUB"},{"country_code":"IN","platform":"TPPLAY"},{"country_code":"IN","platform":"RAJA"},{"country_code":"IN","platform":"JAICLUB"},{"country_code":"IN","platform":"Shree.Win"},{"country_code":"IN","platform":"Veer.Game"}]'::jsonb;
 r jsonb; k text; bid uuid; stamp timestamptz; fingerprint text; prior_hash text; n integer;
 dual boolean := false; local_count integer := 0; usdt_count integer := 0; money_ack jsonb := '{}'::jsonb;
BEGIN
 SELECT allowed_scopes INTO cred FROM public.ar_business_direct_credentials
 WHERE token_hash=p_token_hash AND NOT revoked AND expires_at>clock_timestamp() FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='28000',MESSAGE='ARO_AUTH_INVALID'; END IF;
 IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' OR octet_length(p_payload::text)>1048576 THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_PAYLOAD';
 END IF;
 SELECT count(*) INTO scope_count FROM jsonb_array_elements(allowed) a
 WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(cred) c WHERE c->>'country_code'=a->>'country_code' AND c->>'platform'=a->>'platform');
 IF scope_count=0 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ARO_SCOPE_DENIED'; END IF;
 IF p_payload->>'action'='check' THEN
   IF p_payload<>jsonb_build_object('action','check') THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_PAYLOAD'; END IF;
   RETURN jsonb_build_object('ok',true,'source_system','AR','details_version',1,'scope_count',scope_count);
 END IF;
 dual := p_payload ? 'money_format_version';
 IF dual AND (p_payload->'money_format_version' IS DISTINCT FROM '1'::jsonb
   OR p_payload->>'order_kind' IS DISTINCT FROM 'withdraw'
   OR NOT (p_payload->>'country_code' IS NOT DISTINCT FROM 'IN'
     OR (p_payload->>'country_code' IS NOT DISTINCT FROM 'VN'
       AND p_payload->>'platform' IN ('82VN','VN168','66CLUB','92LOTTERY')))) THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_MONEY_VERSION';
 END IF;
 IF p_payload->>'action' IS DISTINCT FROM 'ingest' OR p_payload->>'source_system' IS DISTINCT FROM 'AR'
   OR (SELECT count(*) FROM jsonb_object_keys(p_payload))<>(CASE WHEN dual THEN 9 ELSE 8 END)
   OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_payload) f(key) WHERE f.key<>ALL(ARRAY['action','batch_id','source_system','country_code','platform','order_kind','observed_at','orders'] || CASE WHEN dual THEN ARRAY['money_format_version'] ELSE ARRAY[]::text[] END)) THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_PAYLOAD';
 END IF;
 FOREACH k IN ARRAY ARRAY['action','batch_id','source_system','country_code','platform','order_kind','observed_at'] LOOP
   IF jsonb_typeof(p_payload->k) IS DISTINCT FROM 'string' THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_PAYLOAD'; END IF;
 END LOOP;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(allowed) a WHERE a->>'country_code'=p_payload->>'country_code' AND a->>'platform'=p_payload->>'platform')
   OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(cred) c WHERE c->>'country_code'=p_payload->>'country_code' AND c->>'platform'=p_payload->>'platform') THEN
   RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='ARO_SCOPE_DENIED';
 END IF;
 IF p_payload->>'batch_id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   OR p_payload->>'order_kind' NOT IN ('recharge','withdraw')
   OR p_payload->>'observed_at' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$' THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_IDENTITY';
 END IF;
 BEGIN
   stamp:=(p_payload->>'observed_at')::timestamptz;
   IF stamp<timestamptz '2020-01-01 00:00:00+00' OR stamp>clock_timestamp()+interval '5 minutes'
      OR to_char(stamp AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS')<>left(p_payload->>'observed_at',19) THEN
     RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_OBSERVED_AT';
   END IF;
 EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_OBSERVED_AT'; END;
 IF jsonb_typeof(p_payload->'orders') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'orders')>500 THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_ORDERS';
 END IF;
 n:=jsonb_array_length(p_payload->'orders');
 FOR r IN SELECT value FROM jsonb_array_elements(p_payload->'orders') LOOP
   IF jsonb_typeof(r) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(r) f(key) WHERE f.key<>ALL(ARRAY['member_level','recharge_count','user_remark','dispatched_at','submitted_at']))<>(CASE WHEN dual THEN 15 ELSE 12 END)
     OR EXISTS(SELECT 1 FROM jsonb_object_keys(r) f(key) WHERE f.key<>ALL(ARRAY['order_no','member_id','amount','amount_text','status','applied_at','completed_at','operator','raw_channel','channel_type','remark','manual_remark'] || CASE WHEN dual THEN ARRAY['amount_local','amount_usdt','currency_local'] ELSE ARRAY[]::text[] END || ARRAY['member_level','recharge_count','user_remark','dispatched_at','submitted_at'])) THEN
     RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_ORDER';
   END IF;
   IF NOT public.ar_order_valid_text(r->'order_no',160,false,true) OR NOT public.ar_order_valid_text(r->'member_id',80,true,true)
     OR NOT public.ar_order_valid_text(r->'amount_text',100) OR NOT public.ar_order_valid_text(r->'status',160)
     OR NOT public.ar_order_valid_local_time(r->'applied_at') OR NOT public.ar_order_valid_local_time(r->'completed_at')
     OR NOT public.ar_order_valid_text(r->'operator',240) OR NOT public.ar_order_valid_text(r->'raw_channel',240)
     OR NOT public.ar_order_valid_text(r->'channel_type',240) OR NOT public.ar_order_valid_text(r->'remark',8000)
     OR NOT public.ar_order_valid_text(r->'manual_remark',8000) THEN
     RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_ORDER';
   END IF;
   FOREACH k IN ARRAY ARRAY['dispatched_at','submitted_at'] LOOP
     IF r ? k AND (p_payload->>'order_kind' <> 'withdraw' OR NOT public.ar_order_valid_local_time(r->k)) THEN
       RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_ORDER';
     END IF;
   END LOOP;
   IF r ? 'user_remark' AND (p_payload->>'order_kind' IS DISTINCT FROM 'withdraw'
     OR NOT public.ar_order_valid_text(r->'user_remark',8000,false)) THEN
     RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_ORDER';
   END IF;
   -- Optional source facts: missing/null remain unknown; integers preserve zero.
   FOREACH k IN ARRAY ARRAY['member_level','recharge_count'] LOOP
     IF r ? k AND r->k IS DISTINCT FROM 'null'::jsonb THEN
       IF jsonb_typeof(r->k) IS DISTINCT FROM 'number'
         OR r->>k !~ '^(0|[1-9][0-9]{0,8})$' THEN
         RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_MEMBER_FACT';
       END IF;
       IF (r->>k)::numeric>(CASE WHEN k='member_level' THEN 9999 ELSE 999999999 END) THEN
         RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_MEMBER_FACT';
       END IF;
     END IF;
   END LOOP;
   IF r->'amount' IS DISTINCT FROM 'null'::jsonb THEN
     IF jsonb_typeof(r->'amount') IS DISTINCT FROM 'string' THEN
       RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_AMOUNT';
     END IF;
     -- Match JavaScript trim() whitespace; keep the original signed source amount.
     IF p_payload->>'order_kind'='recharge'
       AND coalesce(btrim(r->>'raw_channel',U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')='人工充值',false) THEN
       IF r->>'amount' !~ '^-?(0|[1-9][0-9]{0,13})[.][0-9]{2}$' OR r->>'amount'='-0.00' THEN
         RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_AMOUNT';
       END IF;
     ELSIF r->>'amount' !~ '^(0|[1-9][0-9]{0,13})[.][0-9]{2}$' THEN
       RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_AMOUNT';
     END IF;
     IF abs((r->>'amount')::numeric)>90071992547409.91 THEN RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_AMOUNT'; END IF;
   END IF;
   IF dual THEN
     IF r->>'currency_local' IS DISTINCT FROM (CASE WHEN p_payload->>'country_code'='VN' THEN 'VND' ELSE 'INR' END)
       OR (r->'amount_local'='null'::jsonb AND r->'amount_usdt'='null'::jsonb) THEN
       RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_DUAL_MONEY';
     END IF;
     FOREACH k IN ARRAY ARRAY['amount_local','amount_usdt'] LOOP
       IF r->k IS DISTINCT FROM 'null'::jsonb THEN
         IF jsonb_typeof(r->k) IS DISTINCT FROM 'string' OR r->>k !~ '^(0|[1-9][0-9]{0,13})[.][0-9]{2}$' THEN
           RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_DUAL_MONEY';
         END IF;
         IF (r->>k)::numeric>90071992547409.91 THEN
           RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_DUAL_MONEY';
         END IF;
       END IF;
     END LOOP;
     IF upper(btrim(r->>'channel_type'))='USDT' AND r->'amount_usdt'='null'::jsonb THEN
       RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_DUAL_MONEY';
     END IF;
     IF upper(btrim(r->>'channel_type')) IN ('BANK CARD','ARPAY','UPI') AND r->'amount_local'='null'::jsonb THEN
       RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_DUAL_MONEY';
     END IF;
     IF r->'amount_local' IS DISTINCT FROM 'null'::jsonb THEN local_count := local_count+1; END IF;
     IF r->'amount_usdt' IS DISTINCT FROM 'null'::jsonb THEN usdt_count := usdt_count+1; END IF;
   END IF;
 END LOOP;
 IF dual THEN
   money_ack := jsonb_build_object('money_format_version',1,'money_local_count',local_count,
     'money_usdt_count',usdt_count,'money_missing_local_count',n-local_count);
 END IF;
 IF (SELECT count(DISTINCT value->>'order_no') FROM jsonb_array_elements(p_payload->'orders'))<>n THEN
   RAISE EXCEPTION USING ERRCODE='22023',MESSAGE='ARO_INVALID_DUPLICATE';
 END IF;
 bid:=(p_payload->>'batch_id')::uuid; fingerprint:=encode(extensions.digest(p_payload::text,'sha256'),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended('ar-order-batch:'||bid::text,0));
 SELECT payload_hash INTO prior_hash FROM public.ar_collected_order_receipts WHERE batch_id=bid;
 IF FOUND THEN
   IF prior_hash<>fingerprint THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='ARO_BATCH_CONFLICT'; END IF;
   RETURN jsonb_build_object('ok',true,'batch_id',p_payload->>'batch_id','order_count',n,'status','unchanged') || money_ack;
 END IF;
 -- Stable scope lock avoids overlapping-page upsert deadlocks; different scopes remain independent.
 PERFORM pg_advisory_xact_lock(hashtextextended('ar-order-scope:'||jsonb_build_array(p_payload->>'country_code',p_payload->>'platform',p_payload->>'order_kind')::text,0));
 PERFORM private.collector_record_receipt_route_v1('ar_business_direct',p_token_hash,jsonb_build_object('country_code',p_payload->>'country_code','platform',p_payload->>'platform'),'ar_order',bid);
 INSERT INTO public.ar_collected_order_receipts(batch_id,payload_hash,order_count) VALUES(bid,fingerprint,n);
 -- Dual fields are evidence, not a currency conversion. Keep legacy payload bytes for the receipt hash.
 INSERT INTO public.ar_collected_orders AS stored(source_system,country_code,platform,order_kind,order_no,member_id,amount,amount_text,status,applied_at,completed_at,operator,raw_channel,channel_type,remark,manual_remark,observed_at,batch_id,
   amount_local,amount_usdt,currency_local,money_format_version,money_observed_at,money_issue_code,member_level,recharge_count,dispatched_at,submitted_at,
   applied_at_observed_at,dispatched_at_observed_at,submitted_at_observed_at,completed_at_observed_at)
 SELECT 'AR',p_payload->>'country_code',p_payload->>'platform',p_payload->>'order_kind',value->>'order_no',value->>'member_id',
   (CASE WHEN dual THEN value->>'amount_local' ELSE value->>'amount' END)::numeric,
   CASE WHEN dual THEN value->>'amount_local' ELSE value->>'amount_text' END,value->>'status',
   (value->>'applied_at')::timestamp,(value->>'completed_at')::timestamp,value->>'operator',value->>'raw_channel',value->>'channel_type',value->>'remark',value->>'manual_remark',stamp,bid,
   (value->>'amount_local')::numeric,(value->>'amount_usdt')::numeric,value->>'currency_local',
   CASE WHEN dual THEN 1::smallint END,CASE WHEN dual THEN stamp END,
   CASE WHEN dual AND value->'amount_local'='null'::jsonb THEN 'LOCAL_AMOUNT_NOT_PROVIDED' END,
   (value->>'member_level')::integer,(value->>'recharge_count')::integer,(value->>'dispatched_at')::timestamp,(value->>'submitted_at')::timestamp,
   CASE WHEN p_payload->>'order_kind'='withdraw' AND value->>'applied_at' IS NOT NULL THEN stamp END,
   CASE WHEN p_payload->>'order_kind'='withdraw' AND value->>'dispatched_at' IS NOT NULL THEN stamp END,
   CASE WHEN p_payload->>'order_kind'='withdraw' AND value->>'submitted_at' IS NOT NULL THEN stamp END,
   CASE WHEN p_payload->>'order_kind'='withdraw' AND value->>'completed_at' IS NOT NULL THEN stamp END
 FROM jsonb_array_elements(p_payload->'orders') ORDER BY value->>'order_no'
 ON CONFLICT(source_system,country_code,platform,order_kind,order_no) DO UPDATE SET
   amount=CASE WHEN excluded.money_format_version=1 AND (stored.money_format_version IS DISTINCT FROM 1 OR stored.money_observed_at<excluded.money_observed_at) THEN coalesce(excluded.amount_local,stored.amount_local) WHEN stored.money_format_version=1 OR stored.observed_at>=excluded.observed_at THEN stored.amount ELSE excluded.amount END,
   amount_text=CASE WHEN excluded.money_format_version=1 AND (stored.money_format_version IS DISTINCT FROM 1 OR stored.money_observed_at<excluded.money_observed_at) THEN coalesce(excluded.amount_local,stored.amount_local)::text WHEN stored.money_format_version=1 OR stored.observed_at>=excluded.observed_at THEN stored.amount_text ELSE excluded.amount_text END,
   amount_local=CASE WHEN excluded.money_format_version=1 AND (stored.money_format_version IS DISTINCT FROM 1 OR stored.money_observed_at<excluded.money_observed_at) THEN coalesce(excluded.amount_local,stored.amount_local) ELSE stored.amount_local END,
   amount_usdt=CASE WHEN excluded.money_format_version=1 AND (stored.money_format_version IS DISTINCT FROM 1 OR stored.money_observed_at<excluded.money_observed_at) THEN coalesce(excluded.amount_usdt,stored.amount_usdt) ELSE stored.amount_usdt END,
   currency_local=CASE WHEN excluded.money_format_version=1 AND (stored.money_format_version IS DISTINCT FROM 1 OR stored.money_observed_at<excluded.money_observed_at) THEN excluded.currency_local ELSE stored.currency_local END,
   money_format_version=CASE WHEN excluded.money_format_version=1 AND (stored.money_format_version IS DISTINCT FROM 1 OR stored.money_observed_at<excluded.money_observed_at) THEN excluded.money_format_version ELSE stored.money_format_version END,
   money_observed_at=CASE WHEN excluded.money_format_version=1 AND (stored.money_format_version IS DISTINCT FROM 1 OR stored.money_observed_at<excluded.money_observed_at) THEN excluded.money_observed_at ELSE stored.money_observed_at END,
   money_issue_code=CASE WHEN excluded.money_format_version=1 AND (stored.money_format_version IS DISTINCT FROM 1 OR stored.money_observed_at<excluded.money_observed_at) THEN
     CASE WHEN excluded.amount_local IS NOT NULL THEN NULL
       WHEN stored.money_issue_code='LOCAL_AMOUNT_STALE_FOR_USDT'
         OR (stored.amount_local IS NOT NULL AND excluded.amount_usdt IS NOT NULL
             AND stored.amount_usdt IS DISTINCT FROM excluded.amount_usdt)
       THEN 'LOCAL_AMOUNT_STALE_FOR_USDT'
       ELSE 'LOCAL_AMOUNT_NOT_PROVIDED' END
     ELSE stored.money_issue_code END,
   -- Old clients and unavailable fields never erase previously captured facts.
   member_level=CASE WHEN stored.observed_at<excluded.observed_at THEN coalesce(excluded.member_level,stored.member_level) ELSE stored.member_level END,
   recharge_count=CASE WHEN stored.observed_at<excluded.observed_at THEN coalesce(excluded.recharge_count,stored.recharge_count) ELSE stored.recharge_count END,
   member_id=CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.member_id ELSE stored.member_id END,
   status=CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.status ELSE stored.status END,
   -- A sparse row advances only the clocks for which the source supplied evidence.
   applied_at=CASE
     WHEN excluded.order_kind='recharge' THEN CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.applied_at ELSE stored.applied_at END
     WHEN excluded.applied_at IS NOT NULL AND (stored.applied_at IS NULL OR coalesce(stored.applied_at_observed_at,stored.observed_at)<excluded.observed_at) THEN excluded.applied_at
     ELSE stored.applied_at END,
   applied_at_observed_at=CASE WHEN excluded.order_kind='withdraw' THEN greatest(
     CASE WHEN stored.applied_at IS NOT NULL THEN coalesce(stored.applied_at_observed_at,stored.observed_at) END, excluded.applied_at_observed_at) END,
   dispatched_at=CASE
     WHEN excluded.dispatched_at IS NOT NULL AND (stored.dispatched_at IS NULL OR coalesce(stored.dispatched_at_observed_at,stored.observed_at)<excluded.observed_at) THEN excluded.dispatched_at
     ELSE stored.dispatched_at END,
   dispatched_at_observed_at=CASE WHEN excluded.order_kind='withdraw' THEN greatest(
     CASE WHEN stored.dispatched_at IS NOT NULL THEN coalesce(stored.dispatched_at_observed_at,stored.observed_at) END, excluded.dispatched_at_observed_at) END,
   submitted_at=CASE
     WHEN excluded.submitted_at IS NOT NULL AND (stored.submitted_at IS NULL OR coalesce(stored.submitted_at_observed_at,stored.observed_at)<excluded.observed_at) THEN excluded.submitted_at
     ELSE stored.submitted_at END,
   submitted_at_observed_at=CASE WHEN excluded.order_kind='withdraw' THEN greatest(
     CASE WHEN stored.submitted_at IS NOT NULL THEN coalesce(stored.submitted_at_observed_at,stored.observed_at) END, excluded.submitted_at_observed_at) END,
   completed_at=CASE
     WHEN excluded.order_kind='recharge' THEN CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.completed_at ELSE stored.completed_at END
     WHEN excluded.completed_at IS NOT NULL AND (stored.completed_at IS NULL OR coalesce(stored.completed_at_observed_at,stored.observed_at)<excluded.observed_at) THEN excluded.completed_at
     ELSE stored.completed_at END,
   completed_at_observed_at=CASE WHEN excluded.order_kind='withdraw' THEN greatest(
     CASE WHEN stored.completed_at IS NOT NULL THEN coalesce(stored.completed_at_observed_at,stored.observed_at) END, excluded.completed_at_observed_at) END,
   operator=CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.operator ELSE stored.operator END,
   channel_type=CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.channel_type ELSE stored.channel_type END,
   remark=CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.remark ELSE stored.remark END,
   manual_remark=CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.manual_remark ELSE stored.manual_remark END,
   observed_at=CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.observed_at ELSE stored.observed_at END,
   batch_id=CASE WHEN stored.observed_at<excluded.observed_at THEN excluded.batch_id ELSE stored.batch_id END,
   raw_channel=CASE WHEN stored.observed_at<excluded.observed_at THEN CASE
     WHEN excluded.order_kind='withdraw' AND excluded.status='已通过'
       AND nullif(btrim(excluded.raw_channel),'') IS NULL AND stored.raw_channel='人工确认'
     THEN stored.raw_channel ELSE excluded.raw_channel END ELSE stored.raw_channel END,
   updated_at=clock_timestamp()
 -- A newer legacy status must not prevent an independently newer monetary proof,
 -- nor may an older proof roll back the business status or its observed_at.
 WHERE stored.observed_at<excluded.observed_at OR (excluded.money_format_version=1 AND (stored.money_format_version IS DISTINCT FROM 1 OR stored.money_observed_at<excluded.money_observed_at))
    OR (excluded.order_kind='withdraw' AND (
       (excluded.applied_at IS NOT NULL AND (stored.applied_at IS NULL OR coalesce(stored.applied_at_observed_at,stored.observed_at)<excluded.observed_at))
       OR (excluded.dispatched_at IS NOT NULL AND (stored.dispatched_at IS NULL OR coalesce(stored.dispatched_at_observed_at,stored.observed_at)<excluded.observed_at))
       OR (excluded.submitted_at IS NOT NULL AND (stored.submitted_at IS NULL OR coalesce(stored.submitted_at_observed_at,stored.observed_at)<excluded.observed_at))
       OR (excluded.completed_at IS NOT NULL AND (stored.completed_at IS NULL OR coalesce(stored.completed_at_observed_at,stored.observed_at)<excluded.observed_at))));
 -- Present notes are recorded in the same transaction as the scoped order receipt.
 IF p_payload->>'order_kind'='withdraw' THEN
   INSERT INTO private.ar_withdraw_user_remarks(country_code,platform,order_no,applied_at,user_remark,observed_at)
   SELECT p_payload->>'country_code',p_payload->>'platform',value->>'order_no',
     (value->>'applied_at')::timestamp,value->>'user_remark',stamp
   FROM jsonb_array_elements(p_payload->'orders') WHERE value ? 'user_remark' ORDER BY value->>'order_no'
   ON CONFLICT (country_code,platform,order_no) DO UPDATE SET
     applied_at=excluded.applied_at,user_remark=excluded.user_remark,observed_at=excluded.observed_at
   WHERE private.ar_withdraw_user_remarks.observed_at<excluded.observed_at;
 END IF;
 RETURN jsonb_build_object('ok',true,'batch_id',p_payload->>'batch_id','order_count',n,'status','accepted') || money_ack;
END;
$function$;
COMMIT;
