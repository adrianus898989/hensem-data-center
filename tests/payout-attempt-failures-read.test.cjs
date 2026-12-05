const { after, before, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const db = new PGlite();
const file = name => fs.readFileSync(path.join(__dirname, '..', 'supabase', name), 'utf8');
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const page = 'payout_attempt_failures';
const base = {operation:'summary',dateFrom:'2026-12-01',dateTo:'2026-12-01'};
const perms = ['view','query','detail'].map(action => page + '.' + action);
const allSites = [
  ['ar','IN','A','INR'], ['newar','IN','MAANWIN','INR'], ['kb','IN','YASH.BET','INR'],
  ['ar','VN','V','VND'], ['newar','IN','Private','INR'], ['kb','IN','OtherKB','INR'],
].map(([source,scopeGroup,sourceName,currency], i) => ({
  id:uuid(i+1), source, scopeGroup, sourceName, currency,
  name:sourceName==='MAANWIN'?'MAAN.WIN':sourceName,
  timezone:scopeGroup==='VN'?'Asia/Ho_Chi_Minh':'Asia/Kolkata',
}));

async function setting(name, value) {
  await db.query('select set_config($1,$2,false)', ['fixture.'+name, JSON.stringify(value)]);
}
async function asRole(mode, permissions=perms) {
  await setting('access',{mode,canView:true,permissions});
  await setting('session',true);
  await setting('catalog',{platforms:allSites.slice(0,4)});
}
async function read(params={}, pageId=page) {
  const { rows } = await db.query('select public.dashboard_payout_attempt_failures($1,$2) as data',
    [pageId, JSON.stringify({...base,...params})]);
  return rows[0].data;
}
async function run(n,source,platform,currency,complete,observed,orders,attempts,country='IN',superseded=false) {
  await db.query(`insert into private.payout_attempt_runs
    (id,source,country_code,platform,local_date,timezone,currency,observed_at,source_order_count,source_attempt_count,complete,superseded)
    values ($1,$2,$3,$4,'2026-12-01',$5,$6,$7,$8,$9,$10,$11)`,
    [uuid(n),source,country,platform,country==='IN'?'Asia/Kolkata':'Asia/Ho_Chi_Minh',currency,
     '2026-12-02T'+observed+':00Z', orders,attempts,complete,superseded]);
}
async function order(n,id,amount,expected) {
  await db.query('insert into private.payout_attempt_orders values ($1,$2,$3,$4,$5,$6)',
    [uuid(n),id,'2026-12-01T17:00:00Z',amount,'settled',expected]);
}
async function attempt(n,orderId,id,provider,status,amount,channel=provider?'rail':null) {
  await db.query(`insert into private.payout_attempts
    (run_id,order_id,attempt_id,provider,channel,sub_order_no,third_party_order_no,status,source_status,operator_name,
     submitted_at,status_at,amount,failure_reason) values($1,$2,$3,$4,$9,'S','T',$5,'S1','agent07',$6,$6,$7,$8)`,
    [uuid(n),orderId,id,provider,status,'2026-12-01T17:02:00Z',amount,status==='failed'?'TIMEOUT':null,channel]);
}
before(async () => {
  await db.exec(`create schema private; create role anon; create role authenticated; create role service_role;
    grant usage on schema private to authenticated;
    create function private.application_current_session_allowed(text) returns boolean language sql as
      $$ select current_setting('fixture.session',true)::boolean $$;
    create function private.dashboard_role_access() returns jsonb language sql as
      $$ select current_setting('fixture.access',true)::jsonb $$;
    create function private.dashboard_role_catalog() returns jsonb language sql as
      $$ select '{"pages":[{"id":"payout_attempt_failures","requests":["catalog","payoutAttempts"]}]}'::jsonb $$;
    create function public.dashboard_admin_live_query(jsonb) returns jsonb language plpgsql as $$
      begin if current_setting('fixture.access')::jsonb->>'mode'<>'owner' or $1<>'{"action":"catalog"}' then
        raise exception 'wrong_legacy_catalog'; end if; return current_setting('fixture.catalog')::jsonb; end $$;
    create function public.dashboard_admin_execute(text,jsonb) returns jsonb language plpgsql as $$
      begin if current_setting('fixture.access')::jsonb->>'mode'<>'assigned' or $1<>'payout_attempt_failures'
        or $2<>'{"action":"catalog"}' then raise exception 'wrong_signed_catalog'; end if;
        return current_setting('fixture.catalog')::jsonb; end $$;`);
  await db.exec(file('migrations/20261203105419_payout_attempts_ingest_v1.sql'));
  await db.exec(file('admin-live-provider-aliases.sql'));
  await db.exec(file('operations/payout-attempt-source-evidence.sql'));
  await db.exec(file('operations/payout-attempt-failures-read.sql'));
  // A complete version, one later unfinished replacement, an older retired head.
  await run(101,'NEWAR','MAANWIN','INR',true,'01:01',1,5);
  await order(101,'M1',400,5);
  for(let i=1;i<=5;i++) await attempt(101,'M1','M'+i,'PayA','failed',400);
  await run(102,'NEWAR','MAANWIN','INR',false,'02:01',null,null);
  await order(102,'M2',15,null);
  await run(103,'NEWAR','MAANWIN','INR',true,'00:01',8,2,'IN',true);
  await run(104,'YASH','YASHBET','INR',true,'01:02',2,2);
  await order(104,'Y1',500,2);
  await order(104,'Y0',700,0);
  await attempt(104,'Y1','01','ArbPay','failed',500);
  await attempt(104,'Y1','02','BussPay','success',500);
  await run(105,'AR','V','VND',false,'01:03',null,null,'VN');
  await order(105,'M1',null,4);
  await attempt(105,'M1','1','PayA','failed',null);
  await attempt(105,'M1','2','PayA','success',0);
  await attempt(105,'M1','3','PayA','pending',200);
  await attempt(105,'M1','4',null,'other',null);
  await run(106,'AR','A','INR',true,'01:04',0,0);
  await run(107,'NEWAR','Private','INR',true,'01:05',1,1);
  await order(107,'secret',999,1);
  await attempt(107,'secret','1','PrivateProvider','failed',999);
  await db.exec('set role authenticated');
});
after(async () => { await db.close(); });

test('exact ArzuPay mapping deduplicates before aggregation and keeps raw attempts in drilldown', async () => {
  await db.exec('begin; reset role');
  try {
    await run(400,'AR','A','INR',true,'09:00',2,5);
    await order(400,'retries',500,3);
    await order(400,'same-name-channel',200,2);
    await attempt(400,'retries','1','ArzuPay-QR','failed',2);
    await attempt(400,'retries','2','ArzuPay','failed',3);
    await attempt(400,'retries','3','ArzuPayINR','failed',4);
    await attempt(400,'same-name-channel','1','ArzuPay','success',5);
    await attempt(400,'same-name-channel','2',null,'failed',6,'ArzuPay-QR');
    await db.exec('set role authenticated');
    await asRole('assigned');
    const scope={platformId:uuid(1),currency:'INR'};
    const all=await read(scope);
    assert.deepEqual(all.providers,['ArzuPay','ArzuPayINR']);
    const named={...scope,provider:'ArzuPay',providerKind:'provider'};
    const old={...named,provider:'ArzuPay-QR'};
    const canonical=await read(named);
    assert.deepEqual(await read(old),canonical);
    const [row]=canonical.rows;
    assert.deepEqual([row.submitted,row.success,row.failed,row.orders,row.failedOrders,row.allFailures],[3,1,2,2,1,4]);
    assert.deepEqual([row.failureRate,row.failureShare,Number(row.orderAmount),Number(row.failedOrderAmount),Number(row.failedAmount)],[2/3,0.5,700,500,5]);
    assert.equal((await read({...old,providerKind:'channel'})).rows[0].submitted,1);
    assert.deepEqual((await read({...old,operation:'orders'})).rows.map(r=>r.orderId),['retries','same-name-channel']);
    const failures=await read({...old,operation:'failures'});
    assert.deepEqual(failures,await read({...named,operation:'failures'}));
    assert.deepEqual([failures.total,failures.failedOrders,failures.withReason],[2,1,2]);
    assert.deepEqual(failures.rows.map(r=>[r.provider,r.rawProvider,r.orderFailedAttempts]),[
      ['ArzuPay','ArzuPay-QR',2],['ArzuPay','ArzuPay',2]]);
    const channel=await read({...old,providerKind:'channel',operation:'failures'});
    assert.deepEqual(channel.rows.map(r=>[r.orderId,r.providerKind,r.rawProvider,r.channel]),
      [['same-name-channel','channel',null,'ArzuPay-QR']]);
    assert.equal((await read({...named,provider:'ArzuPayINR',operation:'failures'})).total,1);
    const trace=await read({...scope,operation:'attempts',runId:uuid(400),orderId:'retries'});
    assert.deepEqual(trace.rows.map(r=>r.provider),['ArzuPay-QR','ArzuPay','ArzuPayINR']);
  } finally { await db.exec('rollback'); }
});

test('retry counts, denominators across currencies, separate amounts and stable revision selection', async () => {
  await asRole('assigned');
  const out = await read();
  assert.deepEqual(out.providers,['ArbPay','BussPay','PayA']);
  assert.deepEqual(out.currencies,['INR','USDT','VND']);
  assert.equal(out.coverage.state,'partial');
  assert.equal(out.coverage.revisingDays,1);
  assert.equal(out.coverage.expectedDays,6);
  assert.equal(out.coverage.observedDays,4);
  assert.equal(out.coverage.completeDays,3);
  const main = out.rows.find(r => r.provider==='PayA' && r.currency==='INR');
  assert.equal(main.failed,5); assert.equal(main.failureRate,1); assert.equal(main.allFailures,7);
  assert.ok(Math.abs(main.failureShare-5/7)<1e-12);
  assert.equal(Number(main.failedAmount),2000); assert.equal(main.failedOrders,1);
  assert.equal(Number(main.failedOrderAmount),400); assert.equal(main.orders,1);
  const narrowed=await read({provider:'PayA'});
  assert.deepEqual(narrowed.rows, out.rows.filter(r=>r.provider==='PayA'));
  const vnd=narrowed.rows.find(r=>r.currency==='VND');
  assert.equal(vnd.failureRate,0.5); assert.equal(vnd.pending,1);
  assert.equal(vnd.failedAmount,null); assert.equal(vnd.failedAmountMissing,1);
  assert.equal(vnd.failedOrderAmount,null); assert.equal(vnd.orderAmountMissing,1);
  assert.equal(Number(vnd.successAmount),0);
  assert.equal((await read({currency:'INR',provider:'PayA'})).rows[0].allFailures,6);
  const unknown=await read({unknownProvider:true});
  assert.equal(unknown.unknownProviderAvailable,true);
  assert.deepEqual(unknown.rows.map(r=>[r.provider,r.other,r.failureRate]),[[null,1,null]]);
  const rev=await read({platformId:uuid(2),operation:'orders'});
  assert.deepEqual(rev.rows.map(r=>r.orderId),['M1']);
});

test('missing, partially covered, verified empty and absent provider remain distinct', async () => {
  await asRole('owner');
  const empty=await read({platformId:uuid(1),currency:'INR'});
  assert.equal(empty.coverage.state,'complete');
  assert.equal(empty.coverage.zeroDays,1);
  assert.equal(empty.verifiedZero,true);
  assert.deepEqual(empty.rows,[]);
  const noUSDT=await read({platformId:uuid(1),currency:'USDT'});
  assert.equal(noUSDT.coverage.state,'uncollected');
  assert.equal(noUSDT.coverage.expectedDays,1);
  assert.equal(noUSDT.verifiedZero,false);
  const pending=await read({platformId:uuid(4),currency:'VND'});
  assert.equal(pending.coverage.state,'partial'); assert.equal(pending.verifiedZero,false);
  const noProvider=await read({platformId:uuid(3),provider:'Unknown',currency:'INR'});
  assert.equal(noProvider.coverage.state,'complete');
  assert.equal(noProvider.verifiedZero,false); assert.deepEqual(noProvider.rows,[]);
  const range=await read({platformId:uuid(1),currency:'INR',dateTo:'2026-12-02'});
  assert.equal(range.coverage.state,'partial'); assert.equal(range.coverage.expectedDays,2);
});

test('drilldown preserves all retry providers, master identities, empty orders, stable pages and allowed fields',async()=>{
  await asRole('assigned');
  const filters={platformId:uuid(3),provider:'ArbPay'};
  const masters=await read({...filters,operation:'orders'});
  assert.equal(masters.hasMore,false);
  assert.deepEqual(masters.rows.map(r=>[r.orderId,r.attemptCount,r.failedAttempts]),[['Y1',2,1]]);
  const all=await read({platformId:uuid(3),operation:'orders',limit:1});
  assert.equal(all.hasMore,true);assert.equal(all.rows[0].orderId,'Y0');
  const next=await read({platformId:uuid(3),operation:'orders',limit:1,offset:1});
  assert.equal(next.hasMore,false);assert.equal(next.rows[0].orderId,'Y1');
  const args={...filters,operation:'attempts',runId:uuid(104),orderId:'Y1'};
  const detail=await read(args);
  assert.deepEqual(detail.rows.map(r=>[r.provider,r.status,Number(r.amount)]),
    [['ArbPay','failed',500],['BussPay','success',500]]);
  assert.deepEqual(Object.keys(detail.rows[0]).sort(),
    ['attemptId','provider','channel','subOrderNo','thirdPartyOrderNo','status','sourceStatus','operator',
     'submittedAt','statusAt','amount','currency','failureReason'].sort());
  assert.equal((await read({...args,limit:1})).hasMore,true);
  assert.equal((await read({...args,limit:1,offset:1})).rows[0].provider,'BussPay');
});

test('failure pages count unique visible attempts, retain nulls, and paginate without repeating tied timestamps',async()=>{
  await db.exec('begin; reset role');
  try {
    await db.exec("update private.payout_attempts set failure_reason=null,status_at=null,submitted_at=null where attempt_id='M1'");
    await db.exec('set role authenticated');
    await asRole('assigned');
    const scope={operation:'failures',provider:'PayA'};
    const first=await read({...scope,limit:2});
    const second=await read({...scope,limit:2,offset:2});
    const last=await read({...scope,limit:2,offset:4});
    const past=await read({...scope,limit:2,offset:6});
    for(const page of [first,second,last,past]) {
      assert.deepEqual([page.total,page.failedOrders,page.withReason,page.coverage.state],[6,2,5,'partial']);
    }
    assert.deepEqual([first.hasMore,second.hasMore,last.hasMore,past.hasMore],[true,true,false,false]);
    const all=[...first.rows,...second.rows,...last.rows];
    assert.equal(new Set(all.map(r=>JSON.stringify([r.runId,r.orderId,r.attemptId]))).size,6);
    assert.deepEqual(Object.keys(all[0]).sort(),['runId','orderId','attemptId','platformId','platform','country','currency',
      'localDate','timezone','source','appliedAt','orderAmount','orderFailedAttempts','provider','providerKind',
      'rawProvider','channel','subOrderNo','thirdPartyOrderNo','status','sourceStatus','operator','submittedAt',
      'statusAt','amount','failureReason'].sort());
    const vn=all.find(r=>r.currency==='VND');
    assert.deepEqual([vn.orderId,vn.platform,vn.orderFailedAttempts,vn.amount,vn.orderAmount],['M1','V',1,null,null]);
    assert(all.filter(r=>r.currency==='INR').every(r=>r.orderFailedAttempts===5 && r.status==='failed'));
    assert.equal(last.rows.at(-1).failureReason,null);
    assert.equal(last.rows.at(-1).statusAt,null);
    assert.deepEqual(past.rows,[]);
    assert.equal((await read({...scope,orderId:'M1',country:'IN',currency:'INR'})).total,5);
    assert.equal((await read({operation:'failures',orderId:'secret'})).total,0);
    const absent=await read({...scope,country:'ID'});
    assert.equal(absent.total,0);assert.equal(absent.coverage.state,'uncollected');
  } finally { await db.exec('rollback'); }
});

test('direct RPC denies legacy, revoked session, wrong page, missing grants and guessed/superseded runs',async()=>{
  await asRole('legacy'); await assert.rejects(()=>read(),{code:'42501'});
  await asRole('assigned',[page+'.view']); await assert.rejects(()=>read(),{code:'42501'});
  await asRole('assigned',[page+'.view',page+'.query']);
  await assert.rejects(()=>read({operation:'orders'}),{code:'42501'});
  await assert.rejects(()=>read({operation:'failures'}),{code:'42501'});
  await asRole('assigned');
  await assert.rejects(()=>read({},'overview'),{code:'42501'});
  await assert.rejects(()=>read({platformId:uuid(5)}),{code:'42501'});
  await assert.rejects(()=>read({operation:'failures',platformId:uuid(5)}),{code:'42501'});
  await assert.rejects(()=>read({operation:'failures',runId:uuid(107)}),{code:'22023'});
  for (const n of [107,102,103]) await assert.rejects(()=>read({operation:'attempts',runId:uuid(n),orderId:'M1'}),{code:'42501'});
  await assert.rejects(()=>read({operation:'attempts',runId:uuid(104),orderId:'Y1',dateFrom:'2026-12-02',dateTo:'2026-12-02'}),{code:'42501'});
  await assert.rejects(()=>read({dateTo:'2027-01-01'}),{code:'22023'});
  await assert.rejects(()=>db.query("select private.payout_attempt_report('{}','{}')"),{code:'42501'});
  await assert.rejects(()=>db.query('select * from private.payout_attempts'),{code:'42501'});
  await assert.rejects(()=>db.query('select * from private.payout_attempt_attribution'),{code:'42501'});
  await setting('session',false); await assert.rejects(()=>read(),{code:'42501'});
  await db.exec('reset role;set role anon');
  await assert.rejects(()=>read(),{code:'42501'});
  await db.exec('reset role;set role authenticated');
});

async function rejectIsolated(operation, expected) {
  await db.exec('savepoint expected_error');
  try { await assert.rejects(operation,expected); }
  finally { await db.exec('rollback to expected_error;release expected_error'); }
}

test('NEWAR order detail attaches only a uniquely matched original withdrawal state and its observation clock',async()=>{
  await asRole('assigned');
  await db.exec('begin; reset role');
  const scope={platformId:uuid(2),currency:'INR'};
  const getOrders=()=>read({...scope,operation:'orders',orderId:'M1'});
  const getAttempts=()=>read({...scope,operation:'attempts',runId:uuid(101),orderId:'M1'});
  const original= 'update public.newar_detail_records set ';
  const parent="update private.payout_attempt_orders set ";
  const whereParent=" where run_id='"+uuid(101)+"' and order_id='M1'";
  const captured='2026-12-02T01:31:00Z';
  try {
    await db.exec(`
      create table public.newar_detail_platforms(platform text primary key,country_code text,timezone text);
      create table public.newar_detail_records(platform text,dataset text,source_id text,order_number text,
        currency text,amount numeric,created_at timestamptz,raw jsonb,captured_at timestamptz);
      insert into public.newar_detail_platforms values ('MAANWIN','IN','Asia/Kolkata');
      update private.payout_attempt_orders set applied_at='2026-11-30T18:30:00.123Z', status=null ${whereParent};
      insert into public.newar_detail_records values ('MAANWIN','withdraw','different-source-id','M1','INR',400,
        '2026-11-30T18:30:00.123Z','{"withdrawState":"Submitted","withdrawDisplayState":"Submitted","thirdState":3}',
        '${captured}');
      set role authenticated;
    `);
    const unchangedSummary=await read(scope);
    async function check(label,mutation,state=null,observed=captured,later=true) {
      await db.exec('savepoint candidate; reset role');
      try {
        if(mutation)await db.exec(mutation);
        await db.exec('set role authenticated');
        const order=(await getOrders()).rows[0];
        const detail=await getAttempts();
        assert.equal(order.source,'NEWAR',label);
        assert.equal(detail.source,'NEWAR',label);
        assert.deepEqual(detail.parentStateEvidence,order.parentStateEvidence,label);
        if(state===null)assert.equal(detail.parentStateEvidence,null,label);
        else {
          const evidence=detail.parentStateEvidence;
          assert.deepEqual(Object.keys(evidence).sort(),['afterAttemptSnapshot','observedAt','state'],label);
          assert.equal(evidence.state,state,label);
          assert.equal(Date.parse(evidence.observedAt),Date.parse(observed),label);
          assert.equal(evidence.afterAttemptSnapshot,later,label);
        }
        assert.deepEqual(detail.rows.map(a=>a.status),Array(5).fill('failed'),label);
      } finally {await db.exec('rollback to candidate; release candidate');}
    }
    await check('original has a later capture and the stored attempt status stays failed','', 'Submitted');
    await check('earlier original capture',original+"captured_at='2026-12-01T23:00:00Z'",'Submitted','2026-12-01T23:00:00Z',false);
    await check('same observation time',original+"captured_at='2026-12-02T01:01:00Z'",'Submitted','2026-12-02T01:01:00Z',false);
    await check('already observed parent takes precedence',parent+"status='Pass'"+whereParent,'Pass','2026-12-02T01:01:00Z',false);
    await check('older source with a cleaned display state',original+`raw='{"withdrawState":null,"withdrawDisplayState":"Reject"}'`,'Reject');
    await check('exact identity but duplicate source rows (even if one lacks a state)',`insert into public.newar_detail_records
      select platform,dataset,'second-id',order_number,currency,amount,created_at,'{}',captured_at from public.newar_detail_records`);
    for(const [name,mutation] of [
      ['different source country',"update public.newar_detail_platforms set country_code='PK'"],
      ['different source timezone',"update public.newar_detail_platforms set timezone='Asia/Karachi'"],
      ['different platform',original+"platform='Private'"], ['not a withdrawal',original+"dataset='charge'"],
      ['different currency',original+"currency='PKR'"], ['different original amount',original+'amount=401'],
      ['missing master amount',parent+'amount=null'+whereParent],
      ['source id is never used as the master order number',original+"source_id='M1',order_number='other'"],
      ['nearby millisecond',original+"created_at=created_at+interval '1 millisecond'"],
      ['coarse timestamp has no provenance',parent+"applied_at=date_trunc('second',applied_at)"+whereParent],
      ['exact timestamp on the wrong local date',parent+"applied_at=applied_at-interval '1 day'"+whereParent+
        ';'+original+"created_at=created_at-interval '1 day'"],
      ['state fields disagree',original+`raw='{"withdrawState":"Pass","withdrawDisplayState":"Reject"}'`],
      ['unknown original enum',original+`raw='{"withdrawState":"other-value"}'`],
      ['attempt outcome cannot supply master state',original+`raw='{"thirdState":3}'`],
      ['malformed original state',original+`raw='{"withdrawState":17,"withdrawDisplayState":"Pass"}'`],
      ['malformed display status',original+`raw='{"withdrawState":"Pass","withdrawDisplayState":["Pass"]}'`],
      ['missing capture clock',original+'captured_at=null'],
    ]) await check(name,mutation);
    assert.deepEqual(await read(scope),unchangedSummary);
    assert.equal((await getOrders()).rows[0].status,null);
    assert.equal((await read({platformId:uuid(4),operation:'attempts',runId:uuid(105),orderId:'M1'})).parentStateEvidence,null);
    assert.equal((await read({...scope,operation:'attempts',runId:uuid(101),orderId:'absent'})).parentStateEvidence,null);
    await rejectIsolated(()=>db.query('select private.payout_attempt_parent_state($1,$2)',[uuid(101),'M1']),{code:'42501'});
    await rejectIsolated(()=>db.query('select raw from public.newar_detail_records'),{code:'42501'});
    await rejectIsolated(()=>read({...scope,operation:'attempts',runId:uuid(103),orderId:'M1'}),{code:'42501'});
    await rejectIsolated(()=>read({operation:'attempts',runId:uuid(107),orderId:'secret'}),{code:'42501'});
    await asRole('assigned',[page+'.view',page+'.query']);
    await rejectIsolated(getOrders,{code:'42501'});
    await rejectIsolated(getAttempts,{code:'42501'});
  } finally {await db.exec('rollback');}
});

test('channel fallback keeps equal names distinct and preserves labelled drilldowns and denominators',async()=>{
  await asRole('owner');
  await db.exec('begin;reset role');
  try {
    // JALWA-like attribution: channel and order amount exist, provider and attempt amount do not.
    await order(101,'J-channel',222,2);
    await attempt(101,'J-channel','first',null,'failed',null,'ArbPay');
    await attempt(101,'J-channel','second','BussPay','success',222,'ArbPay');
    await order(101,'J-provider',444,1);
    await attempt(101,'J-provider','first','ArbPay','failed',444,'different-rail');
    await db.exec('set role authenticated');
    const scope={country:'IN',platformId:uuid(2),currency:'INR'};
    const named=await read({...scope,provider:'ArbPay'});
    assert.deepEqual(named.rows.map(r=>[r.provider,r.providerKind,r.failed,r.allFailures]),[
      ['ArbPay','channel',1,7],['ArbPay','provider',1,7],
    ]);
    const channel=named.rows[0];
    assert.equal(channel.failedAmount,null);
    assert.equal(Number(channel.failedOrderAmount),222);
    assert.equal(channel.failedAmountMissing,1);
    assert.equal((await read({...scope,provider:'ArbPay',providerKind:'provider'})).rows[0].allFailures,7);
    assert.deepEqual((await read({...scope,provider:'ArbPay',providerKind:'channel'})).rows,[channel]);
    const orders=kind=>read({...scope,provider:'ArbPay',...(kind?{providerKind:kind}:{}),operation:'orders'});
    assert.deepEqual((await orders()).rows.map(r=>r.orderId),['J-channel','J-provider']);
    assert.deepEqual((await orders('provider')).rows.map(r=>r.orderId),['J-provider']);
    assert.deepEqual((await orders('channel')).rows.map(r=>r.orderId),['J-channel']);
    const full=await read({...scope,operation:'attempts',provider:'ArbPay',providerKind:'channel',
      runId:uuid(101),orderId:'J-channel'});
    assert.deepEqual(full.rows.map(r=>[r.provider,r.channel]),[[null,'ArbPay'],['BussPay','ArbPay']]);
    const unknown=await read({providerKind:'unknown'});
    assert.deepEqual(unknown.rows.map(r=>[r.providerKind,r.provider,r.submitted]),[['unknown',null,1]]);
    await rejectIsolated(()=>read({provider:'ArbPay',providerKind:'unknown'}),{code:'22023'});
    await rejectIsolated(()=>read({providerKind:'channel',unknownProvider:true}),{code:'22023'});
    await rejectIsolated(()=>read({providerKind:'other'}),{code:'22023'});
  } finally {await db.exec('rollback');}
});

test('rolling upgrade keeps an existing partial baseline visible until the new revision covers its stable keys',async()=>{
  const localDate='2020-01-01';
  const scope={dateFrom:localDate,dateTo:localDate,platformId:uuid(3),currency:'INR'};
  const hash='a'.repeat(64);
  const master=id=>({order_id:id,applied_at:localDate+'T12:00:00+05:30',amount:'12',expected_attempt_count:1});
  const item=(id,provider)=>({order_id:id,attempt_id:'a',provider,status:'failed',amount:'12'});
  const send=async (runNo,batchNo,ids,provider) => {
    await db.exec('reset role');
    const req={version:1,action:'batch',source:'YASH',country_code:'IN',platform:'YASHBET',currency:'INR',
      local_date:localDate,observed_at:runNo===110?'2020-01-02T01:00:00Z':'2020-01-02T02:00:00Z',
      run_id:uuid(runNo),batch_id:uuid(batchNo),orders:ids.map(master),attempts:ids.map(id=>item(id,provider))};
    await db.query('select public.payout_attempt_ingest_v1($1,$2,$3)',[hash,'b'.repeat(64),req]);
    await db.exec('set role authenticated');
  };
  await asRole('assigned');
  await db.exec('begin;reset role');
  try {
    await db.exec("create table private.yash_ingest_credentials(token_hash text,expires_at timestamptz,revoked_at timestamptz)");
    await db.query("insert into private.yash_ingest_credentials values($1,now()+interval '2 hours',null)",[hash]);
    await send(110,201,['old-1','old-2'],'Prior');
    // Updated reader can go live before writers upgrade, while old clients keep sending v1 payloads.
    assert.deepEqual((await read(scope)).rows.map(r=>[r.provider,r.submitted]),[['Prior',2]]);
    await db.exec('reset role');
    await db.exec(file('migrations/20261203112627_payout_attempt_partial_publication.sql'));
    await db.exec('set role authenticated');
    assert.equal((await read(scope)).coverage.state,'partial');
    await send(111,202,['old-1'],'Next');
    const first=await read(scope);
    assert.equal(first.coverage.state,'partial');
    assert.equal(first.coverage.completeDays,0); assert.equal(first.coverage.observedDays,1);
    assert.equal(first.coverage.partialRevisingDays,1); assert.equal(first.coverage.revisingDays,0);
    assert.equal(first.coverage.receivingDays,0); assert.equal(first.verifiedZero,false);
    assert.equal(Date.parse(first.coverage.servedThrough),Date.parse('2020-01-02T01:00:00Z'));
    assert.equal(Date.parse(first.coverage.latestObservedAt),Date.parse('2020-01-02T02:00:00Z'));
    assert.deepEqual(first.providers,['Prior']); assert.deepEqual(first.rows.map(r=>[r.provider,r.failed]),[['Prior',2]]);
    assert.deepEqual((await read({...scope,operation:'orders'})).rows.map(r=>r.runId),[uuid(110),uuid(110)]);
    await rejectIsolated(()=>read({...scope,operation:'attempts',runId:uuid(111),orderId:'old-1'}),{code:'42501'});
    await send(111,203,['new-1','new-2'],'Next');
    assert.deepEqual((await read(scope)).rows.map(r=>[r.provider,r.failed]),[['Prior',2]]);
    await send(111,204,['old-2'],'Next');
    const published=await read(scope);
    assert.equal(published.coverage.state,'partial'); assert.equal(published.coverage.partialRevisingDays,0);
    assert.equal(published.coverage.completeDays,0); assert.equal(published.verifiedZero,false);
    assert.deepEqual(published.rows.map(r=>[r.provider,r.failed]),[['Next',4]]);
    await rejectIsolated(()=>read({...scope,operation:'attempts',runId:uuid(110),orderId:'old-1'}),{code:'42501'});
    assert.equal((await read({...scope,operation:'attempts',runId:uuid(111),orderId:'old-1'})).rows[0].provider,'Next');
    // A known incoming observation with no published head still cannot certify an empty day.
    await db.exec('reset role');
    await db.query('update private.payout_attempt_runs set report_visible=false where id=$1',[uuid(111)]);
    await db.exec('set role authenticated');
    const receiving=await read(scope);
    assert.equal(receiving.coverage.state,'partial'); assert.equal(receiving.coverage.observedDays,0);
    assert.equal(receiving.coverage.receivingDays,1); assert.equal(receiving.coverage.servedThrough,null);
    assert.deepEqual(receiving.providers,[]); assert.deepEqual(receiving.rows,[]); assert.equal(receiving.verifiedZero,false);
    await rejectIsolated(()=>read({...scope,operation:'attempts',runId:uuid(111),orderId:'old-1'}),{code:'42501'});
  } finally {await db.exec('rollback');}
});

test('verified source messages require an exact single-attempt anchor, survive equivalent revisions and never become callback reasons',async()=>{
  const orderId='source-proof-order',attemptId='source-proof-attempt',provider='Arb-UPI',channel='10444';
  const scope={platformId:uuid(2),currency:'INR'};
  const failures=()=>read({...scope,operation:'failures',provider,orderId});
  const trace=runNo=>read({...scope,operation:'attempts',runId:uuid(runNo),orderId});
  const write=async (runNo,patch={})=>{
    const entry={anchor_run_id:uuid(runNo),source:'NEWAR',country_code:'IN',platform:'MAANWIN',
      local_date:'2026-12-01',currency:'INR',order_id:orderId,applied_at:'2026-12-01T17:00:00Z',order_amount:100,
      attempt_id:attemptId,status_at:'2026-12-01T17:02:00Z',source_status:'S1',provider,channel,
      provider_detail_message:'artificial cancel',parent_backend_note:'没有可用出款通道',...patch};
    const fields=Object.keys(entry);
    return db.query('insert into private.payout_attempt_source_evidence ('+fields.join(',')+') values ('+
      fields.map((_,i)=>'$'+(i+1)).join(',')+')',Object.values(entry));
  };
  const snapshot=async(runNo,clock)=>{
    await run(runNo,'NEWAR','MAANWIN','INR',false,clock,null,null);
    await order(runNo,orderId,100,1); await attempt(runNo,orderId,attemptId,provider,'failed',null,channel);
    await order(runNo,'different-order',100,1); await attempt(runNo,'different-order',attemptId,provider,'failed',null,channel);
    await db.query('update private.payout_attempts set failure_reason=null where run_id=$1',[uuid(runNo)]);
  };
  await db.exec('begin; reset role');
  try {
    await db.exec(file('migrations/20261203112627_payout_attempt_partial_publication.sql'));
    await db.exec("update private.payout_attempt_runs set report_visible=false,superseded=true where platform='MAANWIN'");
    await snapshot(411,'09:00');
    await db.query('update private.payout_attempt_runs set report_visible=true where id=$1',[uuid(411)]);

    for(const mismatch of [{source:'AR'},{country_code:'VN'},{platform:'Another'},{currency:'VND'},
      {local_date:'2026-12-02'},{order_id:'absent'},{applied_at:'2026-12-01T17:00:00.001Z'},{order_amount:101},
      {attempt_id:'other'},{status_at:'2026-12-01T17:02:00.001Z'},{source_status:'different'},
      {provider:'ARb-UPI'},{channel:'other'},{provider_detail_message:'unreviewed text'},
      {parent_backend_note:'unreviewed note'},{provider_detail_message:null,parent_backend_note:null}])
      await rejectIsolated(()=>write(411,mismatch),{code:'23514'});
    await write(411);
    await rejectIsolated(()=>write(411),{code:'23505'});
    await rejectIsolated(()=>db.exec("update private.payout_attempt_source_evidence set parent_backend_note=null"),{code:'23514'});

    await db.exec('set role authenticated');await asRole('assigned');
    const first=await failures(); assert.deepEqual([first.total,first.withReason],[1,0]);
    assert.deepEqual([first.rows[0].failureReason,first.rows[0].providerDetailMessage],[null,'artificial cancel']);
    assert(!Object.hasOwn(first.rows[0],'parentBackendNote'));
    const timeline=await trace(411);
    assert.equal(timeline.parentBackendNote,'没有可用出款通道');
    assert.deepEqual([timeline.rows[0].failureReason,timeline.rows[0].providerDetailMessage],[null,'artificial cancel']);
    const other=await read({...scope,operation:'attempts',runId:uuid(411),orderId:'different-order'});
    assert(!Object.hasOwn(other,'parentBackendNote'));assert(!Object.hasOwn(other.rows[0],'providerDetailMessage'));
    await asRole('assigned',[page+'.view',page+'.query']);
    await rejectIsolated(failures,{code:'42501'}); await rejectIsolated(()=>trace(411),{code:'42501'});
    for(const role of ['anon','authenticated','service_role']){
      await db.exec('reset role;set role '+role);
      await rejectIsolated(()=>db.exec('select * from private.payout_attempt_source_evidence'),{code:'42501'});
      await rejectIsolated(()=>db.exec('select * from private.payout_attempt_matched_source_evidence'),{code:'42501'});
      await rejectIsolated(()=>write(411),{code:'42501'});
    }
    await db.exec('reset role');
    await snapshot(412,'09:05');
    await rejectIsolated(()=>write(412,{order_id:'different-order'}),{code:'23514'});
    await db.query('update private.payout_attempt_runs set report_visible=false,superseded=true where id=$1',[uuid(411)]);
    await db.query('delete from private.payout_attempt_orders where run_id=$1',[uuid(411)]);
    await db.query('update private.payout_attempt_runs set report_visible=true where id=$1',[uuid(412)]);
    await rejectIsolated(()=>write(411,{order_id:'different-order'}),{code:'23514'});
    await db.exec('set role authenticated');await asRole('assigned');
    assert.equal((await trace(412)).parentBackendNote,timeline.parentBackendNote);
    assert.equal((await failures()).rows[0].providerDetailMessage,'artificial cancel');
    await rejectIsolated(()=>trace(411),{code:'42501'});
    await setting('catalog',{platforms:[allSites[4]]});
    await rejectIsolated(failures,{code:'42501'}); await rejectIsolated(()=>trace(412),{code:'42501'});
    await asRole('assigned');await db.exec('reset role');
    for(const change of [
      "update private.payout_attempts set source_status='different'", "update private.payout_attempts set status='success'",
      "update private.payout_attempts set status_at=status_at+interval '1 millisecond'",
      "update private.payout_attempts set provider='other'", "update private.payout_attempts set channel=null",
      "update private.payout_attempt_orders set expected_attempt_count=null",
      "update private.payout_attempt_orders set amount=null", "update private.payout_attempt_orders set applied_at=applied_at+interval '1 millisecond'"
    ]){
      await db.exec('savepoint changed_attempt');
      await db.query(change+' where run_id=$1 and order_id=$2',[uuid(412),orderId]);
      await db.exec('set role authenticated');
      const changed=await trace(412);
      assert(!Object.hasOwn(changed,'parentBackendNote'),change);
      assert(!Object.hasOwn(changed.rows[0],'providerDetailMessage'),change);
      await db.exec('rollback to changed_attempt;release changed_attempt');
    }
    await attempt(412,orderId,'second-attempt',provider,'failed',null,channel);
    await db.exec('set role authenticated');
    const multiple=await trace(412);
    assert.equal(multiple.rows.length,2);assert(!Object.hasOwn(multiple,'parentBackendNote'));
    assert(multiple.rows.every(r=>!Object.hasOwn(r,'providerDetailMessage')));
  } finally {await db.exec('rollback');}
});
