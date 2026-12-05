const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const page='payout_attempt_failures';
const root=path.join(__dirname,'..');
const source=fs.readFileSync(path.join(root,'admin-preview/live-payout-attempts.js'),'utf8');
const periodBounds=require('./payout-attempt-period-fixture.cjs');
const active={mode:'owner',canView:true,permissions:[]};
const platform={id:'11111111-1111-4111-8111-111111111111',source:'kb',sourceName:'YASH.BET',name:'YASH.BET',scopeGroup:'IN',country:'印度',timezone:'Asia/Kolkata',currency:'INR'};
const ar={...platform,id:'22222222-2222-4222-8222-222222222222',source:'ar',sourceName:'maan',name:'MAAN.WIN'};
const runId='33333333-3333-4333-8333-333333333333';
const order={platformId:platform.id,platform:platform.name,runId,orderId:'demo-master',currency:'INR',amount:'500',attemptCount:2,failedAttempts:1};
const row={provider:'ArbPay',currency:'INR',submitted:1,success:0,failed:1,pending:0,other:0,orders:1,failedOrders:1,failureRate:1,failureShare:0.2,allFailures:5,successAmount:'0',failedAmount:null,failedAmountMissing:1,orderAmount:'500.0000',failedOrderAmount:'500.0000'};
const sample={rows:[row],providers:['ArbPay','BussPay'],currencies:['INR','USDT'],verifiedZero:false,coverage:{state:'complete',expectedDays:1,completeDays:1}};
function fixture(overrides={}){
 const {now,...config}=overrides,calls=[];
 const Clock=now?class extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return Date.parse(now);}}:Date;
 const context={window:{},Intl,Date:Clock};vm.runInNewContext(source,context);
 const options={periodBounds,catalog:()=>[platform,ar,{...ar,source:'lg',name:'HIDDEN_PLATFORM'}],authority:()=>'owner/1',active:()=>true,can:()=>true,
  request:async q=>{calls.push(q);return q.operation==='summary'?sample:q.operation==='orders'?{rows:[order],hasMore:false}:{rows:[{attemptId:'try-1',status:'failed',provider:'ArbPay',amount:null,currency:'INR',failureReason:'&retry'},{attemptId:'try-2',status:'success',provider:'BussPay',amount:null,currency:'INR',bankAccount:'PRIVATE_BANK',memberName:'PRIVATE_MEMBER'}],hasMore:false};},paint(){},catalogReady:()=>true,catalogError:()=>'',...config};
 const ui=context.window.HensemPayoutAttempts.create(options);ui.html();
 ui.change('dateFrom','2026-11-01');ui.change('dateTo','2026-11-01');return {ui,calls,options};
}
function helper(file,names){
 const prefix=fs.readFileSync(path.join(__dirname,file),'utf8').split(/\ntest\(/)[0];
 return new Function('require','__dirname',prefix+';return {'+names.join(',')+'};')(require,__dirname);
}
const displayedDate=(html,name)=>html.match(new RegExp('name="'+name+'" required value="([^"]*)"'))[1];
function expectPeriod(ui,from,to,highlight){
 const html=ui.html();assert.equal(displayedDate(html,'dateFrom'),from);assert.equal(displayedDate(html,'dateTo'),to);
 assert.deepEqual([...html.matchAll(/data-period="([^"]+)" aria-pressed="true"/g)].map(m=>m[1]),highlight?[highlight]:[]);
}
test('summary sorting switches direction locally, keeps missing values last and drills into the original row',async()=>{
 const rows=[
  {...row,provider:'A10',currency:'VND',failed:2,failedAmount:'9007199254740993.1',failedAmountMissing:0},
  {...row,provider:'Z',failed:4,failedAmount:'9007199254740993.1000000001',failedAmountMissing:0},
  {...row,provider:'A2',providerKind:'channel',failed:1,failedAmount:'9007199254740993.1000000002',failedAmountMissing:0},
  {...row,provider:'B',failed:0,failedAmount:'99999999999999999999',failedAmountMissing:1,failureRate:null},
  {...row,provider:null,currency:'VND',failed:0,failedAmount:'0',failedAmountMissing:0,failureRate:null}
 ];
 const calls=[],panel={},form={querySelector:()=>null},scroll={scrollLeft:137},details={open:true};
 const region={querySelector:q=>q==='.pa-table'?scroll:q==='details'?details:{focus(){}}};
 const host={querySelector:q=>q==='.pa-filters'?form:q==='.payout-attempts'?panel:region};
 const {ui}=fixture({request:async q=>{calls.push(q);return q.operation==='summary'?{...sample,rows}:{rows:[],hasMore:false};}});
 await ui.query();ui.mount(host);
 const indices=()=>[...ui.html().matchAll(/data-pa-action="orders" data-index="(\d+)"/g)].map(m=>Number(m[1]));
 function click(key){
  panel.onclick({target:{closest:q=>q==='[data-pa-sort]'?{dataset:{paSort:key},closest:()=>scroll}:null}});
  assert.equal(scroll.scrollLeft,137);assert.equal(details.open,true);assert.equal(calls.length,1);
 }
 const keys=[...ui.html().matchAll(/data-pa-sort="([^"]+)"/g)].map(m=>m[1]);
 assert.deepEqual(keys,['provider','currency','submitted','success','failed','pending','other','orders','failedOrders','failureRate','failureShare','successAmount','failedAmount','orderAmount','failedOrderAmount']);
 for(const key of keys){
  click(key);
  assert.deepEqual([...ui.html().matchAll(/<th scope="col" aria-sort="(ascending|descending)"><button[^>]+data-pa-sort="([^"]+)"/g)].map(m=>[m[1],m[2]]),[[['provider','currency'].includes(key)?'ascending':'descending',key]]);
 }
 click('provider');assert.deepEqual(indices(),[2,0,3,1,4]);click('provider');assert.deepEqual(indices(),[1,3,0,2,4]);
 click('failed');assert.deepEqual(indices(),[1,0,2,3,4]);click('failed');assert.deepEqual(indices(),[3,4,2,0,1]);
 click('failureRate');click('failureRate');assert.deepEqual(indices().slice(-2),[3,4]);
 click('failedAmount');assert.deepEqual(indices(),[2,1,3,0,4]);
 click('failedAmount');assert.deepEqual(indices(),[1,2,3,4,0]);
 assert.match(ui.html(),/1 \/ 5/);assert.match(ui.html(),/缺 1 笔金额/);
 assert.deepEqual(rows.map(r=>r.provider),['A10','Z','A2','B',null]);
 await ui.command('orders',indices()[1]);assert.equal(calls[1].provider,'A2');assert.equal(calls[1].providerKind,'channel');assert.equal(calls[1].currency,'INR');
 ui.command('back');assert.deepEqual(indices(),[1,2,3,4,0]);
 const failureIndices=[...ui.html().matchAll(/data-pa-action="failures" data-index="(\d+)"/g)].map(m=>Number(m[1]));
 assert.deepEqual(failureIndices,[1,2,0]);
 await ui.command('failures',failureIndices[1]);assert.equal(calls[2].operation,'failures');assert.equal(calls[2].provider,'A2');
 assert.equal(calls[2].providerKind,'channel');assert.equal(calls[2].currency,'INR');
});
test('visible shortcuts follow adjacent report calendar periods, preserve filters and wait for explicit query',async()=>{
 const {ui,calls}=fixture({now:'2028-03-01T01:00:00Z'});ui.change('country','IN');ui.change('platformId',ar.id);ui.change('currency','USDT');ui.change('unknownProvider',true);
 for(const [id,start,end] of [['today','2028-03-01','2028-03-01'],['yesterday','2028-02-29','2028-02-29'],['before','2028-02-28','2028-02-28'],['week','2028-02-24','2028-03-01'],['month','2028-03-01','2028-03-01']]){
  ui.command('period',id);expectPeriod(ui,start,end,id);
 }
 const html=ui.html();assert.match(html,/国家 \/ 地区[\s\S]*?申请结束日[\s\S]*?快捷日期[\s\S]*?今天[\s\S]*?昨日[\s\S]*?前日[\s\S]*?近1周[\s\S]*?近1个月[\s\S]*?查询[\s\S]*?刷新[\s\S]*?重置/);assert.match(html,/本月1日至今天/);
 ui.change('dateFrom','2028-02-26');expectPeriod(ui,'2028-02-26','2028-03-01',null);
 ui.change('dateFrom','2028-02-29');ui.change('dateTo','2028-02-29');expectPeriod(ui,'2028-02-29','2028-02-29','yesterday');
 assert.equal(calls.length,0);await ui.query();assert.equal(calls.length,1);
 assert.equal(calls[0].unknownProvider,true);assert.equal(calls[0].currency,'USDT');assert.equal(calls[0].platformId,ar.id);assert.equal(calls[0].dateTo,'2028-02-29');
 ui.change('dateFrom','2028-01-01');await ui.query();assert.equal(calls.length,1);assert.match(ui.html(),/31 个连续/);
});
test('selected platform or country defines the local day across New Year; mixed zones use UTC independently of catalog order',async()=>{
 const mx={...ar,id:'44444444-4444-4444-8444-444444444444',scopeGroup:'MX',country:'墨西哥',currency:'MXN',timezone:'America/Mexico_City'};
 for(const sites of [[mx,ar],[ar,mx]]){
  const {ui,calls}=fixture({now:'2027-01-01T01:00:00Z',catalog:()=>sites});
  ui.command('period','week');expectPeriod(ui,'2026-12-26','2027-01-01','week');assert.match(ui.html(),/跨时区按 UTC 选日/);
  ui.change('country','MX');expectPeriod(ui,'2026-12-25','2026-12-31','week');assert.doesNotMatch(ui.html(),/跨时区按 UTC 选日/);
  ui.command('period','month');expectPeriod(ui,'2026-12-01','2026-12-31','month');
  ui.change('country','');ui.change('platformId',ar.id);expectPeriod(ui,'2027-01-01','2027-01-01','month');
  ui.change('dateFrom','2026-12-29');ui.change('dateTo','2026-12-30');ui.change('platformId',mx.id);expectPeriod(ui,'2026-12-29','2026-12-30',null);
  assert.equal(calls.length,0);
 }
});
test('filters and provider metrics keep original denominators, unknown attempt amounts, unique parents and source precision',async()=>{
 const {ui,calls}=fixture();ui.change('country','IN');ui.change('platformId',ar.id);ui.change('provider','ArbPay');
 assert.match(ui.html(),/USDT/);assert.doesNotMatch(ui.html(),/HIDDEN_PLATFORM/);await ui.query();
 assert.equal(calls[0].provider,'ArbPay');assert.equal(calls[0].dateFrom,'2026-11-01');assert.equal(calls[0].platformId,ar.id);
 const html=ui.html();assert.match(html,/1 \/ 5/);assert.match(html,/20.00%/);assert.match(html,/100.00%/);assert.match(html,/缺 1 笔金额/);assert.match(html,/500.00<\/td>/);
 assert.match(html,/三方.*币种.*提交.*成功.*失败.*待回调.*其他.*涉及主单.*失败主单/s);
 const exact=fixture({request:async()=>({...sample,rows:[{...row,failedAmount:'12345678901234567.123400',failedAmountMissing:0}]})});await exact.ui.query();assert.match(exact.ui.html(),/12,345,678,901,234,567.1234/);
});
test('all-provider attempts on one parent, private fields excluded and returns use loaded results',async()=>{
 const {ui,calls}=fixture();ui.change('provider','ArbPay');await ui.query();await ui.command('orders',0);
 assert.match(ui.html(),/demo-master/);assert.equal(calls[1].provider,'ArbPay');await ui.command('attempts',0);
 assert.equal(calls[2].runId,runId);assert.equal(calls[2].orderId,order.orderId);assert.equal(calls[2].provider,undefined);
 assert.match(ui.html(),/ArbPay.*BussPay/s);assert.match(ui.html(),/&amp;retry/);assert.match(ui.html(),/主单提现金额 500\.00 INR/);assert.doesNotMatch(ui.html(),/PRIVATE_BANK|PRIVATE_MEMBER|单次代付金额/);
 ui.command('back');assert.match(ui.html(),/demo-master/);ui.command('back');assert.match(ui.html(),/三方统计/);assert.equal(calls.length,3);
});
test('NEWAR parent status and capture time are localized separately from the attempt status and amount',async()=>{
 const parent={...order,source:'NEWAR',timezone:'Asia/Kolkata',status:null,
  parentStateEvidence:{state:'Submitted',observedAt:'2026-12-02T04:30:00Z',afterAttemptSnapshot:false}};
 const response={source:'NEWAR',parentStateEvidence:{state:'Pass',observedAt:'2026-12-02T06:30:00Z',afterAttemptSnapshot:true},
  rows:[{attemptId:'failed-attempt',status:'failed',sourceStatus:'Rejected',currency:'INR',amount:null}],hasMore:false};
 const {ui}=fixture({request:async q=>q.operation==='summary'?sample:q.operation==='orders'?{rows:[parent],hasMore:false}:response});
 await ui.query();const summary=ui.html();assert.doesNotMatch(summary,/原提现主单状态/);
 await ui.command('orders',0);const orders=ui.html();assert.match(orders,/原提现主单状态/);assert.match(orders,/已提交（Submitted）/);assert.match(orders,/2026-12-02 10:00:00/);assert.doesNotMatch(orders,/晚于代付快照/);
 await ui.command('attempts',0);const attempts=ui.html();
 assert.match(attempts,/原提现主单状态 审核通过（Pass）/);assert.match(attempts,/2026-12-02 12:00:00<\/time> · 晚于代付快照/);
 assert.match(attempts,/<td>失败<\/td><td>Rejected<\/td>/);assert.match(attempts,/主单提现金额 500\.00 INR/);assert.doesNotMatch(attempts,/Submitted|单次代付金额/);
 ui.command('back');ui.command('back');assert.equal(ui.html(),summary);
});
test('unverified parent state stays unverified in lists and drilldowns, including after an earlier match',async()=>{
 let verified=true;
 const parent={...order,source:'NEWAR',timezone:'Asia/Kolkata',status:null};
 const evidence={state:'Reject',observedAt:'2026-12-02T03:00:00Z',afterAttemptSnapshot:false};
 const {ui}=fixture({request:async q=>{
  if(q.operation==='summary')return sample;
  if(q.operation==='orders')return {rows:[{...parent,parentStateEvidence:verified?evidence:null}],hasMore:false};
  return {source:'NEWAR',parentStateEvidence:null,rows:[{attemptId:'pending',status:'pending'}],hasMore:false};
 }});
 await ui.query();await ui.command('orders',0);assert.match(ui.html(),/已驳回（Reject）/);
 await ui.command('attempts',0);assert.match(ui.html(),/原提现主单状态 未核实/);assert.match(ui.html(),/待回调/);assert.doesNotMatch(ui.html(),/Reject|采集时间（当地）/);
 ui.command('back');ui.command('back');verified=false;await ui.command('orders',0);
 assert.match(ui.html(),/<td>未核实<\/td>/);assert.doesNotMatch(ui.html(),/采集时间（当地）/);
});
test('same-name source channels and verified providers keep separate rows, exact drilldowns and independent attempt fields',async()=>{
 const calls=[];
 const data={...sample,rows:[{...row,providerKind:'channel'},{...row,providerKind:'provider'}]};
 const {ui}=fixture({request:async q=>{
  calls.push(q);if(q.operation==='summary')return data;
  if(q.operation==='orders')return {rows:[{...order,orderId:'master-'+q.providerKind}],hasMore:false};
  return {rows:[{attemptId:'raw-attempt',provider:null,channel:'ArbPay'}],hasMore:false};
 }});
 ui.change('provider','ArbPay');await ui.query();const table=ui.html().match(/<tbody>([\s\S]*?)<\/tbody>/)[1];
 assert.equal(calls[0].providerKind,undefined);assert.match(table,/<td>源站通道 · ArbPay<\/td>/);assert.match(table,/<td>ArbPay<\/td>/);
 await ui.command('orders',0);assert.equal(calls[1].providerKind,'channel');assert.equal(calls[1].provider,'ArbPay');assert.match(ui.html(),/master-channel/);
 await ui.command('attempts',0);assert.equal(calls[2].providerKind,undefined);assert.equal(calls[2].provider,undefined);assert.match(ui.html(),/<td>raw-attempt<\/td><td>—<\/td><td>ArbPay<\/td>/);
 ui.command('back');ui.command('back');await ui.command('orders',1);assert.equal(calls[3].providerKind,'provider');assert.match(ui.html(),/master-provider/);
});
test('idle, in-flight, failed, retry and edited filters always leave feedback in the results region',async()=>{
 let resolve,reject,reads=0;
 const {ui}=fixture({request:()=>{reads++;return new Promise((ok,fail)=>{resolve=ok;reject=fail});}});
 assert.match(ui.html(),/点击「查询」/);
 const pending=ui.query();assert.match(ui.html(),/正在查询代付明细/);assert.doesNotMatch(ui.html(),/点击「查询」|0\.00%/);
 reject(Error('连接超时'));await pending;
 assert.match(ui.html(),/role="alert">查询失败（连接超时）/);assert.match(ui.html(),/data-pa-action="retry"/);
 const retry=ui.command('retry');assert.match(ui.html(),/正在查询代付明细/);resolve(sample);await retry;
 assert.match(ui.html(),/ArbPay/);assert.equal(reads,2);
 const results={},form={querySelector:()=>({}),querySelectorAll:()=>[]};
 const host={querySelector:selector=>({'.pa-filters':form,'.pa-results':results,'.payout-attempts':{}})[selector]};
 ui.mount(host);form.oninput({target:{name:'provider',value:'Other'}});
 assert.match(results.innerHTML,/点击「查询」/);assert.doesNotMatch(results.innerHTML,/ArbPay|0\.00%/);
});
test('catalog loading, denied access and missing platform scope are distinguishable from no collection',async()=>{
 let ready=false,problem='',retries=0;
 const {ui,calls}=fixture({catalogReady:()=>ready,catalogError:()=>problem,retryCatalog:()=>retries++});
 assert.match(ui.html(),/正在读取平台目录/);await ui.query();assert.equal(calls.length,0);
 problem='unavailable';assert.match(ui.html(),/平台目录读取失败/);ui.command('catalog');assert.equal(retries,1);
 problem='';ready=true;assert.match(ui.html(),/点击「查询」/);
 const denied=fixture({can:()=>false});assert.match(denied.ui.html(),/没有此页面的查看权限/);assert.doesNotMatch(denied.ui.html(),/pa-filters/);
 const view=fixture({can:action=>action==='view'});assert.match(view.ui.html(),/仅有页面查看权限/);await view.ui.query();assert.equal(view.calls.length,0);
 const empty=fixture({request:async()=>({...sample,rows:[],coverage:{state:'uncollected',completeDays:0,expectedDays:0}})});
 await empty.ui.query();assert.match(empty.ui.html(),/没有可查询的平台或币种/);assert.doesNotMatch(empty.ui.html(),/未采集|0 \/ 0|0\.00%/);
});
test('verified zero, uncollected, partial, new revision, filtered no match and omitted metadata remain distinct',async()=>{
 for(const [state,zero,revisingDays,label] of [['uncollected',false,0,'暂无已核实的代付明细，暂无法计算失败率'],['partial',false,0,'已采集部分'],['complete',true,0,'已核验，代付尝试为 0 笔'],['complete',false,0,'当前筛选无匹配'],['complete',false,1,'展示上次核验结果']]){
  const {ui}=fixture({request:async()=>({...sample,rows:[],verifiedZero:zero,coverage:{state,revisingDays,expectedDays:1,completeDays:state==='complete'?1:0}})});await ui.query();assert.match(ui.html(),new RegExp(label));if(!zero)assert.doesNotMatch(ui.html(),/代付尝试为 0 笔/);
 }
 const {ui}=fixture({request:async()=>({rows:[]})});await ui.query();assert.match(ui.html(),/覆盖状态不完整/);assert.doesNotMatch(ui.html(),/代付尝试为 0 笔/);
});
test('retained partial revisions keep their counts and both drilldowns without marking the earlier data verified',async()=>{
 const data={...sample,coverage:{state:'partial',expectedDays:1,observedDays:1,completeDays:0,revisingDays:0,partialRevisingDays:1,receivingDays:0}};
 const {ui}=fixture({request:async q=>q.operation==='summary'?data:q.operation==='orders'?{rows:[order],hasMore:false}:{rows:[{attemptId:'retained-attempt',provider:'ArbPay'}],hasMore:false}});
 await ui.query();assert.match(ui.html(),/1 个正在增补，展示已有部分数据/);assert.match(ui.html(),/ArbPay/);assert.doesNotMatch(ui.html(),/展示上次核验结果/);
 await ui.command('orders',0);assert.match(ui.html(),/demo-master/);await ui.command('attempts',0);assert.match(ui.html(),/retained-attempt/);
 ui.command('back');ui.command('back');assert.match(ui.html(),/展示已有部分数据/);
});
test('in-flight first captures and mixed revisions describe exactly which earlier data is on screen',async()=>{
 const read=async c=>{const {ui}=fixture({request:async()=>({...sample,rows:[],coverage:{state:'partial',...c}})});await ui.query();return ui.html();};
 const receiving=await read({expectedDays:1,observedDays:0,completeDays:0,revisingDays:0,partialRevisingDays:0,receivingDays:1});
 assert.match(receiving,/首批数据接收中，汇总尚未生成/);assert.doesNotMatch(receiving,/尚无采集记录|0 笔|暂无匹配|查看主订单/);
 const partial=await read({expectedDays:1,observedDays:1,completeDays:0,revisingDays:0,partialRevisingDays:1,receivingDays:0});
 assert.match(partial,/已采集部分暂无匹配/);assert.doesNotMatch(partial,/上次核验结果/);assert.match(partial,/查看主订单/);
 const legacy=await read({expectedDays:1,observedDays:1,completeDays:0,revisingDays:1});
 assert.match(legacy,/展示当前可用数据/);assert.doesNotMatch(legacy,/上次核验/);
 const mixed=await read({expectedDays:4,observedDays:3,completeDays:1,revisingDays:1,partialRevisingDays:2,receivingDays:1});
 assert.match(mixed,/1 个正在修订，展示上次核验结果/);assert.match(mixed,/2 个正在增补，展示已有部分数据/);assert.match(mixed,/1 个正在接收首批数据/);
 assert.match(mixed,/已采集部分暂无匹配/);assert.doesNotMatch(mixed,/上次核验结果中暂无匹配/);
});
test('an authority or scope change removes details and suppresses late responses',async()=>{
 let auth='scope1',done,detail=true;const {ui}=fixture({authority:()=>auth,can:action=>action!=='detail'||detail,request:()=>new Promise(resolve=>done=resolve)});
 const pending=ui.query();auth='scope2';done(sample);await pending;assert.doesNotMatch(ui.html(),/三方统计|500.00/);
 const next=ui.query();done(sample);await next;detail=false;assert.doesNotMatch(ui.html(),/查看订单|查看主订单/);assert.equal(ui.command('orders',0),undefined);
});
test('authenticated page route remains in the provider group, fetches the catalog once, and restores the tab without rereading data',async()=>{
 const {harness,settle}=helper('admin-navigation-performance.test.cjs',['harness','settle']);
 let controller;const h=harness({initialPage:page,roleAccess:active,roleAllowed:()=>true,extraModules:['live-payout-attempts.js'],
  beforeLive(ctx){const create=ctx.HensemPayoutAttempts.create;ctx.HensemPayoutAttempts.create=opts=>(controller=create(opts));},
  handler:q=>q.action==='catalog'?{platforms:[platform]}:sample});await settle();
 assert.equal(h.c.state.page,page);const group=h.c.navGroupsV3.find(x=>x[3].includes('providers'));assert.equal(group[3][group[3].indexOf('provider_payout')+1],page);
 assert.match(h.html(),/申请起始日/);assert.deepEqual(h.calls.map(q=>q.action),['catalog']);
 await controller.query();h.c.setPage('overview');h.c.setPage(page);await settle();assert.equal(h.calls.filter(q=>q.action==='payoutAttempts').length,1);assert.match(h.html(),/三方统计/);
 const denied=harness({initialPage:page,roleAccess:{mode:'legacy',canView:true,permissions:[]},roleAllowed:()=>true,extraModules:['live-payout-attempts.js']});await settle();assert(!denied.c.pages.some(p=>p[0]===page));assert.notEqual(denied.c.state.page,page);
});
test('host routes only the dedicated authenticated page to the fixed dedicated read RPC, with detail privilege',async()=>{
 const {load,bridge,session}=helper('admin-live-bridge.test.cjs',['load','bridge','session']);
 const h=load(),q={action:'payoutAttempts',operation:'summary',dateFrom:'2026-11-01',dateTo:'2026-11-01'};
 for(const assigned of [true,false])await h.api.adminLiveRequest(session,q,undefined,{assigned,page});
 assert(h.calls.every(c=>c.url.endsWith('/rpc/dashboard_payout_attempt_failures')));assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_page:page,p_request:{operation:'summary',dateFrom:q.dateFrom,dateTo:q.dateTo}});
 await assert.rejects(h.api.adminLiveRequest(session,q,undefined,{assigned:false,page:'overview'}),/页面无效/);
 const channelOrder={...q,operation:'orders',provider:'ArbPay',providerKind:'channel'};
 await h.api.adminLiveRequest(session,channelOrder,undefined,{assigned:true,page});assert.equal(JSON.parse(h.calls.at(-1).init.body).p_request.providerKind,'channel');
 for(const bad of [{token:'no'}, {dateTo:'2026-12-02'}, {dateTo:'2026-11-31'}, {unknownProvider:true,provider:'ArbPay'}, {providerKind:'invalid'}, {providerKind:'unknown',provider:'ArbPay'}, {providerKind:'channel',unknownProvider:true}, {operation:'attempts',orderId:'order',runId:'invalid'}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...bad}));
 const waiting=load(),handler=bridge(waiting,{roleAccess:()=>({mode:'assigned',canView:true,permissions:[page+'.view',page+'.query']})});
 const ev=handler.event('missing_detail',channelOrder);ev.data.page=page;waiting.send(ev);await new Promise(resolve=>setImmediate(resolve));assert.equal(waiting.calls.length,0);assert.match(handler.replies[0].data.error,/权限/);handler.cleanup();
});

