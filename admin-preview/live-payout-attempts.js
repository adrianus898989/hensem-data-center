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
 const select=(field,label,options,value)=>'<label>'+escape(label)+'<select name="'+field+'"><option value="">全部</option>'+options.map(([id,label])=>'<option value="'+escape(id)+'"'+(value===id?' selected':'')+'>'+escape(label)+'</option>').join('')+'</select></label>';
 const statusLabels={success:'成功',failed:'失败',pending:'待回调',other:'其他'};
 const pageSize=30;
 function create(ctx){
  let identity='',seq=0,filters={},knownProviders=[],knownCurrencies=[],unknownAvailable=false,result=null,applied=null,detail=null,level='summary',error='',busy=false;
  function clear(){
   seq++;identity='';filters={};knownProviders=[];knownCurrencies=[];unknownAvailable=false;result=null;applied=null;detail=null;level='summary';error='';busy=false;
  }
  function sync(){
   const current=ctx.authority();
   if(identity!==current){clear();identity=current;}
   if(!Object.hasOwn(filters,'dateFrom')){
    const first=ctx.catalog().find(p=>supported(p)&&p.timezone);
    let day;try{day=localDate(first?.timezone);}catch{day=localDate();}
    filters={dateFrom:day,dateTo:day,country:'',platformId:'',currency:'',provider:'',unknownProvider:false};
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
   const date=(key,label)=>'<label>'+label+'<input type="date" name="'+key+'" required value="'+escape(filters[key])+'"></label>';
   return '<form class="pa-filters">'+date('dateFrom','申请起始日')+date('dateTo','申请结束日')+
    select('country','国家 / 地区',countries,filters.country)+select('platformId','平台',platforms.map(p=>[p.id,p.name]).sort((a,b)=>sort(a[1],b[1])),filters.platformId)+
    '<label>币种<input name="currency" list="pa-currencies" maxlength="12" placeholder="全部" value="'+escape(filters.currency)+'"><datalist id="pa-currencies">'+[...currencies].sort(sort).map(c=>'<option value="'+escape(c)+'"></option>').join('')+'</datalist></label>'+
    '<label>三方<input '+(filters.unknownProvider?'disabled ':'')+'name="provider" maxlength="256" placeholder="全部" list="pa-providers" value="'+escape(filters.provider)+'"><datalist id="pa-providers">'+knownProviders.map(v=>'<option value="'+escape(v)+'"></option>').join('')+'</datalist></label>'+
    (unknownAvailable||filters.unknownProvider?'<label class="pa-unknown"><input type="checkbox" name="unknownProvider"'+(filters.unknownProvider?' checked':'')+'>未提供三方</label>':'')+
    '<button type="submit" class="btn primary"'+(!ctx.catalogReady()||!allowed('summary')||busy?' disabled':'')+'>'+(busy&&level==='summary'?'查询中…':'查询')+'</button></form>';
  }
  function coverage(){
   const c=result.coverage;
   const label={uncollected:'未采集',partial:'部分覆盖',complete:'已核验'}[c.state];
   const revision=c.revisingDays>0?' · '+integer(c.revisingDays)+' 个平台币种日正在修订，展示上次核验结果':'';
   return '<span class="pa-coverage pa-'+c.state+'">'+label+'</span><span class="pa-caption">'+integer(c.completeDays)+' / '+integer(c.expectedDays)+' 个平台币种日已核验'+revision+'</span>';
  }
  function summary(){
   const {rows,coverage:c}=result;
   const detailButton=ctx.can('detail')&&c.state!=='uncollected'?act('all-orders','查看主订单'):'';
   let body;
   if(!rows.length){
    const empty=c.state==='uncollected'?'所选范围尚无采集记录':result.verifiedZero===true&&c.state==='complete'?'已核验，代付尝试为 0 笔':c.revisingDays>0?'上次核验结果中暂无匹配的代付尝试':c.state==='partial'?'已采集部分暂无匹配的代付尝试':'当前筛选无匹配的代付尝试';
    body='<div class="pa-empty">'+empty+'</div>';
   }else{
    const headers=['三方','币种','提交','成功','失败','待回调','其他','涉及主单','失败主单','自身失败率','占全部失败','成功尝试金额','失败尝试金额','去重主单金额','失败主单金额'];
    if(ctx.can('detail'))headers.push('明细');
    body=table(headers,rows.map((r,index)=>{
     const cells=[r.provider==null?'未提供三方':text(r.provider),text(r.currency),...['submitted','success','failed','pending','other','orders','failedOrders'].map(k=>integer(r[k])),percentage(r.failureRate),
      percentage(r.failureShare)+'<small>'+integer(r.failed)+' / '+integer(r.allFailures)+'</small>',
      amount(r.successAmount,r.successAmountMissing),amount(r.failedAmount,r.failedAmountMissing),amount(r.orderAmount,r.orderAmountMissing),amount(r.failedOrderAmount,r.failedOrderAmountMissing)];
     if(ctx.can('detail'))cells.push(act('orders','查看订单',index));return cells;
    }),'按三方与币种统计');
   }
   return '<section class="pa-panel"><header><h2>三方统计</h2>'+coverage()+detailButton+'</header>'+body+
    '<details><summary>统计口径</summary><p>按平台当地申请日统计。自身失败率 = 失败 ÷（成功 + 失败）。占全部失败比例的分母是所选日期、国家、平台及币种下全部三方的失败笔数。选择全部币种时合计失败笔数，筛选三方时分母保持一致。</p><p>每次代付分别计入尝试金额。每个三方、币种内，一笔主订单金额只计一次。同一主单可涉及多个三方。金额按币种分开展示。缺金额的合计标注缺失笔数。</p></details></section>';
  }
  const pager=(offset,more)=>'<div class="pa-pager">'+act('prev','上一页',null,offset===0||busy)+'<span>第 '+(Math.floor(offset/pageSize)+1)+' 页</span>'+act('next','下一页',null,!more||busy)+'</div>';
  function detailView(){
   const isOrders=level==='orders',data=isOrders?detail.orders:detail.attempts,title=isOrders?'主订单':'逐次代付记录';
   const subtitle=isOrders?[detail.filters.provider|| (detail.filters.unknownProvider?'未提供三方':''),detail.filters.currency].filter(Boolean).join(' · '):detail.order.orderId;
   let body='';
   if(data){
    if(!data.rows.length)body='<div class="pa-empty">当前范围暂无'+title+'</div>';
    else if(isOrders)body=table(['主订单号','平台','申请时间（当地）','币种','主单金额','主单状态','代付次数','失败次数','预期次数','明细'],data.rows.map((r,i)=>[text(r.orderId),text(r.platform),localTime(r.appliedAt,r.timezone),text(r.currency),amount(r.amount),text(r.status),integer(r.attemptCount),integer(r.failedAttempts),integer(r.expectedAttempts),act('attempts','查看全部尝试',i)]),title);
    else body=table(['尝试标识','三方','渠道','子订单号','三方订单号','状态','源状态','操作人','提交时间（当地）','状态时间（当地）','币种','尝试金额','失败原因'],data.rows.map(r=>[text(r.attemptId),text(r.provider),text(r.channel),text(r.subOrderNo),text(r.thirdPartyOrderNo),text(statusLabels[r.status]||r.status),text(r.sourceStatus),text(r.operator),localTime(r.submittedAt,detail.order.timezone),localTime(r.statusAt,detail.order.timezone),text(r.currency),amount(r.amount),text(r.failureReason)]),title);
    body+=pager(data.offset,data.hasMore);
   }else if(busy)body='<div class="pa-empty" role="status">读取中…</div>';
   return '<section class="pa-panel"><header>'+act('back',isOrders?'返回三方统计':'返回主订单')+'<h2>'+title+'</h2><span class="pa-caption">'+escape(subtitle)+'</span></header>'+body+'</section>';
  }
  function html(){
   sync();
   if(!ctx.can('view'))return '';
   if(!ctx.can('query'))return '<div class="live-status">当前账号仅有页面查看权限。</div>';
   if(level!=='summary'&&!allowed(level)){detail=null;level='summary';}
   return '<div class="payout-attempts">'+filterPanel()+
    (ctx.catalogError()?'<div class="live-status live-error">平台目录读取失败 '+act('catalog','重试')+'</div>':'')+
    (error?'<div class="live-status live-error" role="alert">'+escape(error)+' '+act('retry','重试')+'</div>':'')+
    (level!=='summary'?detailView():result?summary():'')+'</div>';
  }
  function change(name,value){
   if(!Object.hasOwn(filters,name)||filters[name]===value)return;
   seq++;busy=false;error='';result=null;applied=null;detail=null;level='summary';filters[name]=value;
   if(name==='unknownProvider'&&value)filters.provider='';
   if(!['unknownProvider','provider'].includes(name)){knownProviders=[];unknownAvailable=false;filters.unknownProvider=false;}
   if(['country','platformId','dateFrom','dateTo'].includes(name))knownCurrencies=[];
   if(name==='country')filters.platformId='';
   if(name==='country'||name==='platformId')filters.currency='';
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
    }
   }catch(e){
    if(token===seq&&stamp===ctx.authority())error=e?.message||'查询失败，请重试';
   }finally{if(token===seq){busy=false;if(ctx.active())ctx.paint();}}
  }
  function query(){
   sync();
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
   if(r){delete params.provider;delete params.unknownProvider;if(r.provider==null)params.unknownProvider=true;else params.provider=r.provider;params.currency=r.currency;}
   level='orders';detail={filters:params,orders:null,order:null,attempts:null};
   return read('orders',params);
  }
  function openAttempts(index){
   const row=detail?.orders?.rows[index];if(!row||!allowed('attempts'))return;
   level='attempts';detail.order=row;detail.attempts=null;
   // A parent may fail with one provider and succeed with a different one.
   const {provider,unknownProvider,...cohort}=detail.filters;
   detail.attemptParams={...cohort,platformId:row.platformId,runId:row.runId,orderId:row.orderId};
   return read('attempts',detail.attemptParams);
  }
  function command(name,index){
   if(!ctx.active())return;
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
    host.querySelector('.pa-panel')?.remove();
    host.querySelector('.live-error')?.remove();
    const submit=form.querySelector('button[type=submit]');if(submit){submit.disabled=!ctx.catalogReady()||!allowed('summary');submit.textContent='查询';}
   }
   form.oninput=edit;
   form.onchange=edit;
   form.onsubmit=event=>{event.preventDefault();void query();};
   if(field&&Object.hasOwn(filters,field)){const next=form.elements?.namedItem(field);next?.focus({preventScroll:true});if(selection)next?.setSelectionRange(...selection);}
   host.querySelectorAll('[data-pa-action]').forEach(button=>{button.onclick=()=>command(button.dataset.paAction,button.dataset.index==null?null:Number(button.dataset.index));});
  }
  return {mount,html,clear,query,change,command};
 }
 window.HensemPayoutAttempts={create};
})();
