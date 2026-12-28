const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture(useReference=false,referenceRead) {
  const root = { HensemLiveFilters: { multi: () => '' } };
  root.window = root;
  const requests = [];
  const dialogs = [];
  root.document = {
    getElementById: id => id === 'withdraw-content' ? { appendChild: d => dialogs.push(d), querySelector: () => dialogs.find(d=>d.open) } : null,
    createElement() {
      const result = {}, headerButton = {}, footerButton = {};
      return { isConnected: true, setAttribute() {}, addEventListener() {}, focus() {}, showModal() { this.open=true; },
        close() { this.isConnected = false; this.open=false; },
        querySelector(selector) { return selector === '.stage-result' ? result : selector === 'header button' ? headerButton : footerButton; } };
    }
  };
  const platform = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'TEST', country: '印度', source: 'ar', team: 'M8' };
  if(useReference)Object.assign(platform,{name:'6ECLUB',sourceName:'6ECLUB',source:'newar',currency:'INR',timezone:'Asia/Kolkata'});
  const L = { catalogReady: true, catalog: [platform], country: '印度', from: '2026-12-04', to: '2026-12-04' };
  const permissions = { stages: true };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../admin-preview/live-withdraw-pages.js'), 'utf8'), root);
  const page = root.HensemLiveWithdrawPages.create({
    L, E: String, C: String, N: String, R: () => '', box: (_, html) => html,
    table: (_head, rows) => rows.flat().join('|'), render() {}, page: () => 'auto_withdraw',
    canStageAnalysis: () => permissions.stages,
    request: async q => {
      requests.push(q);
      if(q.operation==='submissionReference'&&referenceRead)return referenceRead(q);
      if(q.operation==='submissionReference')return {platformId:platform.id,country:'IN',basis:'source_application_to_submission',
        current:{dateFrom:q.dateFrom,total:3,count:2,missing:1,avgSeconds:0},previous:{dateFrom:'2026-12-03',total:5,count:0,missing:5,avgSeconds:null}};
      if (q.action === 'payoutStageAnalysis') return { platforms: [{ platformId: platform.id, currency: 'INR',
        stages: { applyToDispatch: { samples: 1, avgSeconds: 2083 }, dispatchToSubmit: { samples: 0, avgSeconds: null },
          submitToComplete: { samples: 2, avgSeconds: 82 }, applyToComplete: { samples: 2, avgSeconds: 2501 } } }] };
      return { prepared: {status:'ready',freshness:'fresh',calculationComplete:true,computedAt:'2026-12-05T00:00:00Z',expiresAt:'2099-01-01T00:00:00Z'},
        sourceComplete: false, rows: [useReference?{platform:'6ECLUB',source:'NEWAR',country:'印度',total:3,avgSeconds:null,durationSampleCount:0,durationBasis:'source_submitted_to_handled',
          previous:{total:5,avgSeconds:null,durationSampleCount:0}}:{platform:'TEST',source:'AR',country:'印度',total:2}], total:1, totals:{total:2} };
    }
  });
  return { root, page, requests, dialogs, permissions, platform };
}

test('platform stages use the displayed result, separate valid samples and reuse a completed read', async () => {
  const f = fixture();
  await f.page.load();
  const initial=f.page.render();
  assert.match(initial, /查看TEST的分段耗时/);
  assert.doesNotMatch(initial, />分段<\/button>/);
  assert.match(initial, /class="withdraw-duration-detail"[^>]*withdrawStageTimes\(0\)[^>]*>—<\/button>/);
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
  f.dialogs[0].close();
  await f.root.withdrawStageTimes(0);
  assert.equal(f.requests.length, 2);
});