test('mounted query buttons and Enter work without native form submission and issue one read per action',async()=>{
 const calls=[],queryButton={},refresh={dataset:{paAction:'refresh'}},reset={dataset:{paAction:'reset'}};
 const panel={},form={
  querySelector:selector=>selector==='[data-pa-query]'?queryButton:selector==='[data-pa-action="refresh"]'?refresh:null,
  reportValidity:()=>true
 };
 const host={querySelector:selector=>selector==='.pa-filters'?form:selector==='.payout-attempts'?panel:null};
 let resolve;
 const {ui}=fixture({now:'2026-12-04T03:30:00Z',paint:()=>ui.mount(host),request:q=>{
  calls.push(q);return new Promise(ok=>{resolve=ok;});
 }});
 const finish=async()=>{resolve(sample);await new Promise(ok=>setImmediate(ok));};
 function click(button){
  button.onclick?.();
  panel.onclick({target:{closest:selector=>selector==='[data-pa-action]'&&button.dataset?.paAction?button:null}});
 }
 function enter(overrides={}){
  const event={key:'Enter',target:{tagName:'INPUT',type:'text'},defaultPrevented:false,
   preventDefault(){this.defaultPrevented=true;},...overrides};
  form.onkeydown(event);return event.defaultPrevented;
 }
 ui.mount(host);
 assert.match(host.innerHTML,/<button type="button" data-pa-query/);
 assert.equal(typeof queryButton.onclick,'function');
 click(refresh);assert.equal(calls.length,0);
 form.reportValidity=()=>false;click(queryButton);assert.equal(calls.length,0);form.reportValidity=()=>true;

 // Deliver only DOM click/keydown handlers, as in the dashboard iframe with no allow-forms.
 click(queryButton);assert.equal(calls.length,1);assert.match(host.innerHTML,/正在查询/);
 click(queryButton);enter();assert.equal(calls.length,1);
 await finish();assert.match(host.innerHTML,/三方统计/);
 for(const guard of [{isComposing:true},{keyCode:229},{repeat:true},{ctrlKey:true},{altKey:true},{metaKey:true},{shiftKey:true},
  {key:'Escape'},{target:{tagName:'SELECT',type:'select-one'}},{defaultPrevented:true}]){
  const before=calls.length;enter(guard);assert.equal(calls.length,before,JSON.stringify(guard));
 }
 assert.equal(enter({target:{tagName:'INPUT',type:'date'}}),true);
 assert.equal(calls.length,2);await finish();
 click(refresh);assert.equal(calls.length,3);assert.deepEqual(calls[2],calls[1]);await finish();
 click(reset);assert.equal(calls.length,3);assert.match(host.innerHTML,/点击「查询」/);
 assert.equal(displayedDate(host.innerHTML,'dateFrom'),'2026-12-04');
 click(refresh);assert.equal(calls.length,3);
});

