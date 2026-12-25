-- Synthetic labels only. Run after install, as the maintenance owner.
DO $test$
DECLARE d jsonb; m jsonb; m2 jsonb; a jsonb; p jsonb; c jsonb; r jsonb; bad jsonb;
BEGIN
 d:=jsonb_build_object('actualValue','0','actualField','次数','threshold',null);
 m:=jsonb_build_object('reason','规则甲','reasonKey',md5(jsonb_build_array('atomic_rules_v1','newar','present','规则甲')::text),'details',d);
 m2:=jsonb_build_object('reason','规则乙','reasonKey',md5(jsonb_build_array('atomic_rules_v1','newar','present','规则乙')::text),
  'details',jsonb_build_object('actualValue',null,'actualField',null,'threshold','100'));
 a:=jsonb_build_array(jsonb_build_array('标签1',null,'present',jsonb_build_array(m,m2),jsonb_strip_nulls(d),3,1,1,1),
  jsonb_build_array('标签2','清理后的标签','present',jsonb_build_array(m),'{}'::jsonb,2,2,0,0));
 p:=jsonb_build_object('available',true,'reasonGrouping','atomic_rules_v1','total',2,'noteCount',5,
  'rows',jsonb_build_array((m-'details')||'{"noteState":"present","count":5,"success":3,"rejected":1,"other":1}'::jsonb,
   (m2-'details')||'{"noteState":"present","count":3,"success":1,"rejected":1,"other":1}'::jsonb),
  'summary','{"ruleMembership":{"unit":"distinct_order_per_rule","overlapping":true,"hitCount":8}}'::jsonb,
  '_newarLabelIndex',jsonb_build_object('format','newar-label-index-v2','rows',a,
   'integrity',md5(jsonb_build_array('newar-label-index-v2',a)::text)));
 c:=private.withdraw_reason_newar_codec(p,true);
 r:=private.withdraw_reason_newar_codec(c,false);
 IF r IS DISTINCT FROM p OR private.withdraw_reason_newar_index_valid(c) IS NOT TRUE
  OR private.withdraw_reason_newar_index_valid(p) IS NOT TRUE
  OR octet_length(c::text)>=octet_length(p::text) THEN RAISE EXCEPTION 'codec_roundtrip_failed'; END IF;
 IF private.withdraw_reason_newar_reclassify(c) IS DISTINCT FROM private.withdraw_reason_newar_reclassify(p)
 OR private.withdraw_reason_newar_reclassify(c) IS NULL THEN RAISE EXCEPTION 'codec_rule_drift'; END IF;
 FOREACH bad IN ARRAY ARRAY[
   jsonb_set(c,'{_newarLabelIndex,rows,0,3,1,3}','"101"'),
   jsonb_set(c,'{_newarLabelIndex,rows,1,3,0}','[1,2]'),
   jsonb_set(c,'{_newarLabelIndex,rows,0,3}','[]'),
   jsonb_set(c,'{_newarLabelIndex,rows,0,3,0}','{}'),
   jsonb_set(c,'{_newarLabelIndex,rows}','null'),
   jsonb_set(c,'{_newarLabelIndex,integrity}','""'),
   jsonb_set(c,'{rows,0,count}','4')
 ] LOOP
  IF private.withdraw_reason_newar_index_valid(bad) IS NOT FALSE THEN RAISE EXCEPTION 'codec_accepted_corruption'; END IF;
 END LOOP;
 IF private.withdraw_reason_newar_codec(c,true) IS NOT NULL THEN RAISE EXCEPTION 'codec_double_pack'; END IF;
END;
$test$;