test('only the current duration opens the stages, and totals expand without a network request', async () => {
  const f=fixture();
  await f.page.load();
  const row=f.page.state.data.rows[0];
  Object.assign(row,{total:39828,autoCount:28439,manualCount:11194,unclassifiedCount:195,avgSeconds:3116,durationSampleCount:34916});
  const html=f.page.render();
  assert.match(html, /<summary data-count-export="39828 未分类 195 笔" [^>]+>39828<\/summary><small>处理方式待确认<br>195 笔已计入总数/);
  assert.doesNotMatch(html, />未分类 195 笔|>分段<\/button>/);
  assert.match(html, /class="withdraw-duration-detail"[^>]*>[^|]*51分56秒<sup[^>]*>\*<\/sup><\/span><\/button>/);
  assert.equal(f.requests.length,1);
  row.unclassifiedCount=0;
  assert.doesNotMatch(f.page.render(), /withdraw-count-detail/);
  assert.equal(f.requests.length,1);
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


test('6ECLUB opens a single separate reference on demand, preserves zero and missing, and reuses the read', async () => {
  const f=fixture(true);
  await f.page.load();
  const html=f.page.render();
  assert.equal((html.match(/>申请至提交<\/button>/g)||[]).length,1);
  assert.equal(f.requests.length,1);
  await Promise.all([f.root.withdrawStageTimes(0),f.root.withdrawStageTimes(0)]);
  assert.deepEqual(JSON.parse(JSON.stringify(f.requests.at(-1))),{action:'payoutStageAnalysis',operation:'submissionReference',platformId:f.platform.id,dateFrom:'2026-12-04',dateTo:'2026-12-04'});
  const rendered=f.dialogs[0].querySelector('.stage-result').innerHTML;
  assert.match(rendered,/本期 · 2026-12-04\|0秒\|2 \/ 3/);
  assert.match(rendered,/前期 · 2026-12-03\|—\|0 \/ 5/);
  assert.doesNotMatch(f.dialogs[0].innerHTML,/查看金额区间和三方/);
  assert.equal(f.dialogs.length,1);f.dialogs[0].close();
  await f.root.withdrawStageTimes(0);
  assert.equal(f.requests.length,2);
  assert.equal(f.page.state.data.rows[0].avgSeconds,null);
  assert.equal(f.page.state.data.rows[0].previous.avgSeconds,null);
});

test('reference requires the exact native platform, allowed query and a single displayed local day',async()=>{
  const f=fixture(true);await f.page.load();
  async function denied(){assert.doesNotMatch(f.page.render(),/>申请至提交<\/button>/);await f.root.withdrawStageTimes(0);assert.equal(f.requests.length,1);}
  f.permissions.stages=false;await denied();f.permissions.stages=true;
  f.page.state.applied.successWindowExplicit=true;await denied();f.page.state.applied.successWindowExplicit=false;
  f.page.state.applied.query.startAt='2026-12-03T00:00:00.000Z';await denied();
  f.page.state.applied.query.daily=true;f.page.state.data.rows[0].dataDate='2026-11-30';await denied();
  f.page.state.data.rows[0].dataDate='2026-12-03';
  f.page.state.applied.query.startAt='2026-12-03T01:00:00.000Z';await denied();
  f.page.state.applied.query.startAt='2026-12-03T00:00:00.000Z';
  f.page.state.applied.catalog[0].sourceName='SIBLING';await denied();
  f.page.state.applied.catalog[0].sourceName='6ECLUB';
  await f.root.withdrawStageTimes(0);
  assert.equal(f.requests.at(-1).dateFrom,'2026-12-03');assert.equal(f.requests.at(-1).dateTo,'2026-12-03');
});


test('unconfirmed references are retriable and a permission change cannot reveal an in-flight response',async()=>{
  let resolve,retried=false;
  const f=fixture(true,()=>{if(!retried){retried=true;throw Error('unavailable');}
    return new Promise(r=>{resolve=r;});});
  await f.page.load();await f.root.withdrawStageTimes(0);
  assert.match(f.dialogs[0].querySelector('.stage-result').textContent,/暂时无法读取/);f.dialogs[0].close();
  const pending=f.root.withdrawStageTimes(0);assert.equal(f.requests.length,3);
  f.permissions.stages=false;resolve({});await pending;
  assert.equal(f.dialogs[1].querySelector('.stage-result').innerHTML,undefined);
});
