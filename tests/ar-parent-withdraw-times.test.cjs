'use strict';
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const { root, loadTs } = require('./load-typescript.cjs');

const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const migration = read('supabase/migrations/20261205090000_ar_withdraw_parent_times.sql');
const baseline = read('tests/fixtures/ar-parent-time-publisher-v9.sql');
const { createBulkAROrderHandler } = loadTs(path.join(root,'supabase/functions/ar-order-ingest/bulk_handler.ts'));
const key = 'synthetic_ar_order_scoped_test_key_123456789012345';
const hash = createHash('sha256').update(key).digest('hex');
const start = Date.now() - 3600000;
const observed = age => new Date(start + age * 1000).toISOString();
const names = ['applied_at','dispatched_at','submitted_at','completed_at'];
const values = ['2026-10-01 23:58:00','2026-10-02 00:01:10','2026-10-02 00:02:20','2026-10-02 00:07:30'];
const times = Object.fromEntries(names.map((field,i) => [field,values[i]]));
let db;

function batch(age, fields = {}, extra = {}) {
  const row = { order_no:'SYNTHETIC', member_id:null, amount:'500.00', amount_text:'500.00',
    status:'申请中', applied_at:null, completed_at:null, operator:null, raw_channel:null,
    channel_type:null, remark:null, manual_remark:null, ...fields };
  return { action:'ingest', batch_id:randomUUID(), source_system:'AR', country_code:'IN', platform:'JALWA',
    order_kind:'withdraw', observed_at:observed(age), orders:[row], ...extra };
}
async function ingest(payload) {
  const result = await db.query('select public.publish_ar_collected_orders($1,$2::jsonb) as receipt',
    [hash,JSON.stringify(payload)]);
  return result.rows[0].receipt;
}
async function stored() {
  const projected = names.map(field => 'to_char('+field+",'YYYY-MM-DD HH24:MI:SS') as "+field).join(', ');
  return (await db.query('select '+projected+', status, amount::text, observed_at, batch_id, raw_channel from public.ar_collected_orders')).rows[0];
}
const justTimes = row => names.map(field => row[field]);

before(async () => {
  db = new PGlite();
  await db.exec(`create schema extensions; create schema private; create role anon;
    create role authenticated; create role service_role bypassrls;
    create function extensions.digest(v text, algorithm text) returns bytea language sql immutable
      as $$select sha256(convert_to(v,'UTF8'))$$;
    create function private.collector_record_receipt_route_v1(text,text,jsonb,text,uuid)
      returns void language sql as $$select null::void$$;`);
  const ddl = read('tests/fixtures/collector-identity-baseline-schema.sql');
  const tables = [...ddl.matchAll(/create table public\.(ar_business_direct_credentials|ar_collected_order_receipts|ar_collected_orders) \([\s\S]*?\n\);/g)];
  assert.equal(tables.length,3);
  await db.exec(tables.map(match => match[0]).join('\n'));
  const helpers = read('tests/fixtures/collector-identity-baseline-functions.sql');
  const definitions = [...helpers.matchAll(/CREATE OR REPLACE FUNCTION ([\s\S]*?)\$function\$\s*;/g)];
  for (const name of ['ar_order_valid_local_time','ar_order_valid_text']) {
    const helper = definitions.find(match => match[0].startsWith('CREATE OR REPLACE FUNCTION public.'+name+'('));
    assert.ok(helper);
    await db.exec(helper[0]);
  }
  await db.exec(`alter table public.ar_collected_orders add column amount_local numeric,add column amount_usdt numeric,
    add column currency_local text,add column money_format_version smallint,add column money_observed_at timestamptz,
    add column money_issue_code text,add column member_level integer,add column recharge_count integer;
    create table private.ar_withdraw_user_remarks(country_code text, platform text, order_no text, applied_at timestamp,
      user_remark text, observed_at timestamptz, primary key(country_code,platform,order_no));
    grant usage on schema private,extensions to service_role;
    grant select,insert,update on all tables in schema public,private to service_role;`);
  await db.query("insert into ar_business_direct_credentials(token_hash,allowed_scopes,expires_at) values ($1,$2::jsonb,now()+interval '1 day')",
    [hash,JSON.stringify([{ country_code:'IN', platform:'JALWA' }])]);
  await db.exec(baseline);
  await db.exec(`revoke all on function public.publish_ar_collected_orders(text,jsonb) from public,anon,authenticated;
    grant execute on function public.publish_ar_collected_orders(text,jsonb) to service_role`);
  await db.exec(migration);
});
beforeEach(async () => {
  await db.exec('truncate table public.ar_collected_orders,public.ar_collected_order_receipts,private.ar_withdraw_user_remarks');
});
after(async () => db?.close());

