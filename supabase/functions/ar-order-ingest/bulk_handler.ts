import { createAROrderHandler, validateAROrderPayload, dualMoneyAck } from './base_handler.ts';
import { observeWithdrawTimes } from './withdraw_time_observation.ts';

export const BULK_LIMITS = Object.freeze({bytes: 900 * 1024, rows: 2000, batches: 160,
  concurrency: 2, deadlineMs: 90000, legacyBytes: 1024 * 1024});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Value = Record<string, unknown>;
type Runtime = { monotonic?: () => number; deadlineMs?: number };
type Result = {batch_id: string; http_status: number; receipt?: Value; error?: string};
const object = (value: unknown): value is Value => !!value && typeof value === 'object' && !Array.isArray(value);
const exact = (value: Value, fields: string[]) => Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value,key));
const send = (status: number, value: unknown) => new Response(JSON.stringify(value), {status,
  headers: {'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
const error = (status: number, code: string) => send(status, {ok:false,error:code});
class Rejected extends Error {
  readonly status: number;
  readonly safeCode: string;
  constructor(status: number, safeCode: string) {
    super(safeCode); this.status=status; this.safeCode=safeCode;
  }
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Rejected(503,'bulk_timeout_unconfirmed'));
  return new Promise((resolve,reject) => {
    const abort = () => reject(new Rejected(503,'bulk_timeout_unconfirmed'));
    signal.addEventListener('abort',abort,{once:true});
    promise.then(resolve,reject).finally(() => signal.removeEventListener('abort',abort));
  });
}

async function boundedBody(request: Request, signal: AbortSignal): Promise<{value:unknown; raw:Uint8Array}> {
  const reader=request.body?.getReader();
  if (!reader) throw new Rejected(422,'invalid_payload');
  let size=0, complete=false;
  const chunks:Uint8Array[]=[];
  try {
    while(true) {
      const item=await raceAbort(reader.read(),signal);
      if(item.done) { complete=true; break; }
      size+=item.value.byteLength;
      if(size>BULK_LIMITS.legacyBytes) throw new Rejected(413,'payload_too_large');
      chunks.push(item.value);
    }
  } finally {
    if(!complete) void reader.cancel().catch(()=>{});
    try {reader.releaseLock();} catch {/* No raw reader/transport errors escape. */}
  }
  const raw=new Uint8Array(size);
  let offset=0;
  for(const chunk of chunks) {raw.set(chunk,offset);offset+=chunk.byteLength;}
  try {return {value:JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)),raw};}
  catch {throw new Rejected(422,'invalid_payload');}
}

export function validateBulkPayload(value: unknown, byteCount: number, now = new Date()): Value[] {
  if(byteCount>BULK_LIMITS.bytes) throw new Rejected(413,'payload_too_large');
  if(!object(value) || !exact(value,['action','version','request_id','batches']) ||
    value.action!=='ingest_many' || value.version!==1 || typeof value.request_id!=='string' || !UUID.test(value.request_id) ||
    !Array.isArray(value.batches) || value.batches.length<1 || value.batches.length>BULK_LIMITS.batches)
    throw new Rejected(422,'invalid_payload');
  const seen=new Set<string>(), batches:Value[]=[];
  let rows=0;
  for(const item of value.batches) {
    let child:Value;
    try {child=validateAROrderPayload(item,now);} catch {throw new Rejected(422,'invalid_payload');}
    if(child.action!=='ingest') throw new Rejected(422,'invalid_payload');
    const id=child.batch_id as string;
    // PostgreSQL UUIDs are case-insensitive; aliases must not be dispatched twice.
    const identity=id.toLowerCase();
    if(seen.has(identity)) throw new Rejected(422,'duplicate_batch_id');
    seen.add(identity);
    rows+=(child.orders as unknown[]).length;
    if(rows>BULK_LIMITS.rows) throw new Rejected(422,'too_many_orders');
    batches.push(child);
  }
  return batches;
}

const ERROR_STATUS:Record<string,number> = {invalid_key:401, scope_denied:403, batch_conflict:409,
  payload_too_large:413, unsupported_media_type:415, invalid_payload:422,
  not_configured:503, storage_unavailable:503, invalid_ack:503, temporarily_unavailable:503};

function safeFailure(body:unknown,status:number):{status:number;code:string} {
  const code=object(body)&&typeof body.error==='string'&&ERROR_STATUS[body.error]===status
    ? body.error : 'temporarily_unavailable';
  return {status:ERROR_STATUS[code],code};
}

async function projectChild(child:Value, response:Response):Promise<Result> {
  const id=child.batch_id as string;
  const body:unknown=await response.json().catch(()=>null);
  if(response.status!==200) {
    const failure=safeFailure(body,response.status);
    return {batch_id:id,http_status:failure.status,error:failure.code};
  }
  const money=dualMoneyAck(child);
  if(!object(body) || !exact(body,['ok','batch_id','order_count','status',...Object.keys(money)]) ||
    body.ok!==true || body.batch_id!==id || body.order_count!==(child.orders as unknown[]).length ||
    typeof body.status!=='string' || !['accepted','unchanged'].includes(body.status) ||
    Object.entries(money).some(([key,value])=>body[key]!==value))
    return {batch_id:id,http_status:503,error:'invalid_ack'};
  return {batch_id:id,http_status:200,receipt:body};
}

