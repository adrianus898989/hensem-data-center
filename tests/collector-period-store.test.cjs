const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

// Temporary databases with synthetic identities, scopes and evidence. No live I/O.
const load = file => fs.readFileSync(path.join(__dirname, '..', 'supabase', file), 'utf8');
const store = load('collector-period-store.sql');
const control = load('collector-control.sql');
const owner = '11111111-1111-4111-8111-111111111111';
const operator = '22222222-2222-4222-8222-222222222222';
const device = '33333333-3333-4333-8333-333333333333';
const other = '44444444-4444-4444-8444-444444444444';
const digest = 'a'.repeat(64), otherDigest = 'b'.repeat(64);
const enabledFrom = '2026-12-15T09:15:00Z';
const cutoff = '2026-12-15T09:40:00Z';
const earlier = '2026-12-15T09:38:00Z';
const later = '2026-12-15T09:41:00Z';
const period = {
  taskId: 'ar', platform: 'TEST_A', business: 'deposit_created', periodKey: '20261215-1500',
  zone: 'Asia/Kolkata', start: '2026-12-15T14:30:00+05:30', end: '2026-12-15T15:00:00+05:30'
};
const source = { count: 5, amounts: { INR: '625.25', USDT: null } };
const sent = { status: 'confirmed', at: '2026-12-15T09:36:05Z', proof: 'sent_01', reason: null };
const proof = { ...source, status: 'confirmed', at: '2026-12-15T09:34:30Z', proof: 'ack_01', reason: null };
const row = (patch = {}) => ({
  ...period, group: 'IN_A', dueAt: '2026-12-15T15:05:00+05:30', source, delivery: sent, m8: null, ...patch
});
const groupB = () => row({ group: 'IN_B', delivery: { ...sent, proof: 'sent_02' } });
const packet = (records, asOf = cutoff) => ({ version: 1, partial: true, asOf, records });
const ok = (accepted, unchanged = 0) => ({ ok: true, accepted, unchanged });
let db;
async function scalar(sql, params = []) {
  return Object.values((await db.query(sql, params)).rows[0])[0];
}
async function service(sql, params) {
  await db.exec('set local role service_role');
  const result = await scalar(sql, params);
  await db.exec('reset role');
  return result;
}
const submit = (data, id = device, hash = digest) => service(
  'select public.collector_control_business_report($1::uuid,$2::text,$3::jsonb)', [id, hash, JSON.stringify(data)]);
const read = (actor = owner) => service('select public.collector_control_business_records($1::uuid)', [actor]);
const reconcile = (data = { ...period, m8: proof }, time = later) => scalar(
  'select private.collector_period_reconcile($1::jsonb,$2::timestamptz)', [JSON.stringify(data), time]);
async function visible() {
  const result = await read();
  assert.equal(result.ok, true);
  return result.recordsSnapshot?.records ?? [];
}
async function counts() {
  return scalar('select jsonb_build_array((select count(*) from private.collector_periods),' +
    '(select count(*) from private.collector_period_targets), (select count(*) from private.collector_period_m8))');
}
async function expectReject(operation, error) {
  await db.exec('savepoint bad_input');
  try { await assert.rejects(operation,error); }
  finally { await db.exec('rollback to savepoint bad_input; release savepoint bad_input'); }
}

