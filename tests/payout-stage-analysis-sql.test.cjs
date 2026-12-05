const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const db = new PGlite();
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const uuid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const page = 'payout_stage_analysis';
const day = '2026-12-03';
const permissions = [page+'.view',page+'.query',page+'.detail','auto_withdraw.view','auto_withdraw.query'];
const registry = {pages:[{id:page,requests:['catalog','payoutStageAnalysis']},
  {id:'auto_withdraw',requests:['catalog','autoWithdraw']}]};
const sites = [
  ['ar','IN','A','INR','Asia/Kolkata'],['ar','VN','V','VND','Asia/Ho_Chi_Minh'],
  ['newar','IN','NEW','INR','Asia/Kolkata'],['ar','IN','HIDDEN','INR','Asia/Kolkata']
].map(([source,scopeGroup,sourceName,currency,timezone],i)=>({id:uuid(i+1),source,scopeGroup,sourceName,
  currency,timezone,name:'Display '+sourceName}));

async function setting(key, value) {
  await db.query('select set_config($1,$2,false)', ['test_stage.'+key, JSON.stringify(value)]);
}
async function access(mode='assigned',perms=permissions) {
  await setting('access',{mode,canView:true,permissions:perms});
  await setting('session',true);
  await setting('catalog',{platforms:sites.slice(0,3)});
  await setting('auto_catalog',{platforms:[sites[0]]});
  await setting('registry',registry);
}
async function report(extra={}, fromPage=page) {
  const r=await db.query('select public.dashboard_payout_stage_analysis_v1($1,$2) as result',
    [fromPage,JSON.stringify({operation:'summary',dateFrom:day,dateTo:day,...extra})]);
  return r.rows[0].result;
}
const providers=(extra={})=>report({section:'providers',...extra});
const details=(detailType,extra={})=>report({operation:'details',detailType,...extra});
const matchCode=code=>error=>error.code===code;

