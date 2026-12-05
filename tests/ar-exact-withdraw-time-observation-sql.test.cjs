'use strict';
const { before, beforeEach, after, test } = require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {root,loadTs}=require('./load-typescript.cjs');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const migration=read('supabase/migrations/20261205120000_ar_exact_withdraw_time_observation.sql');
const normal=read('supabase/migrations/20261205090000_ar_withdraw_parent_times.sql');
const token='synthetic_ar_scoped_observation_secret_12345678';
const hash=createHash('sha256').update(token).digest('hex');
const otherHash=createHash('sha256').update('other_synthetic_token').digest('hex');
const expiredHash=createHash('sha256').update('expired_synthetic_token').digest('hex');
const revokedHash=createHash('sha256').update('revoked_synthetic_token').digest('hex');
const sites=[['ID','55FIVE','IDR','Asia/Jakarta'],['MY','MZPLAY','MYR','Asia/Kuala_Lumpur'],
  ['MM','6LOTTERY','MMK','Asia/Yangon'],['NG','FB999','NGN','Africa/Lagos']];
const [country,site,cur]=sites[0];
const fiatChannels={ID:'Rekening Bank',MY:'TNG DUITNOW ID',MM:'KBZPay',NG:'BANK CARD'};
const date='2025-01-01 ';
const applied=date+'09:00:00';
const dispatch=date+'09:01:00';
const submit=date+'09:02:00';
const timestamp=n=>'2025-01-02T00:'+String(n).padStart(2,'0')+':00Z';
const db=new PGlite();
const v10=(payload)=>db.query('select public.publish_ar_collected_orders($1,$2) as a',[hash,JSON.stringify(payload)]).then(r=>r.rows[0].a);
const observe=(payload,key=hash)=>db.query('select public.observe_ar_withdraw_times_v1($1,$2) as a',[key,JSON.stringify(payload)]).then(r=>r.rows[0].a);
const receipt=(extra={})=>({action:'observe_withdraw_times',version:1,observation_id:randomUUID(),country_code:country,
  platform:site,order_no:'SYNTHETIC-1',currency:cur,amount:'500.00',observed_at:timestamp(15),applied_at:applied,dispatched_at:dispatch,...extra});
const batch=(cc=country,p=site,age=10,fields={},env={})=>({action:'ingest',source_system:'AR',country_code:cc,platform:p,
  order_kind:'withdraw',observed_at:timestamp(age),batch_id:randomUUID(),orders:[{order_no:'SYNTHETIC-1',
    member_id:null,amount:'500.00',amount_text:'500.00',applied_at:applied,completed_at:date+'10:00:00',status:'SYNTHETIC-STATUS',
    operator:null,raw_channel:'ExamplePay',channel_type:fiatChannels[cc],remark:null,manual_remark:null,...fields}],...env});
const stored=()=>db.query("select to_jsonb(o) obj from public.ar_collected_orders o where country_code=$1 and platform=$2 and order_kind='withdraw' and order_no='SYNTHETIC-1'",[country,site]).then(r=>r.rows[0].obj);
const receiptRows=()=>db.query('select count(*) n from private.ar_exact_withdraw_time_receipts').then(r=>r.rows[0].n);
const bad=(payload,code,key=hash)=>assert.rejects(observe(payload,key),e=>e.message===code);

