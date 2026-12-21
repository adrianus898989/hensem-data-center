const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const code=fs.readFileSync(require('node:path').join(__dirname,'../admin-preview/live-provider-intake.js'),'utf8');
const context={};vm.runInNewContext(code,context);const api=context.HensemProviderIntake;
const from='2026-09-29',to=from,p={id:'p1',name:'51GAME',source:'ar'},feed={id:'f1',platformId:'p1',dataset:'orders',direction:'charge',timezone:'Asia/Kolkata'};
const day=overrides=>({feedId:'f1',date:from,status:'received',received:true,complete:false,zeroConfirmed:false,expected:true,evidence:'records_received_completeness_unverified',...overrides});
const response=rows=>({version:1,complete:true,checkedAt:'2026-09-30T10:00:00Z',feedIds:['f1'],startAt:from,endAt:to,rows});
test('success-only rows do not satisfy created-day coverage',()=>{
 const result=api.summarize(p,feed,[day({received:false,status:'not_received',evidence:'only_success_day_records_received'})],from,to);
 assert.equal(result.received,false);assert.equal(result.complete,false);assert.equal(result.status,'missing');assert.deepEqual(Array.from(result.missingDates),[from]);assert.match(result.message,/未收到该创建日订单/);
});
test('received is not complete and zero requires an explicit complete receipt',()=>{
 assert.equal(api.summarize(p,feed,[day({})],from,to).status,'received');
 assert.equal(api.summarize(p,feed,[day({})],from,to).complete,false);
 assert.equal(api.summarize(p,feed,[day({status:'zero_complete',zeroConfirmed:true,complete:true})],from,to).status,'zero_complete');
 assert.throws(()=>api.validate(response([day({status:'zero_complete',zeroConfirmed:false})]),[feed],from,to));
});
test('all selected dates must be present, even if one date has data',()=>{
 assert.throws(()=>api.validate(response([]),[feed],from,to),/缺少日期/);
 assert.throws(()=>api.validate(response([day({}),day({})]),[feed],from,to),/重复日期/);
 const result=api.summarize(p,feed,[day({})],'2026-09-28',to);
 assert.equal(result.received,false);assert.equal(result.complete,false);
});
test('only exact platform and direction feeds are read, with bounded batches and no provider filter',async()=>{
 const calls=[],feeds=Array.from({length:9},(_,i)=>({...feed,id:'f'+i,platformId:'p'+i})),platforms=feeds.map((f,i)=>({...p,id:f.platformId}));
 const loader=api.create({request:async q=>{calls.push(q);if(['orderCatalog','catalog'].includes(q.operation))return {version:1,complete:true,feeds:[...feeds,{...feed,id:'withdraw',direction:'withdraw'}]};return {...response(q.feedIds.map(id=>day({feedId:id}))),feedIds:q.feedIds};}});
 const result=await loader.load({platforms,direction:'charge',from,to,providers:['UPI-QR']});
 assert.equal(result.platforms.length,9);assert.equal(result.status,'ready');assert.deepEqual(calls.slice(1).map(q=>q.feedIds.length),[2,2,2,2,1]);
 assert(calls.every(q=>!('providers' in q)&&!('status' in q)));assert(!calls.some(q=>q.feedIds?.includes('withdraw')));
});
test('transport or malformed coverage failure stays unknown rather than inventing missing orders',async()=>{
 const loader=api.create({request:async q=>['orderCatalog','catalog'].includes(q.operation)?{version:1,complete:true,feeds:[feed]}:response([])});
 const result=await loader.load({platforms:[p],direction:'charge',from,to});assert.equal(result.platforms[0].status,'unverified');assert.equal(result.platforms[0].missingDates.length,0);assert.match(result.error,/核对失败/);
});
test('cancelled reads cannot populate a later query',async()=>{
 let resolve;const loader=api.create({request:()=>new Promise(r=>{resolve=r;})});
 const pending=loader.load({platforms:[p],direction:'charge',from,to});loader.cancel();resolve({version:1,complete:true,feeds:[feed]});await assert.rejects(pending,/已暂停/);
});
test('same scoped catalog can be shared by current and comparison checks; cancellation clears it',async()=>{
 let catalogs=0;const loader=api.create({request:async q=>{if(['orderCatalog','catalog'].includes(q.operation)){catalogs++;return {version:1,complete:true,feeds:[feed]};}return response([day({})]);}});
 await Promise.all([loader.load({platforms:[p],direction:'charge',from,to}),loader.load({platforms:[p],direction:'charge',from,to})]);assert.equal(catalogs,1);
 loader.cancel();await loader.load({platforms:[p],direction:'charge',from,to});assert.equal(catalogs,2);
});
test('unknown source timezone never falls back to the browser date for completeness',()=>{
 for(const timezone of [undefined,'','Not/A_Timezone'])assert.throws(()=>api.validate(response([day({status:'complete',complete:true})]),[{...feed,timezone}],from,to),/缺少日期/);
 const unknown=day({date:null,status:'unverified',received:false,expected:false,evidence:'source_timezone_unknown'});api.validate(response([unknown]),[{...feed,timezone:null}],from,to);
 const result=api.summarize(p,{...feed,timezone:null},[unknown],from,to);assert.equal(result.status,'unverified');assert.match(result.days[0].notes,/时区/);assert.doesNotMatch(result.days[0].notes,/未来/);
});
test('contradictory zero flags cannot manufacture a confirmed zero platform',()=>{
 for(const overrides of [{status:'received',zeroConfirmed:true},{status:'not_received',received:false,zeroConfirmed:true},{status:'complete',complete:true,zeroConfirmed:true}])assert.throws(()=>api.validate(response([day(overrides)]),[feed],from,to),/不完整/);
 api.validate(response([day({status:'zero_complete',received:false,zeroConfirmed:true,complete:true})]),[feed],from,to);
});
test('legacy success-only evidence cannot masquerade as received creation data',()=>{
 const result=api.summarize(p,feed,[day({status:'received',received:true,evidence:'only_success_day_records_received'})],from,to);assert.equal(result.received,false);assert.equal(result.status,'missing');assert.equal(result.days[0].received,false);assert.deepEqual(Array.from(result.missingDates),[from]);
});
test('partial and failed source days retain receipt evidence but cannot complete the date range',()=>{
 for(const status of ['partial','failed']){const result=api.summarize(p,feed,[day({status,received:true,complete:false})],from,to);assert.equal(result.complete,false);assert.equal(result.status,'received');assert.deepEqual(Array.from(result.missingDates),[]);assert.deepEqual(Array.from(result.verificationDifferenceDates),[from]);assert.equal(result.received,true);assert.equal(result.days[0].received,true);}
 const unknown=api.summarize(p,feed,[day({status:'unverified',received:false})],from,to);assert.equal(unknown.status,'unverified');assert.equal(unknown.missingDates.length,0);
});
test('creation source matching cannot be satisfied by success reports, aliases, or the opposite direction',async()=>{
 const calls=[],loader=api.create({request:async q=>{calls.push(q);return {version:1,complete:true,feeds:[{...feed,dataset:'collection_success'},{...feed,id:'alias',platformId:'other-id'},{...feed,id:'payout',direction:'withdraw'}]};}});
 const result=await loader.load({platforms:[p],direction:'charge',from,to});assert.equal(calls.length,1);assert.equal(result.platforms[0].status,'unverified');assert.equal(result.platforms[0].missingDates.length,0);
});
test('responses cannot inject unrelated feeds or adjacent-date source facts',()=>{
 for(const malformed of [response([day({feedId:'foreign'})]),{...response([day({})]),feedIds:['foreign']},response([day({date:'2026-09-28'})]),{...response([day({})]),startAt:'2026-09-28'}])assert.throws(()=>api.validate(malformed,[feed],from,to));
});
test('source local midnight controls the expected date set independently of client time',()=>{
 const r={...response([day({})]),checkedAt:'2026-09-29T20:00:00Z'};api.validate(r,[feed],from,to);
 assert.throws(()=>api.validate(r,[{...feed,timezone:'America/New_York'}],from,to),/缺少日期/);
 api.validate({...r,rows:[]},[{...feed,timezone:'America/New_York'}],from,to);
});
test('cancellation during a batch stops later batches and invalidates the pending result',async()=>{
 const feeds=Array.from({length:5},(_,i)=>({...feed,id:'f'+i,platformId:'p'+i})),platforms=feeds.map(f=>({...p,id:f.platformId})),calls=[];const releases=[];
 const loader=api.create({request:async q=>{calls.push(q);if(['orderCatalog','catalog'].includes(q.operation))return {version:1,complete:true,feeds};return new Promise(resolve=>{releases.push(()=>resolve({...response(q.feedIds.map(id=>day({feedId:id}))),feedIds:q.feedIds}));});}});
 const pending=loader.load({platforms,direction:'charge',from,to});await new Promise(resolve=>setImmediate(resolve));loader.cancel();releases.forEach(release=>release());await assert.rejects(pending,/已暂停/);assert.deepEqual(calls.filter(q=>q.operation==='rows').map(q=>q.feedIds.length),[2,2]);
});
test('current and comparison loads preserve independent date scopes while sharing authorized source catalog',async()=>{
 const calls=[],loader=api.create({request:async q=>{calls.push(q);if(['orderCatalog','catalog'].includes(q.operation))return {version:1,complete:true,feeds:[feed]};return {...response([day({date:q.startAt})]),startAt:q.startAt,endAt:q.endAt};}});
 const [current,previous]=await Promise.all([loader.load({platforms:[p],direction:'charge',from,to}),loader.load({platforms:[p],direction:'charge',from:'2026-09-28',to:'2026-09-28'})]);
 assert.equal(current.from,from);assert.equal(previous.from,'2026-09-28');assert.equal(current.platforms[0].days[0].date,from);assert.equal(previous.platforms[0].days[0].date,'2026-09-28');assert.equal(calls.filter(q=>['orderCatalog','catalog'].includes(q.operation)).length,1);
});
function rowsFor(q,overrides={}){const rows=[];for(let d=Date.parse(q.startAt);d<=Date.parse(q.endAt);d+=86400000)for(const feedId of q.feedIds)rows.push(day({feedId,date:new Date(d).toISOString().slice(0,10),status:'complete',complete:true,...overrides}));return {...response(rows),feedIds:q.feedIds,startAt:q.startAt,endAt:q.endAt};}
test('a slow platform is retried once by itself and cannot discard its successful neighbour',async()=>{
 const feeds=[feed,{...feed,id:'f2',platformId:'p2'}],calls=[],progress=[],loader=api.create({request:async q=>{calls.push(q);if(q.operation==='orderCatalog')return {version:1,complete:true,feeds};if(q.feedIds.includes('f2'))throw Error('statement timeout');return rowsFor(q);}});
 const result=await loader.load({platforms:[p,{...p,id:'p2',name:'OTHER'}],direction:'charge',from,to,onProgress:r=>progress.push(r)});
 assert.deepEqual(calls.filter(q=>q.operation==='rows').map(q=>Array.from(q.feedIds)),[['f1','f2'],['f1'],['f2']]);assert.equal(result.platforms[0].complete,true);assert.equal(result.platforms[1].status,'unverified');assert.equal(result.platforms[1].missingDates.length,0);assert.match(result.platforms[1].message,/statement timeout/);assert(progress.some(r=>r.status==='loading'&&r.platforms[0].complete));
});
test('malformed and permission failures are not retried or converted to missing source evidence',async()=>{
 for(const fail of [()=>{throw Error('没有访问权限')},q=>({...rowsFor(q),complete:false})]){let rows=0;const loader=api.create({request:async q=>q.operation==='orderCatalog'?{version:1,complete:true,feeds:[feed]}:(rows++,fail(q))});const result=await loader.load({platforms:[p],direction:'charge',from,to});assert.equal(rows,1);assert.equal(result.platforms[0].missingDates.length,0);assert.equal(result.platforms[0].status,'unverified');}
});
test('seven-day fragments retain verified missing dates independently of a failed adjacent window',async()=>{
 const calls=[],loader=api.create({request:async q=>{calls.push(q);if(q.operation==='orderCatalog')return {version:1,complete:true,feeds:[feed]};if(q.startAt==='2026-09-27')throw Error('timeout');return rowsFor(q,{status:'not_received',received:false,complete:false,evidence:'only_success_day_records_received'});}});
 const result=await loader.load({platforms:[p],direction:'charge',from:'2026-09-20',to});assert.equal(result.platforms[0].missingDates.length,7);assert(!result.platforms[0].missingDates.includes('2026-09-27'));assert.equal(result.platforms[0].days.find(d=>d.date==='2026-09-27').status,'unverified');assert.match(result.platforms[0].message,/2026-09-27 至 2026-09-29：timeout/);assert.equal(calls.filter(q=>q.startAt==='2026-09-27').length,2);
});
test('only successful exact-scope fragments are reused briefly; expiry and explicit refresh force revalidation',async()=>{
 const started=Date.parse('2026-09-30T10:00:00Z');let time=started,fail=true;const calls=[],feeds=[feed,{...feed,id:'f2',platformId:'p2'}],loader=api.create({accessContext:()=> 'actor:scope:v1',now:()=>time,request:async q=>{calls.push(q);if(q.operation==='orderCatalog')return {version:1,complete:true,feeds};if(fail&&q.feedIds.includes('f2'))throw Error('timeout');return rowsFor(q);}}),scope={platforms:[p,{...p,id:'p2'}],direction:'charge',from,to};
 await loader.load(scope);fail=false;const before=calls.length;await loader.load(scope);assert.deepEqual(calls.slice(before).map(q=>Array.from(q.feedIds)),[['f2']]);const cached=calls.length;await loader.load(scope);assert.equal(calls.length,cached);
 await loader.load({...scope,from:'2026-09-28',to:'2026-09-28'});assert.equal(calls.at(-1).startAt,'2026-09-28');time=started+300000;const expired=calls.length;await loader.load(scope);assert.equal(calls.length,expired+2);assert.deepEqual(Array.from(calls.at(-1).feedIds),['f1','f2']);loader.cancel();const retained=calls.length;await loader.load(scope);assert.equal(calls.length,retained);loader.clearCache();await loader.load(scope);assert.deepEqual(calls.slice(retained).map(q=>q.operation),['orderCatalog','rows']);
});
test('only an explicit unsupported operation falls back from the lighter order catalog',async()=>{
 const calls=[],loader=api.create({request:async q=>{calls.push(q);if(q.operation==='orderCatalog')throw Error('订单采集目录操作暂不支持');return q.operation==='catalog'?{version:1,complete:true,feeds:[feed]}:rowsFor(q);}});await loader.load({platforms:[p],direction:'charge',from,to});assert.deepEqual(calls.map(q=>q.operation),['orderCatalog','catalog','rows']);
 for(const message of ['timeout','没有访问权限']){const operations=[],failed=api.create({request:async q=>{operations.push(q.operation);throw Error(message)}});await assert.rejects(failed.load({platforms:[p],direction:'charge',from,to}));assert.equal(operations.length,message==='timeout'?2:1);assert(operations.every(x=>x==='orderCatalog'));}
});
test('a failed catalog is recoverable on a later explicit retry without keeping the rejected promise',async()=>{
 let failing=true,catalogs=0;const loader=api.create({request:async q=>{if(q.operation==='orderCatalog'){catalogs++;if(failing)throw Error('timeout');return {version:1,complete:true,feeds:[feed]};}return rowsFor(q);}});await assert.rejects(loader.load({platforms:[p],direction:'charge',from,to}));failing=false;assert.equal((await loader.load({platforms:[p],direction:'charge',from,to})).platforms[0].complete,true);assert.equal(catalogs,3);
});
test('current and comparison workloads never exceed two simultaneous intake requests',async()=>{
 let active=0,peak=0;const feeds=Array.from({length:8},(_,i)=>({...feed,id:'f'+i,platformId:'p'+i})),platforms=feeds.map(f=>({...p,id:f.platformId})),loader=api.create({request:async q=>{active++;peak=Math.max(peak,active);await new Promise(r=>setImmediate(r));active--;return q.operation==='orderCatalog'?{version:1,complete:true,feeds}:rowsFor(q);}});
 await Promise.all([loader.load({platforms,direction:'charge',from,to}),loader.load({platforms,direction:'charge',from:'2026-09-28',to:'2026-09-28'})]);assert.equal(peak,2);
});

