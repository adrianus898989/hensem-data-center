'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {createHash,randomUUID} = require('node:crypto');
const {loadTs,root} = require('./load-typescript.cjs');
const directory = path.join(root,'supabase/functions/ar-order-ingest');
const {createBulkAROrderHandler}=loadTs(path.join(directory,'bulk_handler.ts'));
const key='synthetic_order_specific_key_for_tests_only_1234';
const hashed=createHash('sha256').update(key).digest('hex');
const env={SUPABASE_URL:'https://synthetic.invalid',SUPABASE_SERVICE_ROLE_KEY:'synthetic-service'};
const now=()=>new Date('2026-12-05T12:00:00Z');
function observation(extra={}){
  return {action:'observe_withdraw_times',version:1,observation_id:randomUUID(),country_code:'ID',platform:'55FIVE',currency:'IDR',
    order_no:'SYNTHETIC',amount:'110000.00',applied_at:'2026-12-04 00:00:00',observed_at:'2026-12-05T12:00:00.000000Z',
    dispatched_at:'2026-12-04 00:05:01',...extra};
}
const ack=(payload,extra={})=>({ok:true,status:'accepted',observation_id:payload.observation_id,
  fields:{dispatched_at:Object.hasOwn(payload,'dispatched_at')?'updated':'not_provided',submitted_at:Object.hasOwn(payload,'submitted_at')?'confirmed':'not_provided'},...extra});
function setup(handler){
  const calls=[];
  const endpoint=createBulkAROrderHandler(env,async(url,init)=>{
    const input=JSON.parse(init.body),payload=input.p_payload;
    calls.push({url,init,input});
    assert.equal(input.p_token_hash,hashed);assert(!init.body.includes(key));
    assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');assert.ok(init.signal);
    return handler?handler(payload,url,init):Response.json(ack(payload));
  },now);
  async function send(input,options={}){
    const request=new Request('https://synthetic.invalid/functions/v1/ar-order-ingest',{method:'POST',
      headers:{'X-AR-Key':key,'content-type':'application/json'},body:JSON.stringify(input),...options});
    const response=await endpoint(request);
    return {status:response.status,data:await response.json(),headers:response.headers};
  }
  return {send,calls};
}

test('four exact site/currency identities use the original credential, private service RPC and projected ACK',async()=>{
  const h=setup(p=>Response.json({...ack(p),rawOrder:p.order_no,user:'never-disclose',fields:{...ack(p).fields,detail:'never-disclose'}}));
  for (const [country_code,platform,currency] of [['ID','55FIVE','IDR'],['MY','MZPLAY','MYR'],['MM','6LOTTERY','MMK'],['NG','FB999','NGN']]){
    const p=observation({country_code,platform,currency,submitted_at:'2026-12-04 00:02:01',observed_at:'2026-12-05T13:00:00.123456+02:00'});
    const {status,data,headers}=await h.send(p);
    assert.equal(status,200);assert.deepEqual(data,ack(p));assert.equal(headers.get('cache-control'),'no-store');
    assert.equal(h.calls.at(-1).url,env.SUPABASE_URL+'/rest/v1/rpc/observe_ar_withdraw_times_v1');
    assert.deepEqual(h.calls.at(-1).input.p_payload,p);
    assert(!JSON.stringify(data).includes('SYNTHETIC'));
  }
  const onlySubmit=observation({submitted_at:'2026-12-04 00:00:00'});delete onlySubmit.dispatched_at;
  assert.equal((await h.send(onlySubmit)).status,200);
});

test('strict one-order, exact local clocks and currency decimal format reject invalid rows before the database',async()=>{
  const h=setup();
  for(const invalid of [{version:'1'},{observation_id:'invalid'},{order_no:' '},{order_no:'none'},{order_no:'SYN\nX'},{order_no:'X'.repeat(161)},
    {raw:{notes:'no'}},{orders:[]},{completed_at:'2026-12-04 00:10:00'},{amount:1},{amount:'-1.00'},{amount:'1.0'},{amount:'1e2'},{amount:'01.00'},
    {amount:'90071992547409.92'},{amount:'9999999999999999.00'},{applied_at:null},{applied_at:'2026-02-30 11:00:00'},
    {dispatched_at:null},{submitted_at:null},{dispatched_at:''},{dispatched_at:'2026-12-03 23:59:59'},{submitted_at:'2026-12-04T00:02:00Z'},
    {dispatched_at:undefined},{observed_at:'2019-12-31T23:59:59Z'},{observed_at:'2026-02-30T00:00:00Z'},{observed_at:'2026-12-05T12:10:00Z'},
    {observed_at:'2026-12-05T12:00:00+14:01'},{observed_at:'2026-12-05T12:00:00-14:60'},{observed_at:'2026-12-05T12:00:00.0000000Z'},
    {observed_at:'2026-12-05T12:00:00'},{dispatched_at:'2026-12-05 19:00:01'}]){
    const result=await h.send(observation(invalid));
    assert.equal(result.status,422,JSON.stringify(invalid));
  }
  for(const wrong of [{platform:'55five'},{country_code:'MY'},{currency:'USD'},{platform:'91CLUB',country_code:'IN',currency:'INR'}])
    assert.equal((await h.send(observation(wrong))).status,403);
  for (const [cc,site,unit,end] of [['ID','55FIVE','IDR','19:00:00'],['MY','MZPLAY','MYR','20:00:00'],['MM','6LOTTERY','MMK','18:30:00'],['NG','FB999','NGN','13:00:00']]){
    const p=observation({country_code:cc,platform:site,currency:unit,applied_at:'2026-12-05 '+end,dispatched_at:'2026-12-05 '+end,observed_at:'2026-12-06T02:00:00+14:00'});
    assert.equal((await h.send(p)).status,200);
    assert.equal((await h.send({...p,dispatched_at:p.dispatched_at.slice(0,-1)+'1'})).status,422);
  }
  assert.equal(h.calls.length,4);
});

