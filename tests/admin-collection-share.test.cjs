const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const harness=fs.readFileSync(path.join(__dirname,'admin-provider-payout.test.cjs'),'utf8').split(/\ntest\(/)[0];
const {fixture,order,verifiedFee}=new Function('require','__dirname',harness+';return {fixture,order,verifiedFee};')(require,__dirname);
const entry=(id,provider,amount,count,submitted,fee,currency='BRL')=>verifiedFee(order(id,'ar',amount,count,{direction:'charge',provider,all_count:submitted,currency}),fee);
function open(rows,setup=()=>{}){
 const h=fixture(rows);
 Object.assign(h.L,{country:'巴西',currency:'BRL',localSize:1});setup(h);
 h.render('charge');
 assert.match(h.html(),/代收占比/);h.root.providerCollectionView(1);
 if(rows.length)assert.match(h.html(),/collection-share-table/);
 return h;
}
const cells=(html,part='tbody')=>[...html.split('<'+part+'>')[1].split('</'+part+'>')[0].matchAll(/<tr>(.*?)<\/tr>/g)].map(r=>[...r[1].matchAll(/<td>(.*?)<\/td>/g)].map(x=>x[1].replace(/<[^>]+>/g,'')));
test('collection share uses raw created counts across pages, deduplicated merchant identities and weighted successful shares',()=>{
 const h=open([entry('a','UnivePayBRL-PIX',400,2,20,12),entry('b','Univepay',100,3,5,3),entry('a','OtherPay',300,10,10,5)],h=>{
 h.L.workorders={byProvider:[{provider:'TicketOnly',direction:'charge',submittedCount:9999}]};
 });
 assert.match(h.html(),/提交笔数/);assert.doesNotMatch(h.html(),/TicketOnly|工单提交笔数/);
 assert.deepEqual(cells(h.html())[0].slice(1),['UnivePay','2','2','25','500.00','5','20.00%','62.50%','33.33%','3.00%','15.00','75.00%']);
 assert.deepEqual(cells(h.html(),'tfoot')[0].slice(2,10),['2','3','35','800.00','15','42.86%','100.00%','100.00%']);
 h.root.providerCollectionSort('success');assert.equal(cells(h.html())[0][1],'OtherPay');
 h.root.providerCollectionSort('submitted');assert.equal(cells(h.html())[0][1],'UnivePay');
 h.root.providerCollectionSort('submitted');assert.equal(cells(h.html())[0][1],'OtherPay');
 h.root.providerCollectionView(0);assert.match(h.html(),/provider-summary-table/);assert.equal(h.networkCalls(),0);
 h.render('withdraw');assert.doesNotMatch(h.html(),/代收占比|collection-view-tabs/);
});
test('unknown and zero-dimension shares, original channel distinctions, currency separation',()=>{
 const h=open([entry('a','A',0,0,0,0),entry('a','A',1,1,2,.1,'USD')]);
 assert.equal((h.html().match(/<thead>/g)||[]).length,2);assert.equal(cells(h.html())[0][7],'—');assert.match(h.html(),/\(USD\)/);
 assert.match(h.html(),/\(BRL\)/);assert.doesNotMatch(h.html(),/NaN|Infinity/);
 const k=open([order('a','ar',10,1,{direction:'charge',provider:'ABC',currency:'BRL'}),entry('a','BB',10,1,2,3)]);
 assert.equal(cells(k.html()).find(r=>r[1]==='BB').at(-1),'—');
 assert.equal(cells(k.html()).find(r=>r[1]==='ABC')[11],'—');
});
test('no guessed totals on pending or failed requests and no access on dirty selections',()=>{
 const h=open([],h=>{h.L.results=[];h.L.queryPlatforms=[{id:'missing',name:'A'}];h.L.queryFailures=[{id:'missing'}]});
 assert.match(h.html(),/当前读取尚未完整/);assert.doesNotMatch(h.html(),/0\.00%/);
 h.L.dirty=true;h.root.providerCollectionView(0);assert.equal(h.L.collectionShare,true);
});
test('live collection view keeps platform scope and performs no requests on switching or sorting',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'admin-panda-provider-summary.test.cjs'),'utf8').split('for(const [page,direction]')[0];
 const {setup,settle,native,ar}=new Function('require','__dirname',source+';return {setup,settle,native,ar}')(require,__dirname);
 const h=await setup('providers',[ar,native(1)]);
 await h.c.liveQuery();await settle();
 const n=h.calls.length;
 h.c.providerCollectionView(1);h.c.providerCollectionSort('submitted');await settle();
 assert.match(h.html(),/collection-share-table/);assert.match(h.html(),/liveProviderOrders\([^)]*BRL/);
 assert.match(h.html(),/1,200\.00/);assert.equal(h.calls.length,n);
 h.c.providerCollectionView(0);assert.match(h.html(),/provider-summary-table/);
});
test('a different provider with missing data suppresses only the affected shares and totals',()=>{
 for(const key of ['success_amount','success_count']){
  const a=entry('a','KnownPay',100,1,2,3),b=entry('b','SparsePay',200,1,2,4);
  b[key]=null;
  const html=open([a,b]).html(),r=cells(html).find(x=>x[1]==='KnownPay');
  assert.deepEqual(r.slice(4,8),['2','100.00','1','50.00%']);
  assert.equal(r[11],'3.00');
  assert.equal(r[key==='success_amount'?8:9],'—');
  assert.equal(cells(html,'tfoot')[0][key==='success_amount'?5:6],'—');
 }
});
