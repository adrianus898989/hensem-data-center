// Run the real catalog, prepared reader, filters and provider summaries using
// synthetic scoped identities only. No production browser or requests.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const pre=fs.readFileSync(path.join(__dirname,'admin-panda-native-ui.test.cjs'),'utf8').split(/\ntest\(/)[0];
const {harness,settle,PANDA,result,P}=new Function('require','__dirname',pre+';return {harness,settle,PANDA,result,P};')(require,__dirname);
const native=i=>({...PANDA,id:'77777777-7777-4777-8777-'+String(i).padStart(12,'0'),name:'Panda '+i,sourceName:'PANDA_'+i,scopeGroup:i%2?'BR_PANGHU':'BR',team:i%2?'胖虎':'M8'});
const ar={...P,source:'ar',country:'巴西',currency:'BRL',scopeGroup:'BR',timezone:'America/Sao_Paulo',sourceName:'Synthetic AR',team:'M8'};
const start='2026-09-22T03:00:00.000Z',end='2026-09-23T03:00:00.000Z';
function response(request,p,mutate){
 const {startAt,endAt,direction,successBasis}=request;
 const base=result(p),s={...base.summary.find(row=>row.direction===direction),all_amount:1000,success_count:6,success_amount:600};
 const r={platform:p,startAt,endAt,version:1,asOf:'2026-09-23T11:59:00Z',successBasis,
  ...(successBasis==='created'?{capabilities:{...p.capabilities,successCohort:'created_at_current_stored_status',independentSuccessWindow:false}}:{successStartAt:request.successStartAt,successEndAt:request.successEndAt}),
  ...(p.source==='panda'?{pandaCoverage:{complete:true,directions:[{direction,startAt,endAt,complete:true}]}}:{}),
  summary:[s],groups:{provider:[{...s,provider:'SamplePay'}]},rows:[],total:10};
 const item={request,status:'ready',publication:{id:p.id,generation:1,computedAt:r.asOf,expiresAt:'2026-09-23T12:09:00Z',cutoff:r.asOf,calculationComplete:true,sourceComplete:false,freshness:'fresh',refreshState:'idle'},result:r};
 mutate?.(r,item);return item;
}
async function setup(page,platforms,mutate){
 const h=harness({page,reports:true,platforms,roleAccess:{mode:'owner',canView:true,permissions:[]},roleAllowed:()=>true,
  extraModules:['live-statistic-windows.js','live-prepared-aggregates.js','live-provider-published.js'],
  beforeLive(c){c.pages.push(['provider_payout','','provider_payout','','provider_payout']);c.navGroupsV3[0][3].push('provider_payout');}});
 await settle();
 Object.assign(h.L,{country:'巴西',currency:'BRL',platform:'all',from:'2026-09-22T00:00:00',to:'2026-09-22T23:59:59',successFrom:'',successTo:''});
 h.L.multi.platform=[];
 h.setHandler(q=>q.action==='aggregatePrepared'?{version:2,items:q.requests.map(request=>response(request,platforms.find(p=>p.id===request.platformId),mutate))}:{rows:[],total:0});
 return h;
}
const reads=h=>h.calls.filter(q=>q.action==='aggregatePrepared').flatMap(q=>q.requests);
for(const [page,direction] of [['providers','charge'],['provider_payout','withdraw']]){
 test(page+' uses both authorized Brazilian native groups without broadening the catalog or using Indian publications',async()=>{
  const roster=[ar,native(1),native(2)];
  const h=await setup(page,[...roster,{...native(3),scopeGroup:'IN'},{...native(4),currency:'INR'},{...native(5),reportOnly:true}]);
  await h.c.liveQuery();await settle();
  assert.deepEqual(Array.from(h.L.queryPlatforms,p=>p.id).sort(),roster.map(p=>p.id).sort());
  const current=reads(h).filter(q=>q.startAt===start);
  assert.deepEqual(current.map(q=>q.platformId).sort(),roster.map(p=>p.id).sort());
  assert(current.every(q=>q.endAt===end&&q.successBasis==='created'&&q.view==='providers'&&q.direction===direction));
  assert(!h.calls.some(q=>q.action==='providerSnapshot'||q.action==='aggregate'));
  assert.equal(h.L.results.length,3,JSON.stringify(h.L.queryFailures));
  assert(h.html().includes('熊猫汇总已返回 2 / 2'));assert(h.html().includes('SamplePay'));
  if(direction==='withdraw')assert(h.html().includes('提现仅含已审核订单'));
  h.L.multi.team=['胖虎'];h.L.team='胖虎';await h.c.liveQuery();await settle();
  assert.deepEqual(Array.from(h.L.queryPlatforms,p=>p.id),[native(1).id]);
 });
 test(page+' limits independent success clocks to supported platforms without counting Panda as zero',async()=>{
  const h=await setup(page,[ar,native(1)]);
  Object.assign(h.L,{successFrom:h.L.from,successTo:h.L.to});
  await h.c.liveQuery();await settle();
  assert.equal(h.L.queryPlatforms.length,2);assert.deepEqual(Array.from(h.L.queryFailures,f=>f.id),[native(1).id]);
  assert(reads(h).length&&reads(h).every(q=>q.platformId===ar.id&&q.successBasis==='success'));
  assert.deepEqual(Array.from(h.L.results,r=>r.platform.id),[ar.id]);
  assert(h.html().includes('暂不支持成功时间筛选'));assert(h.html().includes('未返回平台不计为零'));
  assert(h.html().includes('600.00'),'the other platform keeps its own success amount');
 });
}
test('mixed complete and incomplete Panda replies preserve verified results and the original coverage denominator',async()=>{
 const h=await setup('providers',[native(1),native(2),ar],r=>{if(r.platform.id===native(2).id)r.pandaCoverage.complete=false;});
 await h.c.liveQuery();await settle();
 assert.equal(h.L.queryPlatforms.length,3);assert.equal(h.L.results.length,2);assert.equal(h.L.queryFailures[0].id,native(2).id);
 assert(h.html().includes('熊猫汇总已返回 1 / 2'));assert(h.html().includes('1,200.00'));assert(!h.html().includes('data-panda-aggregate-blocked'));
});
test('today only a verified prefix is shown as a subtotal, even when a different platform cannot return',async()=>{
 const dataCutoff='2026-09-23T11:00:00Z';
 const h=await setup('providers',[native(1),native(2)],r=>{
  const {startAt,endAt}=r;
  r.pandaCoverage={reason:'verified_created_prefix_only',complete:false,requestedComplete:false,effectiveComplete:true,sourceComplete:false,
   statisticBasis:'current_stored_status',timeBasis:'created_at',requestedStartAt:startAt,requestedEndAt:endAt,effectiveStartAt:startAt,effectiveEndAt:dataCutoff,
   dataCutoff,directions:[{direction:'charge',complete:r.platform.id===native(1).id,startAt,endAt:dataCutoff}]};
 });
 Object.assign(h.L,{from:'2026-09-23T00:00:00',to:'2026-09-23T23:59:59'});await h.c.liveQuery();await settle();
 assert.equal(h.L.results.length,1);assert.equal(h.L.queryFailures.length,1);
 assert(h.html().includes('已核验小计'));assert(h.html().includes('2026-09-23 08:00:00（不含，非全天）'));
 assert.notEqual(h.L.comparisonStatus,'ready');
});
test('all native IDs beyond the 50-worker boundary are requested exactly once per current window',async()=>{
 const roster=[ar,...Array.from({length:55},(_,i)=>native(i+1))],h=await setup('providers',roster);
 await h.c.liveQuery();await settle();
 const current=reads(h).filter(q=>q.startAt===start);
 assert.deepEqual(current.map(q=>q.platformId).sort(),roster.map(p=>p.id).sort());
 assert.equal(h.L.results.length,roster.length);assert.equal(h.L.queryPlatforms.length,roster.length);
 assert(h.calls.filter(q=>q.action==='aggregatePrepared').every(q=>q.requests.length<=3));
});