before(async()=>{
  await db.exec(`
    create schema private; create role anon; create role authenticated; create role service_role;
    grant usage on schema private to authenticated;
    create function private.application_current_session_allowed(text) returns boolean language sql as
      $$ select current_setting('test_stage.session')::boolean $$;
    create function private.dashboard_role_access() returns jsonb language sql as
      $$ select current_setting('test_stage.access')::jsonb $$;
    create function private.dashboard_role_catalog() returns jsonb language sql as
      $$ select current_setting('test_stage.registry')::jsonb $$;
    create function public.dashboard_admin_live_query(jsonb) returns jsonb language plpgsql as $$
      begin if current_setting('test_stage.access')::jsonb->>'mode'<>'owner' or $1<>'{"action":"catalog"}' then raise exception 'wrong global catalog'; end if;
      return current_setting('test_stage.catalog')::jsonb; end $$;
    create function public.dashboard_admin_execute(text,jsonb) returns jsonb language plpgsql as $$
      begin if current_setting('test_stage.access')::jsonb->>'mode'<>'assigned' or $2<>'{"action":"catalog"}' then raise exception 'wrong scoped catalog'; end if;
      if $1='payout_stage_analysis' then return current_setting('test_stage.catalog')::jsonb; end if;
      if $1='auto_withdraw' then return current_setting('test_stage.auto_catalog')::jsonb; end if;
      raise exception 'wrong source page'; end $$;
    create table public.ar_collected_orders(
      source_system text not null default 'AR',country_code text not null,platform text not null,order_kind text not null default 'withdraw',
      order_no text not null,applied_at timestamp,dispatched_at timestamp,submitted_at timestamp,completed_at timestamp,
      amount numeric,amount_local numeric,currency_local text,amount_usdt numeric,money_issue_code text,money_format_version smallint,
      channel_type text not null default 'BANK',status text not null default '已通过',internal_personal_field text not null default 'forbidden',
      primary key(source_system,country_code,platform,order_kind,order_no));
    create index ar_collected_orders_applied_idx on public.ar_collected_orders(country_code,platform,order_kind,applied_at);
  `);
  const money=read('tests/fixtures/admin-live-ar-amount-inline-production.sql');
  await db.exec(money.slice(money.indexOf('CREATE OR REPLACE FUNCTION private.dashboard_admin_ar_local_amount'),money.lastIndexOf('revoke all')));
  await db.exec(read('supabase/admin-live-provider-aliases.sql'));
  await db.exec(read('supabase/migrations/20261203105419_payout_attempts_ingest_v1.sql'));
  await db.exec(read('supabase/migrations/20261203112627_payout_attempt_partial_publication.sql'));
  await db.exec(read('supabase/operations/payout-stage-analysis.sql'));
  await db.exec(`
    insert into public.ar_collected_orders(country_code,platform,order_no,amount,applied_at,dispatched_at,submitted_at,completed_at) values
     ('IN','A','RETRY',100,'2026-12-03','2026-12-03 00:01','2026-12-03 00:03','2026-12-03 00:05'),
     ('IN','A','SINGLE',100,'2026-12-03 01:00','2026-12-03 01:00','2026-12-03 01:05','2026-12-03 01:06'),
     ('IN','A','INCOMPLETE',1000,'2026-12-03 02:00',null,'2026-12-03 02:05',null),
     ('IN','A','REVERSED',5000,'2026-12-03 03:00','2026-12-03 02:59','2026-12-03 03:05','2026-12-03 03:04'),
     ('IN','A','NOAMOUNT',null,'2026-12-03 04:00',null,null,null),
     ('IN','A','SMALL',99.99,'2026-12-03 05:00',null,null,null),
     ('IN','A','LAST',0,'2026-12-03 23:59:59.999999',null,null,null),
     ('IN','A','NEXT',99999,'2026-12-04 00:00',null,null,null),
     ('VN','V','LOCAL',100,'2026-12-03 00:01',null,null,null),
     ('IN','HIDDEN','SECRET',6543,'2026-12-03 00:01',null,null,null);
    insert into public.ar_collected_orders(country_code,platform,order_no,amount,amount_usdt,channel_type,applied_at) values
     ('IN','A','TOKEN',800,9.5,'USDT','2026-12-03 00:15');
    insert into private.payout_attempt_runs(id,source,country_code,platform,local_date,timezone,currency,observed_at,report_visible,superseded) values
     ('${uuid(100)}','AR','IN','A','2026-12-03','Asia/Kolkata','INR','2026-12-03 18:00Z',true,false),
     ('${uuid(101)}','AR','IN','A','2026-12-03','Asia/Kolkata','INR','2026-12-03 19:00Z',false,false),
     ('${uuid(102)}','AR','IN','A','2026-12-03','Asia/Kolkata','INR','2026-12-03 16:00Z',false,true);
    insert into private.payout_attempt_orders values
     ('${uuid(100)}','RETRY','2026-12-03 00:00:00.123+05:30',100,'已通过',3),
     ('${uuid(100)}','SINGLE','2026-12-03 01:00+05:30',100,'已通过',1),
     ('${uuid(100)}','INCOMPLETE','2026-12-03 02:00+05:30',1000,'已通过',2),
     ('${uuid(100)}','REVERSED','2026-12-03 03:00+05:30',5000,'已通过',1),
     ('${uuid(100)}','SMALL','2026-12-03 05:00:01+05:30',99.99,'已通过',1),
     ('${uuid(100)}','LAST','2026-12-03 23:59:59.888888+05:30',0,'已通过',1),
     ('${uuid(101)}','RETRY','2026-12-03 00:00+05:30',100,'已通过',1),
     ('${uuid(102)}','RETRY','2026-12-03 00:00+05:30',100,'已通过',1);
    insert into private.payout_attempts(run_id,order_id,attempt_id,provider,channel,status,submitted_at,status_at) values
     ('${uuid(100)}','RETRY','a','ArzuPay-QR','Rail','failed','2026-12-03 00:00:20+05:30','2026-12-03 00:00:32+05:30'),
     ('${uuid(100)}','RETRY','b','ArzuPay','Rail','failed','2026-12-03 00:01+05:30',null),
     ('${uuid(100)}','RETRY','c','Other','Rail','success','2026-12-03 00:03+05:30','2026-12-03 00:04+05:30'),
     ('${uuid(100)}','SINGLE','a',null,'ArzuPay','success',null,null),
     ('${uuid(100)}','INCOMPLETE','a',null,null,'pending','2026-12-03 02:00+05:30','2026-12-03 02:02+05:30'),
     ('${uuid(100)}','REVERSED','a','X',null,'success','2026-12-03 03:05+05:30','2026-12-03 03:04+05:30'),
     ('${uuid(100)}','SMALL','a','BAD_OFFSET',null,'success',null,null),
     ('${uuid(100)}','LAST','a','BAD_FRACTIONS',null,'success',null,null),
     ('${uuid(101)}','RETRY','x','INVISIBLE',null,'success',null,null),
     ('${uuid(102)}','RETRY','x','SUPERSEDED',null,'success',null,null);
    set role authenticated;`);
  await access();
});
after(()=>db.close());