export function createBulkAROrderHandler(env:Record<string,string|undefined>, transport:typeof fetch=fetch,
    now:()=>Date=()=>new Date(), runtime:Runtime={}) {
  const deadlineMs=runtime.deadlineMs??BULK_LIMITS.deadlineMs;
  const clock=runtime.monotonic??(()=>performance.now());
  if(!Number.isInteger(deadlineMs)||deadlineMs<1||deadlineMs>BULK_LIMITS.deadlineMs)
    throw new Error('BULK_RUNTIME_INVALID');
  const legacy=createAROrderHandler(env,transport,now);
  return async(request:Request):Promise<Response>=>{
    // Preserve the original method/auth-format/media-type/config error priority.
    if(request.method!=='POST' || !/^[A-Za-z0-9_-]{32,256}$/.test(request.headers.get('X-AR-Key')||'') ||
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||'') ||
      !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return legacy(request);
    const started=clock();
    if(!Number.isFinite(started)) return error(503,'temporarily_unavailable');
    const deadline=started+deadlineMs, controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),deadlineMs);
    const onClientAbort=()=>controller.abort();
    request.signal.addEventListener('abort',onClientAbort,{once:true});
    if(request.signal.aborted) controller.abort();
    const stopped=()=>{const current=clock();return controller.signal.aborted || !Number.isFinite(current) || current>=deadline;};
    try {
      const {value,raw}=await boundedBody(request,controller.signal);
      if(object(value) && value.action==='observe_withdraw_times'){
        const reply=await raceAbort(observeWithdrawTimes(value,request.headers.get('X-AR-Key')!,
          env.SUPABASE_URL!,env.SUPABASE_SERVICE_ROLE_KEY!,transport,now(),controller.signal),controller.signal);
        return send(reply.status,reply.body);
      }
      if(!object(value)||value.action!=='ingest_many') {
        // Original single-scope contract and full original 1 MiB limit survive.
        return await raceAbort(legacy(new Request(request.url,{method:'POST',headers:request.headers,
          body:raw,signal:controller.signal})),controller.signal);
      }
      const batches=validateBulkPayload(value,raw.byteLength,now());
      const endpoint=(env.SUPABASE_URL||'').replace(/\/$/,'')+'/rest/v1/rpc/publish_ar_collected_orders';
      const guardedTransport:typeof fetch=async(input,init)=>{
        // No /functions/v1 HTTP fanout: only the original DB RPC is permitted.
        if(typeof input!=='string'||input!==endpoint||init?.method!=='POST'||!init.signal||stopped())
          throw new Error('BULK_RPC_UNCONFIRMED');
        const signal=AbortSignal.any([init.signal,controller.signal]);
        return transport(input,{...init,signal});
      };
      const childHandler=createAROrderHandler(env,guardedTransport,now);
      // Authenticate once before any ingest RPC. The check is read-only and
      // its scope_count is NOT treated as a permission list for later children.
      const gate=await raceAbort(childHandler(new Request(request.url,{method:'POST',
        headers:{'content-type':'application/json','X-AR-Key':request.headers.get('X-AR-Key')||''},
        body:JSON.stringify({action:'check'}),signal:controller.signal})),controller.signal);
      const gateBody:unknown=await raceAbort(gate.json(),controller.signal);
      if(gate.status!==200) {
        const failure=safeFailure(gateBody,gate.status);
        return error(failure.status,failure.code);
      }
      if(!object(gateBody)||!exact(gateBody,['ok','source_system','details_version','scope_count'])||
        gateBody.ok!==true||gateBody.source_system!=='AR'||gateBody.details_version!==1||
        typeof gateBody.scope_count!=='number'||!Number.isInteger(gateBody.scope_count)||
        gateBody.scope_count<1||gateBody.scope_count>41) return error(503,'invalid_ack');
      const results:(Result|undefined)[]=Array(batches.length);
      let next=0, authRejected=false;
      async function worker() {
        while(next<batches.length && !authRejected && !stopped()) {
          const index=next++,child=batches[index];
          try {
            const response=await raceAbort(childHandler(new Request(request.url,{method:'POST',
              headers:{'content-type':'application/json','X-AR-Key':request.headers.get('X-AR-Key')||''},
              body:JSON.stringify(child),signal:controller.signal})),controller.signal);
            results[index]=await raceAbort(projectChild(child,response),controller.signal);
            if(results[index]!.http_status===401) authRejected=true;
          } catch {
            results[index]={batch_id:child.batch_id as string,http_status:503,error:'bulk_timeout_unconfirmed'};
          }
        }
      }
      await Promise.all(Array.from({length:Math.min(BULK_LIMITS.concurrency,batches.length)},()=>worker()));
      for(let index=0;index<batches.length;index++) if(!results[index]) {
        results[index]={batch_id:batches[index].batch_id as string,http_status:503,
          error:authRejected?'not_started_after_auth_rejection':'bulk_deadline_not_started'};
      }
      // Outer ok is envelope processing, NOT acknowledgement of failed children.
      return send(200,{ok:true,action:'ingest_many',version:1,request_id:value.request_id,results});
    } catch(reason) {
      return reason instanceof Rejected ? error(reason.status,reason.safeCode) : error(503,'temporarily_unavailable');
    } finally {
      clearTimeout(timer);
      request.signal.removeEventListener('abort',onClientAbort);
    }
  };
}
