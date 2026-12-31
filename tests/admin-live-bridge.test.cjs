// Offline bridge regression tests. No production API, session or order data is used.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('typescript');
const filename = path.resolve(__dirname, '../src/lib/adminLiveBridge.ts');
const sourceText = fs.readFileSync(filename, 'utf8');
const {DashboardHttpError}=require('./load-typescript.cjs').loadTs(path.resolve(__dirname,'../src/lib/dashboardAuthClient.ts'));
const compiled = ts.transpileModule(sourceText, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const session = { user: { id: 'offline-user' }, access_token: 'offline-old-token', refresh_token: 'offline-refresh' };
const query = { action: 'query', platformId: '11111111-1111-4111-8111-111111111111', startAt: '2026-09-22T00:00:00Z', endAt: '2026-09-23T00:00:00Z', limit: 20, offset: 0 };
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject;const promise = new Promise((a,b) => {resolve=a;reject=b;});return { promise,resolve,reject }; };
function load(options = {}) {
  const module = { exports: {} }, calls = [], listeners = new Set(), timers = new Map(); let timerId=0;
  let now=options.now??Date.now();class ClockDate extends Date {static now(){return now;}}
  const target = { location:{origin:'https://dashboard.invalid'}, addEventListener: (name,fn) => {assert.equal(name,'message');listeners.add(fn);}, removeEventListener: (name,fn) => listeners.delete(fn) };
  const authCalls = [];
  const runtime=options.target===undefined?compiled:ts.transpileModule(sourceText,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:options.target,downlevelIteration:true}}).outputText;
  vm.runInNewContext(runtime, { module,exports:module.exports,URL,AbortController,Date:ClockDate,window:target,
    process: { env: { NEXT_PUBLIC_SUPABASE_URL: options.base || 'https://offline.invalid', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'offline-public-key' } },
    require: name => {
      if(['./adminConfigurationRequest','./adminWorkorderRecordsRequest','./depositStatisticsRequest','./portalOperationLogsRequest'].includes(name)) {
        const helper={exports:{}};
        vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/lib/'+name.slice(2)+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:helper,exports:helper.exports});
        return helper.exports;
      }
      assert.equal(name,'./dashboardAuthClient');return { DashboardHttpError, ensureDashboardSession: async current => {authCalls.push(current);return options.ensure ? options.ensure(current) : {...current,access_token:'offline-fresh-token'};} };
    },
    fetch: async (url,init) => {calls.push({url,init});return options.fetch ? options.fetch(url,init) : {ok:true,json:async()=>({rows:[],total:0})};},
    setTimeout:(callback,ms) => {const id=++timerId;timers.set(id,{callback,ms});return id;},clearTimeout:id=>timers.delete(id)
  }, {filename});
  return {api:module.exports,calls,authCalls,listeners,timers,target,now:()=>now,advance:ms=>now+=ms,send:event=>[...listeners].forEach(fn=>fn(event))};
}
function bridge(h, options={}) {
  const replies = [], child = {postMessage:(data,origin)=>replies.push({data,origin})};let currentSource=child,currentChannel='offline-channel';
  const cleanup=h.api.installAdminLiveBridge({source:()=>currentSource,channel:()=>currentChannel,session,target:h.target,...options});
  const event=(id='request_1',request=query)=>({source:child,origin:'null',data:{type:h.api.LIVE_REQUEST,id,channel:currentChannel,request}});
  return {replies,child,event,cleanup,replaceSource:value=>currentSource=value,replaceChannel:value=>currentChannel=value};
}

test('payout failure rows use a scoped detail read with bounded paging',async()=>{
  const page='payout_attempt_failures',q={action:'payoutAttempts',operation:'failures',dateFrom:'2026-12-03',
    dateTo:'2026-12-03',country:'IN',currency:'INR',provider:'Arb-UPI',providerKind:'provider',limit:30,offset:60};
  const h=load();
  await h.api.adminLiveRequest(session,q,undefined,{assigned:true,page});
  assert(h.calls[0].url.endsWith('/rpc/dashboard_payout_attempt_failures'));
  const {action,...params}=q;
  assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_page:page,p_request:params});
  for(const fields of [{limit:101},{offset:-1},{runId:query.platformId},{catalog:{platforms:[]}}])
    assert.throws(()=>h.api.validateAdminLiveRequest({...q,...fields}));
  const ui=load(),handler=bridge(ui,{roleAccess:()=>({mode:'assigned',canView:true,permissions:[page+'.view',page+'.query']})});
  const event=handler.event('missing_failure_detail',q);event.data.page=page;ui.send(event);await flush();
  assert.equal(ui.calls.length,0);assert.match(handler.replies[0].data.error,/权限/);
  handler.cleanup();
});

test('AR timing scopes each report and requires both page grants when entered from auto withdraw',async()=>{
  const report='payout_stage_analysis',old='auto_withdraw';
  const q={action:'payoutStageAnalysis',operation:'summary',dateFrom:'2026-12-03',dateTo:'2026-12-03',country:'IN',platformId:query.platformId,amountMin:'100',amountMax:'1000'};
  const details={...q,operation:'details',detailType:'attempts',provider:'ArbPay',providerKind:'channel',offset:0,limit:30};
  const h=load();
  for(const page of [report,old]){
    await h.api.adminLiveRequest(session,q,undefined,{assigned:true,page});
    assert(h.calls.at(-1).url.endsWith('/rpc/dashboard_payout_stage_analysis_v1'));
    const {action,...request}=q;assert.deepEqual(JSON.parse(h.calls.at(-1).init.body),{p_page:page,p_request:request});
  }
  await assert.rejects(h.api.adminLiveRequest(session,q,undefined,{assigned:true,page:'overview'}));
  await assert.rejects(h.api.adminLiveRequest(session,details,undefined,{assigned:true,page:old}));
  await assert.rejects(h.api.adminLiveRequest(session,{...q,section:'providers'},undefined,{assigned:true,page:old}));
  assert.throws(()=>h.api.validateAdminLiveRequest({...details,section:'providers'}));
  for(const changes of [{dateTo:'2026-12-40'},{amountMin:'1000'},{country:'XXZZ'},{amountMin:'1E3'},{limit:5},{platformId:'bad'}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...changes}));
  assert.equal(h.api.validateAdminLiveRequest({...q,amountMin:'9007199254740993.1',amountMax:'9007199254740993.11'}).amountMax,'9007199254740993.11');
  assert.throws(()=>h.api.validateAdminLiveRequest({...details,detailType:'orders'}));
  for(const [mode,permissions,page,request,ok] of [
    ['legacy',[],report,q,false],['assigned',[old+'.view',old+'.query'],old,q,false],
    ['assigned',[report+'.view',report+'.query'],report,details,false],
    ['assigned',[report+'.view',report+'.query'],report,q,true],
    ['assigned',[report+'.view',report+'.query',old+'.view',old+'.query'],old,q,true],
  ]){
    const client=load(),channel=bridge(client,{roleAccess:()=>({mode,canView:true,permissions})});
    const event=channel.event('scoped_stage_read',request);event.data.page=page;client.send(event);await flush();
    assert.equal(client.calls.length,Number(ok));
    if(!ok)assert.match(channel.replies[0].data.error,/权限/);channel.cleanup();
  }
});

test('request validation rejects unknown methods, fields, dates, oversized filters and paging values',()=>{
  const {api}=load();assert.equal(api.validateAdminLiveRequest(query).limit,20);
  for(const input of [null,[],{}, {...query,action:'execute_sql'}, {...query,token:'ignored'}, {...query,platformId:'all'}, {...query,startAt:'2026-09-22'}, {...query,endAt:query.startAt}, {...query,endAt:'2026-11-23T00:00:00Z'}, {...query,direction:'delete'}, {...query,status:'drop'}, {...query,providers:Array(201).fill('p')}, {...query,providers:[{}]}, {...query,orderNumber:'x'.repeat(201)}, {...query,offset:-1}, {...query,offset:1.5}, {...query,limit:1000}, {...query,limit:'20'}, {...query,limit:[20]}, {...query,amountMin:100,amountMax:50}, {...query,startAt:'2026-02-30T00:00:00Z',endAt:'2026-03-05T00:00:00Z'}, {...query,amountMin:NaN}, {...query,amountMax:-1}])assert.throws(()=>api.validateAdminLiveRequest(input));
  assert.equal(JSON.stringify(api.validateAdminLiveRequest({action:'catalog',limit:20})),JSON.stringify({action:'catalog'}));
});

test('live RPC uses fresh auth and a fixed origin; user changes and malformed hosts never fetch',async()=>{
  const h=load(),controller=new AbortController();await h.api.adminLiveRequest(session,query,controller.signal);
  assert.equal(h.authCalls.length,1);assert.equal(h.calls.length,1);const {url,init}=h.calls[0];
  assert.equal(url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_query');assert.equal(init.headers.Authorization,'Bearer offline-fresh-token');assert.equal(init.headers.apikey,'offline-public-key');assert.equal(init.cache,'no-store');assert.equal(init.redirect,'error');assert.equal(init.signal,controller.signal);assert.equal(init.method,'POST');assert.deepEqual(JSON.parse(init.body),{p_request:query});assert(!init.body.includes('offline-'));
  for(const options of [{base:'http://offline.invalid'},{base:'https://offline.invalid/other'},{base:'https://user:pass@offline.invalid'},{ensure:async current=>({...current,user:{id:'different-user'}})}]){const denied=load(options);await assert.rejects(denied.api.adminLiveRequest(session,query));assert.equal(denied.calls.length,0);}
});

test('pending order drilldown validates exact observation and uses its dedicated role gateway',async()=>{
 const h=load(),q={action:'pendingOrders',date:'2026-10-01',platformIds:['55555555-5555-4555-8555-555555555555'],observedAt:'2026-10-01T18:31:00Z',mode:'midnight',offset:0,limit:50};
 await h.api.adminLiveRequest(session,q);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_pending_orders');
 await h.api.adminLiveRequest(session,q,undefined,{assigned:true,page:'stuck'});assert.equal(h.calls[1].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_execute');assert.deepEqual(JSON.parse(h.calls[1].init.body),{p_page:'stuck',p_request:q});
 for(const patch of [{date:'2026-02-30'},{observedAt:'tomorrow'},{mode:'latest'},{archiveId:'anything'},{platformIds:[q.platformIds[0],q.platformIds[0]]},{provider:' Pay'},{limit:'50'},{offset:-1}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...patch}));
});

test('explicit current and midnight pending modes retain the existing overview role gateway',async()=>{
 const h=load(),platformIds=['55555555-5555-4555-8555-555555555555'];
 const current={action:'pendingSnapshot',mode:'current',platformIds},midnight={action:'pendingSnapshot',mode:'midnight',date:'2026-10-02',platformIds};
 await h.api.adminLiveRequest(session,current,undefined,{assigned:true,page:'overview'});
 assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_execute');
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_page:'overview',p_request:current});
 await h.api.adminLiveRequest(session,midnight);assert.equal(h.calls[1].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_pending_snapshot');
 assert.deepEqual(JSON.parse(h.calls[1].init.body),{p_request:{mode:'midnight',date:'2026-10-02',platformIds}});
 for(const q of [{...current,date:'2026-10-02'},{...current,mode:'latest'},{...current,mode:null},{...current,mode:1},{...current,mode:{}},{...current,mode:['current']},{...midnight,date:'2026-02-30'},{...midnight,date:'2000-01-01'},{...current,startDate:'2026-10-01'}])assert.throws(()=>h.api.validateAdminLiveRequest(q));
 const failed=load({fetch:async()=>({ok:false,status:504,json:async()=>({message:'57014 private query'})})});
 for(const q of [current,midnight])await assert.rejects(failed.api.adminLiveRequest(session,q),/代付中存量读取超时/);
});

test('exclusive amount upper bounds retain numeric precision and reject unsupported or empty ranges',async()=>{
 const h=load(),q={...query,action:'aggregate',view:'full',amountMin:200,amountMax:250,amountMaxExclusive:true};
 await h.api.adminLiveRequest(session,q);assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:q});
 for(const patch of [{amountMaxExclusive:'true'},{amountMaxExclusive:1},{amountMaxExclusive:null},{amountMax:undefined},{amountMin:250},{amountMin:251},{action:'catalog',view:undefined},{action:'depositIssues',view:undefined},{action:'query',view:undefined},{action:'details',view:undefined},{view:'drilldown',kind:'hourly'},{amountMax:undefined,amountMaxExclusive:false}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...patch}));
 for(const patch of [{amountMin:250,amountMaxExclusive:false},{amountMin:250,amountMaxExclusive:undefined},{amountMin:undefined},{amountMin:0,amountMax:0.00000001}])assert.doesNotThrow(()=>h.api.validateAdminLiveRequest({...q,...patch}));
});

test('errors do not expose raw backend messages or credentials',async()=>{
  for(const [status,message,expected] of [[403,'sensitive detail','未获授权'],[400,'unsupported_filter','未提供'],[500,'57014: statement timeout','读取超时'],[500,'private SQL and offline-token','未完成']]){
    const h=load({fetch:async()=>({ok:false,status,json:async()=>({message})})});await assert.rejects(h.api.adminLiveRequest(session,query),error=>error.message.includes(expected)&&!error.message.includes('private SQL')&&!error.message.includes('offline-token'));
  }
  const h=load({fetch:async()=>({ok:false,status:504,json:async()=>({message:'57014 statement timeout'})})});
  await assert.rejects(h.api.adminLiveRequest(session,{action:'catalog'}),error=>/平台目录读取超时/.test(error.message)&&!/缩短日期|选择单个平台/.test(error.message));
  await assert.rejects(h.api.adminLiveRequest(session,{action:'autoWithdraw',country:'印度',startAt:'2026-10-10T00:00:00Z',endAt:'2026-10-10T23:59:59Z'}),error=>/自动出款统计读取超时/.test(error.message)&&!/缩短日期|选择单个平台/.test(error.message));
  await assert.rejects(h.api.adminLiveRequest(session,{action:'withdrawReasons',date:'2026-09-24',country:'印度',platform:'EXAMPLE',kind:'categories'}),error=>/当日原因读取超时/.test(error.message)&&!/缩短日期|选择单个平台/.test(error.message));
});