test('failure count opens individual failures and reasons under the exact group; order history returns to the same page',async()=>{
 const reads=[];let detailAllowed=true,failNext=false;
 const failedRow={...row,provider:'Arb-UPI',providerKind:'channel',submitted:23394,failed:790};
 const zero={...row,provider:'No failures',failed:0};
 const record={...order,platformId:platform.id,platform:'YASH.BET',source:'KB',orderId:'WD-500',runId:'v1',orderFailedAttempts:2,sourceStatus:'Rejected',status:'failed',timezone:'Asia/Kolkata',amount:null};
 const {ui}=fixture({can:action=>action!=='detail'||detailAllowed,request:async q=>{
  reads.push(q);
  if(q.operation==='summary')return {...sample,rows:[failedRow,zero]};
  if(q.operation==='attempts')return {rows:[{attemptId:'first',status:'failed',failureReason:'拒绝'},{attemptId:'later',provider:'Another provider',status:'success'}],hasMore:false};
  if(q.offset&&failNext){failNext=false;throw Error('暂时不可用');}
  return {total:790,failedOrders:775,withReason:518,rows:[{...record,subOrderNo:q.offset?'second-page':'first-page',failureReason:'拒绝 <code>'},{...record,subOrderNo:'retry-2',failureReason:null}],hasMore:q.offset===0};
 }});
 ui.change('country','IN');await ui.query();
 const summary=ui.html();assert.match(summary,/查看失败记录：源站通道 · Arb-UPI · INR · 790 次/);
 assert.equal((summary.match(/data-pa-action="failures"/g)||[]).length,1);
 assert.equal(ui.command('failures',1),undefined);assert.equal(reads.length,1);
 await ui.command('failures',0);
 const first=ui.html();assert.match(first,/失败 790 次 · 涉及 775 张主单 · 已记录逐次失败说明 518 次/);
 assert.match(first,/拒绝 &lt;code&gt;/);assert.match(first,/未采集到原因/);assert.match(first,/first-page/);
 assert.deepEqual([reads[1].operation,reads[1].country,reads[1].provider,reads[1].providerKind,reads[1].currency],['failures','IN','Arb-UPI','channel','INR']);
 failNext=true;await ui.command('next');assert.match(ui.html(),/暂时不可用/);
 await ui.command('retry');assert.equal(reads.at(-1).offset,30);assert.match(ui.html(),/second-page/);
 await ui.command('attempts',0);
 const attemptRequest=reads.at(-1);assert.equal(attemptRequest.orderId,'WD-500');assert.equal(attemptRequest.provider,undefined);assert.equal(attemptRequest.providerKind,undefined);
 assert.match(ui.html(),/Another provider/);assert.match(ui.html(),/返回失败记录/);
 const readCount=reads.length;ui.command('back');assert.match(ui.html(),/second-page/);ui.command('back');assert.equal(ui.html(),summary);assert.equal(reads.length,readCount);
 detailAllowed=false;assert.doesNotMatch(ui.html(),/data-pa-action="failures"/);ui.command('failures',0);assert.equal(reads.length,readCount);
});