test('native day, exact withdrawal currency, deduplicated face amount and independent stage denominators',async()=>{
  const data=await report();
  assert.deepEqual(data.totals.map(x=>x.currency),['INR','USDT','VND']);
  const local=data.totals[0];
  assert.equal(local.orders,7);
  assert.equal(local.orderAmount,'6299.99');
  assert.equal(local.amountMissing,1);
  assert.deepEqual(local.stages.applyToDispatch,{samples:2,avgSeconds:30,missing:5});
  assert.deepEqual(local.stages.dispatchToSubmit,{samples:3,avgSeconds:260,missing:4});
  assert.deepEqual(local.stages.submitToComplete,{samples:2,avgSeconds:90,missing:5});
  assert.deepEqual(local.stages.applyToComplete,{samples:3,avgSeconds:300,missing:4});
  assert.deepEqual(data.platforms.map(x=>[x.platform,x.currency]),[['Display A','INR'],['Display A','USDT'],['Display V','VND']]);
  assert.equal(data.totals[1].orderAmount,'9.5');
  assert.equal(data.totals[2].orderAmount,'100');
});
test('bands are exhaustive and exclusive at 100, 1000, 5000; unknown and observed empty bands are distinct',async()=>{
  const data=await report();
  assert.deepEqual(data.amountBands.filter(b=>b.currency==='INR').map(b=>[b.band,b.orders]),[
    ['under100',2],['100to1000',2],['1000to5000',1],['5000plus',1],['unknown',1]]);
  assert.equal(data.amountBands.find(b=>b.currency==='INR'&&b.band==='unknown').orderAmount,null);
  const empty=data.amountBands.find(b=>b.currency==='VND'&&b.band==='under100');
  assert.deepEqual(empty.stages.submitToComplete,{samples:0,missing:0,avgSeconds:null});
  assert.equal(empty.orderAmount,'0');
  assert.equal((await report({currency:'INR',amountMin:'100',amountMax:'1000'})).totals[0].orders,2);
  assert.deepEqual((await details('orders',{currency:'INR',amountBand:'unknown'})).rows.map(r=>r.orderId),['NOAMOUNT']);
});
test('real retries stay with each provider; last master interval never fills earlier attempts',async()=>{
  const data=await providers({platformId:uuid(1),currency:'INR'});
  const p=data.providers.find(x=>x.provider==='ArzuPay'&&x.providerKind==='provider');
  assert.deepEqual([p.attempts,p.orders,p.failed,p.success,p.other,p.orderAmount],[2,1,2,0,0,'100']);
  assert.deepEqual(p.submitToComplete,{samples:1,missing:1,avgSeconds:12});
  assert.deepEqual([p.attemptClockSamples,p.masterClockSamples],[1,0]);
  const provider=await details('attempts',{provider:'ArzuPay-QR',providerKind:'provider'});
  assert.deepEqual(provider.rows.map(r=>[r.attemptId,r.status,r.clockBasis,r.submitToCompleteSeconds]),[
    ['a','failed','attempt',12],['b','failed',null,null]]);
  assert.equal(provider.rows[1].attemptStatusAt,null);
  const other=data.providers.find(x=>x.provider==='Other');
  assert.deepEqual([other.orders,other.attempts,other.success,other.submitToComplete.avgSeconds],[1,1,1,60]);
  assert.deepEqual(data.providers.filter(x=>x.provider?.includes('BAD')||x.provider==='INVISIBLE'||x.provider==='SUPERSEDED'),[]);
});
test('single known parent-only interval remains labelled and never fabricates an attempt callback',async()=>{
  const one=(await details('attempts',{provider:'ArzuPay',providerKind:'channel'})).rows[0];
  assert.equal(one.orderId,'SINGLE');
  assert.equal(one.clockBasis,'master_single');
  assert.equal(one.submitToCompleteSeconds,60);
  assert.equal(one.attemptSubmittedAt,null);
  assert.equal(one.attemptStatusAt,null);
  const unknown=(await details('attempts',{providerKind:'unknown'})).rows[0];
  assert.equal(unknown.status,'pending');
  assert.equal(unknown.clockBasis,null);
  assert.equal((await details('attempts',{provider:'X'})).rows[0].clockBasis,null);
});
test('pagination is stable; current authorization and the AR source scope protect inline and details',async()=>{
  const one=await details('orders',{platformId:uuid(1),currency:'INR',limit:1});
  assert.equal(one.total,7);
  assert.equal(one.rows[0].orderId,'LAST');
  assert.equal(one.hasMore,true);
  assert.equal(one.rows[0].appliedAt,'2026-12-03T23:59:59.999999');
  assert.ok(!JSON.stringify(one).includes('forbidden'));
  assert.deepEqual(await details('orders',{platformId:uuid(1),currency:'INR',offset:10}),{total:7,hasMore:false,rows:[]});
  assert.equal((await report({},'auto_withdraw')).platforms.length,2);
  await assert.rejects(report({platformId:uuid(2)},'auto_withdraw'),matchCode('42501'));
  await assert.rejects(report({operation:'details',detailType:'orders'},'auto_withdraw'),matchCode('42501'));
  await assert.rejects(report({section:'providers'},'auto_withdraw'),matchCode('42501'));
  await assert.rejects(report({platformId:uuid(3)}),matchCode('42501'));
  await assert.rejects(report({platformId:uuid(4)}),matchCode('42501'));
  await access('assigned',permissions.filter(p=>!p.endsWith('.detail')));
  await assert.rejects(details('orders'),matchCode('42501'));
  await access('assigned',permissions.filter(p=>!p.startsWith('auto_withdraw')));
  await assert.rejects(report({},'auto_withdraw'),matchCode('42501'));
  await access('assigned',permissions.filter(p=>p.startsWith('auto_withdraw')));
  await assert.rejects(report({},'auto_withdraw'),matchCode('42501'));
  await access('owner');
  assert.equal((await report()).totals.length,3);
  await setting('session',false);
  await assert.rejects(report(),matchCode('42501'));
  await access();
});
test('rejects extra scopes and invalid ranges, and never interprets an empty collection as zero elapsed seconds',async()=>{
  for(const q of [{amountMin:'2',amountMax:'2'},{amountMin:'-1'},{dateTo:'2027-02-01'},
    {source:'AR'},{detailType:'orders'},{operation:'details',detailType:'orders',provider:'A'},
    {operation:'details',detailType:'attempts',limit:101}]) await assert.rejects(report(q),matchCode('22023'));
  assert.deepEqual(await report({country:'BR'}),{amountBands:[],platforms:[],totals:[],providers:[],coverage:[]});
  await assert.rejects(db.query('select private.payout_stage_report($1,$2)',['{}','{}']),matchCode('42501'));
  for(const role of ['anon','service_role','authenticated']) {
    const {rows:[row]}=await db.query(`select has_function_privilege($1,'private.payout_stage_report(jsonb,jsonb)','execute') worker,
      has_function_privilege($1,'public.dashboard_payout_stage_analysis_v1(text,jsonb)','execute') entry`,[role]);
    assert.equal(row.worker,false);
    assert.equal(row.entry,role==='authenticated');
  }
});

