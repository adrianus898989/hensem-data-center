/* Synthetic inputs only. Report grouping is separate from platform access. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {PGlite} = require('@electric-sql/pglite');
const {loadTs, root} = require('./load-typescript.cjs');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const ts = loadTs(path.join(root, 'src/lib/thirdPartyNameMap.ts'));
const script = read('admin-preview/live-provider-aliases.js');
const browser = {};
vm.runInNewContext(script, browser);
const scopes = ['巴西', 'BR', 'BR_PANGHU', '胖虎巴西'];
const groups = [
  ['BestPay', 'BestPay(BRL)', 'BestPayBRL-PIX', 'BestPayBRL', 'dp-bestPay', 'wd-bestPay'],
  ['GDP支付', 'GdpPayBRL-PIX', 'GDP', 'GdpPay', 'GdpPayBRL', 'dp-gdpPay', 'wd-gdpPay'],
  ['QQPay', 'QQPay(BRL)(二)', 'QQPayBRL-PIX', 'QQPayBRL', 'QQPay(BRL)', 'dp-qqPay', 'wd-qqPay'],
  ['UnivePay', 'Univepay', 'UnivePay(BRL)', 'UnivePayBRL-PIX', 'UnivePayBRL', 'dp-univePay', 'wd-univePay'],
  ['VPS', 'PIX23', 'VPSPayBRL', 'VPSPayBRL-PIX', 'dp-vpsPay', 'wd-vpsPay'],
  ['TransafePay', 'PIX9', 'PIX 9', 'PIX-9', 'TransafePayBRL'],
  ['DyPay', 'PIX24'], ['MegiPay', 'PIX25'],
  ['CBPay', 'CBPayBRL-PIX', 'CBPAY巴西', 'dp-cbPay', 'wd-cbPay'],
  ['KPPay', 'KPPayBRL-PIX', 'dp-kpPay', 'wd-kpPay'],
  ['GoldenPay', 'GoldenPayBRL-PIX', 'dp-goldenPay', 'wd-goldenPay'],
  ['PayGrid', 'PayGridBRL-PIX', 'dp-paygrid', 'wd-paygrid'],
  ['YoPay', 'YoPayBRL-PIX', 'dp-yoPay', 'wd-yoPay'],
  ['SeasPay', 'SeasPayBRL-PIX', 'dp-seasPay', 'wd-seasPay'],
  ['RXPay', 'RXPayBRL-PIX'], ['VmixPay', 'VmixPayBRL-PIX'],
  ...['FriendsPay', 'HiPay', 'HyPay', 'LionPay', 'LumoPay', 'PcPay', 'TxPay', 'WinPay']
    .map(name => [name, 'dp-'+name[0].toLowerCase()+name.slice(1), 'wd-'+name[0].toLowerCase()+name.slice(1)]),
];
const controls = [
  ['EPay', 'EPay(BRL)(二)'], ['TodayPay', 'EPay(BRL)(二)(编码:2364)'],
  ['WinWinPay', 'PIX12'], ['PIX41'], ['BEST'], ['BestPayBRL-PIX2'],
];
for (const [client, canonical, query] of [
  ['TS', ts.canonicalThirdPartyName, ts.confirmedThirdPartyQueryNames],
  ['browser', browser.HensemProviderNames.canonical, browser.HensemProviderNames.queryNames],
]) {
  test(client + ' resolves full Brazilian aliases and expands only matching raw names', () => {
    for (const country of scopes) {
      for (const group of [...groups, ...controls]) {
        for (const raw of group) assert.equal(canonical(raw, country), group[0], country+' '+raw);
      }
      for (const group of groups) {
        const wanted = query([group[0]], country);
        for (const raw of group) assert.ok(wanted.includes(raw), country+' '+raw);
        assert.deepEqual([...query([group[1]], country)], [...wanted]);
        assert.equal(wanted.length, new Set(wanted).size);
        assert.ok(wanted.every(raw => canonical(raw, country) === group[0]));
      }
      const vps = query(['PIX23'], country, () => ['Dp-VPSPAY', 'PIX23-X', 'PIX41', 'PIX24']);
      assert.ok(vps.includes('Dp-VPSPAY'));
      assert.ok(!vps.some(name => ['PIX23-X', 'PIX41', 'PIX24'].includes(name)));
      assert.deepEqual([...query(['PIX41', 'BEST'], country)], ['PIX41', 'BEST']);
      assert.throws(() => query(['QQPay', ...Array.from({length:199}, (_,i) => 'Other'+i)], country), /过多/);
    }
    for (const country of ['IN', 'PK', '越南', 'BR_OTHER', undefined]) {
      const selected = ['BestPay', 'QQPay', 'GDP支付', 'UnivePay'];
      assert.deepEqual([...query(selected, country, () => {throw Error('unrelated country');})], selected);
    }
  });
}

test('private SQL and browser agree on Brazil without creating global or cross-region rules', async () => {
  const db = new PGlite();
  try {
    await db.exec('create schema private; create role anon; create role authenticated; create role service_role;');
    await db.exec(read('supabase/admin-live-provider-aliases.sql'));
    const input = [...groups, ...controls].flat();
    for (const country of [...scopes, 'IN', '越南', 'BR_OTHER']) {
      const result = await db.query(`select label, private.dashboard_admin_live_provider_alias($1,label) as display
        from unnest($2::text[]) as label`, [country, input]);
      assert.equal(result.rows.length, input.length);
      for (const {label, display} of result.rows) {
        assert.equal(display, browser.HensemProviderNames.canonical(label, country), country+' '+label);
        if (!scopes.includes(country) && ['BestPayBRL-PIX', 'dp-qqPay', 'UnivePayBRL-PIX', 'PIX23'].includes(label)) {
          assert.equal(display, label);
        }
      }
    }
    const {rows} = await db.query(`select has_function_privilege('authenticated',
      'private.dashboard_admin_live_provider_alias(text,text)','execute') as callable`);
    assert.equal(rows[0].callable, false);
  } finally {await db.close();}
});

function harness(file, result) {
  const prelude = read('tests/'+file).split(/\ntest\(/)[0];
  return new Function('require','__dirname',prelude+';return '+result+';')(require,__dirname);
}
const summary = harness('admin-provider-payout.test.cjs', '{fixture,order,plus,combine}');
const detail = harness('admin-provider-usdt-orders.test.cjs', '{fixture}');

test('orders and tickets share one group, keeping platform rates and whole-range deduplication', () => {
  const base = {country:'巴西', currency:'BRL', direction:'charge'};
  const orders = [
    summary.order('a','ar',1000,2,{...base, provider:'BestPay(BRL)', platform:'Alpha'}),
    summary.order('b','panda',2000,3,{...base, provider:'dp-bestPay', platform:'Beta'}),
  ];
  const issues = [{provider:'BestPayBRL-PIX', direction:'charge', submittedCount:7, uniqueOrderCount:4,
    uniqueOrderAmount:125, uniqueCoverage:{status:'complete', complete:true}}];
  const rates = [
    {country:'巴西', provider:'BestPay', scopeType:'platform', platform:'Alpha', collectFee:'4%'},
    {country:'巴西', provider:'BestPay', scopeType:'platform', platform:'Beta', collectFee:'2%'},
  ];
  const before = JSON.stringify({orders, issues, rates});
  const {api} = summary.fixture(orders);
  const options = {orders, issues, rates, ...base, plus:summary.plus, combine:summary.combine, feeMode:'current'};
  const out = api.buildRows(options);
  assert.equal(out.length, 1);
  const row = out[0];
  assert.equal(row.provider, 'BestPay');
  assert.equal(row.platforms.length, 2);
  assert.equal(row.all_count, 40);
  assert.equal(row.success_count, 5);
  assert.equal(row.success_amount, 3000);
  assert.equal(row.estimated_fee, 80);
  assert.deepEqual([...row.provider_names].sort(), ['BestPay(BRL)', 'dp-bestPay']);
  assert.equal(row.uniqueOrders.uniqueOrderCount, 4);
  assert.equal(row.uniqueOrders.uniqueOrderAmount, 125);
  assert.equal(api.estimateFacts(orders[0], rates, '巴西').amount, null);
  const split = api.buildRows({...options, issues:[...issues, {...issues[0], provider:'BestPay'}]});
  assert.equal(split.length, 1);
  assert.equal(split[0].uniqueOrders, null, 'two independent distinct counts must not be added');
  assert.equal(JSON.stringify({orders, issues, rates}), before);
});

test('drilldown opens only the selected BRL platform with the union of exact aliases', async () => {
  const h = detail.fixture();
  vm.runInContext(script, h.root);
  h.L.results[0].platform.country = '胖虎巴西';
  const labels = ['QQPay(BRL)(二)', 'dp-qqPay'];
  h.L.results[0].groups.provider = labels.map((provider,i) => ({provider, direction:'charge',
    currency:'BRL', all_count:10+5*i, success_count:10+5*i}));
  h.records.a = h.records.a.map((r,i) => ({...r, provider:labels[i<10?0:1], raw_provider:labels[i<10?0:1], currency:'BRL'}));
  h.setHandler(q => {
    const records = h.records[q.platformId].filter(r => q.providers.includes(r.provider) && q.currency === r.currency);
    return {total:records.length, rows:records.slice(q.offset,q.offset+q.limit)};
  });
  const before = JSON.stringify(h.L.results);
  await h.api.open('QQPay', '', 'charge', 'a', 'BRL');
  assert.equal(h.requests.length, 1);
  const request = h.requests[0];
  assert.equal(request.platformId, 'a');
  assert.equal(request.currency, 'BRL');
  assert.equal(request.direction, 'charge');
  for (const label of [...labels, 'QQPay', 'QQPayBRL-PIX']) assert.ok(request.providers.includes(label));
  assert.ok(!request.providers.includes('BestPayBRL-PIX'));
  assert.match(h.html(), /25 笔/);
  assert.equal(JSON.stringify(h.L.results), before);
});