async function initialize(db) {
  await db.exec('create role anon; create role authenticated; create role service_role bypassrls; create schema private');
  // The original collector-control.sql also grants service_role schema usage.
  await db.exec('grant usage on schema private to service_role');
  for (const name of ['devices', 'tasks']) {
    const start = control.indexOf('create table if not exists private.collector_control_' + name + ' (');
    assert.ok(start >= 0);
    await db.exec(control.slice(start, control.indexOf('\n);', start) + 3));
  }
  await db.exec(`
    create table public.dashboard_profiles(auth_user_id uuid primary key,role text,active boolean);
    create table private.test_period_scopes(actor uuid primary key,scope jsonb);
    create function private.dashboard_actor_data_scope(actor uuid) returns jsonb language sql stable as $$
      select scope from private.test_period_scopes s where s.actor=$1
    $$;
    create function private.dashboard_scope_allows(jsonb,text,text) returns boolean language sql immutable as $$
      select ($1->'countries') ? $2 and ($1->'platforms') ? $3
    $$;
    insert into public.dashboard_profiles values ('${owner}','owner',true), ('${operator}','admin',true);
    insert into private.test_period_scopes select auth_user_id,'{"countries":["IN"],"platforms":["TEST_A"]}'::jsonb
      from public.dashboard_profiles;
    insert into private.collector_control_devices(id,name,token_hash,agent_version,created_by) values
      ('${device}','Unit A','${digest}','1.2.7','${owner}'), ('${other}','Unit B','${otherDigest}','1.2.7','${owner}');
    insert into private.collector_control_tasks(device_id,task_id,label,observed_state,detail_code)
      select id,t,t,'external_running','external_running' from private.collector_control_devices cross join (values ('ar'),('newar')) tasks(t);
  `);
  await db.exec(store);
}
before(async () => { db = new PGlite(); await initialize(db); });
after(async () => db?.close());
const installTestRoutes = `
    update private.collector_period_release set read_enabled=true,ingest_enabled=true;
    insert into private.collector_period_routes(task_id,platform,business,device_id,country,zone,groups_allowed,enabled,enabled_from,team_name)
      values ('ar','TEST_A','deposit_created','${device}','IN','Asia/Kolkata',array['IN_A','IN_B'],true,'${enabledFrom}','Synthetic team');
    insert into private.collector_period_viewers(actor,task_id,platform,business)
      select auth_user_id,'ar','TEST_A','deposit_created' from public.dashboard_profiles;
`;
beforeEach(async () => db.exec('begin;' + installTestRoutes));
afterEach(async () => db.exec('rollback; reset role'));

test('service can report and read only through the two public RPCs, independent evidence stays private', async () => {
  const tables = ['collector_period_release','collector_period_routes','collector_period_viewers','collector_periods','collector_period_targets','collector_period_m8'];
  for (const table of tables) {
    const name = 'private.' + table;
    assert.equal(await scalar('select relrowsecurity from pg_class where oid=$1::regclass', [name]), true);
    for (const role of ['anon','authenticated','service_role']) {
      assert.equal(await scalar("select has_table_privilege($1,$2,'select,insert,update,delete')", [role,name]), false);
    }
  }
  for (const role of ['anon','authenticated','service_role']) {
    for (const fn of ['public.collector_control_business_records(uuid)','public.collector_control_business_report(uuid,text,jsonb)',
      'private.collector_period_route_guard()', 'private.collector_period_reconcile(jsonb,timestamp with time zone)']) {
      const allowed = role === 'service_role' && fn.startsWith('public.');
      assert.equal(await scalar("select has_function_privilege($1,$2,'execute')", [role,fn]), allowed);
    }
  }
  await expectReject(async () => { await db.exec('set local role service_role'); await reconcile(); });
});

test('a new route defaults to now, blocks old periods and allows a cumulative window across activation', async () => {
  const denied = {ok:false,code:'permission_denied'};
  const old = row({periodKey:'old',end:'2026-12-15T14:44:59.999999+05:30',delivery:null});
  assert.deepEqual(await submit(packet([old],old.end)),denied);
  assert.deepEqual(await submit(packet([row(),old])),denied);
  assert.deepEqual(await counts(),[0,0,0]);
  const atBoundary = row({start:'2026-12-15T00:00:00+05:30',end:enabledFrom,delivery:null});
  assert.deepEqual(await submit(packet([atBoundary],enabledFrom)),ok(1));
  assert.deepEqual(await submit(packet([atBoundary],enabledFrom)),ok(0,1));
  assert.equal(Date.parse((await visible())[0].start),Date.parse(atBoundary.start));
  // Explicit historical fixtures are distinct from the DB default for new routes.
  await db.exec(`
    insert into private.collector_period_routes(task_id,platform,business,device_id,country,zone,groups_allowed,enabled)
      values ('ar','TEST_C','deposit_created','${device}','BR','America/Sao_Paulo',array['IN_A'],true);
  `);
  assert.equal(await scalar("select enabled_from between transaction_timestamp() and clock_timestamp() from private.collector_period_routes where platform='TEST_C'"),true);
  assert.deepEqual(await submit(packet([row({platform:'TEST_C',zone:'America/Sao_Paulo'})])),denied);
  assert.deepEqual(await counts(),[1,1,0]);
});

