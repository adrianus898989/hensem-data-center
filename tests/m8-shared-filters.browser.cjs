// Offline layout check. Real report controls populated by the synthetic M8 fixtures.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_PATH || 'playwright');
const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
function fixture(name,limit,source) {
  const body=read('tests/'+name).split(limit)[0];
  return new Function('require','__dirname',body+';return '+source)(require,__dirname);
}
function styles(file,key) {
  const src=read('src/lib/dashboardLight/'+file+'.ts').replace(/export const /g,'const ');
  return new Function(src+';return '+key)();
}
const overlay=JSON.parse(read('admin-preview/build-restoration.py').match(/^styles = (\[.*\])/m)[1].replaceAll("'",'"'));
const css=['live-data.css',...overlay].map(n=>read('admin-preview/'+n)).join('\n')+
 styles('lightPilotStyles','LIGHT_PILOT_STYLES')+styles('lightPilotReports','LIGHT_PILOT_REPORT_STYLES');
async function controls() {
 const result={};
 const {setup,settle}=fixture('admin-comparison-consumers.test.cjs',/\nfor\(const page/,'{setup,settle}');
 for(const page of ['providers','merchants']){
   const h=await setup(page);await h.c.liveQuery();await settle();
   result[page]='<div id="liveFilters">'+h.nodes.get('liveFilters').innerHTML+'</div>';
 }
 const auto=fixture('withdraw-prepared-ui.test.cjs','for(const view of','fixture')();
 auto.context.HensemLiveFilters=require('../admin-preview/live-filter-controls.js');
 result.auto_withdraw=auto.page.render();
 result.payout_attempt_failures=fixture('admin-payout-attempt-failures-ui.test.cjs','function helper(','fixture')().ui.html();
 return result;
}
(async()=>{
 const pages=await controls();
 const browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
 try {
  const widths=[1920,1600,1500,1180,980,760,590,455,390,320];
  const tab=await browser.newPage({locale:'zh-CN',viewport:{width:1920,height:860}});
  await tab.route('**/*',r=>r.abort());
  for(const [key,html] of Object.entries(pages)){
    await tab.setContent('<!doctype html><html data-m8-light-pilot="1" data-m8-report-pilot><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;font:14px system-ui}'+css+'</style><body class="live-admin"><section id="page">'+html+'</section></body></html>');
    const form=tab.locator('.live-business-filters').first();
    assert.equal(await form.count(),1,key);
    for(const size of widths){
      const name=key+' '+size+'px';
      await tab.setViewportSize({width:size+40,height:900});
      await tab.locator('#page').evaluate((el,n)=>el.style.width=n+'px',size);
      const facts=await form.evaluate(f=>{
        const bounds=f.getBoundingClientRect();
        const boxes=selector=>[...f.querySelectorAll(selector)].map(el=>el.getBoundingClientRect()).filter(r=>r.width && r.height);
        const clocks=boxes('.live-metric-endpoint input');
        const controls=boxes('.live-query-actions .btn,.live-date-shortcuts .btn,.live-metric-endpoint input,.live-metric-zone,.live-field > select,.live-multi summary');
        return {
          width:f.clientWidth,scroll:f.scrollWidth,height:Math.round(bounds.height),
          times:clocks.length,minClock:Math.min(...clocks.map(r=>r.width)),
          shortcuts:boxes('.live-date-shortcuts .btn').length,
          actions:boxes('.live-query-actions .btn').length,
          fit:controls.every(r=>r.left>=bounds.left-1 && r.right<=bounds.right+1 && r.bottom<=bounds.bottom+1),
          overlap:controls.some((r,i)=>controls.slice(i+1).some(b=>
            Math.min(r.right,b.right)-Math.max(r.left,b.left)>1 && Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)>1))
        };
      });
      const daily=key==='payout_attempt_failures';
      assert.ok(facts.scroll<=facts.width+1 && facts.fit && !facts.overlap,name+' controls fit '+JSON.stringify(facts));
      assert.ok(facts.shortcuts>=5 && facts.actions>=2,name+' retains actions and presets '+JSON.stringify(facts));
      assert.equal(facts.times,daily?2:4,name+' date fields');
      assert.ok(facts.minClock>=(daily?120:204),name+' date length '+facts.minClock);
      if(size>=1600) assert.ok(facts.height<=(daily?90:130),name+' desktop height '+facts.height);
      if(size===390 || size===1600) console.log(name+' height '+facts.height+'px');
    }
  }
  console.log(Object.keys(pages).length*widths.length+' offline layouts passed');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