test('explicit database cancellation SQLSTATE survives the real host and iframe bridges across shared readers',async()=>{
 const requests=[
  {...query,action:'aggregate'},
  {action:'submissionAnalysis',platformId:query.platformId,startAt:query.startAt,endAt:query.endAt,direction:'charge',operation:'summary',charts:false},
  {action:'autoWithdraw',country:'印度',startAt:query.startAt,endAt:query.endAt},
  {action:'withdrawReasons',date:'2026-09-22',country:'印度',platform:'EXAMPLE',kind:'categories'},
  {action:'rates'}
 ];
 for(const assigned of [false,true]){
  const h=load({fetch:async()=>({ok:false,status:500,json:async()=>({code:'57014',message:'PRIVATE_SQL_SENTINEL',details:'PRIVATE_ROW_SENTINEL',hint:'PRIVATE_TOKEN_SENTINEL'})})});
  const b=bridge(h,assigned?{roleAccess:()=>({mode:'assigned',canView:true,permissions:['providers.view','providers.query']})}:{});
  for(const [i,request]of requests.entries()){
   const event=b.event('state_'+i,request);event.data.page='providers';h.send(event);await flush();
   const reply=b.replies.at(-1).data;assert.equal(reply.id,'state_'+i);assert.equal(reply.code,'57014');assert.match(reply.error,/超时/);assert.doesNotMatch(JSON.stringify(reply),/PRIVATE_|details|hint/);
   const x=iframeHarness(),pending=x.ctx.hensemLiveRequest(request);const rejected=assert.rejects(pending,e=>e.code==='57014'&&/超时/.test(e.message)&&!/PRIVATE_/.test(e.message));x.reply(x.messages[0].data,{error:reply.error,code:reply.code});await rejected;assert.equal(x.timers.size,0);
  }
  assert.equal(h.calls.length,requests.length);assert.equal(h.authCalls.length,requests.length);assert.equal(b.replies.length,requests.length);assert(h.calls.every(c=>assigned?c.url.endsWith('/dashboard_admin_execute'):!c.url.endsWith('/dashboard_admin_execute')));assert.equal(h.timers.size,0);b.cleanup();
 }
});

test('HTTP and textual timeout fallbacks never impersonate an explicit database SQLSTATE',async()=>{
 for(const [status,body,expected]of [
  [504,{code:'PRIVATE_CODE_SENTINEL',message:'PRIVATE_SQL_SENTINEL'},'ADMIN_LIVE_TIMEOUT'],
  [500,{message:'57014 statement timeout PRIVATE_SQL_SENTINEL'},'ADMIN_LIVE_TIMEOUT'],
  [500,{code:57014,message:'PRIVATE_SQL_SENTINEL'},undefined],
  [500,{code:'57014 PRIVATE_CODE_SENTINEL',message:'PRIVATE_SQL_SENTINEL'},undefined],
  [500,{code:'22023',message:'PRIVATE_SQL_SENTINEL'},undefined]
 ]){
  const h=load({fetch:async()=>({ok:false,status,json:async()=>body})}),b=bridge(h);h.send(b.event());await flush();assert.equal(b.replies.length,1);const reply=b.replies[0].data;assert.equal(reply.code,expected);assert.notEqual(reply.code,'57014');assert.doesNotMatch(JSON.stringify(reply),/PRIVATE_|22023/);assert.equal(h.calls.length,1);b.cleanup();
 }
});

test('controlled error identity survives the repository ES5 compilation target',async()=>{
 const h=load({target:ts.ScriptTarget.ES5,fetch:async()=>({ok:false,status:500,json:async()=>({code:'57014',message:'PRIVATE_SQL_SENTINEL'})})}),b=bridge(h);h.send(b.event());await flush();assert.equal(b.replies.length,1);assert.equal(b.replies[0].data.code,'57014');assert.doesNotMatch(JSON.stringify(b.replies),/PRIVATE_/);assert.equal(h.calls.length,1);b.cleanup();
});

test('authorization and mapped permission failures take precedence over misleading timeout payloads',async()=>{
 for(const [status,message,expected]of [[401,'timeout PRIVATE_SQL_SENTINEL',/未获授权/],[403,'timeout PRIVATE_SQL_SENTINEL',/未获授权/],[403,'role_permission_denied',/当前角色/],[400,'scope_denied',/此范围/]]){
  const h=load({fetch:async()=>({ok:false,status,json:async()=>({code:'57014',message})})}),b=bridge(h);h.send(b.event());await flush();assert.equal(b.replies.length,1);assert.match(b.replies[0].data.error,expected);assert.equal(b.replies[0].data.code,/当前角色|此范围/.test(b.replies[0].data.error)?'ADMIN_LIVE_PERMISSION_DENIED':'ADMIN_LIVE_SESSION_DENIED');assert.doesNotMatch(JSON.stringify(b.replies),/PRIVATE_|57014|ADMIN_LIVE_TIMEOUT/);assert.equal(h.calls.length,1);b.cleanup();
 }
});

test('only a rejected RPC transport becomes a safe network error, with no retry or raw detail leak',async()=>{
 const h=load({fetch:async()=>{throw Object.assign(new TypeError('Failed to fetch PRIVATE_URL_SENTINEL'),{code:'PRIVATE_CODE_SENTINEL'})}}),b=bridge(h);h.send(b.event());await flush();assert.equal(b.replies.length,1);assert.equal(b.replies[0].data.code,'ADMIN_LIVE_NETWORK');assert.match(b.replies[0].data.error,/网络连接失败/);assert.doesNotMatch(JSON.stringify(b.replies),/PRIVATE_|TypeError/);assert.equal(h.calls.length,1);assert.equal(h.authCalls.length,1);assert.equal(h.timers.size,0);b.cleanup();
 for(const options of [{ensure:async()=>{throw Object.assign(Error('登录已失效'),{code:'57014'})}},{fetch:async()=>({ok:true,json:async()=>{throw Object.assign(Error('Invalid response JSON'),{code:'57014'})}})}]){
  const x=load(options),host=bridge(x);x.send(host.event());await flush();assert.equal(host.replies.length,1);assert.equal(host.replies[0].data.code,undefined,'auth/DTO errors are not reclassified from arbitrary error.code');host.cleanup();
 }
});

test('cancelled database errors cannot publish over a newer successful request',async()=>{
 const waits=[],h=load({fetch:()=>{const wait=deferred();waits.push(wait);return wait.promise}}),b=bridge(h);
 h.send(b.event('old'));await flush();h.send({...b.event('old'),data:{type:h.api.LIVE_CANCEL,id:'old',channel:'offline-channel'}});h.send(b.event('current'));await flush();assert.equal(h.calls.length,2);assert.equal(h.calls[0].init.signal.aborted,true);assert.equal(h.calls[1].init.signal.aborted,false);
 waits[1].resolve({ok:true,json:async()=>({total:7})});await flush();waits[0].resolve({ok:false,status:500,json:async()=>({code:'57014',message:'PRIVATE_LATE_SQL_SENTINEL'})});await flush();assert.equal(b.replies.length,2);assert.equal(b.replies.find(r=>r.data.id==='old').data.code,'ADMIN_LIVE_CANCELLED');assert.equal(b.replies.find(r=>r.data.id==='current').data.result.total,7);assert.doesNotMatch(JSON.stringify(b.replies),/57014|PRIVATE_/);assert.equal(h.timers.size,0);b.cleanup();
});

test('an elapsed total deadline wins over a late database error even before the timer callback',async()=>{
 const waiting=deferred(),h=load({now:1000000,fetch:()=>waiting.promise}),b=bridge(h);h.send(b.event('late_database'));await flush();assert.equal([...h.timers.values()][0].ms,90000);h.advance(90001);waiting.resolve({ok:false,status:500,json:async()=>({code:'57014',message:'PRIVATE_LATE_SQL_SENTINEL'})});await flush();assert.equal(b.replies.length,1);assert.equal(b.replies[0].data.code,'ADMIN_LIVE_TIMEOUT');assert.equal(h.calls[0].init.signal.aborted,true);assert.doesNotMatch(JSON.stringify(b.replies),/57014|PRIVATE_/);assert.equal(h.timers.size,0);b.cleanup();
});

test('only the current opaque frame and nonce can request data; payloads remain token free',async()=>{
  const h=load(),b=bridge(h),valid=b.event();
  for(const event of [{...valid,source:{}},{...valid,source:null},{...valid,origin:'https://offline.invalid'},{...valid,data:{...valid.data,channel:'old'}},{...valid,data:{...valid.data,type:'other'}},{...valid,data:{...valid.data,id:'bad/id'}},{...valid,data:null}])h.send(event);
  await flush();assert.equal(h.calls.length,0);h.send(valid);await flush();assert.equal(h.calls.length,1);assert.equal(b.replies.length,1);assert.equal(b.replies[0].origin,'*');assert.equal(b.replies[0].data.channel,'offline-channel');assert(!JSON.stringify(b.replies).includes('token'));b.cleanup();assert.equal(h.listeners.size,0);
});

test('invalid valid-channel requests are rejected before authentication or network use',async()=>{
  const h=load(),b=bridge(h);h.send(b.event('invalid',{...query,sql:'select secrets'}));await flush();assert.equal(h.calls.length,0);assert.equal(h.authCalls.length,0);assert.equal(b.replies.length,1);assert(b.replies[0].data.error);b.cleanup();
});

test('duplicate IDs and queued concurrent requests do not create duplicate work',async()=>{
  const waiting=deferred(),h=load({fetch:()=>waiting.promise}),b=bridge(h);
  h.send(b.event('a'));h.send(b.event('a'));for(const id of ['b','c','d','e'])h.send(b.event(id));await flush();assert.equal(h.calls.length,4);assert.equal(b.replies.length,0);
  waiting.resolve({ok:true,json:async()=>({total:0})});await flush();await flush();assert.equal(h.calls.length,5);assert.equal(b.replies.length,5);assert(!b.replies.some(reply=>reply.data.error));assert.equal(h.timers.size,0);b.cleanup();
});

test('cleanup aborts every active request and late success cannot reach the iframe',async()=>{
  const waiting=deferred(),h=load({fetch:()=>waiting.promise}),b=bridge(h);h.send(b.event('a'));h.send(b.event('b'));await flush();assert.equal(h.calls.length,2);b.cleanup();assert.equal(h.listeners.size,0);assert(h.calls.every(call=>call.init.signal.aborted));waiting.resolve({ok:true,json:async()=>({private:'late'})});await flush();assert.equal(b.replies.length,0);assert.equal(h.timers.size,0);
});

test('source or channel replacement suppresses outstanding replies without leaking to new frames',async()=>{
  for(const mode of ['source','channel']){const waiting=deferred(),h=load({fetch:()=>waiting.promise}),b=bridge(h);h.send(b.event());await flush();mode==='source'?b.replaceSource({}):b.replaceChannel('new');waiting.resolve({ok:true,json:async()=>({private:'late'})});await flush();assert.equal(b.replies.length,0);b.cleanup();}
});

test('host timeout aborts the transport and returns a bounded error',async()=>{
  const h=load({fetch:async(_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(Error('backend transport detail'))))}),b=bridge(h);h.send(b.event());await flush();assert.equal(h.timers.size,1);const timer=[...h.timers.values()][0];assert.equal(timer.ms,90000);timer.callback();await flush();assert(h.calls[0].init.signal.aborted);assert.match(b.replies[0].data.error,/超时/);assert(!b.replies[0].data.error.includes('transport'));b.cleanup();
});

test('iframe document encodes the channel, requires matching parent replies and exposes no credentials',async()=>{
  const {api}=load(),channel='</script><script>injected=1</script>\u2028',messages=[],timers=new Map();let callback,seq=0;
  const parent={postMessage:(data,origin)=>messages.push({data,origin})},ctx=vm.createContext({parent,setTimeout:(fn,ms)=>{const id=++seq;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),addEventListener:(name,fn)=>{assert.equal(name,'message');callback=fn;}});vm.runInContext('window=globalThis',ctx);
  const html=api.makeAdminLiveDocument('<!doctype html><html><head></head><body></body></html>',channel),scripts=[...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];assert.equal(scripts.length,1);assert(!/access_token|refresh_token|Authorization|localStorage|sessionStorage/.test(html));vm.runInContext(scripts[0][1],ctx);assert.equal(ctx.HENSEM_PRODUCTION,true);assert.equal(ctx.injected,undefined);
  let resolved=false;const result=ctx.hensemLiveRequest(query).then(value=>{resolved=true;return value;});assert.equal(messages.length,1);assert.equal(messages[0].data.channel,channel);assert.equal(messages[0].origin,'https://dashboard.invalid');const good={source:parent,origin:'https://dashboard.invalid',data:{type:api.LIVE_RESPONSE,channel,id:messages[0].data.id,result:{total:9}}};for(const event of [{...good,source:{}},{...good,origin:'https://imposter.invalid'},{...good,origin:'null'},{...good,data:{...good.data,channel:'wrong'}},{...good,data:{...good.data,id:'unknown'}}])callback(event);await flush();assert.equal(resolved,false);callback(good);assert.equal((await result).total,9);assert.equal(timers.size,0);
  const timeout=ctx.hensemLiveRequest(query);const rejected=assert.rejects(timeout,/超时/);[...timers.values()][0].fn();await rejected;
});

test('rates is allowlisted separately and session getters are evaluated for each request',async()=>{
  const h=load(),replies=[],child={postMessage:data=>replies.push(data)};let current=session;
  const stop=h.api.installAdminLiveBridge({source:()=>child,channel:()=> 'nonce',session:()=>current,target:h.target});
  const send=id=>h.send({source:child,origin:'null',data:{type:h.api.LIVE_REQUEST,channel:'nonce',id,request:{action:'rates'}}});
  send('one');await flush();current={...session,access_token:'offline-replaced-token'};send('two');await flush();
  assert.equal(h.authCalls[1],current);assert.equal(h.calls.length,2);assert(h.calls.every(c=>c.url.endsWith('/rpc/dashboard_admin_live_rates')));assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:{}});assert.equal(replies.length,2);stop();
});

test('rate-table filters and paging survive the RPC envelope without widening its permitted fields',async()=>{
 const h=load(),request={action:'rates',scopeType:'platform',country:'india',platform:'PLATFORM/RAW',provider:'Pay/Raw',query:'Raw',offset:30,limit:30};await h.api.adminLiveRequest(session,request);
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:{scopeType:'platform',country:'india',platform:'PLATFORM/RAW',provider:'Pay/Raw',query:'Raw',offset:30,limit:30}});
 for(const value of [{...request,platformId:query.platformId},{...request,limit:'30'},{...request,query:{}},{...request,scopeType:'unrestricted'},{...request,offset:-1}])assert.throws(()=>h.api.validateAdminLiveRequest(value));
});

test('ratesSheet accepts only metadata or bounded integer sheet IDs',()=>{
 const {api}=load();
 for(const request of [{action:'ratesSheet'},{action:'ratesSheet',sheetId:0},{action:'ratesSheet',sheetId:2147483647}])assert.deepEqual(JSON.parse(JSON.stringify(api.validateAdminLiveRequest(request))),request);
 for(const request of [{action:'ratesSheet',sheetId:null},{action:'ratesSheet',sheetId:'0'},{action:'ratesSheet',sheetId:-1},{action:'ratesSheet',sheetId:1.5},{action:'ratesSheet',sheetId:2147483648},{action:'ratesSheet',sheetId:NaN},{action:'ratesSheet',sheetId:[0]},{action:'ratesSheet',sheetId:{}},{action:'ratesSheet',platform:'not-allowed'},{action:'ratesSheet',country:'IN'},{action:'ratesSheet',limit:20},{action:'ratesSheet',operation:'index'},{action:'ratesSheet',rpc:'arbitrary'},{action:'ratesSheet',url:'https://other.invalid'}])assert.throws(()=>api.validateAdminLiveRequest(request));
});