test('device, task, platform, business, country, team, timezone and activation are immutable, even on disabled routes',async()=>{
  assert.deepEqual(await submit(packet([row()])),ok(1));
  await db.exec('update private.collector_period_routes set enabled=false');
  for (const set of [`device_id='${other}'`, "task_id='newar'", "platform='TEST_B'", "business='deposit_completed'",
      "country='BR'", "team_name='Another team'", "zone='UTC'", "enabled_from='2026-11-01T00:00:00Z'"]) {
    await expectReject(()=>db.exec('update private.collector_period_routes set '+set),/immutable_route_identity/);
  }
  await expectReject(()=>db.exec("delete from private.collector_period_routes"),{code:'23503'});
  await db.exec("update private.collector_period_routes set enabled=true,team_name=team_name,groups_allowed=array['IN_A']");
  assert.equal((await visible()).length,1);
  assert.deepEqual(await submit(packet([row()]),other,otherDigest),{ok:false,code:'permission_denied'});
  assert.deepEqual(await submit(packet([groupB()])),{ok:false,code:'permission_denied'});
  // Re-applying the DDL must preserve the binding, start stamp, records and viewer.
  await db.exec(store.replace(/^begin;$/m,'').replace(/^commit;$/m,''));
  assert.deepEqual(await submit(packet([row()])),ok(0,1));
  assert.equal((await visible()).length,1);
});

test('BR_PANGHU is an exact country scope, not a wildcard for BR or other suffixes',async()=>{
  const insert = (country) => db.query(`
    insert into private.collector_period_routes(task_id,platform,business,device_id,country,zone,groups_allowed,enabled,enabled_from,team_name)
      values ('ar','TEST_BR','deposit_created',$1,$2,'America/Sao_Paulo',array['IN_A'],true,$3,'Synthetic team')
  `,[device,country,enabledFrom]);
  for (const country of ['BR_OTHER','BR_PANGHU2','br','BR_PANGHU ']) await expectReject(()=>insert(country),{code:'23514'});
  await insert('BR_PANGHU');
  await db.exec(`insert into private.collector_period_viewers values ('${owner}','ar','TEST_BR','deposit_created')`);
  assert.deepEqual(await submit(packet([row({platform:'TEST_BR',zone:'America/Sao_Paulo'})])),ok(1));
  const setScope = country=>db.query('update private.test_period_scopes set scope=$1',[JSON.stringify({countries:[country],platforms:['TEST_BR']})]);
  await setScope('BR');
  assert.deepEqual(await visible(),[]);
  await setScope('BR_PANGHU');
  assert.deepEqual((await visible()).map(r=>r.platform),['TEST_BR']);
});

test('first receipt, identical replay and older observations preserve one period and one target', async () => {
  assert.deepEqual(await visible(), []);
  assert.deepEqual(await submit(packet([row()])), ok(1));
  assert.deepEqual(await submit(packet([row()])), ok(0,1));
  assert.deepEqual(await submit(packet([row({ delivery: null, source: null })], earlier)), ok(0,1));
  assert.deepEqual(await counts(), [1,1,0]);
  const result = (await read()).recordsSnapshot;
  assert.equal(result.version, 1);
  assert.equal(result.records.length, 1);
  const [value] = result.records;
  assert.deepEqual(value.source, source);
  assert.deepEqual(value.delivery, sent);
  assert.equal(value.m8, null);
  assert.equal(Date.parse(value.start), Date.parse(period.start));
  assert.equal(Date.parse(value.end), Date.parse(period.end));
});

