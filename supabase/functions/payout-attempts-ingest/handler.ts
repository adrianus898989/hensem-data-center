const SOURCE_HEADERS = {
  AR: "X-AR-Key",
  NEWAR: "X-Newar-Detail-Key",
  YASH: "X-Yash-Key",
} as const;
const MAX_BYTES = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,159}$/;
const MONEY = /^(?:0|[1-9]\d{0,19})(?:\.\d{1,8})?$/;
const SENSITIVE =
  /@|https?:|\b(?:bank|account|card|phone|email|iban|swift|wallet|address|upi)\b|银行卡|收款人|收款账户|手机号|\+\d{5}|(?:\d[ .()/+-]?){7,}/iu;
const REASONS = new Set(
  ("INSUFFICIENT_BALANCE CHANNEL_UNAVAILABLE CHANNEL_LIMIT TIMEOUT PROVIDER_REJECTED DUPLICATE_ORDER RISK_REJECTED INVALID_PAYMENT_DETAILS PAYMENT_FAILED CALLBACK_FAILED CANCELLED SYSTEM_ERROR OTHER 余额不足 通道不可用 通道限额 超时 三方拒绝 重复订单 风控拒绝 收款资料无效 支付失败 代付失败 回调失败 已取消 系统错误 其他")
    .split(" "),
);
const COMMON = [
  "version",
  "action",
  "source",
  "country_code",
  "platform",
  "local_date",
  "currency",
  "observed_at",
  "run_id",
  "batch_id",
];
const ORDER = [
  "order_id",
  "applied_at",
  "amount",
  "status",
  "expected_attempt_count",
];
const ATTEMPT = [
  "order_id",
  "attempt_id",
  "provider",
  "channel",
  "sub_order_no",
  "third_party_order_no",
  "status",
  "source_status",
  "operator_name",
  "submitted_at",
  "status_at",
  "amount",
  "failure_reason",
];
type Obj = Record<string, unknown>;
class InputError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
function invalid(): never {
  throw new InputError(422, "invalid_payload");
}
function object(v: unknown): v is Obj {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function shape(v: unknown, allowed: string[]): asserts v is Obj {
  if (!object(v) || Object.keys(v).some((k) => !allowed.includes(k))) invalid();
}
function str(v: unknown, p: RegExp): v is string {
  return typeof v === "string" && p.test(v);
}
function int(v: unknown, max = Number.MAX_SAFE_INTEGER): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= max;
}
function day(v: unknown): boolean {
  if (!str(v, /^\d{4}-\d\d-\d\d$/)) return false;
  const t = Date.parse(v + "T00:00:00Z");
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
}
function stamp(v: unknown): boolean {
  return str(
    v,
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/,
  ) && day(v.slice(0, 10)) && Number.isFinite(Date.parse(v));
}
const CHANNEL_LABELS = new Set([
  "UPI",
  "BANK",
  "BANK CARD",
  "BANK TRANSFER",
  "IMPS",
  "NEFT",
  "RTGS",
  "USDT",
  "WALLET",
]);
function safeLabel(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v !== "string" || v.length > 160) invalid();
  return /^[\p{L}\p{M}\p{N} _.()/-]{1,100}$/u.test(v) && v.trim() === v &&
      !SENSITIVE.test(v)
    ? v
    : null;
}
// A routing label may be a rail alone or a short vendor code with a known rail
// suffix. Never exempt a free-form string just because it contains "UPI".
function paymentLabel(v: unknown): string | null {
  if (typeof v === "string") {
    if (CHANNEL_LABELS.has(v.toUpperCase())) return v;
    const parts = /^([A-Za-z][A-Za-z0-9]{0,31})[-_ ]([A-Za-z]+(?: [A-Za-z]+)?)$/
      .exec(v);
    if (
      parts && CHANNEL_LABELS.has(parts[2].toUpperCase()) && safeLabel(parts[1])
    ) return v;
  }
  return safeLabel(v);
}
function optionalId(v: unknown): void {
  if (v != null && !str(v, ID)) invalid();
}
function validateAmount(v: unknown): void {
  if (v != null && !str(v, MONEY)) invalid();
}
function unique(values: string[]): void {
  if (new Set(values).size !== values.length) invalid();
}
export function validatePayoutRequest(v: unknown, source: string): Obj {
  shape(v, [
    ...COMMON,
    ...(object(v) && v.action === "seal"
      ? [
        "source_order_count",
        "source_attempt_count",
        "orders_enumerated",
        "details_enumerated",
      ]
      : ["orders", "attempts"]),
  ]);
  if (
    v.version !== 1 || v.source !== source ||
    !str(v.country_code, /^[A-Z]{2}$/) ||
    !str(v.platform, /^[A-Za-z0-9][A-Za-z0-9_. -]{0,63}$/) ||
    !str(v.currency, /^[A-Z][A-Z0-9]{1,11}$/) || !day(v.local_date) ||
    !stamp(v.observed_at) || !str(v.run_id, UUID) || !str(v.batch_id, UUID)
  ) invalid();
  if (v.action === "seal") {
    if (
      !int(v.source_order_count) || !int(v.source_attempt_count) ||
      v.orders_enumerated !== true || v.details_enumerated !== true
    ) invalid();
    return v;
  }
  if (
    v.action !== "batch" || !Array.isArray(v.orders) ||
    !Array.isArray(v.attempts) || v.orders.length > 200 ||
    v.attempts.length > 500 || !v.orders.length && !v.attempts.length
  ) invalid();
  const orderKeys: string[] = [], attemptKeys: string[] = [];
  for (const o of v.orders) {
    shape(o, ORDER);
    if (
      !str(o.order_id, ID) || !stamp(o.applied_at) ||
      !Object.hasOwn(o, "expected_attempt_count") ||
      o.expected_attempt_count !== null &&
        !int(o.expected_attempt_count, 2147483647)
    ) invalid();
    validateAmount(o.amount);
    o.status = safeLabel(o.status);
    orderKeys.push(o.order_id);
  }
  for (const a of v.attempts) {
    shape(a, ATTEMPT);
    if (
      !str(a.order_id, ID) || !str(a.attempt_id, ID) ||
      !["success", "failed", "pending", "other"].includes(String(a.status)) ||
      typeof a.status !== "string"
    ) invalid();
    validateAmount(a.amount);
    optionalId(a.sub_order_no);
    optionalId(a.third_party_order_no);
    a.provider = paymentLabel(a.provider);
    a.channel = paymentLabel(a.channel);
    a.source_status = safeLabel(a.source_status);
    const actor = safeLabel(a.operator_name);
    a.operator_name = actor && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(actor)
      ? actor
      : null;
    for (const key of ["submitted_at", "status_at"]) {
      if (a[key] != null && !stamp(a[key])) invalid();
    }
    const reason = a.failure_reason;
    if (reason != null && (typeof reason !== "string" || reason.length > 160)) {
      invalid();
    }
    const arCallbackFailure = source === "AR" && a.status === "failed" &&
      reason === "三方回调出款失败";
    a.failure_reason = typeof reason === "string" &&
        (REASONS.has(reason) || arCallbackFailure)
      ? reason
      : null;
    attemptKeys.push(JSON.stringify([a.order_id, a.attempt_id]));
  }
  unique(orderKeys);
  unique(attemptKeys);
  return v;
}
async function readBytes(req: Request): Promise<Uint8Array<ArrayBuffer>> {
  if (Number(req.headers.get("content-length")) > MAX_BYTES) {
    throw new InputError(413, "payload_too_large");
  }
  const reader = req.body?.getReader();
  if (!reader) invalid();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_BYTES) {
        await reader.cancel();
        throw new InputError(413, "payload_too_large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return bytes;
}
async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(
    new Uint8Array(hash),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
}
function json(status: number, body: Obj) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}
export function createPayoutAttemptHandler(
  env: Record<string, string | undefined>,
  transport: typeof fetch = fetch,
) {
  return async (req: Request): Promise<Response> => {
    try {
      if (req.method !== "POST") {
        throw new InputError(405, "method_not_allowed");
      }
      const headers = Object.entries(SOURCE_HEADERS).filter(([, name]) =>
        req.headers.has(name)
      );
      if (headers.length !== 1) throw new InputError(401, "invalid_key");
      const [[source, header]] = headers;
      const token = req.headers.get(header);
      if (!str(token, /^[A-Za-z0-9_-]{32,256}$/)) {
        throw new InputError(401, "invalid_key");
      }
      if (
        !/^application\/json(?:\s*;|$)/i.test(
          req.headers.get("content-type") || "",
        )
      ) throw new InputError(415, "unsupported_media_type");
      const raw = await readBytes(req);
      let input: unknown;
      try {
        input = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(raw),
        );
      } catch {
        invalid();
      }
      const data = validatePayoutRequest(input, source);
      const sha = await digest(raw);
      // Older NEWAR outboxes used this worker key. PostgreSQL authorizes and
      // stores the native platform name; the receipt still identifies the bytes sent.
      if (
        source === "NEWAR" && data.country_code === "IN" &&
        data.currency === "INR" && data.platform === "DHANIWIN"
      ) data.platform = "DhaniWin";
      const key = env.SUPABASE_SERVICE_ROLE_KEY;
      const url = new URL(env.SUPABASE_URL || "");
      if (
        url.protocol !== "https:" || url.username || url.password ||
        url.search || url.hash || url.pathname !== "/" || !key
      ) throw new Error("invalid_configuration");
      const res = await transport(
        `${url.origin}/rest/v1/rpc/payout_attempt_ingest_v1`,
        {
          method: "POST",
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            p_token_hash: await digest(new TextEncoder().encode(token)),
            p_payload_sha256: sha,
            p_request: data,
          }),
          signal: AbortSignal.timeout(25000),
          redirect: "error",
          cache: "no-store",
        },
      );
      const ack = await res.json().catch(() => null);
      if (!res.ok) {
        const code = object(ack) ? ack.code : null,
          msg = object(ack) ? ack.message : null;
        if (msg === "PAYOUT_AUTH") throw new InputError(401, "invalid_key");
        if (msg === "PAYOUT_SCOPE") throw new InputError(403, "scope_denied");
        if (code === "23505" || code === "23503") {
          throw new InputError(
            409,
            typeof msg === "string" && /^PAYOUT_[A-Z_]+$/.test(msg)
              ? msg.toLowerCase()
              : "batch_conflict",
          );
        }
        if (
          code === "22023" || code === "23514" || code === "22003" ||
          code === "23502"
        ) invalid();
        throw new Error("storage_unavailable");
      }
      const seal = data.action === "seal";
      const no = seal ? data.source_order_count : (data.orders as Obj[]).length,
        na = seal ? data.source_attempt_count : (data.attempts as Obj[]).length;
      if (
        !object(ack) || ack.ok !== true ||
        !["accepted", "unchanged"].includes(String(ack.status)) ||
        ack.action !== data.action || ack.run_id !== data.run_id ||
        ack.batch_id !== data.batch_id || ack.payload_sha256 !== sha ||
        ack.order_count !== no || ack.attempt_count !== na ||
        ack.complete !== seal
      ) throw new Error("invalid_ack");
      return json(200, {
        ok: true,
        status: ack.status,
        action: data.action,
        run_id: data.run_id,
        batch_id: data.batch_id,
        payload_sha256: sha,
        order_count: no,
        attempt_count: na,
        complete: seal,
      });
    } catch (e) {
      return e instanceof InputError
        ? json(e.status, { ok: false, error: e.code })
        : json(503, { ok: false, error: "storage_unavailable" });
    }
  };
}
