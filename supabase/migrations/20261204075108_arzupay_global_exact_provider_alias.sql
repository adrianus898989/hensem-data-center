-- Insert only the explicit global lookup into each existing private resolver.
-- The live and clean-install country dictionaries have different histories.
begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
create or replace function private.dashboard_global_exact_provider_alias(p_name text)
returns text language sql immutable strict parallel safe set search_path='' as $function$
 select $global_aliases${"ArzuPay-QR":"ArzuPay"}$global_aliases$::jsonb->>btrim(p_name);
$function$;
revoke all on function private.dashboard_global_exact_provider_alias(text) from public,anon,authenticated,service_role;

do $patch$
declare
  spec record;
  fn pg_proc%rowtype;
  body text;
begin
  for spec in select * from (values
    ('private.dashboard_admin_live_provider_alias(text,text)',
     'select coalesce(displays->>', 'select coalesce(private.dashboard_global_exact_provider_alias(raw_name),displays->>',
     array['864510706c200eb7d7a1dbf7e24bcf22','2db9f826799118dfc275f22848ed4761'],
     array['ca07fc2391c184d626fef181faf08775','112c243003e9ba5c1efd6c8978cb9f7c'],false),
    ('private.dashboard_admin_live_confirmed_usdt_provider(text,text)',
     'select (case coalesce($countries$', 'select coalesce(private.dashboard_global_exact_provider_alias(p_raw),(case coalesce($countries$',
     array['51796f8b2aa2c69e24cafcbab8abe7f3'],array['be222c60ed52dd6f5e0fe9297e57a9fe'],true)
  ) as resolvers(signature,previous_text,replacement_text,before_hashes,after_hashes,wrap_expression) loop
    select * into strict fn from pg_proc where oid=spec.signature::regprocedure;
    if fn.proowner<>'postgres'::regrole or fn.proacl::text is distinct from '{postgres=X/postgres}'
       or fn.prosecdef or fn.provolatile<>'i' or fn.proconfig is distinct from array['search_path=""']::text[] then
      raise exception 'unexpected resolver permissions: %',spec.signature;
    end if;
    if md5(fn.prosrc)=any(spec.after_hashes) then continue; end if;
    if not (md5(fn.prosrc)=any(spec.before_hashes)) then
      raise exception 'unexpected provider definition: %',spec.signature;
    end if;
    body:=replace(fn.prosrc,spec.previous_text,spec.replacement_text);
    if spec.wrap_expression then body:=regexp_replace(body,'\);([[:space:]]*)$', '));\1'); end if;
    if not (md5(body)=any(spec.after_hashes)) then raise exception 'unexpected alias patch: %',spec.signature; end if;
    execute replace(pg_get_functiondef(fn.oid),'$function$'||fn.prosrc||'$function$','$function$'||body||'$function$');
  end loop;
end;
$patch$;
commit;
