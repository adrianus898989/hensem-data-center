# Collector control — single-task restart

This release controls registered Python tasks on the user's existing Macs. It does
not deploy collectors to cloud compute or modify source-platform business rules.
The first installation includes a harmless demo task; production collectors are
registered separately with their exact interpreter, arguments and working path.

## HTTP contract

Endpoint: `/functions/v1/collector-control`, JSON POST only. Replies are JSON with
`ok: true`, or `ok: false, code: <bounded public error code>`. No credentials,
child stdout, arbitrary commands, or arbitrary filesystem paths enter this API.
Human calls use the current Supabase Auth bearer plus the public API key. Device
polls use a separate random bearer; the database stores only its SHA-256 hash.

Admin actions:

- `{action:"overview"}` -> `{ok:true,canEdit:boolean,devices:[{id,name,lastSeenAt,
  revokedAt,agentVersion,tasks:[{id,label,desiredState,revision,observedState,pid,
  updatedAt,detailCode}]}]}`. Offline is computed from lastSeenAt > 90 seconds.
  Process state must never be described as successful order ingestion.
- `{action:"createPairing",name:string}` -> `{ok:true,code:string,expiresAt:string}`.
  A random single-use code expires after ten minutes. Store its hash only.
- `{action:"revokeDevice",deviceId:uuid}` -> `{ok:true}`. Revocation rejects future
  polls; it is not a claim that an offline machine's processes have been stopped.
- `{action:"setDesired",deviceId:uuid,taskId:string,desiredState:"running"|"stopped",
  expectedRevision:integer}` -> `{ok:true,revision:integer}`. Atomically compare
  revision, increment on change, stamp requesting Auth user. Reject unknown tasks.
  An identical desired state is idempotent. A conflict returns HTTP 409.

Device actions:

- `{action:"pair",code:string,agentVersion:string}` ->
  `{ok:true,deviceId:uuid,token:string,pollSeconds:15}`. Single atomic consumption.
- `{action:"poll",deviceId:uuid,agentVersion:string,tasks:[{id,label,
  observedState,pid:null|integer,detailCode:string}]}` ->
  `{ok:true,pollSeconds:15,tasks:[{id,desiredState,revision}]}`.
  Tasks are registered by the paired device; new tasks default to stopped. A task
  absent from this inventory is excluded from commands and marked unavailable.
  All inventories and statuses are bounded; each poll touches only its device.

Task ids: `[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}`. Names and labels: 1..80 characters,
no control characters. Maximum 100 current tasks/device in a poll, no duplicate ids.
Overview may also retain up to 100 unavailable tasks/device (200 total).
States:
`stopped`, `starting`, `running`, `stopping`, `failed`, `blocked`, `external_running`.
Detail codes are fixed codes, never exception text or raw child output.

## Optional restart support in manager 1.1

A local task owner opts in per independent, checkpoint-safe program with
`restart_safe: true`. The default is false. The authenticated guardian and the
manager must agree about the current process, task definition and permission.
Only a running, owned task with a PID and `ok` detail may include the optional
`restartInstance` in its inventory. This is the 32 lowercase hexadecimal digit
identifier of one child lifetime. It conveys no privileges.

The overview adds `restartInstance` (nullable) and `restartPending`. An authorized
operator can submit `{action:"setDesired",desiredState:"running",deviceId,taskId,expectedRevision,restartInstance}`.
On acceptance the response contains `{ok:true,revision}` with the incremented
revision. A competing request or change of instance invalidates the request.
An outstanding restart expires after 90 seconds. Stops, revocation, missing
inventory, loss of eligibility or an offline interval cancel delivery.
Only the matching task receives an extra `restartInstance` on the existing
running instruction. A replacement can start only on a later successful poll,
after the old process group has exited and while the requested state remains
running. No client-side stop/start sequence is needed. Verify a new instance
and business receipts separately. A multi-platform task restarts as a unit.