test('incomplete evidence has a 30-second TTL and never becomes complete through a cache hit',async()=>{
 const start=Date.parse('2026-09-30T10:00:00Z');let time=start,rows=0;const loader=api.create({accessContext:()=> 'actor:scope:v1',now:()=>time,request:async q=>q.operation==='orderCatalog'?{version:1,complete:true,feeds:[feed]}:(rows++,response([day({})]))}),scope={platforms:[p],direction:'charge',from,to};
 assert.equal((await loader.load(scope)).platforms[0].complete,false);loader.cancel();time=start+29999;assert.equal((await loader.load(scope)).platforms[0].complete,false);assert.equal(rows,1);
 time=start+30000;await loader.load(scope);assert.equal(rows,2);
});

test('current-day evidence expires in 30 seconds and a backward clock never extends reuse',async()=>{
 const start=Date.parse('2026-09-29T10:00:00Z');let time=start,rows=0;const loader=api.create({accessContext:()=> 'actor:scope:v1',now:()=>time,request:async q=>q.operation==='orderCatalog'?{version:1,complete:true,feeds:[feed]}:(rows++,{...response([]),checkedAt:new Date(time).toISOString()})}),scope={platforms:[p],direction:'charge',from,to};
 await loader.load(scope);loader.cancel();time=start+29999;assert.equal((await loader.load(scope)).platforms[0].status,'unverified');assert.equal(rows,1);
 time=start+30000;await loader.load(scope);assert.equal(rows,2);time=start+20000;await loader.load(scope);assert.equal(rows,3);
});

