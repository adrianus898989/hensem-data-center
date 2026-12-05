const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const platform = {id:'66',name:'6ECLUB',sourceName:'6ECLUB',source:'NEWAR',country:'印度',identityCountry:'印度',team:'M8',timezone:'Asia/Kolkata',currency:'INR'};
const row = {platform:'6ECLUB',source:'NEWAR',country:'印度',statisticBasis:'created_at_current_status',
  total:50,avgSeconds:null,durationBasis:'source_submitted_to_handled',durationSampleCount:0};
const compact = {total:60,avgSeconds:null,durationBasis:null,durationSampleCount:0};

function cells(current, previous=compact) {
  const root = {HensemLiveFilters:{multi:()=>''},AbortController,setTimeout,clearTimeout};
  root.window=root;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../admin-preview/live-withdraw-pages.js'),'utf8'),root);
  const L={catalogReady:true,catalog:[platform],country:'印度',team:'M8',multi:{team:['M8']},
    from:'2026-12-04T00:00:00',to:'2026-12-04T23:59:59',successFrom:'',successTo:''};
  const rendered=[];
  const page = root.HensemLiveWithdrawPages.create({L,page:()=>'auto_withdraw',E:String,C:String,N:String,R:()=>'',
    box:(_title,body)=>body,table:(headers,rows)=>{rendered.push({headers,rows});return '';},render(){}});
  page.state.data={rows:[{...current,previous}],total:1,totals:{},notes:[],
    startDate:'2026-12-04',endDate:'2026-12-04',previousStartDate:'2026-12-03',previousEndDate:'2026-12-03'};
  page.render();
  const table=rendered.find(t=>t.headers.some(h=>h.includes('平均处理用时')));
  const i=table.headers.findIndex(h=>h.includes('平均处理用时'));
  return table.rows[0].slice(i,i+3);
}

test('6ECLUB shows the confirmed lack of duration samples for each populated period and leaves the change unknown',()=>{
  const [today,yesterday,delta]=cells(row);
  for(const cell of [today,yesterday]){
    assert.match(cell,/>无有效耗时样本</);
    assert.match(cell,/同一主单的提交时间和处理完成时间/);
    assert.doesNotMatch(cell,/缺完成时间|源日报|0秒/);
  }
  assert.doesNotMatch(delta,/withdraw-delta|0秒|0%/);
});

test('empty, unverified or other periods cannot inherit the same diagnosis',()=>{
  for (const patch of [{total:0},{total:null},{durationSampleCount:null},{durationSampleCount:1},
    {country:'巴西'},{platform:'9KCLUB'},{source:'AR'},{durationBasis:'source_reported_processing'}]){
    assert.doesNotMatch(cells({...row,...patch})[0],/无有效耗时样本/);
    assert.doesNotMatch(cells(row,{...compact,...patch})[1],/无有效耗时样本/);
  }
  assert.doesNotMatch(cells(row,null)[1],/无有效耗时样本/);
  const [valid,prior]=cells({...row,avgSeconds:0,durationSampleCount:2});
  assert.match(valid,/0秒/);
  assert.match(prior,/无有效耗时样本/);
});