test('separates snapshot coverage from matching master orders and the visible attempts',async()=>{
  const dateTo='2026-12-04';
  const data=await providers({platformId:uuid(1),currency:'INR',dateTo});
  assert.deepEqual(data.coverage[0],{platformId:uuid(1),platform:'Display A',country:'IN',currency:'INR',
    expectedDays:2,publishedDays:1,completeDays:0,partialDays:1,unobservedDays:1,orders:8,attemptOrders:4,attempts:6,headCoverage:'partial'});
  const none=await providers({platformId:uuid(2)});
  assert.equal(none.coverage[0].headCoverage,'unobserved');
  assert.equal(none.coverage[0].orders,1);
  assert.equal(none.coverage[0].attemptOrders,0);
});

test('fallback requires the reported count, the actual count, a matching terminal result and compatible partial clocks',async()=>{
  await db.exec('begin; reset role');
  try {
    for(const [id,expect,attemptStatus,submit,observedAmount] of [
      ['UNDISCLOSED',null,'success',null,99],['SOURCE-SAYS-TWO',2,'success',null,99],
      ['STATUS-MISMATCH',1,'failed',null,99],['SUBMIT-MISMATCH',1,'success','2026-12-03 06:03+05:30',99],
      ['AMOUNT-MISMATCH',1,'success',null,100],['TRUE-FAILURE',1,'failed',null,99]
    ]){
      const masterStatus=id==='TRUE-FAILURE'?'出款失败':'已通过';
      await db.query(`insert into public.ar_collected_orders(country_code,platform,order_no,status,amount,applied_at,submitted_at,completed_at)
        values ('IN','A',$1,$2,99,'2026-12-03 06:00','2026-12-03 06:01','2026-12-03 06:02')`,[id,masterStatus]);
      await db.query(`insert into private.payout_attempt_orders values($1,$2,'2026-12-03 06:00+05:30',$3,$4,$5)`,
        [uuid(100),id,observedAmount,masterStatus,expect]);
      await db.query(`insert into private.payout_attempts(run_id,order_id,attempt_id,status,provider,submitted_at)
        values($1,$2,'1',$3,'Fallback',$4)`,[uuid(100),id,attemptStatus,submit]);
    }
    await db.exec("set role authenticated");
    const rows=(await details('attempts',{provider:'Fallback'})).rows;
    assert.equal(rows.length,5);
    assert.deepEqual(rows.filter(r=>r.clockBasis).map(r=>[r.orderId,r.clockBasis]),[['TRUE-FAILURE','master_single']]);
    assert.ok(!rows.some(r=>r.orderId==='AMOUNT-MISMATCH'));
  } finally {await db.exec('rollback');}
});