test('permission, assignment, account, and logout context changes invalidate catalog and fragments',async()=>{
 let actor='user1:scope1:role1:assignment1',calls=[];const loader=api.create({accessContext:()=>actor,request:async q=>{calls.push(q.operation);return q.operation==='orderCatalog'?{version:1,complete:true,feeds:[feed]}:rowsFor(q);}}),scope={platforms:[p],direction:'charge',from,to};
 await loader.load(scope);loader.cancel();await loader.load(scope);assert.equal(calls.length,2);
 for(const next of ['user1:scope2:role1:assignment1','user1:scope2:role2:assignment1','user1:scope2:role2:assignment2','user2:scope2:role2:assignment2','']){actor=next;const before=calls.length;await loader.load(scope);assert.deepEqual(calls.slice(before),['orderCatalog','rows']);}
 loader.cancel();const before=calls.length;await loader.load(scope);assert.deepEqual(calls.slice(before),['orderCatalog','rows']);
});

test('cancelled catalog replies cannot overwrite a newer actor catalog or warm its cache',async()=>{
 let actor='old',release,catalogs=0,rows=0;const loader=api.create({accessContext:()=>actor,request:async q=>{if(q.operation==='orderCatalog'){catalogs++;if(catalogs===1)return new Promise(resolve=>{release=resolve});return {version:1,complete:true,feeds:[feed]};}rows++;return rowsFor(q);}}),scope={platforms:[p],direction:'charge',from,to};
 const old=loader.load(scope),rejected=assert.rejects(old,/已暂停/);actor='new';await loader.load(scope);release({version:1,complete:true,feeds:[{...feed,id:'obsolete'}]});await rejected;loader.cancel();await loader.load(scope);assert.equal(catalogs,2);assert.equal(rows,1);
});