test('two groups share one source and M8 result but keep independent delivery evidence', async () => {
  const b = row({ group: 'IN_B', delivery: null });
  assert.deepEqual(await submit(packet([row(), b])), ok(2));
  assert.deepEqual(await submit(packet([b, row()])), ok(0,2));
  assert.equal(await reconcile(), true);
  assert.equal(await reconcile(), false);
  assert.deepEqual(await counts(), [1,2,1]);
  const records = await visible();
  assert.equal(records.length, 2);
  assert.deepEqual(records.map(r => r.group).sort(), ['IN_A','IN_B']);
  for (const r of records) {
    assert.deepEqual(r.source, source);
    assert.deepEqual(r.m8, proof);
    assert.deepEqual(r.delivery, r.group === 'IN_A' ? sent : null);
  }
  assert.deepEqual(await submit(packet([groupB()], later)), ok(1));
  assert.deepEqual((await visible()).find(r => r.group === 'IN_B').delivery, groupB().delivery);
});

test('a route binds the device, credential, task, platform, business, timezone and allowed group', async () => {
  for (const [id, hash] of [[other,otherDigest],[device,otherDigest],[other,digest],[device,null],[owner,digest]]) {
    assert.equal((await submit(packet([row()]),id,hash)).ok, false);
  }
  for (const patch of [{ taskId:'newar' },{ platform:'TEST_B' },{ business:'deposit_completed' },{ zone:'UTC' },
    { group:'IN_C' },{ group:null, delivery:null, dueAt:null }]) {
    assert.equal((await submit(packet([row(patch)]))).ok, false);
  }
  assert.deepEqual(await counts(), [0,0,0]);
  await db.exec('update private.collector_period_routes set allow_ungrouped=true');
  const noGroup = row({ group:null, delivery:null, dueAt:null, source:{count:0,amounts:{INR:'0.00'}} });
  assert.deepEqual(await submit(packet([noGroup])), ok(1));
  const [result] = await visible();
  assert.equal(result.group, null);
  assert.equal(result.delivery, null);
  assert.deepEqual(result.source, noGroup.source);
});

test('actor access requires active owner, explicit viewer and country plus platform data rights on every read', async () => {
  assert.deepEqual(await submit(packet([row(),groupB()])), ok(2));
  const denied = {ok:false, code:'permission_denied'};
  assert.deepEqual(await read(operator), denied);
  assert.deepEqual(await read(other), denied);
  await db.exec("update public.dashboard_profiles set active=false where role='owner'");
  assert.deepEqual(await read(), denied);
  await db.exec("update public.dashboard_profiles set active=true; update private.collector_period_routes set groups_allowed=array['IN_B']");
  assert.deepEqual((await visible()).map(r => r.group), ['IN_B']);
  await db.exec("update private.test_period_scopes set scope='{\"countries\":[\"BR\"],\"platforms\":[\"TEST_A\"]}'");
  assert.deepEqual(await visible(), []);
  await db.exec("update private.test_period_scopes set scope='{\"countries\":[\"IN\"],\"platforms\":[\"TEST_B\"]}'");
  assert.deepEqual(await visible(), []);
  await db.exec("update private.test_period_scopes set scope='{\"countries\":[\"IN\"],\"platforms\":[\"TEST_A\"]}'");
  assert.equal((await visible()).length, 1);
  await db.exec(`delete from private.collector_period_viewers where actor='${owner}'`);
  const out = await read();
  if (out.ok) assert.deepEqual(out.recordsSnapshot?.records ?? [], []);
  else assert.deepEqual(out, denied);
});

