/* Read-only collected workorders, registration checks and distinct employee event/source workloads. */
(function(root){
 'use strict';
 const statusNames={1:'待处理',2:'处理中',3:'已驳回',4:'已处理',5:'系统处理中'};
 const fieldNames={payment_order_no_missing:'支付订单号缺失',work_order_no_missing:'工单号缺失',utr_missing:'UTR缺失',kyc_unknown:'KYC关联未核验',utr_match_unknown:'UTR匹配未核验',operator_missing:'操作员缺失',operation_time_missing:'处理时间缺失',attachment_type_unmapped:'附件类型未识别',json_data_unmapped:'部分来源字段尚未识别',remark_omitted:'来源备注尚未接入',source_update_time_missing:'来源更新时间缺失'};
 const keys=['platform','from','to','dateBasis','issueKind','statusCode','workorderId','workorderNo','orderNo','sourceOrderNo','utr','provider','operator','minAmount','maxAmount','kyc','utrMatch','successBasis'];
 const matchReasons={team_unconfirmed:'平台团队归属待核验',no_identifiers:'缺完整编号',duplicate_registrations:'匹配多条录入',amount_conflict:'金额不一致',matched:'已匹配录入',no_registration:'未找到录入'};
 const logActions={create:'新增登记',follow:'跟进',approve:'审核',reopen:'重新打开',link:'关联工单',assign:'分配'};
 const logValues={caseStatus:{open:'待首次跟进',waiting:'待三方回复',material:'待补资料',review:'待审核关闭',closed:'已关闭'},outcome:{pending:'尚未到账',success:'成功到账',other_id:'成功到其他账号',other_platform:'成功到其他平台',other_order:'成功到其他订单',over30:'超过30天／退款',over15:'超过15天／退款',need_evidence:'待补凭证',no_refund:'不退款',refund:'退款',appeal:'申诉跟进',unknown:'未填写'},documentType:{unknown:'未填写',none:'无',pdf:'PDF',video:'视频',both:'PDF／视频'},kycCheck:{unknown:'未核验',yes:'是',no:'否'},utrMatch:{unknown:'未核验',yes:'是',no:'否'}};
 const compactMoney=value=>money(value).replace(/(\.\d{2})0+$/,'$1');
 const ids=['workorderId','workorderNo','orderNo','sourceOrderNo','utr'];
 const money=value=>{if(value===null||value===undefined||value==='')return '—';const s=String(value);if(!/^-?\d+(\.\d+)?$/.test(s))return '—';const [a,b='']=s.split('.');return a.replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+b.padEnd(2,'0')};
 function pager(total,page,size,prefix,busy=false,totalLabel='共'){
  const max=Math.max(1,Math.ceil(total/size)),current=Math.min(max,page),start=Math.max(1,current-2),end=Math.min(max,current+2),numbers=[...new Set([1,...Array.from({length:end-start+1},(_,i)=>start+i),max])];let previous=0;
  const button=(label,next,disabled=false,on=false)=>'<button type="button" '+(disabled||busy?'disabled ':'')+(on?'class="on" aria-current="page" ':'')+'onclick="'+prefix+'Page('+next+')">'+label+'</button>';
  return '<div class="live-pager wo-pager"><span>'+totalLabel+' <b>'+Number(total).toLocaleString('en-US')+'</b> 条 · '+(total?((current-1)*size+1)+'–'+Math.min(current*size,total):'0–0')+'</span><div class="right"><select aria-label="每页条数" '+(busy?'disabled ':'')+'onchange="'+prefix+'Size(this.value)">'+[20,50,100].map(n=>'<option '+(size===n?'selected ':'')+'value="'+n+'">'+n+' 条 / 页</option>').join('')+'</select>'+button('首页',1,current===1)+button('上一页',current-1,current===1)+numbers.map(n=>{const gap=previous&&n-previous>1?'…':'';previous=n;return gap+button(n,n,false,n===current)}).join('')+button('下一页',current+1,current===max)+button('末页',max,current===max)+'<form onsubmit="event.preventDefault()" class="wo-jump" onkeydown="if(event.key===\'Enter\'&&!event.isComposing&&!event.repeat&&event.keyCode!==229&&event.target.name===\'page\'){event.preventDefault();'+prefix+'Jump(this.elements.page.value)}"><label>跳至 <input name="page" type="number" min="1" aria-label="跳转页码" '+(busy?'disabled':'')+'> 页</label><button type="button" onclick="'+prefix+'Jump(this.form.elements.page.value)" '+(busy?'disabled':'')+'>跳转</button></form></div></div>';
 }
 // Defaults use the country's business calendar, never the browser/UTC date.
 function recentSevenDays(country,catalog=[],now=new Date()){
  const timezone=catalog.find(p=>p.country===country&&p.timezone)?.timezone||({'巴基斯坦':'Asia/Karachi','巴西':'America/Sao_Paulo','印度':'Asia/Kolkata'}[country])||'Asia/Kolkata';
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(p=>[p.type,p.value]));
  const to=parts.year+'-'+parts.month+'-'+parts.day,from=new Date(Date.parse(to+'T00:00:00Z')-6*86400000).toISOString().slice(0,10);
  return {from,to};
 }
 function currentMonth(country,catalog=[],now=new Date()){
  const timezone=catalog.find(p=>p.country===country&&p.timezone)?.timezone||({'巴基斯坦':'Asia/Karachi','巴西':'America/Sao_Paulo','印度':'Asia/Kolkata'}[country])||'Asia/Kolkata';
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit'}).formatToParts(now).map(p=>[p.type,p.value]));
  const last=new Date(Date.UTC(Number(parts.year),Number(parts.month),0)).getUTCDate();
  return {from:parts.year+'-'+parts.month+'-01',to:parts.year+'-'+parts.month+'-'+String(last).padStart(2,'0')};
 }
 function today(country,catalog=[],now=new Date()){
  const timezone=catalog.find(p=>p.country===country&&p.timezone)?.timezone||({'印度':'Asia/Kolkata','巴西':'America/Sao_Paulo','胖虎巴西':'America/Sao_Paulo','巴基斯坦':'Asia/Karachi','印尼':'Asia/Jakarta','越南':'Asia/Ho_Chi_Minh','菲律宾':'Asia/Manila','马来':'Asia/Kuala_Lumpur','缅甸':'Asia/Yangon','尼日利亚':'Africa/Lagos','哥伦比亚':'America/Bogota','墨西哥':'America/Mexico_City','智利':'America/Santiago'}[country])||'UTC';
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:timezone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now).map(p=>[p.type,p.value])),day=parts.year+'-'+parts.month+'-'+parts.day;
  return {from:day,to:day};
 }
 root.HensemWorkorderUI={pager,money,statusNames,currentMonth,recentSevenDays,today};
 root.HensemLiveWorkorderOperations={create:function(ctx){
  const {L,E,C,box,table,request:sourceRequest,render,page,openDrawer,formatTime}=ctx,states={};
  async function request(...args){const result=await sourceRequest(...args);let changed=false;for(const value of Object.values(states))changed=syncDisplayState(value)||syncCurrentOnly(value)||changed;if(changed)render();return result;}
  const reconciliationBatch=root.HensemWorkorderReconciliationBatch?.create({request});
  const viewFor=p=>({workorders:'records',workorder_reconciliation:'missing',workorder_workload:'workload',workorder_operation_logs:'logs'}[p]);
  const handles=p=>!!viewFor(p);
  function defaultDraft(p){const country=L.country||'印度';return {...Object.fromEntries(keys.map(k=>[k,''])),...(p==='workorders'?{team:''}:{}),country,...(p==='workorders'?recentSevenDays:currentMonth)(country,L.catalog),dateBasis:p==='workorders'||p==='workorder_reconciliation'&&['印度','IN','INDIA'].includes(String(country).toUpperCase())?'submission':'operation',...(p==='workorder_reconciliation'?{issueKind:'deposit',registrationStatus:'missing',successBasis:'processed'}:{})};}
  function state(){const p=page();if(!states[p])states[p]={draft:defaultDraft(p),initialized:!!L.catalogReady,filters:null,result:null,orderDisplayRows:[],orderSort:{key:'latestSubmittedAt',direction:'desc'},more:false,busy:false,error:'',serial:0,current:1,size:20,portalResult:null,portalError:'',portalBusy:false,portalSerial:0,portalCurrent:1,portalSize:20,mode:p==='workorders'?'depositTickets':'records',analysis:null,analysisKey:'',analysisBusy:false,analysisError:'',analysisSerial:0,expanded:null,batchProgress:null};const s=states[p];if(!s.initialized&&L.catalogReady){s.draft=defaultDraft(p);s.initialized=true;}syncDisplayState(s);syncCurrentOnly(s);return s;}

  const isReconciliation=s=>page()==='workorder_reconciliation'&&isIndia((s||state()).draft.country)&&(s||state()).draft.issueKind!=='withdraw';
  const isIndia=country=>['印度','IN','INDIA'].includes(String(country||'').toUpperCase());
  const option=(v,l,selected)=>'<option value="'+E(v)+'" '+(v===selected?'selected':'')+'>'+E(l)+'</option>';
  function select(label,key,items,all=true){const s=state();if(key==='country'){items=items.filter(([value])=>root.HensemLiveReportData?.countrySelectable?.(value)!==false);if(!items.some(([value])=>value===s.draft.country))items=[['','请选择国家'],...items];}return '<label class="live-field"><span>'+label+'</span><select aria-label="'+label+'" onchange="workorderOperationsSet(\''+key+'\',this.value)">'+(all?option('','全部',s.draft[key]):'')+items.map(([v,l])=>option(v,l,s.draft[key])).join('')+'</select></label>';}
  function input(label,key,type='search'){const s=state();return '<label class="live-field'+(type==='date'?' live-metric-endpoint':'')+'"><span>'+label+'</span><input aria-label="'+label+'" type="'+type+'" '+(type==='number'?'min="0" step="any"':'maxlength="200"')+' value="'+E(s.draft[key])+'" '+(type==='date'?'onchange="workorderOperationsSet(\''+key+'\',this.value)" ':'')+'oninput="workorderOperationsSet(\''+key+'\',this.value,false)"></label>';}
  const displayAllowed=p=>root.HensemLiveReportData?.displayAllowed?.(p)!==false;
  const businessCatalog=()=>L.catalog.filter(displayAllowed);
  const hiddenNative=country=>L.catalog.filter(p=>p.country===country&&!displayAllowed(p));
  const visiblePlatformName=(name,country)=>!hiddenNative(country).some(p=>p.name===name);
  const presentDeposit=s=>s.mode==='depositTickets'&&page()==='workorders';
  function syncDisplayState(s){
   const key=encodeScope([root.hensemDataScope,root.hensemRoleAccess,
    L.catalog.map(p=>[p.id,p.source,p.sourceName??p.source_name,p.scopeGroup??p.scope_group,p.name,p.country,p.team,displayAllowed(p)]).sort(),
    typeof root.hensemRoleAllowed==='function'?root.hensemRoleAllowed(page(),'query'):null]);
   if(s.displayContext===key)return false;
   if(s.displayContext===undefined&&!s.result&&!s.portalResult&&!s.analysis){s.displayContext=key;return false;}
   if(presentDeposit(s))deposit?.changed(s);
   const hadData=s.result||s.portalResult||s.analysis||s.busy;
   s.displayContext=key;stopListRead(s);s.serial++;s.analysisSerial++;resetPortal(s);reconciliationBatch?.cancel();originalSerial++;originalDrawer=null;
   Object.assign(s,{result:null,filters:null,analysis:null,analysisKey:'',analysisBusy:false,analysisError:'',orderDisplayRows:[],busy:false,error:'',batchProgress:null});
   if(s.draft.team&&!displayAllowed({team:s.draft.team}))s.draft.team='';if(s.draft.platform&&!visiblePlatformName(s.draft.platform,s.draft.country))s.draft.platform='';
   if(hadData)root.closeDrawer?.();return true;
  }
  // Current-only is the original list response, never a reconstructed summary.
  const currentCounts=['ticketCount','processedTicketCount','unprocessedTicketCount','rejectedTicketCount','kycYesCount','kycNoCount','kycUnknownCount','utrYesCount','utrNoCount','utrUnknownCount','uniqueOrderCount','uniqueProcessedCount','uniqueUnprocessedCount'];
  const currentAmounts=['ticketAmount','processedTicketAmount','unprocessedTicketAmount','uniqueOrderAmount','uniqueProcessedAmount','uniqueUnprocessedAmount'];
  const encodeScope=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
  function currentOnlyStamp(){
   const a=root.hensemRoleAccess,d=root.hensemDataScope;
   if(!a||a.canView!==true||!d||typeof d.identity!=='string'||!d.identity||d.identity==='unverified'||typeof root.hensemRoleAllowed!=='function'||!root.hensemRoleAllowed('workorders','view')||!root.hensemRoleAllowed('workorders','query')||!L.catalogReady||!Array.isArray(L.catalog)||!L.catalog.length)return null;
   try{return encodeScope([a,d,L.catalog]);}catch{return null;}
  }
  function explicitRange(filters){return typeof filters?.from==='string'&&typeof filters.to==='string'&&[filters.from,filters.to].every(value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value)&&filters.from<=filters.to;}
  function validCurrentMetric(value){
   const keys=[...currentCounts,...currentAmounts,'coverage'],cover=value?.coverage,coverKeys=['source','status','missingOrderNumberCount','amountConflictCount','missingAmountCount','missingTicketAmountCount'];
   return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))&&currentCounts.every(key=>value[key]===null||Number.isSafeInteger(value[key])&&value[key]>=0)&&currentAmounts.every(key=>value[key]===null||typeof value[key]==='string'&&value[key].length<=128&&/^(0|[1-9]\d*)(\.\d+)?$/.test(value[key]))&&!!cover&&Object.keys(cover).length===coverKeys.length&&coverKeys.every(key=>Object.hasOwn(cover,key))&&cover.source==='AR'&&['complete','partial','unavailable'].includes(cover.status)&&coverKeys.slice(2).every(key=>Number.isSafeInteger(cover[key])&&cover[key]>=0);
  }
  function currentOnlyProof(s,value){return !!value&&page()===value.page&&s.mode===value.mode&&s.serial===value.serial&&currentOnlyStamp()===value.context&&encodeScope(s.filters)===value.filters&&encodeScope(s.draft)===value.draft&&explicitRange(value.query.filters);}
  function periodProof(s,value){return !!value&&page()===value.page&&s.mode===value.mode&&currentOnlyStamp()===value.context&&encodeScope(s.filters)===value.filters&&encodeScope(s.draft)===value.draft;}
  function cancelPeriods(s){s.previousPeriod?.controller?.abort();s.previousPeriod=null;s.analysisController?.abort();s.analysisController=null;}
  function syncCurrentOnly(s){let changed=false;if(s.previousPeriod&&!periodProof(s,s.previousPeriod)){cancelPeriods(s);changed=true;}if(!s.currentOnly||currentOnlyProof(s,s.currentOnly))return changed;s.currentOnly=null;s.analysisController?.abort();s.analysisController=null;s.analysisSerial++;s.analysisBusy=false;s.analysisError='';return true;}
  // Same fixed country metadata as the original analysis reader's validation.
  const currentCountries={IN:['印度','Asia/Kolkata','INR'],BR:['巴西','America/Sao_Paulo','BRL'],PK:['巴基斯坦','Asia/Karachi','PKR'],ID:['印尼','Asia/Jakarta','IDR'],VN:['越南','Asia/Ho_Chi_Minh','VND'],PH:['菲律宾','Asia/Manila','PHP'],MY:['马来','Asia/Kuala_Lumpur','MYR'],MM:['缅甸','Asia/Yangon','MMK'],NG:['尼日利亚','Africa/Lagos','NGN'],CO:['哥伦比亚','America/Bogota','COP'],MX:['墨西哥','America/Mexico_City','MXN'],CL:['智利','America/Santiago','CLP']};
  function currentResponseMatches(data,query,operation){const native=currentCountries[data?.countryCode];return data?.partial!==true&&data?.complete!==false&&data?.available!==false&&!!native&&(query.country===data.countryCode||query.country===native[0])&&data.country===native[0]&&data.timezone===native[1]&&data.currency===native[2]&&data?.ok===true&&data.sourceStatus==='ready'&&data.source==='AR'&&data.version===1&&data.operation===operation&&data.view===(operation==='list'?'orders':'records')&&(data.country===query.country||data.countryCode===query.country)&&data.startDate===query.filters.from&&data.endDate===query.filters.to&&data.dateBasis===(query.filters.dateBasis||'submission')&&data.allHistory===false&&typeof data.timezone==='string'&&!!data.timezone&&typeof data.currency==='string'&&!!data.currency&&validCurrentMetric(data.current);}
  function rememberCurrentOnly(s,query,result,key,serial,context){
   s.currentOnly=null;if(s.analysis||key!=='workorders'||s.mode!=='orders'||query.view!=='orders'||!explicitRange(query.filters)||!context?.stamp||context.stamp!==currentOnlyStamp()||context.draft!==encodeScope(s.draft)||context.filters!==encodeScope(s.filters)||!currentResponseMatches(result,query,'list'))return;
   s.currentOnly={page:key,mode:s.mode,serial,context:context.stamp,filters:context.filters,draft:context.draft,query:{country:query.country,filters:{...query.filters}},platforms:result.platforms,readAt:new Date().toISOString(),meta:{country:result.country,countryCode:result.countryCode,startDate:result.startDate,endDate:result.endDate,dateBasis:result.dateBasis,currency:result.currency,timezone:result.timezone},current:result.current};
  }
  const denied=error=>['ADMIN_LIVE_SESSION_DENIED','ADMIN_LIVE_PERMISSION_DENIED','ROLE_DENIED','42501','28000'].includes(error?.code);
  function previousCalendar(query,current){
   if(!explicitRange(query.filters)||!Array.isArray(current.platforms)||current.platforms.some(value=>typeof value!=='string'||!value)||new Set(current.platforms).size!==current.platforms.length||typeof root.HensemLiveCompare?.windowFor!=='function')return null;
   const from=query.filters.from+'T00:00:00',to=query.filters.to+'T23:59:59',range=root.HensemLiveCompare.windowFor(from,to,current.meta.timezone);
   if(!range?.valid||range.clamped||range.currentFrom!==from||range.currentTo!==to)return null;
   return {from:range.previousFrom.slice(0,10),to:range.previousTo.slice(0,10),label:range.calendarDays===1?'昨日':'前期',days:range.calendarDays};
  }
  async function loadPrevious(s,query,key,force=false){
   const current=s.currentOnly,range=current&&previousCalendar(query,current);if(!range||!currentOnlyProof(s,current))return loadAnalysis(s,query,key,force);
   if(!force&&periodProof(s,s.previousPeriod))return;
   s.previousPeriod?.controller?.abort();const controller=typeof root.AbortController==='function'?new root.AbortController():null;
   const period={page:key,mode:s.mode,context:current.context,filters:current.filters,draft:current.draft,range,current:null,busy:true,error:'',readAt:null,controller};s.previousPeriod=period;
   const owns=()=>s.previousPeriod===period&&periodProof(s,period)&&!controller?.signal.aborted;
   if(page()===key)render();
   try{
    const previousQuery={action:'workorderRecords',view:'orders',operation:'list',country:query.country,filters:{...query.filters,from:range.from,to:range.to},offset:0,limit:20};
    checkDisplayScope(previousQuery.filters,previousQuery.country,true);
    const data=await request(previousQuery,{signal:controller?.signal});if(!owns())return;
    if(!currentResponseMatches(data,previousQuery,'list')||encodeScope(data.platforms)!==encodeScope(current.platforms))throw Error('前期响应范围不一致');
    period.current=data.current;period.readAt=new Date().toISOString();
   }catch(error){if(owns()){if(denied(error)){s.currentOnly=null;cancelPeriods(s);s.analysisError=error.message||'没有读取权限';s.analysisSerial++;if(page()===key)render();}else period.error=error.message||'前期读取失败';}}
   finally{if(owns()){period.busy=false;period.controller=null;if(page()===key)render();}}
  }
  function checkDisplayScope(filters,country,allowTeam=false){
   if(!hiddenNative(country).length)return;
   if(allowTeam&&filters.team&&businessCatalog().some(p=>p.country===country&&teamName(p)===filters.team))return;
   if(filters.platform&&filters.platform!=='all'&&visiblePlatformName(filters.platform,country)&&businessCatalog().some(p=>p.country===country&&p.name===filters.platform))return;
   throw Error(allowTeam?'请选择当前展示的团队或平台后查询':'请选择当前展示的平台后查询');
  }
  const teamName=p=>typeof p.team==='string'?p.team.trim():'';
  const depositActive=()=>page()==='workorders'&&states.workorders?.mode==='depositTickets';
  const deposit=root.HensemDepositTickets?.create({E,box,table,request:sourceRequest,render,state,isActive:depositActive,
   scope:currentOnlyStamp,onQuery:ctx.onQuery,checkDisplayScope,openDrawer,formatTime,accessMessage(){
    if(root.hensemRoleAccess&&(!root.hensemRoleAccess.canView||!root.hensemRoleAllowed?.('workorders','query')))return '当前账号没有工单查询权限。';
    if(L.catalogError)return '平台目录读取失败，请刷新后重试。';
    if(L.catalogReady&&!L.catalog.length)return '当前账号没有可查询的平台。';
    return '正在确认可查看的工单范围…';
   }});
  const depositContent=s=>deposit?deposit.content(s):'<div class="live-error">存款工单明细未加载，请刷新页面。</div>';
  const authorizedTeams=()=>[...new Set(businessCatalog().map(teamName).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  const depositSources=[['AR','AR 中台'],['NEW_AR','新 AR']];
  const matchesSource=(p,source)=>!source||String(p.source||'').replace(/_/g,'').toLowerCase()===source.replace(/_/g,'').toLowerCase();
  const workorderPlatforms=(draft,result,committed)=>[...new Set([...businessCatalog().filter(p=>p.country===draft.country&&(!draft.team||teamName(p)===draft.team)&&matchesSource(p,draft.source)).map(p=>p.name),...(!draft.team&&!draft.source&&committed?.country===draft.country?result?.platforms||[]:[])].filter(name=>name&&visiblePlatformName(name,draft.country)))];
  function filters(){
   const s=state(),view=viewFor(page()),countries=[...new Set(businessCatalog().map(r=>r.country).filter(Boolean))],platforms=page()==='workorders'?workorderPlatforms(s.draft,s.result,s.filters):[...new Set([...(s.result?.platforms||[]),...(view==='workload'&&s.filters?.country===s.draft.country?s.portalResult?.platforms||[]:[]),...businessCatalog().filter(r=>r.country===s.draft.country).map(r=>r.name)].filter(name=>name&&visiblePlatformName(name,s.draft.country)))];
   const basis=depositActive()?'提交':view==='logs'||view==='workload'?'操作':isReconciliation(s)?'提交':s.draft.dateBasis==='operation'?'处理':'提交';
   const country=select('国家 / 地区','country',countries.map(v=>[v,v]),false);
   const platform=select('平台','platform',platforms.map(v=>[v,v]));
   const team=view==='records'?select('团队','team',authorizedTeams().map(v=>[v,v])):'';
   const issue=()=>select('工单业务','issueKind',[['deposit','存款'],['withdraw','提款']]);
   const status=()=>select('工单状态','statusCode',Object.entries(statusNames));
   const orders=input('工单号','workorderNo')+input('支付订单号','orderNo');
   const dates='<div class="wo-filter-dates live-metric-windows"><div class="live-metric-window">'+input(basis+'开始日期','from','date')+input(basis+'结束日期','to','date')+'</div></div>';
   if(depositActive()){
    const fields=team+country+select('来源系统','source',depositSources)+platform+status()+orders;
    return filterForm(fields,dates,isIndia(s.draft.country)?input('工单 UTR','utr'):'',true);
   }
   let fields=team+country+platform;
   if(view==='records')fields+=issue()+status()+orders;
   else if(view==='logs')fields+=input('操作员工','operator')+select('操作类型','action',Object.entries(logActions))+orders;
   else if(view==='workload')fields+=input('操作员','operator')+input('支付订单号','orderNo')+(isIndia(s.draft.country)?input('UTR','utr'):'')+issue();
   else fields+=orders+select('登记核对','registrationStatus',isReconciliation(s)?[['missing','未登记未成功'],['matched','已登记未成功'],['review','状态待核对']]:[['missing','疑似漏登'],['matched','已登记'],['review','待核对']])+(isReconciliation(s)?select('成功排除依据','successBasis',[['processed','工单已处理（状态4，按成功）'],['receipt','本订单入款标记']],false):'')+issue();
   const more=view==='logs'?(isIndia(s.draft.country)?input('UTR','utr'):''):(view==='records'?select('日期依据','dateBasis',[['submission','提交时间'],['operation','处理时间']],false):'')+input('工单ID','workorderId')+input('来源订单号','sourceOrderNo')+(isIndia(s.draft.country)&&view!=='workload'?input('UTR','utr'):'')+input('三方','provider')+(view==='workload'?'':input('操作员','operator'))+input('最低金额','minAmount','number')+input('最高金额','maxAmount','number')+(isIndia(s.draft.country)?select('KYC连接','kyc',[['yes','是'],['no','否'],['unknown','未知']])+select('UTR匹配','utrMatch',[['yes','是'],['no','否'],['unknown','未知']]):'');
   return filterForm(fields,dates,more,false);
  }
  const periods=[['today','今天'],['yesterday','昨日'],['before','前日'],['week','近1周'],['month','近1个月']];
  function localAnchor(draft){
   return today(draft.country,L.catalog.filter(p=>!draft.platform||p.name===draft.platform)).to;
  }
  function dateRange(period,day){
   const daysAgo=n=>new Date(Date.parse(day+'T00:00:00Z')-n*86400000).toISOString().slice(0,10);
   if(period==='week')return {from:daysAgo(6),to:day};
   if(period==='month')return {from:day.slice(0,8)+'01',to:day};
   const from=period==='yesterday'?daysAgo(1):period==='before'?daysAgo(2):day;
   return {from,to:from};
  }
  function filterForm(common,dates,more,depositMode){
   const s=state(),view=viewFor(page()),day=localAnchor(s.draft);
   const matches=periods.filter(([id])=>{const range=dateRange(id,day);return range.from===s.draft.from&&range.to===s.draft.to;});
   const active=matches.find(([id])=>id===s.lastPeriod)?.[0]||matches[0]?.[0];
   const shortcuts=periods.map(([id,label])=>'<button type="button" class="btn"'+(id==='month'?' title="本月1日至今天"':'')+' aria-pressed="'+(id===active)+'" onclick="'+(id==='today'?'workorderOperationsToday()':"workorderOperationsPeriod('"+id+"')")+'">'+label+'</button>').join('');
   const moreControl=more?'<button type="button" class="btn" aria-expanded="'+s.more+'" onclick="workorderOperationsMore()">'+(s.more?'收起筛选':'更多筛选')+'</button>':'';
   return '<section class="panel wo-filter-panel wo-operations-filter report-filter-host"><form class="live-business-filters" onsubmit="event.preventDefault()" onkeydown="if(event.key===\'Enter\'&&!event.isComposing&&!event.repeat&&event.keyCode!==229&&event.target.tagName===\'INPUT\'){event.preventDefault();workorderOperationsLoad(true)}">'+
    '<div class="live-filter-fields wo-filter-grid '+(depositMode?'wo-records-primary wo-deposit-primary':view==='records'?'wo-records-primary':'')+'">'+common+'</div>'+
    (more?'<div class="'+(s.more?'live-filter-fields ':'')+'wo-filter-grid wo-more"'+(s.more?'':' hidden')+'>'+more+'</div>':'')+dates+
    '<div class="wo-filter-actions"><div class="live-date-shortcuts" role="group" aria-label="快捷日期">'+shortcuts+(view==='records'&&!depositMode?'<button type="button" class="btn" onclick="workorderOperationsClearDates()">清空日期</button>':'')+'</div>'+
    '<div class="live-query-actions"><button type="button" onclick="workorderOperationsLoad(true)" class="btn primary" '+(s.busy?'disabled':'')+'>查询</button><button type="button" class="btn" onclick="workorderOperationsReset()">重置</button>'+moreControl+'</div></div>'+
    (!depositMode&&!s.draft.from&&!s.draft.to&&view==='records'?'<p class="wo-note">填写完整工单号、订单号或 UTR 查询全部历史；无编号时查询近31天。</p>':'')+'</form></section>';
  }
  function tabs(){
   if(page()!=='workorders')return '';
   const mode=state().mode;
   return '<div class="live-tabs" role="group" aria-label="工单视图">'+[['depositTickets','存款未到账明细'],['orders','原支付订单（去重）']].map(([key,label])=>
    '<button type="button" class="'+(key===mode?'on':'')+'" aria-pressed="'+(key===mode)+'" onclick="workorderOperationsMode(\''+key+'\')">'+label+'</button>').join('')+'</div>';
  }
  const check=v=>v===true?'是':v===false?'否':'—';
  const kycValue=r=>check(r?.kycConnected);
  const utrValue=r=>r?.utr||'—';
  function time(value,row){if(!value)return '—';const zone=row.timezone||L.catalog.find(p=>p.country===row.country)?.timezone||'Asia/Kolkata';return formatTime(value,zone);}
  function recordColumns(){return [['平台',r=>r.platform],['工单号',r=>r.workorderNo],['支付订单号',r=>r.orderNo],['金额',r=>money(r.amount)],['币种',r=>r.currency||'—'],['三方',r=>r.provider],['业务',r=>r.issueKind==='withdraw'?'提款':'存款'],...(isIndia(state().filters?.country||state().draft.country)?[['UTR',r=>r.utr]]:[]),['提交时间',r=>time(r.submittedAt,r)],['处理时间',r=>operationTimeValue(r)],['操作员',r=>operatorValue(r)],['工单状态',r=>statusNames[r.statusCode]||'未提供']];}
  function records(result){const cols=recordColumns(),missing=viewFor(page())==='missing';if(missing)cols.push(['登记核对',r=>({missing:'疑似漏登',matched:'已登记',review:'待核对'}[r.registrationStatus]||'待核对')],['核对原因',r=>matchReasons[r.matchReason||r.reason]||'待核对']);return table([...cols.map(c=>c[0]),'操作'],(result.rows||[]).map((r,i)=>[...cols.map(([label,v])=>label==='支付订单号'&&r.orderNo&&page()==='workorders'?'<button type="button" class="link" onclick="workorderOperationsOriginal('+i+')">'+E(r.orderNo)+'</button>':E(v(r)||'—')),'<button class="link" onclick="workorderOperationsDetail('+i+')">查看详情</button>']),'wo-records-table wo-ticket-table');}
  const reconciliationReasons={no_registration:'未找到表格或工作台登记',matched:'已匹配登记',duplicate_registrations:'多条登记待核对',amount_conflict:'金额不一致',source_conflict:'采集来源不一致',processing_conflict:'同笔工单状态不一致',receipt_conflict:'入款标记不一致',no_identifiers:'缺完整原单号',team_unconfirmed:'平台团队归属待核对',registration_conflict:'登记内容不一致',identifier_conflict:'工单与原支付单号不一致',source_unavailable:'该平台登记来源尚未确认'};
  const receiptNames={success_marked:'本订单有成功标记',pending_marked:'本订单尚未入款标记',unknown:'入款标记未提供',conflict:'入款标记有冲突'};
  const processingNames={processed:'已处理',rejected:'已驳回',unprocessed:'未处理',pending:'待处理',processing:'处理中',unknown:'状态未提供',conflict:'来源状态不一致'};
  const reconciliationProcessing=r=>r.processingState==='unknown'&&Array.isArray(r.processingStates)&&r.processingStates.filter(Boolean).length?r.processingStates.filter(Boolean).join(' / '):processingNames[r.processingState]||'状态未提供';
  function reconciliationSummary(s){
   const r=s.result,v=r?.summary||{},coverage=r?.coverage||{},count=x=>x===null||x===undefined?'—':C(x),share=(n,total)=>n!==null&&n!==undefined&&Number(total)>0?(Number(n)/Number(total)*100).toFixed(2)+'%':'—';
   const tabs=[['missing','未登记未成功','missingCount','missingAmount'],['matched','已登记未成功','matchedCount','matchedAmount'],['review','状态待核对','reviewCount','reviewAmount']];
   const state=s.filters?.registrationStatus||s.draft.registrationStatus||'';
   return '<section class="wo-reconciliation-overview"><div class="wo-reconciliation-tabs">'+tabs.map(([key,label,countKey])=>'<button type="button" class="'+(state===key?'on':'')+'" onclick="workorderReconciliationTab(\''+key+'\')">'+label+(r?.version===2?'<b>'+count(v[countKey])+'</b>':'')+'</button>').join('')+'</div>'+(r?.version===2?'<div class="wo-reconciliation-scope"><span>采集平台 <b>'+count(coverage.platformsWithRecords)+' / '+count(coverage.expectedPlatforms)+'</b></span><span>待跟进 <b>'+count(v.pendingCount)+'</b> 个原单</span><span>已排除成功 <b>'+count(v.excludedSuccessCount)+'</b> 个原单</span></div>'+table(['登记核对','原单笔数','笔数占比','原单金额 '+E(r.currency||'INR')],tabs.map(([key,label,countKey,amountKey])=>[label,count(v[countKey]),share(v[countKey],v.pendingCount),E(money(v[amountKey]))]),'wo-reconciliation-totals')+'<details class="wo-reconciliation-coverage"><summary>核对范围与数据说明</summary><p>'+E(coverage.label||'仅核对已采集工单；未采集记录无法参与比较。')+'</p><p>金额冲突或缺失显示 —；表格及工作台登记在权限范围内匹配，成功依据：'+E(r.successBasis==='processed'?'工单已处理（状态4，按成功）':'本订单明确入款标记')+'。</p></details>':'')+'</section>';
  }
  function reconciliationBatchStatus(s){
   const progress=s.batchProgress,b=s.result?.batch;
   if(s.busy&&progress)return '<div class="live-status" role="status">'+(progress.phase==='directory'?'正在读取授权工单平台…':progress.phase==='page'?'平台汇总已读取，正在读取当前页…':'分平台读取 '+C(progress.done)+' / '+C(progress.total)+(progress.failed?' · '+C(progress.failed)+' 个平台读取失败':''))+'</div>';
   if(!b)return '';
   const failed=[...(b.failures||[]),...(b.pageFailures||[])],partial=b.failures?.length;
   return '<div class="live-status '+(b.partial?'live-error':'')+'"><strong>已读取 '+C(b.successfulPlatforms)+' / '+C(b.expectedPlatforms)+' 个平台'+(partial?' · 下方仅汇总已读取平台，未读取部分保持未知':'')+'</strong><br>按平台展示：平台按当前分类订单数从多到少，平台内按最新提交时间。分平台读取于 '+E(time(b.startedAt,{timezone:'Asia/Kolkata'}))+'；点击查询刷新全部平台。'+(failed.length?'<details open><summary>'+(b.pageFailures?.length?'当前页不完整':'部分平台未读取')+'</summary><ul>'+failed.map(f=>'<li>'+E(f.platform)+'：'+E(f.message)+'</li>').join('')+'</ul><button type="button" class="btn" onclick="workorderOperationsLoad(true)">重新查询全部平台</button></details>':'')+'</div>';
  }
  function reconciliationSource(e){
   const label={sheet:'录入表格',portal:'工单工作台',result_sheet:'核对结果表'}[e.sourceKind]||'来源未提供';
   const sheet=String(e.sourceSheet||''),id=sheet.match(/(?:^|\/d\/)([A-Za-z0-9_-]{20,})(?:\/|$)/)?.[1],gid=e.sourceGid!=null&&/^\d+$/.test(String(e.sourceGid))?String(e.sourceGid):'',row=Number(e.sourceRow),validRow=Number.isSafeInteger(row)&&row>0;
   if(!id)return E(label)+(e.sourceTab?' · '+E(e.sourceTab):'');
   const range=validRow?(e.sourceTab&&!gid?"'"+String(e.sourceTab).replace(/'/g,"''")+"'!":'')+'A'+row+':AZ'+row:'';
   const url='https://docs.google.com/spreadsheets/d/'+id+'/edit'+(gid?'?gid='+gid:'')+((gid||range)?'#'+(gid?'gid='+gid:'')+(range?(gid?'&':'')+'range='+encodeURIComponent(range):''):'');
   return '<a href="'+E(url)+'" target="_blank" rel="noopener noreferrer">'+E(label)+(e.sourceTab?' · '+E(e.sourceTab):'')+(validRow?' · 第 '+C(row)+' 行':'')+' ↗</a>';
  }
  function reconciliationEvidence(r){
   const sources=[...(r.registrationEvidence||[]),...(r.receiptEvidence||[])],seen=new Set(),evidence=sources.filter(e=>{const key=JSON.stringify([e.sourceKind,e.sourceId,e.sourceSheet,e.sourceTab,e.sourceRow,e.status,e.outcome]);if(seen.has(key))return false;seen.add(key);return true;});
   const workorders=(r.workorders||[]).map(x=>typeof x==='string'?x:x.workorderNo||x.workOrderNo||x.workorderId||x.workOrderId).filter(Boolean);
   return '<div class="wo-reconciliation-evidence"><div class="wo-reconciliation-order"><strong>'+E(r.platform)+' · '+E(r.orderNo||'缺完整原单号')+'</strong><span>来源系统：'+E((r.sourceSystems||[]).join(' / ')||'未提供')+'</span><span>关联工单：'+E(workorders.join(' / ')||'未提供')+'</span><span>采集于 '+E(r.collectedAt?time(r.collectedAt,r):'未提供')+'</span></div>'+((r.workorders||[]).some(w=>w&&typeof w==='object')?table(['采集系统','工单号','原支付订单','源工单状态','金额','币种','采集时间'],r.workorders.filter(w=>w&&typeof w==='object').map(w=>[E(w.sourceSystem||'未提供'),E(w.workorderNo||w.workorderId||'未提供'),E(w.orderNo||'未提供'),E(w.state||processingNames[w.processing]||'未提供'),E(money(w.amount)),E(w.currency||'—'),E(w.collectedAt?time(w.collectedAt,r):'未提供')]),'wo-reconciliation-source-table'):'')+(r.workordersTruncated?'<p>关联工单超过 100 条，当前展示部分工单证据。</p>':'')+(!evidence.length?'<p>未找到可匹配的登记来源。</p>':table(['登记 / 核对来源','原支付订单','工单号','金额','币种','来源状态','结果标记','更新时间'],evidence.map(e=>[reconciliationSource(e),E(e.orderNo||'—'),E(e.workorderNo||'—'),E(money(e.amount)),E(e.currency||'—'),E(e.status||'未填写'),E(e.outcome||'未填写'),E(e.updatedAt?time(e.updatedAt,r):'未提供')]),'wo-reconciliation-source-table'))+(r.evidenceTruncated?'<p>来源较多，当前展示部分证据；登记匹配总数仍为 '+C(r.registrationMatchCount)+' 条。</p>':'')+'</div>';
  }
  function reconciliationRows(result){
   const s=state(),rows=result.rows||[];
   const headers=['平台','原支付订单','三方','金额','币种','关联工单','工单状态','入款标记','登记来源','核对原因','提交日期','操作'];
   let html=table(headers,rows.map((r,i)=>[E(r.platform),'<span class="wo-reconciliation-order-id">'+E(r.orderNo||'缺完整原单号')+'</span>',E(r.provider||'未提供'),E(money(r.amount)),E(r.currency||'—'),C(r.workorderCount),E(reconciliationProcessing(r)),E(receiptNames[r.receiptState]||'入款标记未提供'),E((r.registrationSources||[]).map(k=>({sheet:'表格',portal:'工作台',result_sheet:'核对表'}[k]||k)).join(' / ')||'尚未登记'),E(reconciliationReasons[r.reason]||r.reason||'待核对'),E(r.submittedAt?time(r.submittedAt,r):r.submittedDate||'未提供'),'<button type="button" class="link" aria-expanded="'+(s.expanded===i)+'" onclick="workorderReconciliationExpand('+i+')">'+(s.expanded===i?'收起':'展开')+'</button>']),'wo-reconciliation-table');
   if(Number.isInteger(s.expanded)&&rows[s.expanded]){let i=-1;html=html.replace(/<tbody>([\s\S]*?)<\/tbody>/,(_,body)=>'<tbody>'+body.replace(/<tr>[\s\S]*?<\/tr>/g,tr=>++i===s.expanded?tr+'<tr class="wo-reconciliation-expanded"><td colspan="12">'+reconciliationEvidence(rows[i])+'</td></tr>':tr)+'</tbody>');}
   return html;
  }
  root.workorderReconciliationTab=key=>{if(page()!=='workorder_reconciliation'||!['missing','matched','review'].includes(key))return;const s=state();s.draft.registrationStatus=key;s.current=1;s.expanded=null;return load(true);};
  root.workorderReconciliationExpand=index=>{const s=state();if(page()!=='workorder_reconciliation'||!Number.isInteger(index)||!s.result?.rows?.[index])return;s.expanded=s.expanded===index?null:index;render();};
  function workload(result){return table(['处理日期','操作员','国家','平台','业务','工单笔数','金额','币种','待处理','处理中','已驳回','已处理','系统处理中'],(result.rows||[]).map(r=>[E(r.date||r.operationDate||'—'),E(r.operatorAccount||'未提供'),E(r.country||result.country||state().draft.country||'—'),E(r.platform),E(r.issueKind==='withdraw'?'提款':'存款'),C(r.handledCount),E(money(r.amount)),E(r.currency||result.currency||'—'),...[1,2,3,4,5].map(k=>C(r.statusCounts?.[k]))]),'wo-workload-table');}
  const portalCountFields=['createdCount','followedCount','followedCaseCount','markedPaidCaseCount'];
  const portalUnsupported={workorderId:'来源工单ID',sourceOrderNo:'来源订单号',provider:'来源三方',minAmount:'最低金额',maxAmount:'最高金额',kyc:'来源KYC连接',utrMatch:'来源UTR匹配'};
  function resetPortal(s){s.portalSerial++;s.portalResult=null;s.portalError='';s.portalBusy=false;s.portalCurrent=1;}
  function portalWorkload(s){
   const result=s.portalResult,summary=result?.summary;
   const note='<p class="wo-note">按员工在工单工作台实际保存的时间统计新增登记和有效跟进，包含手工录入。登记为成功只表示员工填写的状态，不代表已核实支付到账。案件数按所选范围去重，不累加分页或每天的数据。</p>';
   const metrics=summary?'<div class="wo-analysis-grid">'+[['新增登记',summary.createdCount],['有效跟进次数',summary.followedCount],['跟进案件数',summary.followedCaseCount],['登记为成功案件数',summary.markedPaidCaseCount]].map(([label,value])=>'<div class="wo-analysis-card"><small>'+label+'</small><strong>'+C(value)+'</strong></div>').join('')+'</div>':'';
   const body=!result?'<div class="live-status">'+(s.portalBusy?'正在读取工作台员工操作…':s.portalError?'工作台员工操作尚未读取':'选择条件后查询')+'</div>':!result.rows.length?'<div class="live-empty">当前条件下没有工作台员工操作</div>':table(['操作日期','员工','团队','平台','新增登记','有效跟进次数','跟进案件数','登记为成功案件数','最近操作时间'],result.rows.map(r=>[E(r.date),E(r.actorName||'未提供'),E(r.team),E(r.platform),...portalCountFields.map(key=>C(r[key])),E(time(r.latestOperatedAt,{timezone:'Asia/Kolkata'}))]),'wo-portal-workload-table');
   const error=s.portalError?'<div role="alert" class="live-status live-error">'+E(s.portalError)+(result?' · 保留上次工作台结果':'')+' <button class="btn" onclick="workorderWorkloadPortalRetry()">重试</button></div>':'';
   return box('工单工作台员工操作',note+metrics+error+(s.portalBusy&&result?'<div class="wo-loading" role="status">工作台员工操作读取中…</div>':'')+body+(result?pager(result.total,s.portalCurrent,s.portalSize,'workorderWorkloadPortal',s.portalBusy):''));
  }
  async function loadPortal(s=state()){
   const serial=++s.portalSerial,scope={...(s.filters||s.draft)};s.portalBusy=true;s.portalError='';if(page()==='workorder_workload')render();
   try{
    if(!isIndia(scope.country))throw Error('工单工作台员工操作目前仅接入印度');
    if(scope.issueKind==='withdraw')throw Error('工单工作台目前记录存款登记；提款操作请查看下方采集源后台操作员');
    const unsupported=Object.keys(portalUnsupported).filter(key=>scope[key]);
    if(unsupported.length)throw Error('工作台员工操作不支持 '+unsupported.map(key=>portalUnsupported[key]).join('、')+' 筛选；请清空这些条件后查询');
    if(!scope.from||!scope.to||scope.from>scope.to||Date.parse(scope.to)-Date.parse(scope.from)>92*86400000)throw Error('请选择最多93天的操作日期范围');
    checkDisplayScope(scope,scope.country);
    const filters=Object.fromEntries(['from','to','platform','operator','orderNo','workorderNo','utr'].map(key=>[key,scope[key]||'']));
    const result=await request({action:'portalOperationLogs',view:'workload',country:scope.country,filters,offset:(s.portalCurrent-1)*s.portalSize,limit:s.portalSize});
    if(serial!==s.portalSerial||syncDisplayState(s))return;
    const validCounts=value=>portalCountFields.every(key=>Number.isSafeInteger(value?.[key])&&value[key]>=0);
    if(result?.source!=='portal_events'||result.view!=='workload'||!Array.isArray(result.rows)||!Number.isSafeInteger(result.total)||result.total<0||!validCounts(result.summary)||!result.rows.every(validCounts))throw Error('工作台员工统计返回异常，请重试');
    const max=Math.max(1,Math.ceil(result.total/s.portalSize));if(s.portalCurrent>max){s.portalCurrent=max;s.portalBusy=false;return loadPortal(s);}s.portalResult=result;
   }catch(error){if(serial===s.portalSerial)s.portalError=error.message||'工作台员工操作读取失败，请重试';}
   finally{if(serial===s.portalSerial){s.portalBusy=false;if(page()==='workorder_workload')render();}}
  }
  function logs(result){return table(['操作时间','员工','平台','工单号','支付订单号','操作类型','备注','详情'],(result.rows||[]).map((r,i)=>[E(time(r.createdAt,r)),E(r.actorName||'—'),E(r.platform||'—'),E((r.workorders||[]).join(' / ')||'—'),E(r.orderNo||'—'),E(logActions[r.action]||r.action||'—'),E(r.note||'—'),'<button class="link" onclick="workorderOperationsDetail('+i+')">查看变更</button>']),'wo-log-table');}
  function coverageText(value){const c=value?.coverage||{},parts=[];if(c.missingOrderNumberCount)parts.push(C(c.missingOrderNumberCount)+' 张缺原单号，未去重');if(c.amountConflictCount)parts.push(C(c.amountConflictCount)+' 个原单金额不一致');if(c.missingAmountCount)parts.push(C(c.missingAmountCount)+' 个原单缺金额');if(c.missingTicketAmountCount)parts.push(C(c.missingTicketAmountCount)+' 张工单缺金额');return parts.join('；');}
  const analysisStyles='<style>body.live-admin .wo-original-table{max-width:100%;overflow-x:auto}body.live-admin .wo-original-table table{min-width:100%!important;table-layout:fixed;width:100%;max-width:none}body.live-admin .wo-ticket-table table{min-width:1390px;table-layout:fixed;width:100%}body.live-admin .wo-original-drawer table{min-width:920px;table-layout:fixed;width:100%}body.live-admin .wo-original-table th,body.live-admin .wo-original-table td,body.live-admin .wo-ticket-table th,body.live-admin .wo-ticket-table td,body.live-admin .wo-original-drawer th,body.live-admin .wo-original-drawer td{padding:3px 3px;font-size:9px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}body.live-admin .wo-original-drawer th:nth-child(1){width:70px}body.live-admin .wo-original-drawer th:nth-child(2){width:125px}body.live-admin .wo-original-drawer th:nth-child(3){width:140px}body.live-admin .wo-original-drawer th:nth-child(4){width:80px}body.live-admin .wo-original-drawer th:nth-child(5){width:100px}body.live-admin .wo-original-drawer th:nth-child(6){width:86px}body.live-admin .wo-original-drawer th:nth-child(7),body.live-admin .wo-original-drawer th:nth-child(8){width:78px}body.live-admin .wo-original-drawer th:nth-child(9){width:105px}body.live-admin .wo-original-drawer th:nth-child(10),body.live-admin .wo-original-drawer th:nth-child(11){width:125px}body.live-admin .wo-ticket-table th:nth-child(2){width:140px}body.live-admin .wo-ticket-table th:nth-child(3){width:190px}body.live-admin .wo-ticket-table th:nth-child(5){width:44px}body.live-admin .wo-ticket-table th:nth-child(7){width:45px}body.live-admin .wo-ticket-table th:nth-child(9),body.live-admin .wo-ticket-table th:nth-child(10){width:128px}.wo-sort-heading{display:inline-flex;align-items:center;gap:2px;padding:0;border:0;background:transparent;color:inherit;font:inherit;cursor:pointer;white-space:nowrap}.wo-sort-heading:hover{color:#3159d9}.wo-sort-heading[aria-sort="ascending"],.wo-sort-heading[aria-sort="descending"]{color:#3159d9}.wo-sort-mark{font-size:8px;opacity:.8}.wo-analysis-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin:6px 0}.wo-analysis-card{padding:6px 8px;background:#fff;border:1px solid #dbe4f7;border-radius:6px;min-width:0}.wo-analysis-card h3{font-size:10px;margin:0 0 3px;color:#586d93}.wo-analysis-values{display:flex;align-items:baseline;gap:5px;flex-wrap:wrap}.wo-analysis-values strong{font-size:16px;color:#244b99}.wo-analysis-values span{font-size:10px}.wo-analysis-card small{display:block;color:#6f80a1;font-size:9px;margin-top:3px}.wo-linkage-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin:4px 0}.wo-linkage-card{display:flex;align-items:center;gap:8px;min-width:0;padding:5px 8px;background:#fff;border:1px solid #dbe4f7;border-radius:6px;font-size:10px}.wo-linkage-card b{color:#586d93;white-space:nowrap}.wo-linkage-card span{color:#244b99;white-space:nowrap}.wo-original-table td{white-space:nowrap;max-width:280px;overflow:hidden;text-overflow:ellipsis}.wo-compact-utr{display:inline-block;max-width:180px;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:inherit;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:middle;cursor:pointer}.wo-original-table td .link{max-width:100%;overflow:hidden;text-overflow:ellipsis;vertical-align:middle}.wo-original-table td[title]{cursor:help}body.live-admin .wo-original-table :is(th,td):is(:nth-child(2),:nth-child(8)){text-align:left}.wo-other-status{white-space:normal;line-height:1.5}.wo-provider-analysis{margin:8px 0;border:1px solid #dbe4f7;border-radius:6px;background:#fff;overflow:hidden}.wo-provider-analysis summary{padding:9px 10px;cursor:pointer;font-weight:600;color:#314f80}.wo-provider-analysis summary small{font-size:10px;font-weight:400;color:#7083a2;margin-left:12px}.wo-provider-table{overflow:auto}.wo-provider-table table{width:100%;border-collapse:collapse}.wo-provider-table th,.wo-provider-table td{padding:7px 9px!important;font-size:10px!important;font-variant-numeric:tabular-nums}.wo-provider-table th{white-space:nowrap}.wo-provider-basis{margin:5px 0;color:#72829d}.wo-coverage-note{margin:3px 0;color:#6f80a1}@media(max-width:900px){.wo-analysis-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.wo-linkage-grid{grid-template-columns:1fr}}</style>'
  function analysisView(s){
   const currentOnly=!s.analysis&&currentOnlyProof(s,s.currentOnly)?s.currentOnly:null,period=currentOnly&&periodProof(s,s.previousPeriod)?s.previousPeriod:null,a=s.analysis||(currentOnly?{...currentOnly.meta,current:currentOnly.current,previous:period?.current,comparison:period?.current?{label:period.range.label,startDate:period.range.from,endDate:period.range.to}:null}:null);if(!a)return analysisStyles+'<div class="wo-note" role="status">'+(s.analysisBusy?'正在统计已采集工单及原支付订单…':s.analysisError?'统计读取失败：'+E(s.analysisError)+' <button type="button" class="link" onclick="workorderOperationsSummaryRetry()">重试统计</button>':'')+'</div>';
   const value=a.current||{},previous=a.previous,comparison=a.comparison,filters=s.filters||{},known=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));
   const display=(key,v)=>!known(v)?'—':key.endsWith('Amount')?compactMoney(v):C(v);
   const comparable=(key,metric)=>{const c=metric?.coverage||{};if(!known(metric?.[key]))return false;if(!key.startsWith('unique'))return true;if(c.missingOrderNumberCount)return false;return !key.endsWith('Amount')||!(c.amountConflictCount||c.missingAmountCount);};
   const partialBadge=key=>{const c=value.coverage||{},reasons=[];if(!key.startsWith('unique')||!known(value[key]))return '';if(Number(c.missingOrderNumberCount)>0)reasons.push(C(c.missingOrderNumberCount)+' 张工单缺原单号，未计入去重');if(key.endsWith('Amount')){if(Number(c.amountConflictCount)>0)reasons.push(C(c.amountConflictCount)+' 个原单金额不一致');if(Number(c.missingAmountCount)>0)reasons.push(C(c.missingAmountCount)+' 个原单缺金额');}return reasons.length?'<em class="wo-stat-partial" data-coverage-for="'+key+'" title="'+E(reasons.join('；'))+'">部分</em>':'';};
   const compareLabel=(comparison?.label||(currentOnly?'前期（未完成）':'前期'))+(currentOnly&&previous&&previous.coverage?.status!=='complete'?'（部分）':'');
   const linkageShare=(key,metric)=>known(metric?.ticketCount)&&Number(metric.ticketCount)>0&&known(metric[key])&&Number(metric[key])>=0&&Number(metric[key])<=Number(metric.ticketCount)?Number(metric[key])/Number(metric.ticketCount)*100:null;
   const showShare=percent=>percent===null?'—':percent.toFixed(2)+'%';
   const shareChange=key=>{const now=linkageShare(key,value),before=linkageShare(key,previous);if(currentOnly)return period?'—':'前期占比尚未完成';if(!comparison)return '无日期对比';if(now===null||before===null)return '占比增减 —';const delta=now-before,rounded=Number(delta.toFixed(2));return '占比增减 '+(rounded>0?'+':'')+rounded.toFixed(2)+' 个百分点';};
   const change=key=>{
    const d=a.changes?.[key];if(currentOnly)return period?'—':'前期统计尚未完成';if(!comparison)return '完整编号历史查询，不作日期对比';
    if(!comparable(key,value)||!comparable(key,previous))return '未提供可比值或覆盖不完整';
    if(!d||!known(d.delta))return '未返回增减值';
    const delta=Number(d.delta),style=delta>0?'positive':delta<0?'negative':'neutral',percent=Number(previous[key])===0?'前期为 0，增幅不适用':known(d.percent)?(Number(d.percent)>0?'+':'')+d.percent+'%':'增幅未提供';
    return '增减 <b class="wo-delta-'+style+'">'+(delta>0?'+':'')+E(display(key,d.delta))+'</b>（'+E(percent)+'）';
   };
   const groups=[{title:'已采集原始工单（不去重）',basis:'同一原单的多张工单分别计数',cards:[['总工单','ticketCount','ticketAmount','total'],['已处理工单','processedTicketCount','processedTicketAmount','processed'],['未处理 / 驳回工单','unprocessedTicketCount','unprocessedTicketAmount','unprocessed']]},{title:'已采集原支付订单（去重）',basis:'按平台、业务及完整原单号计一次',cards:[['原支付订单总数','uniqueOrderCount','uniqueOrderAmount','total'],['已有已处理记录','uniqueProcessedCount','uniqueProcessedAmount','processed'],['尚无已处理记录','uniqueUnprocessedCount','uniqueUnprocessedAmount','unprocessed']]}];
   const meanings={processedTicketCount:'已采集工单状态为 4；不代表支付订单到账',unprocessedTicketCount:'已采集工单状态为 1、2、3、5 或未知，包含已驳回；采集器跳过的待处理工单不计入',uniqueProcessedCount:'当前筛选范围内，该原单至少有一张状态为 4 的已采集工单；不代表支付订单到账',uniqueUnprocessedCount:'当前筛选范围内，该原单没有状态为 4 的已采集工单，包含已驳回，不等同于仍待处理'};
   const groupHtml=groups.map(group=>'<section class="wo-analysis-group"><header><strong>'+group.title+'</strong><span>'+group.basis+'</span></header><div class="wo-analysis-grid wo-analysis-counts">'+group.cards.map(([label,count,amount,tone])=>'<section class="wo-analysis-card wo-analysis-'+tone+'" data-stat="'+count+'"><h3'+(meanings[count]?' title="'+E(meanings[count])+'"':'')+'>'+label+'</h3><div class="wo-analysis-values"><strong>'+E(display(count,value[count]))+'</strong>'+partialBadge(count)+'<span>笔 · '+E(display(amount,value[amount]))+' '+E(a.currency||'')+partialBadge(amount)+'</span></div><div class="wo-analysis-comparison"><small>'+E(compareLabel)+'：'+E(display(count,previous?.[count]))+' 笔 · '+E(display(amount,previous?.[amount]))+' '+E(a.currency||'')+'</small><small>笔数'+change(count)+'</small><small>金额'+change(amount)+'</small></div></section>').join('')+'</div></section>').join('');
   const linkage=isIndia(filters.country||s.draft.country)?[['KYC连接','kycYesCount','kycNoCount','kycUnknownCount'],['UTR匹配','utrYesCount','utrNoCount','utrUnknownCount']]:[];
   const linkageHtml=linkage.length?'<div class="wo-linkage-grid">'+linkage.map(([label,...keys])=>'<section class="wo-linkage-summary"><header><strong>'+label+'</strong><span>占已采集原始工单 '+E(display('ticketCount',value.ticketCount))+' 笔 · 含未提供</span></header><div class="wo-linkage-values">'+keys.map((key,i)=>'<div data-stat="'+key+'"><span'+(i===2?' title="源字段未提供或无法识别，单独统计，不计为否"':'')+'>'+['是','否','未提供'][i]+'</span><strong>'+E(display(key,value[key]))+'</strong><b class="wo-linkage-share" data-share-for="'+key+'">'+showShare(linkageShare(key,value))+'</b><small>'+E(compareLabel)+' '+E(display(key,previous?.[key]))+' 笔 · 占比 '+showShare(linkageShare(key,previous))+'</small><small>'+change(key)+'</small><small data-share-change-for="'+key+'">'+E(shareChange(key))+'</small></div>').join('')+'</div></section>').join('')+'</div>':'';
   const from=a.startDate||filters.from,to=a.endDate||filters.to,basis=filters.dateBasis==='operation'?'处理日期':'提交日期',scope=[filters.country,filters.team||'全部团队',filters.platform||'全部平台',filters.issueKind?({deposit:'存款',withdraw:'提款'}[filters.issueKind]||filters.issueKind):'全部业务',filters.statusCode?statusNames[filters.statusCode]||'未知状态':'全部状态',from&&to?basis+' '+from+' 至 '+to:'完整编号历史范围'].filter(Boolean).join(' · '),periodLabel=comparison?'对比 '+compareLabel+'：'+(comparison.startDate||'未提供')+' 至 '+(comparison.endDate||'未提供'):currentOnly?'仅当期已返回；前期、增减和三方分布尚未完成':'完整编号历史查询，不作日期对比';
   return analysisStyles+(currentOnly&&period?.current&&coverageText(previous)?'<p class="wo-note" data-workorder-prior-coverage>前期覆盖：'+E(coverageText(previous))+'</p>':'')+(currentOnly?'<div class="wo-note" data-workorder-current-only role="status">当期已更新</div>':'')+'<div class="wo-analysis-scope"><strong>已查询：'+E(scope)+'</strong><span>'+E(periodLabel)+'</span><small>本区仅统计已采集明细。源后台待处理（状态 1）当前被采集器跳过，不计入本区；未显示不代表没有待处理工单。</small>'+(coverageText(value)?'<small class="wo-coverage-note">数据覆盖：'+E(coverageText(value))+'。去重指标标注“部分”时，仅展示可识别原单的已知小计。</small>':'')+'</div><div class="wo-analysis-groups">'+groupHtml+'</div>'+linkageHtml+'<p class="wo-note wo-analysis-basis">已处理 = 工单状态 4；未处理 / 驳回 = 状态 1、2、3、5 或未知。去重“尚无已处理记录”指当前筛选范围内该原单没有状态 4 的工单，包含已驳回，不等同于仍待处理；已处理也不代表原支付订单到账。</p>'+(period?.busy?'<p class="wo-note" role="status">前期读取中…</p>':period?.error?'<p class="live-error">'+E(period.error)+' <button type="button" onclick="workorderOperationsPreviousRetry()">重试前期</button></p>':'')+(currentOnly?'<small class="wo-note">读取：当期 '+E(time(currentOnly.readAt,currentOnly.meta))+(period?.readAt?' · 前期 '+E(time(period.readAt,currentOnly.meta)):'')+'</small>':'')+(s.analysisBusy?'<p class="wo-note">统计刷新中…</p>':'')+(s.analysisError?'<p class="live-error">'+E(s.analysisError)+' <button type="button" onclick="workorderOperationsSummaryRetry()">重试统计</button></p>':'');
  }
  async function loadAnalysis(s,query,key,force=false){
   const cache=JSON.stringify({country:query.country,filters:query.filters});if(!force&&s.analysisKey===cache&&(s.analysis||s.analysisBusy||s.analysisError))return;
   s.analysisController?.abort();const controller=typeof root.AbortController==='function'?new root.AbortController():null;s.analysisController=controller;const currentOnly=s.currentOnly,serial=++s.analysisSerial,current=()=>s.analysisSerial===serial&&page()===key&&!syncDisplayState(s)&&(!currentOnly||currentOnlyProof(s,currentOnly));s.analysisKey=cache;s.analysis=null;s.analysisBusy=true;s.analysisError='';if(page()===key)render();
   try{checkDisplayScope(query.filters,query.country,true);const data=await request({action:'workorderRecords',view:'records',operation:'summary',country:query.country,filters:query.filters},{signal:controller?.signal});if(!current()||controller?.signal.aborted)return;if(!data.current)throw Error('统计数据暂不可用');if(currentOnly&&(!currentResponseMatches(data,query,'summary')||['country','countryCode','currency','timezone'].some(key=>data[key]!==currentOnly.meta[key])))throw Error('统计响应范围不一致，请重试统计');s.analysis=data;s.currentOnly=null;}
   catch(error){if(current()){if(denied(error)){s.currentOnly=null;cancelPeriods(s);}s.analysisError=error.message||'请稍后重试';}}
   finally{if(current()){s.analysisBusy=false;s.analysisController=null;if(page()===key)render();}}
  }
  const binarySummary=(counts,yesLabel='是',noLabel='否')=>{const values=counts||{},yes=Number(values.yes||0),no=Number(values.no||0);return yes&&no?yesLabel+' / '+noLabel:yes?yesLabel:no?noLabel:'—';};
  const kycSummary=counts=>binarySummary(counts);
  const utrMatchSummary=row=>binarySummary(row?.utrCounts);
  const utrValues=row=>[...(row?.utrValues?.length?row.utrValues:row?.utr?[row.utr]:[])].map(v=>String(v||'').trim()).filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i);
  const compactUtr=(row,index)=>{const full=utrValues(row).join(' / ')||'—';if(full==='—')return full;return '<button type="button" class="wo-compact-utr" title="'+E(full)+'" aria-label="UTR：'+E(full)+'" onclick="workorderOperationsUtrs('+index+')">'+E(full)+'</button>';};
  root.workorderOperationsUtrs=index=>{const r=state().orderDisplayRows?.[index];if(!r)return;openDrawer('UTR · '+r.orderNo,'<p>'+E(r.platform)+' · '+E(r.orderNo)+'</p>'+utrValues(r).map(value=>'<p style="overflow-wrap:anywhere">'+E(value)+'</p>').join(''));};
  const otherStatusCount=r=>Math.max(0,Number(r.ticketCount||0)-Number(r.processedTicketCount||0)-Number(r.rejectedTicketCount||0));
  function otherStatusText(r){const counts=r.statusCounts||{},parts=[];let known=0;for(const key of ['1','2','5']){const n=Number(counts[key]||0);known+=n;if(n)parts.push(statusNames[key]+' '+C(n));}const unknown=Math.max(Number(counts.unknown||0),otherStatusCount(r)-known);if(unknown)parts.push('状态未提供 '+C(unknown));return parts.join(' / ')||'—';}
  function providerAnalysis(s){
   const a=s.analysis;if(!Array.isArray(a?.byProvider))return currentOnlyProof(s,s.currentOnly)&&periodProof(s,s.previousPeriod)?'<details class="wo-provider-analysis"><summary>三方工单分布</summary><button type="button" '+(s.analysisBusy||s.previousPeriod?.busy?'disabled ':'')+'onclick="workorderOperationsSummaryRetry()">读取三方分析</button></details>':'';
   const india=isIndia(s.filters?.country||s.draft.country),sort=s.providerSort||{key:'ticketCount',ascending:false};
   const number=v=>v===null||v===undefined?null:Number(v),share=(v,total)=>v===null||v===undefined||!total?'—':(Number(v)/total*100).toFixed(2)+'%';
   const heading=(label,key)=>'<button type="button" class="wo-sort-heading" onclick="workorderProviderSort(\''+key+'\')">'+label+'<span class="wo-sort-mark">'+(sort.key===key?(sort.ascending?'↑':'↓'):'↕')+'</span></button>';
   return ['deposit','withdraw'].map(kind=>{
    const rows=a.byProvider.filter(r=>r.issueKind===kind);if(!rows.length)return '';
    const rawTotal=rows.reduce((n,r)=>n+Number(r.ticketCount||0),0),uniqueTotal=rows.reduce((n,r)=>n+Number(r.uniqueOrderCount||0),0),missingOriginal=rows.reduce((n,r)=>n+Number(r.coverage?.missingOrderNumberCount||0),0),unknownUnique=rawTotal>0&&uniqueTotal===0&&missingOriginal>0;
    rows.sort((a,b)=>{const x=sort.key==='provider'?a.provider:number(a[sort.key]),y=sort.key==='provider'?b.provider:number(b[sort.key]);return x===y?String(a.provider).localeCompare(String(b.provider)):x===null?1:y===null?-1:(x>y?1:-1)*(sort.ascending?1:-1)});
    const columns=[['统一三方','provider'],['原始笔数','ticketCount'],['原始金额','ticketAmount'],['原始占比',null],['去重笔数','uniqueOrderCount'],['去重金额','uniqueOrderAmount'],['去重占比',null],['原始已处理','processedTicketCount'],['原始已驳回','rejectedTicketCount'],['其他状态',null],...(india?[['KYC连接',null],['UTR匹配',null]]:[])];
    const linkage=c=>'是 '+(c?.yes==null?'—':C(c.yes))+' / 否 '+(c?.no==null?'—':C(c.no))+' / 未知 '+(c?.unknown==null?'—':C(c.unknown));
    const body=rows.map(r=>{const unavailable=Number(r.ticketCount)>0&&Number(r.uniqueOrderCount)===0&&Number(r.coverage?.missingOrderNumberCount)>0;return ['<span title="'+E(coverageText(r)||r.provider)+'">'+E(r.provider)+'</span>',C(r.ticketCount),E(compactMoney(r.ticketAmount)),share(r.ticketCount,rawTotal),r.uniqueOrderCount==null||unavailable?'—':C(r.uniqueOrderCount),unavailable?'—':E(compactMoney(r.uniqueOrderAmount)),unavailable?'—':share(r.uniqueOrderCount,uniqueTotal),C(r.processedTicketCount),C(r.rejectedTicketCount),E(otherStatusText(r)),...(india?[E(linkage(r.kycCounts)),E(linkage(r.utrCounts))]:[])]});
    return '<details class="wo-provider-analysis" open><summary>'+ (kind==='deposit'?'存款':'取款')+' · 三方工单分布 <small>原始 '+C(rawTotal)+' 笔 / '+(unknownUnique?C(missingOriginal)+' 条缺原单号，去重暂不可计算':'去重 '+C(uniqueTotal)+' 笔')+'</small></summary>'+table(columns.map(([label,key])=>key?heading(label,key):label),body,'wo-provider-table')+'</details>';
   }).join('')+'<p class="wo-note wo-provider-basis">原始为采集工单；去重按平台、业务及完整原单号计一次。占比按各业务笔数计算；已处理不代表到账。三方归属冲突单列，缺原单号不计入去重。</p>';
  }
  root.workorderProviderSort=key=>{if(!['provider','ticketCount','ticketAmount','uniqueOrderCount','uniqueOrderAmount','processedTicketCount','rejectedTicketCount'].includes(key))return;const s=state();s.providerSort={key,ascending:s.providerSort?.key===key?!s.providerSort.ascending:key==='provider'};render();};
  const orderSortKeys=new Set(['platform','orderNo','amount','ticketCount','processedTicketCount','rejectedTicketCount','otherStatus','providers','kycYes','utr','utrYes','latestSubmittedAt','latestOperatedAt']);
  const sortText=v=>String(v??'').toLocaleLowerCase('zh-CN');
  const sortNumber=v=>v===null||v===undefined||v===''?null:Number(v);
  function orderSortValue(r,key){switch(key){case'platform':return sortText(r.platform);case'orderNo':return sortText(r.orderNo);case'amount':return sortNumber(r.amount);case'ticketCount':return sortNumber(r.ticketCount);case'processedTicketCount':return sortNumber(r.processedTicketCount);case'rejectedTicketCount':return sortNumber(r.rejectedTicketCount);case'otherStatus':return otherStatusCount(r);case'providers':return sortText((r.providers||[]).join(' / '));case'kycYes':return sortNumber(r.kycCounts?.yes);case'utr':return sortText(utrValues(r).join(' / '));case'utrYes':return sortNumber(r.utrCounts?.yes);case'latestSubmittedAt':return Date.parse(r.latestSubmittedAt||'')||null;case'latestOperatedAt':return Date.parse(r.latestOperatedAt||'')||null;default:return null;}}
  function sortOrders(rows,s){const key=s.orderSort?.key||'latestSubmittedAt',direction=s.orderSort?.direction==='asc'?1:-1;return rows.map((r,i)=>({r,i})).sort((a,b)=>{const av=orderSortValue(a.r,key),bv=orderSortValue(b.r,key);if(av===bv)return a.i-b.i;if(av===null)return 1;if(bv===null)return -1;return (av>bv?1:-1)*direction;});}
  function sortHeading(label,key,s){const active=s.orderSort?.key===key,dir=active?s.orderSort.direction:null;return '<button type="button" class="wo-sort-heading" aria-sort="'+(dir==='asc'?'ascending':dir==='desc'?'descending':'none')+'" aria-label="按'+E(label)+'排序" onclick="workorderOperationsSort(\''+key+'\')">'+E(label)+'<span class="wo-sort-mark">'+(active?(dir==='asc'?'↑':'↓'):'↕')+'</span></button>';}
  function orders(result){
   const s=state(),india=isIndia(s.filters?.country||s.draft.country),sorted=sortOrders(result.rows||[],s);s.orderDisplayRows=sorted.map(x=>x.r);
   const columns=[['平台','platform',76],['原支付订单号','orderNo',226],['原单金额','amount',80],['关联工单','ticketCount',56],['已处理','processedTicketCount',52],['已驳回','rejectedTicketCount',52],['其他状态','otherStatus',126],['三方','providers',120],...(india?[['KYC连接','kycYes',62],['UTR','utr',140],['UTR匹配','utrYes',62]]:[]),['最后提交时间','latestSubmittedAt',140],['最后处理时间','latestOperatedAt',140],['操作',null,64]];
   const headers=columns.map(([label,key])=>key?sortHeading(label,key,s):E(label)),width=columns.reduce((n,c)=>n+c[2],0);
   const rows=sorted.map(({r},i)=>[E(r.platform),'<button type="button" class="link" title="'+E(r.orderNo)+'" onclick="workorderOperationsOriginal('+i+')">'+E(r.orderNo)+'</button>',E(compactMoney(r.amount))+(r.amountStatus==='conflict'?' · 金额不一致':r.amountStatus==='missing'?' · 未提供':''),C(r.ticketCount),C(r.processedTicketCount),C(r.rejectedTicketCount),'<span class="wo-other-status" title="'+E(otherStatusText(r))+'">'+E(otherStatusText(r))+'</span>',E((r.providers||[]).join(' / ')||'—'),...(india?[E(kycSummary(r.kycCounts)),compactUtr(r,i),E(utrMatchSummary(r))]:[]),E(time(r.latestSubmittedAt,r)),E(time(r.latestOperatedAt,r)),'<button type="button" class="link" onclick="workorderOperationsOriginal('+i+')">关联工单</button>']);
   return table(headers,rows,'wo-records-table wo-original-table').replace('<table>','<table style="width:max(100%,'+width+'px)"><colgroup>'+columns.map(c=>'<col style="width:'+((c[2]/width)*100).toFixed(3)+'%">').join('')+'</colgroup>');
  }
  let originalDrawer=null,originalSerial=0;
  const previousClose=root.closeDrawer;
  if(typeof previousClose==='function')root.closeDrawer=function(...args){originalSerial++;originalDrawer=null;return previousClose.apply(this,args);};
  const operatorValue=r=>r.operatorAccount||r.lastUpdatedBy||'未提供';
  const operationTimeValue=r=>r.operatedAt?time(r.operatedAt,r):r.sourceUpdatedAt?time(r.sourceUpdatedAt,r)+'（来源更新时间）':'未提供';
  function originalView(d){const result=d.result,india=isIndia(d.country);return (d.error?'<div class="live-error">'+E(d.error)+' <button type="button" onclick="workorderOriginalRetry()">重试</button></div>':'')+(d.busy?'<p role="status">正在读取关联工单…</p>':'')+(result?table(['来源平台','工单号','工单ID','金额','三方','工单状态',...(india?['KYC连接','UTR','UTR匹配']:[]),'操作人','提交时间','处理时间'],(result.rows||[]).map(r=>[E(r.sourcePlatform||r.platform),E(r.workorderNo||'未提供'),E(r.workorderId||'未提供'),E(money(r.amount)),E(r.provider||'未提供'),E(statusNames[r.statusCode]||'未提供'),...(india?[E(kycValue(r)),E(r.utr||'—'),E(r.utrMatched===true?'是':r.utrMatched===false?'否':'—')]:[]),E(operatorValue(r)),E(time(r.submittedAt,r)),E(operationTimeValue(r))]),'wo-records-table wo-original-drawer')+pager(Number(result.total||0),d.current,d.size,'workorderOriginal',d.busy):'');}
  async function originalLoad(){const d=originalDrawer;if(!d)return;const serial=++originalSerial;d.busy=true;d.error='';openDrawer('原支付订单 · 关联工单',originalView(d));try{const result=await request({action:'workorderRecords',view:'orders',operation:'orderDetail',country:d.country,filters:{...d.identity},offset:(d.current-1)*d.size,limit:d.size});if(serial!==originalSerial||page()!==d.page)return;d.result=result;const max=Math.max(1,Math.ceil(Number(result.total||0)/d.size));if(d.current>max){d.current=max;return originalLoad();}}catch(error){if(serial===originalSerial)d.error=error.message||'读取失败，请重试';}finally{if(serial===originalSerial&&page()===d.page){d.busy=false;openDrawer('原支付订单 · 关联工单',originalView(d));}}}
  root.workorderOperationsOriginal=index=>{const s=state(),r=s.orderDisplayRows?.[index]||s.result?.rows?.[index];if(!r?.orderNo||!['deposit','withdraw'].includes(r.issueKind))return;originalDrawer={identity:{platform:r.platform,issueKind:r.issueKind,orderNo:r.orderNo.trim()},country:s.filters?.country||s.draft.country,page:page(),current:1,size:20,result:null,busy:false,error:''};return originalLoad();};
  root.workorderOriginalPage=value=>{const d=originalDrawer;if(!d||d.busy||!Number.isInteger(value))return;d.current=Math.max(1,Math.min(Math.max(1,Math.ceil(Number(d.result?.total||0)/d.size)),value));return originalLoad();};
  root.workorderOriginalSize=value=>{if(!originalDrawer||![20,50,100].includes(Number(value)))return;originalDrawer.size=Number(value);originalDrawer.current=1;return originalLoad();};
  root.workorderOriginalJump=value=>{if(/^\d+$/.test(String(value)))return root.workorderOriginalPage(Number(value));};
  root.workorderOriginalRetry=originalLoad;
  root.workorderOperationsPreviousRetry=()=>{const s=state();if(s.analysisBusy||s.previousPeriod?.busy)return;const filters={...s.filters},country=filters.country;delete filters.country;delete filters.successBasis;return loadPrevious(s,{country,filters},page(),true);};
  root.workorderOperationsSummaryRetry=()=>{const s=state();if(s.previousPeriod?.busy)return;const filters={...(s.filters||s.draft)},country=filters.country;delete filters.country;delete filters.successBasis;return loadAnalysis(s,{country,filters},page(),true);};
  root.workorderOperationsSort=key=>{if(page()!=='workorders'||state().mode!=='orders'||!orderSortKeys.has(key))return;const s=state();s.orderSort=s.orderSort?.key===key?{key,direction:s.orderSort.direction==='asc'?'desc':'asc'}:{key,direction:'desc'};s.orderDisplayRows=[];render();};
  function view(){
   const s=state(),kind=viewFor(page());if(page()==='workorders'&&s.mode==='daily')return tabs()+ctx.renderDaily();
   return tabs()+filters()+'<div class="wo-operations-results">'+resultsView(s,kind)+'</div>';
  }
  function refreshResultsPreservingFilters(s){
   // An input event must not replace the active form or disturb its caret.
   // Cancellation still clears stale results and unlocks the existing query button.
   const results=root.document?.querySelector('.wo-operations-results');
   if(results)results.innerHTML=resultsView(s,viewFor(page()));
   const button=root.document?.querySelector('.wo-operations-filter button[onclick="workorderOperationsLoad(true)"]');
   if(button)button.disabled=false;
  }
  function resultsView(s,kind){
   if(kind==='records'&&s.mode==='depositTickets')return depositContent(s);
   const result=s.result,body=!result?'<div class="live-status">'+(s.busy?'正在读取…':s.error?'尚未读取记录':'选择条件后查询')+'</div>':result.batch?.failures?.length&&!result.batch.successfulPlatforms?'<div class="live-status live-error">所选平台均未读取成功；订单笔数和金额未知，请重新查询。</div>':result.batch?.pageFailures?.length&&!result.rows?.length?'<div class="live-status live-error">当前页读取失败，不能判断本页订单；请重新查询。上方汇总为此前已读取的平台结果。</div>':result.batch?.failures?.length&&!result.rows?.length?'<div class="live-status">已读取平台未发现当前分类订单；其余平台尚未读取，不能判断全部平台。</div>':result.sourceStatus==='not_connected'?'<div class="live-status">采集工单尚未接入</div>':!result.rows?.length?'<div class="live-empty">'+(kind==='logs'?'当前条件下没有操作记录':kind==='missing'&&result.version===2?'当前条件下没有'+({missing:'未登记未成功订单',matched:'已登记未成功订单',review:'状态待核对订单'}[s.filters?.registrationStatus]||'待跟进订单'):'当前条件下没有采集记录')+'</div>':kind==='workload'?workload(result):kind==='logs'?logs(result):kind==='missing'&&result.version===2?reconciliationRows(result):s.mode==='orders'?orders(result):records(result);
   const note=kind==='missing'?(isReconciliation(s)?'按提交日期读取已采集存款工单，与表格及工作台登记对比。相同平台、完整原支付订单只展示一次。'+((s.filters?.successBasis||s.draft.successBasis||'processed')==='processed'?'已处理（状态4）按成功排除；原单归属不清或同笔工单状态矛盾的保留核对。':'按本订单明确入款标记排除；状态冲突保留核对。'):'只核对来源已驳回工单（状态3）是否登记；相同国家、平台下按完整工单号或支付订单号匹配。'):kind==='workload'?'按来源最后处理时间、操作员和工单去重统计；不代表员工完整操作事件流水。':kind==='logs'?'这里展示员工在工单前端产生的真实操作记录。':'采集工单只读保留；“已处理”不代表支付订单已到账。';
   const showNote=kind!=='records'||s.mode!=='orders';
   return (kind==='missing'&&isReconciliation(s)?reconciliationBatchStatus(s)+reconciliationSummary(s):'')+(kind==='workload'?portalWorkload(s):'')+(kind==='records'?analysisView(s):'')+(showNote?'<p class="wo-note">'+note+(result?.summary?.unknownOperationCount&&!(kind==='missing'&&isReconciliation(s))&&(kind!=='records'||s.filters?.dateBasis==='operation')?' 当前授权范围内另有 '+C(result.summary.unknownOperationCount)+' 条操作时间未确认，未计入所选日期统计。':'')+'</p>':'')+(s.error?'<div role="alert" class="live-status live-error">'+E(s.error)+' <button class="btn" onclick="workorderOperationsLoad()">重试</button></div>':'')+(s.busy&&!s.batchProgress?'<div class="wo-loading" role="status">读取中…</div>':'')+box(kind==='workload'?'采集源后台操作员':kind==='logs'?'前端操作日志':kind==='missing'?'漏登核对明细':s.mode==='orders'?'原支付订单（按平台、完整原单号去重）':'逐笔采集工单',body+(result&&!(result.batch?.failures?.length&&!result.batch.successfulPlatforms)?pager(Number(result.total||0),s.current,s.size,'workorderOperations',s.busy,result.batch?.failures?.length?'已读取':'共'):''))+(kind==='records'?providerAnalysis(s):'');
  }
  function stopListRead(s){
   s.listController?.abort();
   s.listController=null;
   s.listKey='';
   s.listPending=null;
  }
  async function load(reset=false){
   if(!L.catalogReady)return;const s=state(),key=page(),kind=viewFor(key);if(!kind)return;if(depositActive())return deposit?.load(reset);if(key==='workorders'&&s.mode==='daily'){if(ctx.onQuery?.()===false)return;return ctx.loadDaily();}
   const listKey=encodeScope([key,s.mode,reset?s.draft:s.filters||s.draft,reset?1:s.current,s.size,root.hensemDataScope,root.hensemRoleAccess]);
   if(s.busy&&s.listKey===listKey)return s.listPending;
   stopListRead(s);
   const controller=typeof root.AbortController==='function'?new root.AbortController():null;
   s.listKey=listKey;s.listController=controller;
   if(reset){if(reconciliationBatch&&kind==='missing'){reconciliationBatch.clear();s.result=null;}s.batchProgress=null;s.current=1;s.filters={...s.draft};cancelPeriods(s);s.currentOnly=null;s.analysisSerial++;s.analysisKey='';s.analysis=null;s.analysisError='';s.analysisBusy=false;if(kind==='workload')resetPortal(s);}if(!s.filters)s.filters={...s.draft};
   const serial=++s.serial;let portalPending=Promise.resolve();s.batchProgress=null;s.result=null;s.orderDisplayRows=[];s.expanded=null;s.busy=true;s.error='';render();
   const run=(async()=>{try{
    let filters={...s.filters};const country=filters.country;delete filters.country;if(!filters.successBasis)delete filters.successBasis;if(kind==='logs')filters=Object.fromEntries(['from','to','platform','operator','action','orderNo','workorderNo','utr'].map(k=>[k,filters[k]||'']));if(!country||country==='all'||root.HensemLiveReportData?.countrySelectable?.(country)===false)throw Error('请选择具体国家后查询。');
    if((!!filters.from)!=(!!filters.to))throw Error('请同时填写开始和结束日期');if(filters.from&&(filters.from>filters.to||Date.parse(filters.to)-Date.parse(filters.from)>92*86400000))throw Error('日期范围最多93天');
    if(kind!=='records'){if(kind==='missing'&&isIndia(country)&&filters.issueKind!=='withdraw'){filters.dateBasis='submission';filters.successBasis=filters.successBasis||'processed';filters.issueKind='deposit';}else{delete filters.successBasis;if(kind!=='logs')filters.dateBasis='operation';}if(!filters.from||!filters.to)throw Error(kind==='missing'&&filters.dateBasis==='submission'?'请选择提交日期范围':'请选择处理日期范围');}else delete filters.successBasis;
    checkDisplayScope(filters,country,kind==='records');
    const query=kind==='logs'?{action:'portalOperationLogs',country,filters,offset:(s.current-1)*s.size,limit:s.size}:{action:'workorderRecords',view:kind==='records'&&s.mode==='orders'?'orders':kind,operation:'list',country,filters,offset:(s.current-1)*s.size,limit:s.size};
    const useBatch=kind==='missing'&&isIndia(country)&&filters.issueKind==='deposit'&&filters.dateBasis==='submission'&&(!filters.platform||filters.platform==='all');
    if(useBatch&&root.HENSEM_PRODUCTION&&!reconciliationBatch)throw Error('分平台工单读取组件未加载，请刷新页面');
    if(ctx.onQuery?.()===false)return;
    const currentContext={stamp:currentOnlyStamp(),draft:encodeScope(s.draft),filters:encodeScope(s.filters)};
    const pending=useBatch&&reconciliationBatch?reconciliationBatch.load(query,{refresh:reset,onProgress:value=>{if(serial===s.serial&&page()===key){s.batchProgress=value;render();}},isCurrent:()=>serial===s.serial&&page()===key}):request(query,controller?{signal:controller.signal}:undefined);if(kind==='workload'&&(reset||!s.portalResult&&!s.portalError))portalPending=loadPortal(s);
    const result=await pending;if(serial!==s.serial||page()!==key||syncDisplayState(s))return;const max=Math.max(1,Math.ceil(Number(result.total||0)/s.size));if(s.current>max){s.current=max;s.busy=false;return load();}s.result=result;s.expanded=null;rememberCurrentOnly(s,query,result,key,serial,currentContext);if(kind==='records'){s.busy=false;render();await loadPrevious(s,query,key);}
   }catch(error){if(serial===s.serial)s.error=error.message||'记录读取失败，请重试';}finally{if(serial===s.serial){s.busy=false;if(page()===key)render();}await portalPending;if(serial===s.serial){s.listPending=null;s.listController=null;s.listKey='';}}})();
   s.listPending=run;return run;
  }
  root.workorderWorkloadPortalRetry=()=>page()==='workorder_workload'?loadPortal():undefined;
  root.workorderWorkloadPortalPage=value=>{const s=state();if(page()!=='workorder_workload'||s.portalBusy||!s.portalResult||!Number.isInteger(value))return;s.portalCurrent=Math.max(1,Math.min(Math.max(1,Math.ceil(s.portalResult.total/s.portalSize)),value));return loadPortal(s);};
  root.workorderWorkloadPortalSize=value=>{if(page()!=='workorder_workload'||![20,50,100].includes(Number(value)))return;const s=state();s.portalSize=Number(value);s.portalCurrent=1;if(s.portalResult)return loadPortal(s);render();};
  root.workorderWorkloadPortalJump=value=>{if(/^\d+$/.test(String(value)))return root.workorderWorkloadPortalPage(Number(value));};
  root.workorderOperationsSet=function(key,value,repaint=true){const s=state();let refreshResults=false;if(![...keys,'country','registrationStatus','action',...(page()==='workorders'?['team']:[]),...(depositActive()?['source']:[])].includes(key))return;const next=String(value).slice(0,200);if(key==='source'&&next&&!depositSources.some(([value])=>value===next))return;if(key==='successBasis'&&(!isReconciliation(s)||!['receipt','processed'].includes(next)))return;if(key==='team'&&next&&!authorizedTeams().includes(next))return;if(s.draft[key]!==next)ctx.onDraft?.();if(!depositActive()&&s.busy&&s.draft[key]!==next){
    stopListRead(s);cancelPeriods(s);resetPortal(s);s.serial++;s.analysisSerial++;
    Object.assign(s,{busy:false,error:'',result:null,filters:null,expanded:null,currentOnly:null,orderDisplayRows:[],analysis:null,analysisBusy:false,analysisError:'',analysisKey:'',batchProgress:null,current:1});
    refreshResults=true;
   }if(depositActive()&&s.draft[key]!==next){deposit?.changed(s);refreshResults=true;}if(reconciliationBatch&&page()==='workorder_reconciliation'&&s.draft[key]!==next){refreshResults=true;reconciliationBatch.clear();s.serial++;s.busy=false;s.batchProgress=null;s.result=null;s.filters=null;s.error='';s.current=1;}s.draft[key]=next;if(key==='country'){s.draft.platform='';if(!isIndia(s.draft.country))for(const field of ['utr','kyc','utrMatch'])s.draft[field]='';}if(page()==='workorder_reconciliation'&&['country','issueKind'].includes(key))s.draft.dateBasis=isReconciliation(s)?'submission':'operation';if(['source','team'].includes(key)&&s.draft.platform&&!workorderPlatforms(s.draft,s.result,s.filters).includes(s.draft.platform))s.draft.platform='';if(syncCurrentOnly(s))refreshResults=true;if(repaint)render();else if(refreshResults)refreshResultsPreservingFilters(s);};
  root.workorderOperationsMore=()=>{state().more=!state().more;render();};
  root.workorderOperationsPeriod=period=>{if(!periods.some(([id])=>id===period))return;ctx.onDraft?.();reconciliationBatch?.clear();if(!L.catalogReady||!handles(page()))return;const s=state();if(depositActive())deposit?.changed(s);cancelPeriods(s);s.lastPeriod=period;Object.assign(s.draft,dateRange(period,localAnchor(s.draft)));s.serial++;s.analysisSerial++;resetPortal(s);s.busy=false;s.analysisBusy=false;s.result=null;s.analysis=null;s.analysisKey='';s.analysisError='';s.error='';s.filters=null;s.current=1;render();};
  root.workorderOperationsToday=()=>root.workorderOperationsPeriod('today');
  root.workorderOperationsClearDates=()=>{state().draft.from='';state().draft.to='';render();};
  root.workorderOperationsReset=()=>{ctx.onDraft?.();reconciliationBatch?.clear();const s=state();if(depositActive())deposit?.clear(s);cancelPeriods(s);s.serial++;s.analysisSerial++;resetPortal(s);delete states[page()];render();};
  root.workorderOperationsLoad=load;
  root.workorderOperationsMode=mode=>{if(!['depositTickets','records','orders','daily'].includes(mode)||page()!=='workorders')return;const s=state();if(mode===s.mode)return;ctx.onDraft?.();if(depositActive()){deposit?.clear(s);delete s.draft.source;}s.depositAttempted=false;originalSerial++;originalDrawer=null;root.closeDrawer?.();s.serial++;s.analysisSerial++;s.analysisBusy=false;s.busy=false;cancelPeriods(s);s.mode=mode;s.current=1;s.orderDisplayRows=[];s.orderSort={key:'latestSubmittedAt',direction:'desc'};s.result=null;s.filters=null;s.analysis=null;s.analysisKey='';s.analysisError='';s.error='';L.workordersSerial++;L.workordersLoading=false;L.workorders=null;L.workordersError='';L.dirty=true;if(mode==='daily'&&!s.dailyInitialized){const range=recentSevenDays(s.draft.country,L.catalog);L.from=range.from+'T00:00:00';L.to=range.to+'T23:59:59';s.dailyInitialized=true;}render();};
  root.workorderOperationsPage=value=>{const s=state(),max=Math.max(1,Math.ceil(Number(s.result?.total||0)/s.size));if(s.busy||!s.result||!Number.isInteger(value))return;s.current=Math.max(1,Math.min(max,value));load();};
  root.workorderOperationsSize=value=>{if(![20,50,100].includes(Number(value)))return;state().size=Number(value);state().current=1;if(state().result)load();else render();};
  root.workorderOperationsJump=value=>{if(/^\d+$/.test(String(value)))root.workorderOperationsPage(Number(value));};
  root.workorderOperationsDetail=async index=>{const serial=++originalSerial;originalDrawer=null;const s=state(),r=s.result?.rows?.[index];if(!r)return;const key=page();if(viewFor(key)==='logs'){const labels={caseStatus:'案件状态',upiId:'UPI ID',kycUpiId:'KYC-UPI ID',utr:'UTR',kycCheck:'KYC核验',utrMatch:'UTR匹配',providerReply:'三方回复',outcome:'登记到账状态',documentType:'凭证资料',followedAt:'跟进时间',orderDate:'凭证日期'},before=r.before||{},after=r.after||{};openDrawer('操作详情 · '+(logActions[r.action]||r.action),table(['字段','内容'],[['操作时间',E(time(r.createdAt,r))],['员工',E(r.actorName||'—')],['平台',E(r.platform)],['工单号',E((r.workorders||[]).join(' / ')||'—')],['支付订单号',E(r.orderNo||'—')],['备注',E(r.note||'—')]])+table(['字段','变更前','变更后'],Object.entries(labels).filter(([key])=>key in before||key in after).map(([key,label])=>[label,E(logValues[key]?.[before[key]]??before[key]??'—'),E(logValues[key]?.[after[key]]??after[key]??'—')])));return;}openDrawer('工单详情','<div class="live-status">正在读取完整工单…</div>');try{
   const data=await request({action:'workorderRecords',view:'records',operation:'detail',country:s.filters?.country||s.draft.country,filters:{platform:r.platform,workorderId:r.workorderId}});if(serial!==originalSerial||page()!==key)return;const row=data.row||data.rows?.[0];if(!row)throw Error('工单未找到或没有查看权限');
   const columns=[...recordColumns(),['工单ID',r=>r.workorderId],['来源订单号',r=>r.sourceOrderNo],['工单名称',r=>r.workorderName],['工单类型',r=>r.workorderType],['通道类型',r=>r.channelType],...(isIndia(s.filters?.country||s.draft.country)?[['KYC连接',r=>kycValue(r)],['UTR',r=>utrValue(r)],['UTR匹配',r=>r.utrMatched===true?'是':r.utrMatched===false?'否':'—']]:[]),['催单次数',r=>r.reminderCount??'—'],['最近更新人',r=>r.lastUpdatedBy||operatorValue(r)],['处理时间来源',r=>r.operationTimeSource==='lastUpdateTime'?'最后更新时间（处理时间待核验）':['operationTime','operateTime'].includes(r.operationTimeSource)?'来源操作时间':'未确认'],['来源更新时间',r=>time(r.sourceUpdatedAt,r)],['采集时间',r=>time(r.collectedAt,r)],['采集日期依据',r=>r.queryBasis==='operation'?'处理时间':'提交时间'],['采集查询日期',r=>r.queryDate],['采集来源',r=>r.source||'AR'],['附件类型',r=>(r.attachmentTypes||[]).map(t=>({image:'图片',pdf:'PDF',video:'视频'}[t]||t)).join(' / ')]];
   openDrawer('工单详情 · '+(row.workorderNo||row.workorderId),'<p class="wo-note">采集历史只读；工单已处理不代表支付到账。</p>'+(viewFor(key)==='missing'?'<p class="wo-note">登记核对：'+E({missing:'疑似漏登',matched:'已登记',review:'待核对'}[r.registrationStatus]||'待核对')+'；'+E(matchReasons[r.matchReason||r.reason]||'待核对')+'；匹配记录 '+C(r.registrationMatchCount)+' 条；依据 '+E((r.matchedBy||[]).map(k=>({workorderNo:'完整工单号',orderNo:'完整支付订单号'}[k]||'未知')).join(' / ')||'尚未匹配')+'</p>':'')+table(['字段','内容'],columns.map(([l,v])=>[l,E(v(row)||'—')]))+((row.fieldGaps||[]).length?'<p class="wo-note">'+[...new Set(row.fieldGaps.map(g=>fieldNames[g]||'部分来源字段缺失'))].map(E).join('；')+'</p>':'')+(row.attachmentTypes?.length?'<p class="wo-note">采集附件已停用；工单记录保留。</p>':''));
   }catch(error){if(serial===originalSerial&&page()===key)openDrawer('工单详情','<div class="live-error">'+E(error.message||'读取失败，请重试')+'</div>');}
  };
  return {render:view,load,handles,isDeposit:depositActive,isDepositBusy:()=>depositActive()&&!!states.workorders?.busy,canExportDeposit:()=>depositActive()&&deposit?.canExport(state()),exportDepositRows:()=>depositActive()?deposit?.exportRows(state())||[]:[],isDaily:()=>page()==='workorders'&&state().mode==='daily',clear:key=>{if(key==='workorder_reconciliation')reconciliationBatch?.clear();if(states[key]){stopListRead(states[key]);if(states[key].mode==='depositTickets')deposit?.clear(states[key]);cancelPeriods(states[key]);states[key].serial++;states[key].analysisSerial++;resetPortal(states[key]);delete states[key];}},pause:()=>{reconciliationBatch?.clear();originalSerial++;originalDrawer=null;Object.values(states).forEach(s=>{stopListRead(s);if(s.mode==='depositTickets'){deposit?.clear(s);s.depositAttempted=false;}cancelPeriods(s);s.serial++;s.analysisSerial++;resetPortal(s);s.result=null;s.orderDisplayRows=[];s.expanded=null;s.currentOnly=null;s.analysisKey='';s.analysis=null;s.analysisError='';s.batchProgress=null;s.analysisBusy=false;s.busy=false;})},state};
 }};
})(window);