test('late failure detail cannot populate another group after a change of scope',async()=>{
 let resolve;
 const {ui}=fixture({request:q=>q.operation==='summary'?Promise.resolve(sample):new Promise(ok=>{resolve=ok;})});
 await ui.query();const loading=ui.command('failures',0);assert.match(ui.html(),/正在读取失败记录/);
 ui.change('provider','Changed');
 resolve({rows:[{orderId:'previous-private-order'}],hasMore:false,total:1,failedOrders:1,withReason:0});
 await loading;assert.doesNotMatch(ui.html(),/previous-private-order|正在读取失败记录/);
});

test('verified provider detail stays on its failed attempt and the parent note stays in that order’s history',async()=>{
 const reads=[];
 const detailMessage='artificial cancel',note='没有可用出款通道';
 const target={...order,orderId:'TARGET',source:'NEWAR',platform:'MAANWIN',provider:'ArbPay',
  attemptId:'target-attempt',subOrderNo:'target-sub',status:'failed',sourceStatus:'失败',orderFailedAttempts:2,
  providerDetailMessage:detailMessage,bankAccount:'PRIVATE_BANK',memberName:'PRIVATE_MEMBER'};
 const sibling={...target,attemptId:'sibling-attempt',subOrderNo:'sibling-sub',providerDetailMessage:null,failureReason:null};
 const other={...sibling,orderId:'OTHER',attemptId:'other-attempt',subOrderNo:'other-sub',failureReason:null,orderFailedAttempts:1};
 const group={...row,submitted:4,success:1,failed:3,orders:2,failedOrders:2,allFailures:6,failureShare:.5,failureRate:.75};
 const {ui}=fixture({request:async q=>{
  reads.push(q);
  if(q.operation==='summary')return {...sample,rows:[group]};
  if(q.operation==='failures')return {total:3,failedOrders:2,withReason:0,rows:[target,sibling,other],hasMore:false};
  if(q.operation==='attempts'&&q.orderId==='TARGET')return {source:'NEWAR',parentBackendNote:note,
   rows:[target,sibling,{attemptId:'paid-attempt',provider:'OtherPay',status:'success'}],hasMore:false};
  return {source:'NEWAR',rows:[other],hasMore:false};
 }});
 const evidence=/人工取消|artificial cancel|第三方详情消息|主单后台备注|没有可用出款通道/;
 const rowFor=(html,key)=>Array.from(html.matchAll(/<tr>([\s\S]*?)<\/tr>/g),m=>m[1]).find(r=>r.includes(key));
 ui.change('country','IN');ui.change('provider','ArbPay');await ui.query();
 const summary=ui.html();assert.match(summary,/3 \/ 6/);assert.match(summary,/50.00%/);assert.doesNotMatch(summary,evidence);
 await ui.command('failures',0);
 const failed=ui.html();
 assert.match(failed,/汇总提交 4 次 · 失败 3 次 · 涉及 2 张主单 · 已记录逐次失败说明 0 次/);
 assert.match(rowFor(failed,'target-sub'),/第三方详情消息：人工取消（artificial cancel）/);
 assert.doesNotMatch(rowFor(failed,'target-sub'),/未采集到原因/);
 assert.doesNotMatch(rowFor(failed,'sibling-sub'),evidence);
 assert.doesNotMatch(rowFor(failed,'other-sub'),evidence);assert.doesNotMatch(failed,/主单后台备注|PRIVATE_/);
 await ui.command('attempts',0);
 const history=ui.html(),header=history.match(/<header>([\s\S]*?)<\/header>/)[1];
 assert.match(header,/主单后台备注（节选）：没有可用出款通道/);
 assert.equal(history.split(note).length-1,1);
 assert.match(rowFor(history,'target-attempt'),/第三方详情消息：人工取消（artificial cancel）/);
 assert.doesNotMatch(rowFor(history,'sibling-attempt'),evidence);assert.doesNotMatch(rowFor(history,'paid-attempt'),evidence);
 assert.doesNotMatch(history,/PRIVATE_|回调失败/);
 ui.command('back');assert.equal(ui.html(),failed);
 await ui.command('attempts',2);assert.doesNotMatch(ui.html(),evidence);
 ui.command('back');ui.command('back');assert.equal(ui.html(),summary);
 assert.equal(reads.length,4);
 assert.deepEqual([reads[1].provider,reads[1].country,reads[1].currency],['ArbPay','IN','INR']);
 assert.deepEqual(reads.slice(2).map(q=>[q.orderId,q.provider]),[['TARGET',undefined],['OTHER',undefined]]);
});