test('disabling routes, removing task registration or revoking a device closes both directions', async () => {
  assert.deepEqual(await submit(packet([row()])), ok(1));
  for (const sql of [
    'update private.collector_period_routes set enabled=false',
    'update private.collector_control_tasks set available=false',
    'update private.collector_control_devices set revoked_at=statement_timestamp()'
  ]) {
    await db.exec('savepoint revoke; ' + sql);
    assert.deepEqual(await visible(), []);
    assert.equal((await submit(packet([groupB()], later))).ok, false);
    assert.deepEqual(await counts(), [1,1,0]);
    await db.exec('rollback to savepoint revoke; release savepoint revoke');
    assert.equal((await visible()).length, 1);
  }
});

test('an unauthorized, malformed or self-attested second row rolls back all earlier inserts', async () => {
  const bad = { ...groupB(), m8:proof };
  const missing = groupB();
  delete missing.m8;
  for (const second of [bad,missing,{...groupB(),group:'IN_Z'},{...groupB(),raw:'secret'},
    {...groupB(),source:{count:1,amounts:{INR:'1e9'}}}, {...groupB(),delivery:{...sent,proof:null}},
    {...groupB(),delivery:{...sent,proof:'WD202612150001001234'}},
    {...groupB(),delivery:{...sent,at:later}}, {...groupB(),source:null},
    {...groupB(),delivery:sent}, {...groupB(),end:period.start}, {...groupB(),platform:'TEST_Z'}]) {
    const result = await submit(packet([row(),second]));
    assert.equal(result.ok, false);
    assert.ok(['invalid_request','permission_denied','revision_conflict'].includes(result.code));
    assert.deepEqual(await counts(), [0,0,0]);
  }
  for (const invalid of [packet([]),packet([row(),row()]),{...packet([row()]),actor:owner},
    packet([row()], '2999-01-01T00:00:00Z'),packet(Array(101).fill(row()))]) {
    assert.deepEqual(await submit(invalid), {ok:false, code:'invalid_request'});
  }
  assert.deepEqual(await counts(), [0,0,0]);
});

test('conflicting confirmations, alias windows and period revisions cannot silently replace evidence', async () => {
  assert.deepEqual(await submit(packet([row()])), ok(1));
  for (const change of [
    {periodKey:'disguised_same_window'}, {end:'2026-12-15T09:31:00Z'},
    {delivery:{...sent,proof:'other_proof'}}, {dueAt:'2026-12-15T09:33:00Z'},
    {source:{count:7,amounts:{INR:'650.25'}}}
  ]) {
    assert.deepEqual(await submit(packet([row(change)])), {ok:false,code:'revision_conflict'});
  }
  assert.deepEqual(await submit(packet([row({source:{count:10,amounts:{INR:'777.70'}}}),
    row({group:'IN_B'})],later)), {ok:false,code:'revision_conflict'});
  assert.deepEqual(await counts(), [1,1,0]);
  const [stored] = await visible();
  assert.deepEqual(stored.delivery,sent);
  assert.deepEqual(stored.source,source);
});

test('out-of-order receipts and newer incomplete observations never erase confirmed values', async () => {
  const failure = {status:'failed',reason:'timeout',at:'2026-12-15T09:31:00Z',proof:null};
  assert.deepEqual(await submit(packet([row({delivery:failure})],earlier)), ok(1));
  assert.deepEqual(await submit(packet([row()])), ok(1));
  const incomplete = row({source:{count:5,amounts:{INR:null}},delivery:failure,dueAt:null});
  assert.deepEqual(await submit(packet([incomplete],later)), ok(0,1));
  assert.deepEqual(await submit(packet([row({delivery:null,source:{count:1,amounts:{INR:'21.50'}}})],earlier)), ok(0,1));
  const [stored] = await visible();
  assert.deepEqual(stored.delivery,sent);
  assert.deepEqual(stored.source,source);
  assert.equal(Date.parse(stored.dueAt), Date.parse(row().dueAt));
});

