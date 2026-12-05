const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
  const root = { HensemLiveFilters: { multi: () => '' } };
  root.window = root;
  const requests = [];
  const dialogs = [];
  root.document = {
    getElementById: id => id === 'withdraw-content' ? { appendChild: d => dialogs.push(d) } : null,
    createElement() {
      const result = {}, headerButton = {}, footerButton = {};
      return { isConnected: true, setAttribute() {}, addEventListener() {}, showModal() {},
        close() { this.isConnected = false; },
        querySelector(selector) { return selector === '.stage-result' ? result : selector === 'header button' ? headerButton : footerButton; } };
    }
  };
  const platform = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'TEST', country: '印度', source: 'ar', team: 'M8' };
  const L = { catalogReady: true, catalog: [platform], country: '印度', from: '2026-12-04', to: '2026-12-04' };
  const permissions = { stages: true };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../admin-preview/live-withdraw-pages.js'), 'utf8'), root);
  const page = root.HensemLiveWithdrawPages.create({
    L, E: String, C: String, N: String, R: () => '', box: (_, html) => html,
    table: (_head, rows) => rows.flat().join('|'), render() {}, page: () => 'auto_withdraw',
    canStageAnalysis: () => permissions.stages,
    request: async q => {
      requests.push(q);
      if (q.action === 'payoutStageAnalysis') return { platforms: [{ platformId: platform.id, currency: 'INR',
        stages: { applyToDispatch: { samples: 1, avgSeconds: 2083 }, dispatchToSubmit: { samples: 0, avgSeconds: null },
          submitToComplete: { samples: 2, avgSeconds: 82 }, applyToComplete: { samples: 2, avgSeconds: 2501 } } }] };
      return { prepared: {status:'ready',freshness:'fresh',calculationComplete:true,computedAt:'2026-12-05T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'},
        sourceComplete: false, rows: [{platform:'TEST',source:'AR',country:'印度',total:2}], total:1, totals:{total:2} };
    }
  });
  return { root, page, requests, dialogs, permissions, platform };
}

test('platform stages use the displayed result, separate valid samples and reuse a completed read', async () => {
  const f = fixture();
  await f.page.load();
  assert.match(f.page.render(), /查看TEST的分段耗时/);
  assert.equal(f.requests.length, 1);
  await f.root.withdrawStageTimes(0);
  const request = f.requests.at(-1);
  assert.equal(request.platformId, f.platform.id);
  assert.equal(request.dateFrom, '2026-12-04');
  assert.equal(request.dateTo, '2026-12-04');
  const html = f.dialogs[0].querySelector('.stage-result').innerHTML;
  assert.match(html, /申请 → 派单\|34分43秒\|1/);
  assert.match(html, /派单 → 提交\|—\|0/);
  assert.match(html, /申请 → 完成\|41分41秒\|2/);
  await f.root.withdrawStageTimes(0);
  assert.equal(f.requests.length, 2);
});

test('other sources, restricted roles and incompatible time filters keep their original duration cell', async () => {
  const f = fixture();
  await f.page.load();
  f.permissions.stages = false;
  assert.doesNotMatch(f.page.render(), /查看TEST的分段耗时/);
  await f.root.withdrawStageTimes(0);
  assert.equal(f.requests.length, 1);
  f.permissions.stages = true;
  f.page.state.data.rows[0].source = 'NEWAR';
  assert.doesNotMatch(f.page.render(), /查看TEST的分段耗时/);
  f.page.state.data.rows[0].source = 'AR';
  f.page.state.applied.successWindowExplicit = true;
  assert.doesNotMatch(f.page.render(), /查看TEST的分段耗时/);
  f.page.state.applied.successWindowExplicit = false;
  f.page.state.applied.query.startAt = '2026-12-04T08:00:00.000Z';
  assert.doesNotMatch(f.page.render(), /查看TEST的分段耗时/);
});
