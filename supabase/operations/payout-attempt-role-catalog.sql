-- Register the page as assignable without changing any account's grants.
do $catalog$
declare
  catalog_id oid := 'private.dashboard_role_catalog()'::regprocedure;
  original jsonb := private.dashboard_role_catalog();
  page jsonb := '{
    "id":"payout_attempt_failures","moduleId":"provider","moduleLabel":"三方通道中心",
    "label":"三方出款失败比例",
    "actions":[{"id":"view","label":"查看目录与页面"},{"id":"query","label":"查询数据"},{"id":"detail","label":"查看明细"}],
    "requests":["catalog","payoutAttempts"]
  }';
  permissions jsonb := '[{"key":"payout_attempt_failures.view"},{"key":"payout_attempt_failures.query"},{"key":"payout_attempt_failures.detail"}]';
  old_page jsonb;
  old_permissions jsonb;
  pages jsonb;
  result jsonb;
  attributes jsonb;
begin
  -- The installed catalog is a private, immutable JSON literal. Preserve all
  -- other entries, including pages added independently of this release.
  select to_jsonb(p) - 'prosrc' into strict attributes
    from pg_catalog.pg_proc p
   where p.oid = catalog_id and not p.prosecdef and p.provolatile = 'i'
     and pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
     and p.proacl::text = '{postgres=X/postgres}'
     and p.proconfig = array['search_path=""']
     and p.prosrc = 'select ' || quote_literal(original::text) || '::jsonb';

  select jsonb_agg(p) into old_page from jsonb_array_elements(original->'pages') p
   where p->>'id' = page->>'id';
  select jsonb_agg(p order by n) into old_permissions
    from jsonb_array_elements(original->'permissions') with ordinality t(p,n)
   where split_part(p->>'key','.',1) = page->>'id';
  if old_page = jsonb_build_array(page) and old_permissions = permissions then
    return;
  end if;
  if old_page is not null or old_permissions is not null or
     (select count(*) from jsonb_array_elements(original->'pages') p
      where p->>'id' = 'provider_payout' and p->>'moduleId' = 'provider') <> 1 then
    raise exception 'payout_attempt_role_catalog_conflict';
  end if;

  select jsonb_agg(item order by n, position) into pages
    from jsonb_array_elements(original->'pages') with ordinality t(p,n)
    cross join lateral jsonb_array_elements(case when p->>'id' = 'provider_payout'
       then jsonb_build_array(p,page) else jsonb_build_array(p) end)
      with ordinality addition(item,position);
  result := jsonb_set(jsonb_set(original,'{pages}',pages),'{permissions}',(original->'permissions') || permissions);
  execute format('create or replace function private.dashboard_role_catalog() returns jsonb language sql immutable set search_path='''' as %L',
                 'select ' || quote_literal(result::text) || '::jsonb');
  if private.dashboard_role_catalog() is distinct from result or
     (select to_jsonb(p)-'prosrc' from pg_catalog.pg_proc p where p.oid = catalog_id) is distinct from attributes then
    raise exception 'payout_attempt_role_catalog_verification_failed';
  end if;
end
$catalog$;
