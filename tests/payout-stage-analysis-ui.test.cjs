const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const periodBounds = require('./payout-attempt-period-fixture.cjs');
const code = fs.readFileSync(path.resolve(__dirname,'../admin-preview/live-payout-stage-analysis.js'),'utf8');
const site = {id:'99999999-1111-4111-8111-111111111111',name:'Site A',sourceName:'SourceA',country:'印度',scopeGroup:'IN',source:'ar',currency:'INR',timezone:'Asia/Kolkata'};
const stages = {
  applyToDispatch:{samples:2,avgSeconds:10,missing:0},
  dispatchToSubmit:{samples:0,avgSeconds:null,missing:2},
  submitToComplete:{samples:1,avgSeconds:0,missing:1},
  applyToComplete:{samples:2,avgSeconds:100,missing:0}
};
const row={platformId:site.id,platform:site.name,currency:'INR',orders:2,orderAmount:'9007199254740993.1',amountMissing:0,stages};
const report={coverage:[{orders:2,attemptOrders:1,completeDays:0,partialDays:1,unobservedDays:2}],platforms:[row],totals:[row,{...row,currency:'USDT',orderAmount:null,amountMissing:2}],
  amountBands:[{...row,band:'100to1000'}],providers:[{...row,provider:'ArbPay',providerKind:'channel',attempts:3,success:1,failed:2,other:0,submitToComplete:stages.submitToComplete,attemptClockSamples:1,masterClockSamples:0}]};
function fixture(extra={}){
 const calls=[],sandbox={window:{},Intl,Date};vm.runInNewContext(code,sandbox);
 const ctx={catalog:()=>[site,{...site,id:'newar-only',source:'newar',name:'Excluded'}],authority:()=>1,can:()=>true,active:()=>true,
  catalogError:()=>'',catalogReady:()=>true,paint(){},periodBounds,request:async q=>q.operation==='summary'?report:{rows:[],total:0,hasMore:false},...extra};
 const request=ctx.request;
 ctx.request=q=>{calls.push(JSON.parse(JSON.stringify(q)));const result=Promise.resolve(request(q));
  return q.operation!=='summary'?result:result.then(r=>q.section==='providers'?{...r,platforms:[],totals:[],amountBands:[]}:{...r,providers:[],coverage:[]});};
 const ui=sandbox.window.HensemPayoutStageAnalysis.create(ctx);
 return {ui,calls,ctx};
}
test('platform, amount and provider views reuse an authorized summary, preserve currency precision and report each stage sample',async()=>{
 const {ui,calls}=fixture();
 assert.doesNotMatch(ui.html(),/Excluded/);
 ui.command('period','yesterday');ui.change('band','100to1000');
 await ui.command('query');
 let html=ui.html();
 assert.equal(calls[0].amountMin,'100');assert.equal(calls[0].amountMax,'1000');
 assert.match(html,/9,007,199,254,740,993\.10/);assert.match(html,/USDT/);assert.match(html,/缺 2 笔金额/);
 assert.match(html,/—<\/span><small>有效 0 笔/);assert.match(html,/0秒<\/span><small>有效 1 笔/);
 assert.match(html,/全天覆盖未核验/);
 await ui.command('mode','amountBands');assert.equal(calls.length,1);assert.equal(calls[0].section,'stages');
 await ui.command('mode','providers');assert.equal(calls.length,2);assert.equal(calls[1].section,'providers');
 await ui.command('mode','platforms');await ui.command('mode','providers');assert.equal(calls.length,2);
 assert.match(ui.html(),/源站通道 · ArbPay/);assert.match(ui.html(),/已匹配尝试的主单 1 \/ 2 笔/);assert.match(ui.html(),/已核 0，部分 1，未发布 2/);
 await ui.command('row','0');
 assert.deepEqual([calls[2].detailType,calls[2].providerKind,calls[2].provider,calls[2].currency,calls[2].platformId],['attempts','channel','ArbPay','INR',site.id]);
 assert.match(ui.html(),/暂无能与提现主单核对的已入库代付尝试/);
 await ui.command('mode','amountBands');await ui.command('row','0');assert.equal(calls[3].amountBand,'100to1000');assert.equal(calls[3].detailType,'orders');
});
test('partial detail times do not become zero; source clock, local zone and explicit zero remain visible',async()=>{
 const item={...row,orderId:'ORDER-9',orderAmount:'0',timezone:'Asia/Kolkata',status:'failed',appliedAt:'2026-12-05T10:01:04',dispatchedAt:null,submittedAt:null,completedAt:'2026-12-05T10:03:04',stages:{applyToComplete:120},
  attemptId:'TRY-9',provider:'A<Pay>',providerKind:'provider',attemptSubmittedAt:null,attemptStatusAt:'2026-12-05T07:00:00Z',submitToCompleteSeconds:0,clockBasis:'master_single'};
 const {ui,calls}=fixture({request:async q=>q.operation==='summary'?report:{rows:[item],total:31,hasMore:q.offset===0}});
 await ui.command('query');await ui.command('mode','details');
 assert.match(ui.html(),/ORDER-9<\/td><td>0\.00/);assert.match(ui.html(),/10:01:04<\/td><td>—<\/td><td>—/);assert.match(ui.html(),/2分0秒/);
 await ui.command('type','attempts');assert.match(ui.html(),/12:30:00/);assert.match(ui.html(),/唯一尝试 · 主单时间/);assert.match(ui.html(),/A&lt;Pay&gt;/);
 await ui.command('next');assert.equal(calls.at(-1).offset,30);
 await ui.command('prev');assert.equal(calls.length,4);
});
test('navigation accepts exact visible AR scope and no intraday widening, respects detail grants and invalidates stale reads',async()=>{
 const {ui,calls}=fixture({can:action=>action!=='detail'});
 await ui.openScope({platformId:site.id,from:'2026-12-03T00:00:00',to:'2026-12-03T23:59:59'});
 assert.deepEqual([calls[0].country,calls[0].platformId,calls[0].dateFrom,calls[0].dateTo],['IN',site.id,'2026-12-03','2026-12-03']);
 await ui.command('mode','details');await ui.command('row','0');assert.equal(calls.length,1);assert.doesNotMatch(ui.html(),/data-value="details"/);
 await ui.openScope({platformId:site.id,from:'2026-12-03T02:00:00',to:'2026-12-03T23:59:59'});
 assert.equal(calls.length,1);assert.match(ui.html(),/请选择旧 AR 平台/);
 let resolve;const pending=fixture({request:()=>new Promise(r=>{resolve=r;})});
 const first=pending.ui.command('query');pending.ui.change('country','IN');resolve(report);await first;
 assert.doesNotMatch(pending.ui.html(),/9,007,199/);
});
test('custom half-open bands validate exact decimal boundaries and surface errors separately from empty results',async()=>{
 const {ui,calls}=fixture({request:async()=>({platforms:[],totals:[],providers:[],amountBands:[]})});
 ui.change('band','custom');ui.change('min','9007199254740993.1');ui.change('max','9007199254740993.10');await ui.command('query');
 assert.equal(calls.length,0);assert.match(ui.html(),/上限应大于下限/);
 ui.change('max','9007199254740993.11');await ui.command('query');
 assert.equal(calls[0].amountMax,'9007199254740993.11');assert.match(ui.html(),/暂无已入库的旧 AR 提现主单/);
 const failed=fixture({request:async()=>{throw Error('读取超时');}});
 await failed.ui.command('query');assert.match(failed.ui.html(),/role="alert">读取超时/);assert.doesNotMatch(failed.ui.html(),/暂无已入库/);
});
