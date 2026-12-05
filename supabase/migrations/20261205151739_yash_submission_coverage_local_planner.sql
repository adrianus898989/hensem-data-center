-- The live summary disables nested loops for its main aggregation. At this
-- helper's one-row day boundary, that setting suppresses both time index ranges.
set local lock_timeout = '2s';
set local statement_timeout = '8s';

do $migration$
declare
  before_change pg_proc%rowtype;
  after_change pg_proc%rowtype;
  original_settings constant text[] := array['search_path=""'];
  local_settings constant text[] := array['search_path=""', 'enable_nestloop=on'];
begin
  select * into strict before_change from pg_proc
  where oid = 'private.dashboard_admin_yash_submission_coverage(date)'::regprocedure;

  if md5(before_change.prosrc) <> '10d09a786ea5dfd56a4ec90a9e0597d4'
     or before_change.prosecdef or before_change.provolatile <> 's'
     or before_change.proacl::text is distinct from '{postgres=X/postgres}'
     or (before_change.proconfig is distinct from original_settings
         and before_change.proconfig is distinct from local_settings) then
    raise exception 'yash_coverage_planner_baseline_mismatch';
  end if;

  if before_change.proconfig = original_settings then
    alter function private.dashboard_admin_yash_submission_coverage(date) set enable_nestloop to on;
  end if;

  select * into strict after_change from pg_proc where oid = before_change.oid;
  if after_change.proconfig is distinct from local_settings
     or (to_jsonb(after_change) - 'proconfig') is distinct from (to_jsonb(before_change) - 'proconfig') then
    raise exception 'yash_coverage_planner_postcondition_failed';
  end if;
end;
$migration$;