test('workorders uses the dedicated read-model RPC and keeps date/field/paging boundaries',async()=>{
 const h=load(),request={action:'workorders',startAt:'2026-09-22T00:00:00Z',endAt:'2026-09-23T00:00:00Z',country:'IN',platform:'91CLUB',provider:'Super-QR',direction:'withdraw',offset:20,limit:30};
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(request))),request);
 await h.api.adminLiveRequest(session,request);
 assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_workorders');
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:{startAt:request.startAt,endAt:request.endAt,country:'IN',platform:'91CLUB',provider:'Super-QR',direction:'withdraw',offset:20,limit:30}});
 for(const value of [{...request,action:'query'},{...request,platformId:query.platformId},{...request,direction:'both'},{...request,limit:25},{...request,offset:-1},{...request,provider:'x'.repeat(201)},{...request,startAt:'2026-09-22'}])assert.throws(()=>h.api.validateAdminLiveRequest(value));
});

test('depositIssues uses the Supabase synced UPI核对 read model with bounded filters',async()=>{
 const h=load(),request={action:'depositIssues',startAt:'2026-09-22T00:00:00Z',endAt:'2026-09-23T00:00:00Z',country:'印度',platform:'91CLUB',provider:'UPI-QR',status:'未入款',query:'RC2026',offset:20,limit:30};
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(request))),request);await h.api.adminLiveRequest(session,request);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_deposit_issues');assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:Object.fromEntries(Object.entries(request).filter(([key])=>key!=='action'))});
 for(const value of [{...request,source:'Google'},{...request,status:'pending'},{...request,limit:25},{...request,query:'x'.repeat(201)},{...request,offset:-1}])assert.throws(()=>h.api.validateAdminLiveRequest(value));
});

test('providerConfig reads the Supabase canonical mapping read model only',async()=>{
 const h=load(),request={action:'providerConfig',rawProvider:'Arb-BANK',canonicalProvider:'ArbPay',country:'印度',direction:'charge',offset:0,limit:20};
 await h.api.adminLiveRequest(session,request);
 assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_provider_config');
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:{rawProvider:'Arb-BANK',canonicalProvider:'ArbPay',country:'印度',direction:'charge',offset:0,limit:20}});
 for(const value of [{...request,source:'Google'},{...request,direction:'both'},{...request,limit:10},{...request,canonicalProvider:'x'.repeat(201)}])assert.throws(()=>h.api.validateAdminLiveRequest(value));
});

test('platformAssignments reads the Supabase team/platform mapping read model only',async()=>{
 const h=load(),request={action:'platformAssignments',team:'M8',country:'印度',system:'AR系统',platform:'91CLUB',status:'unmapped',offset:20,limit:50};
 await h.api.adminLiveRequest(session,request);
 assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_platform_assignments');
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:{team:'M8',country:'印度',system:'AR系统',platform:'91CLUB',status:'unmapped',offset:20,limit:50}});
 for(const value of [{...request,source:'Google'},{...request,status:'unknown'},{...request,limit:10},{...request,team:'x'.repeat(201)},{...request,offset:-1}])assert.throws(()=>h.api.validateAdminLiveRequest(value));
});

test('ratesSheet fixed RPC strips only action, retains sheetId and never sends session fields in its JSON',async()=>{
 const h=load();await h.api.adminLiveRequest(session,{action:'ratesSheet'});await h.api.adminLiveRequest(session,{action:'ratesSheet',sheetId:277747449});
 assert.equal(h.calls.length,2);assert(h.calls.every(call=>call.url==='https://offline.invalid/rest/v1/rpc/dashboard_admin_live_rate_sheet'));
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:{}});assert.deepEqual(JSON.parse(h.calls[1].init.body),{p_request:{sheetId:277747449}});
 assert(h.calls.every(call=>call.init.headers.Authorization==='Bearer offline-fresh-token'&&call.init.cache==='no-store'&&call.init.redirect==='error'));
 assert(h.calls.every(call=>!call.init.body.includes('action')&&!call.init.body.includes('token')));
});

test('payoutConfig accepts six fixed systems and validates explicit index/snapshot boundaries',()=>{
 const {api}=load(),systems=['AR','NEW_AR','PANDA','WG','GAME66_HK','GAME66_RED_CRAB'];
 for(const system of systems){assert.equal(api.validateAdminLiveRequest({action:'payoutConfig',operation:'index',system}).system,system);assert.equal(api.validateAdminLiveRequest({action:'payoutConfig',operation:'snapshot',system,country:'IN',platform:'RAW / NAME'}).platform,'RAW / NAME');}
 const base={action:'payoutConfig',operation:'snapshot',system:'AR',country:'IN',platform:'EXAMPLE'};
 for(const request of [{...base,operation:'write'},{...base,operation:['snapshot']},{...base,system:['AR']},{...base,system:'CUSTOM'},{...base,system:'ar'},{...base,operation:null},{...base,system:null},{...base,country:''},{...base,platform:''},{...base,country:1},{...base,platform:{}},{...base,country:'IN\u0000'},{...base,platform:'x'.repeat(201)},{...base,provider:'not-allowed'},{...base,sheetId:1},{...base,limit:20},{...base,configuration:{}},{...base,raw_payload:{}},{...base,sql:'select private'}])assert.throws(()=>api.validateAdminLiveRequest(request),JSON.stringify(request));
});

test('payoutConfig uses only the fixed RPC with action removed and safe explicit request fields',async()=>{
 const h=load(),requests=[{action:'payoutConfig',operation:'index',system:'WG'},{action:'payoutConfig',operation:'snapshot',system:'NEW_AR',country:'IN',platform:'RAW / NAME'}];
 for(const request of requests)await h.api.adminLiveRequest(session,request);
 assert(h.calls.every(call=>call.url==='https://offline.invalid/rest/v1/rpc/dashboard_admin_live_payout_config'));
 assert.deepEqual(h.calls.map(call=>JSON.parse(call.init.body)),[{p_request:{operation:'index',system:'WG'}},{p_request:{operation:'snapshot',system:'NEW_AR',country:'IN',platform:'RAW / NAME'}}]);
 assert(h.calls.every(call=>!call.init.body.includes('action')&&!call.init.body.includes('token')));assert.equal(h.authCalls.length,2);
});

test('invalid special requests are rejected at the opaque-frame boundary before auth or fetch',async()=>{
 const h=load(),b=bridge(h);for(const [id,request]of [['sheet',{action:'ratesSheet',table:'private'}],['config',{action:'payoutConfig',operation:'index',system:'AR',raw_payload:{secret:'ignored'}}]])h.send(b.event(id,request));
 await flush();assert.equal(h.calls.length,0);assert.equal(h.authCalls.length,0);assert.equal(b.replies.length,2);assert(b.replies.every(reply=>reply.data.error));assert(!JSON.stringify(b.replies).includes('secret'));b.cleanup();
});

test('configuration edits and options use exact RPC envelopes and cannot carry unrelated fields',async()=>{
 const h=load(),id=query.platformId;
 const requests=[['providerOptions',{platformIds:[id],direction:'withdraw'}],['configurationAccess',{}],['configurationWrite',{operation:'provider',country:'印度',platform:'EXAMPLE',rawProvider:'',canonicalProvider:'ConfirmedPay',expectedVersion:'a'.repeat(32)}],['configurationWrite',{operation:'grant',userId:id,canManage:false}]];
 const rpc={providerOptions:'provider_options',configurationAccess:'configuration_access',configurationWrite:'configuration_write'};
 for(const [action,fields] of requests){await h.api.adminLiveRequest(session,{action,...fields});assert.equal(h.calls.at(-1).url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_'+rpc[action]);assert.deepEqual(JSON.parse(h.calls.at(-1).init.body),{p_request:fields});assert.throws(()=>h.api.validateAdminLiveRequest({action,...fields,status:'all'}));}
 for(const request of [{action:'providerOptions',platformIds:['all']},{action:'providerOptions',platformIds:[{}]},{action:'configurationWrite',operation:'grant',userId:id,canManage:'true'},{action:'configurationWrite',operation:'provider',country:'印度',platform:'EXAMPLE',rawProvider:'',canonicalProvider:'',expectedVersion:'a'.repeat(32)},{action:'configurationWrite',operation:'provider',country:'印度',platform:'EXAMPLE',rawProvider:'x',canonicalProvider:'Y',expectedVersion:'stale'}])assert.throws(()=>h.api.validateAdminLiveRequest(request));
});

test('withdrawal subpages keep local calendar dates and bounded independent reasons requests',async()=>{
 const h=load(),req={action:'autoWithdraw',country:'印度',startAt:'2026-09-23T00:00:00.000Z',endAt:'2026-09-23T23:59:59.000Z',platforms:['EXAMPLE'],view:'operators',account:'operator-a',sort:'processed',ascending:false,daily:true,offset:20,limit:20};
 await h.api.adminLiveRequest(session,req);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_auto_withdraw');assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:Object.fromEntries(Object.entries(req).filter(([k])=>k!=='action'))});
 for(const bad of [{country:'all'},{country:['印度']},{view:'aggregate'},{platforms:[{}]},{ascending:'false'},{daily:1},{sort:'private'},{startAt:'2026-02-30T00:00:00Z'},{endAt:'2026-10-24T23:59:59Z'},{date:'2026-09-23'},{sql:'select private'}])assert.throws(()=>h.api.validateAdminLiveRequest({...req,...bad}));
 for(const kind of ['blocking','categories','rejection','operators','orders']){const r={action:'withdrawReasons',date:'2026-09-23',country:'印度',platform:'EXAMPLE',kind,offset:0,limit:20};await h.api.adminLiveRequest(session,r);assert.equal(h.calls.at(-1).url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_withdraw_reasons');for(const bad of [{date:'2026-02-30'},{country:'all'},{platform:''},{kind:'raw_sql'},{account:'other'},{category:'arbitrary SQL'},{operatorKey:[]},{query:{id:'123'}},{providers:['Pay']},{offset:-1}])assert.throws(()=>h.api.validateAdminLiveRequest({...r,...bad}));}
 const detail={action:'withdrawReasons',date:'2026-09-23',country:'印度',platform:'EXAMPLE',kind:'orders',category:'a'.repeat(32),operatorKey:'b'.repeat(32),reasonKey:'c'.repeat(32),query:'SYNTHETIC-ORDER'};assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(detail))),detail);assert.throws(()=>h.api.validateAdminLiveRequest({...detail,kind:'blocking'}));
});
test('daily note writes have a fixed endpoint and cannot contain author, order status, or credential fields',async()=>{
 const h=load(),r={action:'withdrawNote',date:'2026-09-23',country:'印度',platform:'EXAMPLE',reason:'Verified synthetic note\nSecond line',expectedVersion:''};
 await h.api.adminLiveRequest(session,r);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_withdraw_note');
 for(const bad of [{date:'2026-02-30'},{country:''},{platform:[]},{reason:'x'.repeat(1001)},{reason:null},{expectedVersion:'stale'},{updated_by:'x'},{status:'success'},{access_token:'x'}])assert.throws(()=>h.api.validateAdminLiveRequest({...r,...bad}));
 for(const sort of ['platform','successRate','rejectRate','autoRate','manualRate','previousAvgSeconds','durationChange'])assert.equal(h.api.validateAdminLiveRequest({action:'autoWithdraw',country:'印度',startAt:'2026-09-23T00:00:00Z',endAt:'2026-09-23T23:59:59Z',sort}).sort,sort);
});

test('deposit sheet views allow scoped summaries and reply searches with explicit date modes',async()=>{
 const h=load(),q={action:'depositIssues',view:'entries',dateMode:'all',startAt:'2026-01-01T00:00:00Z',endAt:'2026-09-25T23:59:59Z',country:'印度',followupStatus:'need to provide pdf/video',query:'synthetic reply',limit:500};
 assert.equal(h.api.validateAdminLiveRequest(q).view,'entries');assert.throws(()=>h.api.validateAdminLiveRequest({...q,dateMode:'range'}));
 for(const change of [{view:'write'},{dateMode:'unbounded'},{match:'bogus'},{followupStatus:{text:'bad'}}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...change}));
});

test('collected data has a bounded source-only action, fresh auth and no arbitrary database table parameter',async()=>{
 const h=load(),request={action:'collectedData',operation:'rows',dataset:'volume',country:'胖虎巴西',platform:'FUTURE-PH',startAt:'2026-09-24',endAt:'2026-09-24',limit:50,offset:0};
 await h.api.adminLiveRequest(session,request);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_collected_data');assert.equal(h.calls[0].init.headers.Authorization,'Bearer offline-fresh-token');assert.equal(JSON.parse(h.calls[0].init.body).p_request.platform,'FUTURE-PH');
 for(const bad of [{...request,table:'dashboard_profiles'},{...request,startAt:'2026-08-01'},{...request,endAt:'2026-02-30'},{...request,offset:-1},{...request,limit:'50'},{action:'collectedData',operation:'catalog',platform:'FUTURE-PH'}])assert.throws(()=>h.api.validateAdminLiveRequest(bad));
});

test('intake directions and transport stay bounded to the selected report source',()=>{
 const h=load(),q={action:'collectedData',operation:'rows',dataset:'volume',country:'胖虎巴西',platform:'TEST',startAt:'2026-09-24',endAt:'2026-09-24',direction:'charge',sourceKind:'google_sheets'};
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(q))),q);
 for(const bad of [{...q,direction:'all'},{...q,sourceKind:'mixed'},{...q,dataset:'panda_success'},{action:'catalog',sourceKind:'direct'},{action:'collectedData',operation:'catalog',direction:'charge'}])assert.throws(()=>h.api.validateAdminLiveRequest(bad));
});


test('cancellation authenticates frame origin, channel, source and id before touching active or queued reads',async()=>{
 const h=load({fetch:async(_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(Error('aborted'))))}),b=bridge(h);
 for(const id of ['a','b','c','d','queued'])h.send(b.event(id));await flush();assert.equal(h.calls.length,4);
 const cancel={...b.event('a'),data:{type:h.api.LIVE_CANCEL,id:'a',channel:'offline-channel'}};
 for(const bad of [{...cancel,source:{}},{...cancel,origin:'https://dashboard.invalid'},{...cancel,data:{...cancel.data,channel:'other'}},{...cancel,data:{...cancel.data,id:'bad/id'}},{...cancel,data:{...cancel.data,request:query}},{...cancel,data:{...cancel.data,reason:'arbitrary'}}])h.send(bad);
 assert(h.calls.every(c=>!c.init.signal.aborted));assert.equal(b.replies.length,0);
 h.send({...cancel,data:{...cancel.data,id:'queued'}});assert.equal(b.replies[0].data.code,'ADMIN_LIVE_CANCELLED');assert.doesNotMatch(b.replies[0].data.error,/超时|timeout/);
 h.send(cancel);await flush();assert.equal(h.calls[0].init.signal.aborted,true);assert.equal(h.calls.length,4);assert.equal(b.replies.length,2);
 h.send(cancel);assert.equal(b.replies.length,2);b.cleanup();await flush();assert.equal(h.timers.size,0);
});