test('incomplete changed source totals fail atomically, corrected replay with the same cutoff succeeds once',async()=>{
  const first = {count:5,amounts:{INR:'625.25',USDT:'2.00'}};
  assert.deepEqual(await submit(packet([row({source:first})])),ok(1));
  const conflict = {ok:false,code:'revision_conflict'};
  for (const changed of [{count:6,amounts:null},{count:0,amounts:{INR:'0.00'}},
    {count:7,amounts:{INR:'625.25',USDT:null}},{count:5,amounts:{USDT:'3.00'}},
    {count:null,amounts:{INR:'625.25',USDT:'3.00'}}]) {
    assert.deepEqual(await submit(packet([{...groupB(),source:changed}],later)),conflict);
    assert.deepEqual(await counts(),[1,1,0]);
    const saved = (await read()).recordsSnapshot;
    assert.equal(Date.parse(saved.asOf),Date.parse(cutoff));
    assert.deepEqual(saved.records[0].source,first);
  }
  const revised = {count:6,amounts:{INR:'700.00',USDT:'2.00'}};
  const corrected = packet([{...groupB(),source:revised}],later);
  assert.deepEqual(await submit(corrected),ok(1));
  assert.deepEqual(await submit(corrected),ok(0,1));
  assert.deepEqual((await visible()).map(r=>r.source),[revised,revised]);
});

test('a later independent check can confirm an earlier actual receipt after a partial observation',async()=>{
  assert.deepEqual(await submit(packet([row()])),ok(1));
  const partial = {...period,m8:{...proof,status:'partial',at:cutoff,proof:'observed_01'}};
  assert.equal(await reconcile(partial,cutoff),true);
  const confirmed = {...period,m8:proof};
  assert.equal(await reconcile(confirmed,earlier),false);
  await expectReject(()=>reconcile(confirmed,cutoff),/check_conflict/);
  assert.deepEqual((await visible())[0].m8,partial.m8);
  assert.equal(await reconcile(confirmed,later),true);
  assert.equal(await reconcile(confirmed,later),false);
  const newer = '2026-12-15T09:42:00Z';
  await expectReject(()=>reconcile(partial,newer),/check_conflict/);
  await expectReject(()=>reconcile({...period,m8:{...proof,at:'2026-12-15T09:34:29Z'}},newer),/check_conflict/);
  assert.deepEqual((await visible())[0].m8,proof);
});

test('only an exact independently checked record can populate M8, without manufacturing delivery', async () => {
  const withoutDelivery = row({delivery:null});
  assert.deepEqual(await submit(packet([withoutDelivery])), ok(1));
  for (const change of [
    {taskId:'newar'}, {platform:'TEST_B'}, {business:'deposit_completed'}, {periodKey:'later'}, {zone:'UTC'},
    {start:'2026-12-15T09:00:00.000001Z'}, {end:'2026-12-15T09:30:00.000001Z'},
    {group:'IN_A'}, {m8:{...proof,proof:null}}, {m8:{...proof,at:'2026-12-15T09:50:00Z'}},
    {m8:{...proof,raw:'private'}}, {m8:{...proof,amounts:{INR:100}}}
  ]) await expectReject(() => reconcile({ ...period, m8:proof, ...change }));
  assert.deepEqual(await counts(), [1,1,0]);
  const part = {...proof,status:'partial',count:4,amounts:{INR:'525.25'}};
  assert.equal(await reconcile({...period,m8:part},cutoff), true);
  const [partial] = await visible();
  assert.deepEqual(partial.m8,part);
  assert.deepEqual(partial.source,source);
  assert.equal(partial.delivery,null);
  const exact = {...period,m8:proof,start:'2026-12-15T09:00:00Z'};
  assert.equal(await reconcile(exact), true);
  assert.equal(await reconcile(exact), false);
  assert.equal(await reconcile({...period,m8:part},earlier), false);
  await expectReject(() => reconcile({...period,m8:{...proof,count:9}},later));
  await expectReject(() => reconcile({...period,m8:part},'2026-12-15T09:42:00Z'));
  await expectReject(() => reconcile({...period,m8:{...proof,at:'2026-12-15T09:30:00Z'}},'2026-12-15T09:42:00Z'));
  assert.deepEqual(await submit(packet([withoutDelivery],later)), ok(0,1));
  const [stored] = await visible();
  assert.equal(stored.delivery,null);
  assert.deepEqual(stored.m8,proof);
  assert.deepEqual(await counts(), [1,1,1]);
});