test('the deployed AR publisher stores four independent local clocks and accepts old clients', async () => {
  const first = batch(5);
  assert.equal((await ingest(first)).status,'accepted');
  assert.deepEqual(justTimes(await stored()), [null,null,null,null]);
  await db.exec("set time zone 'America/Sao_Paulo'");
  const full = batch(10,{...times,user_remark:'synthetic memo',status:'已通过'});
  assert.equal((await ingest(full)).status,'accepted');
  assert.deepEqual(justTimes(await stored()), values);
  assert.equal((await db.query('select user_remark from private.ar_withdraw_user_remarks')).rows[0].user_remark,'synthetic memo');
  assert.equal((await ingest(full)).status,'unchanged');
  await assert.rejects(ingest({...full,orders:[{...full.orders[0],submitted_at:null}]}),/ARO_BATCH_CONFLICT/);
  await ingest(batch(20,{status:'updated',dispatched_at:null,submitted_at:null}));
  assert.deepEqual(justTimes(await stored()),values);
});

test('out-of-order field observations fill holes and cannot roll back status, amounts, other clocks or reporting receipt', async () => {
  await ingest(batch(10,{applied_at:times.applied_at,status:'old',amount:'90.00'}));
  const current = batch(30,{submitted_at:times.submitted_at,status:'done',amount:'500.00',raw_channel:'current-channel'});
  await ingest(current);
  const late = batch(20,{applied_at:'2026-10-01 23:59:00',dispatched_at:times.dispatched_at,
    submitted_at:'2026-10-02 00:00:00',status:'obsolete',amount:'15.00',raw_channel:'old-channel'});
  await ingest(late);
  let row = await stored();
  assert.deepEqual(justTimes(row),[late.orders[0].applied_at,times.dispatched_at,times.submitted_at,null]);
  assert.equal(row.status,'done');
  assert.equal(Number(row.amount),500);
  assert.equal(row.raw_channel,'current-channel');
  assert.equal(row.batch_id,current.batch_id);
  assert.equal(row.observed_at.toISOString(),current.observed_at);
  await ingest(batch(5,{...times,applied_at:'1999-01-01 00:00:00',dispatched_at:'1999-01-01 00:00:00'}));
  row = await stored();
  assert.deepEqual(justTimes(row),[late.orders[0].applied_at,times.dispatched_at,times.submitted_at,times.completed_at]);
  await ingest(batch(20,{dispatched_at:'2026-10-02 08:00:00'}));
  assert.equal((await stored()).dispatched_at,times.dispatched_at);
  await ingest(batch(40,{dispatched_at:'2026-10-02 00:01:11',submitted_at:null}));
  assert.deepEqual(justTimes(await stored()),[late.orders[0].applied_at,'2026-10-02 00:01:11',times.submitted_at,times.completed_at]);
});

test('pre-upgrade rows keep original observations across the first sparse update after migration', async () => {
  // Use v9 itself to insert the existing row without any of the new observation fields.
  await db.exec(baseline);
  await ingest(batch(10,{applied_at:times.applied_at,completed_at:times.completed_at}));
  await db.exec(migration);
  await db.exec(migration);
  await ingest(batch(50));
  await ingest(batch(5,{applied_at:'2000-01-01 00:00:00',submitted_at:times.submitted_at}));
  assert.deepEqual(justTimes(await stored()),[times.applied_at,null,times.submitted_at,times.completed_at]);
  await ingest(batch(20,{applied_at:'2026-10-01 23:58:01',dispatched_at:times.dispatched_at}));
  assert.deepEqual(justTimes(await stored()),['2026-10-01 23:58:01',times.dispatched_at,times.submitted_at,times.completed_at]);
});