test('stored failure reason and escaped provider message share a cell; an empty excerpt adds no label',async()=>{
 const attempt={...order,attemptId:'failed-1',status:'failed',failureReason:'TIMEOUT',providerDetailMessage:'detail <retry>'};
 const {ui}=fixture({request:async q=>q.operation==='summary'?sample
  :q.operation==='failures'?{rows:[attempt],total:1,failedOrders:1,withReason:1,hasMore:false}
  :{rows:[attempt],source:'NEWAR',parentBackendNote:'  ',hasMore:false}});
 const sameCell=/<td><span[^>]+>超时<\/span><br><span[^>]+>第三方详情消息：detail &lt;retry&gt;<\/span><\/td>/;
 await ui.query();await ui.command('failures',0);assert.match(ui.html(),sameCell);
 await ui.command('attempts',0);assert.match(ui.html(),sameCell);assert.doesNotMatch(ui.html(),/主单后台备注|<retry>/);
});

test('failure pages and histories distinguish the selected parent amount from optional per-attempt amounts including zero',async()=>{
 const base={...order,source:'AR',orderId:'first',orderAmount:'12345678901234567.012300',amount:null};
 const missing={...base,orderId:'older',orderAmount:undefined,amount:7,currency:undefined};
 const zero={...base,orderId:'zero',orderAmount:0,amount:0};
 const trace=[{attemptId:'paid',amount:'25.67',currency:'INR',status:'success'},
  {attemptId:'uncharged',amount:0,currency:'INR',status:'failed'},{attemptId:'unknown',amount:null,currency:'INR',status:'failed'}];
 const {ui}=fixture({request:async q=>{
  if(q.operation==='summary')return sample;
  if(q.operation==='failures')return {rows:q.offset===60?[zero]:q.offset?[base]:[base,missing,zero],total:61,failedOrders:61,withReason:0,hasMore:q.offset<60};
  return {rows:q.orderId==='first'&&!q.offset?trace:[{attemptId:'single-attempt',status:'failed',amount:q.orderId==='zero'?0:null}],hasMore:q.orderId==='first'&&!q.offset};
 }});
 const tableRow=(html,content)=>Array.from(html.matchAll(/<tr>([\s\S]*?)<\/tr>/g),m=>m[1]).find(r=>r.includes(content));
 const header=html=>html.match(/<header>([\s\S]*?)<\/header>/)[1];
 await ui.query();await ui.command('failures',0);const list=ui.html();
 assert.match(list,/<th scope="col">主订单号<\/th><th scope="col">主单提现金额<\/th>/);
 assert.match(list,/<th scope="col">单次代付金额<\/th>/);
 assert.match(tableRow(list,'主单 first'),/12,345,678,901,234,567\.0123 INR/);
 assert.match(tableRow(list,'主单 older'),/未提供<\/span> INR/);assert.match(tableRow(list,'主单 older'),/7\.00 INR/);
 assert.equal((tableRow(list,'主单 zero').match(/>0\.00 INR</g)||[]).length,2);
 await ui.command('attempts',1);let history=ui.html();
 assert.match(header(history),/主单提现金额 .*未提供<\/span> INR/);assert.doesNotMatch(history,/7\.00|单次代付金额/);
 ui.command('back');await ui.command('attempts',2);
 assert.match(header(ui.html()),/主单提现金额 0\.00 INR/);assert.match(ui.html(),/<th scope="col">单次代付金额<\/th>/);
 ui.command('back');await ui.command('attempts',0);history=ui.html();
 assert.match(header(history),/12,345,678,901,234,567\.0123 INR/);assert.equal(history.split('12,345,678,901,234,567.0123').length-1,1);
 assert.match(history,/<th scope="col">单次代付金额<\/th>/);
 assert.match(tableRow(history,'uncharged'),/<td>0\.00<\/td>/);assert.match(tableRow(history,'unknown'),/未提供/);
 await ui.command('next');assert.doesNotMatch(ui.html(),/单次代付金额/);assert.match(header(ui.html()),/12,345,678,901,234,567\.0123 INR/);
 ui.command('back');assert.equal(ui.html(),list);await ui.command('next');
 assert.match(ui.html(),/主单提现金额/);assert.doesNotMatch(ui.html(),/单次代付金额/);
 await ui.command('next');assert.match(ui.html(),/<th scope="col">单次代付金额<\/th>/);
});