test('verified empty attempt snapshot differs from a missing snapshot or a missing/invalid principal',async()=>{
  await db.exec('begin; reset role');
  try {
    await db.query(`insert into private.payout_attempt_runs(id,source,country_code,platform,local_date,timezone,currency,observed_at,report_visible,complete,source_order_count,source_attempt_count)
      values ($1,'AR','VN','V','2026-12-04','Asia/Ho_Chi_Minh','VND','2026-12-05 00:00Z',true,true,0,0)`,[uuid(103)]);
    await db.exec(`insert into public.ar_collected_orders(country_code,platform,order_no,amount,applied_at) values
       ('IN','A','NEGATIVE',-1,'2026-12-05'),('IN','A','NAN','NaN','2026-12-05'); set role authenticated`);
    const completed=await providers({country:'VN',dateFrom:'2026-12-04',dateTo:'2026-12-04'});
    assert.deepEqual(completed.providers,[]);
    assert.equal(completed.coverage[0].headCoverage,'complete');
    assert.equal(completed.coverage[0].completeDays,1);
    assert.equal(completed.coverage[0].attemptOrders,0);
    const unknown=await report({country:'IN',dateFrom:'2026-12-05',dateTo:'2026-12-05'});
    assert.equal(unknown.totals[0].orderAmount,null);
    assert.equal(unknown.totals[0].amountMissing,2);
    assert.equal(unknown.amountBands.find(b=>b.band==='unknown').orders,2);
  } finally {await db.exec('rollback');}
});

test('actual bounded query can use the native site/day index against orders outside the selected site and day',async()=>{
  await db.exec('begin; reset role');
  try {
    await db.exec(`insert into public.ar_collected_orders(country_code,platform,order_no,amount,applied_at)
      select 'IN',case when n%2=0 then 'A' else 'HIDDEN' end,'HIST'||n,100,
             '2026-05-01'::timestamp+n*interval '1 minute' from generate_series(1,20000) n;
      analyze public.ar_collected_orders;`);
    // Explain the same native SELECT that the RPC invokes, using its bounds and the selected catalog tuple.
    const sql=read('supabase/operations/payout-stage-analysis.sql');
    const native=sql.slice(sql.indexOf('select a.order_no,a.applied_at'),sql.indexOf('    ) o\n    cross join lateral'))
      .replaceAll('s.country',"'IN'").replaceAll('s.native',"'A'")
      .replaceAll('day_from',"'2026-12-03'::date").replaceAll('day_to',"'2026-12-03'::date");
    const plan=(await db.query('explain (analyze, costs off, timing off, format json) '+native)).rows[0]['QUERY PLAN'];
    assert.match(JSON.stringify(plan),/ar_collected_orders_applied_idx/);
    assert.doesNotMatch(JSON.stringify(plan),/Seq Scan/);
    await db.exec('set role authenticated');
    const result=await report({platformId:uuid(1),currency:'INR'});
    assert.equal(result.totals[0].orders,7);
  } finally {await db.exec('rollback');}
});

