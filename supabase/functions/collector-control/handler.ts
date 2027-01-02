// @ts-ignore Deno source extension.
import { SecurityError, trustedProxyIp, verifiedSessionId } from '../_shared/application-security.ts';
export const DETAIL_CODES = new Set(['ok', 'starting', 'stopped', 'stop_requested', 'spawn_failed', 'exited', 'restart_backoff', 'restart_limit', 'stop_timeout', 'local_lock', 'external_running', 'low_disk', 'unavailable', 'config_invalid', 'manager_restarted', 'orphaned_process', 'auth_unavailable', 'network_unavailable']);
const STATES = new Set(['stopped', 'starting', 'running', 'stopping', 'failed', 'blocked', 'external_running']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TASK_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const instanceId = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
type ObjectValue = Record<string, unknown>;
type Options = { url: string; publicKey: string; serviceKey: string; proxyKeySha256: string; allowedOrigins: string[]; fetch?: typeof fetch; randomBytes?: (size: number) => Uint8Array;
  businessStore?: boolean; businessIngest?: boolean;
  // Offline readers supply an independently joined snapshot. Devices cannot attest to M8 receipts.
  readBusinessRecords?: (actor: string) => Promise<unknown> };
class PublicError extends Error { constructor(public status: number, public code: string) { super(code); } }
const fail = (status: number, code: string): never => { throw new PublicError(status, code); };
const object = (value: unknown): value is ObjectValue => !!value && typeof value === 'object' && !Array.isArray(value);
function fields(value: ObjectValue, required: string[]) {
  if (Object.keys(value).length !== required.length || required.some(key => !(key in value))) fail(400, 'invalid_request');
}
function validPolicy(value: unknown) {
  if (!object(value)) return false;
  fields(value, ['autoLogin', 'intervalSeconds', 'notifyGroup']);
  const { autoLogin, intervalSeconds, notifyGroup } = value;
  return (autoLogin === null || typeof autoLogin === 'boolean') &&
    (intervalSeconds === null || Number.isSafeInteger(intervalSeconds) && Number(intervalSeconds) >= 60 && Number(intervalSeconds) <= 86400) &&
    (notifyGroup === null || typeof notifyGroup === 'string' && /^[A-Za-z0-9_-]{1,48}$/.test(notifyGroup) && !/^-?[0-9]+$/.test(notifyGroup));
}
// v1 accepts only bounded, redacted scalar values. Rebuild the response so an
// adapter cannot accidentally return raw provider payloads or extra properties.
const proofReasons = new Set(['auth', 'timeout', 'rate_limit', 'network', 'rejected', 'missing_source', 'no_receipt', 'low_disk', 'unknown']);
const proofKey = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/;
const sensitiveAlias = /(?:[0-9]{6,}:[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]+\.|^WD[0-9]{14})/i;
function checkRecord(condition: unknown): asserts condition {
  if (!condition) throw new Error('invalid_snapshot');
}
function recordObject(raw: unknown, keys: string[]) {
  checkRecord(object(raw) && Object.keys(raw).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(raw, k)));
  return raw;
}
function recordKey(value: unknown, pattern: RegExp) {
  checkRecord(typeof value === 'string' && pattern.test(value) && !sensitiveAlias.test(value));
  return value;
}
function recordTime(value: unknown) {
  checkRecord(typeof value === 'string');
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,6}))?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(value);
  const ms = Date.parse(value);
  checkRecord(match && Number.isFinite(ms) && !value.startsWith('0000-') && new Date(match[1]).toISOString().slice(0,10) === match[1]);
  // Date.parse truncates fractional seconds past milliseconds.
  return { text: value, ms, micros: Number((match[2] || '').padEnd(6, '0').slice(3)) };
}
function earlier(a: ReturnType<typeof recordTime>, b: ReturnType<typeof recordTime>) {
  return a.ms < b.ms || (a.ms === b.ms && a.micros < b.micros);
}
function businessTotals(raw: ObjectValue) {
  const { count, amounts } = raw;
  checkRecord(count === null || (Number.isSafeInteger(count) && Number(count) >= 0));
  if (amounts === null) return { count, amounts: null };
  checkRecord(object(amounts) && Object.keys(amounts).length <= 16);
  const values: Record<string, string | null> = {};
  for (const [currency, amount] of Object.entries(amounts).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    checkRecord(/^[A-Z]{3,8}$/.test(currency));
    checkRecord(amount === null || (typeof amount === 'string' && /^(?:0|[1-9]\d{0,19})(?:\.\d{1,8})?$/.test(amount)));
    values[currency] = typeof amount === 'string' ? amount : null;
  }
  return { count, amounts: values };
}
function businessReceipt(raw: unknown, asOf: ReturnType<typeof recordTime>, m8: boolean) {
  if (raw === null) return null;
  const value = recordObject(raw, ['status', 'at', 'proof', 'reason', ...(m8 ? ['count', 'amounts'] : [])]);
  const { status, reason } = value;
  checkRecord(status === 'confirmed' || status === 'failed' || status === 'partial' || status === 'pending');
  checkRecord(reason === null || (typeof reason === 'string' && proofReasons.has(reason)));
  const at = value.at === null ? null : recordTime(value.at);
  const proof = value.proof === null ? null : recordKey(value.proof, proofKey);
  if (at) checkRecord(!earlier(asOf, at));
  if (status === 'confirmed') checkRecord(at && proof && reason === null);
  if (status === 'failed') checkRecord(at && reason);
  return { status, at: at?.text ?? null, proof, reason, ...(m8 ? businessTotals(value) : {}) };
}
function businessSnapshot(raw: unknown) {
  const input = recordObject(raw, ['version', 'asOf', 'partial', 'records']);
  const asOf = recordTime(input.asOf);
  checkRecord(input.version === 1 && typeof input.partial === 'boolean' && Array.isArray(input.records) && input.records.length <= 500);
  const seen = new Set<string>(), sent = new Set<string>(), zones = new Set<string>();
  const periods = new Map<string, string>();
  const records = [];
  for (const item of input.records) {
    const row = recordObject(item, ['taskId', 'platform', 'business', 'periodKey', 'zone', 'start', 'end', 'dueAt', 'group', 'source', 'm8', 'delivery']);
    const taskId = recordKey(row.taskId, TASK_ID), platform = recordKey(row.platform, /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
    const business = recordKey(row.business, /^[a-z][a-z0-9_]{0,47}$/), periodKey = recordKey(row.periodKey, proofKey);
    const group = row.group === null ? null : recordKey(row.group, /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/);
    const zone = recordKey(row.zone, /^[a-zA-Z][a-zA-Z0-9_+/-]{0,79}$/);
    if (!zones.has(zone)) {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      zones.add(zone);
    }
    const start = recordTime(row.start), end = recordTime(row.end);
    const dueAt = row.dueAt === null ? null : recordTime(row.dueAt).text;
    checkRecord(earlier(start, end) && (group !== null || (dueAt === null && row.delivery === null)));
    const period = [taskId, platform, business, periodKey];
    const key = JSON.stringify([...period, group]);
    checkRecord(!seen.has(key));
    seen.add(key);
    const source = row.source === null ? null : businessTotals(recordObject(row.source, ['count', 'amounts']));
    const m8 = businessReceipt(row.m8, asOf, true), delivery = businessReceipt(row.delivery, asOf, false);
    // One source window and M8 receipt apply to all delivery targets for a period.
    const periodId = JSON.stringify(period);
    const totals = JSON.stringify([zone, start.ms, start.micros, end.ms, end.micros, source, m8]);
    checkRecord(!periods.has(periodId) || periods.get(periodId) === totals);
    periods.set(periodId, totals);
    if (delivery?.status === 'confirmed') {
      const receipt = JSON.stringify([...period, delivery.proof]);
      checkRecord(!sent.has(receipt));
      sent.add(receipt);
    }
    records.push({ taskId, platform, business, periodKey, zone, start: start.text, end: end.text, dueAt, group, source, m8, delivery });
  }
  return { version: 1, asOf: asOf.text, partial: input.partial, records };
}
function label(value: unknown) { return typeof value === 'string' && value.trim().length >= 1 && value.length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/.test(value); }
function version(value: unknown) { return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,39}$/.test(value); }
function uuid(value: unknown) { return typeof value === 'string' && UUID.test(value); }
async function sha256(value: string) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(n => n.toString(16).padStart(2, '0')).join(''); }
async function boundedBody(request: Request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) fail(415, 'json_required');
  if (Number(request.headers.get('content-length') || 0) > 65536) fail(413, 'request_too_large');
  const reader = request.body?.getReader() || fail(400, 'invalid_request');
  const parts: Uint8Array[] = []; let length = 0;
  while (true) {
    const next = await reader.read(); if (next.done) break;
    length += next.value.length; if (length > 65536) { await reader.cancel(); fail(413, 'request_too_large'); }
    parts.push(next.value);
  }
  const all = new Uint8Array(length); let offset = 0;
  for (const part of parts) { all.set(part, offset); offset += part.length; }
  try { const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all)); if (!object(value)) fail(400, 'invalid_request'); return value; }
  catch { return fail(400, 'invalid_request'); }
}
const RESULT_CODES: Record<string, number> = { invalid_pairing: 401, device_denied: 401, device_revoked: 401, permission_denied: 403, revision_conflict: 409, task_unavailable: 409, device_limit: 409, pairing_limit: 429, invalid_request: 400, task_not_found: 404, device_not_found: 404, poll_too_soon: 429 };