test('old AR exposes a callback note only for the exact recorded note and retains its independent third-party number',async()=>{
 const literal='三方回调出款失败';
 const verified={...order,source:'AR',attemptId:'recorded',subOrderNo:'sub-1',thirdPartyOrderNo:'AR-CALLBACK-123',status:'failed',failureReason:literal};
 const ordinary={...verified,attemptId:'ordinary',subOrderNo:'sub-2',thirdPartyOrderNo:'AR-CALLBACK-234',sourceStatus:literal,failureReason:null};
 const otherSource={...verified,attemptId:'other-source',subOrderNo:'sub-3',source:'NEWAR',providerDetailMessage:'artificial cancel'};
 const {ui}=fixture({request:async q=>q.operation==='summary'?sample:q.operation==='failures'
  ?{rows:[verified,ordinary,otherSource],total:3,failedOrders:1,withReason:2,hasMore:false}
  :{source:'AR',rows:[{...verified,source:undefined},ordinary],hasMore:false}});
 await ui.query();await ui.command('failures',0);
 let html=ui.html();assert.equal(html.split('回调备注：'+literal).length-1,1);
 assert.match(html,/<th scope="col">三方订单号<\/th>/);assert.match(html,/<td>AR-CALLBACK-123<\/td>/);assert.match(html,/第三方详情消息：人工取消（artificial cancel）/);
 assert.doesNotMatch(html,/回调传输故障/);
 await ui.command('attempts',0);html=ui.html();assert.equal(html.split('回调备注：'+literal).length-1,1);
 assert.match(html,/<td>AR-CALLBACK-123<\/td>/);
});