test('queued reads expire on their original deadline and never enter auth or fetch',async()=>{
 const waits=[],h=load({now:1000000,fetch:()=>{const wait=deferred();waits.push(wait);return wait.promise}}),b=bridge(h);
 for(const id of ['a','b','c','d'])h.send(b.event(id));
 h.send({...b.event('queued'),data:{...b.event('queued').data,deadline:h.now()+1000}});await flush();assert.equal(h.calls.length,4);
 h.advance(1000);const timer=[...h.timers.values()].find(t=>t.ms===1000);assert(timer);timer.callback();assert.equal(b.replies[0].data.id,'queued');assert.equal(b.replies[0].data.code,'ADMIN_LIVE_TIMEOUT');
 waits[0].resolve({ok:true,json:async()=>({total:0})});await flush();assert.equal(h.calls.length,4);assert.equal(h.authCalls.length,4);b.cleanup();for(const w of waits)w.resolve({ok:true,json:async()=>({total:0})});await flush();assert.equal(h.timers.size,0);
});

test('dequeue keeps elapsed queue time inside the same deadline, with no fresh execution timer',async()=>{
 const waits=[],h=load({now:1000000,fetch:()=>{const wait=deferred();waits.push(wait);return wait.promise}}),b=bridge(h);
 for(const id of ['a','b','c','d'])h.send(b.event(id));h.send({...b.event('queued'),data:{...b.event('queued').data,deadline:h.now()+20000}});await flush();
 const deadlineTimer=[...h.timers.values()].find(t=>t.ms===20000);assert(deadlineTimer);h.advance(19000);waits[0].resolve({ok:true,json:async()=>({total:0})});await flush();assert.equal(h.calls.length,5);assert.equal(h.timers.size,4);assert([...h.timers.values()].includes(deadlineTimer));
 h.advance(1000);deadlineTimer.callback();assert(h.calls[4].init.signal.aborted);assert.equal(b.replies.find(r=>r.data.id==='queued').data.code,'ADMIN_LIVE_TIMEOUT');
 waits[4].resolve({ok:true,json:async()=>({private:'late'})});await flush();assert.equal(b.replies.filter(r=>r.data.id==='queued').length,1);b.cleanup();for(const w of waits)w.resolve({ok:true,json:async()=>({})});await flush();assert.equal(h.timers.size,0);
});

test('invalid or expired deadlines never query and a supplied deadline cannot prolong the host cap',async()=>{
 const h=load({now:1000000,fetch:()=>deferred().promise}),b=bridge(h);
 for(const [i,deadline]of [NaN,Infinity,0,-1,'1000010',{},1000000].entries())h.send({...b.event('bad_'+i),data:{...b.event('bad_'+i).data,deadline}});
 await flush();assert.equal(h.calls.length,0);assert.equal(h.authCalls.length,0);assert.equal(b.replies.length,7);
 h.send({...b.event('long'),data:{...b.event('long').data,deadline:h.now()+900000}});await flush();assert.equal([...h.timers.values()][0].ms,h.api.LIVE_REQUEST_TIMEOUT_MS);b.cleanup();assert.equal(h.timers.size,0);
});

test('cancelling during auth refresh cannot start a later fetch and cleanup is idempotent',async()=>{
 const refresh=deferred(),h=load({ensure:()=>refresh.promise}),b=bridge(h);h.send(b.event('a'));await flush();assert.equal(h.authCalls.length,1);
 h.send({...b.event('a'),data:{type:h.api.LIVE_CANCEL,id:'a',channel:'offline-channel'}});refresh.resolve({...session,access_token:'fresh'});await flush();assert.equal(h.calls.length,0);assert.equal(b.replies.length,1);assert.equal(b.replies[0].data.code,'ADMIN_LIVE_CANCELLED');b.cleanup();b.cleanup();assert.equal(h.timers.size,0);assert.equal(h.listeners.size,0);
});

function iframeHarness(){
 const h=load(),messages=[],timers=new Map(),listeners=new Set();let seq=0;
 const parent={postMessage:(data,origin)=>messages.push({data,origin})};
 const ctx=vm.createContext({parent,AbortController,setTimeout:(fn,ms)=>{const id=++seq;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),addEventListener:(name,fn)=>{assert.equal(name,'message');listeners.add(fn);}});vm.runInContext('window=globalThis',ctx);
 const html=h.api.makeAdminLiveDocument('<!doctype html><html></html>','test-channel');vm.runInContext([...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)][0][1],ctx);
 return {h,ctx,messages,timers,reply:(request,payload)=>[...listeners].forEach(fn=>fn({source:parent,origin:'https://dashboard.invalid',data:{type:h.api.LIVE_RESPONSE,channel:'test-channel',id:request.id,...payload}}))};
}

test('iframe cancellation releases listeners/timers, rejects with AbortError and preserves in-flight edits',async()=>{
 const x=iframeHarness(),controller=new AbortController(),read=x.ctx.hensemLiveRequest(query,{signal:controller.signal}),cancelled=assert.rejects(read,e=>e.name==='AbortError'&&e.code==='ADMIN_LIVE_CANCELLED'&&!/超时/.test(e.message));
 controller.abort();await cancelled;assert.equal(x.messages[1].data.type,x.h.api.LIVE_CANCEL);assert.equal(x.messages[1].data.id,x.messages[0].data.id);assert.equal(x.messages[1].origin,'https://dashboard.invalid');assert.equal(x.timers.size,0);x.reply(x.messages[0].data,{result:{private:'late'}});
 const first=x.ctx.hensemLiveRequest(query),second=x.ctx.hensemLiveRequest({action:'rates'}),write=x.ctx.hensemLiveRequest({action:'configurationWrite'}),note=x.ctx.hensemLiveRequest({action:'withdrawNote'});
 const firstRejected=assert.rejects(first,e=>e.code==='ADMIN_LIVE_CANCELLED');assert.equal(x.ctx.hensemLiveCancelRequests(['query']),1);await firstRejected;
 const secondRejected=assert.rejects(second,e=>e.name==='AbortError');assert.equal(x.ctx.hensemLiveCancelRequests(),1);await secondRejected;assert.equal(x.timers.size,2);assert.equal(x.ctx.hensemLiveCancelRequests(['configurationWrite','withdrawNote']),0);
 for(const msg of x.messages.filter(m=>m.data.type===x.h.api.LIVE_REQUEST&&['configurationWrite','withdrawNote'].includes(m.data.request.action)))x.reply(msg.data,{result:{saved:true}});
 assert.equal((await write).saved,true);assert.equal((await note).saved,true);assert.equal(x.timers.size,0);
 const already=new AbortController();already.abort();const before=x.messages.length;await assert.rejects(x.ctx.hensemLiveRequest(query,{signal:already.signal}),e=>e.name==='AbortError');assert.equal(x.messages.length,before);
});

test('iframe expiry sends host cancellation with the same total deadline and ignores late replies',async()=>{
 const x=iframeHarness(),start=Date.now(),pending=x.ctx.hensemLiveRequest(query),rejected=assert.rejects(pending,e=>e.code==='ADMIN_LIVE_TIMEOUT'&&/超时/.test(e.message));
 const request=x.messages[0].data;assert(request.deadline>=start+x.h.api.LIVE_REQUEST_TIMEOUT_MS);assert(request.deadline<=Date.now()+x.h.api.LIVE_REQUEST_TIMEOUT_MS);const timer=[...x.timers.values()][0];assert.equal(timer.ms,x.h.api.LIVE_REQUEST_TIMEOUT_MS);timer.fn();await rejected;
 assert.equal(x.messages[1].data.type,x.h.api.LIVE_CANCEL);assert.equal(x.messages[1].data.reason,'timeout');assert.equal(x.messages[1].data.id,request.id);assert.equal(x.timers.size,0);x.reply(request,{result:{private:'late'}});
});


test('a late completion cannot outrun the deadline timer and publish a success',async()=>{
 const waiting=deferred(),h=load({now:1000000,fetch:()=>waiting.promise}),b=bridge(h);h.send(b.event('late'));await flush();h.advance(90001);
 waiting.resolve({ok:true,json:async()=>({private:'late success'})});await flush();assert.equal(b.replies.length,1);assert.equal(b.replies[0].data.code,'ADMIN_LIVE_TIMEOUT');assert(!JSON.stringify(b.replies).includes('late success'));assert.equal(h.timers.size,0);b.cleanup();
});

test('lost iframe transport cannot prevent host cancellation cleanup or queue advancement',async()=>{
 const waits=[],h=load({fetch:async(_url,init)=>new Promise((resolve,reject)=>{waits.push({resolve,init});init.signal.addEventListener('abort',()=>reject(Error('aborted')));})}),b=bridge(h);
 for(const id of ['a','b','c','d','queued'])h.send(b.event(id));await flush();b.child.postMessage=()=>{throw Error('closed frame')};
 h.send({...b.event('a'),data:{type:h.api.LIVE_CANCEL,id:'a',channel:'offline-channel'}});await flush();assert.equal(waits[0].init.signal.aborted,true);assert.equal(h.calls.length,5);b.cleanup();await flush();assert.equal(h.timers.size,0);
});

 test('follow-up field filters remain independent, bounded and read-only',()=>{
 const h=load(),q={action:'depositIssues',view:'entries',dateMode:'all',startAt:'2026-09-01T00:00:00Z',endAt:'2026-09-27T23:59:59Z',orderNumber:'ORDER',workOrderNumber:'TICKET',utr:'0001',reply:'received',staffCode:'EMP',upiId:'synthetic',kycUpiId:'***@bank',utrMatch:'YES',kycCorrect:'YES',sourceKind:'sheet',amountMin:1,amountMax:100};
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(q))),q);
 for(const change of [{upiId:{}},{kycUpiId:'x'.repeat(201)},{sourceKind:'raw'},{staffCode:{}},{reply:'x'.repeat(201)},{amountMin:-1},{amountMax:0},{workOrderNumber:[]},{action:'catalog'}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...change}));
 });

test('collected workorders have a distinct guarded read action with fresh authorization',async()=>{
 const h=load(),q={action:'workorderRecords',view:'missing',operation:'list',country:'IN',filters:{from:'2026-09-26',to:'2026-09-26',registrationStatus:'missing',workorderNo:'WO'},offset:0,limit:100};
 await h.api.adminLiveRequest(session,q);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_workorder_records');assert.equal(h.authCalls.length,1);assert.equal(JSON.parse(h.calls[0].init.body).p_request.filters.workorderNo,'WO');
 for(const q2 of [{...q,account:{}},{...q,operation:'delete'},{...q,country:'all'},{...q,filters:{phone:'private'}},{...q,view:'workload',filters:{statusCode:'3'}},{...q,filters:{from:'2026-02-30',to:'2026-03-01'}},{...q,limit:500},{...q,view:'records',filters:{registrationStatus:'missing'}}])assert.throws(()=>h.api.validateAdminLiveRequest(q2));
 assert.throws(()=>h.api.validateAdminLiveRequest({...query,filters:{}}));
});

test('reconciliation statistics keeps a dedicated scoped RPC and precise column filters',async()=>{
 const h=load();await h.api.adminLiveRequest(session,{action:'depositStatistics',section:'details',dateMode:'all',platform:'RAJALOTTERY',upiId:'synthetic@invalid',amountMin:1,limit:20});
 assert(h.calls[0].url.endsWith('/rpc/dashboard_admin_deposit_statistics'));const p=JSON.parse(h.calls[0].init.body).p_request;assert.equal(p.upiId,'synthetic@invalid');assert.equal(p.action,undefined);
 for(const patch of [{section:'raw'},{country:'菲律宾'},{amountMin:-1},{amountMin:3,amountMax:1},{sourceKind:'portal'},{offset:-1},{limit:500},{dateMode:'range',startAt:'2026-02-30T00:00:00Z',endAt:'2026-03-01T00:00:00Z'}])assert.throws(()=>h.api.validateAdminLiveRequest({action:'depositStatistics',...patch}));
 assert.throws(()=>h.api.validateAdminLiveRequest({action:'depositStatistics',limit:'20'}));
});

test('portal operation logs use refreshed backend auth with a fixed portal destination and no cookies',async()=>{
 const q={action:'portalOperationLogs',country:'印度',filters:{from:'2026-09-01',to:'2026-09-27',operator:'synthetic',action:'follow'},limit:20,offset:0};
 const h=load(),controller=new AbortController();await h.api.adminLiveRequest(session,q,controller.signal);
 assert.equal(h.calls.length,1);assert.equal(h.authCalls.length,1);const {url,init}=h.calls[0];
 assert.equal(url,'https://hensem-india-workorder.workdesk-hub.workers.dev/api/owner-operation-logs');assert.equal(init.credentials,'omit');assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,'Bearer offline-fresh-token');assert.equal(init.headers.apikey,undefined);assert.equal(init.signal,controller.signal);assert.equal(JSON.parse(init.body).action,undefined);assert.equal(JSON.parse(init.body).filters.action,'follow');
 for(const patch of [{country:'菲律宾'},{url:'https://other.invalid'},{filters:{sql:'select'}},{filters:{from:'2026-02-30',to:'2026-03-01'}},{filters:{from:'2026-01-01',to:'2026-09-27'}},{filters:{action:'delete'}},{limit:'20'},{offset:-1}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...patch}));
 const changed=load({ensure:async s=>({...s,user:{id:'changed'}})});await assert.rejects(changed.api.adminLiveRequest(session,q));assert.equal(changed.calls.length,0);
 for(const status of [401,403,500]){const denied=load({fetch:async()=>({ok:false,status,json:async()=>({error:'private token'})})});await assert.rejects(denied.api.adminLiveRequest(session,q),e=>!/private token/.test(e.message)&&/登录|权限|未完成/.test(e.message));}
});

test('portal workload forwards only supported read filters under the same owner authentication boundary',async()=>{
 const h=load(),q={action:'portalOperationLogs',view:'workload',country:'印度',filters:{from:'2026-10-03',to:'2026-10-04',platform:'SYNTHETIC',operator:'员工',orderNo:'RC',workorderNo:'WO',utr:'000123'},offset:20,limit:20};
 await h.api.adminLiveRequest(session,q);assert.equal(h.calls.length,1);assert.equal(h.calls[0].url,'https://hensem-india-workorder.workdesk-hub.workers.dev/api/owner-operation-logs');assert.equal(h.calls[0].init.credentials,'omit');assert.equal(h.calls[0].init.redirect,'error');assert.equal(h.calls[0].init.headers.Authorization,'Bearer offline-fresh-token');assert.deepEqual(JSON.parse(h.calls[0].init.body),{view:q.view,country:q.country,filters:q.filters,offset:q.offset,limit:q.limit});
 for(const patch of [{view:'raw'},{view:null},{view:['workload']},{team:'M8'},{filters:{team:'M8'}},{filters:{action:'follow'}},{filters:{status:'success'}},{filters:{operator:null}},{filters:{platform:'SYNTHETIC\u0000'}},{limit:500}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...patch}));
 const denied=load();await assert.rejects(denied.api.adminLiveRequest(session,q,undefined,{assigned:true,page:'workorder_employees'}),/仅总管理员/);assert.equal(denied.calls.length,0);
});