test('ordinary cancellation preserves finished fragments but late rows cannot populate the next query',async()=>{
 let release,rows=0;const loader=api.create({accessContext:()=> 'actor:scope:v1',request:async q=>{if(q.operation==='orderCatalog')return {version:1,complete:true,feeds:[feed]};rows++;if(rows===1)return new Promise(resolve=>{release=()=>resolve(rowsFor(q,{status:'not_received',received:false,complete:false}));});return rowsFor(q);}}),scope={platforms:[p],direction:'charge',from,to};
 const old=loader.load(scope),rejected=assert.rejects(old,/已暂停/);await new Promise(resolve=>setImmediate(resolve));loader.cancel();assert.equal((await loader.load(scope)).platforms[0].complete,true);release();await rejected;loader.cancel();assert.equal((await loader.load(scope)).platforms[0].complete,true);assert.equal(rows,2);
});

test('native platform changes and refreshed feed metadata do not reuse another identity fragment',async()=>{
 const start=Date.parse('2026-09-30T10:00:00Z');let time=start,catalogs=0,rows=0;const loader=api.create({accessContext:()=> 'actor:scope:v1',now:()=>time,request:async q=>{if(q.operation==='orderCatalog'){catalogs++;return {version:1,complete:true,feeds:[{...feed,timezone:catalogs===1?'Asia/Kolkata':'UTC'}]};}rows++;time=start+290000;return rowsFor(q);}}),scope={platforms:[p],direction:'charge',from,to};
 await loader.load(scope);loader.cancel();await loader.load({...scope,platforms:[{...p,source:'newar'}]});assert.equal(rows,2);time=start+300000;await loader.load(scope);assert.equal(catalogs,2);assert.equal(rows,3);
});

