// Single observation for an existing withdrawal. The scoped RPC owns identity matching,
// field provenance and the durable receipt; a network failure is never an acknowledgement.
type Value = Record<string, unknown>;
type Reply = {status: number; body: Value};
const stages = ['dispatched_at', 'submitted_at'] as const;
const required = ['action','version','observation_id','country_code','platform','currency','amount','order_no','applied_at','observed_at'];
const allowed = new Set<string>([...required, ...stages]);
const localClocks = new Map(
  [['ID/55FIVE/IDR','Asia/Jakarta'],['MY/MZPLAY/MYR','Asia/Kuala_Lumpur'],
   ['MM/6LOTTERY/MMK','Asia/Yangon'],['NG/FB999/NGN','Africa/Lagos']].map(([identity,timeZone])=>
    [identity,new Intl.DateTimeFormat('sv-SE',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'})] as const)
);
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const firstObservation = Date.parse('2020-01-01T00:00:00Z');
const fieldStatuses = new Set(['updated','confirmed','stale','unchanged']);
const isRecord = (value: unknown): value is Value => value !== null && typeof value === 'object' && !Array.isArray(value);
const failure = (status: number, error: string): Reply => ({status,body:{ok:false,error}});

function wallTime(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value) || value.startsWith('0000')) return false;
  const local = value.replace(' ','T'), ms = Date.parse(local+'Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0,19) === local;
}

function observedInstant(value: unknown, now: Date): number | null {
  if (typeof value !== 'string') return null;
  const parsed = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/.exec(value);
  if (!parsed || !wallTime(parsed[1].replace('T',' '))) return null;
  if(parsed[2]!=='Z'){
    const hours=Number(parsed[2].slice(1,3)),minutes=Number(parsed[2].slice(4));
    if(hours>14 || minutes>59 || hours===14&&minutes!==0)return null;
  }
  const time = Date.parse(value);
  return Number.isFinite(time) && time >= firstObservation && time <= now.getTime()+300000 ? time : null;
}

function validate(payload: Value, now: Date): Reply | undefined {
  if (Object.keys(payload).some(key=>!allowed.has(key)) || required.some(key=>!Object.hasOwn(payload,key)) ||
      payload.action !== 'observe_withdraw_times' || payload.version !== 1 ||
      typeof payload.observation_id !== 'string' || !uuid.test(payload.observation_id) ||
      typeof payload.country_code !== 'string' || typeof payload.platform !== 'string' || typeof payload.currency !== 'string' ||
      typeof payload.order_no !== 'string' || payload.order_no !== payload.order_no.trim() ||
      [...payload.order_no].length > 160 || !payload.order_no || /[\u0000-\u001f\u007f]/.test(payload.order_no) ||
      /^(?:-+|n\/a|none|null|undefined)$/i.test(payload.order_no) ||
      typeof payload.amount !== 'string' || !/^(?:0|[1-9]\d{0,13})\.\d{2}$/.test(payload.amount) ||
      BigInt(payload.amount.replace('.','')) > 9007199254740991n)
    return failure(422,'invalid_payload');
  const clock=localClocks.get([payload.country_code,payload.platform,payload.currency].join('/'));
  if(!clock)return failure(403,'scope_denied');
  const supplied = stages.filter(key=>Object.hasOwn(payload,key));
  const observed=observedInstant(payload.observed_at,now);
  if (!wallTime(payload.applied_at) || observed===null || !supplied.length) return failure(422,'invalid_payload');
  const applied = payload.applied_at,localObserved=clock.format(observed);
  if (supplied.some(key=>{
    const stamp=payload[key];return !wallTime(stamp) || stamp < applied || stamp > localObserved;
  })) return failure(422,'invalid_payload');
  // The RPC additionally checks all local clocks against the registered platform
  // time zone. Dispatch and submission may come from different source retries.
}

function mapDatabaseError(data: unknown): Reply {
  const code=isRecord(data)?data.message:undefined;
  switch(code){
    case 'ARO_TIME_AUTH_INVALID': return failure(401,'invalid_key');
    case 'ARO_TIME_SCOPE_DENIED': return failure(403,'scope_denied');
    case 'ARO_TIME_INVALID_PAYLOAD':
    case 'ARO_TIME_INVALID_TIME': return failure(422,'invalid_payload');
    case 'ARO_TIME_ORDER_NOT_FOUND':
    case 'ARO_TIME_IDENTITY_MISMATCH': return failure(404,'order_not_matched');
    case 'ARO_TIME_OBSERVATION_CONFLICT': return failure(409,'observation_conflict');
    case 'ARO_TIME_CLOCK_CONFLICT': return failure(409,'clock_conflict');
    default: return failure(503,'storage_unavailable');
  }
}

export async function observeWithdrawTimes(payload: Value, token: string, base: string, service: string,
    transport: typeof fetch, now: Date, signal: AbortSignal): Promise<Reply> {
  const invalid=validate(payload,now);
  if(invalid)return invalid;
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  const tokenHash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  const url=base.replace(/\/$/,'')+'/rest/v1/rpc/observe_ar_withdraw_times_v1';
  let response: Response;
  try{
    response=await transport(url,{method:'POST',headers:{apikey:service,Authorization:'Bearer '+service,'content-type':'application/json'},
      body:JSON.stringify({p_token_hash:tokenHash,p_payload:payload}),cache:'no-store',redirect:'error',
      signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])});
  }catch{return failure(503,'temporarily_unavailable');}
  const ack:unknown=await response.json().catch(()=>null);
  if(!response.ok)return mapDatabaseError(ack);
  if(!isRecord(ack) || ack.ok!==true || (ack.status!=='accepted'&&ack.status!=='unchanged') ||
      typeof ack.observation_id!=='string' || ack.observation_id.toLowerCase()!==String(payload.observation_id).toLowerCase() ||
      !isRecord(ack.fields))return failure(503,'invalid_ack');
  const fields: Value={};
  for(const key of stages){
    const status=ack.fields[key];
    if(typeof status!=='string' || (Object.hasOwn(payload,key)?!fieldStatuses.has(status):status!=='not_provided'))
      return failure(503,'invalid_ack');
    fields[key]=status;
  }
  return {status:200,body:{ok:true,status:ack.status,observation_id:ack.observation_id,fields}};
}