test('blocking drilldowns require a rule key and cannot reuse rejected-order filters',async()=>{
 const h=load(),base={action:'withdrawReasons',date:'2026-09-26',country:'巴基斯坦',platform:'SYNTHETIC',reasonKey:'a'.repeat(32)};
 for(const kind of ['blockingOrders','blockingVariants']){
  const q={...base,kind,limit:50};await h.api.adminLiveRequest(session,q);assert.equal(JSON.parse(h.calls.at(-1).init.body).p_request.kind,kind);
  for(const patch of [{reasonKey:''},{reasonKey:'bad'},{category:'b'.repeat(32)},{operatorKey:'b'.repeat(32)}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...patch}));
 }
 assert.equal(h.api.validateAdminLiveRequest({...base,kind:'blockingOrders',query:'SYNTHETIC-ORDER'}).query,'SYNTHETIC-ORDER');
 assert.throws(()=>h.api.validateAdminLiveRequest({...base,kind:'blockingVariants',query:'ORDER'}));
});

test('pending balance accepts one closing day and exact platform/provider scope, never an order cohort or alternate endpoint',async()=>{
 const h=load(),request={action:'pendingSnapshot',date:'2026-09-26',platformIds:[query.platformId],providers:['ExamplePay']};
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(request))),request);
 for(const patch of [{date:'2026-02-30'},{date:'1999-12-31'},{date:'2026-09-26T23:59:59Z'},{date:null},{platformIds:[]},{platformIds:[query.platformId,query.platformId]},{platformIds:['report:untrusted']},{platformIds:['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA']},{platformIds:Array(251).fill(query.platformId)},{providers:[null]},{providers:['']},{providers:[' ExamplePay']},{providers:['X\nY']},{providers:['X'.repeat(201)]},{providers:['ExamplePay','ExamplePay']},{providers:Array(251).fill('ExamplePay')},{startAt:query.startAt},{endAt:query.endAt},{country:'IN'},{scope:'all'},{sql:'select 1'},{rpc:'another_endpoint'}])assert.throws(()=>h.api.validateAdminLiveRequest({...request,...patch}),JSON.stringify(patch));
 assert.doesNotThrow(()=>h.api.validateAdminLiveRequest({...request,providers:[]}));
 const signal=new AbortController().signal;await h.api.adminLiveRequest(session,request,signal);
 assert.equal(h.calls.length,1);assert.equal(h.authCalls.length,1);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_pending_snapshot');
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:{date:request.date,platformIds:request.platformIds,providers:request.providers}});
 assert.equal(h.calls[0].init.signal,signal);assert.equal(h.calls[0].init.headers.Authorization,'Bearer offline-fresh-token');assert.equal(h.calls[0].init.cache,'no-store');
});

test('pending snapshot errors identify a failed closing balance without suggesting a narrower date or leaking source errors',async()=>{
 const request={action:'pendingSnapshot',date:'2026-09-26',platformIds:[query.platformId]};
 for(const [status,message,expected] of [[504,'57014 private statement','近7天代付中快照读取超时'],[403,'scope_denied','代付中查看权限'],[403,'platform_denied','代付中查看权限'],[400,'mixed_currency','同一币种'],[500,'private snapshot row and token','正式数据查询未完成']]){
  const h=load({fetch:async()=>({ok:false,status,json:async()=>({message})})});
  await assert.rejects(h.api.adminLiveRequest(session,request),error=>error.message.includes(expected)&&!/private|token|缩短日期/.test(error.message));
 }
});


test('auto withdrawal multi-team requests are explicit bounded source scopes within one displayed country',async()=>{
 const h=load(),r={action:'autoWithdraw',country:'巴西',startAt:'2026-09-27T00:00:00Z',endAt:'2026-09-27T23:59:59Z',scopeTargets:[{country:'巴西',platforms:['M8-A']},{country:'胖虎巴西',platforms:['PH-A']}]};
 await h.api.adminLiveRequest(session,r);assert.deepEqual(JSON.parse(h.calls[0].init.body).p_request.scopeTargets,r.scopeTargets);
 for(const scopeTargets of [null,{},[],Array(9).fill(r.scopeTargets[0]),[null],[{}],[{country:'巴西',platforms:[]}],[{country:'巴西',platforms:null}],[{country:'巴西',platforms:['']}],[{country:'巴西',platforms:[' A']}],[{country:'巴西',platforms:[1]}],[{country:'巴西',platforms:Array(201).fill('A')}],[{country:'印度',platforms:['A']}],[r.scopeTargets[0],r.scopeTargets[0]],[{...r.scopeTargets[0],sql:'private'}]])assert.throws(()=>h.api.validateAdminLiveRequest({...r,scopeTargets}));
 for(const action of ['catalog','workorders','withdrawReasons','query'])assert.throws(()=>h.api.validateAdminLiveRequest({...r,action}));
 assert.equal(h.calls.length,1);
});

test('daily submission analysis retains narrow authenticated scope and rejects unintended filters',async()=>{
 const h=load(),q={action:'submissionAnalysis',platformId:query.platformId,startAt:query.startAt,endAt:query.endAt,direction:'charge',operation:'members',threshold:30,level:'l0',providers:['Synthetic Pay'],limit:50,offset:0};
 assert.equal(h.api.validateAdminLiveRequest(q).threshold,30);
 for(const bad of [{platformId:'bad'},{direction:'withdraw'},{status:'success'},{threshold:'30'},{threshold:29},{level:'VIP'},{offset:-1},{limit:500},{providers:['']},{memberId:'\n'},{startAt:'not a date'},{operation:'delete'},{country:'hidden'}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...bad}));
 await h.api.adminLiveRequest(session,q);assert.match(h.calls[0].url,/\/rpc\/dashboard_admin_live_submission_analysis$/);const payload=JSON.parse(h.calls[0].init.body).p_request;assert.equal(payload.platformId,q.platformId);assert.equal(payload.action,undefined);assert.equal(payload.threshold,30);
});

test('submission dashboard validates increasing numeric amount boundaries',()=>{
 const h=load(),base={action:'submissionAnalysis',platformId:query.platformId,startAt:query.startAt,endAt:query.endAt,direction:'charge',operation:'summary'};
 const bands={charge:[10,20,30,50,100,200,500,1000,5000,10000,100000]};
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest({...base,amountBands:bands}))).amountBands,bands);
 for(const amountBands of [null,{}, {charge:[1,2]}, {...bands,withdraw:bands.charge}, {charge:[10,20,20,50,100,200,500,1000,5000,10000,100000]}])assert.throws(()=>h.api.validateAdminLiveRequest({...base,amountBands}));
});
test('submission charts can only be requested using a boolean flag',()=>{
 const h=load(),q={action:'submissionAnalysis',platformId:query.platformId,startAt:query.startAt,endAt:query.endAt,direction:'charge',operation:'summary'};assert.equal(h.api.validateAdminLiveRequest({...q,charts:false}).charts,false);for(const charts of [null,0,'false',{}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,charts}));
});

test('daily exclusion bridge accepts 15 for summaries and member details without relaxing numeric validation',()=>{
 const h=load(),q={action:'submissionAnalysis',platformId:query.platformId,startAt:query.startAt,endAt:query.endAt,direction:'charge',threshold:15};
 for(const operation of ['summary','members'])assert.equal(h.api.validateAdminLiveRequest({...q,operation}).threshold,15);
 for(const threshold of [14,16,'15',15.5,null])assert.throws(()=>h.api.validateAdminLiveRequest({...q,threshold}));
});

test('consecutive submission jobs validate start scope separately from bounded job operations',async()=>{
 const h=load(),base={action:'submissionStreak',platformId:query.platformId,startAt:query.startAt,endAt:query.endAt,direction:'charge',currency:'INR',operation:'start',lookbackDays:30,clientRequestId:'22222222-2222-4222-8222-222222222222'};
 for(const lookbackDays of [7,15,30])assert.equal(h.api.validateAdminLiveRequest({...base,lookbackDays}).lookbackDays,lookbackDays);
 for(const patch of [{lookbackDays:31},{lookbackDays:0},{lookbackDays:'30'},{lookbackDays:null},{clientRequestId:undefined},{clientRequestId:'bad'},{jobId:base.clientRequestId},{threshold:10},{level:'all'},{charts:true},{streakDays:3},{offset:0},{limit:20},{memberId:'123'},{startAt:'bad'},{startAt:'2026-02-30T00:00:00Z',endAt:'2026-03-03T00:00:00Z'},{endAt:base.startAt},{operation:'streakSql'},{direction:'withdraw'},{platformId:'all'},{providers:[' Pay']},{providers:['Pay','Pay']},{providers:[null]}])assert.throws(()=>h.api.validateAdminLiveRequest({...base,...patch}),JSON.stringify(patch));
 const job={action:'submissionStreak',operation:'summary',jobId:base.clientRequestId};
 for(const operation of ['step','summary']){assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest({...job,operation}))),{...job,operation});for(const patch of [{jobId:'bad'},{jobId:null},{platformId:base.platformId},{providers:[]},{memberId:'123'},{streakDays:3},{lookbackDays:7},{clientRequestId:base.clientRequestId},{sql:'select'}])assert.throws(()=>h.api.validateAdminLiveRequest({...job,operation,...patch}));}
 const members={...job,operation:'members',streakDays:3,memberId:'synthetic-id',offset:20,limit:20};
 for(const streakDays of [3,5,10])assert.equal(h.api.validateAdminLiveRequest({...members,streakDays}).streakDays,streakDays);
 for(const patch of [{streakDays:undefined},{streakDays:null},{streakDays:'3'},{streakDays:4},{offset:-1},{limit:1000},{memberId:'\n'},{threshold:10}])assert.throws(()=>h.api.validateAdminLiveRequest({...members,...patch}));
 for(const operation of ['streaks','streakMembers'])assert.throws(()=>h.api.validateAdminLiveRequest({...base,action:'submissionAnalysis',operation}));
 await h.api.adminLiveRequest(session,base);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_submission_streak');assert.deepEqual(JSON.parse(h.calls[0].init.body).p_request,Object.fromEntries(Object.entries(base).filter(([key])=>key!=='action')));
 await h.api.adminLiveRequest(session,members,undefined,{assigned:true,page:'events'});assert.deepEqual(JSON.parse(h.calls[1].init.body),{p_page:'events',p_request:members});assert.equal(h.calls[1].init.cache,'no-store');
});

test('consecutive job failures expose a bounded actionable message without server internals',async()=>{
 for(const [message,expected] of [['analysis_expired','已过期'],['analysis_busy','正在计算'],['analysis_job_denied','查看权限'],['analysis_not_ready','尚未完成'],['analysis_nonce_conflict','筛选已改变'],['analysis_job_limit','任务较多'],['statement timeout private detail','进度保留']]){
  const h=load({fetch:async()=>({ok:false,status:400,json:async()=>({message})})});await assert.rejects(h.api.adminLiveRequest(session,{action:'submissionStreak',operation:'step',jobId:query.platformId}),error=>error.message.includes(expected)&&!error.message.includes('private'));
 }
});


test('pending analysis validates inclusive daily ranges and uses only the authenticated snapshot-analysis RPC',async()=>{
 const request={action:'pendingAnalysis',startDate:'2026-09-01',endDate:'2026-09-30',platformIds:[query.platformId],providers:['ExamplePay']},h=load();
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(request))),request);
 for(const patch of [{startDate:'2026-02-30'},{endDate:'2026-02-30'},{startDate:'1999-12-31'},{startDate:'2026-09-01T00:00:00Z'},{endDate:null},{startDate:'2026-10-01'},{endDate:'2026-10-02'},{platformIds:[]},{platformIds:[query.platformId,query.platformId]},{platformIds:['report:untrusted']},{platformIds:['aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa','AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA']},{platformIds:Array(251).fill(query.platformId)},{providers:[null]},{providers:['']},{providers:[' ExamplePay']},{providers:['X\nY']},{providers:['X'.repeat(201)]},{providers:['ExamplePay','ExamplePay']},{providers:Array(251).fill('ExamplePay')},{date:'2026-09-30'},{startAt:query.startAt},{endAt:query.endAt},{country:'IN'},{direction:'withdraw'},{scope:'all'},{sql:'select 1'},{rpc:'another_endpoint'}])assert.throws(()=>h.api.validateAdminLiveRequest({...request,...patch}),JSON.stringify(patch));
 assert.doesNotThrow(()=>h.api.validateAdminLiveRequest({...request,endDate:'2026-10-01',providers:[]}),'31 inclusive days accepted');
 assert.doesNotThrow(()=>h.api.validateAdminLiveRequest({...request,startDate:request.endDate}),'one day accepted');
 assert.doesNotThrow(()=>h.api.validateAdminLiveRequest({...request,startDate:'2024-02-29',endDate:'2024-02-29'}),'actual leap day accepted');
 const signal=new AbortController().signal;await h.api.adminLiveRequest(session,request,signal);
 assert.equal(h.calls.length,1);assert.equal(h.authCalls.length,1);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_live_pending_analysis');
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:{startDate:request.startDate,endDate:request.endDate,platformIds:request.platformIds,providers:request.providers}});
 assert.equal(h.calls[0].init.signal,signal);assert.equal(h.calls[0].init.headers.Authorization,'Bearer offline-fresh-token');assert.equal(h.calls[0].init.cache,'no-store');
});

test('pending analysis failures preserve missing-data and permission distinctions without exposing source errors',async()=>{
 const request={action:'pendingAnalysis',startDate:'2026-09-20',endDate:'2026-09-26',platformIds:[query.platformId]};
 for(const [status,message,expected]of[[504,'57014 private statement','代付中分析读取超时'],[403,'scope_denied','代付中查看权限'],[403,'platform_denied','代付中查看权限'],[400,'mixed_currency','同一币种'],[500,'private snapshot row and token','正式数据查询未完成']]){
  const h=load({fetch:async()=>({ok:false,status,json:async()=>({message})})});
  await assert.rejects(h.api.adminLiveRequest(session,request),error=>error.message.includes(expected)&&!/private|token/.test(error.message));
 }
});


test('rate source mode uses only minimal verified scope metadata; missing metadata fails closed',()=>{
 const h=load();const run=scope=>{const html=h.api.makeAdminLiveDocument('<!doctype html><html><head></head><body></body></html>','scope-channel',undefined,scope),ctx={window:null,parent:{postMessage(){}},Map,Error,URL,setTimeout,clearTimeout,addEventListener(){},document:{}};ctx.window=ctx;vm.runInNewContext([...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)][0][1],ctx);return {html,scope:JSON.parse(JSON.stringify(ctx.hensemDataScope))};};
 assert.deepEqual(run().scope,{mode:'selected',identity:'unverified'});
 const verified=run({mode:'all',identity:'synthetic:all',access_token:'forbidden-token',password:'forbidden-password'});assert.deepEqual(verified.scope,{mode:'all',identity:'synthetic:all'});assert.doesNotMatch(verified.html,/forbidden-token|forbidden-password/);
 const escaped=run({mode:'selected',identity:'<script>\u2028test'});assert.equal(escaped.scope.identity,'<script>\u2028test');assert.equal((escaped.html.match(/<script>/g)||[]).length,1);
});