before(async()=>{
  await db.exec(`create schema extensions;create schema private;create role anon;create role authenticated;create role service_role bypassrls;
  create function extensions.digest(v text,algorithm text) returns bytea language sql immutable as $$select sha256(convert_to(v,'UTF8'))$$;
  create function private.collector_record_receipt_route_v1(text,text,jsonb,text,uuid) returns void language sql as $$select null::void$$;`);
  const schema=read('tests/fixtures/collector-identity-baseline-schema.sql');
  const tables=[...schema.matchAll(/create table public\.(ar_business_direct_credentials|ar_collected_orders|ar_collected_order_receipts|ar_config_targets) \([\s\S]*?\n\);/g)];
  assert.equal(tables.length,4);
  await db.exec(tables.map(m=>m[0]).join('\n'));
  const helpers=read('tests/fixtures/collector-identity-baseline-functions.sql');
  for(const name of ['ar_order_valid_local_time','ar_order_valid_text']){
    const def=[...helpers.matchAll(/CREATE OR REPLACE FUNCTION ([\s\S]*?)\$function\$\s*;/g)].find(m=>m[0].startsWith('CREATE OR REPLACE FUNCTION public.'+name+'('));
    await db.exec(def[0]);
  }
  await db.exec(`alter table public.ar_collected_orders add column amount_local numeric,add column amount_usdt numeric,
    add column currency_local text,add column money_format_version smallint,add column money_observed_at timestamptz,
    add column money_issue_code text,add column member_level integer,add column recharge_count integer;
    create table private.ar_withdraw_user_remarks(country_code text,platform text,order_no text,applied_at timestamp,user_remark text,
      observed_at timestamptz, primary key(country_code,platform,order_no));
    grant usage on schema private,extensions to service_role;grant select,insert,update on all tables in schema public,private to service_role;`);
  for(const [cc,p,c,zone] of sites){
    await db.query(`insert into public.ar_config_targets(country_code,platform,country_name,timezone) values($1,$2,$1,$3)`,[cc,p,zone]);
  }
  const scopes=sites.map(([country_code,platform])=>({country_code,platform})).concat([{country_code:'IN',platform:'JALWA'}]);
  for(const [key,perms,expired,revoked] of [[hash,scopes,false,false],[otherHash,[scopes[0]],false,false],[expiredHash,scopes,true,false],[revokedHash,scopes,false,true]]){
    await db.query(`insert into public.ar_business_direct_credentials(token_hash,allowed_scopes,expires_at,revoked)
      values($1,$2,case when $3 then now()-interval '1 hour' else now()+interval '1 day' end,$4)`,[key,JSON.stringify(perms),expired,revoked]);
  }
  await db.exec(read('tests/fixtures/ar-parent-time-publisher-v9.sql'));
  await db.exec('revoke all on function public.publish_ar_collected_orders(text,jsonb) from public,anon,authenticated;grant execute on function public.publish_ar_collected_orders(text,jsonb) to service_role');
  await db.exec(normal);
  const before=(await db.query("select md5(prosrc) h from pg_proc where oid='public.publish_ar_collected_orders(text,jsonb)'::regprocedure")).rows[0].h;
  await db.exec(migration);
  assert.equal((await db.query("select md5(prosrc) h from pg_proc where oid='public.publish_ar_collected_orders(text,jsonb)'::regprocedure")).rows[0].h,before);
});
beforeEach(async()=>{
  await db.exec('truncate public.ar_collected_orders,public.ar_collected_order_receipts,private.ar_withdraw_user_remarks,private.ar_exact_withdraw_time_receipts');
});
after(()=>db.close());

test('real v10 scope: four scoped native withdrawals, separate receipt and no unrelated field changes',async()=>{
  for(const [cc,p,c] of sites) {
    const original=batch(cc,p);
    await v10(original);
    const req=receipt({country_code:cc,platform:p,currency:c,submitted_at:submit});
    const row=cc===country?await stored():null;
    const ack=await observe(req);
    assert.deepEqual(ack,{ok:true,status:'accepted',observation_id:req.observation_id,fields:{dispatched_at:'updated',submitted_at:'updated'}});
    if(row){
      const after=await stored();
      for(const k of ['dispatched_at','submitted_at','dispatched_at_observed_at','submitted_at_observed_at']) {
        delete row[k]; delete after[k];
      }
      assert.deepEqual(after,row);
    }
  }
  assert.equal(await receiptRows(),4);
  assert.equal((await db.query('select count(*) n from public.ar_collected_order_receipts')).rows[0].n,4);
});

test('replay by credential and UUID is idempotent, payload conflicts atomic, revoked or expired replay is denied',async()=>{
  await v10(batch());const q=receipt();const a=await observe(q);
  const row=await stored();
  assert.deepEqual(await observe(q),{...a,status:'unchanged'});
  assert.deepEqual(await stored(),row);
  await bad({...q,amount:'501.00'},'ARO_TIME_OBSERVATION_CONFLICT');
  const other=await observe(q,otherHash);
  assert.equal(other.status,'accepted');
  assert.equal(other.fields.dispatched_at,'unchanged');
  await bad(q,'ARO_TIME_AUTH_INVALID',expiredHash); await bad(q,'ARO_TIME_AUTH_INVALID',revokedHash);
  await bad(q,'ARO_TIME_AUTH_INVALID','invalid'); await bad(q,'ARO_TIME_AUTH_INVALID',null);
  assert.equal(await receiptRows(),2);
});

