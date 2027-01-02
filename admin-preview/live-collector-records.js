// Read-only period evidence. Never derives delivery from an M8 receipt, PID or queue.
(function(root){
 'use strict';
 const businessNames={deposit_created:'充值创建',deposit_completed:'充值完成',withdraw_applied:'提现申请',withdraw_completed:'提现完成',payout_attempts:'逐次代付',ticket:'工单',report:'报表',recharge_daily:'充值日报',withdraw_daily:'提现日报',report_10m:'十分钟报表',report_30m:'半小时报表（当日累计）',report_daily:'提现日报',report_deposit:'充值报表',report_payout:'代付报表',report_callback:'回调报表',alert:'实时预警'};
 const reasons={auth:'登录或授权失效',timeout:'请求超时',rate_limit:'请求受限',network:'网络异常',rejected:'对方拒收',missing_source:'源站记录缺失',no_receipt:'未收到回执',low_disk:'磁盘空间不足',unknown:'未提供原因'};
 const statuses={confirmed:'已确认',failed:'失败',partial:'部分证据',pending:'等待回执',unknown:'无证据',future:'未到期',none:'无群计划证据'};
 const own=(obj,k)=>Object.prototype.hasOwnProperty.call(obj,k);
 const escape=s=>String(s).replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
 const timePattern=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/;
 const time=t=>typeof t==='string'&&timePattern.test(t)&&Number.isFinite(Date.parse(t));
 const token=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,79}$/.test(v);
 const count=v=>v===null||Number.isSafeInteger(v)&&v>=0;
 const object=v=>v&&typeof v==='object'&&!Array.isArray(v);
 function check(ok){if(!ok)throw Error('记录格式不完整');}
 function checkMetric(m){
  check(object(m)&&count(m.count));
  if(m.amounts===null)return;
  check(object(m.amounts)&&Object.keys(m.amounts).length<=16);
  for(const [ccy,n] of Object.entries(m.amounts))
   check(/^[A-Z]{3,8}$/.test(ccy)&&(n===null||typeof n==='string'&&/^(?:0|[1-9]\d{0,19})(?:\.\d{1,8})?$/.test(n)));
 }
 function checkReceipt(e,cut){
  if(e===null)return;
  check(object(e)&&['confirmed','partial','pending','failed'].includes(e.status));
  check(e.at===null||time(e.at)&&Date.parse(e.at)<=cut);
  check(e.proof===null||token(e.proof));
  check(e.reason===null||typeof e.reason==='string'&&own(reasons,e.reason));
  if(e.status==='confirmed')check(e.at&&e.proof&&!e.reason);
  if(e.status==='failed')check(e.at&&e.reason);
 }
 function validate(snapshot){
  check(snapshot?.version===1&&time(snapshot.asOf)&&typeof snapshot.partial==='boolean'&&Array.isArray(snapshot.records)&&snapshot.records.length<=500);
  const keys=new Set(),cut=Date.parse(snapshot.asOf);
  for(const r of snapshot.records){
   check(object(r)&&token(r.taskId)&&token(r.platform)&&token(r.periodKey)&&typeof r.business==='string'&&/^[a-z][a-z0-9_]{0,47}$/.test(r.business));
   check(time(r.start)&&time(r.end)&&Date.parse(r.start)<Date.parse(r.end)&&(r.dueAt===null||time(r.dueAt)));
   check(typeof r.zone==='string'&&/^[a-zA-Z0-9_+\-/]{1,64}$/.test(r.zone));
   formatter(r.zone);
   check(r.group===null?r.dueAt===null&&r.delivery===null:typeof r.group==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(r.group));
   const k=[r.taskId,r.platform,r.business,r.periodKey,r.group].join('|');
   check(!keys.has(k));keys.add(k);
   if(r.source!==null)checkMetric(r.source);
   if(r.m8!==null)checkMetric(r.m8);
   checkReceipt(r.m8,cut);checkReceipt(r.delivery,cut);
  }
  return snapshot;
 }
 const formatters=new Map();
 function formatter(zone){
  if(!formatters.has(zone))formatters.set(zone,new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'}));
  return formatters.get(zone);
 }
 const stamp=(t,zone)=>formatter(zone).format(new Date(t));
 const normalized=s=>s.includes('.')?s.replace(/0+$/,'').replace(/\.$/,''):s;
 function compare(r){
  const a=r.source,b=r.m8;
  if(!a||!b)return !a&&!b?'无笔数依据':!a?'源站待核':'M8 待核';
  if(a.count!==null&&b.count!==null&&a.count!==b.count)return '笔数差异';
  const currencies=new Set([...Object.keys(a.amounts||{}),...Object.keys(b.amounts||{})]);
  let missing=currencies.size===0;
  for(const k of currencies){
   const x=a.amounts?.[k],y=b.amounts?.[k];
   if(x==null||y==null)missing=true;
   else if(normalized(x)!==normalized(y))return '金额差异';
  }
  if(b.status==='failed'||b.status==='pending')return '入库待核';
  if(b.status==='partial'&&a.count===0&&b.count===0)return '核对时均未见单';
  if(a.count===null||b.count===null)return '笔数待核';
  return missing?'笔数一致，金额待核':'笔数金额一致';
 }
 function classify(r,cut){
  const delivery=r.delivery?.status||(r.group===null?'none':r.dueAt&&Date.parse(r.dueAt)>cut?'future':'unknown');
  const m8=r.m8?.status||'unknown';
  const match=compare(r);
  const why=[];
  for(const [kind,e] of [['M8',r.m8],['群',r.delivery]])if(e?.reason)why.push(kind+' · '+reasons[e.reason]);
  const failure=m8==='failed'||delivery==='failed';
  const diff=match.endsWith('差异');
  return {r,m8,delivery,match,why,failure,diff};
 }
 const amount=v=>v===null?'待核':v.split('.').map((x,i)=>i?x:x.replace(/\B(?=(\d{3})+(?!\d))/g,',')).join('.');
 function metrics(m){
  if(!m)return '<span class="cr-muted">无证据</span>';
  const pairs=Object.entries(m.amounts||{}).sort(([a],[b])=>a.localeCompare(b));
  return '<strong>'+(m.count===null?'笔数待核':m.count.toLocaleString('en-US')+' 笔')+'</strong>'+
   (pairs.length?pairs.map(([k,n])=>'<small>'+k+' '+amount(n)+'</small>').join(''):'<small>金额待核</small>');
 }
 const tag=(name,text)=>'<span class="cr-tag cr-'+name+'">'+escape(text)+'</span>';
 const biz=k=>own(businessNames,k)?businessNames[k]:k;
 function receipt(key,e,zone,deliveryTask){
  if(deliveryTask&&key==='partial')return tag(key,'证据不全')+(e.at?'<small>核对 '+stamp(e.at,zone)+'</small>':e.proof?'<small>未提供发送时间</small>':'');
  return tag(key,statuses[key])+(e?.at?'<small>'+(key==='confirmed'?(deliveryTask==='ar'?'本机收到回执 ':'回执 '):key==='failed'?'失败 ':'核对 ')+stamp(e.at,zone)+'</small>':'');
 }
 function row(item,i,expanded,notes){
  const {r,delivery,m8,match,why,diff}=item;
  const from=stamp(r.start,r.zone),to=stamp(r.end,r.zone);
  const note=notes?.(r)||'';
  const due=r.dueAt?stamp(r.dueAt,r.zone):r.group?'无应发时间':'未提供计划';
  const detail='<div><b>业务窗口</b> '+from+' 至 '+to+'（不含结束时刻） · '+escape(r.zone)+'</div>'+
    '<div><b>期次</b> '+escape(r.periodKey)+'</div><div><b>M8 凭据</b> '+escape(r.m8?.proof||'未提供')+'</div><div><b>群凭据</b> '+escape(r.delivery?.proof||'未提供')+'</div>';
  return '<tr><td data-label="平台 / 业务"><strong>'+escape(r.platform)+'</strong><small>'+escape(r.taskId)+' · '+escape(biz(r.business))+'</small></td>'+
   '<td data-label="应发时间"><strong>'+due+'</strong><small>'+(r.dueAt&&due.slice(0,10)===from.slice(0,10)?from.slice(11):from)+' – '+(from.slice(0,10)===to.slice(0,10)?to.slice(11):to)+'</small><small>'+escape(r.zone)+'</small></td>'+
   '<td data-label="源站">'+metrics(r.source)+'</td><td data-label="M8 入库">'+receipt(m8,r.m8,r.zone)+(note?'<small>'+escape(note)+'</small>':'')+(r.m8?'<div>'+metrics(r.m8)+'</div>':'')+'</td>'+
   '<td data-label="群发送">'+receipt(delivery,r.delivery,r.zone,r.taskId)+(r.group?'<small>'+escape(r.group)+'</small>':'')+'</td>'+
   '<td data-label="核对结果">'+tag(diff?'failed':match==='笔数金额一致'?'ok':'neutral',match)+why.map(s=>'<small class="cr-reason">'+escape(s)+'</small>').join('')+'</td>'+
   '<td data-label="查看凭据"><button type="button" data-cr-row="'+i+'" aria-expanded="'+expanded+'" aria-controls="cr-proof-'+i+'">'+(expanded?'收起':'凭据')+'</button></td></tr>'+
   '<tr class="cr-proof" id="cr-proof-'+i+'"'+(expanded?'':' hidden')+'><td colspan="7">'+detail+'</td></tr>';
 }
 const filters={all:['全部记录',()=>true],verified:['可核对笔数',i=>i.r.source?.count!=null&&i.r.m8?.count!=null],diff:['笔数或金额差异',i=>i.diff],failed:['有失败凭据',i=>i.failure],unknown:['群回执待核',i=>i.delivery==='unknown'||i.delivery==='partial'],future:['未到期',i=>i.delivery==='future'],confirmed:['群已确认',i=>i.delivery==='confirmed']};
 function create({request,allowed,active,notes,offline=false}){
  let host=null,seq=0,loading=false,snap=null,error='',items=[],query='',filter='all',task='',business='',day='',page=0,expanded=-1;
  const size=20;
  function clear(){
   seq++;host=null;snap=null;items=[];loading=false;error='';query=task=business=day='';page=0;filter='all';expanded=-1;
  }
  function valid(){return active()&&allowed();}
  function content(){
   if(loading||error||!snap)return '<div class="cr-empty" role="'+(error?'alert':'status')+'">'+(loading?'正在核对各期记录…':error||'尚未接入逐期凭据。当前无法确认入库与群发送情况。')+'</div>';
   const base=items.filter(({r})=>(!task||r.taskId===task)&&(!business||r.business===business)&&(!day||stamp(r.dueAt||r.start,r.zone).slice(0,10)===day)&&
     [r.platform,r.group,r.taskId,r.periodKey,biz(r.business)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
   const rows=base.filter(filters[filter][1]);
   const tabs=Object.entries(filters).map(([k,[name,fn]])=>'<button type="button" data-cr-filter="'+k+'" aria-pressed="'+(k===filter)+'">'+name+' <b>'+base.filter(fn).length+'</b></button>').join('');
   const label=snap.partial?'部分记录':'本次快照';
   return '<div class="cr-tabs" aria-label="状态筛选">'+tabs+'</div>'+
    '<div class="cr-note">'+tag(snap.partial?'partial':'neutral',label)+' 截至 '+stamp(snap.asOf,'UTC')+' UTC · 表内时间按平台当地时区。多群按发送目标分行，数量为记录条数。分类可重叠。</div>'+
    (!rows.length?'<div class="cr-empty" role="status">'+(items.length?'当前条件没有匹配的记录。':'快照未提供业务记录，无法判定是否应发。')+'</div>':
    '<div class="cr-scroll"><table aria-label="逐期业务记录"><thead><tr>'+['平台 / 业务','应发时间 / 业务窗口','源站笔数及金额','M8 入库回执','群发送 / 群别名','核对结果 / 原因','明细'].map(x=>'<th>'+x+'</th>').join('')+'</tr></thead><tbody>'+
    rows.slice(page*size,page*size+size).map((v,i)=>row(v,i,i===expanded,notes)).join('')+'</tbody></table></div>'+
    '<div class="cr-pages">共 '+rows.length+' 条 · 第 '+(page+1)+' / '+Math.ceil(rows.length/size)+' 页 <button type="button" data-cr-page="-1"'+(!page?' disabled':'')+'>上一页</button><button type="button" data-cr-page="1"'+((page+1)*size>=rows.length?' disabled':'')+'>下一页</button></div>');
  }
  function results(){if(host&&valid())host.querySelector('.cr-results').innerHTML=content();}
  function paint(){
   if(!host||!valid())return;
   const options=(col,current)=>[...new Set([...items.map(i=>i.r[col]),...(current?[current]:[])])].sort().map(x=>'<option value="'+escape(x)+'"'+(x===current?' selected':'')+'>'+escape(col==='business'?biz(x):x)+'</option>').join('');
   host.innerHTML='<section class="m8-periods" aria-label="业务记录"><header><div><h2>业务记录</h2><p>逐期核对源站、M8 入库和群回执。仅供查看。</p></div>'+
    (offline?'<strong>本地只读快照</strong>':'<button type="button" data-cr-refresh'+(loading?' disabled':'')+'>刷新记录</button>')+'</header>'+
    (snap?'<div class="cr-tools"><label>平台、期次或群别名<input type="search" data-cr-q maxlength="80" value="'+escape(query)+'" placeholder="搜索平台或期次"></label>'+
     '<label>采集任务<select data-cr-task><option value="">全部任务</option>'+options('taskId',task)+'</select></label>'+
     '<label>业务类型<select data-cr-biz><option value="">全部业务</option>'+options('business',business)+'</select></label>'+
     '<label>应发日 / 无计划按开始日<input data-cr-day type="date" value="'+escape(day)+'"></label><button type="button" data-cr-reset>重置</button></div>':'')+
    '<div class="cr-results">'+content()+'</div></section>';
  }
  function event(e){
   if(!host||!valid())return;
   const el=e.target.closest('button,input,select');if(!el||!host.contains(el))return;
   const d=el.dataset;
   if(e.type==='input'&&'crQ'in d)query=el.value.slice(0,80);
   else if(e.type==='change'&&'crTask'in d)task=el.value;
   else if(e.type==='change'&&'crBiz'in d)business=el.value;
   else if(e.type==='change'&&'crDay'in d)day=el.value;
   else if(e.type==='click'&&el.tagName==='BUTTON'){
    if('crRefresh'in d){void refresh();return;}
    if('crReset'in d){query=task=business=day='';filter='all';page=0;expanded=-1;paint();return;}
    if(own(filters,d.crFilter))filter=d.crFilter;
    else if('crPage'in d){page+=Number(d.crPage);expanded=-1;results();return;}
    else if('crRow'in d){expanded=expanded===Number(d.crRow)?-1:Number(d.crRow);results();return;}
    else return;
   }else return;
   page=0;expanded=-1;results();
  }
  function unmount(){
   if(host){for(const type of ['click','change','input'])host.removeEventListener(type,event);host.replaceChildren();}
   clear();
  }
  async function refresh(){
   if(!host||!valid()||loading)return;
   const ticket=++seq;loading=true;error='';snap=null;items=[];expanded=-1;page=0;paint();
   try{
    const result=await request({action:'collectorControl',operation:'businessRecords'});
    if(ticket!==seq||!valid())return;
    check(result?.ok===true);
    if(result.recordsSnapshot!==null){
     snap=validate(result.recordsSnapshot);
     const cut=Date.parse(snap.asOf);
     items=snap.records.map(r=>classify(r,cut)).sort((a,b)=>Date.parse(b.r.dueAt||b.r.start)-Date.parse(a.r.dueAt||a.r.start));
    }
   }catch{if(ticket===seq){snap=null;items=[];error='业务记录读取失败或凭据不完整，请刷新重试。';}}
   finally{if(ticket===seq){loading=false;if(valid())paint();else unmount();}}
  }
  function mount(el){
   if(!valid()){unmount();return;}
   if(host===el&&host.querySelector('.m8-periods'))return;
   unmount();host=el;for(const type of ['click','change','input'])host.addEventListener(type,event);
   return refresh();
  }
  return {mount,unmount,refresh};
 }
 root.HensemCollectorRecords={create,validate,classify};
})(typeof window==='undefined'?globalThis:window);
