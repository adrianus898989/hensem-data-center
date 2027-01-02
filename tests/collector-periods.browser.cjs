// Exercise the production modules against a bounded offline transport. Never load the real site.
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_PATH||'playwright');
const common=fs.readFileSync(path.join(__dirname,'hourly-rate-matrices.browser.cjs'),'utf8').split('\nasync function inspect(')[0];
const {fixture,platforms,css,js}=new Function('require','__dirname',common+'\nreturn {fixture,platforms,css,js}')(require,__dirname);
const sample={version:1,partial:true,asOf:'2027-01-02T04:10:00Z',records:[{
 taskId:'ar',platform:'TEST',business:'withdraw_daily',periodKey:'day_01',zone:'Asia/Kolkata',
 start:'2026-12-31T18:30:00Z',end:'2027-01-01T18:30:00Z',group:'Demo',dueAt:null,
 source:{count:22,amounts:{INR:'383.10',USDT:'8.001'}},m8:null,delivery:{status:'failed',at:'2027-01-01T19:02:03Z',reason:'network',proof:null}
}]};
async function check(browser,width){
 const page=await browser.newPage({offline:true,viewport:{width,height:820},locale:'zh-CN'});
 const errors=[],external=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(4000);
 const nodes=['filters','scope','page'];
 await page.route('**/*',route=>{
  if(route.request().url()==='https://fixture.test/')return route.fulfill({contentType:'text/html',body:
   '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body class="live-admin">'+
   '<nav id="nav"></nav><main class="main"><header style="height:56px" class="topbar"><span id="crumbTitle"></span><div class="top-right"><div id="headerActivityV3"></div></div></header><div class="content"><div class="page-title"><div id="eyebrow"></div><h1 id="pageTitle"></h1><div id="pageSubtitle"></div><div class="title-actions"></div></div>'+
   nodes.map(id=>'<div id="'+id+'"></div>').join('')+'<div class="bottom-note"></div></div></main></body></html>'});
  external.push(route.request().url());return route.abort();
 });
 try{
  await page.goto('https://fixture.test/');await page.addStyleTag({content:css});await page.evaluate(fixture,{page:'collector_control',platforms});
  await page.evaluate(sample=>{
   window.reads=[];window.hensemLiveRequest=async q=>{
    reads.push(q.operation);
    if(q.action==='collectorControl'&&q.operation==='overview')return {ok:true,canEdit:true,devices:[]};
    if(q.action==='collectorControl'&&q.operation==='businessRecords')return {ok:true,recordsSnapshot:sample};
    throw Error('unexpected read');
   };
  },sample);
  await page.addScriptTag({content:js});
  const toggle=page.locator('[onclick="collectorToggleRecords(this)"]');
  await toggle.waitFor();assert.deepEqual(await page.evaluate(()=>reads),['overview']);
  assert.equal(await page.locator('.m8-periods').count(),0);
  await toggle.click();const box=page.locator('.m8-periods');await box.getByText('TEST',{exact:true}).waitFor();
  assert.match(await box.innerText(),/群 · 网络异常/);assert.match(await box.innerText(),/INR 383.10/);
  assert.match(await box.innerText(),/USDT 8.001/);assert.match(await box.innerText(),/2027-01-02 00:32:03/);
  await box.locator('[data-cr-filter=failed]').click();await box.locator('[data-cr-row]').click();
  await page.evaluate(()=>window.collectorRefresh());
  assert.match(await box.innerText(),/day_01/);assert.deepEqual(await page.evaluate(()=>reads),['overview','businessRecords','overview']);
  await toggle.click();assert.equal(await page.locator('#m8-period-host').count(),0);
  await page.evaluate(()=>{window.hensemRoleAccess.mode='assigned';window.hensemRoleAccess.permissions=['collector_control.view'];window.render()});
  assert.equal(await toggle.count(),0);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log(width,'integrated: OK');
 }catch(e){console.error(errors,external,await page.evaluate(()=>document.body.innerText.slice(0,450)));throw e;}
 finally{await page.close();}
}
(async()=>{const b=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});try{for(const w of [1440,390])await check(b,w)}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