test('server permission rejection clears cached evidence and a sibling late reply cannot restore it',async()=>{
 let catalogs=0,rows=0,release;const feeds=[feed,{...feed,id:'f2',platformId:'p2'}],loader=api.create({accessContext:()=> 'actor:scope:v1',request:async q=>{if(q.operation==='orderCatalog'){catalogs++;return {version:1,complete:true,feeds};}rows++;if(q.feedIds.includes('f2'))throw Object.assign(Error('正式数据读取未获授权，或会话已失效'),{code:'ADMIN_LIVE_SESSION_DENIED'});if(rows===1)return new Promise(resolve=>{release=()=>resolve(rowsFor(q));});return rowsFor(q);}}),scope={platforms:[p],direction:'charge',from,to};
 const first=loader.load(scope);await new Promise(resolve=>setImmediate(resolve));const denied=await loader.load({...scope,platforms:[{...p,id:'p2'}]});assert.match(denied.error,/核对失败/);release();await first;loader.cancel();await loader.load(scope);assert.equal(catalogs,2);assert.equal(rows,3);
});

test('an old actor permission failure cannot evict a newly authorized actor cache',async()=>{
 let actor='old',rejectOld,catalogs=0,rows=0;const loader=api.create({accessContext:()=>actor,request:async q=>{if(q.operation==='orderCatalog'){catalogs++;return {version:1,complete:true,feeds:[feed]};}rows++;if(rows===1)return new Promise((resolve,reject)=>{rejectOld=reject;});return rowsFor(q);}}),scope={platforms:[p],direction:'charge',from,to};
 const old=loader.load(scope),rejected=assert.rejects(old,/已暂停/);await new Promise(resolve=>setImmediate(resolve));actor='new';await loader.load(scope);rejectOld(Object.assign(Error('403 permission denied'),{code:'ADMIN_LIVE_PERMISSION_DENIED'}));await rejected;loader.cancel();await loader.load(scope);assert.equal(catalogs,2);assert.equal(rows,2);
});