test('only ordinary withdrawals accept optional new local times; no malformed batch is partly persisted', async () => {
  for (const field of ['dispatched_at','submitted_at']) {
    for (const value of ['',false,0,'2026-02-30 11:00:00','2026-10-02T10:00:00Z','2026-10-02 10:00:00+05:30']) {
      const b = batch(1,{[field]:value});
      b.orders.unshift({...b.orders[0],order_no:'OTHER',[field]:null});
      await assert.rejects(ingest(b),/ARO_INVALID_ORDER/);
    }
    await assert.rejects(ingest(batch(1,{[field]:null},{order_kind:'recharge'})),/ARO_INVALID_ORDER/);
  }
  await assert.rejects(ingest(batch(1,times,{platform:'91CLUB'})),/ARO_SCOPE_DENIED/);
  assert.equal((await db.query('select count(*) n from ar_collected_order_receipts')).rows[0].n,0);
  await ingest(batch(5,{applied_at:times.applied_at,completed_at:times.completed_at},{order_kind:'recharge'}));
  await ingest(batch(11,{}, {order_kind:'recharge'}));
  assert.deepEqual(justTimes(await stored()),[null,null,null,null]);
  const acl = (await db.query("select has_function_privilege('anon','public.publish_ar_collected_orders(text,jsonb)','EXECUTE') a, has_function_privilege('authenticated','public.publish_ar_collected_orders(text,jsonb)','EXECUTE') b")).rows[0];
  assert.deepEqual(acl,{a:false,b:false});
});

test('real single and bulk HTTP entry send optional withdrawal times through the scoped RPC and preserve strict receipts', async () => {
  let rpcCalls = 0;
  const h = createBulkAROrderHandler({ SUPABASE_URL:'https://synthetic.invalid', SUPABASE_SERVICE_ROLE_KEY:'test-service' }, async (url,init) => {
    assert.equal(url,'https://synthetic.invalid/rest/v1/rpc/publish_ar_collected_orders');
    const input = JSON.parse(init.body);
    assert.equal(input.p_token_hash,hash);
    rpcCalls++;
    await db.exec('set role service_role');
    try { return Response.json(await ingest(input.p_payload)); } finally { await db.exec('reset role'); }
  });
  const request = payload => h(new Request('https://synthetic.invalid/ar-order-ingest',{method:'POST',headers:{'content-type':'application/json','X-AR-Key':key},body:JSON.stringify(payload)}));
  const full = batch(4,times);
  const single = await request(full);
  assert.equal(single.status,200);
  assert.deepEqual(await single.json(),{ok:true,batch_id:full.batch_id,order_count:1,status:'accepted'});
  const envelope = batches => ({action:'ingest_many',version:1,request_id:randomUUID(),batches});
  const response = await request(envelope([full]));
  assert.equal(response.status,200);
  const [child] = (await response.json()).results;
  assert.equal(child.http_status,200);
  assert.equal(child.receipt.status,'unchanged');
  assert.equal(rpcCalls,3);
  assert.deepEqual(justTimes(await stored()),values);
  for (const invalid of [batch(8,{dispatched_at:'invalid'}),batch(8,{submitted_at:null},{order_kind:'recharge'})]) {
    assert.equal((await request(invalid)).status,422);
    assert.equal((await request(envelope([invalid]))).status,422);
  }
  assert.equal(rpcCalls,3);
});

test('migration refuses type drift and unexpected execute rights without changing existing data', async () => {
  await db.exec('alter table public.ar_collected_orders alter column submitted_at set default now()');
  try {
    await assert.rejects(db.exec(migration),/ar_parent_time_column_drift/);
  } finally {
    await db.exec('rollback; alter table public.ar_collected_orders alter column submitted_at drop default');
  }
  await db.exec('grant execute on function public.publish_ar_collected_orders(text,jsonb) to anon');
  try {
    await assert.rejects(db.exec(migration),/ar_parent_time_permission_drift/);
  } finally {
    await db.exec('rollback; revoke execute on function public.publish_ar_collected_orders(text,jsonb) from anon');
  }
});