const kycRequest={action:'depositStatistics',section:'kyc',country:'印度',dimension:'platform',kycStatus:'all',processing:'all',matchStatus:'all',dateMode:'range',startAt:'2026-10-12T00:00:00.000Z',endAt:'2026-10-12T23:59:59.000Z',offset:0,limit:20};
test('KYC owner and legacy read use one fixed endpoint, unchanged filters and fresh auth',async()=>{
 for(const context of [undefined,{assigned:false,page:'deposit_statistics'}]){
  const h=load(),controller=new AbortController(),q={...kycRequest,platform:'MAANWIN',provider:'Pay',query:'000-RC'};
  await h.api.adminLiveRequest(session,q,controller.signal,context);
  assert.equal(h.calls.length,1);assert.equal(h.authCalls.length,1);
  const {url,init}=h.calls[0];assert.equal(url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_deposit_kyc');
  assert.deepEqual(JSON.parse(init.body),{p_page:null,p_request:Object.fromEntries(Object.entries(q).filter(([key])=>key!=='action'))});
  assert.equal(init.headers.Authorization,'Bearer offline-fresh-token');assert.equal(init.headers.apikey,'offline-public-key');assert.equal(init.signal,controller.signal);assert.equal(init.cache,'no-store');assert.equal(init.redirect,'error');assert.equal(init.method,'POST');assert.equal(q.action,'depositStatistics');
 }
});
test('KYC assigned read passes its original page to the invoker endpoint without overriding context',async()=>{
 for(const page of ['deposit_statistics','deposit_tracking']){
  const h=load();await h.api.adminLiveRequest(session,kycRequest,undefined,{assigned:true,page});
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_deposit_kyc');
  assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_page:page,p_request:Object.fromEntries(Object.entries(kycRequest).filter(([key])=>key!=='action'))});
 }
});
test('all non-KYC deposit sections retain their existing owner RPC and assigned gateway',async()=>{
 for(const section of [undefined,'summary','details','providers','daily']){
  const q={action:'depositStatistics',dateMode:'all',country:'IN',offset:0,limit:20,...(section?{section}:{})};
  const owner=load();await owner.api.adminLiveRequest(session,q);
  assert.equal(owner.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_deposit_statistics');assert.deepEqual(JSON.parse(owner.calls[0].init.body),{p_request:Object.fromEntries(Object.entries(q).filter(([key])=>key!=='action'))});
  const assigned=load();await assigned.api.adminLiveRequest(session,q,undefined,{assigned:true,page:'deposit_statistics'});
  assert.equal(assigned.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_execute');assert.deepEqual(JSON.parse(assigned.calls[0].init.body),{p_page:'deposit_statistics',p_request:q});
 }
});
test('KYC endpoint failures are sanitized and never retry through an old owner or assigned endpoint',async()=>{
 for(const context of [undefined,{assigned:true,page:'deposit_statistics'}])for(const [status,message,expected]of [[403,'role_permission_denied PRIVATE_SENTINEL',/当前角色/],[401,'PRIVATE_SENTINEL',/未获授权/],[404,'PGRST202 PRIVATE_SENTINEL',/未完成/],[504,'57014 PRIVATE_SENTINEL',/读取超时/]]){
  const h=load({fetch:async()=>({ok:false,status,json:async()=>({message})})});
  await assert.rejects(h.api.adminLiveRequest(session,kycRequest,undefined,context),e=>expected.test(e.message)&&!e.message.includes('PRIVATE_SENTINEL'));
  assert.equal(h.calls.length,1);assert(h.calls[0].url.endsWith('/dashboard_admin_deposit_kyc'));
 }
});
test('queued KYC reads keep the captured page and use the fresh assigned routing context',async()=>{
 const waiting=deferred(),h=load({fetch:()=>waiting.promise});let access={mode:'owner',permissions:[],canView:true};
 const b=bridge(h,{roleAccess:()=>access});
 for(let i=0;i<5;i++){const e=b.event('kyc_'+i,kycRequest);e.data.page='deposit_statistics';h.send(e);}
 await flush();assert.equal(h.calls.length,4);assert(h.calls.every(c=>JSON.parse(c.init.body).p_page===null));
 access={mode:'assigned',permissions:['deposit_statistics.view','deposit_statistics.query'],canView:true};waiting.resolve({ok:true,json:async()=>({rows:[],total:0})});await flush();await flush();
 assert.equal(h.calls.length,5);assert.equal(h.calls[4].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_deposit_kyc');assert.equal(JSON.parse(h.calls[4].init.body).p_page,'deposit_statistics');assert.equal(b.replies.length,5);assert.equal(h.timers.size,0);b.cleanup();
});
test('KYC invalid payloads and page contexts fail before authentication or fetch',async()=>{
 for(const patch of [{section:'KYC'},{section:null},{p_page:'deposit_statistics'},{action:'dashboard_admin_deposit_kyc'}]){
  const h=load();await assert.rejects(h.api.adminLiveRequest(session,{...kycRequest,...patch}));assert.equal(h.calls.length,0);assert.equal(h.authCalls.length,0);
 }
 for(const page of ['',undefined,'deposit_statistics/other']){
  const h=load();await assert.rejects(h.api.adminLiveRequest(session,kycRequest,undefined,{assigned:true,page}));assert.equal(h.calls.length,0);assert.equal(h.authCalls.length,0);
 }
});
test('KYC cancellation and changed sessions retain the existing transport guards',async()=>{
 const before=load(),controller=new AbortController();controller.abort();await assert.rejects(before.api.adminLiveRequest(session,kycRequest,controller.signal));assert.equal(before.calls.length,0);assert.equal(before.authCalls.length,0);
 const auth=deferred(),during=load({ensure:()=>auth.promise}),signal=new AbortController();const read=during.api.adminLiveRequest(session,kycRequest,signal.signal);signal.abort();auth.resolve({...session,access_token:'offline-fresh-token'});await assert.rejects(read);assert.equal(during.calls.length,0);
 const changed=load({ensure:async current=>({...current,user:{id:'different-user'}})});await assert.rejects(changed.api.adminLiveRequest(session,kycRequest));assert.equal(changed.calls.length,0);
});
test('KYC filters retain authenticated validation and strict ISO contract on the dedicated endpoint',async()=>{
 const h=load(),q={action:'depositStatistics',section:'kyc',dimension:'platform',country:'IN',dateMode:'range',startAt:'2026-09-01T00:00:00Z',endAt:'2026-09-30T23:59:59Z',kycStatus:'unknown',processing:'rejected',matchStatus:'exact_unique',query:'SYNTHETIC',platform:'RAJALOTTERY',provider:'Pay',offset:0,limit:20};
 await h.api.adminLiveRequest(session,q);assert(h.calls[0].url.endsWith('/rpc/dashboard_admin_deposit_kyc'));const body=JSON.parse(h.calls[0].init.body),p=body.p_request;assert.equal(body.p_page,null);assert.equal(p.section,'kyc');assert.equal(p.dimension,'platform');assert.equal(p.action,undefined);assert.equal(h.authCalls.length,1);
 for(const change of [{dimension:null},{dimension:{}},{dimension:[]},{kycStatus:'YES'},{processing:0},{matchStatus:'paid'},{query:[]},{from:'2026-09-01'},{sourceKind:'portal'},{raw:true},{dateMode:null},{startAt:'2026-02-30T00:00:00Z'},{section:{toString:()=> 'kyc'}}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...change}));
 for(const section of [null,{},[],0])assert.throws(()=>h.api.validateAdminLiveRequest({action:'depositStatistics',section}));
});

test('deposit unresolved filtering reaches the existing authorized detail gateway with strict enum validation',async()=>{
 const h=load(),q={action:'depositStatistics',section:'details',followupState:'unresolved',dateMode:'all',country:'IN',limit:20,offset:20};
 await h.api.adminLiveRequest(session,q,undefined,{assigned:true,page:'deposit_statistics'});
 assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_execute');assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_page:'deposit_statistics',p_request:q});
 for(const followupState of ['all','received','unresolved'])assert.equal(h.api.validateAdminLiveRequest({...q,followupState}).followupState,followupState);
 for(const followupState of [null,{},0,'pending','unresolved\n'])assert.throws(()=>h.api.validateAdminLiveRequest({...q,followupState}));
});

test('reconciliation platform directory retains refreshed owner RPC and assigned-page authorization',async()=>{
 const q={action:'workorderRecords',view:'missing',operation:'reconciliationPlatforms',country:'IN',filters:{dateBasis:'submission',issueKind:'deposit'}};
 const h=load();await h.api.adminLiveRequest(session,q);
 assert.equal(h.authCalls.length,1);assert(h.calls[0].url.endsWith('/rpc/dashboard_admin_live_workorder_records'));
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_request:{view:'missing',operation:q.operation,country:'IN',filters:q.filters}});
 const assigned=load();await assigned.api.adminLiveRequest(session,q,undefined,{assigned:true,page:'workorder_reconciliation'});
 assert(assigned.calls[0].url.endsWith('/rpc/dashboard_admin_execute'));
 assert.deepEqual(JSON.parse(assigned.calls[0].init.body),{p_page:'workorder_reconciliation',p_request:q});
 for(const patch of [{view:'records'},{country:'PK'},{offset:0},{filters:{dateBasis:'submission',issueKind:'deposit',team:'M8'}}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...patch}));
});

test('member invalid-order drilldown validates exact member/day and retains the scoped detail gateway',async()=>{
 const h=load(),q={action:'submissionAnalysis',platformId:query.platformId,startAt:query.startAt,endAt:query.endAt,direction:'charge',operation:'memberOrders',memberId:'synthetic-member',day:'2026-09-22',threshold:15,level:'all',providers:['Synthetic Pay'],currency:'INR',limit:100,offset:0};
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(q))),q);
 await h.api.adminLiveRequest(session,q,undefined,{assigned:true,page:'events'});assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_page:'events',p_request:q});
 for(const patch of [{memberId:undefined},{memberId:null},{memberId:' '},{memberId:' padded'},{day:undefined},{day:null},{day:'2026-02-30'},{day:'2026-09-22T00:00:00Z'},{day:1},{memberId:'bad\n'},{limit:500},{amount:100}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...patch}));
 for(const operation of ['summary','members'])assert.throws(()=>h.api.validateAdminLiveRequest({...q,operation}));
 assert.match(sourceText,/\['submissionAnalysis','submissionStreak'\][^\n]+\['members','memberOrders'\]\.includes\(request.operation\)/);
});


test('suspending a retained frame cancels active and queued promises once without delivering late data',async()=>{
 const waiting=deferred(),h=load({fetch:()=>waiting.promise}),b=bridge(h,{cancelPendingOnDispose:true});
 for(let i=0;i<6;i++)h.send(b.event('suspend_'+i));await flush();assert.equal(h.calls.length,4);
 b.cleanup();b.cleanup();assert.equal(h.listeners.size,0);assert.equal(h.timers.size,0);assert.equal(b.replies.length,6);assert(b.replies.every(r=>r.data.code==='ADMIN_LIVE_CANCELLED'&&!r.data.result));assert(h.calls.every(c=>c.init.signal.aborted));
 waiting.resolve({ok:true,json:async()=>({private:'late'})});await flush();assert.equal(b.replies.length,6);assert.equal(h.calls.length,4);
});

test('recovery export rechecks exact page plus view/query/detail/export grants in the host before transport',async()=>{
 const q={action:'depositStatistics',section:'recovery',view:'details',dateMode:'all',offset:0,limit:50,export:true};
 for(const missing of ['view','query','detail','export','page','context']){
  const h=load(),permissions=['view','query','detail','export'].filter(k=>k!==missing).map(k=>'deposit_statistics.'+k),b=bridge(h,{roleAccess:()=>missing==='context'?null:{mode:'assigned',canView:true,permissions}}),event=b.event('recovery_denied',q);event.data.page=missing==='page'?'deposit_tracking':'deposit_statistics';h.send(event);await flush();assert.equal(h.calls.length,0);assert.match(b.replies[0].data.error,/权限/);b.cleanup();
 }
 const h=load(),b=bridge(h,{roleAccess:()=>({mode:'assigned',canView:true,permissions:['view','query','detail','export'].map(k=>'deposit_statistics.'+k)})}),event=b.event('recovery_allowed',q);event.data.page='deposit_statistics';h.send(event);await flush();assert.equal(h.calls.length,1);assert.match(h.calls[0].url,/dashboard_admin_execute$/);assert.equal(JSON.parse(h.calls[0].init.body).p_request.export,true);b.cleanup();
});

test('trusted access denials carry safe categories without exposing backend details',async()=>{
 const cases=[[401,{message:'PRIVATE_SQL role_denied timeout'},'session'],[403,{code:'application_session_denied',message:'PRIVATE_SQL'},'session'],[403,{code:'ip_denied',message:'PRIVATE_SQL'},'session'],[403,{message:'account_disabled'},'session'],[403,{message:'role_permission_denied'},'permission'],[403,{code:'42501',message:'channel_status_role_denied'},'permission'],[403,{code:'42501',message:'assigned_role_required'},'permission'],[400,{message:'scope_denied'},'permission'],[403,{message:'PRIVATE_SQL'},'session']];
 for(const [status,body,kind]of cases){const denied=[],h=load({fetch:async()=>({ok:false,status,json:async()=>body})}),b=bridge(h,{onAccessDenied:value=>denied.push(value)});h.send(b.event());await flush();assert.deepEqual(denied,[kind]);assert.equal(b.replies[0].data.code,'ADMIN_LIVE_'+(kind==='session'?'SESSION':'PERMISSION')+'_DENIED');assert.doesNotMatch(JSON.stringify(b.replies),/PRIVATE_|role_permission_denied|scope_denied/);assert.equal(h.listeners.size,0);assert.equal(h.calls.length,1);assert.equal(h.timers.size,0);b.cleanup();}
 for(const error of [new DashboardHttpError('PRIVATE_AUTH',401,'refresh_invalid'),new DashboardHttpError('PRIVATE_AUTH',403,'account_disabled'),new DashboardHttpError('PRIVATE_AUTH',0,'session_logged_out')]){const h=load({ensure:async()=>{throw error}}),b=bridge(h);h.send(b.event());await flush();assert.equal(b.replies[0].data.code,'ADMIN_LIVE_SESSION_DENIED');assert.equal(h.calls.length,0);assert.doesNotMatch(JSON.stringify(b.replies),/PRIVATE_AUTH/);b.cleanup();}
});

test('current denial stops all document tabs and queued reads once; sibling late results cannot refill the epoch',async()=>{
 const waits=[],denials=[],h=load({fetch:async()=>{const wait=deferred();waits.push(wait);return wait.promise}}),b=bridge(h,{cancelPendingOnDispose:true,onAccessDenied:kind=>denials.push(kind)});
 for(let i=0;i<6;i++){const event=b.event('tab_'+i);event.data.page=['overview','providers','time'][i%3];h.send(event);}await flush();assert.equal(waits.length,4);waits[0].resolve({ok:false,status:403,json:async()=>({message:'role_permission_denied'})});await flush();assert.deepEqual(denials,['permission']);assert.equal(h.listeners.size,0);assert.equal(b.replies.length,6);assert.equal(b.replies[0].data.code,'ADMIN_LIVE_PERMISSION_DENIED');assert(b.replies.slice(1).every(reply=>reply.data.code==='ADMIN_LIVE_CANCELLED'));assert(h.calls.every(call=>call.init.signal.aborted));
 for(const wait of waits.slice(1))wait.resolve({ok:true,json:async()=>({marker:'PRIVATE_LATE_RESULT'})});await flush();h.send(b.event('after_denial'));await flush();assert.equal(h.calls.length,4);assert.equal(b.replies.length,6);assert.equal(denials.length,1);assert.equal(h.timers.size,0);assert.doesNotMatch(JSON.stringify(b.replies),/PRIVATE_LATE_RESULT/);b.cleanup();
});

