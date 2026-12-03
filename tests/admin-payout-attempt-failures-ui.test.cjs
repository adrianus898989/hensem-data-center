const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const page='payout_attempt_failures';
const root=path.join(__dirname,'..');
const source=fs.readFileSync(path.join(root,'admin-preview/live-payout-attempts.js'),'utf8');
const active={mode:'owner',canView:true,permissions:[]};
const platform={id:'11111111-1111-4111-8111-111111111111',source:'kb',sourceName:'YASH.BET',name:'YASH.BET',scopeGroup:'IN',country:'印度',timezone:'Asia/Kolkata',currency:'INR'};
const ar={...platform,id:'22222222-2222-4222-8222-222222222222',source:'ar',sourceName:'maan',name:'MAAN.WIN'};
const runId='33333333-3333-4333-8333-333333333333';
const order={platformId:platform.id,platform:platform.name,runId,orderId:'demo-master',currency:'INR',amount:'500',attemptCount:2,failedAttempts:1};
const row={provider:'ArbPay',currency:'INR',submitted:1,success:0,failed:1,pending:0,other:0,orders:1,failedOrders:1,failureRate:1,failureShare:0.2,allFailures:5,successAmount:'0',failedAmount:null,failedAmountMissing:1,orderAmount:'500.0000',failedOrderAmount:'500.0000'};
const sample={rows:[row],providers:['ArbPay','BussPay'],currencies:['INR','USDT'],verifiedZero:false,coverage:{state:'complete',expectedDays:1,completeDays:1}};
function fixture(overrides={}){
 const calls=[],context={window:{},Intl,Date};vm.runInNewContext(source,context);
 const options={catalog:()=>[platform,ar,{...ar,source:'lg',name:'HIDDEN_PLATFORM'}],authority:()=>'owner/1',active:()=>true,can:()=>true,
  request:async q=>{calls.push(q);return q.operation==='summary'?sample:q.operation==='orders'?{rows:[order],hasMore:false}:{rows:[{attemptId:'try-1',status:'failed',provider:'ArbPay',amount:null,currency:'INR',failureReason:'&retry'},{attemptId:'try-2',status:'success',provider:'BussPay',amount:null,currency:'INR',bankAccount:'PRIVATE_BANK',memberName:'PRIVATE_MEMBER'}],hasMore:false};},paint(){},catalogReady:()=>true,catalogError:()=>'',...overrides};
 const ui=context.window.HensemPayoutAttempts.create(options);ui.html();
 ui.change('dateFrom','2026-11-01');ui.change('dateTo','2026-11-01');return {ui,calls,options};
}
function helper(file,names){
 const prefix=fs.readFileSync(path.join(__dirname,file),'utf8').split(/\ntest\(/)[0];
 return new Function('require','__dirname',prefix+';return {'+names.join(',')+'};')(require,__dirname);
}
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
 assert.match(ui.html(),/ArbPay.*BussPay/s);assert.match(ui.html(),/&amp;retry/);assert.doesNotMatch(ui.html(),/PRIVATE_BANK|PRIVATE_MEMBER|500.00/);
 ui.command('back');assert.match(ui.html(),/demo-master/);ui.command('back');assert.match(ui.html(),/三方统计/);assert.equal(calls.length,3);
});
test('verified zero, uncollected, partial, new revision, filtered no match and omitted metadata remain distinct',async()=>{
 for(const [state,zero,revisingDays,label] of [['uncollected',false,0,'尚无采集记录'],['partial',false,0,'已采集部分'],['complete',true,0,'已核验，代付尝试为 0 笔'],['complete',false,0,'当前筛选无匹配'],['complete',false,1,'展示上次核验结果']]){
  const {ui}=fixture({request:async()=>({...sample,rows:[],verifiedZero:zero,coverage:{state,revisingDays,expectedDays:1,completeDays:state==='complete'?1:0}})});await ui.query();assert.match(ui.html(),new RegExp(label));if(!zero)assert.doesNotMatch(ui.html(),/代付尝试为 0 笔/);
 }
 const {ui}=fixture({request:async()=>({rows:[]})});await ui.query();assert.match(ui.html(),/覆盖状态不完整/);assert.doesNotMatch(ui.html(),/代付尝试为 0 笔/);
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
 for(const bad of [{token:'no'}, {dateTo:'2026-12-02'}, {dateTo:'2026-11-31'}, {unknownProvider:true,provider:'ArbPay'}, {operation:'attempts',orderId:'order',runId:'invalid'}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...bad}));
 const waiting=load(),handler=bridge(waiting,{roleAccess:()=>({mode:'assigned',canView:true,permissions:[page+'.view',page+'.query']})});
 const ev=handler.event('missing_detail',{...q,operation:'orders'});ev.data.page=page;waiting.send(ev);await new Promise(resolve=>setImmediate(resolve));assert.equal(waiting.calls.length,0);assert.match(handler.replies[0].data.error,/权限/);handler.cleanup();
});