test('verified pre-launch days remain visible without becoming missing or received platforms',()=>{
 const before=day({status:'not_expected',expected:false,received:false,complete:false,evidence:'before_verified_launch'});
 const item=api.summarize({...p,name:'MAAN.WIN'},feed,[before],from,to);
 assert.equal(item.status,'not_expected');assert.equal(item.expected,false);assert.equal(item.received,false);assert.equal(item.complete,false);assert.deepEqual(Array.from(item.missingDates),[]);assert.equal(item.days[0].date,from);assert.match(item.message,/开通时间/);
 // A range that reaches opening still expects its opened date, including missing data.
 const mixed=api.summarize(p,feed,[before,day({date:'2026-09-30',status:'not_received',received:false,evidence:'no_created_orders_received'})],from,'2026-09-30');
 assert.equal(mixed.expected,true);assert.equal(mixed.status,'missing');assert.deepEqual(Array.from(mixed.missingDates),['2026-09-30']);
 // Missing or contradictory evidence cannot manufacture a pre-launch exclusion.
 for(const row of [{...before,evidence:'source_timezone_unknown'},{...before,expected:true},{...before,received:true}])assert.equal(api.summarize(p,feed,[row],from,to).expected,true);
});


test('DUOLI source-day evidence is readable and never claims full-day collection',()=>{
 for(const [evidence,explanation]of [['duoli_updated_stream_only',/提现仅收到更新时间流，创建日完整性未确认/],['duoli_created_windows_status_unverified',/充值已收到实时创建订单，源状态覆盖尚未核验/]]){const result=api.summarize({...p,source:'duoli'},feed,[day({status:'partial',evidence})],from,to);assert.equal(result.complete,false);assert.match(result.message,explanation);}
});

test('Panda provider intake preserves receipt diagnostics without confusing missing orders with empty days',()=>{
 const source={...p,source:'panda'},f={...feed,system:'panda',timezone:'America/Sao_Paulo'};
 const item=detail=>day({status:detail.zeroConfirmed?'zero_complete':'received',complete:!!detail.zeroConfirmed,zeroConfirmed:!!detail.zeroConfirmed,
  evidence:'panda_created_receipts_incomplete',sourceWindowCoverage:[{direction:'charge',timeBasis:'created_at',coverageScope:'deposit_orders',complete:!!detail.zeroConfirmed,zeroConfirmed:!!detail.zeroConfirmed,...detail}]});
 const received=api.summarize(source,f,[item({missingOrderCount:1,lateOrderCount:6})],from,to);
 assert.equal(received.received,true);assert.equal(received.complete,false);
 assert.match(received.days[0].notes,/充值订单 · 有回执，缺单 1 笔，迟到已补 6 笔/);
 const zero=item({zeroConfirmed:true});assert.doesNotThrow(()=>api.validate(response([zero]),[f],from,to));
 assert.match(api.summarize(source,f,[zero],from,to).days[0].notes,/已核验零笔/);
 assert.doesNotMatch(api.summarize(p,feed,[item({missingOrderCount:7})],from,to).days[0].notes,/缺单/);
});