test('a missing row is never created; identity is exact and USDT or ambiguous amounts remain unmodified',async()=>{
  await bad(receipt(),'ARO_TIME_ORDER_NOT_FOUND');
  await v10(batch(country,site,10,{}, {order_kind:'recharge'}));await bad(receipt(),'ARO_TIME_ORDER_NOT_FOUND');
  await v10(batch());
  for(const ext of [{applied_at:date+'09:00:01'},{amount:'500.01'}])await bad(receipt(ext),'ARO_TIME_IDENTITY_MISMATCH');
  await bad(receipt({country_code:'MY',platform:'MZPLAY',currency:'MYR'}),'ARO_TIME_SCOPE_DENIED',otherHash);
  for(const ext of [{country_code:'IN',platform:'JALWA',currency:'INR'},{platform:'55five'},{currency:'USDT'}])
    await bad(receipt(ext),'ARO_TIME_SCOPE_DENIED');
  for(const [field,value] of [['channel_type','USDT'],['channel_type','Unknown'],['channel_type','USD wire'],['raw_channel','coin-TRC20'],['raw_channel','Example_BTC'],['raw_channel','OtherMYR'],['amount_text','500.00 (USD)'],
    ['channel_type',null],['amount_text','500,01'],['currency_local','USD'],['amount',null],['amount_usdt','7.4'],
    ['money_issue_code','UNVERIFIED'],['amount_text','499.00']]){
    const old=(await stored())[field];
    await db.query('update public.ar_collected_orders set '+field+'=$1 where order_kind=\'withdraw\'',[value]);
    await bad(receipt(),'ARO_TIME_IDENTITY_MISMATCH');
    await db.query('update public.ar_collected_orders set '+field+'=$1 where order_kind=\'withdraw\'',[old]);
  }
  assert.equal((await stored()).dispatched_at,null);
  assert.equal(await receiptRows(),0);
});

test('date shapes reject explicit nulls, impossible dates, out-of-order local evidence and excessive future observation; offsets are honored',async()=>{
  await v10(batch());
  for(const ext of [{action:null},{version:'1'},{currency:null},{platform:null},{amount:null},{amount:'500.000'},
    {amount:'90071992547409.92'},{observed_at:null},{applied_at:null},{observation_id:null},{order_no:' '},{source_system:'AR'}]){
    await bad(receipt(ext),'ARO_TIME_INVALID_PAYLOAD');
  }
  const missing=receipt();delete missing.dispatched_at;await bad(missing,'ARO_TIME_INVALID_PAYLOAD');
  for(const ext of [{dispatched_at:null},{submitted_at:null},{applied_at:'2025-02-30 09:00:00'},
    {dispatched_at:date+'08:59:59'},{submitted_at:'2025-01-03 12:00:00'},
    {observed_at:'2025-02-31T10:00:00Z'},{observed_at:'2025-01-02T24:00:00Z'},
    {observed_at:'2025-01-01T02:00:55Z'},{observed_at:'2019-10-01T12:12:12Z'},{observed_at:'2025-01-01T15:00:00+14:01'},
    {observed_at:new Date(Date.now()+3600000).toISOString()}]) await bad(receipt(ext),'ARO_TIME_INVALID_TIME');
  await observe(receipt({observed_at:'2025-01-01T09:03:00.000001+07:00',dispatched_at:date+'09:03:00',submitted_at:date+'09:02:01'}));
  assert.equal((await db.query("select dispatched_at_observed_at=timestamptz '2025-01-01T02:03:00.000001Z' matched from public.ar_collected_orders")).rows[0].matched,true);
});

