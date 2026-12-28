const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const summary=require('../admin-preview/live-provider-summary.js');
const pre=fs.readFileSync(path.join(__dirname,'admin-provider-usdt-orders.test.cjs'),'utf8').split(/\ntest\(/)[0];
const fixture=new Function('require','__dirname',pre+';return fixture;')(require,__dirname);
const startAt='2026-12-27T03:00:00Z',endAt='2026-12-28T03:00:00Z',dataCutoff='2026-12-27T10:30:00Z';
const capabilities={successCohort:'created_at_current_stored_status',independentSuccessWindow:false};
function sample(){
 const platform={id:'a',name:'Example',timezone:'America/Sao_Paulo',country:'巴西',source:'panda',currency:'BRL',capabilities};
 return {platform,startAt,endAt,successBasis:'created',capabilities,pandaCoverage:{reason:'verified_created_prefix_only',effectiveStartAt:startAt,requestedStartAt:startAt,requestedEndAt:endAt,dataCutoff,effectiveEndAt:dataCutoff},
  groups:{provider:[{provider:'dp-univepay',direction:'charge',currency:'BRL',all_count:1,success_count:1}]}};
}
test('a returned prefix cannot turn an intake receipt into a whole day of orders',()=>{
 const r=sample(),date='2026-12-27';
 const L={from:date,to:date,results:[r],queryPlatforms:[r.platform],providerIntake:{from:date,to:date,status:'ready',platforms:[{id:'a',received:true,complete:true,status:'complete',days:[{date,complete:true,received:true}]}]}};
 const c=summary.intakeCoverage(L,'charge');
 assert.equal(c.requested,1);assert.equal(c.complete,0);assert.equal(c.partial,true);assert.equal(c.received,1);
 assert.match(c.platforms[0].readMessage,/07:30:00/);
});
for(const invalid of [false,true])test('Brazil merged order drawer '+(invalid?'rejects conflicting cutoffs':'limits order reads to the verified interval'),async()=>{
 const h=fixture(),r=sample();
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../admin-preview/live-provider-aliases.js'),'utf8'),h.root);
 if(invalid)r.pandaCoverage.effectiveEndAt=endAt;
 Object.assign(h.L,{currency:'BRL',country:'巴西',results:[r]});
 h.setHandler(q=>({successBasis:'created',capabilities,total:1,rows:[{provider:'UnivePay',raw_provider:'dp-univepay',order_number:'test',amount:1}]}));
 await h.api.open('UnivePay','','charge');
 assert.equal(h.requests.length,invalid?0:1);
 if(invalid){assert.match(h.html(),/时段不一致/);return}
 assert.equal(h.requests[0].startAt,startAt);assert.equal(h.requests[0].endAt,dataCutoff);
 assert.ok(h.requests[0].providers.includes('dp-univepay'));assert.ok(h.requests[0].providers.includes('Univepay'));
 assert.match(h.html(),/部分时段/);
 await h.root.liveProviderOrderBasis('created');assert.equal(h.requests.at(-1).endAt,dataCutoff);
});
