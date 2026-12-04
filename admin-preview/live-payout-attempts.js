(function(){
 'use strict';
 const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const text=value=>value===null||value===undefined||value===''?'—':escape(value);
 const integer=value=>Number.isSafeInteger(Number(value))&&Number(value)>=0&&value!=null?Number(value).toLocaleString('en-US'):'—';
 const percentage=value=>value!=null&&Number.isFinite(Number(value))?(Number(value)*100).toFixed(2)+'%':'—';
 function amount(value,missing){
  if(missing>0)return '<span class="pa-missing">缺 '+integer(missing)+' 笔金额</span>';
  if(value==null||!/^[-+]?\d+(?:\.\d+)?$/.test(String(value)))return '<span class="pa-missing">未提供</span>';
  const [whole,cents='']=String(value).split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+cents.replace(/0+$/,'').padEnd(2,'0');
 }
 const dateFormatters=new Map();
 function localTime(value,zone){
  if(value==null||!zone||!Number.isFinite(Date.parse(value)))return text(value);
  try{
   if(!dateFormatters.has(zone))dateFormatters.set(zone,new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short',timeStyle:'medium',hourCycle:'h23'}));
   return '<time title="'+escape(zone)+'" datetime="'+escape(value)+'">'+escape(dateFormatters.get(zone).format(new Date(value)))+'</time>';
  }catch{return text(value);}
 }
 const group=p=>p.scopeGroup??p.scope_group;
 const supported=p=>{
  const source=String(p.source||'').toLowerCase(),name=p.sourceName||p.source_name;
  return !p.reportOnly&&!!name&&(['ar','newar'].includes(source)||source==='kb'&&group(p)==='IN'&&name==='YASH.BET');
 };
 const sort=(a,b)=>String(a).localeCompare(String(b),'zh-Hans',{numeric:true});
 const periods=[['today','今天'],['yesterday','昨日'],['before','前日'],['week','近1周'],['month','近1个月']];
 function localDate(zone){
  const parts=new Intl.DateTimeFormat('en',{timeZone:zone||undefined,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const v=type=>parts.find(part=>part.type===type).value;
  return v('year')+'-'+v('month')+'-'+v('day');
 }
 function table(headers,rows,description){
  return '<div class="pa-table" tabindex="0" role="region" aria-label="'+escape(description)+'"><table><thead><tr>'+headers.map(h=>'<th scope="col">'+escape(h)+'</th>').join('')+'</tr></thead><tbody>'+
   rows.map(row=>'<tr>'+row.map(cell=>'<td>'+cell+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
 }
 const act=(name,label,index,disabled=false)=>'<button type="button" class="btn" data-pa-action="'+name+'"'+(index==null?'':' data-index="'+index+'"')+(disabled?' disabled':'')+'>'+escape(label)+'</button>';
 const field=(name,label,control)=>'<div class="live-field"><label for="pa-'+name+'">'+escape(label)+'</label>'+control+'</div>';
 const select=(name,label,options,value)=>field(name,label,'<select id="pa-'+name+'" name="'+name+'"><option value="">全部</option>'+options.map(([id,label])=>'<option value="'+escape(id)+'"'+(value===id?' selected':'')+'>'+escape(label)+'</option>').join('')+'</select>');
 const groupName=(provider,kind)=>provider==null?'三方与通道均未提供':kind==='channel'?'源站通道 · '+provider:provider;
 const statusLabels={success:'成功',failed:'失败',pending:'待回调',other:'其他'};
 const parentStateLabels=new Map([
  ['pass','审核通过'],['success','成功'],['paid','已付款'],['reject','已驳回'],['rejected','已驳回'],
  ['cancel','已取消'],['canceled','已取消'],['cancelled','已取消'],['fail','失败'],['failed','失败'],
  ['submitted','已提交'],['processing','处理中'],['process','处理中'],['systemprocessing','系统处理中'],['system_processing','系统处理中']
 ]);
 function parentState(evidence,zone){
  if(!evidence?.state)return '未核实';
  const raw=String(evidence.state),label=parentStateLabels.get(raw.toLowerCase());
  const state=escape(label?label+'（'+raw+'）':raw);
  const observed=evidence.observedAt?'采集时间（当地） '+localTime(evidence.observedAt,zone):'采集时间未提供';
  return state+' <small>'+observed+(evidence.afterAttemptSnapshot===true?' · 晚于代付快照':'')+'</small>';
 }
 const pageSize=30;
 function create(ctx){
  let identity='',seq=0,filters={},lastShortcut='',knownProviders=[],knownCurrencies=[],unknownAvailable=false,result=null,applied=null,detail=null,level='summary',error='',busy=false;
  function clear(){
   seq++;identity='';filters={};lastShortcut='';knownProviders=[];knownCurrencies=[];unknownAvailable=false;result=null;applied=null;detail=null;level='summary';error='';busy=false;
  }
  function referenceDay(){
   const sites=ctx.catalog().filter(p=>supported(p)&&(!filters.country||group(p)===filters.country)&&(!filters.platformId||p.id===filters.platformId));
   const zones=new Set(sites.map(p=>p.timezone)),mixed=zones.size>1;
   const zone=!mixed&&sites[0]?.timezone||'UTC';
   try{return {today:localDate(zone),zone,note:mixed?'跨时区按 UTC 选日':''};}
   catch{return {today:localDate('UTC'),zone:'UTC',note:'快捷日期按 UTC 选日'};}
  }
  function periodRange(mode,today){
   const {from,to}=ctx.periodBounds(mode,today);
   return {dateFrom:from.slice(0,10),dateTo:to.slice(0,10)};
  }
  function activePeriod(today){
   const matches=periods.filter(([id])=>{const range=periodRange(id,today);return range.dateFrom===filters.dateFrom&&range.dateTo===filters.dateTo;});
   return matches.find(([id])=>id===lastShortcut)?.[0]||matches[0]?.[0]||'';
  }
  function choosePeriod(mode){
   if(!periods.some(([id])=>id===mode))return;
   const range=periodRange(mode,referenceDay().today);
   change('dateFrom',range.dateFrom);change('dateTo',range.dateTo);lastShortcut=mode;
  }
  function shortcuts(){
   const {today,zone}=referenceDay(),active=activePeriod(today);
   const buttons=periods.map(([id,label])=>'<button type="button" class="btn" data-pa-action="period" data-period="'+id+'" aria-pressed="'+(id===active)+'" title="'+escape((id==='month'?'本月1日至今天 · ':id==='week'?'含今天共7天 · ':'')+zone)+'">'+label+'</button>');
   return '<div class="live-date-shortcuts" role="group" aria-label="快捷日期">'+buttons.join('')+'</div>';
  }
  function sync(){
   const current=ctx.authority();
   if(identity!==current){clear();identity=current;}
   if(!Object.hasOwn(filters,'dateFrom')){
    const day=referenceDay().today;
    filters={dateFrom:day,dateTo:day,country:'',platformId:'',currency:'',provider:'',unknownProvider:false};lastShortcut='today';
   }
  }
  const allowed=kind=>ctx.can('view')&&ctx.can('query')&&(kind==='summary'||ctx.can('detail'));
  function filterPanel(){
   const catalog=ctx.catalog().filter(supported),countryNames=new Map();
   for(const p of catalog){if(group(p))countryNames.set(group(p),p.country||group(p));}
   const countries=[...countryNames.entries()].map(([id,name])=>[id,[...countryNames.values()].filter(v=>v===name).length>1?name+' · '+id:name]).sort((a,b)=>sort(a[1],b[1]));
   const platforms=catalog.filter(p=>(!filters.country||group(p)===filters.country)&&p.id);
   const applicable=platforms.filter(p=>!filters.platformId||p.id===filters.platformId);
   const currencies=new Set([...knownCurrencies,...applicable.map(p=>p.currency).filter(Boolean)]);
   if(applicable.some(p=>String(p.source).toLowerCase()==='ar'&&['IN','VN'].includes(group(p))))currencies.add('USDT');
   const date=(key,label)=>'<label class="live-metric-endpoint"><span>'+label+'</span><input type="date" name="'+key+'" required value="'+escape(filters[key])+'"></label>';
   const suggestions=(id,values)=>'<datalist id="'+id+'">'+values.map(v=>'<option value="'+escape(v)+'"></option>').join('')+'</datalist>';
   const {zone,note}=referenceDay();
   const unavailable=!ctx.catalogReady()||!allowed('summary')||busy;
   const scope=select('country','国家 / 地区',countries,filters.country)+select('platformId','商户（平台）',platforms.map(p=>[p.id,p.name]).sort((a,b)=>sort(a[1],b[1])),filters.platformId)+
    field('currency','币种','<input id="pa-currency" name="currency" list="pa-currencies" maxlength="12" placeholder="全部" value="'+escape(filters.currency)+'">'+suggestions('pa-currencies',[...currencies].sort(sort)))+
    field('provider','三方 / 通道','<input id="pa-provider" '+(filters.unknownProvider?'disabled ':'')+'name="provider" maxlength="256" placeholder="全部" list="pa-providers" value="'+escape(filters.provider)+'">'+suggestions('pa-providers',knownProviders))+
    (unknownAvailable||filters.unknownProvider?'<label class="pa-unknown"><input type="checkbox" name="unknownProvider"'+(filters.unknownProvider?' checked':'')+'>三方与通道均未提供</label>':'');
   return '<div class="report-filter-host"><form class="pa-filters live-filters live-business-filters" aria-label="三方出款失败比例筛选">'+
    '<div class="live-filter-fields">'+scope+'</div>'+
    '<div class="live-metric-windows"><div class="live-metric-window">'+date('dateFrom','申请起始日')+date('dateTo','申请结束日')+'</div><small class="live-metric-zone">'+escape(note||zone)+'</small></div>'+
    shortcuts()+'<div class="live-actions live-query-actions"><button type="button" data-pa-query class="btn primary"'+(unavailable?' disabled':'')+'>'+(busy&&level==='summary'?'查询中…':'查询')+'</button>'+
    act('refresh','刷新',null,unavailable||!applied)+act('reset','重置')+'</div></form></div>';
  }
  function coverage(){
   const c=result.coverage;
   if(c.expectedDays===0)return '';
   const label={uncollected:'未采集',partial:'部分覆盖',complete:'已核验'}[c.state];
   const notes=[integer(c.completeDays)+' / '+integer(c.expectedDays)+' 个平台币种日已核验'];
   if(c.revisingDays>0){
    const verified=c.state==='complete'||(c.completeDays>0&&Number.isSafeInteger(c.partialRevisingDays));
    notes.push(integer(c.revisingDays)+(verified?' 个正在修订，展示上次核验结果':' 个正在更新，展示当前可用数据'));
   }
   if(c.partialRevisingDays>0)notes.push(integer(c.partialRevisingDays)+' 个正在增补，展示已有部分数据');
   if(c.receivingDays>0)notes.push(integer(c.receivingDays)+' 个正在接收首批数据');
   return '<span class="pa-coverage pa-'+c.state+'">'+label+'</span><span class="pa-caption">'+notes.join(' · ')+'</span>';
  }
  function summary(){
   const {rows,coverage:c}=result;
   const awaitingFirstResult=c.receivingDays>0&&c.observedDays===0;
   const detailButton=ctx.can('detail')&&c.expectedDays>0&&c.state!=='uncollected'&&!awaitingFirstResult?act('all-orders','查看主订单'):'';
   let body;
   if(!rows.length){
    let empty='当前筛选无匹配的代付尝试';
    if(c.expectedDays===0)empty='所选范围没有可查询的平台或币种';
    else if(awaitingFirstResult)empty='首批数据接收中，汇总尚未生成';
    else if(c.state==='uncollected')empty='所选范围暂无已核实的代付明细，暂无法计算失败率。';
    else if(result.verifiedZero===true&&c.state==='complete')empty='已核验，代付尝试为 0 笔，失败率不适用。';
    else if(c.state==='partial')empty='已采集部分暂无匹配的代付尝试';
    else if(c.revisingDays>0)empty='上次核验结果中暂无匹配的代付尝试';
    body='<div class="pa-empty" role="status">'+empty+'</div>';
   }else{
    const headers=['三方 / 源站通道','币种','提交','成功','失败','待回调','其他','涉及主单','失败主单','自身失败率','占全部失败','成功尝试金额','失败尝试金额','去重主单金额','失败主单金额'];
    if(ctx.can('detail'))headers.push('明细');
    body=table(headers,rows.map((r,index)=>{
     const cells=[escape(groupName(r.provider,r.providerKind)),text(r.currency),...['submitted','success','failed','pending','other','orders','failedOrders'].map(k=>integer(r[k])),percentage(r.failureRate),
      percentage(r.failureShare)+'<small>'+integer(r.failed)+' / '+integer(r.allFailures)+'</small>',
      amount(r.successAmount,r.successAmountMissing),amount(r.failedAmount,r.failedAmountMissing),amount(r.orderAmount,r.orderAmountMissing),amount(r.failedOrderAmount,r.failedOrderAmountMissing)];
     if(ctx.can('detail'))cells.push(act('orders','查看订单',index));return cells;
    }),'按三方与币种统计');
   }
   return '<section class="pa-panel"><header><h2>三方统计</h2>'+coverage()+detailButton+'</header>'+body+
    '<details><summary>统计口径</summary><p>按平台当地申请日统计。自身失败率 = 失败 ÷（成功 + 失败）。占全部失败比例的分母是所选日期、国家、平台及币种下全部三方的失败笔数。选择全部币种时合计失败笔数，筛选三方时分母保持一致。</p><p>源站仅提供通道名称时，该名称单列为“源站通道”。按名称查询可同时查看同名三方和通道。</p><p>每次代付分别计入尝试金额。每个三方、币种内，一笔主订单金额只计一次。同一主单可涉及多个三方。金额按币种分开展示。缺金额的合计标注缺失笔数。</p></details></section>';
  }
  const pager=(offset,more)=>'<div class="pa-pager">'+act('prev','上一页',null,offset===0||busy)+'<span>第 '+(Math.floor(offset/pageSize)+1)+' 页</span>'+act('next','下一页',null,!more||busy)+'</div>';
  function detailView(){
   const isOrders=level==='orders',data=isOrders?detail.orders:detail.attempts,title=isOrders?'主订单':'逐次代付记录';
   const subtitle=isOrders?[detail.filters.provider!=null||detail.filters.unknownProvider?groupName(detail.filters.provider,detail.filters.providerKind):'',detail.filters.currency].filter(Boolean).join(' · '):detail.order.orderId;
   let body='';
   if(data){
    if(!data.rows.length)body='<div class="pa-empty">当前范围暂无'+title+'</div>';
    else if(isOrders){
     const statusHeader=data.rows.some(r=>r.source==='NEWAR')?'原提现主单状态':'主单状态';
     body=table(['主订单号','平台','申请时间（当地）','币种','主单金额',statusHeader,'代付次数','失败次数','预期次数','明细'],data.rows.map((r,i)=>[text(r.orderId),text(r.platform),localTime(r.appliedAt,r.timezone),text(r.currency),amount(r.amount),r.source==='NEWAR'?parentState(r.parentStateEvidence,r.timezone):text(r.status),integer(r.attemptCount),integer(r.failedAttempts),integer(r.expectedAttempts),act('attempts','查看全部尝试',i)]),title);
    }
    else body=table(['尝试标识','三方','渠道','子订单号','三方订单号','状态','源状态','操作人','提交时间（当地）','状态时间（当地）','币种','尝试金额','失败原因'],data.rows.map(r=>[text(r.attemptId),text(r.provider),text(r.channel),text(r.subOrderNo),text(r.thirdPartyOrderNo),text(statusLabels[r.status]||r.status),text(r.sourceStatus),text(r.operator),localTime(r.submittedAt,detail.order.timezone),localTime(r.statusAt,detail.order.timezone),text(r.currency),amount(r.amount),text(r.failureReason)]),title);
    body+=pager(data.offset,data.hasMore);
   }else if(busy)body='<div class="pa-empty" role="status">读取中…</div>';
   let parent='';
   if(!isOrders&&data&&(data.source??detail.order.source)==='NEWAR'){
    const evidence=Object.hasOwn(data,'parentStateEvidence')?data.parentStateEvidence:detail.order.parentStateEvidence;
    parent='<span class="pa-caption">原提现主单状态 '+parentState(evidence,detail.order.timezone)+'</span>';
   }
   return '<section class="pa-panel"><header>'+act('back',isOrders?'返回三方统计':'返回主订单')+'<h2>'+title+'</h2><span class="pa-caption">'+escape(subtitle)+'</span>'+parent+'</header>'+body+'</section>';
  }
  function results(){
   if(ctx.catalogError())return '<div class="pa-panel pa-empty" role="alert">平台目录读取失败 '+act('catalog','重试')+'</div>';
   if(!ctx.catalogReady())return '<div class="pa-panel pa-empty" role="status">正在读取平台目录…</div>';
   const failure=error?'<div class="pa-panel pa-empty" role="alert">'+escape(error)+' '+act('retry','重试')+'</div>':'';
   if(level!=='summary')return failure+detailView();
   if(failure)return failure;
   if(busy)return '<div class="pa-panel pa-empty" role="status">正在查询代付明细…</div>';
   if(result)return summary();
   return '<div class="pa-panel pa-empty" role="status">点击「查询」查看所选范围的代付明细。</div>';
  }
  function html(){
   sync();
   if(!ctx.can('view'))return '<div class="live-status" role="status">当前账号没有此页面的查看权限。</div>';
   if(!ctx.can('query'))return '<div class="live-status">当前账号仅有页面查看权限。</div>';
   if(level!=='summary'&&!allowed(level)){detail=null;level='summary';}
   return '<div class="payout-attempts">'+filterPanel()+'<div class="pa-results">'+results()+'</div></div>';
  }
  function change(name,value){
   if(!Object.hasOwn(filters,name)||filters[name]===value)return;
   seq++;busy=false;error='';result=null;applied=null;detail=null;level='summary';filters[name]=value;
   if(name==='unknownProvider'&&value)filters.provider='';
   if(!['unknownProvider','provider'].includes(name)){knownProviders=[];unknownAvailable=false;}
   if(['country','platformId','dateFrom','dateTo'].includes(name))knownCurrencies=[];
   if(name==='dateFrom'||name==='dateTo')lastShortcut='';
   if(name==='country')filters.platformId='';
   if(name==='country'||name==='platformId'){
    filters.currency='';
    if(lastShortcut)choosePeriod(lastShortcut);
   }
  }
  function filtersRequest(){
   return Object.fromEntries(Object.entries(filters).filter(([,value])=>value!==''&&value!==false).map(([key,value])=>[key,typeof value==='string'?value.trim():value]));
  }
  async function read(kind,params,offset=0){
   sync();
   if(!ctx.active()||!allowed(kind))return;
   const token=++seq,stamp=identity;
   busy=true;error='';ctx.paint();
   try{
    const r=await ctx.request({action:'payoutAttempts',operation:kind,...params,...(kind==='summary'?{}:{limit:pageSize,offset})});
    if(token!==seq||stamp!==ctx.authority()||!allowed(kind))return;
    if(!Array.isArray(r?.rows)||kind!=='summary'&&typeof r.hasMore!=='boolean')throw Error('数据响应不完整，请重试');
    if(kind==='summary'){
     if(!['uncollected','partial','complete'].includes(r.coverage?.state)||!['expectedDays','completeDays'].every(key=>Number.isSafeInteger(r.coverage[key])&&r.coverage[key]>=0)||r.coverage.completeDays>r.coverage.expectedDays||!Array.isArray(r.providers)||typeof r.verifiedZero!=='boolean')throw Error('采集覆盖状态不完整，请重试');
     result=r;applied={...params};unknownAvailable=r.unknownProviderAvailable===true;knownProviders=r.providers.filter(v=>typeof v==='string');
     knownCurrencies=[...new Set([...(r.currencies||[]),...r.rows.map(row=>row.currency)].filter(v=>typeof v==='string'))];
    }else{
     if(kind==='attempts'&&offset===0&&detail.order.attemptCount>0&&!r.rows.length)throw Error('该主订单的已读版本已变更，请返回并重新查询');
     detail[kind]={rows:r.rows,hasMore:r.hasMore,offset};
     if(kind==='attempts'){
      detail.attempts.source=r.source;
      if(Object.hasOwn(r,'parentStateEvidence'))detail.attempts.parentStateEvidence=r.parentStateEvidence;
     }
    }
   }catch(e){
    if(token===seq&&stamp===ctx.authority())error=e?.message?'查询失败（'+e.message+'）':'查询失败';
   }finally{if(token===seq){busy=false;if(ctx.active())ctx.paint();}}
  }
  function query(){
   sync();
   if(!ctx.active()||!allowed('summary')||!ctx.catalogReady()||ctx.catalogError()||busy)return;
   const params=filtersRequest(),from=Date.parse(params.dateFrom),to=Date.parse(params.dateTo);
   if(params.currency)params.currency=params.currency.toUpperCase();
   if(!Number.isFinite(from)||!Number.isFinite(to)||to<from||to-from>30*86400000){error='请选择 1 至 31 个连续的当地日';ctx.paint();return;}
   level='summary';result=null;applied=null;detail=null;
   return read('summary',params);
  }
  function openOrders(index){
   if(!result||!applied||!allowed('orders'))return;
   const r=index==null?null:result.rows[index];
   if(index!=null&&!r)return;
   const params={...applied};
   if(r){
    delete params.provider;delete params.unknownProvider;
    if(r.providerKind!=null)params.providerKind=r.providerKind;
    if(r.provider==null)params.unknownProvider=true;else params.provider=r.provider;
    params.currency=r.currency;
   }
   level='orders';detail={filters:params,orders:null,order:null,attempts:null};
   return read('orders',params);
  }
  function openAttempts(index){
   const row=detail?.orders?.rows[index];if(!row||!allowed('attempts'))return;
   level='attempts';detail.order=row;detail.attempts=null;
   // A parent may fail with one provider and succeed with a different one.
   const {provider,providerKind,unknownProvider,...cohort}=detail.filters;
   detail.attemptParams={...cohort,platformId:row.platformId,runId:row.runId,orderId:row.orderId};
   return read('attempts',detail.attemptParams);
  }
  function command(name,index){
   if(!ctx.active())return;
   if(name==='reset'){clear();sync();ctx.paint();return;}
   if(name==='refresh'&&applied&&!busy&&allowed('summary'))return query();
   if(name==='period'){choosePeriod(index);ctx.paint();return;}
   if(name==='catalog')return ctx.retryCatalog();
   if(name==='all-orders'||name==='orders')return openOrders(name==='all-orders'?null:index);
   if(name==='attempts')return openAttempts(index);
   if(name==='back'){seq++;busy=false;error='';if(level==='attempts')level='orders';else{level='summary';detail=null;}ctx.paint();return;}
   if(name==='retry'&&level==='summary')return query();
   if(!detail||!allowed(level))return;
   const data=detail[level],offset=data?.offset||0;
   if(name==='prev'&&offset>0||name==='next'&&data?.hasMore||name==='retry'){
    return read(level,level==='orders'?detail.filters:detail.attemptParams,Math.max(0,offset+(name==='prev'?-pageSize:name==='next'?pageSize:0)));
   }
  }
  function mount(host){
   const focused=typeof document==='undefined'?null:document.activeElement;
   const field=focused&&host.contains?.(focused)?focused.name:null;
   const selection=field&&focused.type==='text'?[focused.selectionStart,focused.selectionEnd]:null;
   host.innerHTML=html();
   const form=host.querySelector?.('.pa-filters');if(!form)return;
   function edit(event){
    const name=event.target.name,value=name==='unknownProvider'?event.target.checked:event.target.value;
    if(!name||filters[name]===value)return;
    change(name,value);
    if(['country','platformId','unknownProvider'].includes(name)){ctx.paint();return;}
    if(name==='dateFrom'||name==='dateTo'){
     const active=activePeriod(referenceDay().today);
     for(const button of form.querySelectorAll('[data-period]'))button.setAttribute('aria-pressed',String(button.dataset.period===active));
    }
    host.querySelector('.pa-results').innerHTML=results();
    if(queryButton){queryButton.disabled=!ctx.catalogReady()||!allowed('summary');queryButton.textContent='查询';}
    const refresh=form.querySelector('[data-pa-action="refresh"]');if(refresh)refresh.disabled=true;
   }
   form.oninput=edit;
   form.onchange=edit;
   const queryButton=form.querySelector('[data-pa-query]');
   function runQuery(){if(!busy&&form.reportValidity())void query();}
   if(queryButton)queryButton.onclick=runQuery;
   form.onsubmit=event=>{event.preventDefault();runQuery();};
   form.onkeydown=event=>{
    if(event.key!=='Enter'||event.defaultPrevented||event.repeat||event.isComposing||event.keyCode===229||
       event.ctrlKey||event.altKey||event.metaKey||event.shiftKey||event.target.tagName!=='INPUT'||
       !['text','date','search'].includes(event.target.type))return;
    event.preventDefault();runQuery();
   };
   if(field&&Object.hasOwn(filters,field)){const next=form.elements?.namedItem(field);next?.focus({preventScroll:true});if(selection)next?.setSelectionRange(...selection);}
   const panel=host.querySelector('.payout-attempts');
   if(panel)panel.onclick=event=>{
    const button=event.target.closest('[data-pa-action]');
    if(button&&!button.disabled)command(button.dataset.paAction,button.dataset.period??(button.dataset.index==null?null:Number(button.dataset.index)));
   };
  }
  return {mount,html,clear,query,change,command};
 }
 window.HensemPayoutAttempts={create};
})();
