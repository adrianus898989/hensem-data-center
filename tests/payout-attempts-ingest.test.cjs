const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { loadTs } = require('./load-typescript.cjs');
const { createPayoutAttemptHandler } = loadTs(resolve(__dirname,'../supabase/functions/payout-attempts-ingest/handler.ts'));

const token = 'test-token-only-never-a-production-key';
const sha = s => createHash('sha256').update(s).digest('hex');
const headers = { AR: 'X-AR-Key', NEWAR: 'X-Newar-Detail-Key', YASH: 'X-Yash-Key' };
const env = { SUPABASE_URL: 'https://example.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-service-only' };
const loadMigration = name => readFileSync(resolve(__dirname,'../supabase/migrations',name),'utf8');
const intakeV1 = loadMigration('20261203105419_payout_attempts_ingest_v1.sql');
const publicationUpgrade = loadMigration('20261203112627_payout_attempt_partial_publication.sql');
let db, handler;

function scope(source, date, overrides = {}) {
  return {
    version: 1, source, country_code: 'IN', currency: 'INR',
    platform: { AR: 'ExampleAR', NEWAR: 'MAANWIN', YASH: 'YASHBET' }[source],
    local_date: date, observed_at: '2025-01-20T00:00:00Z', run_id: randomUUID(), ...overrides,
  };
}
function batch(s, orders, attempts) {
  return { ...s, action: 'batch', batch_id: randomUUID(), orders, attempts };
}
function seal(s, orders, attempts) {
  return { ...s, action: 'seal', batch_id: randomUUID(), source_order_count: orders,
    source_attempt_count: attempts, orders_enumerated: true, details_enumerated: true };
}
function order(s,id,n) {
  return { order_id:id, applied_at: s.local_date + 'T00:01:00+05:30', amount:'500.00',
    status: '已结算', expected_attempt_count:n };
}
function attempt(id,n,status,provider) {
  return { order_id:id, attempt_id:'try-'+n, status, provider, channel:'UPI', amount:'500.00' };
}
function request(body, extraHeaders) {
  const raw = JSON.stringify(body);
  return new Request('https://example.invalid/functions/v1/payout-attempts-ingest', {
    method:'POST',headers: { 'Content-Type':'application/json', [headers[body.source]]:token, ...extraHeaders },body:raw,
  });
}
async function send(body, expectedStatus = 200, extraHeaders) {
  const response = await handler(request(body,extraHeaders));
  const result = await response.json();
  assert.equal(response.status, expectedStatus, JSON.stringify(result));
  if(expectedStatus === 200) assert.equal(result.payload_sha256,sha(JSON.stringify(body)));
  return result;
}
async function rows(sql, values = []) { return (await db.query(sql,values)).rows; }
before(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema private; grant usage on schema private to service_role;
    create table public.ar_business_direct_credentials (token_hash text, allowed_scopes jsonb, revoked boolean, expires_at timestamptz);
    create table private.newar_detail_credentials (like public.ar_business_direct_credentials including all);
    create table public.newar_detail_platforms(platform text,country_code text,currency text,timezone text,enabled boolean);
    create table private.yash_ingest_credentials(token_hash text, revoked_at timestamptz, expires_at timestamptz);
    create function private.collector_resolve_exact_route_v1(text,text,jsonb) returns jsonb language sql as
    $$ select jsonb_build_object('routing_status',case when $3->>'platform' in ('ExampleAR','DhaniWin') then 'resolved' else 'unassigned' end,
                                 'source_system','AR','country_code','IN','timezone','Asia/Kolkata') $$;
    insert into public.newar_detail_platforms values('MAANWIN','IN','INR','Asia/Kolkata',true);
  `);
  await db.query("insert into public.ar_business_direct_credentials values($1,$2::jsonb,false,now()+interval '1 day')",
    [sha(token),JSON.stringify([{platform:'ExampleAR',country_code:'IN'},{platform:'UnboundAR',country_code:'IN'}])]);
  await db.query("insert into private.newar_detail_credentials values($1,$2::jsonb,false,now()+interval '1 day')",
    [sha(token),JSON.stringify([{platform:'MAANWIN',dataset:'withdraw'}])]);
  await db.query("insert into private.yash_ingest_credentials values($1,null,now()+interval '1 day')",[sha(token)]);
  await db.exec(intakeV1);
  await db.exec(publicationUpgrade);
  handler = createPayoutAttemptHandler(env,async (_url,init) => {
    const {p_token_hash,p_payload_sha256,p_request}=JSON.parse(init.body);
    assert.equal(init.headers.apikey, env.SUPABASE_SERVICE_ROLE_KEY);
    assert.equal(init.headers.Authorization, 'Bearer '+env.SUPABASE_SERVICE_ROLE_KEY);
    try {
      const ack = await db.transaction(async tx => {
        await tx.exec('set local role service_role');
        const result=await tx.query('select public.payout_attempt_ingest_v1($1,$2,$3::jsonb) as ack',
          [p_token_hash,p_payload_sha256,JSON.stringify(p_request)]);
        return result.rows[0].ack;
      });
      return Response.json(ack);
    } catch(e) {
      return Response.json({code:e.code,message:e.message},{status:400});
    }
  });
});
after(async()=>{await db?.close();});

test('duplicate transmissions and overlapping batches count five distinct failed attempts for one synthetic MAANWIN order',async()=>{
  const s=scope('NEWAR','2025-01-01');
  const a=Array.from({length:5},(_,i)=>attempt('main',i,'failed','ExamplePay'));
  const first=batch(s,[order(s,'main',5)],a.slice(0,2));
  assert.equal((await send(first)).status,'accepted');
  assert.equal((await send(first)).status,'unchanged');
  await send({...first,attempts:[a[1]]},409);
  await send(batch(s,[],a.slice(1,3)));
  await send(seal(s,1,5),409);
  await send(batch(s,[],a.slice(3)));
  const sealed=seal(s,1,5);
  const ack=await send(sealed);
  assert.deepEqual([ack.complete,ack.order_count,ack.attempt_count],[true,1,5]);
  assert.equal((await send(sealed)).status,'unchanged');
  assert.deepEqual(await rows('select count(*)::int as failures, count(distinct order_id)::int as orders from private.payout_attempts where run_id=$1 and status=$2',[s.run_id,'failed']),[{failures:5,orders:1}]);
});

test('one synthetic YASH INR 500 order retains distinct ArbPay failure and BussPay success and their denominations',async()=>{
  const s=scope('YASH','2025-01-02');
  await send(batch(s,[order(s,'y-main',2)],[{...attempt('y-main',1,'failed','ArbPay'),channel:'Arb-UPI'},attempt('y-main',2,'success','BussPay')]));
  await send(seal(s,1,2));
  assert.deepEqual(await rows('select provider,status,amount::int,channel from private.payout_attempts where run_id=$1 order by attempt_id',[s.run_id]),[
    {provider:'ArbPay',status:'failed',amount:500,channel:'Arb-UPI'},
    {provider:'BussPay',status:'success',amount:500,channel:'UPI'},
  ]);
  assert.equal((await rows('select sum(amount)::int as total from private.payout_attempt_orders where run_id=$1',[s.run_id]))[0].total,500);
});

test('unknown, verified no-attempt parent, a genuinely empty day and an open local day stay distinct',async()=>{
  const s=scope('AR','2025-01-03');
  await send(batch(s,[order(s,'unknown',null)],[]));
  await send(seal(s,1,0),409);
  const verified=scope('AR','2025-01-04');
  await send(batch(verified,[order(verified,'zero',0)],[]));
  assert.equal((await send(seal(verified,1,0))).complete,true);
  assert.equal((await send(seal(scope('AR','2025-01-04',{currency:'USDT'}),0,0))).complete,true);
  await send(seal(scope('AR','2025-01-20'),0,0),422);
  const wrongDay=scope('YASH','2025-01-06');
  await send(batch(wrongDay,[{...order(wrongDay,'tz',0),applied_at:'2025-01-06T23:00:00Z'}],[]),422);
});

test('new observations retire stale content and preserve exact old acknowledgements after data replacement',async()=>{
  const s=scope('YASH','2025-01-07');
  const orig=batch(s,[order(s,'original',1)],[attempt('original',1,'pending','ExamplePay')]);
  await send(orig);await send(seal(s,1,1));
  const s2=scope('YASH',s.local_date,{observed_at:'2025-01-21T00:00:00Z'});
  await send(batch(s2,[order(s2,'new',0)],[]));
  assert.equal((await rows('select count(*)::int n from private.payout_attempt_orders where run_id=$1',[s.run_id]))[0].n,1);
  const s3=scope('YASH',s.local_date,{observed_at:'2025-01-22T00:00:00Z'});
  const partial=batch(s3,[order(s3,'latest',0)],[]);
  await send(partial);
  await send(batch(s2,[order(s2,'late',0)],[]),409);
  assert.equal((await rows('select count(*)::int n from private.payout_attempt_orders where run_id=$1',[s2.run_id]))[0].n,0);
  await send(seal(s3,1,0));
  assert.equal((await send(orig)).status,'unchanged');
  assert.equal((await rows('select count(*)::int n from private.payout_attempts where run_id=$1',[s.run_id]))[0].n,0);
  await send(seal(scope('YASH',s.local_date,{observed_at:'2025-01-19T00:00:00Z'}),0,0),409);
  assert.equal((await rows('select count(*)::int n from private.payout_attempt_runs where local_date=$1 and not superseded',[s.local_date]))[0].n,1);
});

test('scope comes from the validated native credential; public roles cannot use the internal writer',async()=>{
  const s=scope('YASH','2025-01-08');
  await send(seal({...s,platform:'OtherSite'},0,0),403);
  await send(seal({...s,currency:'USD'},0,0),403);
  await send(seal(s,0,0),401,{'X-Yash-Key':'invalid-but-long-enough-for-test-token'});
  await send(seal(s,0,0),401,{'X-AR-Key':token});
  await send(seal(scope('AR',s.local_date,{platform:'UnboundAR'}),0,0),403);
  await send(seal(scope('NEWAR',s.local_date,{country_code:'VN'}),0,0),403);
  for(const role of ['anon','authenticated','service_role']){
    const [priv]=await rows("select has_function_privilege($1,'public.payout_attempt_ingest_v1(text,text,jsonb)','execute') as writer,has_table_privilege($1,'private.payout_attempt_orders','select') as exposed",[role]);
    assert.equal(priv.writer,role==='service_role');
    assert.equal(priv.exposed,false);
  }
});

test('raw private fields are rejected, unstructured reasons and personal text are excluded; decimal strings and null stay distinct',async()=>{
  const s=scope('YASH','2025-01-09');
  const o=order(s,'private',1), a=attempt('private',1,'failed','ExamplePay');
  await send(batch(s,[{...o,bankAccount:'synthetic-account'}],[a]),422);
  await send(batch(s,[o],[{...a,amount:'500.000000001'}]),422);
  await send(batch(s,[o],[{...a,amount:500}]),422);
  await send(batch(s,[{...o,amount:null}],[{...a,amount:'0',failure_reason:'send to example@example.invalid',operator_name:'unknown@example.invalid'}]));
  assert.deepEqual(await rows('select a.amount::int as amount, a.failure_reason, a.operator_name,o.amount as parent_amount from private.payout_attempts a join private.payout_attempt_orders o using(run_id,order_id) where run_id=$1',[s.run_id]),[{amount:0,failure_reason:null,operator_name:null,parent_amount:null}]);
});

test('only authenticated AR failures retain the exact callback payout result, independently of third-party order numbers', async () => {
  const phrase = '三方回调出款失败';
  const thirdPartyOrder = 'TEST-THIRD-123';
  for (const source of ['AR', 'NEWAR', 'YASH']) {
    const s = scope(source, '2024-12-28');
    const items = [
      {status: 'failed', reason: phrase, number: thirdPartyOrder, expected: source === 'AR' ? phrase : null},
      {status: 'failed', reason: phrase, expected: source === 'AR' ? phrase : null},
      {status: 'success', reason: phrase, expected: null},
      {status: 'pending', reason: phrase, expected: null},
      {status: 'other', reason: phrase, expected: null},
      {status: 'failed', reason: phrase + '，三方订单号：TEST-LEAK-999', expected: null},
      {status: 'failed', reason: phrase + ' ', number: thirdPartyOrder, expected: null},
      {status: 'failed', reason: 'CALLBACK_FAILED', expected: 'CALLBACK_FAILED'},
      {status: 'failed', reason: '回调失败', expected: '回调失败'},
    ];
    const attempts = items.map((item, i) => ({
      ...attempt('callback', i, item.status, 'ExamplePay'),
      failure_reason: item.reason,
      ...(item.number ? {third_party_order_no: item.number} : {}),
    }));
    const payload = batch(s, [order(s, 'callback', items.length)], attempts);
    assert.equal((await send(payload)).attempt_count, items.length);
    assert.equal((await send(payload)).status, 'unchanged');
    const stored = await rows(`select status, failure_reason, third_party_order_no
      from private.payout_attempts where run_id=$1 order by attempt_id`, [s.run_id]);
    assert.deepEqual(stored, items.map(item => ({
      status: item.status, failure_reason: item.expected, third_party_order_no: item.number ?? null,
    })), source);
  }
});

test('failed child-parent or immutable-field validation rolls back the whole transaction',async()=>{
  const s=scope('NEWAR','2025-01-10');
  const o=order(s,'x',1), a=attempt('x',1,'pending','ExamplePay');
  await send(batch(s,[o],[attempt('absent',1,'failed','ExamplePay')]),409);
  assert.equal((await rows('select count(*)::int as n from private.payout_attempt_runs where id=$1',[s.run_id]))[0].n,0);
  await send(batch(s,[o],[a]));
  await send(batch(s,[order(s,'rolled-back',0)],[{...a,status:'success'}]),409);
  await send(batch(s,[{...o,amount:'333.33'}],[]),409);
  assert.equal((await rows('select count(*)::int as n from private.payout_attempt_orders where run_id=$1',[s.run_id]))[0].n,1);
});

test('a storage HTTP 200 with the wrong receipt cannot advance delivery',async()=>{
  const s=scope('YASH','2025-01-11');
  const wrongAck=createPayoutAttemptHandler(env,async()=>Response.json({ok:true,status:'accepted'}));
  const resp=await wrongAck(request(seal(s,0,0)));
  assert.equal(resp.status,503);
  const large=batch(s,Array.from({length:201},(_,i)=>order(s,'item'+i,0)),[]);
  await send(large,422);
  const body=JSON.stringify({unused:'x'.repeat(1024*1024)});
  const oversized=await handler(new Request('https://example.invalid',{
    method:'POST',headers:{'X-Yash-Key':token,'Content-Type':'application/json'},body,
  }));
  assert.equal(oversized.status,413);
});

test('structured payment rail labels preserve their source spelling and redact private content next to a rail',async()=>{
  const s=scope('YASH','2025-01-12');
  const labels=['Arb-UPI','Buss-Bank Transfer','Acme123456789-UPI','account-UPI','UPI person@example.invalid','4444 5555 6666 7777','UPI 000-000-0000'];
  const attempts=labels.map((label,i)=>({...attempt('rails',i,'pending',label),channel:label}));
  await send(batch(s,[order(s,'rails',labels.length)],attempts));
  const stored=await rows('select provider,channel from private.payout_attempts where run_id=$1 order by attempt_id',[s.run_id]);
  const expected=['Arb-UPI','Buss-Bank Transfer',null,null,null,null,null];
  assert.deepEqual(stored,expected.map(label=>({provider:label,channel:label})));
});

async function published(s) {
  return rows(`select id, stored_orders::int as orders, stored_attempts::int as attempts, complete
    from private.payout_attempt_runs where (source,country_code,platform,local_date,currency)=($1,$2,$3,$4,$5)
      and report_visible`,[s.source,s.country_code,s.platform,s.local_date,s.currency]);
}

test('a 50-order first batch cannot replace 300 published orders; promotion needs every distinct order and attempt key',async()=>{
  const a=scope('YASH','2025-01-13'), b=scope('YASH',a.local_date,{observed_at:'2025-01-21T01:00:00Z'});
  const originals=Array.from({length:300},(_,i)=>order(a,'orig-'+i,null));
  const attempts=[attempt('orig-1',1,'failed','OldPay'),attempt('orig-2',1,'pending','OtherPay')];
  const aFirst=batch(a,originals.slice(0,200),attempts);
  await send(aFirst);
  await send(batch(a,originals.slice(200),[]));
  const headA=[{id:a.run_id,orders:300,attempts:2,complete:false}];
  assert.deepEqual(await published(a),headA);

  const updated={...attempts[0],status:'success',provider:'UpdatedPay'};
  const wrongOrder=attempt('orig-3',1,'pending','OtherPay');
  const first=batch(b,originals.slice(0,50),[updated,wrongOrder]);
  await send(first);
  assert.deepEqual(await published(a),headA);
  // More than 300 business keys and equal attempt counts still miss one
  // original parent and the original (parent,attempt) composite key.
  await send(batch(b,originals.slice(50,250),[]));
  await send(batch(b,[...originals.slice(250,299),order(b,'extra',0),order(b,'extra2',0)],[]));
  assert.deepEqual(await published(a),headA);
  // New batch IDs containing previously accepted keys cannot inflate overlap.
  await send(batch(b,originals.slice(0,50),[updated,wrongOrder]));
  assert.deepEqual(await published(a),headA);
  await send(batch(b,[originals[299]],[]));
  assert.deepEqual(await published(a),headA);
  // Reinstall in flight to verify upgrade scripts preserve intersection counts.
  await db.exec(publicationUpgrade);
  assert.deepEqual(await published(a),headA);
  await send(batch(b,[],[attempts[1]]));
  assert.deepEqual(await published(b),[{id:b.run_id,orders:302,attempts:3,complete:false}]);
  assert.equal((await rows('select count(*)::int n from private.payout_attempt_orders where run_id=$1',[a.run_id]))[0].n,0);
  assert.equal((await send(aFirst)).status,'unchanged');
  await send(batch(a,[order(a,'late',0)],[]),409);
  assert.equal((await rows('select provider from private.payout_attempts where run_id=$1 and order_id=$2',[b.run_id,'orig-1']))[0].provider,'UpdatedPay');
});

test('a third revision replaces only unpublished staging and a verified subset or empty seal may replace the published scope',async()=>{
  const a=scope('NEWAR','2025-01-14');
  const b=scope('NEWAR',a.local_date,{observed_at:'2025-01-21T00:00:00Z'});
  const c=scope('NEWAR',a.local_date,{observed_at:'2025-01-22T00:00:00Z'});
  await send(batch(a,[order(a,'keep',0),order(a,'removed',0)],[]));
  const small=batch(b,[order(b,'different',0)],[]);
  await send(small);
  await send(batch(a,[order(a,'too-late',0)],[]),409);
  await send(batch(c,[],[attempt('no-parent',1,'failed','ExamplePay')]),409);
  assert.equal((await rows('select count(*)::int n from private.payout_attempt_orders where run_id=$1',[b.run_id]))[0].n,1);
  await send(batch(c,[order(c,'keep',0)],[]));
  assert.deepEqual(await published(a),[{id:a.run_id,orders:2,attempts:0,complete:false}]);
  assert.equal((await rows('select count(*)::int n from private.payout_attempt_orders where run_id=$1',[b.run_id]))[0].n,0);
  assert.equal((await send(small)).status,'unchanged');
  await send(seal(b,1,0),409);
  await send(seal(c,1,0));
  assert.deepEqual(await published(c),[{id:c.run_id,orders:1,attempts:0,complete:true}]);
  const d=scope('NEWAR',a.local_date,{observed_at:'2025-01-23T00:00:00Z'});
  await send(batch(d,[order(d,'keep',0),order(d,'second',0)],[]));
  assert.deepEqual(await published(c),[{id:c.run_id,orders:1,attempts:0,complete:true}]);
  const empty=scope('NEWAR',a.local_date,{observed_at:'2025-01-24T00:00:00Z'});
  await send(seal(empty,0,0));
  assert.deepEqual(await published(empty),[{id:empty.run_id,orders:0,attempts:0,complete:true}]);
});

test('upgrade from populated v1 keeps the prior completed or partial result and initializes existing keys once',async()=>{
  const oldDb=new PGlite();
  try {
    await oldDb.exec('create role anon; create role authenticated; create role service_role; create schema private;');
    await oldDb.exec(intakeV1);
    const p=randomUUID(), sealed=randomUUID(), revising=randomUUID(), retired=randomUUID();
    for(const [id,day,at,complete,superseded] of [
      [p,'2025-01-11','2025-01-13',false,false],
      [sealed,'2025-01-12','2025-01-13',true,false],
      [revising,'2025-01-12','2025-01-14',false,false],
      [retired,'2025-01-12','2025-01-12',false,true],
    ]){
      await oldDb.query(`insert into private.payout_attempt_runs(id,source,country_code,platform,local_date,timezone,currency,observed_at,complete,superseded)
        values ($1,'YASH','IN','YASHBET',$2,'Asia/Kolkata','INR',$3,$4,$5)`,[id,day,at,complete,superseded]);
      if(superseded)continue;
      await oldDb.query("insert into private.payout_attempt_orders(run_id,order_id,applied_at) values($1,'o',now())",[id]);
      await oldDb.query("insert into private.payout_attempts(run_id,order_id,attempt_id,status) values($1,'o','a','pending')",[id]);
    }
    await oldDb.exec(publicationUpgrade);
    await oldDb.exec(publicationUpgrade);
    const {rows:state}=await oldDb.query('select id,report_visible as shown,stored_orders::int as o,stored_attempts::int as a from private.payout_attempt_runs');
    const stateById=new Map(state.map(({id,...s})=>[id,s]));
    assert.deepEqual(stateById.get(p),{shown:true,o:1,a:1});
    assert.deepEqual(stateById.get(sealed),{shown:true,o:1,a:1});
    assert.deepEqual(stateById.get(revising),{shown:false,o:1,a:1});
    assert.deepEqual(stateById.get(retired),{shown:false,o:0,a:0});
  } finally {
    await oldDb.close();
  }
});

test('overlapping simultaneous HTTP deliveries and replayed batch IDs cannot inflate intersection counts',async()=>{
  const a=scope('YASH','2025-01-15'),b=scope('YASH',a.local_date,{observed_at:'2025-01-21T00:00:00Z'});
  const parents=['one','two','three'].map(id=>order(a,id,0));
  await send(batch(a,parents,[]));
  const left=batch(b,parents.slice(0,2),[]);
  const overlap=batch(b,parents.slice(1),[]);
  const responses=await Promise.all([send(left),send(overlap),send(left),send(overlap)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),['accepted','accepted','unchanged','unchanged']);
  assert.deepEqual(await published(b),[{id:b.run_id,orders:3,attempts:0,complete:false}]);
  assert.equal((await rows('select baseline_orders_seen::int as matched from private.payout_attempt_runs where id=$1',[b.run_id]))[0].matched,3);
});

test('the frozen Indian NEWAR worker spelling shares exactly the native DhaniWin scope and keeps the original digest',async()=>{
  const native='DhaniWin', alias='DHANIWIN', date='2025-01-16';
  const narrowKey='synthetic-DhaniWin-withdraw-only-token-2025';
  const depositKey='synthetic-DhaniWin-deposit-only-token-2025';
  const nativeAuth={'X-Newar-Detail-Key':narrowKey};
  await db.query("insert into public.newar_detail_platforms values($1,'IN','INR','Asia/Kolkata',true)",[native]);
  for(const [key,dataset] of [[narrowKey,'withdraw'],[depositKey,'deposit']]){
    await db.query("insert into private.newar_detail_credentials values($1,$2::jsonb,false,now()+interval '1 day')",
      [sha(key),JSON.stringify([{platform:native,dataset}])]);
  }

  const s=scope('NEWAR',date,{platform:alias});
  const first=batch(s,[order(s,'first',1)],[attempt('first',1,'failed','ExamplePay')]);
  const ack=await send(first,200,nativeAuth);
  assert.equal(ack.status,'accepted');
  assert.deepEqual(await send(first,200,nativeAuth),{...ack,status:'unchanged'});
  await send({...first,platform:native},409,nativeAuth); // same ID, deliberately different raw bytes
  const next=batch({...s,platform:native},[order(s,'second',0)],[]);
  await send(next,200,nativeAuth);
  const final=seal(s,2,1);
  const sealed=await send(final,200,nativeAuth);
  assert.deepEqual(await send(final,200,nativeAuth),{...sealed,status:'unchanged'});
  assert.deepEqual(await rows('select platform,complete,stored_orders::int as orders from private.payout_attempt_runs where local_date=$1',[date]),
    [{platform:native,complete:true,orders:2}]);

  // Replaying an existing receipt still checks the native withdraw grant.
  await send(first,403);
  await send(first,403,{'X-Newar-Detail-Key':depositKey});
  const invalidScopes=[{country_code:'PK'},{currency:'PKR'},{platform:'dHaNiWiN'},{platform:'dhaniwin'},{platform:'MAANWIN'}];
  for(const changes of invalidScopes){
    await send(seal(scope('NEWAR',date,{platform:alias,...changes}),0,0),403,nativeAuth);
  }

  // Give AR its own valid native spelling to prove the exception never crosses source families.
  const arKey='synthetic-AR-native-DhaniWin-only-token-2025';
  await db.query("insert into public.ar_business_direct_credentials values($1,$2::jsonb,false,now()+interval '1 day')",
    [sha(arKey),JSON.stringify([{platform:native,country_code:'IN'}])]);
  await send(seal(scope('AR',date,{platform:alias}),0,0),403,{'X-AR-Key':arKey});
  await send(seal(scope('AR',date,{platform:native}),0,0),200,{'X-AR-Key':arKey});
  await send(seal(scope('YASH',date,{platform:alias}),0,0),403);
});