test('cancelled or replaced request denials never revoke a newer authorized document',async()=>{
 for(const replace of [false,true]){const old=deferred(),denials=[],h=load({fetch:async()=>h.calls.length===1?old.promise:{ok:true,json:async()=>({total:9})}}),b=bridge(h,{onAccessDenied:kind=>denials.push(kind)});h.send(b.event('old'));await flush();if(replace)b.replaceSource({});else h.send({...b.event('old'),data:{type:h.api.LIVE_CANCEL,id:'old',channel:'offline-channel'}});old.resolve({ok:false,status:403,json:async()=>({code:'application_session_denied'})});await flush();assert.deepEqual(denials,[]);assert(!b.replies.some(reply=>reply.data.code==='ADMIN_LIVE_SESSION_DENIED'));if(!replace){h.send(b.event('fresh'));await flush();assert.equal(b.replies.at(-1).data.result.total,9);}b.cleanup();}
});

test('frame fails closed only on controlled host access codes and cannot send a retry storm',async()=>{
 for(const code of ['ADMIN_LIVE_SESSION_DENIED','ADMIN_LIVE_PERMISSION_DENIED']){const h=iframeHarness(),pending=h.ctx.hensemLiveRequest(query),rejected=assert.rejects(pending,error=>error.code===code);h.reply(h.messages[0].data,{error:'正式数据读取未获授权，或会话已失效',code});await rejected;assert.equal(h.ctx.hensemRoleAccess.canView,false);assert.equal(h.ctx.hensemDataScope.identity,'');for(let i=0;i<5;i++)await assert.rejects(h.ctx.hensemLiveRequest(query),error=>error.code===code);assert.equal(h.messages.length,1);assert.equal(h.timers.size,0);}
 const h=iframeHarness(),pending=h.ctx.hensemLiveRequest(query),rejected=assert.rejects(pending);h.reply(h.messages[0].data,{error:'Synthetic 403 permission timeout'});await rejected;const again=h.ctx.hensemLiveRequest(query);assert.equal(h.messages.length,2);h.reply(h.messages[1].data,{result:{total:4}});assert.equal((await again).total,4);
});

test('collector restart requires a scoped instance, current page and explicit management rights', async () => {
 const instance='ad'.repeat(16);
 const request={action:'collectorControl',operation:'requestRestart',deviceId:query.platformId,taskId:'demo',expectedRevision:5,restartInstance:instance};
 const h=load({fetch:async()=>({ok:true,status:200,json:async()=>({ok:true,revision:6})})});
 for(const patch of [{expectedRevision:-1},{expectedRevision:0.1},{expectedRevision:1e20},{expectedRevision:'1'},
    {restartInstance:null},{restartInstance:undefined},{restartInstance:[instance]},{restartInstance:instance.toUpperCase()},
    {deviceId:'invalid'},{taskId:'x/y'},{desiredState:'running'},{command:'noop'}]){
  assert.throws(()=>h.api.validateCollectorControlRequest({...request,...patch}));
 }
 const permissions=['collector_control.view'];
 const b=bridge(h,{roleAccess:()=>({mode:'assigned',canView:true,permissions})});
 const send=async(id,page)=>{const evt=b.event(id,request);evt.data.page=page;h.send(evt);await flush()};
 await send('viewer','collector_control');assert.equal(h.calls.length,0);
 permissions.push('collector_control.edit');
 await send('elsewhere','overview');assert.equal(h.calls.length,0);
 await send('editor','collector_control');assert.equal(h.calls.length,1);
 assert(h.calls[0].url.endsWith('/api/collector-control'));
 const {operation,action,...params}=request;
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{action:'setDesired',desiredState:'running',...params});
 assert.equal(b.replies.at(-1).data.result.revision,6);
 b.cleanup();
});

test('shared Edge readers distinguish session/IP/account denial from action permissions',async()=>{
 const requests=[{action:'portalOperationLogs',country:'印度',filters:{from:'2026-09-01',to:'2026-09-27'},limit:20,offset:0},{action:'collectorControl',operation:'overview'}];
 for(const request of requests)for(const [status,code,expected]of [[401,'unknown','ADMIN_LIVE_SESSION_DENIED'],[403,'ip_denied','ADMIN_LIVE_SESSION_DENIED'],[403,'account_disabled','ADMIN_LIVE_SESSION_DENIED'],[403,'role_denied','ADMIN_LIVE_PERMISSION_DENIED']]){
  const h=load({fetch:async()=>({ok:false,status,json:async()=>({code,message:'PRIVATE_EDGE_DETAIL'})})});await assert.rejects(h.api.adminLiveRequest(session,request),error=>error.code===expected&&!error.message.includes('PRIVATE_'));assert.equal(h.calls.length,1);assert.equal(h.authCalls.length,1);
 }
});


test('ordinary role conflicts and denial-like text do not become access revocations',async()=>{
 for(const message of ['role_version_conflict','role_changed','Synthetic role_permission_denied detail','Synthetic scope_denied detail']){
  const denied=[],h=load({fetch:async()=>({ok:false,status:400,json:async()=>({message})})}),b=bridge(h,{onAccessDenied:value=>denied.push(value)});h.send(b.event());await flush();assert.equal(b.replies[0].data.code,undefined);assert.deepEqual(denied,[]);assert.equal(h.listeners.size,1);assert.equal(h.calls.length,1);b.cleanup();
 }
});


test('a renewed session supersedes an older token denial while the actual refreshed authority still revokes',async()=>{
 for(const internallyRefreshed of [false,true]){
  const old=deferred(),denied=[];let current=session;
  const h=load({ensure:async input=>internallyRefreshed?{...input,access_token:'new-token'}:input,fetch:async()=>h.calls.length===1?old.promise:{ok:true,json:async()=>({total:8})}}),b=bridge(h,{session:()=>current,onAccessDenied:kind=>denied.push(kind)});
  h.send(b.event('old'));await flush();current={...session,access_token:'new-token',refresh_token:'new-refresh'};h.send(b.event('fresh'));await flush();assert.equal(b.replies.at(-1).data.result.total,8);old.resolve({ok:false,status:401,json:async()=>({code:'application_session_denied'})});await flush();
  assert.equal(b.replies.find(x=>x.data.id==='old').data.code,internallyRefreshed?'ADMIN_LIVE_SESSION_DENIED':'ADMIN_LIVE_CANCELLED');assert.deepEqual(denied,internallyRefreshed?['session']:[]);b.cleanup();
 }
});

test('a delayed old ensure response cannot overwrite a newer verified session authority',async()=>{
 const held=deferred(),denied=[];let ensures=0;
 const h=load({ensure:async input=>++ensures===1?held.promise:{...input,access_token:'newest-token'},fetch:async()=>h.calls.length===1?{ok:true,json:async()=>({total:12})}:{ok:false,status:401,json:async()=>({code:'application_session_denied'})}}),b=bridge(h,{onAccessDenied:kind=>denied.push(kind)});
 h.send(b.event('old_auth'));await flush();h.send(b.event('current_auth'));await flush();assert.equal(b.replies[0].data.result.total,12);held.resolve({...session,access_token:'obsolete-token'});await flush();assert.deepEqual(denied,[]);assert.equal(b.replies.at(-1).data.code,'ADMIN_LIVE_CANCELLED');b.cleanup();
});

test('published snapshot validates native ids and local civil input and routes one fresh read',async()=>{
 const q={action:'providerSnapshot',version:1,platformIds:['AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'],startAt:'2026-10-14T00:00:00',endAt:'2026-10-14T23:59:59',direction:'charge',status:'all',currency:'INR',components:['orders','submission','intake']};
 const h=load();await h.api.adminLiveRequest(session,q);assert.equal(h.calls.length,1);assert.equal(h.authCalls.length,1);assert(h.calls[0].url.endsWith('/dashboard_admin_provider_snapshot'));const req=JSON.parse(h.calls[0].init.body).p_request;assert.equal(req.platformIds[0],q.platformIds[0].toLowerCase());assert.equal(req.export,false);assert.equal(req.startAt,q.startAt);assert(!('action'in req));
 await h.api.adminLiveRequest(session,{...q,export:true},undefined,{assigned:true,page:'providers'});assert(h.calls[1].url.endsWith('/dashboard_admin_execute'));assert.equal(JSON.parse(h.calls[1].init.body).p_page,'providers');assert.equal(JSON.parse(h.calls[1].init.body).p_request.action,'providerSnapshot');assert.equal(h.authCalls.length,2);
 await h.api.adminLiveRequest(session,{...q,version:2});assert.equal(JSON.parse(h.calls[2].init.body).p_request.version,2);await h.api.adminLiveRequest(session,{...q,version:2},undefined,{assigned:true,page:'providers'});assert.equal(JSON.parse(h.calls[3].init.body).p_request.version,2);
 for(const patch of [{platformIds:[]},{platformIds:[q.platformIds[0],q.platformIds[0].toLowerCase()]},{platformIds:['91CLUB']},{startAt:q.startAt+'Z'},{endAt:'2026-02-30T23:59:59'},{components:['orders','orders']},{components:['workorders']},{components:[]},{version:3},{version:'2'},{export:'true'},{providers:['Pay']},{source:'ar'},{startAt:'2026-10-14T00:00:00.1'}])assert.throws(()=>h.api.validateAdminLiveRequest({...q,...patch}));
});
test('snapshot host requires providers page and current query/export authority',async()=>{
 const q={action:'providerSnapshot',version:1,platformIds:['11111111-1111-4111-8111-111111111111'],startAt:'2026-10-14T00:00:00',endAt:'2026-10-14T23:59:59',direction:'charge',status:'all',currency:'INR',components:['orders']};
 for(const [page,permissions,exportFlag]of [['events',['providers.view','providers.query'],false],['providers',['providers.view'],false],['providers',['providers.view','providers.query'],true]]){
  const h=load(),b=bridge(h,{roleAccess:()=>({mode:'assigned',canView:true,permissions})}),event=b.event('snapshot', {...q,export:exportFlag});event.data.page=page;h.send(event);await flush();assert.equal(h.calls.length,0);assert.match(b.replies[0].data.error,/快照核验权限/);b.cleanup();
 }
 const h=load(),b=bridge(h,{roleAccess:()=>({mode:'owner',canView:true,permissions:[]})}),event=b.event('snapshot',q);event.data.page='providers';h.send(event);await flush();assert.equal(h.calls.length,1);b.cleanup();
});
test('snapshot URL switch exposes only a boolean and ordinary URL is inactive',()=>{
 const h=load();h.target.location={origin:'https://dashboard.invalid',pathname:'/',hash:'#admin/providers'};assert.match(h.api.makeAdminLiveDocument('<!doctype html><html></html>','shadow-nonce'),/HENSEM_PROVIDER_SNAPSHOT_SHADOW=false/);
 h.target.location.search='?providerSnapshotShadow=1&secret=DO_NOT_INJECT';const html=h.api.makeAdminLiveDocument('<!doctype html><html></html>','shadow-nonce');assert.match(html,/HENSEM_PROVIDER_SNAPSHOT_SHADOW=true/);assert(!html.includes('DO_NOT_INJECT'));
});

test('prepared statistics validate independent clocks and never accept recursive or identity detail batches',()=>{
 const h=load(),q={...query,action:'aggregate',view:'providers',successStartAt:'2026-09-20T00:00:00Z',successEndAt:'2026-09-21T00:00:00Z',successBasis:'source_updated'},batch={action:'aggregatePrepared',requests:[q]};
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(batch))),batch);
 for(const patch of [{requests:[]},{requests:Array(51).fill(q)},{requests:[batch]},{requests:[{...q,action:'details'}]},{requests:[{...q,memberId:'x'}]},{requests:[{...q,successBasis:'ingested'}]},{requests:[{...q,successStartAt:undefined}]},{requests:[{...q,successEndAt:q.successStartAt}]},{requests:[{...q,successStartAt:'2026-02-30T00:00:00Z'}]},{requests:[{...q,successEndAt:'2026-12-30T00:00:00Z'}]},{page:'providers'}])assert.throws(()=>h.api.validateAdminLiveRequest({...batch,...patch}));
 // A valid new clock is never allowed into the unmodified raw endpoint.
 assert.throws(()=>h.api.validateAdminLiveRequest(q));
});
test('prepared statistics keep the originating page in both owner and assigned RPC routes',async()=>{
 const h=load(),request={action:'aggregatePrepared',requests:[{...query,action:'aggregate',view:'providers'}]};
 await h.api.adminLiveRequest(session,request,undefined,{assigned:false,page:'overview'});
 assert.equal(h.calls[0].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_aggregate_prepared');
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_page:'overview',p_request:{requests:request.requests}});
 await h.api.adminLiveRequest(session,request,undefined,{assigned:true,page:'success_analysis'});
 assert.equal(h.calls[1].url,'https://offline.invalid/rest/v1/rpc/dashboard_admin_execute');
 assert.deepEqual(JSON.parse(h.calls[1].init.body),{p_page:'success_analysis',p_request:request});
 await assert.rejects(h.api.adminLiveRequest(session,request,undefined,{assigned:false,page:'access'}),/统计页面无效/);
 assert.equal(h.calls.length,2);
});

test('prepared v2 and explicit refresh survive both authorized routes while malformed version controls are rejected',async()=>{
 const h=load(),request={action:'aggregatePrepared',publicationVersion:2,forceRefresh:true,requests:[{...query,action:'aggregate',view:'providers'}]};
 assert.deepEqual(JSON.parse(JSON.stringify(h.api.validateAdminLiveRequest(request))),request);
 for(const patch of [{publicationVersion:1},{publicationVersion:3},{publicationVersion:undefined},{forceRefresh:1},{forceRefresh:'true'}])assert.throws(()=>h.api.validateAdminLiveRequest({...request,...patch}));
 await h.api.adminLiveRequest(session,request,undefined,{assigned:false,page:'overview'});assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_page:'overview',p_request:{publicationVersion:2,forceRefresh:true,requests:request.requests}});
 await h.api.adminLiveRequest(session,request,undefined,{assigned:true,page:'success_analysis'});assert.deepEqual(JSON.parse(h.calls[1].init.body),{p_page:'success_analysis',p_request:request});
});