test('field clocks serialize compatible actual v10 updates, support confirmation and independent stale/new fields',async()=>{
  await v10(batch(country,site,20,{dispatched_at:dispatch}));
  const older=await observe(receipt({observed_at:timestamp(15),submitted_at:submit}));
  assert.deepEqual(older.fields,{dispatched_at:'stale',submitted_at:'updated'});
  await v10(batch(country,site,12,{dispatched_at:date+'09:03:30',submitted_at:date+'09:03:32',status:'older'}));
  let r=await stored();assert.equal(r.dispatched_at,dispatch.replace(' ','T'));assert.equal(r.submitted_at,submit.replace(' ','T'));
  assert.equal(r.status,'SYNTHETIC-STATUS');
  const confirmed=await observe(receipt({observed_at:timestamp(22)})); assert.equal(confirmed.fields.dispatched_at,'confirmed');
  await v10(batch(country,site,21,{dispatched_at:date+'09:08:00',submitted_at:date+'09:05:00',status:'updated'}));
  r=await stored();assert.equal(r.dispatched_at,dispatch.replace(' ','T'));assert.equal(r.submitted_at,date.trim()+'T09:05:00');
  assert.equal(r.status,'updated');
  const conflicting=receipt({observed_at:timestamp(22),dispatched_at:date+'09:10:00',submitted_at:date+'09:11:00'});
  await bad(conflicting,'ARO_TIME_CLOCK_CONFLICT');
  assert.deepEqual(await stored(),r);
  // A known per-field observation remains authoritative even if its visible field is empty.
  await db.exec('update public.ar_collected_orders set dispatched_at=null');
  assert.equal((await observe(receipt({observed_at:timestamp(19)}))).fields.dispatched_at,'stale');
  assert.equal((await stored()).dispatched_at,null);
});

test('only service_role can invoke the public writer and receipts have no client-readable or writable path',async()=>{
  const sig='public.observe_ar_withdraw_times_v1(text,jsonb)';
  for(const role of ['anon','authenticated','service_role']){
    const row=(await db.query(`select has_function_privilege($1,$2,'execute') fn,
      has_table_privilege($1,'private.ar_exact_withdraw_time_receipts','select,insert,update,delete') as direct`,[role,sig])).rows[0];
    assert.deepEqual(row,{fn:role==='service_role',direct:false});
  }
  await v10(batch());
  await db.exec('set role service_role');
  try{assert.equal((await observe(receipt())).status,'accepted');} finally{await db.exec('reset role');}
  await db.exec('set role anon');
  try{await assert.rejects(observe(receipt()),e=>e.code==='42501');}finally{await db.exec('reset role');}
});

test('the true Edge handler retries a committed but lost response without rewriting a single order or ordinary receipt',async()=>{
  const {createBulkAROrderHandler}=loadTs(path.join(root,'supabase/functions/ar-order-ingest/bulk_handler.ts'));
  await v10(batch());let calls=0;
  const handler=createBulkAROrderHandler({SUPABASE_URL:'https://synthetic.invalid',SUPABASE_SERVICE_ROLE_KEY:'synthetic'},async(url,init)=>{
    assert.equal(url,'https://synthetic.invalid/rest/v1/rpc/observe_ar_withdraw_times_v1');
    const body=JSON.parse(init.body);assert.equal(body.p_token_hash,hash);
    await db.exec('set role service_role');
    let ack;
    try {ack=await observe(body.p_payload,body.p_token_hash);} finally{await db.exec('reset role');}
    if(++calls===1)throw Error('lost after commit');
    return Response.json(ack);
  });
  const q=receipt({submitted_at:submit}),send=()=>handler(new Request('https://synthetic.invalid/ar-order-ingest',{
    method:'POST',headers:{'Content-Type':'application/json','X-AR-Key':token},body:JSON.stringify(q)}));
  assert.equal((await send()).status,503);const first=await stored();
  const replay=await send();assert.equal(replay.status,200);
  assert.deepEqual(await replay.json(),{ok:true,status:'unchanged',observation_id:q.observation_id,fields:{dispatched_at:'updated',submitted_at:'updated'}});
  assert.equal(calls,2);assert.deepEqual(await stored(),first);assert.equal(await receiptRows(),1);
  assert.equal((await db.query('select count(*) n from public.ar_collected_order_receipts')).rows[0].n,1);
});