export function createCollectorControlHandler(options: Options) {
  const fetcher = options.fetch || fetch;
  const randomBytes = options.randomBytes || ((size: number) => crypto.getRandomValues(new Uint8Array(size)));
  const randomHex = (size: number) => [...randomBytes(size)].map(n => n.toString(16).padStart(2, '0')).join('');
  async function upstream(path: string, token: string, key: string, body?: unknown) {
    const response = await fetcher(options.url.replace(/\/$/, '') + path, {
      method: body === undefined ? 'GET' : 'POST', headers: { apikey: key, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      if (path === '/auth/v1/user' && [401, 403].includes(response.status)) fail(401, 'login_required');
      fail(503, 'service_unavailable');
    }
    return response.json();
  }
  async function rpc(name: string, body: unknown) {
    const value = await upstream('/rest/v1/rpc/collector_control_' + name, options.serviceKey, options.serviceKey, body);
    if (!object(value) || typeof value.ok !== 'boolean') fail(503, 'service_unavailable');
    if (value.ok !== true) { const code = String(value.code); fail(RESULT_CODES[code] || 503, RESULT_CODES[code] ? code : 'service_unavailable'); }
    return value;
  }
  async function human(request: Request, token: string, needsEdit: boolean) {
    // Device tokens cannot be repurposed as human credentials, even if upstream Auth is unavailable.
    if (/^[a-f0-9]{64}$/.test(token)) fail(401, 'login_required');
    const ip = await trustedProxyIp(request, options.proxyKeySha256);
    const user = await upstream('/auth/v1/user', token, options.publicKey);
    if (!object(user) || !uuid(user.id)) fail(401, 'login_required');
    // Decode a session identifier only after Auth verified the bearer. A valid
    // Auth JWT alone cannot bypass the application's revoked/expired sessions.
    const session = verifiedSessionId(token);
    if (!session) fail(401, 'login_required');
    const approved = await upstream('/rest/v1/rpc/application_session_check', options.serviceKey, options.serviceKey,
      { p_user_id: user.id, p_session_id: session, p_surface: 'dashboard' });
    if (!object(approved) || approved.allowed !== true) fail(403, 'application_session_denied');
    const ipAllowed = await upstream('/rest/v1/rpc/application_auth_ip_check', options.serviceKey, options.serviceKey,
      { p_surface: 'dashboard', p_ip: ip, p_user_id: user.id });
    if (ipAllowed !== true) fail(403, 'ip_denied');
    const profiles = await upstream('/rest/v1/dashboard_profiles?select=auth_user_id,role,active&auth_user_id=eq.' + encodeURIComponent(String(user.id)) + '&limit=1', token, options.publicKey);
    const profile = Array.isArray(profiles) && profiles.length === 1 ? profiles[0] : null;
    if (!object(profile) || profile.auth_user_id !== user.id || profile.active !== true || !['owner', 'admin', 'viewer'].includes(String(profile.role))) fail(403, 'permission_denied');
    if (profile.role === 'owner') return { actor: String(user.id), canEdit: true, owner: true };
    const role = await upstream('/rest/v1/rpc/dashboard_role_access', token, options.publicKey, {});
    if (!object(role) || role.mode !== 'assigned' || role.canView !== true || !Array.isArray(role.permissions) || role.permissions.some(p => typeof p !== 'string') || !role.permissions.includes('collector_control.view')) fail(403, 'permission_denied');
    const canEdit = role.permissions.includes('collector_control.edit');
    if (needsEdit && !canEdit) fail(403, 'permission_denied');
    return { actor: String(user.id), canEdit, owner: false };
  }
  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get('origin');
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'Vary': 'Origin, Authorization', 'X-Content-Type-Options': 'nosniff' });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers });
    if (origin && !options.allowedOrigins.includes(origin)) return json({ ok: false, code: 'origin_denied' }, 403);
    if (origin) headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info');
    headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'POST') return json({ ok: false, code: 'method_not_allowed' }, 405);
    try {
      if (!options.url || !options.publicKey || !options.serviceKey) fail(503, 'service_unavailable');
      const body = await boundedBody(request);
      const action = body.action;
      if (typeof action !== 'string' || !['overview', 'reportBusinessRecords', 'createPairing', 'revokeDevice', 'setDesired', 'pair', 'poll'].includes(action)) fail(400, 'invalid_request');
      if (action === 'pair') {
        fields(body, ['action', 'code', 'agentVersion']);
        if (typeof body.code !== 'string' || !/^[0-9A-Fa-f]{32}$/.test(body.code) || !version(body.agentVersion)) fail(400, 'invalid_request');
        const token = randomHex(32);
        const value = await rpc('pair', { p_code_hash: await sha256(body.code.toUpperCase()), p_token_hash: await sha256(token), p_agent_version: body.agentVersion });
        if (!uuid(value.deviceId)) fail(503, 'service_unavailable');
        return json({ ok: true, deviceId: value.deviceId, token, pollSeconds: 15 });
      }
      if (action === 'reportBusinessRecords' && options.businessIngest !== true) fail(403, 'permission_denied');
      const authorization = request.headers.get('authorization') || '';
      const deviceAction = action === 'poll' || action === 'reportBusinessRecords';
      if (!/^Bearer [^\s]{1,4096}$/.test(authorization)) fail(401, deviceAction ? 'device_denied' : 'login_required');
      const token = authorization.slice(7);
      if (action === 'reportBusinessRecords') {
        fields(body, ['action', 'deviceId', 'snapshot']);
        if (!/^[a-f0-9]{64}$/.test(token)) fail(401, 'device_denied');
        if (!uuid(body.deviceId) || !object(body.snapshot) || !Array.isArray(body.snapshot.records) ||
            body.snapshot.records.length < 1 || body.snapshot.records.length > 100) fail(400, 'invalid_request');
        let snapshot: ReturnType<typeof businessSnapshot>;
        try {
          snapshot = businessSnapshot(body.snapshot);
        } catch {
          return fail(400, 'invalid_request');
        }
        if (snapshot.records.some(row => row.m8 !== null || row.taskId !== snapshot.records[0].taskId)) fail(400, 'invalid_request');
        // The device RPC authenticates this exact credential and applies the batch atomically.
        const { accepted, unchanged } = await rpc('business_report', {
          p_device_id: body.deviceId, p_token_hash: await sha256(token), p_snapshot: snapshot,
        });
        if (typeof accepted !== 'number' || !Number.isSafeInteger(accepted) || accepted < 0 ||
            typeof unchanged !== 'number' || !Number.isSafeInteger(unchanged) || unchanged < 0 ||
            accepted + unchanged !== snapshot.records.length) fail(503, 'service_unavailable');
        return json({ ok: true, accepted, unchanged });
      }
      if (action === 'poll') {
        fields(body, ['action', 'deviceId', 'agentVersion', 'tasks']);
        if (!/^[a-f0-9]{64}$/.test(token)) fail(401, 'device_denied');
        if (!uuid(body.deviceId) || !version(body.agentVersion) || !Array.isArray(body.tasks) || body.tasks.length > 100) fail(400, 'invalid_request');
        const seen = new Set();
        for (const task of body.tasks) {
          if (!object(task)) fail(400, 'invalid_request');
          const restartable = Object.prototype.hasOwnProperty.call(task, 'restartInstance');
          const wakeable = Object.prototype.hasOwnProperty.call(task, 'wakeInstance');
          const ack = Object.prototype.hasOwnProperty.call(task, 'policyApplied');
          fields(task, ['id', 'label', 'observedState', 'pid', 'detailCode', ...(restartable ? ['restartInstance'] : []), ...(wakeable ? ['wakeInstance'] : []), ...(ack ? ['policyApplied'] : [])]);
          if (ack && (!Number.isSafeInteger(task.policyApplied) || Number(task.policyApplied) < 0)) fail(400, 'invalid_request');
          if (task.detailCode === 'low_disk' && task.observedState !== 'blocked') fail(400, 'invalid_request');
          if (wakeable && (!instanceId(task.wakeInstance) || task.observedState !== 'stopped' || task.detailCode !== 'external_running' || task.pid !== null)) fail(400, 'invalid_request');
          if (restartable && (!instanceId(task.restartInstance) || task.observedState !== 'running' || task.detailCode !== 'ok' || task.pid === null)) fail(400, 'invalid_request');
          if (typeof task.id !== 'string' || !TASK_ID.test(task.id) || seen.has(task.id) || !label(task.label) || typeof task.observedState !== 'string' || !STATES.has(task.observedState) || typeof task.detailCode !== 'string' || !DETAIL_CODES.has(task.detailCode) || !(task.pid === null || (Number.isSafeInteger(task.pid) && Number(task.pid) > 0 && Number(task.pid) <= 2147483647))) fail(400, 'invalid_request');
          seen.add(task.id);
        }
        const value = await rpc('poll', { p_device_id: body.deviceId, p_token_hash: await sha256(token), p_agent_version: body.agentVersion, p_tasks: body.tasks });
        return json({ ok: true, pollSeconds: 15, tasks: value.tasks });
      }
      const access = await human(request, token, action !== 'overview');
      if (action === 'overview' && body.section === 'businessRecords') {
        fields(body, ['action', 'section']);
        // A collector operator's view/edit permissions do not imply access to business totals.
        if (!access.owner) fail(403, 'permission_denied');
        // RPC errors (including revoked access) propagate. Only an explicit null means no source.
        const raw = options.businessStore === true
          ? (await rpc('business_records', { p_actor: access.actor })).recordsSnapshot
          : options.readBusinessRecords ? await options.readBusinessRecords(access.actor) : null;
        return json({ ok: true, recordsSnapshot: raw === null ? null : businessSnapshot(raw) });
      }
      if (action === 'overview') {
        fields(body, ['action']);
        const value = await rpc('overview', {});
        return json({ ok: true, canEdit: access.canEdit, devices: value.devices });
      }
      if (action === 'createPairing') {
        fields(body, ['action', 'name']); if (!label(body.name)) fail(400, 'invalid_request');
        const code = randomHex(16).toUpperCase();
        const value = await rpc('create_pairing', { p_actor: access.actor, p_name: String(body.name).trim(), p_code_hash: await sha256(code) });
        return json({ ok: true, code, expiresAt: value.expiresAt });
      }
      if (action === 'revokeDevice') {
        fields(body, ['action', 'deviceId']); if (!uuid(body.deviceId)) fail(400, 'invalid_request');
        await rpc('revoke', { p_actor: access.actor, p_device_id: body.deviceId });
        return json({ ok: true });
      }
      // One authenticated target-state endpoint. Runtime intent, instance-bound
      // restart, one-use wake and policy are mutually exclusive, versioned requests.
      if (action !== 'setDesired') fail(400, 'invalid_request');
      const restart = Object.prototype.hasOwnProperty.call(body, 'restartInstance');
      const wake = Object.prototype.hasOwnProperty.call(body, 'wakeInstance');
      const settings = Object.prototype.hasOwnProperty.call(body, 'policy');
      const target = settings ? ['policy'] : wake ? ['desiredState', 'wakeInstance'] : restart ? ['desiredState', 'restartInstance'] : ['desiredState'];
      fields(body, ['action', 'deviceId', 'taskId', 'expectedRevision', ...target]);
      if (!uuid(body.deviceId) || typeof body.taskId !== 'string' || !TASK_ID.test(body.taskId) || !Number.isSafeInteger(body.expectedRevision) || Number(body.expectedRevision) < 0) fail(400, 'invalid_request');
      const task = { p_actor: access.actor, p_device_id: body.deviceId, p_task_id: body.taskId, p_expected_revision: body.expectedRevision };
      if (settings) {
        if (!validPolicy(body.policy)) fail(400, 'invalid_request');
        const value = await rpc('set_policy', { ...task, p_policy: body.policy });
        if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 0 ||
            !Number.isSafeInteger(value.policyRevision) || Number(value.policyRevision) < 0 ||
            Number(value.policyRevision) > Number(value.revision)) fail(503, 'service_unavailable');
        return json({ ok: true, revision: value.revision, policyRevision: value.policyRevision });
      }
      if (wake || restart ? body.desiredState !== 'running' || !instanceId(wake ? body.wakeInstance : body.restartInstance)
                  : body.desiredState !== 'running' && body.desiredState !== 'stopped') fail(400, 'invalid_request');
      const value = wake
        ? await rpc('request_wake', { ...task, p_wake_instance: body.wakeInstance })
        : restart
        ? await rpc('request_restart', { ...task, p_restart_instance: body.restartInstance })
        : await rpc('set_desired', { ...task, p_desired_state: body.desiredState });
      if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 0) fail(503, 'service_unavailable');
      return json({ ok: true, revision: value.revision });
    } catch (error) {
      // Never return/log upstream response bodies, Authorization, paths or exception messages.
      return error instanceof PublicError || error instanceof SecurityError ? json({ ok: false, code: error.code }, error.status) : json({ ok: false, code: 'service_unavailable' }, 503);
    }
  };
}