test('matching scoped master IDs and clocks retain attempts when a principal is unavailable; known conflicts stay excluded',async()=>{
  await db.exec('begin; reset role');
  try {
    for(const [id,native,attempt] of [['BOTH-EMPTY',null,null],['NATIVE-EMPTY',null,50],['ATTEMPT-EMPTY',60,null],['CONFLICT',70,71]]){
      await db.query(`insert into public.ar_collected_orders(country_code,platform,order_no,amount,applied_at)
        values ('IN','A',$1,$2,'2026-12-03 12:00')`,[id,native]);
      await db.query(`insert into private.payout_attempt_orders values($1,$2,'2026-12-03 12:00+05:30',$3,'已通过',1)`,
        [uuid(100),id,attempt]);
      await db.query(`insert into private.payout_attempts(run_id,order_id,attempt_id,status,provider,submitted_at,status_at)
        values($1,$2,'1','success','MissingAmount','2026-12-03 12:01+05:30','2026-12-03 12:02+05:30')`,[uuid(100),id]);
    }
    await db.exec('set role authenticated');
    const matched=(await providers()).providers.find(r=>r.provider==='MissingAmount');
    assert.deepEqual([matched.orders,matched.amountMissing,matched.orderAmount,matched.attemptClockSamples],[3,2,'60',3]);
    const rows=(await details('attempts',{provider:'MissingAmount'})).rows;
    assert.deepEqual(rows.map(r=>[r.orderId,r.orderAmount]),[['ATTEMPT-EMPTY','60'],['BOTH-EMPTY',null],['NATIVE-EMPTY',null]]);
  } finally {await db.exec('rollback');}
});

test('default, inline and order-only paths execute no attempt query; inactive provider section does no work',async()=>{
  await db.exec(`begin; reset role;
    create or replace function private.dashboard_global_exact_provider_alias(p_name text)
    returns text language plpgsql volatile strict as $$begin raise exception 'attempt_scan_tripwire'; end$$;
    set role authenticated;`);
  try {
    const main=await report();
    assert.deepEqual(main.providers,[]);
    assert.deepEqual(main.coverage,[]);
    assert.equal(main.totals.length,3);
    assert.equal((await report({},'auto_withdraw')).totals.length,2);
    assert.equal((await details('orders')).total,9);
    await assert.rejects(providers(),/attempt_scan_tripwire/);
  } finally {await db.exec('rollback');}
});

test('a month of local master stages reconciles across multiple sites without querying attempts',async t=>{
  await db.exec('begin; reset role');
  try {
    await db.exec(`insert into public.ar_collected_orders
        (country_code,platform,order_no,amount,applied_at,dispatched_at,submitted_at,completed_at)
      select case when n%2=0 then 'IN' else 'VN' end,case when n%2=0 then 'A' else 'V' end,
             'M'||n,(n%6000)::numeric,clock,clock+interval '10 seconds',clock+interval '25 seconds',clock+interval '60 seconds'
      from generate_series(1,50000) n cross join lateral(values('2026-11-01'::timestamp+n*interval '50 seconds')) sample(clock);
      analyze public.ar_collected_orders; set role authenticated;`);
    const begin=performance.now();
    const result=await report({dateFrom:'2026-11-01',dateTo:'2026-11-30'});
    t.diagnostic('50,000 in-range local orders, two platforms and two currencies: '+Math.round(performance.now()-begin)+' ms');
    assert.deepEqual(result.totals.map(r=>[r.currency,r.orders,r.stages.submitToComplete.avgSeconds]),
      [['INR',25000,35],['VND',25000,35]]);
    assert.equal(result.amountBands.reduce((total,b)=>total+b.orders,0),50000);
    assert.deepEqual(result.providers,[]);
  } finally {await db.exec('rollback');}
});