Existing installations use `supabase/collector-control-restart.sql`, which checks
the baseline and refuses unexpected function definitions. Update the service,
proxy, dashboard and manager before opting in any tasks.

## Access and implementation boundaries

Owner accounts with a fresh active dashboard profile have access. Non-owner
accounts require assigned-role permissions `collector_control.view` and, for
mutations, `collector_control.edit`; the existing legacy allow-all fallback must
not grant these permissions. A hidden menu is not authorization. Check access on
each human request, before constructing privileged database calls. Device tokens
cannot list or control another machine or use human actions.

Dedicated control tables have RLS enabled and no anon/authenticated direct grants.
Transactional RPC helpers are service-role-only, SECURITY INVOKER, with a fixed
search path. Preserve existing profiles, collectors, orders and business tables.
Record bounded control audit events without secret values. No deployment or live
collector action is required for local acceptance tests.

## Local supervisor

One Python-standard-library manager per Mac, running as the original macOS user.
Only local allowlisted task definitions can become argv arrays (`shell=False`).
Preserve exact cwd, interpreter, args, source state directories and browser ports.
Control APIs never accept code, commands, paths, credentials or edited arguments.
Only a fresh successful poll may start a task. Network failure leaves existing
children running; an offline UI must not show a queued start as running.

Use singleton and per-task locks, retain process ownership evidence, and do not
signal unrelated or manually started processes. Stop uses SIGINT on the managed
process group, with a bounded wait; no automatic SIGKILL or forced data loss.
Manual stop must not trigger automatic restart. Crashes use bounded backoff and
eventually block; auth errors in a still-running child are not solved by restart.
Store state/credentials privately and durably; preserve pending collector data.
Manager event logs rotate and contain no tokens; do not upload raw child logs.
The first release reports process health only. Data freshness, authentication
health, auto-login and backfill require per-collector adapters and must be shown
as not yet connected, not fabricated.

## Acceptance

Test cross-device denial, legacy denial, expired/reused pairing, revision conflict,
duplicate clicks, failed and delayed polls, spawn failure, graceful stop and
preserved files. Exercise the local manager with a temporary dummy process only.
Existing collectors and their browser profiles must never be started or stopped
by development or tests. UI empty/offline/error states must remain actionable.


## Per-task settings in manager 1.2

An authenticated editor can change a single task with
`{action:"setDesired",deviceId,taskId,expectedRevision,policy}`. The policy contains
exactly autoLogin (boolean), intervalSeconds (integer 60 through 86400) and
notifyGroup (local route alias or off). Each value may be null to retain local
defaults. No credentials, commands, locations or destination IDs are accepted.
A changed policy advances revision and policyRevision. A redundant save at the
current revision returns the same versions. A policy cannot carry a runtime
intent or a restart. Only an adapter receipt may populate policyApplied.
External tasks can be monitored and have settings staged while their original
launcher remains the sole owner of their lifecycle.

## Optional period evidence in the existing control panel

The two operations below are independent and disabled by default. The panel
loads records only on explicit open or refresh. Heartbeats and the 15-second
overview keep their original payloads.

- Human `{action:"overview",section:"businessRecords"}` uses the existing authenticated Worker
  path. The verified active owner needs explicit task, platform and business
  grants within the current dashboard scope. With no reader or eligible route
  the response is `{ok:true,recordsSnapshot:null}`. A configured route with no
  observations returns an empty records list. Errors fail closed.
- Device `{action:"reportBusinessRecords",deviceId,snapshot}` is direct Edge
  only. Send 1–100 records from a single registered task, at most 65,536
  bytes including the envelope. Each record must set `m8:null`. A successful
  response returns `{ok:true,accepted,unchanged}`, whose counts sum to the input
  record count. This receipt never advances an order cursor or triggers a send.

See [period storage and access](docs/collector-period-store.md) for activation,
independent M8 reconciliation and rollback. The [local join](docs/collector-period-join.md)
remains available for isolated fixture validation.