test('signed key, scope, existing-order match, conflict and storage errors keep unrelated fields private',async()=>{
  let rpcError;
  const h=setup(()=>Response.json({message:rpcError,details:'sensitive-debug-text'},{status:400}));
  const p=observation();
  assert.equal((await h.send(p,{headers:{'content-type':'application/json'}})).status,401);
  assert.equal((await h.send(p,{headers:{'X-AR-Key':key,'content-type':'text/plain'}})).status,415);
  assert.equal(h.calls.length,0);
  for(const [code,status,error] of [
    ['ARO_TIME_AUTH_INVALID',401,'invalid_key'],['ARO_TIME_SCOPE_DENIED',403,'scope_denied'],
    ['ARO_TIME_ORDER_NOT_FOUND',404,'order_not_matched'],['ARO_TIME_IDENTITY_MISMATCH',404,'order_not_matched'],
    ['ARO_TIME_INVALID_TIME',422,'invalid_payload'],['ARO_TIME_INVALID_PAYLOAD',422,'invalid_payload'],
    ['ARO_TIME_CLOCK_CONFLICT',409,'clock_conflict'],['ARO_TIME_OBSERVATION_CONFLICT',409,'observation_conflict'],['other',503,'storage_unavailable']]){
    rpcError=code;const result=await h.send(p);
    assert.equal(result.status,status);assert.deepEqual(result.data,{ok:false,error});
  }
});

test('only confirmed UUID, per-supplied-field evidence and terminal receipt states are acknowledged',async()=>{
  const p=observation();
  for (const change of [{ok:false},{status:'pending'},{observation_id:randomUUID()},{fields:{}},{fields:{dispatched_at:'updated'}},
    {fields:{dispatched_at:'not_provided',submitted_at:'not_provided'}},{fields:{dispatched_at:'updated',submitted_at:'updated'}},
    {fields:{dispatched_at:'unexpected',submitted_at:'not_provided'}}]){
    const h=setup(()=>Response.json(ack(p,change)));
    assert.deepEqual((await h.send(p)).data,{ok:false,error:'invalid_ack'});
  }
  for(const outcome of ['updated','confirmed','stale','unchanged']){
    const reply=ack(p,{fields:{dispatched_at:outcome,submitted_at:'not_provided'}});
    assert.deepEqual((await setup(()=>Response.json(reply)).send(p)).data,reply);
  }
});

test('losing an ACK after a storage write is retryable with identical bytes and no duplicate write or fallback bulk dispatch',async()=>{
  const ids=new Map();let writes=0,first=true;
  const h=setup(p=>{
    const seen=ids.get(p.observation_id),print=JSON.stringify(p);
    if(seen&&seen!==print)return Response.json({message:'ARO_TIME_OBSERVATION_CONFLICT'},{status:409});
    if(!seen){ids.set(p.observation_id,print);writes++;}
    if(first){first=false;throw Error('simulated disconnect after commit');}
    return Response.json(ack(p,{status:seen?'unchanged':'accepted'}));
  });
  const p=observation();
  assert.equal((await h.send(p)).status,503);
  assert.deepEqual((await h.send(p)).data,ack(p,{status:'unchanged'}));
  assert.equal((await h.send({...p,amount:'2.00'})).status,409);assert.equal(writes,1);assert.equal(h.calls.length,3);
  const illegal={action:'ingest_many',request_id:randomUUID(),version:1,batches:[p]};
  assert.equal((await h.send(illegal)).status,422);assert.equal(h.calls.length,3);
});

test('v10 normal single/check and bulk source remain byte-identical outside the isolated action dispatch',()=>{
  const hash=text=>createHash('sha256').update(text).digest('hex');
  assert.equal(hash(fs.readFileSync(path.join(directory,'base_handler.ts'))),'ca44974e1c0be181884aef6bfd5bbeb76c556dbb83e8f8cab4e523aed1fb6c22');
  assert.equal(hash(fs.readFileSync(path.join(directory,'index.ts'))),'78cf5650c1f156b5b37e1f3a489a7aca3657bd70caf82fe2a975042f04498f35');
  const bulk=fs.readFileSync(path.join(directory,'bulk_handler.ts'),'utf8')
    .replace("import { observeWithdrawTimes } from './withdraw_time_observation.ts';\n",'')
    .replace(/      if\(object\(value\) && value.action==='observe_withdraw_times'\)\{[\s\S]*?\n      \}\n/,'');
  assert.equal(hash(bulk),'665e7b29635f7e7f97e86aaf9be933091fc688f2d89a2babe2f745c7985acc83');
});
