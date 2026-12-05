const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');
const { loadTs, root } = require('./load-typescript.cjs');

const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const handler = loadTs(path.join(root, 'supabase/functions/payout-attempts-ingest/handler.ts'));
const catalog = { platforms: [{
  id: '11111111-1111-4111-8111-111111111111', source: 'kb', name: 'YASH.BET',
  sourceName: 'YASH.BET', scopeGroup: 'IN', country: '印度', currency: 'INR', timezone: 'Asia/Kolkata',
}] };

test('scoped receiver to sealed snapshot to signed report to two-provider parent drilldown', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create schema private;
      create role service_role;
      create role anon;
      create role authenticated;
      grant usage on schema private to service_role, authenticated;
      create table private.yash_ingest_credentials(token_hash text, expires_at timestamptz, revoked_at timestamptz);
      create function private.application_current_session_allowed(text) returns boolean language sql as 'select true';
      create function private.dashboard_role_access() returns jsonb language sql as
        $$select '{"canView":true,"mode":"assigned","permissions":["payout_attempt_failures.view","payout_attempt_failures.query","payout_attempt_failures.detail"]}'::jsonb$$;
      create function private.dashboard_role_catalog() returns jsonb language sql as
        $$select '{"pages":[{"id":"payout_attempt_failures","requests":["catalog","payoutAttempts"]}]}'::jsonb$$;
      create function public.dashboard_admin_execute(text,jsonb) returns jsonb language sql as
        $$select current_setting('test.platform_catalog')::jsonb$$;
    `);
    await db.query("select set_config('test.platform_catalog',$1,false)", [JSON.stringify(catalog)]);
    await db.exec(read('supabase/migrations/20261203105419_payout_attempts_ingest_v1.sql'));
    await db.exec(read('supabase/migrations/20261203112627_payout_attempt_partial_publication.sql'));
    await db.exec(read('supabase/admin-live-provider-aliases.sql'));
    await db.exec(read('supabase/operations/payout-attempt-source-evidence.sql'));
    await db.exec(read('supabase/operations/payout-attempt-failures-read.sql'));
    const token = crypto.randomBytes(24).toString('hex');
    const digest = body => crypto.createHash('sha256').update(body).digest('hex');
    await db.query("insert into private.yash_ingest_credentials values ($1, now()+interval '1 hour', null)", [digest(token)]);
    const runId = crypto.randomUUID();
    const common = { version: 1, source: 'YASH', country_code: 'IN', platform: 'YASHBET',
      local_date: '2020-01-01', currency: 'INR', observed_at: '2020-01-02T01:00:00Z', run_id: runId };
    const receive = handler.createPayoutAttemptHandler({SUPABASE_URL:'https://offline.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture'},async (_, init) => {
      const rpc = JSON.parse(init.body);
      const { rows } = await db.query('select public.payout_attempt_ingest_v1($1,$2,$3) ack', [
        rpc.p_token_hash, rpc.p_payload_sha256, rpc.p_request
      ]);
      return Response.json(rows[0].ack);
    });
    async function submit(data) {
      const body = JSON.stringify({ ...common, ...data });
      const response = await receive(new Request('https://offline.invalid/receiver', {
        method:'POST', headers:{'Content-Type':'application/json','X-Yash-Key':token}, body
      }));
      assert.equal(response.status, 200);
      const ack = await response.json();
      assert.equal(ack.payload_sha256, digest(body));
      return ack;
    }
    await db.exec('set role service_role');
    const batch = { action:'batch', batch_id:crypto.randomUUID(),
      orders:[{order_id:'demo-master', applied_at:'2020-01-01T22:00:00+05:30', amount:'500.00', expected_attempt_count:2}],
      attempts:[{order_id:'demo-master', attempt_id:'a', provider:'ArbPay', status:'failed', amount:null},
                {order_id:'demo-master', attempt_id:'b', provider:'BussPay', status:'success', amount:null}] };
    assert.equal((await submit(batch)).attempt_count, 2);
    assert.equal((await submit(batch)).status, 'unchanged');
    const revision = { run_id:crypto.randomUUID(), observed_at:'2020-01-02T07:00:00Z' };
    await submit({...batch,...revision,batch_id:crypto.randomUUID(),attempts:[batch.attempts[1]]});

    await db.exec('reset role; set role authenticated');
    const context = {window:{}};
    vm.runInNewContext(read('admin-preview/live-payout-attempts.js'), context);
    const seen = [];
    const ui = context.window.HensemPayoutAttempts.create({catalog:()=>catalog.platforms,
      periodBounds:require('./payout-attempt-period-fixture.cjs'),
      authority:()=>'assigned-fixture', active:()=>true, can:()=>true, catalogReady:()=>true,
      catalogError:()=>'', paint:()=>{}, request:async ({action,...request})=>{
        assert.equal(action,'payoutAttempts');
        const { rows } = await db.query("select public.dashboard_payout_attempt_failures('payout_attempt_failures',$1) report",[request]);
        seen.push(rows[0].report);
        return rows[0].report;
      }});
    ui.html();
    ui.change('dateFrom',common.local_date);
    ui.change('dateTo',common.local_date);
    ui.change('platformId',catalog.platforms[0].id);
    ui.change('provider','ArbPay');
    await ui.query();
    assert.equal(seen[0].coverage.state,'partial');
    assert.equal(seen[0].coverage.partialRevisingDays,1);
    assert.equal(seen[0].rows.length,1);
    assert.equal(seen[0].rows[0].failedOrders,1);
    assert.equal(seen[0].rows[0].failedAmount,null);
    assert.match(ui.html(),/500\.00/);
    await ui.command('orders',0);
    assert.equal(seen[1].rows[0].runId,runId);
    assert.equal(seen[1].rows[0].attemptCount,2);
    await ui.command('attempts',0);
    assert.deepEqual(seen[2].rows.map(a=>a.provider),['ArbPay','BussPay']);
    const history = ui.html();
    const header = history.match(/<header>(.*?)<\/header>/s)[1];
    assert.match(header,/主单提现金额 500\.00 INR/);
    assert.equal((history.match(/500\.00/g)||[]).length,1);
    const attemptRows = history.match(/<tbody>(.*?)<\/tbody>/s)[1];
    assert.match(attemptRows,/ArbPay.*BussPay/s);
    assert.doesNotMatch(attemptRows,/500\.00/);
    assert.doesNotMatch(history,/单次代付金额/);
    await db.exec('reset role; set role service_role');
    await submit({...batch,...revision,batch_id:crypto.randomUUID(),orders:[],attempts:[batch.attempts[0]]});
    assert.equal((await submit({...revision,action:'seal',batch_id:crypto.randomUUID(),source_order_count:1,
      source_attempt_count:2,orders_enumerated:true,details_enumerated:true})).complete,true);
    await db.exec('reset role; set role authenticated');
    await ui.query();
    assert.equal(seen.at(-1).coverage.state,'complete');
    await ui.command('orders',0);
    assert.equal(seen.at(-1).rows[0].runId,revision.run_id);
    assert.equal(seen.at(-1).rows[0].attemptCount,2);
  } finally { await db.close(); }
});
