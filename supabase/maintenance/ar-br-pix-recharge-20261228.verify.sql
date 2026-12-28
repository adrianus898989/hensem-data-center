-- Read-only check for the scoped December 27 provider bindings.
-- One line per site and raw channel. All 32 must be 'match'. After a
-- reassignment, use the first confirmed application time of the new binding
-- for a new interval. Never remap earlier orders from the latest config.
WITH sites(site) AS (VALUES ('POP555'),('POP678'),('POP888'),('POPBEM'),
  ('POPBRA'),('POPCEU'),('POPLUA'),('POPPG')),
expected(code,provider) AS (VALUES
  ('PIX35','UnivePayBRL'),('PIX16','BestPayBRL'),('PIX34','GdpPayBRL'),('PIX41','QQPayBRL')),
live AS (
  SELECT p.source_name site,btrim(c.channel_data->>'channel_name') code,
    nullif(btrim(c.channel_data->>'provider'),'') provider,c.observed_at
  FROM private.prepared_aggregate_native_catalog() p
  JOIN private.ar_middle_channel_platforms b ON b.enabled AND b.dashboard_platform_id=p.id::uuid
    AND b.country_code=p.scope_group AND b.native_platform=p.source_name
  JOIN private.ar_middle_channels c USING(source_origin,source_tenant_id)
  JOIN private.ar_middle_channel_sync_state s USING(source_origin,source_tenant_id,order_type,snapshot_id,observed_at)
  WHERE p.source='ar' AND p.team='M8' AND p.scope_group='BR' AND p.currency='BRL'
    AND p.timezone='America/Sao_Paulo' AND c.is_present AND c.order_type='deposit'
    AND p.source_name IN (SELECT site FROM sites)
)
SELECT s.site,e.code,e.provider expected_provider,array_agg(DISTINCT v.provider) seen_providers,
  min(v.observed_at) observed_at,
  CASE WHEN count(v.code)=0 THEN 'absent'
       WHEN count(v.provider)<>count(v.code) THEN 'missing_provider'
       WHEN min(v.observed_at)<timestamptz '2026-12-28 03:00Z' THEN 'old_snapshot'
       WHEN count(distinct v.provider)<>1 THEN 'conflicting_providers'
       WHEN min(v.provider)<>e.provider THEN 'reassigned'
       WHEN EXISTS (SELECT 1 FROM private.dashboard_admin_provider_overrides o
         WHERE o.country IN ('BR','巴西') AND o.platform=s.site AND o.raw_provider=e.code)
         THEN 'override'
       ELSE 'match' END verdict
FROM sites s CROSS JOIN expected e LEFT JOIN live v ON v.site=s.site AND v.code=e.code
GROUP BY s.site,e.code,e.provider ORDER BY s.site,e.code;