const sixSite={id:uuid(66),source:'newar',sourceName:'6ECLUB',name:'6ECLUB',scopeGroup:'IN',
  timezone:'Asia/Kolkata',currency:'INR'};
const submittedReference=(extra={},from='auto_withdraw')=>report({operation:'submissionReference',platformId:sixSite.id,
  dateFrom:'2025-01-02',dateTo:'2025-01-02',...extra},from);
async function asSixWork(run) {
  await db.exec(`begin; reset role;
    create table public.newar_detail_platforms(platform text primary key,country_code text,timezone text,enabled boolean,launch_at timestamptz);
    create table private.newar_withdraw_facts(record_id bigint generated always as identity primary key,platform text not null,created_at timestamptz not null,
      submitted_at timestamptz,captured_at timestamptz,handled_at timestamptz,status_group text);
    create index newar_withdraw_facts_platform_created_idx on private.newar_withdraw_facts(platform,created_at);
    insert into public.newar_detail_platforms values('6ECLUB','IN','Asia/Kolkata',true,'2024-12-30T00:00:00+05:30');
    insert into private.newar_withdraw_facts(platform,created_at,submitted_at,captured_at,handled_at,status_group) values
    ('6ECLUB','2025-01-01T00:00:00+05:30','2025-01-01T00:00:04+05:30','2025-01-01T23:00:00+05:30',null,'pending'),
    ('6ECLUB','2025-01-01T23:59:59.750+05:30','2025-01-02T00:00:00.250+05:30','2025-01-02T01:00:00+05:30',null,'success'),
    ('6ECLUB','2025-01-02T00:00:00.000+05:30','2025-01-02T00:00:00.000+05:30','2025-01-02T00:02:00+05:30',null,'pending'),
    ('6ECLUB','2025-01-02T00:05:00.123+05:30','2025-01-02T00:05:00.373+05:30','2025-01-02T00:06:00+05:30',null,'failed'),
    ('6ECLUB','2025-01-02T00:06:00+05:30',null,'2025-01-02T00:07:00+05:30','2025-01-02T00:06:20+05:30','success'),
    ('6ECLUB','2025-01-02T01:00:00+05:30','2025-01-02T00:59:59+05:30','2025-01-02T02:00:00+05:30',null,'unknown'),
    ('6ECLUB','2025-01-02T01:00:00+05:30','2025-01-02T01:03:00+05:30','2025-01-02T01:02:00+05:30',null,'success'),
    ('6ECLUB','2025-01-02T01:00:00+05:30','2025-01-02T01:01:00+05:30','infinity',null,'pending'),
    ('6ECLUB','2025-01-02T01:00:00+05:30','2025-01-02T01:01:00+05:30',statement_timestamp()+interval '1 day',null,'pending'),
    ('6ECLUB','2025-01-02T01:00:00+05:30','2025-01-02T01:01:00+05:30',null,null,'pending'),
    ('6ECLUB','2025-01-03T00:00:00+05:30','2025-01-03T00:00:00+05:30','2025-01-03T01:00:00+05:30',null,'pending'),
    ('OTHER','2025-01-02T01:00:00+05:30','2025-01-02T01:01:00+05:30','2025-01-02T02:00:00+05:30',null,'pending'),
    ('6ECLUB','2024-12-28T00:00:00+05:30','2024-12-28T00:00:10+05:30','2025-01-02T02:00:00+05:30',null,'success');
    set role authenticated;`);
  try{
    await access();
    await setting('catalog',{platforms:[...sites,sixSite]});
    await setting('auto_catalog',{platforms:[sixSite]});
    await run();
  } finally{await db.exec('rollback');}
}

