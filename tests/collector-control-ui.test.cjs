// Execute production iframe UI and host bridge with synthetic transport only.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const root=path.resolve(__dirname,'..'),source=fs.readFileSync(path.join(root,'admin-preview/live-collector-control.js'),'utf8');
const deviceId='11111111-1111-4111-8111-111111111111',now=Date.parse('2026-10-06T12:00:00Z');
const clone=value=>JSON.parse(JSON.stringify(value)),flush=()=>new Promise(resolve=>setImmediate(resolve));
function overview(extra={}){return {ok:true,canEdit:true,devices:[{id:deviceId,name:'测试电脑 A',lastSeenAt:new Date(now).toISOString(),revokedAt:null,agentVersion:'1.0',tasks:[{id:'demo',label:'演示任务',desiredState:'stopped',revision:0,observedState:'stopped',pid:null,updatedAt:new Date(now).toISOString(),detailCode:'ok'}]}],...extra}}
function setup(handler){let clock=now,seq=0,active=true,edit=true,paint=0;const calls=[],timers=new Map();class Clock extends Date{static now(){return clock}}
 const ctx=vm.createContext({Date:Clock,document:{visibilityState:'visible'},setTimeout:(fn,ms)=>{const id=++seq;timers.set(id,{fn,ms});return id},clearTimeout:id=>timers.delete(id)});vm.runInContext('window=globalThis',ctx);vm.runInContext(source,ctx);
 const api=ctx.HensemCollectorControl.create({request:async q=>{calls.push(clone(q));return handler?handler(q):overview()},active:()=>active,canEdit:()=>edit,onChange:()=>paint++});
 return {api,calls,timers,ctx,setClock:value=>clock=value,setActive:value=>active=value,setEdit:value=>edit=value,paint:()=>paint};
}
// Exercise handlers emitted by render(), through the actual host-page globals.
// Native sandbox behaviour is additionally covered by the browser regression.
function pairingWires(h){
 const html=h.api.render(),form=html.match(/<form\b[^>]*class="collector-pair"[^>]*>[\s\S]*?<\/form>/)?.[0];assert(form,'pairing form is rendered');
 const opening=form.match(/^<form\b[^>]*>/)[0],button=form.match(/<button\b[^>]*>生成配对码<\/button>/)?.[0];assert(button,'pairing button is rendered');
 const attr=(tag,name)=>{const value=tag.match(new RegExp('\\b'+name+'="([^"]*)"'))?.[1];assert.notEqual(value,undefined,name+' is wired');return value;};
 const host=fs.readFileSync(path.join(root,'admin-preview/live-data.js'),'utf8');h.ctx.collectorControl=h.api;
 for(const name of ['collectorPair','collectorName']){const binding=host.match(new RegExp('window\\.'+name+'=[^;]+;'))?.[0];assert(binding,'actual '+name+' binding exists');vm.runInContext(binding,h.ctx);}
 return {form,button,click:attr(button,'onclick'),key:attr(opening,'onkeydown'),submit:attr(opening,'onsubmit'),input:attr(form.match(/<input\b[^>]*>/)[0],'oninput')};
}
function invokeWire(h,code,event,element={}){h.ctx.wireEvent=event;h.ctx.wireElement=element;return vm.runInContext('(function(event){'+code+'}).call(wireElement,wireEvent)',h.ctx);}
function pairingEnter(extra={}){let prevented=0;const event={key:'Enter',keyCode:13,target:{tagName:'INPUT',id:'collectorComputerName',disabled:false,isContentEditable:false},preventDefault(){prevented++;},...extra};return {event,prevented:()=>prevented};}
const syntheticPairing=()=>({ok:true,code:'SYNTHETIC_PAIR_WIRED',expiresAt:new Date(now+600000).toISOString()});
test('rendered pairing click and Enter reach the actual global binding once without form submission',async()=>{
 for(const kind of ['click','key']){
  const h=setup(q=>q.operation==='createPairing'?syntheticPairing():overview({devices:[]}));await h.api.refresh();const wire=pairingWires(h);
  assert.match(wire.button,/type="button"/);assert.doesNotMatch(wire.form,/type="submit"/);
  invokeWire(h,wire.input,undefined,{value:'  Jun  '});
  assert.equal(invokeWire(h,wire.submit),false);assert.equal(h.calls.length,1,'onsubmit never calls the pairing endpoint');
  const key=pairingEnter();invokeWire(h,wire[kind],kind==='key'?key.event:undefined);await flush();
  assert.deepEqual(h.calls.filter(q=>q.operation==='createPairing'),[{action:'collectorControl',operation:'createPairing',name:'Jun'}]);
  assert.equal(key.prevented(),kind==='key'?1:0);assert.match(h.api.render(),/SYNTHETIC_PAIR_WIRED/);
  await h.api.refresh();assert.match(h.api.render(),/SYNTHETIC_PAIR_WIRED/,'status polling retains the transient pairing code');
  assert(!JSON.stringify(h.api.snapshot()).includes('SYNTHETIC_PAIR_WIRED'));
 }
});
test('rendered pairing Enter ignores composition, repeats, modifiers and unrelated controls',async()=>{
 const h=setup();await h.api.refresh();h.api.setName('Jun');const wire=pairingWires(h);
 const ignored=[{isComposing:true},{keyCode:229},{repeat:true},{defaultPrevented:true},{ctrlKey:true},{metaKey:true},{altKey:true},{shiftKey:true},{key:'Escape'},{key:' '},{target:null},
  {target:{tagName:'BUTTON',id:'collectorComputerName'}},{target:{tagName:'SELECT',id:'collectorComputerName'}},{target:{tagName:'TEXTAREA',id:'collectorComputerName'}},
  {target:{tagName:'INPUT',id:'other'}},{target:{tagName:'INPUT',id:'collectorComputerName',disabled:true}},{target:{tagName:'INPUT',id:'collectorComputerName',isContentEditable:true}}];
 for(const extra of ignored){const key=pairingEnter(extra);invokeWire(h,wire.key,key.event);await flush();assert.equal(key.prevented(),0,JSON.stringify(extra));}
 assert.equal(h.calls.length,1,'no ignored key reaches createPairing');
});
test('pairing button keyboard activation remains a single native click path',async()=>{
 const h=setup(q=>q.operation==='createPairing'?syntheticPairing():overview());await h.api.refresh();h.api.setName('Jun');const wire=pairingWires(h),key=pairingEnter({target:{tagName:'BUTTON',type:'button'}});
 invokeWire(h,wire.key,key.event);await flush();assert.equal(h.calls.length,1);assert.equal(key.prevented(),0);
 invokeWire(h,wire.click);await flush();assert.equal(h.calls.filter(q=>q.operation==='createPairing').length,1);
});
test('wired pairing keeps blank-name validation, pending deduplication and read-only guards',async()=>{
 for(const kind of ['click','key']){
  let finish;const h=setup(q=>q.operation==='createPairing'?new Promise(resolve=>finish=resolve):overview());await h.api.refresh();const wire=pairingWires(h);
  invokeWire(h,wire.input,undefined,{value:'   '});invokeWire(h,wire[kind],kind==='key'?pairingEnter().event:undefined);await flush();
  assert.equal(h.calls.length,1);assert.match(h.api.render(),/请填写1至80字的电脑名称/);
  invokeWire(h,wire.input,undefined,{value:'Jun'});invokeWire(h,wire[kind],kind==='key'?pairingEnter().event:undefined);await flush();
  assert.equal(h.api.snapshot().mutating,true);assert.match(pairingWires(h).button,/\bdisabled\b/);
  invokeWire(h,wire.click);invokeWire(h,wire.key,pairingEnter().event);await flush();assert.equal(h.calls.filter(q=>q.operation==='createPairing').length,1);
  finish(syntheticPairing());await flush();assert.equal(h.api.snapshot().mutating,false);
  h.setEdit(false);invokeWire(h,wire.click);invokeWire(h,wire.key,pairingEnter().event);await flush();assert.equal(h.calls.filter(q=>q.operation==='createPairing').length,1);
 }
 const denied=setup(()=>overview({canEdit:false}));await denied.api.refresh();denied.api.setName('Jun');const wire=pairingWires(denied);assert.match(wire.button,/\bdisabled\b/);
 invokeWire(denied,wire.click);invokeWire(denied,wire.key,pairingEnter().event);await flush();assert.equal(denied.calls.length,1);
});
test('pairing click fix retains the host sandbox and forbids native form/network destinations',()=>{
 const host=fs.readFileSync(path.join(root,'src/components/OwnerAdminPreview.tsx'),'utf8'),document=fs.readFileSync(path.join(root,'src/lib/ownerPreviewDocument.ts'),'utf8');
 assert.match(host,/sandbox="allow-scripts allow-downloads"/);assert.doesNotMatch(host,/allow-forms|allow-same-origin/);
 assert.match(document,/form-action 'none'/);assert.match(document,/connect-src 'none'/);assert.match(document,/base-uri 'none'/);
});
test('empty inventory gives setup steps and does not invent registered computers or data health',async()=>{
 const h=setup(()=>overview({devices:[]}));h.api.activate();await flush();assert.deepEqual(h.calls,[{action:'collectorControl',operation:'overview'}]);assert.match(h.api.render(),/还没有连接电脑/);assert.match(h.api.render(),/入库时间尚未接入/);assert.doesNotMatch(h.api.render(),/已采集.*笔|测试电脑 A/);h.api.activate();await flush();assert.equal(h.calls.length,1);
});
test('confirmed start changes desired state only; duplicate clicks cannot launch a second request',async()=>{
 let resolveStart;const data=overview();const h=setup(q=>q.operation==='setDesired'?new Promise(resolve=>resolveStart=resolve):clone(data));await h.api.refresh();
 const first=h.api.desired(deviceId,'demo','running');await flush();await h.api.desired(deviceId,'demo','running');assert.equal(h.calls.filter(q=>q.operation==='setDesired').length,1);
 assert.equal(h.api.snapshot().data.devices[0].tasks[0].observedState,'stopped');data.devices[0].tasks[0].desiredState='running';data.devices[0].tasks[0].revision=1;resolveStart({ok:true,revision:1});assert.equal(await first,true);
 assert.equal(h.api.snapshot().data.devices[0].tasks[0].observedState,'stopped');assert.match(h.api.render(),/等待电脑执行/);assert.match(h.api.render(),/已停止/);assert.deepEqual(h.calls.find(q=>q.operation==='setDesired'),{action:'collectorControl',operation:'setDesired',deviceId,taskId:'demo',desiredState:'running',expectedRevision:0});
});
test('offline last-known running status is not shown as current online, and removed tasks cannot be controlled',async()=>{
 const data=overview();data.devices[0].lastSeenAt=new Date(now-91000).toISOString();data.devices[0].tasks[0].observedState='running';data.devices[0].tasks[0].pid=1234;
 const h=setup(()=>data);await h.api.refresh();assert.match(h.api.render(),/离线 \/ 等待连接/);assert.match(h.api.render(),/实际状态仅为最后一次回报/);assert.match(h.api.render(),/进程运行中/);assert.match(h.api.render(),/尚未接入/);
 data.devices[0].tasks[0].observedState='blocked';data.devices[0].tasks[0].detailCode='unavailable';await h.api.refresh();assert.equal(await h.api.desired(deviceId,'demo','running'),false);assert.equal(h.calls.length,2);assert.match(h.api.render(),/本机暂无法确认任务，请检查配置与进程权限/);assert.doesNotMatch(h.api.render(),/本机任务配置已移除/);
});
test('overview accepts 100 current plus 100 retained unavailable tasks while rejecting an oversized inventory',async()=>{
 const data=overview(),task=data.devices[0].tasks[0];data.devices[0].tasks=Array.from({length:200},(_,i)=>({...task,id:'task_'+i,...(i>=100?{observedState:'blocked',detailCode:'unavailable'}:{})}));
 const h=setup(()=>clone(data));await h.api.refresh();assert.equal(h.api.snapshot().data.devices[0].tasks.length,200);assert.equal(h.api.snapshot().error,'');assert.match(h.api.render(),/task_199/);assert.equal(await h.api.desired(deviceId,'task_199','running'),false);
 data.devices[0].tasks.push({...task,id:'task_200'});const oversized=setup(()=>data);await oversized.api.refresh();assert.equal(oversized.api.snapshot().data,null);assert.match(oversized.api.render(),/响应不完整/);
});
test('unconfirmed or conflicting control keeps the previous state and disables new operations until refreshed',async()=>{
 const h=setup(q=>{if(q.operation==='setDesired')throw Error('任务状态已被修改，请刷新后核对再操作');return overview()});await h.api.refresh();assert.equal(await h.api.desired(deviceId,'demo','running'),false);assert.equal(h.api.snapshot().data.devices[0].tasks[0].desiredState,'stopped');assert.match(h.api.render(),/当前状态未确认/);const count=h.calls.length;await h.api.desired(deviceId,'demo','running');assert.equal(h.calls.length,count);await h.api.refresh();assert.equal(h.api.snapshot().error,'');
});
test('single-use pairing is transient, expires visibly, and revoke never claims local processes stopped',async()=>{
 const h=setup(q=>q.operation==='createPairing'?{ok:true,code:'SYNTHETIC_PAIR_123',expiresAt:new Date(now+600000).toISOString()}:q.operation==='revokeDevice'?{ok:true}:overview());await h.api.refresh();h.api.setName('新电脑');await h.api.pair();assert.match(h.api.render(),/SYNTHETIC_PAIR_123/);assert(!JSON.stringify(h.api.snapshot()).includes('SYNTHETIC_PAIR_123'));h.setClock(now+600001);assert.match(h.api.render(),/配对码已过期/);assert.doesNotMatch(h.api.render(),/SYNTHETIC_PAIR_123/);
 await h.api.revoke(deviceId);assert.equal(h.calls.filter(q=>q.operation==='revokeDevice').length,0);await h.api.revoke(deviceId);assert.equal(h.calls.filter(q=>q.operation==='revokeDevice').length,1);assert.match(h.api.render(),/已经运行的进程不会因此自动停止/);
});
test('unavailable endpoint and malformed results remain unknown; text and fixed detail codes cannot inject HTML',async()=>{
 const failed=setup(()=>{throw Error('采集管理服务尚未接通')});await failed.api.refresh();assert.match(failed.api.render(),/首次使用需要部署/);assert.doesNotMatch(failed.api.render(),/还没有连接电脑/);
 const data=overview();data.devices[0].name='<img src=x onerror=alert(1)>';data.devices[0].tasks[0].detailCode='<script>secret</script>';const h=setup(()=>data);await h.api.refresh();assert.match(h.api.render(),/&lt;img/);assert.doesNotMatch(h.api.render(),/<img|secret|<script/);
 for(const broken of [{ok:true},overview({canEdit:'yes'}),overview({devices:[...data.devices,...data.devices]})]){const bad=setup(()=>broken);await bad.api.refresh();assert.match(bad.api.render(),/响应不完整/);assert.equal(bad.api.snapshot().data,null);}
});
test('polling pauses outside this page; read-only users cannot mutate through callable handlers',async()=>{
 const h=setup();await h.api.refresh();h.setActive(false);const [id,timer]=[...h.timers][0];h.timers.delete(id);timer.fn();await flush();assert.equal(h.calls.length,1);h.setActive(true);h.setEdit(false);h.api.setName('not allowed');await h.api.pair();await h.api.desired(deviceId,'demo','running');await h.api.revoke(deviceId);assert.equal(h.calls.length,1);h.api.dispose();assert.equal(h.timers.size,0);
});
test('a polling tick during a slow mutation retains the next status poll',async()=>{
 let resolvePair;const h=setup(q=>q.operation==='createPairing'?new Promise(resolve=>resolvePair=resolve):overview());await h.api.refresh();h.api.setName('电脑 B');const pairing=h.api.pair();await flush();const [id,timer]=[...h.timers][0];h.timers.delete(id);timer.fn();await flush();assert.equal(h.timers.size,1);resolvePair({ok:true,code:'SYNTHETIC_CODE',expiresAt:new Date(now+600000).toISOString()});await pairing;const [nextId,next]=[...h.timers][0];h.timers.delete(nextId);next.fn();await flush();assert.equal(h.calls.filter(q=>q.operation==='overview').length,2);
});

