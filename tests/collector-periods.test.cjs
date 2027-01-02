const test = require('node:test'),assert = require('node:assert/strict');
const fs = require('node:fs'),path = require('node:path'),vm = require('node:vm');
const ctx={};
vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../admin-preview/live-collector-records.js'),'utf8'),ctx);
const {validate,classify,create}=ctx.HensemCollectorRecords;
const snap=()=>({version:1,partial:true,asOf:'2027-01-02T00:01:00Z',records:[
 {taskId:'test',platform:'DEMO',business:'alert',periodKey:'p1',zone:'Asia/Kolkata',
  start:'2027-01-01T18:30:00Z',end:'2027-01-01T18:45:00Z',group:'IN_A',dueAt:'2027-01-02T05:30:00+05:30',
  source:{count:0,amounts:{INR:'0.00'}},m8:{status:'confirmed',proof:'ok_1',reason:null,at:'2027-01-02T00:00:00Z',count:0,amounts:{INR:'0'}},delivery:null}
]});
function info(snapshot){return classify(validate(snapshot).records[0],Date.parse(snapshot.asOf));}
test('published orders and real zero never prove a group receipt',()=>{
 const s=snap(),r=s.records[0];assert.equal(info(s).delivery,'unknown');assert.equal(info(s).match,'笔数金额一致');
 r.m8.status='partial';assert.equal(info(s).match,'核对时均未见单');
 r.dueAt='2027-01-02T00:01:01Z';assert.equal(info(s).delivery,'future');
 r.dueAt=null;assert.equal(info(s).delivery,'unknown');
 r.group=null;assert.equal(info(s).delivery,'none');
 r.source=null;assert.equal(info(s).match,'源站待核');
});
test('delivery success does not prove M8 and failure can coexist with a confirmed receipt',()=>{
 const s=snap(),r=s.records[0];r.delivery={status:'failed',at:s.asOf,proof:null,reason:'timeout'};
 assert.equal(info(s).failure,true);assert.equal(info(s).m8,'confirmed');assert.match(info(s).why[0],/超时/);
 r.delivery={status:'confirmed',at:s.asOf,proof:'sent_01',reason:null};r.m8=null;
 assert.equal(info(s).m8,'unknown');assert.equal(info(s).delivery,'confirmed');
 r.delivery.at=null;assert.throws(()=>info(s));
});
test('no cross-currency offset, coercion or equality when an amount is unknown',()=>{
 const s=snap(),r=s.records[0];r.source.amounts={INR:'1',USDT:'2'};r.m8.amounts={INR:'2',USDT:'1'};assert(info(s).diff);
 r.m8.amounts={INR:'1.0'};assert.match(info(s).match,/金额待核/);
 r.m8.amounts={INR:'1.00',USDT:'2.0000000'};assert(!info(s).diff);
 r.source.amounts=r.m8.amounts=null;assert.match(info(s).match,/金额待核/);
 r.source.amounts={INR:'999999999999999999.00000001'};r.m8.amounts={INR:'999999999999999999.00000002'};
 assert(info(s).diff);r.m8.count=1;assert.equal(info(s).match,'笔数差异');
});
test('duplicate identities, forged fields and unknown errors fail closed',()=>{
 const s=snap();s.records.push({...s.records[0]});assert.throws(()=>info(s));
 for(const extra of [{platform:'<svg>'},{zone:'Bad/Zone'},{source:{count:0,amounts:{INR:0}}},{delivery:{status:'failed',at:s.asOf,reason:'private-text',proof:null}}]){
  const bad=snap();Object.assign(bad.records[0],extra);assert.throws(()=>info(bad));
 }
});
const host=()=>({innerHTML:'',replaceChildren(){this.innerHTML=''},addEventListener(){},removeEventListener(){},querySelector(){return null}});
test('one manual read, no retained response after collapse, permission loss or exception',async()=>{
 let permit=true,respond,q;const element=host();
 const ctrl=create({request:req=>{q=req;return new Promise(r=>respond=r)},active:()=>true,allowed:()=>permit});
 const first=ctrl.mount(element);assert.equal(q.operation,'businessRecords');assert.match(element.innerHTML,/正在核对/);
 ctrl.unmount();respond({ok:true,recordsSnapshot:snap()});await first;assert.equal(element.innerHTML,'');
 const second=ctrl.mount(element);permit=false;respond({ok:true,recordsSnapshot:snap()});await second;assert.equal(element.innerHTML,'');
 permit=true;const third=ctrl.mount(element);respond({ok:true,recordsSnapshot:null});await third;assert.match(element.innerHTML,/尚未接入/);
 const fourth=ctrl.refresh();respond({ok:true,recordsSnapshot:{...snap(),records:[]}});await fourth;assert.match(element.innerHTML,/未提供业务记录/);
 const fifth=ctrl.refresh();respond({ok:false,error:'sensitive'});await fifth;assert.doesNotMatch(element.innerHTML,/sensitive/);assert.match(element.innerHTML,/失败/);
});
test('PANDA cumulative half-hour proof without a send time stays in the unverified delivery filter',async()=>{
 const s=snap(),r=s.records[0],element=host();
 Object.assign(r,{taskId:'panda',business:'report_30m',zone:'America/Sao_Paulo',group:'BR_A',
  start:'2027-01-01T00:00:00-03:00',end:'2027-01-01T21:00:00-03:00',dueAt:'2027-01-01T21:00:00-03:00',
  source:null,m8:null,delivery:{status:'partial',at:null,proof:'sent_alias_01',reason:null}});
 assert.equal(info(s).delivery,'partial');
 const ctrl=create({request:async()=>({ok:true,recordsSnapshot:s}),active:()=>true,allowed:()=>true});
 await ctrl.mount(element);
 assert.match(element.innerHTML,/<option value="report_30m">半小时报表（当日累计）<\/option>/);
 assert.match(element.innerHTML,/panda · 半小时报表（当日累计）/);
 assert.match(element.innerHTML,/群回执待核 <b>1<\/b>/);
 assert.match(element.innerHTML,/群已确认 <b>0<\/b>/);
 assert.match(element.innerHTML,/cr-partial">证据不全<\/span><small>未提供发送时间<\/small>/);
 assert.match(element.innerHTML,/群凭据<\/b> sent_alias_01/);
 assert.doesNotMatch(element.innerHTML,/cr-confirmed|回执 2027|核对 2027/);
 ctrl.unmount();
 r.delivery.status='confirmed';assert.throws(()=>info(s));
});