test('6ECLUB creation cohort uses observed application-to-submission milliseconds only and compares equal local periods',async()=>{
  await asSixWork(async()=>{
    const v=await submittedReference();
    assert.deepEqual(v,{platformId:sixSite.id,platform:'6ECLUB',country:'IN',timezone:'Asia/Kolkata',basis:'source_application_to_submission',
      current:{dateFrom:'2025-01-02',dateTo:'2025-01-02',total:8,count:2,missing:6,avgSeconds:0.125},
      previous:{dateFrom:'2025-01-01',dateTo:'2025-01-01',total:2,count:2,missing:0,avgSeconds:2.25}});
    const multiple=await submittedReference({dateFrom:'2025-01-02',dateTo:'2025-01-03',country:'IN'});
    assert.deepEqual(multiple.previous,{dateFrom:'2024-12-31',dateTo:'2025-01-01',total:2,count:2,missing:0,avgSeconds:2.25});
    assert.deepEqual(multiple.current,{dateFrom:'2025-01-02',dateTo:'2025-01-03',total:9,count:3,missing:6,avgSeconds:0.083});
    const empty=await submittedReference({dateFrom:'2024-12-29',dateTo:'2024-12-29'});
    assert.deepEqual(empty.previous,{dateFrom:'2024-12-28',dateTo:'2024-12-28',total:0,count:0,missing:0,avgSeconds:null});
    assert.equal(empty.current.avgSeconds,null);
    const zero=await submittedReference({dateFrom:'2025-01-03',dateTo:'2025-01-03'});
    assert.equal(zero.current.avgSeconds,0);
  });
});

test('6ECLUB helper requires the exact indexed NEWAR platform in both authorized catalogs and both permissions',async()=>{
  await asSixWork(async()=>{
    async function denied(request,code) {
      await db.exec('savepoint denied_reference');
      try { await assert.rejects(request(),matchCode(code)); }
      finally { await db.exec('rollback to savepoint denied_reference; release savepoint denied_reference'); }
    }
    await denied(()=>submittedReference({},page),'42501');
    await denied(()=>submittedReference({platformId:uuid(1)}),'42501');
    for(const bad of [{country:'VN'},{section:'stages'},{currency:'INR'},{amountMin:0},{platformId:null},{dateTo:'2025-02-02'}])
      await denied(()=>submittedReference(bad),'22023');
    for(const patch of [{reportOnly:true},{scopeGroup:'VN'},{sourceName:'OTHER'},{source:'ar'},{timezone:'UTC'}]){
      await setting('catalog',{platforms:[{...sixSite,...patch}]});
      await denied(()=>submittedReference(),'42501');
    }
    await setting('catalog',{platforms:[sixSite]});
    await setting('auto_catalog',{platforms:[]});
    await denied(()=>submittedReference(),'42501');
    await setting('auto_catalog',{platforms:[sixSite]});
    for(const perm of ['auto_withdraw.view','auto_withdraw.query',page+'.view',page+'.query']){
      await setting('access',{mode:'assigned',canView:true,permissions:permissions.filter(p=>p!==perm)});
      await denied(()=>submittedReference(),'42501');
    }
    await setting('access',{mode:'assigned',canView:true,permissions:permissions.filter(p=>!p.endsWith('.detail'))});
    assert.equal((await submittedReference()).current.count,2);
    await setting('session',false);
    await denied(()=>submittedReference(),'42501');
    for(const role of ['anon','authenticated','service_role']){
      const acl=(await db.query("select has_function_privilege($1,'private.payout_6e_submission_reference(jsonb,jsonb)','execute') as granted",[role])).rows[0];
      assert.equal(acl.granted,false);
    }
  });
});

test('6ECLUB isolates both periods to one site/time index range; the normal report is independent',async()=>{
  await asSixWork(async()=>{
    await db.exec(`reset role;
      insert into private.newar_withdraw_facts(platform,created_at) select 'OTHER','2025-01-01'::timestamptz+g*interval '1 minute' from generate_series(1,18000) g;
      analyze private.newar_withdraw_facts;`);
    const sql=read('supabase/operations/payout-stage-analysis.sql');
    const start=sql.indexOf('from private.newar_withdraw_facts f');
    const bounded=sql.slice(start,sql.indexOf('\n  ), stats as (',start)).replaceAll('previous_at',"'2024-12-31 18:30Z'::timestamptz")
      .replaceAll('launched_at',"'2024-12-29 18:30Z'::timestamptz").replaceAll('end_at',"'2025-01-02 18:30Z'::timestamptz");
    const plan=(await db.query('explain(analyze,costs off,format json) select f.created_at,f.submitted_at,f.captured_at '+bounded)).rows[0]['QUERY PLAN'];
    assert.match(JSON.stringify(plan),/newar_withdraw_facts_platform_created_idx/);
    assert.doesNotMatch(JSON.stringify(plan),/Seq Scan/);
    await db.exec('drop table private.newar_withdraw_facts;set role authenticated;');
    assert.ok(Array.isArray((await report()).totals));
  });
});