test('a newer empty source snapshot advances freshness without allowing an intermediate stale amount or missing fields to overwrite', async () => {
  assert.deepEqual(await submit(packet([row()])), ok(1));
  const empty = packet([row({ source:null, delivery:null })], later);
  assert.deepEqual(await submit(empty), ok(0,1));
  assert.deepEqual(await submit(empty), ok(0,1));
  const stale = row({ source:{count:4,amounts:{INR:'510.00'}} });
  assert.deepEqual(await submit(packet([stale], '2026-12-15T09:40:30Z')), ok(0,1));
  const omitted = packet([row({source:{count:null,amounts:{USDT:null}}, dueAt:null})], '2026-12-15T09:42:00Z');
  assert.deepEqual(await submit(omitted), ok(0,1));
  assert.deepEqual(await submit(omitted), ok(0,1));
  const [r] = await visible();
  assert.deepEqual(r.source, source);
  assert.deepEqual(r.delivery, sent);
  assert.equal(Date.parse(r.dueAt), Date.parse(row().dueAt));
});

test('independent checks match literal string identities and reject numeric coercion', async () => {
  assert.deepEqual(await submit(packet([row({periodKey:'123'})])), ok(1));
  await expectReject(() => reconcile({ ...period, periodKey:123, m8:proof }));
  assert.deepEqual(await counts(), [1,1,0]);
  assert.equal(await reconcile({ ...period, periodKey:'123', m8:proof }), true);
});

test('scope is checked before the 500-target cap; a larger hidden route cannot hide the only authorized period', async () => {
  await db.exec(`
    insert into private.collector_period_routes(task_id,platform,business,device_id,country,zone,groups_allowed,enabled,enabled_from,team_name)
      values ('ar','TEST_B','deposit_created','${device}','IN','Asia/Kolkata',array['IN_A'],true,'${enabledFrom}','Synthetic team');
    insert into private.collector_period_viewers values ('${owner}','ar','TEST_B','deposit_created');
  `);
  assert.deepEqual(await submit(packet([row()])), ok(1));
  const time = i => new Date(Date.parse(period.end) + 1000*i).toISOString();
  const hidden = Array.from({ length:501 }, (_,i) => row({
    platform:'TEST_B', periodKey:'slot_' + i, start:time(i), end:time(i+1), dueAt:null, source:null, delivery:null
  }));
  for (let i=0; i<hidden.length; i+=100) {
    const batch = hidden.slice(i,i+100);
    assert.deepEqual(await submit(packet(batch)), ok(batch.length));
  }
  const allowed = await visible();
  assert.deepEqual(allowed.map(r => r.platform), ['TEST_A']);
  await db.exec("update private.test_period_scopes set scope='{\"countries\":[\"IN\"],\"platforms\":[\"TEST_A\",\"TEST_B\"]}'");
  const {recordsSnapshot} = await read();
  assert.equal(recordsSnapshot.records.length, 500);
  assert.equal(recordsSnapshot.partial, true);
  assert.equal(recordsSnapshot.records[0].periodKey, 'slot_500');
  assert.equal(recordsSnapshot.records.at(-1).periodKey, 'slot_1');
  await db.exec("delete from private.collector_period_viewers where platform='TEST_B'");
  assert.deepEqual((await visible()).map(r => r.platform), ['TEST_A']);
});

