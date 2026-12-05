/* Read-only views of ordinary AR withdrawal orders and their payout attempts. */
(function () {
 'use strict';
 const stages=[['applyToDispatch','申请 → 派单'],['dispatchToSubmit','派单 → 提交'],['submitToComplete','提交 → 完成'],['applyToComplete','申请 → 完成']];
 const bands={under100:'小于 100', '100to1000':'100 ≤ 金额 < 1,000','1000to5000':'1,000 ≤ 金额 < 5,000','5000plus':'5,000 及以上',unknown:'金额未提供'};
 const presets=[['today','今天'],['yesterday','昨日'],['before','前日'],['week','近1周'],['month','近1个月']];
 const modes=[['platforms','平台'],['amountBands','金额段'],['providers','三方'],['details','明细']];
 const limits={'':'全部金额',under100:bands.under100,'100to1000':bands['100to1000'],'1000to5000':bands['1000to5000'],'5000plus':bands['5000plus'],custom:'自定义金额段'};
 const range={under100:{amountMax:'100'},'100to1000':{amountMin:'100',amountMax:'1000'},'1000to5000':{amountMin:'1000',amountMax:'5000'},'5000plus':{amountMin:'5000'}};
 const group=site=>site.scopeGroup||site.scope_group;
 const sourceSites=ctx=>ctx.catalog().filter(p=>!p.reportOnly&&p.id&&(p.sourceName||p.source_name)&&p.currency&&p.timezone&&String(p.source).toLowerCase()==='ar');
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const text=value=>value==null||value===''?'—':esc(value);
 const count=value=>Number.isSafeInteger(value)&&value>=0?value.toLocaleString('en-US'):'—';
 function money(value){
  if(value==null||!/^(\d+)(\.\d+)?$/.test(String(value)))return '未提供';
  const [whole,cents='']=String(value).split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+cents.replace(/0+$/,'').padEnd(2,'0');
 }
 function elapsed(value){
  if(value==null||value===''||!Number.isFinite(Number(value))||Number(value)<0)return '—';
  if(Number(value)>0&&Number(value)<1)return Number(value)+'秒';
  const n=Math.round(Number(value)),h=Math.floor(n/3600),m=Math.floor(n%3600/60),s=n%60;
  return (h?h+'时':'')+(h||m?m+'分':'')+s+'秒';
 }
 const average=m=>m?.samples>0?elapsed(m.avgSeconds):'—';
 const samples=m=>'<span>'+average(m)+'</span><small>有效 '+count(m?.samples)+' 笔</small>';
 const missingNote=row=>row.amountMissing>0?'<small>缺 '+count(row.amountMissing)+' 笔金额</small>':'';
 const labelForProvider=row=>row.providerKind==='unknown'||!row.provider?'三方未提供':(row.providerKind==='channel'?'源站通道 · ':'')+esc(row.provider);
 const statuses={success:'成功',failed:'失败',pending:'待回调',other:'其他'};
 function scopeZone(sites){
  const zones=new Set(sites.map(p=>p.timezone).filter(Boolean));
  return zones.size===1?[...zones][0]:'UTC';
 }
 function localDay(zone){
  const day=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  return day;
 }
 function localInstant(value,zone){
  if(!value||!zone||!Number.isFinite(Date.parse(value)))return '—';
  try{return esc(new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short',timeStyle:'medium',hourCycle:'h23'}).format(new Date(value)));}
  catch{return '—';}
 }
 const wallTime=value=>value?esc(String(value).replace('T',' ')):'—';
 const button=(action,label,arg,disabled=false,active=false)=>'<button type="button" class="btn'+(active?' primary':'')+'" data-stage-action="'+action+'"'+(arg==null?'':' data-value="'+esc(arg)+'"')+(disabled?' disabled':'')+'>'+label+'</button>';
 const option=(key,title,chosen)=>'<option value="'+esc(key)+'"'+(key===chosen?' selected':'')+'>'+esc(title)+'</option>';
 const select=(name,label,values,value)=>'<div class="live-field"><label for="st-'+name+'">'+label+'</label><select name="'+name+'" id="st-'+name+'">'+values.map(([k,title])=>option(k,title,value)).join('')+'</select></div>';
 function table(label,heads,rows){
  return '<div class="pa-table" role="region" aria-label="'+esc(label)+'" tabindex="0"><table><thead><tr>'+heads.map(h=>'<th scope="col">'+h+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(c=>'<td>'+c+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
 }
 const notice=(msg,alert=false)=>'<div class="pa-empty" role="'+(alert?'alert':'status')+'">'+msg+'</div>';
 const pageSize=30;
 function create(ctx){
  let identity,serial=0,f,mode,summary,providerSummary,applied,error,busy,offset,detailType,detailScope,detail,lastPreset;
  const cache=new Map();
  function sites(){return sourceSites(ctx).filter(p=>(!f?.country||group(p)===f.country)&&(!f?.platformId||p.id===f.platformId));}
  function clear(){
   serial++;identity=null;f=null;summary=null;providerSummary=null;applied=null;error='';busy=false;mode='platforms';detailType='orders';detail=null;detailScope={};offset=0;lastPreset='today';cache.clear();
  }
  function sync(){
   const key=ctx.authority();
   if(key!==identity){clear();identity=key;}
   if(!f){const day=localDay(scopeZone(sites()));f={dateFrom:day,dateTo:day,country:'',platformId:'',currency:'',band:'',min:'',max:''};}
  }
  const allowed=details=>ctx.can('view')&&ctx.can('query')&&(!details||ctx.can('detail'));
  function invalidate(){serial++;busy=false;error='';summary=null;providerSummary=null;applied=null;detail=null;detailScope={};offset=0;cache.clear();}
  function change(name,value){
   sync();if(!Object.hasOwn(f,name)||f[name]===value)return;
   invalidate();f[name]=value;if(name==='country'){f.platformId='';f.currency='';}
   if(name==='dateFrom'||name==='dateTo')lastPreset='';
  }
  function filters(){
   const catalog=sourceSites(ctx),countries=new Map(catalog.filter(p=>group(p)).map(p=>[group(p),p.country||group(p)]));
   const available=catalog.filter(p=>!f.country||group(p)===f.country);
   const currencies=new Set(sites().map(p=>p.currency).filter(Boolean));
   if(sites().some(p=>['IN','VN'].includes(group(p))))currencies.add('USDT');
   const zone=scopeZone(sites()),today=localDay(zone),s=select('country','国家 / 地区',[['','全部'],...countries],f.country)+
    select('platformId','平台',[['','全部'],...available.map(p=>[p.id,p.name||p.sourceName||p.source_name]).sort((a,b)=>a[1].localeCompare(b[1]))],f.platformId)+
    select('currency','币种',[['','全部'],...[...currencies].sort().map(k=>[k,k])],f.currency)+select('band','主单金额段',Object.entries(limits),f.band);
   const date=(key,label)=>'<label class="live-metric-endpoint"><span>'+label+'</span><input type="date" required name="'+key+'" value="'+esc(f[key])+'"></label>';
   const matches=presets.filter(([k])=>{const b=ctx.periodBounds(k,today);return b.from.slice(0,10)===f.dateFrom&&b.to.slice(0,10)===f.dateTo;});
   const selectedPeriod=matches.find(([k])=>k===lastPreset)?.[0]||matches[0]?.[0];
   const periodButtons=presets.map(([k,l])=>{const active=k===selectedPeriod;
    return '<button type="button" class="btn" data-stage-action="period" data-value="'+k+'" aria-pressed="'+active+'" title="'+(k==='month'?'本月1日至今天 · ':k==='week'?'含今天共7天 · ':'')+esc(zone)+'">'+l+'</button>';});
   const amountInputs=f.band==='custom'?'<div class="live-field"><label for="st-min">金额下限（含）</label><input id="st-min" name="min" inputmode="decimal" value="'+esc(f.min)+'"></div><div class="live-field"><label for="st-max">金额上限（不含）</label><input id="st-max" name="max" inputmode="decimal" value="'+esc(f.max)+'"></div>':'';
   return '<div class="report-filter-host"><form class="pa-filters live-filters live-business-filters" aria-label="出款耗时分析筛选"><div class="live-filter-fields">'+s+amountInputs+'</div><div class="live-metric-windows"><div class="live-metric-window">'+date('dateFrom','申请起始日')+date('dateTo','申请结束日')+'</div><small class="live-metric-zone">'+esc(zone)+'</small></div>'+
    '<div class="live-date-shortcuts" role="group" aria-label="快捷日期">'+periodButtons.join('')+'</div><div class="live-actions live-query-actions">'+button('query',busy?'查询中…':'查询',null,busy||!ctx.catalogReady()||!allowed(mode==='details'),true)+button('reset','重置')+'</div></form></div>';
  }
  function requestScope(){
   const {band,min,max,...common}=f;
   const bounds=band==='custom'?{amountMin:min,amountMax:max}:range[band];
   return Object.fromEntries(Object.entries({...common,...bounds}).filter(([,v])=>v!==''));
  }
  function validDates(){
   const day=v=>/^20\d\d-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
   return day(f.dateFrom)&&day(f.dateTo)&&f.dateTo>=f.dateFrom&&Date.parse(f.dateTo)-Date.parse(f.dateFrom)<=30*86400000;
  }
  async function read(details,refresh=false){
   sync();if(!ctx.active()||!allowed(details)||!ctx.catalogReady()||ctx.catalogError())return;
   if(f.band==='custom'){
    const valid=v=>v===''||/^\d{1,24}(?:\.\d{1,12})?$/.test(v);
    const scaled=v=>{const [whole,cents='']=v.split('.');return BigInt(whole+cents.padEnd(12,'0'));};
    if((!f.min&&!f.max)||!valid(f.min)||!valid(f.max)||(f.min&&f.max&&scaled(f.min)>=scaled(f.max))){error='请填写有效的金额下限或上限，上限应大于下限。';ctx.paint();return;}
   }
   if(!validDates()){error='请选择连续 1 至 31 个当地申请日';ctx.paint();return;}
   const criteria=requestScope(),section=mode==='providers'?'providers':'stages';
   const request={action:'payoutStageAnalysis',operation:details?'details':'summary',...criteria,...(details?{...detailScope,detailType,offset,limit:pageSize}:{section})};
   const key=JSON.stringify(request),auth=identity,token=++serial;
   error='';busy=false;
   if(!refresh&&cache.has(key)){
    if(details)detail=cache.get(key);else if(section==='providers')providerSummary=cache.get(key);else summary=cache.get(key);
    applied=criteria;ctx.paint();return;
   }
   if(details)detail=null;else if(section==='providers')providerSummary=null;else summary=null;
   busy=true;ctx.paint();
   try{
    const d=await ctx.request(request);
    if(token!==serial||auth!==ctx.authority()||!allowed(details))return;
    const arrays=section==='providers'?['providers','coverage']:['platforms','totals','amountBands'];
    const complete=details
     ? Array.isArray(d?.rows)&&Number.isSafeInteger(d.total)&&d.total>=0&&typeof d.hasMore==='boolean'
     : arrays.every(k=>Array.isArray(d?.[k]));
    if(!complete)throw Error('返回的数据不完整，请重新查询');
    if(details)detail=d;else if(section==='providers')providerSummary=d;else summary=d;
    applied=criteria;cache.set(key,d);if(cache.size>24)cache.delete(cache.keys().next().value);
   }catch(e){if(token===serial&&auth===ctx.authority())error=e?.message||'查询失败，请重试';}
   finally{if(token===serial){busy=false;if(ctx.active())ctx.paint();}}
  }
  const drill=(index)=>allowed(true)?button('row','明细',index):'—';
  function summaryView(){
   const rows=mode==='providers'?providerSummary.providers:summary[mode];
   if(!rows.length)return notice(mode==='providers'?'此范围暂无能与提现主单核对的已入库代付尝试。':'此范围暂无已入库的旧 AR 提现主单。');
   if(mode==='providers')return table('三方提交至完成耗时',['平台','币种','三方 / 源站通道','尝试数','成功','失败','其他 / 待回调','涉及主单','涉及主单金额','提交 → 完成','时钟来源',''],rows.map((r,i)=>[text(r.platform),text(r.currency),labelForProvider(r),count(r.attempts),count(r.success),count(r.failed),count(r.other),count(r.orders),money(r.orderAmount)+missingNote(r),samples(r.submitToComplete),'本次尝试 '+count(r.attemptClockSamples)+'<small>单次主单回退 '+count(r.masterClockSamples)+'</small>',drill(i)]));
   const isBand=mode==='amountBands';
   const headers=[isBand?'主单金额段':'平台','币种','去重主单','主单金额',...stages.map(s=>s[1]),''];
   const cells=(r,label,link)=>[label,text(r.currency),count(r.orders),money(r.orderAmount)+missingNote(r),...stages.map(([k])=>samples(r.stages?.[k])),link];
   return table(isBand?'主单金额段耗时':'平台主单耗时',headers,[...rows.map((r,i)=>cells(r,isBand?text(bands[r.band]):text(r.platform),drill(i))),...summary.totals.map(r=>cells(r,'<strong>币种合计</strong>',''))]);
  }
  function detailsView(){
   const rows=detail.rows,attempts=detailType==='attempts';
   const site=detailScope.platformId&&sourceSites(ctx).find(p=>p.id===detailScope.platformId);
   const scopeLabel=[site?.name,detailScope.currency,bands[detailScope.amountBand],detailScope.provider|| (detailScope.providerKind==='unknown'?'三方未提供':'')].filter(Boolean).map(esc).join(' · ');
   const typeButtons='<header>'+button('type','主单明细','orders',false,!attempts)+button('type','逐次代付','attempts',false,attempts)+
    (scopeLabel?'<span class="pa-caption">'+scopeLabel+'</span>':'')+
    (Object.keys(detailScope).length?button('all','查看当前筛选全部明细'):'')+'<span class="pa-caption">'+count(detail.total)+(attempts?' 次尝试':' 笔主单')+'</span></header>';
   const pager='<div class="pa-pager">'+button('prev','上一页',null,offset===0||busy)+'<span>第 '+(Math.floor(offset/pageSize)+1)+' 页</span>'+button('next','下一页',null,!detail.hasMore||busy)+'</div>';
   if(!rows.length)return typeButtons+notice(attempts?'此范围暂无能与提现主单核对的已入库代付尝试。':'此范围暂无已入库的提现主单。');
   const common=['平台','币种','主订单号','主单金额'];
   const body=table(attempts?'逐次代付明细':'主单耗时明细',attempts?[...common,'尝试标识','三方 / 源站通道','渠道','尝试状态','尝试提交（当地）','尝试状态更新（当地）','提交 → 完成','时钟来源']:[...common,'主单状态','申请（当地）','最后一次派单（当地）','最后一次提交出款（当地）','完成（当地）',...stages.map(s=>s[1])],rows.map(r=>{
    const cols=[text(r.platform),text(r.currency),text(r.orderId),money(r.orderAmount)];
    if(attempts)return [...cols,text(r.attemptId),labelForProvider(r),text(r.channel),text(statuses[r.status]||r.status),localInstant(r.attemptSubmittedAt,r.timezone),localInstant(r.attemptStatusAt,r.timezone),elapsed(r.submitToCompleteSeconds),text({attempt:'本次尝试',master_single:'唯一尝试 · 主单时间'}[r.clockBasis])];
    return [...cols,text(r.status),...[r.appliedAt,r.dispatchedAt,r.submittedAt,r.completedAt].map(wallTime),...stages.map(([k])=>elapsed(r.stages?.[k]))];
   }));
   return typeButtons+body+pager;
  }
  function coverageText(){
   const scopes=providerSummary?.coverage;
   if(!Array.isArray(scopes)||!scopes.length)return '旧 AR · 已入库样本 · 主单全天覆盖未核验';
   const sum=key=>scopes.reduce((acc,r)=>acc+r[key],0);
   const parts=['旧 AR · 主单全天覆盖未核验'];
   if(mode==='providers'||mode==='details'&&detailType==='attempts'){
    parts.push('筛选范围内已匹配尝试的主单 '+count(sum('attemptOrders'))+' / '+count(sum('orders'))+' 笔');
    parts.push('代付明细（平台·币种日）：已核 '+count(sum('completeDays'))+'，部分 '+count(sum('partialDays'))+'，未发布 '+count(sum('unobservedDays')));
   }
   return parts.join(' · ');
  }
  function html(){
   sync();const canDetail=allowed(true);
   if(!canDetail&&mode==='details'){serial++;mode='platforms';detail=null;busy=false;}
   const tabs=modes.filter(([m])=>m!=='details'||canDetail).map(([m,l])=>button('mode',l,m,false,mode===m)).join('');
   let body;
   if(!ctx.can('query'))body=notice('当前账号没有查询权限。');
   else if(ctx.catalogError())body=notice('平台目录读取失败。 '+button('retry','重试'),true);
   else if(!ctx.catalogReady())body=notice('正在读取平台目录…');
   else if(error)body=notice(esc(error),true);
   else if(busy)body=notice('查询中…');
   else if(mode==='details'&&detail)body=detailsView();
   else if(mode!=='details'&&(mode==='providers'?providerSummary:summary))body=summaryView();
   else body=notice('选择申请日期和查询范围后，点击查询。');
   return '<div class="payout-attempts payout-stage-analysis">'+filters()+'<section class="pa-panel stage-results"><header>'+tabs+(applied?'<span class="pa-caption stage-coverage">'+coverageText()+'</span>':'')+'</header><div class="stage-body">'+body+'</div>'+
    '<details><summary>统计口径</summary><p>旧 AR 已入库数据，按平台当地申请日统计。主单使用源站最后一次派单、最后一次提交出款的时间。各段平均用时仅计该段起止时间齐全、顺序有效的记录。可用样本数随阶段变化，全天覆盖未核验。</p><p>金额按币种和去重主单统计。各三方可能涉及同一主单。逐次代付优先使用该次时间，可核实只有一次尝试时才使用主单时钟。</p></details></section></div>';
  }
  function setDetail(type,scope={}){
   if(!allowed(true))return;detailType=type;detailScope=scope;offset=0;detail=null;mode='details';
   return read(true);
  }
  function command(action,value){
   sync();if(!ctx.active())return;
   if(action==='reset'){clear();sync();ctx.paint();return;}
   if(action==='period'){if(!presets.some(([id])=>id===value))return;const b=ctx.periodBounds(value,localDay(scopeZone(sites())));invalidate();f.dateFrom=b.from.slice(0,10);f.dateTo=b.to.slice(0,10);lastPreset=value;ctx.paint();return;}
   if(action==='retry')return ctx.retryCatalog();
   if(action==='query'){if(busy)return;cache.clear();summary=null;providerSummary=null;detail=null;return read(mode==='details',true);}
   if(action==='mode'&&modes.some(([m])=>m===value)&&(value!=='details'||allowed(true))){
    if(mode===value)return;const wasQueried=!!applied||busy;serial++;busy=false;error='';mode=value;if(!wasQueried){ctx.paint();return;}
    return read(mode==='details');
   }
   if(action==='row'&&mode!=='details'&&allowed(true)){
    const rows=mode==='providers'?providerSummary?.providers:summary?.[mode];
    const row=rows?.[Number(value)];if(!row)return;
    const scope={currency:row.currency};if(row.platformId)scope.platformId=row.platformId;
    if(mode==='amountBands')scope.amountBand=row.band;
    if(mode==='providers'){scope.providerKind=row.providerKind;if(row.provider)scope.provider=row.provider;}
    return setDetail(mode==='providers'?'attempts':'orders',scope);
   }
   if(mode!=='details'||!allowed(true))return;
   if(action==='type'&&['orders','attempts'].includes(value)&&value!==detailType){
    const {provider,providerKind,...scope}=detailScope;return setDetail(value,scope);
   }
   if(action==='all')return setDetail(detailType);
   if(!detail||busy)return;
   if(action==='prev'&&offset>0)offset-=pageSize;else if(action==='next'&&detail.hasMore)offset+=pageSize;else return;
   return read(true);
  }
  function openScope(scope){
   sync();if(!ctx.active()||!allowed(false)||!scope)return;
   const site=sourceSites(ctx).find(p=>p.id===scope.platformId);
   const day=/^20\d{2}-\d{2}-\d{2}$/;
   const exact=(value,time)=>typeof value==='string'&&(day.test(value)||value.slice(10)==='T'+time&&day.test(value.slice(0,10)));
   if(!site||!exact(scope.from,'00:00:00')||!exact(scope.to,'23:59:59')){invalidate();error='请选择旧 AR 平台及完整当地申请日。';ctx.paint();return;}
   invalidate();f={country:group(site),platformId:site.id,currency:'',band:'',min:'',max:'',dateFrom:scope.from.slice(0,10),dateTo:scope.to.slice(0,10)};mode='platforms';lastPreset='';return read(false);
  }
  function mount(host){
   host.innerHTML=html();
   const form=host.querySelector('.pa-filters'),panel=host.querySelector('.payout-stage-analysis');
   function edit(event){
    const el=event.target;if(!el.name||f[el.name]===el.value)return;
    change(el.name,el.value);
    if(el.tagName==='SELECT'){ctx.paint();return;}
    // Keep the input and the query button mounted through editing and blur.
    host.querySelector('.stage-coverage')?.remove();
    const current=host.querySelector('.stage-body');
    if(current)current.innerHTML=notice('点击查询查看当前范围。');
    if(el.type==='date'){
     for(const b of form.querySelectorAll('[data-stage-action="period"]'))b.setAttribute('aria-pressed','false');
    }
    const query=form.querySelector('[data-stage-action="query"]');
    if(query){query.disabled=!ctx.catalogReady()||!allowed(mode==='details');query.textContent='查询';}
   }
   form.oninput=edit;form.onchange=edit;
   form.onsubmit=e=>{e.preventDefault();if(form.reportValidity())void command('query');};
   form.onkeydown=e=>{if(e.key==='Enter'&&e.target.tagName==='INPUT'&&!e.isComposing&&!e.repeat){e.preventDefault();if(form.reportValidity())void command('query');}};
   panel.onclick=e=>{const b=e.target.closest('[data-stage-action]');if(!b||b.disabled)return;if(b.dataset.stageAction==='query'&&!form.reportValidity())return;void command(b.dataset.stageAction,b.dataset.value);};
  }
  clear();
  return {html,mount,change,command,clear,openScope};
 }
 window.HensemPayoutStageAnalysis={create};
})();