const bridgePrefix=fs.readFileSync(path.join(__dirname,'admin-live-bridge.test.cjs'),'utf8').split(/\ntest\(/)[0];
const {load,session}=new Function('require','__dirname',bridgePrefix+';return {load,session};')(require,__dirname);
const assigned=permissions=>({mode:'assigned',roleId:'33333333-3333-4333-8333-333333333333',roleName:'Synthetic',version:1,permissions,canView:true});
test('host role helper default-denies the new permission for legacy accounts while keeping explicit grants',()=>{
 const prefix=fs.readFileSync(path.join(__dirname,'dashboard-role-access-bridge.test.cjs'),'utf8').split(/\ntest\(/)[0];const {roleModule}=new Function('require','__dirname',prefix+';return {roleModule};')(require,__dirname),{api}=roleModule();
 assert.equal(api.dashboardRoleAllows({mode:'legacy',canView:true,permissions:['collector_control.view','collector_control.edit']},'collector_control'),false);
 assert.equal(api.dashboardRoleAllows({mode:'owner',canView:true,permissions:[]},'collector_control','edit'),true);
 assert.equal(api.dashboardRoleAllows(assigned(['collector_control.view']),'collector_control'),true);
 assert.equal(api.dashboardRoleAllows(assigned(['collector_control.view']),'collector_control','edit'),false);
 assert.equal(api.dashboardRoleAllows(assigned(['collector_control.edit']),'collector_control','edit'),false);
 assert.equal(api.dashboardRoleAllows(assigned(['collector_control.view','collector_control.edit']),'collector_control','edit'),true);
});
test('bridge accepts only bounded control fields, uses fresh human Auth and the fixed session-gated Worker route',async()=>{
 const h=load({fetch:async()=>({ok:true,json:async()=>overview()})});const req={action:'collectorControl',operation:'setDesired',deviceId,taskId:'demo',desiredState:'running',expectedRevision:0};
 for(const bad of [{...req,command:'rm anything'},{...req,path:'/tmp/private'},{...req,taskId:'bad/task'},{...req,expectedRevision:-1},{...req,expectedRevision:'1'},{...req,desiredState:'restart'},{action:'collectorControl',operation:'pair',code:'secret'},{action:'collectorControl',operation:'createPairing',name:'A\nB'}])assert.throws(()=>h.api.validateAdminLiveRequest(bad));
 await h.api.adminLiveRequest(session,req);assert.equal(h.calls.length,1);assert.equal(h.calls[0].url,'https://data-center.workdesk-hub.workers.dev/hensem-data-center/api/collector-control');assert.deepEqual(JSON.parse(h.calls[0].init.body),{action:'setDesired',deviceId,taskId:'demo',desiredState:'running',expectedRevision:0});assert.equal(h.calls[0].init.headers.Authorization,'Bearer offline-fresh-token');assert.equal(h.calls[0].init.cache,'no-store');assert.equal(h.calls[0].init.credentials,'omit');
});
test('host rejects legacy/missing control grants even if iframe sends a forged nonce-valid request',async()=>{
 for(const access of [null,{mode:'legacy',permissions:['collector_control.view','collector_control.edit'],canView:true},assigned(['collector_control.view'])]){
  const h=load(),replies=[],child={postMessage:data=>replies.push(data)};const cleanup=h.api.installAdminLiveBridge({source:()=>child,channel:()=> 'nonce',session,target:h.target,roleAccess:()=>access});h.send({source:child,origin:'null',data:{type:h.api.LIVE_REQUEST,id:'control',channel:'nonce',page:'collector_control',request:{action:'collectorControl',operation:'createPairing',name:'Mac'}}});await flush();assert.equal(h.calls.length,0);assert.match(replies[0].error,/没有采集管理/);cleanup();
 }
 for(const access of [{mode:'owner',permissions:[],canView:true},assigned(['collector_control.view'])]){
  const h=load({fetch:async()=>({ok:true,json:async()=>overview()})}),child={postMessage(){}};const cleanup=h.api.installAdminLiveBridge({source:()=>child,channel:()=> 'nonce',session,target:h.target,roleAccess:()=>access});h.send({source:child,origin:'null',data:{type:h.api.LIVE_REQUEST,id:'control',channel:'nonce',page:'collector_control',request:{action:'collectorControl',operation:'overview'}}});await flush();assert.equal(h.calls.length,1);cleanup();
 }
});
test('iframe denies legacy control but allows assigned view without a query grant; no tokens enter the frame',async()=>{
 const h=load();h.target.location={origin:'https://dashboard.invalid',pathname:'/',hash:'#admin/collector_control'};
 for(const [policy,allowed] of [[{mode:'legacy',permissions:['collector_control.view'],canView:true},false],[assigned(['collector_control.view']),true]]){
  const posts=[],html=h.api.makeAdminLiveDocument('<!doctype html><html></html>','nonce',policy),ctx=vm.createContext({parent:{postMessage:data=>posts.push(data)},setTimeout:()=>1,clearTimeout(){},addEventListener(){}});vm.runInContext('window=globalThis',ctx);vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],ctx);
  assert.equal(ctx.hensemRoleAllowed('collector_control'),allowed);const request=ctx.hensemLiveRequest({action:'collectorControl',operation:'overview'});
  if(allowed){assert.equal(posts.length,1);const rejection=assert.rejects(request,/查询已取消/);ctx.hensemLiveCancelRequests();await rejection;}else{await assert.rejects(request,/没有此页面/);assert.equal(posts.length,0)}
  assert.doesNotMatch(html,/offline-old-token|offline-refresh/);
 }
});
test('actual restored navigation opens the control page without loading order catalogs, legacy cannot navigate there',async()=>{
 let prefix=fs.readFileSync(path.join(__dirname,'admin-navigation-performance.test.cjs'),'utf8').split(/\ntest\(/)[0];prefix=prefix.replace("const layoutSources=[","const layoutSources=['live-collector-control.js',");
 const {harness,settle}=new Function('require','__dirname',prefix+';return {harness,settle};')(require,__dirname);
 const owner=harness({initialPage:'collector_control',roleAccess:{mode:'owner',canView:true,permissions:[]},roleAllowed:()=>true,handler:q=>q.action==='collectorControl'?overview({devices:[]}):{platforms:[]}});await settle();assert.equal(owner.c.state.page,'collector_control');assert.deepEqual(owner.calls.map(q=>q.action),['collectorControl']);assert.match(owner.html(),/还没有连接电脑/);assert(owner.c.navGroupsV3.some(g=>g[3].includes('collector_control')));assert(owner.c.pages.some(p=>p[0]==='daily_comparison'));assert(owner.c.pages.some(p=>p[0]==='success_analysis'));
 const legacy=harness({initialPage:'collector_control',roleAccess:{mode:'legacy',canView:true,permissions:[]},roleAllowed:page=>page!=='collector_control'});await settle();assert(!legacy.c.pages.some(p=>p[0]==='collector_control'));legacy.c.setPage('collector_control');assert.notEqual(legacy.c.state.page,'collector_control');
});
test('collector control uses the current session identity and never replays a mutation after an auth failure',async()=>{
 const request={action:'collectorControl',operation:'createPairing',name:'Mac'};
 const changed=load({ensure:async current=>({...current,user:{id:'another-user'}})});await assert.rejects(changed.api.adminLiveRequest(session,request),/账号已改变/);assert.equal(changed.calls.length,0);
 const expired=load({fetch:async()=>({ok:false,status:401,json:async()=>({error:'application_session_denied'})})});await assert.rejects(expired.api.adminLiveRequest(session,request),/登录已失效/);assert.equal(expired.authCalls.length,1);assert.equal(expired.calls.length,1);
 const controller=new AbortController();controller.abort();const aborted=load();await assert.rejects(aborted.api.adminLiveRequest(session,request,controller.signal));assert.equal(aborted.calls.length,0);
});
test('collector requests cannot borrow another page context even for an owner',async()=>{
 const h=load(),replies=[],child={postMessage:data=>replies.push(data)};
 const cleanup=h.api.installAdminLiveBridge({source:()=>child,channel:()=> 'nonce',session,target:h.target,roleAccess:()=>({mode:'owner',permissions:[],canView:true})});
 h.send({source:child,origin:'null',data:{type:h.api.LIVE_REQUEST,id:'wrong_page',channel:'nonce',page:'overview',request:{action:'collectorControl',operation:'overview'}}});await flush();assert.equal(h.calls.length,0);assert.match(replies[0].error,/没有采集管理/);cleanup();
});
test('revoked application sessions and denied networks keep distinct bounded errors without replaying writes',async()=>{
 for(const [code,message] of [['application_session_denied',/登录已失效/],['ip_denied',/当前网络未获/],['permission_denied',/没有采集管理/]]){
  const h=load({fetch:async()=>({ok:false,status:403,json:async()=>({ok:false,code,message:'raw backend private details'})})});await assert.rejects(h.api.adminLiveRequest(session,{action:'collectorControl',operation:'createPairing',name:'Mac'}),message);assert.equal(h.calls.length,1);
 }
 const h=load();for(const operation of ['constructor','__proto__','toString'])assert.throws(()=>h.api.validateAdminLiveRequest({action:'collectorControl',operation}),/采集管理参数无效/);
});

const instance='01ab'.repeat(8);
function managed(){
 const data=overview();
 Object.assign(data.devices[0].tasks[0],{desiredState:'running',observedState:'running',pid:333,
   revision:2,restartInstance:instance,restartPending:false});
 return data;
}
test('restart click is pinned to one opted-in process and sends a single action through the host',async()=>{
 const data=managed(), t=data.devices[0].tasks[0];
 data.devices[0].tasks.push({...t,id:'other',label:'other',restartInstance:null});
 const h=setup(req=>req.operation==='overview'?clone(data):{ok:true,revision:3});
 await h.api.refresh();
 const host=fs.readFileSync(path.join(root,'admin-preview/live-data.js'),'utf8');h.ctx.collectorControl=h.api;
 for(const name of ['collectorRestart','collectorCancelRestart']){
  vm.runInContext(host.match(new RegExp('window\\.'+name+'=[^;]+;'))[0],h.ctx);
 }
 function click(name){
  const wire=h.api.render().match(new RegExp('<button [^>]*onclick="(collector(?:Cancel)?Restart[^"]+)"[^>]*>'+name+'</button>'));
  assert(wire,name);return vm.runInContext(wire[1],h.ctx);
 }
 assert.equal(h.api.render().split('>重启</button>').length,2);
 assert(!h.api.render().includes(instance));await click('重启');await click('取消');
 assert.equal(h.calls.length,1);await click('重启');
 assert.match(h.api.render(),/所有平台都会短暂停采/);
 const first=click('确认重启');assert.equal(await h.api.restart(deviceId,'demo',true),false);await first;
 assert.deepEqual(h.calls.filter(x=>x.operation!=='overview'),[{action:'collectorControl',operation:'requestRestart',deviceId,taskId:'demo',restartInstance:instance,expectedRevision:2}]);
 assert.match(h.api.render(),/重启请求已登记/);
});
test('restart is gated by online, owned, eligible state and a recent confirmation for the current instance',async()=>{
 for(const change of [(t,h)=>h.setEdit(false),(t,h)=>h.setClock(now+91000),(t,h)=>h.setClock(now+46000),
   t=>t.pid=555,t=>t.observedState='external_running',t=>t.restartInstance=null,t=>t.restartPending=true,
   t=>t.restartInstance='a'.repeat(32),t=>t.revision++,t=>t.desiredState='stopped',t=>t.detailCode='stop_timeout']){
  const data=managed(),h=setup(()=>data);await h.api.refresh();
  assert.equal(await h.api.restart(deviceId,'demo',true),false);
  await h.api.restart(deviceId,'demo');change(data.devices[0].tasks[0],h);
  assert.equal(await h.api.restart(deviceId,'demo',true),false);assert.equal(h.calls.length,1);
 }
});
test('bad restart replies stay unconfirmed and no request is replayed',async()=>{
 for(const result of [{ok:true,revision:2},{ok:true,revision:4},{ok:false}]){
  const h=setup(req=>req.operation==='overview'?managed():result);
  await h.api.refresh();await h.api.restart(deviceId,'demo');assert.equal(await h.api.restart(deviceId,'demo',true),false);
  assert.match(h.api.render(),/尚未确认/);await h.api.refresh();assert.equal(h.calls.filter(x=>x.operation==='requestRestart').length,1);
 }
});

test('intake and control cross-links use the existing workspace and recheck permissions on each click',async()=>{
 let prefix=fs.readFileSync(path.join(__dirname,'admin-navigation-performance.test.cjs'),'utf8').split(/\ntest\(/)[0];
 prefix=prefix.replace("const layoutSources=[","const layoutSources=['live-collector-control.js',");
 const {harness,settle}=new Function('require','__dirname',prefix+';return {harness,settle};')(require,__dirname);
 let query=true,manage=true;
 const h=harness({initialPage:'collector_control',roleAccess:{mode:'owner',canView:true,permissions:[]},
  roleAllowed:(page,action)=>page==='collector_control'?manage:page==='collected_data'&&action==='query'?query:true,
  handler:q=>q.action==='collectorControl'?overview({devices:[]}):q.action==='intakeCoverage'?{version:1,complete:true,feeds:[]}:{platforms:[]}});
 const intake=()=>h.calls.filter(q=>q.action==='intakeCoverage').map(q=>q.operation);
 await settle();query=false;h.c.liveOpenOperationsPage();await settle();assert.equal(h.c.state.page,'collector_control');
 query=true;h.c.liveOpenOperationsPage();await settle();assert.equal(h.c.state.page,'collected_data');assert.deepEqual(intake(),[]);
 query=false;await h.c.collectedCoverageQuery();assert.deepEqual(intake(),[]);
 query=true;await h.c.collectedCoverageQuery();await settle();assert.deepEqual(intake(),['catalog']);
 manage=false;h.c.liveOpenOperationsPage();await settle();assert.equal(h.c.state.page,'collected_data');
 manage=true;h.c.liveOpenOperationsPage();await settle();assert.equal(h.c.state.page,'collector_control');
 assert(!h.calls.some(q=>q.action==='collectorControl'&&q.operation!=='overview'));
});

function configured(overrides={}){
 const data=managed(),t=data.devices[0].tasks[0];
 Object.assign(t,{policy:{autoLogin:null,intervalSeconds:null,notifyGroup:null},policyRevision:0,policyApplied:null},overrides);
 return data;
}
function policyWires(h){
 const host=fs.readFileSync(path.join(root,'admin-preview/live-data.js'),'utf8');h.ctx.collectorControl=h.api;
 for(const name of ['collectorEditPolicy','collectorCancelPolicy','collectorPolicyInput','collectorSavePolicy']){
  vm.runInContext(host.match(new RegExp('window\\.'+name+'=[^;]+;'))[0],h.ctx);
 }
 return {
  click(name){
   const wire=h.api.render().match(new RegExp('<button [^>]*onclick="(collector(?:Edit|Cancel|Save)Policy[^"]+)"[^>]*>'+name+'</button>'));
   assert(wire,name);return vm.runInContext(wire[1],h.ctx);
  },
  enter(key,value){
   const wire=h.api.render().match(new RegExp('id="collectorPolicy-'+key+'"[^>]*on(?:input|change)="(collectorPolicyInput[^"]+)"'));
   assert(wire,key);invokeWire(h,wire[1],undefined,{value});
  }
 };
}
test('policy editor sends one versioned settings change only; saving is distinct from local acknowledgement',async()=>{
 const data=configured(),t=data.devices[0].tasks[0];
 const h=setup(q=>{
  if(q.operation==='overview')return clone(data);
  t.policy=clone(q.policy);return {ok:true,revision:++t.revision,policyRevision:++t.policyRevision};
 });
 await h.api.refresh();const w=policyWires(h);w.click('运行设置');
 assert.match(h.api.render(),/当前仅能预存/);assert.doesNotMatch(h.api.render(),/type="password"/);
 w.enter('login','yes');w.enter('minutes','30');w.enter('seconds','7');w.enter('route','alias');w.enter('group','alert_IN-1');
 await h.api.refresh();assert.match(h.api.render(),/value="alert_IN-1"/);
 const saving=w.click('保存设置');assert.equal(await h.api.savePolicy(deviceId,'demo'),false);assert.equal(await saving,true);
 assert.deepEqual(h.calls.filter(q=>q.operation!=='overview'),[{action:'collectorControl',operation:'setPolicy',deviceId,taskId:'demo',expectedRevision:2,
  policy:{autoLogin:true,intervalSeconds:1807,notifyGroup:'alert_IN-1'}}]);
 assert.match(h.api.render(),/已保存 · 尚未接入/);assert.doesNotMatch(h.api.render(),/本机已应用/);
 t.policyApplied=0;await h.api.refresh();assert.match(h.api.render(),/待生效/);
 t.policyApplied=1;await h.api.refresh();assert.match(h.api.render(),/本机已应用/);
 w.click('运行设置');w.enter('login','no');w.enter('route','off');await w.click('保存设置');
 assert.deepEqual(t.policy,{autoLogin:false,intervalSeconds:1807,notifyGroup:'off'});
 w.click('运行设置');w.enter('minutes','');w.enter('seconds','');w.enter('login','keep');w.enter('route','keep');await w.click('保存设置');
 assert.deepEqual(t.policy,{autoLogin:null,intervalSeconds:null,notifyGroup:null});
});
function newarPolicy(version='1.2.5',initial={}){
 const data=configured({id:'newar',label:'新 AR',desiredState:'stopped',observedState:'external_running',
  detailCode:'external_running',restartInstance:null,...initial}),device=data.devices[0],task=device.tasks[0];
 device.agentVersion=version;
 const h=setup(q=>{
  if(q.operation==='overview')return clone(data);
  assert.equal(q.operation,'setPolicy');
  task.policy=clone(q.policy);
  return {ok:true,revision:++task.revision,policyRevision:++task.policyRevision};
 });
 return {device,task,h};
}
test('NEWAR 1.2.5 distinguishes defaults, saved changes and a live matching receipt for both mute and reset',async()=>{
 const {h,task}=newarPolicy();
 await h.api.refresh();const w=policyWires(h);
 assert.match(h.api.render(),/本机默认/);assert.doesNotMatch(h.api.render(),/运行设置 · 尚未接入|已应用/);
 w.click('运行设置');const editor=h.api.render();
 assert.match(editor,/普通订单采集间隔/);assert.match(editor,/10 至 1440 分钟/);
 assert.match(editor,/个人提醒和实时告警/);assert.match(editor,/停发或恢复需等下次有序启动/);
 assert.doesNotMatch(editor,/collectorPolicy-seconds|collectorPolicy-group|value="alias"|仅能预存/);
 w.enter('minutes','10');w.enter('login','no');w.enter('route','off');assert(await w.click('保存设置'));
 assert.deepEqual(task.policy,{autoLogin:false,intervalSeconds:600,notifyGroup:'off'});
 for(const receipt of [null,0]){
  task.policyApplied=receipt;await h.api.refresh();
  assert.match(h.api.render(),/已保存 · 待本机回执/);assert.doesNotMatch(h.api.render(),/本机已应用|已保存 · 尚未接入/);
 }
 task.policyApplied=1;await h.api.refresh();assert.match(h.api.render(),/本机已应用/);
 w.click('运行设置');w.enter('minutes','');w.enter('login','keep');w.enter('route','keep');assert(await w.click('保存设置'));
 assert.deepEqual(task.policy,{autoLogin:null,intervalSeconds:null,notifyGroup:null});
 assert.match(h.api.render(),/待本机回执/);assert.doesNotMatch(h.api.render(),/本机已应用/);
 task.policyApplied=2;await h.api.refresh();assert.match(h.api.render(),/本机已应用/);
 assert.deepEqual(h.calls.filter(q=>q.operation!=='overview').map(q=>[q.operation,q.taskId,q.expectedRevision]),
  [['setPolicy','newar',2],['setPolicy','newar',3]]);
 task.pid=null;task.observedState='stopped';await h.api.refresh();
 assert.match(h.api.render(),/上次回报已应用/);assert.doesNotMatch(h.api.render(),/本机已应用/);
});
test('NEWAR rejects alias injection, fractional minutes, extra seconds and out-of-range settings',async()=>{
 const {h,task}=newarPolicy('1.2.10');
 await h.api.refresh();const w=policyWires(h);w.click('运行设置');w.enter('login','yes');
 for(const invalid of ['0','1','9','11','59','1439','1450','10.1','1e2']){
  w.enter('minutes',invalid);assert.equal(await w.click('保存设置'),false);
 }
 w.enter('minutes','1440');h.api.policyInput('seconds','1');assert.equal(await w.click('保存设置'),false);
 w.enter('minutes','1440');h.api.policyInput('route','alias');h.api.policyInput('group','test');
 assert.equal(await w.click('保存设置'),false);
 assert.equal(h.calls.length,1);
 w.enter('route','keep');assert(await w.click('保存设置'));
 assert.deepEqual(task.policy,{autoLogin:true,intervalSeconds:86400,notifyGroup:null});
 assert.match(h.api.render(),/待本机回执/);
});
test('NEWAR does not silently discard legacy aliases or round the saved seconds',async()=>{
 const {h,task}=newarPolicy('1.3.0',{policyRevision:1,policyApplied:1,
  policy:{autoLogin:null,intervalSeconds:607,notifyGroup:'in_group'}});
 await h.api.refresh();const w=policyWires(h);w.click('运行设置');
 assert.match(h.api.render(),/原设置不兼容/);assert.match(h.api.render(),/原群别名不支持/);
 assert.doesNotMatch(h.api.render(),/本机已应用|collectorPolicy-group|value="alias"/);
 w.enter('login','yes');assert.equal(await w.click('保存设置'),false);
 w.enter('route','keep');assert.equal(await w.click('保存设置'),false);
 assert.equal(h.calls.length,1);w.enter('minutes','10');assert(await w.click('保存设置'));
 assert.deepEqual(task.policy,{autoLogin:true,intervalSeconds:600,notifyGroup:null});
});
test('NEWAR capability is versioned numerically per device, separate from other tasks',async()=>{
 for(const [version,ready] of [['1.2.4',false],['1.0',false],['1.2.5-rc',false],['',false],
  ['1.2.5',true],['1.10.0',true],['2.0.0',true]]){
  const {h,device,task}=newarPolicy(version);
  device.tasks.push({...task,id:'ar',label:'AR'});
  await h.api.refresh();assert(h.api.editPolicy(deviceId,'newar'));
  assert.equal(/本机默认/.test(h.api.render()),ready,version);
  assert.equal(/仅能预存/.test(h.api.render()),!ready,version);
  h.api.cancelPolicy();assert(h.api.editPolicy(deviceId,'ar'));
  assert.match(h.api.render(),/value="alias"/);assert.match(h.api.render(),/collectorPolicy-seconds/);
  assert.match(h.api.render(),/仅能预存/);
 }
});
test('remote settings cannot send arbitrary inputs, numeric group IDs or overwrite changes made while editing',async()=>{
 const data=configured(),t=data.devices[0].tasks[0];const h=setup(()=>clone(data));
 await h.api.refresh();const w=policyWires(h);w.click('运行设置');assert.equal(await w.click('保存设置'),false);
 w.enter('route','alias');
 for(const value of ['-100123456','1234','Group name','A'.repeat(49),'off','X:Y','<x>']){
  w.enter('group',value);assert.equal(await w.click('保存设置'),false);assert.doesNotMatch(h.api.render(),/<x>/);
 }
 w.enter('group','enabled');
 for(const [m,n] of [['0','59'],['1','60'],['1.2','01'],['1440','1'],['-2','3']]){
  w.enter('minutes',m);w.enter('seconds',n);assert.equal(await w.click('保存设置'),false);
 }
 w.enter('minutes','1440');w.enter('seconds','0');t.revision++;await h.api.refresh();
 assert.match(h.api.render(),/任务已更新/);assert.equal(await w.click('保存设置'),false);
 w.click('取消');assert.doesNotMatch(h.api.render(),/id="collectorPolicy-/);
 assert(h.calls.every(q=>q.operation==='overview'));
});
test('externally running tasks allow policy staging only; unavailable, legacy and read-only tasks cannot stage changes',async()=>{
 for(const mode of ['observedState','detailCode']){
  const data=configured({[mode]:'external_running'}),h=setup(()=>clone(data));await h.api.refresh();
  assert.match(h.api.render(),/外部程序仅监测/);assert.doesNotMatch(h.api.render(),/onclick="collector(?:Desired|Restart)/);
  assert.equal(await h.api.desired(deviceId,'demo','stopped'),false);assert.equal(await h.api.restart(deviceId,'demo'),false);
  assert(h.api.editPolicy(deviceId,'demo'));h.api.policyInput('login','yes');h.setEdit(false);
  assert.equal(await h.api.savePolicy(deviceId,'demo'),false);assert.equal(h.calls.length,1);
  assert.doesNotMatch(h.api.render(),/onclick="collector(?:Edit|Save)Policy/);
 }
 for(const data of [managed(),configured({observedState:'unavailable'}),configured({detailCode:'unavailable'})]){
  const h=setup(()=>clone(data));await h.api.refresh();assert.equal(h.api.editPolicy(deviceId,'demo'),false);assert.doesNotMatch(h.api.render(),/onclick="collectorEditPolicy/);
 }
});
test('malformed policy acknowledgements do not mark updates applied or retry',async()=>{
 const data=configured(),h=setup(q=>q.operation==='overview'?clone(data):{ok:true,revision:3,policyRevision:10});
 await h.api.refresh();h.api.editPolicy(deviceId,'demo');h.api.policyInput('minutes','30');assert.equal(await h.api.savePolicy(deviceId,'demo'),false);
 assert.match(h.api.render(),/设置保存结果待核对/);assert.doesNotMatch(h.api.render(),/本机已应用/);
 assert.equal(await h.api.savePolicy(deviceId,'demo'),false);assert.equal(h.calls.length,2);
});

function missingExternal(){
 const data=overview();
 Object.assign(data.devices[0].tasks[0],{detailCode:'external_running',wakeInstance:'a1b2'.repeat(8),wakePending:false,revision:4});
 return data;
}
test('single-task wake uses an explicit confirmation and one authorization for a stopped external task',async()=>{
 const data=missingExternal(),t=data.devices[0].tasks[0],wakeInstance=t.wakeInstance;
 const h=setup(q=>{if(q.operation==='overview')return clone(data);t.wakePending=true;t.wakeInstance=null;return {ok:true,revision:++t.revision}});
 await h.api.refresh();const host=fs.readFileSync(path.join(root,'admin-preview/live-data.js'),'utf8');h.ctx.collectorControl=h.api;
 for(const name of ['collectorWake','collectorCancelRestart'])vm.runInContext(host.match(new RegExp('window\\.'+name+'=[^;]+;'))[0],h.ctx);
 function click(name){
  const wire=h.api.render().match(new RegExp('<button [^>]*onclick="(collector(?:Wake|CancelRestart)[^"]+)"[^>]*>'+name+'</button>'));
  assert(wire,name);return vm.runInContext(wire[1],h.ctx);
 }
 assert.doesNotMatch(h.api.render(),/onclick="collector(?:Desired|Restart)/);assert(!h.api.render().includes(wakeInstance));
 assert.equal(await h.api.wake(deviceId,t.id,true),false);
 await click('单独恢复');await click('取消');assert.equal(await h.api.wake(deviceId,t.id,true),false);
 await click('单独恢复');assert.match(h.api.render(),/只在确认进程已退出时尝试恢复/);
 const save=click('确认恢复');assert.equal(await h.api.wake(deviceId,t.id,true),false);assert.equal(await save,true);
 assert.deepEqual(h.calls.filter(q=>q.operation!=='overview'),[{action:'collectorControl',operation:'requestWake',deviceId,taskId:t.id,expectedRevision:4,wakeInstance}]);
 assert.match(h.api.render(),/恢复请求已登记/);assert.match(h.api.render(),/恢复请求待领取/);
 assert.doesNotMatch(h.api.render(),/onclick="collectorWake|已恢复采集|正在采集/);
});
test('wake confirmation becomes invalid when the source observation, authority or connection changes',async()=>{
 for(const invalidate of [
  t=>t.observedState='running',t=>t.observedState='external_running',t=>t.observedState='blocked',t=>t.detailCode='ok',t=>t.pid=19,
  t=>t.wakeInstance=null,t=>t.wakeInstance='A'.repeat(32),t=>t.wakeInstance='abc',t=>t.wakePending=true,
  (t,d)=>d.lastSeenAt=new Date(now-91000).toISOString(),(t,d)=>d.revokedAt=new Date(now).toISOString(),(t,d,h)=>h.setEdit(false)
 ]){
  const data=missingExternal(),d=data.devices[0],t=d.tasks[0],h=setup(()=>data);await h.api.refresh();
  await h.api.wake(deviceId,t.id);invalidate(t,d,h);assert.doesNotMatch(h.api.render(),/onclick="collectorWake/);
  assert.equal(await h.api.wake(deviceId,t.id,true),false);assert.equal(h.calls.length,1);
 }
 for(const change of [t=>t.wakeInstance='c'.repeat(32),t=>t.revision++,(t,h)=>h.setClock(now+46000),(t,h)=>h.setActive(false)]){
  const data=missingExternal(),t=data.devices[0].tasks[0],h=setup(()=>data);await h.api.refresh();
  await h.api.wake(deviceId,t.id);change(t,h);
  assert.equal(await h.api.wake(deviceId,t.id,true),false);assert.equal(h.calls.length,1);
 }
});
test('wrong wake receipt stays unconfirmed without retrying',async()=>{
 const h=setup(q=>q.operation==='overview'?missingExternal():{ok:true,revision:7});
 await h.api.refresh();await h.api.wake(deviceId,'demo');
 assert.equal(await h.api.wake(deviceId,'demo',true),false);assert.match(h.api.render(),/恢复请求尚未确认/);
 assert.equal(await h.api.wake(deviceId,'demo',true),false);assert.equal(h.calls.length,2);
});

test('low disk distinguishes process liveness from waiting for disk, blocks all start and stop paths and allows staging settings',async()=>{
 for(const pid of [323,null]){
  const data=configured({detailCode:'low_disk',observedState:'blocked',pid,wakeInstance:instance,wakePending:true});
  const t=data.devices[0].tasks[0],h=setup(q=>{
   if(q.operation==='overview')return clone(data);
   t.policy=clone(q.policy);return {ok:true,revision:++t.revision,policyRevision:++t.policyRevision};
  });
  await h.api.refresh();h.api.toggleFilter();const html=h.api.render();
  assert.match(html,/采集机可用磁盘空间不足 1 GiB/);
  assert.match(html,pid?/进程仍在，采集等待磁盘空间/:/进程状态待核实，采集等待磁盘空间/);
  assert.match(html,/data-review="1"/);
  assert.doesNotMatch(html,/onclick="collector(?:Desired|Restart|Wake)|恢复请求待领取|进程运行中|单独恢复/);
  for(const action of ['running','stopped'])assert.equal(await h.api.desired(deviceId,t.id,action),false);
  for(const action of ['wake','restart'])for(const confirm of [false,true])assert.equal(await h.api[action](deviceId,t.id,confirm),false);
  assert.equal(h.calls.length,1);assert(h.api.editPolicy(deviceId,t.id));h.api.policyInput('route','off');
  assert(await h.api.savePolicy(deviceId,t.id));assert.equal(t.policy.notifyGroup,'off');
  assert.deepEqual(h.calls.filter(q=>q.operation!=='overview').map(q=>q.operation),['setPolicy']);
  h.setClock(now+95000);assert.match(h.api.render(),/上次回报 · 采集机可用磁盘空间不足 1 GiB/);
  t.detailCode='external_running';await h.api.refresh();assert.doesNotMatch(h.api.render(),/磁盘不足|等待磁盘空间|1 GiB/);
 }
});

test('healthy observers stay visible but only exceptions and control conflicts need attention',async()=>{
 const normal={observedState:'external_running',detailCode:'external_running',desiredState:'stopped',pid:null,restartInstance:null};
 const data=configured(normal),d=data.devices[0],t=d.tasks[0],h=setup(()=>clone(data));
 d.tasks.push({...t,id:'newar',label:'新 AR · 自动登录连接未完成'},{...t,id:'ar',observedState:'blocked',detailCode:'low_disk'},
  {...t,id:'missing',observedState:'stopped'},{...t,id:'conflict',desiredState:'running'});
 await h.api.refresh();
 let html=h.api.render();
 assert.match(html,/登记任务 5　待处理 4/);assert.match(html,/登录需核对/);assert.match(html,/上次状态变化/);
 assert.doesNotMatch(html,/onclick="collector(?:Restart|Wake|Desired)/);
 h.api.toggleFilter();
 assert.match(h.api.render(),/data-review="0" hidden/);
 for(const warning of ['等待登录','登录待核实','登录回报已过期','']){
  d.tasks[1].label='新 AR'+(warning?' · '+warning:'');await h.api.refresh();
  assert.ok(h.api.render().includes('待处理 '+(warning?4:3)));
 }
 d.online=false;d.lastSeenAt=new Date(now-600000).toISOString();await h.api.refresh();
 assert.match(h.api.render(),/待处理 5/);
});

test('business records use the original protected path and refuse non-owners or injected fields',async()=>{
 const request={action:'collectorControl',operation:'businessRecords'};
 for(const access of [assigned(['collector_control.view','collector_control.edit']),{mode:'owner',permissions:[],canView:true}]){
  const h=load({fetch:async()=>({ok:true,json:async()=>({ok:true,recordsSnapshot:null})})}),replies=[];
  const child={postMessage:v=>replies.push(v)};
  const clean=h.api.installAdminLiveBridge({source:()=>child,channel:()=> 'key',session,target:h.target,roleAccess:()=>access});
  assert.throws(()=>h.api.validateAdminLiveRequest({...request,recordsSnapshot:{}}));
  h.send({source:child,origin:'null',data:{type:h.api.LIVE_REQUEST,id:'records',channel:'key',page:'collector_control',request}});
  await flush();
  if(access.mode==='owner'){
   assert.equal(h.calls.length,1);assert.deepEqual(JSON.parse(h.calls[0].init.body),{action:'overview',section:'businessRecords'});
   assert.equal(h.calls[0].init.cache,'no-store');assert.equal(replies[0].result.recordsSnapshot,null);
  }else{assert.equal(h.calls.length,0);assert.match(replies[0].error,/业务记录/);}
  clean();
 }
});