for(const freshRequest of [false,true])test('late successful previous-account read cannot reach the current frame '+(freshRequest?'after new-account query':'before new-account query'),async()=>{
 const old=deferred(),denied=[];let current=session;
 const h=load({ensure:async input=>input,fetch:async()=>h.calls.length===1?old.promise:{ok:true,json:async()=>({total:8})}}),b=bridge(h,{session:()=>current,onAccessDenied:kind=>denied.push(kind)});
 h.send(b.event('old'));await flush();current={...session,user:{id:'another-offline-user'},access_token:'new-token',refresh_token:'new-refresh'};
 if(freshRequest){h.send(b.event('fresh'));await flush();assert.equal(b.replies.at(-1).data.result.total,8);}
 old.resolve({ok:true,json:async()=>({private:'obsolete-account-result'})});await flush();
 const reply=b.replies.find(x=>x.data.id==='old');assert.equal(reply.data.code,'ADMIN_LIVE_CANCELLED');assert.equal(reply.data.result,undefined);assert(!JSON.stringify(b.replies).includes('obsolete-account-result'));assert.deepEqual(denied,[]);
 h.send(b.event('still-current'));await flush();assert.equal(b.replies.at(-1).data.result.total,8);assert.equal(b.replies.filter(x=>x.data.id==='old').length,1);assert.equal(h.timers.size,0);b.cleanup();
});
for(const propagated of [false,true])test('concurrent same-account successful read survives another verified refresh '+(propagated?'after session event':'before session event'),async()=>{
 const old=deferred(),denied=[];let current=session,ensures=0;
 const h=load({ensure:async input=>++ensures===1?input:{...input,access_token:'new-token',refresh_token:'new-refresh'},fetch:async()=>h.calls.length===1?old.promise:{ok:true,json:async()=>({total:8})}}),b=bridge(h,{session:()=>current,onAccessDenied:kind=>denied.push(kind)});
 h.send(b.event('older-read'));await flush();if(propagated)current={...session,access_token:'new-token',refresh_token:'new-refresh'};h.send(b.event('refreshed-read'));await flush();assert.equal(b.replies.at(-1).data.result.total,8);
 old.resolve({ok:true,json:async()=>({total:7})});await flush();assert.equal(b.replies.find(x=>x.data.id==='older-read').data.result.total,7);assert.deepEqual(denied,[]);assert.equal(h.calls.length,2);assert.equal(h.timers.size,0);b.cleanup();
});
test('successful token refresh owned by the same request is deliverable after its session propagates',async()=>{
 const pending=deferred();let current=session;
 const h=load({ensure:async input=>({...input,access_token:'renewed-token'}),fetch:()=>pending.promise}),b=bridge(h,{session:()=>current});
 h.send(b.event('owned-refresh'));await flush();current={...session,access_token:'renewed-token'};pending.resolve({ok:true,json:async()=>({total:7})});await flush();assert.equal(b.replies[0].data.result.total,7);assert.equal(b.replies[0].data.code,undefined);b.cleanup();
});
for(const [status,code]of[[500,'XX000'],[500,'57014'],[504,'57014']])test('HTTP '+status+' '+code+' is a retryable read failure without revoking the document session',async()=>{
 const denied=[],h=load({ensure:async input=>input,fetch:async()=>h.calls.length===1?{ok:false,status,json:async()=>({code,message:'PRIVATE_DIAGNOSTIC'})}:{ok:true,json:async()=>({total:13})}}),b=bridge(h,{onAccessDenied:kind=>denied.push(kind)});
 h.send(b.event('failed'));await flush();const first=b.replies[0].data;assert(first.error);assert(!['ADMIN_LIVE_SESSION_DENIED','ADMIN_LIVE_PERMISSION_DENIED'].includes(first.code));assert.equal(first.result,undefined);assert.deepEqual(denied,[]);assert.doesNotMatch(JSON.stringify(first),/PRIVATE_DIAGNOSTIC/);
 h.send(b.event('retry'));await flush();assert.equal(b.replies.at(-1).data.result.total,13);assert.equal(h.calls.length,2);assert.equal(h.timers.size,0);b.cleanup();
});

test('submission member and order details keep filters on timeout and busy, while access denial stays distinct',async()=>{
 const q={action:'submissionAnalysis',platformId:query.platformId,startAt:query.startAt,endAt:query.endAt,direction:'charge',threshold:15,level:'l0',providers:['Synthetic Pay'],currency:'INR',offset:0};
 const cases=[
  [500,'57014','canceling statement','57014','明细读取超时，当前筛选已保留'],
  [504,'','gateway timeout','ADMIN_LIVE_TIMEOUT','明细读取超时，当前筛选已保留'],
  [503,'55P03','lock not available',undefined,'明细查询繁忙，请稍后重试'],
  [403,'42501','scope_denied','ADMIN_LIVE_PERMISSION_DENIED','当前账号没有此范围的刷单明细权限'],
  [403,'platform_denied','forbidden','ADMIN_LIVE_PERMISSION_DENIED','当前账号没有此范围的刷单明细权限'],
  [401,'55P03','login_required','ADMIN_LIVE_SESSION_DENIED','正式数据读取未获授权，或会话已失效']
 ];
 for(const op of [{operation:'members',limit:50},{operation:'memberOrders',limit:100,memberId:'synthetic-member',day:'2026-09-22'}]){
  const request={...q,...op};
  for(const [status,code,message,expectedCode,expectedMessage] of cases){
   const h=load({fetch:async()=>({ok:false,status,json:async()=>({code,message})})});
   await assert.rejects(h.api.adminLiveRequest(session,request,undefined,{assigned:true,page:'events'}),error=>error.code===expectedCode&&error.message===expectedMessage);
   assert.deepEqual(JSON.parse(h.calls[0].init.body),{p_page:'events',p_request:request});
  }
 }
 const summary=load({fetch:async()=>({ok:false,status:500,json:async()=>({code:'57014'})})});
 await assert.rejects(summary.api.adminLiveRequest(session,{...q,operation:'summary'}),e=>e.code==='57014'&&!e.message.includes('明细'));
});
test('request validator preserves bounded recovery contract and rejects export bypass fields',()=>{const ts=require('typescript'),source=fs.readFileSync(path.join(__dirname,'../src/lib/depositStatisticsRequest.ts'),'utf8'),mod={exports:{}};vm.runInNewContext(ts.transpile(source,{module:ts.ModuleKind.CommonJS}),{module:mod,exports:mod.exports});const validate=mod.exports.validateDepositStatisticsRequest,q={action:'depositStatistics',section:'recovery',view:'details',dateMode:'all',offset:0,limit:50,export:true};assert.equal(validate(q).export,true);for(const change of [{export:'true'},{view:'summary'},{limit:50000},{offset:50},{country:'BR'},{sourceSheet:'attacker'},{dateMode:'range',startAt:'2026-02-30T00:00:00.000Z',endAt:'2026-03-01T00:00:00.000Z'}])assert.throws(()=>validate({...q,...change}));});

test('6ECLUB reference uses only authorized auto-withdraw query and validates both daily samples',async()=>{
  const q={action:'payoutStageAnalysis',operation:'submissionReference',platformId:query.platformId,dateFrom:'2026-12-04',dateTo:'2026-12-04'};
  const period={dateFrom:'2026-12-04',dateTo:'2026-12-04',total:3,count:2,missing:1,avgSeconds:0};
  const reference={country:'IN',platformId:q.platformId,platform:'6ECLUB',timezone:'Asia/Kolkata',basis:'source_application_to_submission',
    current:period,previous:{dateFrom:'2026-12-03',dateTo:'2026-12-03',total:7,count:0,missing:7,avgSeconds:null}};
  let reply={...reference,current:{...period,privateField:'omit'}};
  const h=load({fetch:async()=>({ok:true,json:async()=>reply})});
  const call=()=>h.api.adminLiveRequest(session,q,undefined,{assigned:true,page:'auto_withdraw'});
  assert.deepEqual(JSON.parse(JSON.stringify(await call())),reference);
  const {action,...payload}=q;assert.deepEqual(JSON.parse(h.calls.at(-1).init.body),{p_page:'auto_withdraw',p_request:payload});
  for(const extra of [{platformId:undefined},{section:'stages'},{currency:'INR'},{country:'BR'},{dateFrom:'2026-12-03'},{dateFrom:'2026-02-30',dateTo:'2026-02-30'},{limit:10}])
    assert.throws(()=>h.api.validateAdminLiveRequest({...q,...extra}));
  await assert.rejects(h.api.adminLiveRequest(session,q,undefined,{assigned:true,page:'payout_stage_analysis'}));
  for(const wrong of [{platformId:'ffffffff-0000-4000-8000-000000000000'},{platform:'9KCLUB'},{basis:'created_to_completed'},
    {current:{...period,missing:0}},{current:{...period,avgSeconds:null}},{current:{...period,total:-3}},{previous:{...period}},{previous:{...reference.previous,avgSeconds:0}}]){
    reply={...reference,...wrong};await assert.rejects(call(),/查询范围/);
  }
  const all=['auto_withdraw.view','auto_withdraw.query','payout_stage_analysis.view','payout_stage_analysis.query'];
  for(const permission of [null,...all]){
    const client=load({fetch:async()=>({ok:true,json:async()=>reference})});
    const ch=bridge(client,{roleAccess:()=>({mode:'assigned',canView:true,permissions:all.filter(p=>p!==permission)})});
    const event=ch.event('stage_submit_ref',q);event.data.page='auto_withdraw';client.send(event);await flush();
    assert.equal(client.calls.length,permission===null?1:0);ch.cleanup();
  }
});

test('Panda aggregate coverage denial points to receipt details only for the exact SQL signal',async()=>{
 for(const [code,message,matched] of [
  ['22023','PANDA_COVERAGE_INCOMPLETE',true],['22023','PANDA_COVERAGE_INCOMPLETE PRIVATE_EXTRA',false],['42703','PANDA_COVERAGE_INCOMPLETE',false]
 ]){
  const h=load({fetch:async()=>({ok:false,status:400,json:async()=>({code,message,details:'PRIVATE_VALUE'})})}),b=bridge(h);
  h.send(b.event());await flush();
  const reply=b.replies[0].data;
  assert.equal(reply.error.includes('请到订单列表查看回执和缺单情况'),matched);
  assert.doesNotMatch(JSON.stringify(reply),/PRIVATE_|PANDA_COVERAGE/);assert.equal(h.calls.length,1);b.cleanup();
 }
});

test('NEWAR bridge permits only ten-minute cadence and local or disabled notifications',()=>{
 const h=load();
 const validate=(intervalSeconds,notifyGroup,taskId='newar')=>h.api.validateCollectorControlRequest({
  action:'collectorControl',operation:'setPolicy',deviceId:query.platformId,taskId,expectedRevision:5,
  policy:{autoLogin:null,intervalSeconds,notifyGroup}});
 for(const seconds of [60,599,601,1807,86399])assert.throws(()=>validate(seconds,null));
 for(const alias of ['alias','OFF','off_1'])assert.throws(()=>validate(600,alias));
 for(const seconds of [null,600,1800,86400])for(const group of [null,'off']){
  const {policy}=validate(seconds,group);
  assert.equal(policy.intervalSeconds,seconds);assert.equal(policy.notifyGroup,group);
 }
 assert.equal(validate(1807,'in_recharge','ar').policy.intervalSeconds,1807);
 assert.equal(h.calls.length,0);
});
test('policy settings are limited to the current task, validated, permission checked and sent once',async()=>{
 const policy={autoLogin:true,intervalSeconds:1800,notifyGroup:'in_recharge'};
 const request={action:'collectorControl',operation:'setPolicy',deviceId:query.platformId,taskId:'demo',expectedRevision:5,policy};
 const h=load({fetch:async()=>({ok:true,status:200,json:async()=>({ok:true,revision:6,policyRevision:1})})});
 for(const patch of [null,{},[],{...policy,autoLogin:0},{...policy,intervalSeconds:'60'},{...policy,intervalSeconds:60.7},
  {...policy,intervalSeconds:59},{...policy,intervalSeconds:86401},{...policy,notifyGroup:'@group'},
  {...policy,notifyGroup:'-10001001'},{...policy,notifyGroup:'1234'},{...policy,notifyGroup:'x/y'},
  {...policy,password:'x'},{...policy,replay:true}])assert.throws(()=>h.api.validateCollectorControlRequest({...request,policy:patch}));
 assert.throws(()=>h.api.validateCollectorControlRequest({...request,policyApplied:1}));
 const permissions=['collector_control.view'];
 const b=bridge(h,{roleAccess:()=>({mode:'assigned',canView:true,permissions})});
 const send=async(id,page)=>{const evt=b.event(id,request);evt.data.page=page;h.send(evt);await flush()};
 await send('viewer','collector_control');assert.equal(h.calls.length,0);
 permissions.push('collector_control.edit');
 await send('elsewhere','overview');assert.equal(h.calls.length,0);
 await send('editor','collector_control');assert.equal(h.calls.length,1);
 assert(h.calls[0].url.endsWith('/api/collector-control'));
 const {operation,action,...params}=request;
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{action:'setDesired',...params});
 assert.equal(b.replies.at(-1).data.result.policyRevision,1);
 b.cleanup();
});
test('earlier collector services rejecting new target shapes never trigger a simpler intent or write retry',async()=>{
 const base={action:'collectorControl',deviceId:query.platformId,taskId:'demo',expectedRevision:7};
 for(const req of [
   {...base,operation:'requestRestart',restartInstance:'a'.repeat(32)},
   {...base,operation:'setPolicy',policy:{autoLogin:true,intervalSeconds:1800,notifyGroup:'off'}}
 ]){
  const h=load({fetch:async()=>({ok:false,status:400,json:async()=>({ok:false,code:'invalid_request'})})});
  await assert.rejects(h.api.adminLiveRequest(session,req),/未确认/);
  assert.equal(h.calls.length,1);
  const sent=JSON.parse(h.calls[0].init.body);
  assert.equal(sent.action,'setDesired');
  assert(sent.restartInstance || sent.policy);
 }
});
test('wake targets the exact offline instance using setDesired and never retries after rejection',async()=>{
 const request={action:'collectorControl',operation:'requestWake',deviceId:query.platformId,taskId:'demo',expectedRevision:7,wakeInstance:'e'.repeat(32)};
 const h=load({fetch:async()=>({ok:false,status:400,json:async()=>({ok:false,code:'invalid_request'})})});
 for(const patch of [{wakeInstance:undefined},{wakeInstance:null},{wakeInstance:'g'.repeat(32)},{wakeInstance:[]},
    {desiredState:'running'},{expectedRevision:'7'},{policy:{}},{restartInstance:'f'.repeat(32)}]){
  assert.throws(()=>h.api.validateCollectorControlRequest({...request,...patch}));
 }
 const permissions=['collector_control.view'];
 const b=bridge(h,{roleAccess:()=>({mode:'assigned',canView:true,permissions})});
 const send=async(id,page)=>{const evt=b.event(id,request);evt.data.page=page;h.send(evt);await flush()};
 await send('viewer','collector_control');assert.equal(h.calls.length,0);
 permissions.push('collector_control.edit');
 await send('elsewhere','overview');assert.equal(h.calls.length,0);
 await send('editor','collector_control');assert.equal(h.calls.length,1);
 const {operation,action,...rest}=request;
 assert.deepEqual(JSON.parse(h.calls[0].init.body),{action:'setDesired',desiredState:'running',...rest});
 assert.match(b.replies.at(-1).data.error,/未确认/);
 b.cleanup();
});
