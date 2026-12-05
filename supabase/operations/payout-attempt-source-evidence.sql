-- Install after the v2 payout attempt intake. Verified messages belong to the
-- business attempt, while its capture rows can be retired by the next snapshot.
begin;
create table if not exists private.payout_attempt_source_evidence (
  evidence_id bigint generated always as identity primary key,
  anchor_run_id uuid not null,
  source text not null check(source='NEWAR'),
  country_code text not null, platform text not null, local_date date not null, currency text not null,
  order_id text not null, applied_at timestamptz not null, order_amount numeric(28,8) not null,
  attempt_id text not null, status_at timestamptz not null, source_status text not null,
  provider text not null, channel text not null,
  -- Store reviewed business phrases only. Source screens may contain personal
  -- or payment details and their unfiltered text must never be stored here.
  provider_detail_message text check(provider_detail_message in ('artificial cancel')),
  parent_backend_note text check(parent_backend_note in ('没有可用出款通道')),
  verified_at timestamptz not null default statement_timestamp(),
  check (provider_detail_message is not null or parent_backend_note is not null),
  unique(source,country_code,platform,local_date,currency,order_id,attempt_id)
);
alter table private.payout_attempt_source_evidence enable row level security;
revoke all on private.payout_attempt_source_evidence from public,anon,authenticated,service_role;
revoke all on sequence private.payout_attempt_source_evidence_evidence_id_seq from public,anon,authenticated,service_role;

create or replace view private.payout_attempt_matched_source_evidence with (security_invoker=true) as
  select r.id as run_id,e.evidence_id,e.order_id,e.attempt_id,e.provider_detail_message,e.parent_backend_note
    from private.payout_attempt_source_evidence e
    join private.payout_attempt_runs r using (source,country_code,platform,local_date,currency)
    join private.payout_attempt_orders o on o.run_id=r.id and o.order_id=e.order_id
    join private.payout_attempts a on a.run_id=o.run_id and a.order_id=o.order_id and a.attempt_id=e.attempt_id
   where not r.superseded and (to_jsonb(r)->>'report_visible')::boolean is true
     and o.applied_at=e.applied_at and o.amount=e.order_amount and o.expected_attempt_count=1
     and a.status='failed' and a.source_status=e.source_status and a.status_at=e.status_at
     and a.provider=e.provider and a.channel=e.channel
     and not exists(select 1 from private.payout_attempts another
                     where another.run_id=o.run_id and another.order_id=o.order_id
                       and another.attempt_id<>a.attempt_id);
revoke all on private.payout_attempt_matched_source_evidence from public,anon,authenticated,service_role;

-- A write is accepted only while its independently verified original version
-- is still published. Hold the row lock until the evidence transaction ends.
create or replace function private.check_payout_attempt_source_evidence()
returns trigger language plpgsql volatile security invoker set search_path='' as $fn$
begin
  if tg_op='UPDATE' then
    raise exception using errcode='23514',message='payout_source_evidence_immutable';
  end if;
  perform 1 from private.payout_attempt_runs r
   where r.id=new.anchor_run_id and not r.superseded and r.report_visible for share;
  if not found or not exists(select 1 from private.payout_attempt_matched_source_evidence e
                              where e.evidence_id=new.evidence_id and e.run_id=new.anchor_run_id) then
    raise exception using errcode='23514',message='payout_source_evidence_anchor_mismatch';
  end if;
  return null;
end;
$fn$;
revoke all on function private.check_payout_attempt_source_evidence() from public,anon,authenticated,service_role;
create or replace trigger check_payout_attempt_source_evidence
  after insert or update on private.payout_attempt_source_evidence
  for each row execute function private.check_payout_attempt_source_evidence();
commit;