test('a message alias without a delivery time remains partial, then upgrades on independent delivery evidence', async () => {
  const msg = {...sent,status:'partial',at:null};
  const pending = packet([row({delivery:msg})]);
  assert.deepEqual(await submit(pending),ok(1));
  assert.deepEqual(await submit(pending),ok(0,1));
  assert.deepEqual((await visible())[0].delivery,msg);
  assert.deepEqual(await submit(packet([row()],later)),ok(1));
  assert.deepEqual(await submit(pending),ok(0,1));
  assert.deepEqual((await visible())[0].delivery,sent);
});
test('future windows and a confirmed send dated before the end of the period are rejected', async () => {
  const invalid = {ok:false,code:'invalid_request'};
  assert.deepEqual(await submit(packet([row({delivery:null,end:later})])),invalid);
  assert.deepEqual(await submit(packet([row({delivery:{...sent,at:period.start}})])),invalid);
  assert.deepEqual(await counts(),[0,0,0]);
});

test('a message alias cannot confirm another period of the same task and group across requests',async()=>{
  const next = row({periodKey:'later', start:period.end, end:'2026-12-15T09:31:00Z'});
  assert.deepEqual(await submit(packet([row()])),ok(1));
  assert.deepEqual(await submit(packet([next])),{ok:false,code:'revision_conflict'});
  assert.deepEqual(await counts(),[1,1,0]);
  assert.deepEqual(await submit(packet([{...next,delivery:{...sent,proof:'different'}}])),ok(1));
});
test('a later check cannot erase independently verified counts and amounts',async()=>{
  assert.deepEqual(await submit(packet([row()])),ok(1));
  assert.equal(await reconcile(),true);
  for (const patch of [{amounts:null},{amounts:{INR:null}},{count:null}]) {
    await expectReject(()=>reconcile({...period,m8:{...proof,...patch}},'2026-12-15T09:42:00Z'));
  }
  assert.deepEqual((await visible())[0].m8,proof);
});

test('closing and reopening local storage retains separate evidence and makes replay a no-op', async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'collector-period-test-'));
  let disk;
  const report = () => disk.query('select public.collector_control_business_report($1,$2,$3) as result',
    [device, digest, JSON.stringify(packet([row()]))]).then(r => r.rows[0].result);
  try {
    disk = new PGlite(dir);
    await initialize(disk);
    await disk.exec(installTestRoutes + 'set role service_role');
    assert.deepEqual(await report(),ok(1));
    await disk.exec('reset role');
    await disk.query('select private.collector_period_reconcile($1,$2)',[JSON.stringify({...period,m8:proof}),later]);
    await disk.close();
    disk = new PGlite(dir);
    await disk.exec('set role service_role');
    assert.deepEqual(await report(),ok(0,1));
    const reply = await disk.query('select public.collector_control_business_records($1) as result',[owner]);
    const {records} = reply.rows[0].result.recordsSnapshot;
    assert.equal(records.length,1);
    assert.deepEqual(records[0].delivery,sent);
    assert.deepEqual(records[0].m8,proof);
    assert.deepEqual(records[0].source,source);
  } finally {
    try { if (disk && !disk.closed) await disk.close(); }
    finally { fs.rmSync(dir,{recursive:true,force:true}); }
  }
});

test('independent release switches close read and ingest without touching stored periods',async()=>{
  await db.exec('update private.collector_period_release set read_enabled=false');
  assert.deepEqual(await submit(packet([row()])),ok(1));
  assert.deepEqual(await read(),{ok:true,recordsSnapshot:null});
  await db.exec('update private.collector_period_release set read_enabled=true,ingest_enabled=false');
  assert.deepEqual(await submit(packet([groupB()])),{ok:false,code:'permission_denied'});
  assert.equal((await visible()).length,1);
  await db.exec('delete from private.collector_period_release');
  assert.deepEqual(await submit(packet([row()])),{ok:false,code:'permission_denied'});
  assert.equal((await read()).recordsSnapshot,null);
  assert.deepEqual(await counts(),[1,1,0]);
});
