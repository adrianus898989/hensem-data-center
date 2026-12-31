/* Existing local collectors register allowlisted tasks. No paths or secrets are accepted here. */
(function(root){
 'use strict';
 const escape=value=>String(value==null?'':value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
 const taskId=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value);
 const label=value=>typeof value==='string'&&value.trim().length>0&&value.length<=80&&!/[\u0000-\u001f\u007f]/.test(value);
 const date=value=>value===null||typeof value==='string'&&Number.isFinite(Date.parse(value));
 const instance=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
 const revision=v=>Number.isSafeInteger(v)&&v>=0;
 const alias=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,48}$/.test(v)&&!/^-?[0-9]+$/.test(v);
 const validPolicy=p=>p&&typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).length===3&&
   (p.autoLogin===null||typeof p.autoLogin==='boolean')&&
   (p.intervalSeconds===null||Number.isInteger(p.intervalSeconds)&&p.intervalSeconds>=60&&p.intervalSeconds<=86400)&&
   (p.notifyGroup===null||alias(p.notifyGroup));
 const lowDisk=t=>t.detailCode==='low_disk';
 const external=t=>lowDisk(t)||t.observedState==='external_running'||t.detailCode==='external_running';
 const unavailable=t=>t.observedState==='unavailable'||t.detailCode==='unavailable';
 const policyAvailable=t=>!!t&&validPolicy(t.policy)&&revision(t.policyRevision);
 // The manager version describes capability only. Application requires a matching task receipt.
 function newarReady(device,task){
  if(task.id!=='newar'||!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(device.agentVersion))return false;
  const [major,minor,patch]=device.agentVersion.split('.').map(Number);
  return major>1||major===1&&(minor>2||minor===2&&patch>=5);
 }
 const newarInterval='10 至 1440 分钟，须为 10 分钟的倍数。留空沿用本机。';
 const newarNotifications='停发包括个人提醒和实时告警。停发或恢复需等下次有序启动。';
 const states={stopped:'已停止',starting:'启动中',running:'进程运行中',stopping:'正在请求停止',failed:'启动或运行失败',blocked:'需要处理',external_running:'已有外部进程',unavailable:'本机未注册'};
 const detailLabels={ok:'',starting:'等待进程启动',stopped:'已停止',stop_requested:'正在请求停止',spawn_failed:'启动失败，请检查本机配置',exited:'进程已退出',restart_backoff:'等待重试',restart_limit:'重复失败，已暂停重启',stop_timeout:'进程尚未退出，未强制结束',local_lock:'本机任务锁被占用，请核对旧进程',external_running:'请先核对手动启动的旧进程',unavailable:'本机暂无法确认任务，请检查配置与进程权限',config_invalid:'请检查本机任务配置',manager_restarted:'管理器已重启，正在核对进程',orphaned_process:'进程归属需在本机核对',auth_unavailable:'管理器连接凭据不可用',network_unavailable:'管理器连接异常'};
 function validateOverview(value){
  if(!value||value.ok!==true||typeof value.canEdit!=='boolean'||!Array.isArray(value.devices)||value.devices.length>1000)throw Error('电脑状态响应不完整，请刷新');
  const seen=new Set();
  for(const device of value.devices){
   if(!device||!uuid(device.id)||seen.has(device.id)||!label(device.name)||!date(device.lastSeenAt)||!date(device.revokedAt)||typeof device.agentVersion!=='string'||device.agentVersion.length>80||!Array.isArray(device.tasks)||device.tasks.length>200)throw Error('电脑状态响应不完整，请刷新');
   seen.add(device.id);const tasks=new Set();
   for(const task of device.tasks){
    if(!task||!taskId(task.id)||tasks.has(task.id)||!label(task.label)||!['running','stopped'].includes(task.desiredState)||!Number.isSafeInteger(task.revision)||task.revision<0||!Object.prototype.hasOwnProperty.call(states,task.observedState)||!(task.pid===null||Number.isSafeInteger(task.pid)&&task.pid>0)||!date(task.updatedAt)||typeof task.detailCode!=='string'||task.detailCode.length>80)throw Error('任务状态响应不完整，请刷新');
    if((task.restartInstance!=null&&!instance(task.restartInstance))||
       (task.restartPending!==undefined&&typeof task.restartPending!=='boolean'))throw Error('重启状态不完整，请刷新');
    if((task.policy!==undefined||task.policyRevision!==undefined||task.policyApplied!=null)&&
       (!policyAvailable(task)||(task.policyApplied!=null&&!revision(task.policyApplied))))throw Error('运行设置不完整，请刷新');
    tasks.add(task.id);
   }
  }
  return value;
 }
 function create(options){
  const s={data:null,busy:false,mutating:false,error:'',notice:'',name:'',pairing:null,confirmRevoke:'',fetchedAt:null};let timer=null,started=false,disposed=false;
  const active=()=>!disposed&&options.active()&&root.document?.visibilityState!=='hidden';
  const changed=()=>{if(active())options.onChange()};
  const online=device=>!device.revokedAt&&device.lastSeenAt!==null&&Date.now()-Date.parse(device.lastSeenAt)<=90000&&Date.parse(device.lastSeenAt)<=Date.now()+60000;
  const canEdit=()=>s.data?.canEdit===true&&options.canEdit()&&!s.error;
  let selected=null, draft=null, filter='all', query='';
  function policyTarget(deviceId,id){
   const device=s.data?.devices.find(d=>d.id===deviceId),task=device?.tasks.find(t=>t.id===id);
   return device&&!device.revokedAt&&policyAvailable(task)&&!unavailable(task)&&!task.restartPending&&task.revision<Number.MAX_SAFE_INTEGER?task:null;
  }
  function editPolicy(deviceId,id){
   if(!active()||!canEdit()||s.busy||s.mutating)return false;
   const t=policyTarget(deviceId,id);
   if(!t)return false;
   if(draft&&(draft.device!==deviceId||draft.id!==id)){s.notice='请先保存或取消正在编辑的任务设置。';changed();return false}
   selected=null;s.notice='';
   const p=t.policy;
   draft={device:deviceId,id,revision:t.revision,policyRevision:t.policyRevision,error:'',
    login:p.autoLogin===null?'keep':p.autoLogin?'yes':'no',
    minutes:p.intervalSeconds===null?'':String(Math.floor(p.intervalSeconds/60)),
    seconds:p.intervalSeconds===null||id==='newar'&&p.intervalSeconds%60===0?'':String(p.intervalSeconds%60),
    route:p.notifyGroup===null?'keep':p.notifyGroup==='off'?'off':id==='newar'?'':'alias',
    group:p.notifyGroup&&p.notifyGroup!=='off'?p.notifyGroup:''};
   changed();return true;
  }
  function policyInput(key,value){
   if(!draft||!active()||!canEdit()||s.mutating||typeof value!=='string'||!['login','minutes','seconds','route','group'].includes(key))return;
   draft[key]=value;draft.error='';
   // Do not round a legacy interval silently when the editor no longer exposes seconds.
   if(draft.id==='newar'&&key==='minutes')draft.seconds='';
   if(key==='route')changed();
  }
  function cancelPolicy(){if(!s.mutating){draft=null;changed()}}
  async function savePolicy(deviceId,id){
   const d=draft;
   if(!d||d.device!==deviceId||d.id!==id||!active()||!canEdit()||s.busy||s.mutating)return false;
   const t=policyTarget(deviceId,id);
   function reject(text){d.error=text;changed();return false}
   if(!t||d.revision!==t.revision||d.policyRevision!==t.policyRevision)return reject('任务已更新，请重新打开设置。');
   if(id==='newar'&&!['keep','off'].includes(d.route))return reject('新 AR 仅支持沿用本机或停发全部通知。');
   if(!['keep','yes','no'].includes(d.login)||!['keep','off','alias'].includes(d.route))return reject('请选择有效的登录和通知选项。');
   const m=d.minutes.trim(),n=d.seconds.trim();
   if(id==='newar'&&(n||m&&(!/^\d{1,4}$/.test(m)||Number(m)<10||Number(m)>1440||Number(m)%10)))return reject(newarInterval);
   if(!/^\d{0,4}$/.test(m)||!/^\d{0,2}$/.test(n)||Number(n)>59)return reject('分钟和秒请填写整数，秒数范围为 0 到 59。');
   const seconds=m||n?Number(m)*60+Number(n):null;
   if(seconds!==null&&(seconds<60||seconds>86400))return reject('采集间隔为 1 到 1440 分钟，留空沿用本机。');
   if(d.route==='alias'&&(!alias(d.group)||d.group==='off'))return reject('请输入本机已登记的群别名，限 1 到 48 位字母、数字、下划线或短横线。请勿填写群号。');
   const policy={autoLogin:d.login==='keep'?null:d.login==='yes',intervalSeconds:seconds,
    notifyGroup:d.route==='keep'?null:d.route==='off'?'off':d.group};
   if(Object.keys(policy).every(k=>policy[k]===t.policy[k]))return reject('设置未改变。');
   const ok=await mutate('setPolicy',{deviceId,taskId:id,expectedRevision:d.revision,policy},result=>{
    if(result.revision!==d.revision+1||result.policyRevision!==d.policyRevision+1)throw Error('设置保存结果待核对，请刷新后确认。');
    t.policy=policy;t.policyRevision=result.policyRevision;t.revision=result.revision;
    if(id==='newar')t.policyApplied=null;
    draft=null;s.notice=t.label+' 的运行设置已保存。是否生效请查看任务回执。';
   });
   if(ok)await refresh();return ok;
  }
  function policyStatus(t,connected,ready){
   const {intervalSeconds,notifyGroup}=t.policy;
   if(t.id==='newar'&&(intervalSeconds!==null&&intervalSeconds%600!==0||![null,'off'].includes(notifyGroup)))return '原设置不兼容，请重设';
   if(ready){
    if(!t.policyRevision)return '本机默认';
    if(t.policyApplied!==t.policyRevision)return '已保存 · 待本机回执';
    if(!t.pid||!['running','external_running'].includes(t.observedState))return '上次回报已应用';
   }
   if(t.policyApplied==null)return t.policyRevision?'已保存 · 尚未接入':'尚未接入';
   if(t.policyApplied!==t.policyRevision)return '已保存 · 待生效';
   return connected&&!s.error?'本机已应用':'上次回报已应用';
  }
  function policyInfo(t,connected,ready){
   if(!policyAvailable(t))return '';
   const p=t.policy,seconds=p.intervalSeconds;
   const period=seconds===null?'本机':Math.floor(seconds/60)+' 分'+(seconds%60?' '+seconds%60+' 秒':'');
   const status=policyStatus(t,connected,ready);
   const configured=p.autoLogin!==null||seconds!==null||p.notifyGroup!==null;
   return '<small class="collector-policy-status">运行设置 · '+status+'</small><small>'+(t.id==='newar'&&t.policyRevision?'目标 · ':'')+(configured?
    '自动登录 '+(p.autoLogin===null?'本机':p.autoLogin?'开':'关')+'　间隔 '+period+'　群通知 '+(p.notifyGroup===null?'本机':p.notifyGroup==='off'?'停发':escape(p.notifyGroup)):
    '自动登录、采集频率、群通知均沿用本机')+'</small>';
  }
  function policyEditor(t,ids,ready){
   const d=draft,newar=t.id==='newar';
   const stale=d.revision!==t.revision||d.policyRevision!==t.policyRevision||t.restartPending;
   const select=(key,items)=>'<select id="collectorPolicy-'+key+'" onchange="collectorPolicyInput(\''+key+'\',this.value)">'+items.map(([v,name])=>'<option value="'+v+'"'+(d[key]===v?' selected':'')+'>'+name+'</option>').join('')+'</select>';
   const input=(key,placeholder,length)=>'<input type="text" id="collectorPolicy-'+key+'" autocomplete="off" spellcheck="false" maxlength="'+length+'"'+(key==='group'?'':' inputmode="numeric"')+' placeholder="'+placeholder+'" value="'+escape(d[key])+'" oninput="collectorPolicyInput(\''+key+'\',this.value)">';
   return '<div class="collector-policy" role="group" aria-label="运行设置">'+
    '<label>自动登录'+select('login',[['keep','沿用本机'],['yes','开启'],['no','关闭']])+'</label>'+
    (newar?
     '<label>普通订单采集间隔（分钟）'+input('minutes','沿用本机',4)+'</label>'+
     '<small>'+newarInterval+'</small>'+
     (d.seconds?'<small role="alert">原间隔含秒数，请重填分钟或清空。</small>':'')+
     '<label>群通知'+select('route',[...(d.route===''?[['','原群别名不支持，请重选']]:[]),['keep','沿用本机'],['off','停发全部通知']])+'</label>'+
     '<small>'+newarNotifications+'</small>':
    '<div class="collector-interval"><label>采集间隔（分）'+input('minutes','沿用本机',4)+'</label><label>秒'+input('seconds','0',2)+'</label></div>'+
    '<small>间隔 1 到 1440 分钟，两项都留空可沿用本机。</small>'+
    '<label>群通知'+select('route',[['keep','沿用本机'],['off','停发'],['alias','指定已登记的群']])+'</label>'+
    (d.route==='alias'?'<label>群别名'+input('group','本机登记的别名，请勿输入群号或密钥',48)+'</label>':''))+
    '<small>登录使用本机已有账号。保存不重启程序，也不补发历史消息。'+(!ready&&t.policyApplied==null?'此程序尚未接入设置，当前仅能预存。':'请以本机回执为准。')+'</small>'+
    (stale||d.error?'<small role="alert">'+(stale?'任务已更新，请取消后重新打开设置。':escape(d.error))+'</small>':'')+
    '<div><button type="button" class="btn" onclick="collectorCancelPolicy()"'+(s.mutating?' disabled':'')+'>取消</button>'+
    '<button type="button" class="btn primary" onclick="collectorSavePolicy('+ids+')"'+(s.busy||s.mutating||stale?' disabled':'')+'>保存设置</button></div></div>';
  }
  const searchKey=(device,task)=>[device.name,task.label,task.id].join(' ').toLowerCase();
  // The observer reports both a state and a detail for existing supervisors.
  // Diagnostic text affects attention only. Never grant control based on a label.
  const loginWarning=t=>t.id==='newar'&&t.observedState==='external_running'&&
    / · (?:自动登录连接未完成|等待登录|登录待核实|登录回报已过期)$/.test(t.label);
  const needsReview=(device,task)=>!online(device)||unavailable(task)||lowDisk(task)||loginWarning(task)||
    (external(task)&&(task.observedState!=='external_running'||task.detailCode!=='external_running'||task.desiredState==='running'))||
    ['blocked','failed'].includes(task.observedState)||task.detailCode==='stop_timeout'||(task.observedState==='stopped'&&task.desiredState==='running');
  const visible=(text,review)=>text.includes(query.trim().toLowerCase())&&(filter==='all'||review);
  function search(input){
   query=input.value.slice(0,80);
   const panel=input.closest('.collector-control');
   for(const card of panel.querySelectorAll('[data-collector-key]')){
    card.hidden=!visible(card.dataset.collectorKey,card.dataset.review==='1');
   }
   for(const group of panel.querySelectorAll('.collector-grid')){
    group.nextElementSibling.hidden=!!group.querySelector('[data-collector-key]:not([hidden])');
   }
  }
  function toggleFilter(){selected=null;filter=filter==='all'?'review':'all';changed();}
  function restartable(device,task){
   return !!device&&!!task&&online(device)&&task.desiredState==='running'&&
     task.observedState==='running'&&task.detailCode==='ok'&&task.pid>0&&
     instance(task.restartInstance)&&task.restartPending===false&&task.revision<Number.MAX_SAFE_INTEGER;
  }
  function wakeable(device,task){
   return !!device&&!!task&&online(device)&&task.observedState==='stopped'&&task.pid===null&&
    task.detailCode==='external_running'&&instance(task.wakeInstance)&&!task.restartPending&&
    (task.wakePending===false||task.wakePending===undefined)&&task.revision<Number.MAX_SAFE_INTEGER;
  }
  function matchesWake(device,task){
   return selected?.kind==='wake'&&selected.device===device.id&&selected.task===task.id&&
    selected.revision===task.revision&&selected.instance===task.wakeInstance&&selected.until>Date.now();
  }
  async function wake(deviceId,id,confirm=false){
   if(!active()||!canEdit()||s.busy||s.mutating)return false;
   const device=s.data?.devices.find(d=>d.id===deviceId),task=device?.tasks.find(t=>t.id===id);
   if(!wakeable(device,task)){cancelRestart();return false}
   if(!confirm){
    selected={kind:'wake',device:deviceId,task:id,revision:task.revision,instance:task.wakeInstance,until:Date.now()+45000};
    s.notice='';changed();return false;
   }
   if(confirm!==true||!matchesWake(device,task)){selected=null;s.notice='任务已变化或确认已过期，请重新核对。';changed();return false}
   selected=null;
   const ok=await mutate('requestWake',{deviceId,taskId:id,expectedRevision:task.revision,wakeInstance:task.wakeInstance},result=>{
    if(result.revision!==task.revision+1)throw Error('恢复请求尚未确认，请刷新核对，不要重复提交');
    task.wakePending=true;task.wakeInstance=null;task.revision=result.revision;
    s.notice=task.label+' 的恢复请求已登记。请核对电脑回报和新入库记录。';
   });
   if(ok)await refresh();return ok;
  }
  function matches(device,task){
   return selected&&selected.kind!=='wake'&&selected.device===device.id&&selected.task===task.id&&selected.pid===task.pid&&
    selected.revision===task.revision&&selected.instance===task.restartInstance&&selected.until>Date.now();
  }
  function cancelRestart(){selected=null;changed();}
  async function restart(deviceId,id,confirm=false){
   if(!active()||!canEdit()||s.busy||s.mutating)return false;
   const device=s.data?.devices.find(d=>d.id===deviceId),task=device?.tasks.find(t=>t.id===id);
   if(!restartable(device,task)){cancelRestart();return false;}
   if(!confirm){
    selected={device:deviceId,task:id,pid:task.pid,revision:task.revision,instance:task.restartInstance,until:Date.now()+45000};
    s.notice='';changed();return false;
   }
   if(!matches(device,task)){selected=null;s.notice='任务已变化或确认已过期，请重新核对。';changed();return false;}
   selected=null;
   const ok=await mutate('requestRestart',{deviceId,taskId:id,expectedRevision:task.revision,restartInstance:task.restartInstance},result=>{
    if(result.revision!==task.revision+1)throw Error('重启请求尚未确认，请刷新核对，不要重复提交');
    task.restartPending=true;task.revision=result.revision;
    s.notice=task.label+' 的重启请求已登记。请核对电脑回报和新入库记录。';
   });
   if(ok)await refresh();return ok;
  }
  const request=(operation,fields={})=>options.request({action:'collectorControl',operation,...fields});
  function arm(){if(timer!==null)root.clearTimeout(timer);timer=root.setTimeout(()=>{timer=null;if(active())void refresh();else if(!disposed)arm()},15000)}
  async function refresh(){
   if(disposed)return;if(s.busy||s.mutating){arm();return;}s.busy=true;s.error='';changed();
   try{const result=validateOverview(await request('overview'));if(disposed)return;s.data=result;s.fetchedAt=new Date(Date.now()).toISOString();}
   catch(error){selected=null;if(!disposed)s.error=error instanceof Error?error.message:String(error?.message||'状态读取失败，请刷新');}
   finally{if(!disposed){s.busy=false;changed();arm();}}
  }
  async function mutate(operation,fields,onSuccess){
   if(!canEdit()||s.busy||s.mutating)return false;s.mutating=true;s.error='';s.notice='';changed();
   try{const result=await request(operation,fields);if(disposed)return false;if(!result||result.ok!==true)throw Error('操作结果尚未确认，请刷新状态后核对');onSuccess(result);return true;}
   catch(error){if(!disposed)s.error=error instanceof Error?error.message:String(error?.message||'操作未确认，请刷新状态后核对');return false;}
   finally{if(!disposed){s.mutating=false;changed();}}
  }
  async function pair(event){
   // The host deliberately disallows native form submission in its sandbox.
   // Use explicit click/Enter handlers without widening the iframe permissions.
   if(event){
    const input=event.target;
    if(event.defaultPrevented||event.key!=='Enter'||event.isComposing||event.keyCode===229||event.repeat||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||input?.tagName!=='INPUT'||input.id!=='collectorComputerName'||input.disabled||input.isContentEditable)return false;
    event.preventDefault();
   }
   const name=s.name.trim();if(!label(name)){s.notice='请填写1至80字的电脑名称';changed();return false;}
   return mutate('createPairing',{name},result=>{
    if(typeof result.code!=='string'||result.code.length<6||result.code.length>100||!/^[a-zA-Z0-9_-]+$/.test(result.code)||typeof result.expiresAt!=='string'||!Number.isFinite(Date.parse(result.expiresAt)))throw Error('配对码响应不完整，请重新生成');
    s.pairing={code:result.code,expiresAt:result.expiresAt,name};s.notice='在对应电脑的运行管理器中输入此配对码。配对成功后会显示该电脑。';
   });
  }
  async function desired(deviceId,id,desiredState){
   selected=null;
   const device=s.data?.devices.find(d=>d.id===deviceId),task=device?.tasks.find(t=>t.id===id);
   if(!device||device.revokedAt||!task||external(task)||unavailable(task)||!['running','stopped'].includes(desiredState)||task.desiredState===desiredState)return false;
   const success=await mutate('setDesired',{deviceId,taskId:id,desiredState,expectedRevision:task.revision},result=>{
    if(!Number.isSafeInteger(result.revision)||result.revision<task.revision)throw Error('任务版本尚未确认，请刷新状态后核对');
    task.desiredState=desiredState;task.revision=result.revision;
    s.notice=desiredState==='running'?'已请求运行；以电脑回报的实际状态为准。':'已请求停止；按脚本原有退出方式处理，当前批次保护需逐份接入验证。';
   });
   if(success)await refresh();return success;
  }
  async function revoke(id){
   const device=s.data?.devices.find(d=>d.id===id);if(!device||device.revokedAt||!canEdit())return false;
   if(s.confirmRevoke!==id){s.confirmRevoke=id;changed();return false;}
   const success=await mutate('revokeDevice',{deviceId:id},()=>{s.confirmRevoke='';s.notice='连接已撤销。电脑上已经运行的进程不会因此自动停止；如需停止，请在本机处理。';});
   if(success)await refresh();return success;
  }
  const stamp=value=>value?escape(new Date(value).toLocaleString('zh-CN',{hour12:false})):'尚未回报';
  function render(){
   const disabled=s.busy||s.mutating,editable=canEdit(),last=s.fetchedAt?'<span>本页刷新：'+stamp(s.fetchedAt)+'</span>':'';
   let html='<section class="collector-control" aria-label="采集管理"><div class="collector-intro"><div><h2>本机采集任务</h2><p>每台电脑连接一个运行管理器。任务在原电脑执行，后台显示电脑回报的进程状态。</p></div><button class="btn" type="button" onclick="collectorRefresh()"'+(disabled?' disabled':'')+'>'+(s.busy?'读取中…':'刷新状态')+'</button></div>';
   html+='<div class="collector-message">原程序退出且电脑确认可安全恢复时，才会显示恢复按钮。新 AR 会在任务名旁提示登录异常。进程运行不代表订单已入库，最后采集时间和最后入库时间尚未接入，请在报表核对数据。</div>';
   if(s.error)html+='<div class="collector-error" role="alert">'+escape(s.error)+(s.data?'<p>以下为上次回报，当前状态未确认；刷新成功后才能操作。</p>':'<p>首次使用需要部署采集管理服务，再连接电脑上的运行管理器。</p>')+'</div>';
   if(s.notice)html+='<div class="collector-notice" role="status">'+escape(s.notice)+'</div>';
   if(s.data&&options.canEdit())html+='<form class="collector-pair" onsubmit="return false" onkeydown="collectorPair(event)"><label>新电脑名称<input id="collectorComputerName" maxlength="80" autocomplete="off" value="'+escape(s.name)+'" oninput="collectorName(this.value)" placeholder="例如：采集电脑 A"'+(!editable||s.mutating?' disabled':'')+'></label><button class="btn primary" type="button" onclick="collectorPair()"'+(!editable||disabled?' disabled':'')+'>生成配对码</button><span>任务的PY路径和启动参数在该电脑本地登记。</span></form>';
   if(s.pairing){const expired=Date.parse(s.pairing.expiresAt)<=Date.now();html+='<div class="collector-pair-code" role="status"><span>'+escape(s.pairing.name)+' · '+(expired?'配对码已过期，请重新生成':'仅用于这一次连接')+'</span>'+(expired?'':'<code>'+escape(s.pairing.code)+'</code>')+'<span>有效期至 '+stamp(s.pairing.expiresAt)+'。请在对应电脑输入，勿发到群里。</span></div>';}
   if(!s.data&&!s.error)html+='<p class="collector-empty" role="status">正在读取电脑与任务…</p>';
   if(s.data&&!s.data.devices.length)html+='<div class="collector-empty"><h3>还没有连接电脑</h3><p>'+(editable?'生成配对码，在第一台电脑运行管理器并完成配对。先使用演示任务验证启停，再登记正式PY。':'请由有管理权限的账号连接第一台电脑。')+'</p></div>';
   if(s.data?.devices.some(d=>d.tasks.length)){
    const devices=s.data.devices.filter(d=>!d.revokedAt),n=devices.reduce((a,d)=>a+d.tasks.length,0);
    const review=devices.reduce((a,d)=>a+d.tasks.filter(t=>needsReview(d,t)).length,0);
    html+='<div class="collector-filters"><input id="collectorTaskSearch" type="search" maxlength="80" aria-label="搜索程序或电脑" placeholder="搜索程序或电脑" value="'+escape(query)+'" oninput="collectorSearch(this)"><button type="button" class="btn" aria-pressed="'+(filter==='review')+'" onclick="collectorFilter()">'+(filter==='review'?'显示全部':'只看待处理')+'</button><span>'+(s.error?'上次记录 · ':'')+'电脑在线 '+devices.filter(online).length+' / '+devices.length+'　登记任务 '+n+'　待处理 '+review+'</span></div>';
   }
   for(const device of s.data?.devices||[]){
    const connected=online(device),status=device.revokedAt?'已撤销':s.error?'状态未确认':connected?'在线':'离线 / 等待连接';
    html+='<article class="collector-device"><div class="collector-device-heading"><div><h3>'+escape(device.name)+'</h3><span class="collector-badge '+(connected&&!s.error?'is-online':'')+'">'+status+'</span><span>最后联系：'+stamp(device.lastSeenAt)+'</span></div>';
    if(editable&&!device.revokedAt)html+='<button class="btn" type="button" onclick="collectorRevoke(\''+device.id+'\')"'+(disabled?' disabled':'')+'>'+(s.confirmRevoke===device.id?'确认撤销连接':'撤销连接')+'</button>';
    html+='</div>';
    if(s.confirmRevoke===device.id)html+='<p class="collector-message">撤销后停止接收指令，已运行的进程不会被自动关闭。<button class="link" onclick="collectorCancelRevoke()">取消</button></p>';
    if(!connected&&!device.revokedAt)html+='<p class="collector-message">电脑离线、休眠或管理器未运行时，指令需等待恢复连接；下方实际状态仅为最后一次回报。</p>';
    if(!device.revokedAt&&device.tasks.some(lowDisk))html+='<div class="collector-error" role="alert">'+(connected&&!s.error?'':'上次回报 · ')+'采集机可用磁盘空间不足 1 GiB。请先在原机释放空间，再核对受影响任务的新入库记录。</div>';
    if(!device.tasks.length)html+='<p class="collector-empty">电脑尚未上报任务。请在该电脑的管理器中登记任务。</p>';
    else{
     let count=0;
     html+='<div class="collector-grid">';
     for(const task of device.tasks){
      const ready=newarReady(device,task);
      const monitor=external(task),blocked=disabled||!editable||!!device.revokedAt||monitor||unavailable(task);
      const editing=editable&&draft?.device===device.id&&draft.id===task.id&&!device.revokedAt&&policyAvailable(task);
      const settings=editable&&policyAvailable(task)&&!device.revokedAt&&!unavailable(task);
      const pending=task.desiredState==='running'?!['running','external_running'].includes(task.observedState):task.observedState!=='stopped';
      const ids="'"+device.id+"','"+task.id+"'";
      const allow=editable&&restartable(device,task),confirm=allow&&matches(device,task);
      const mayWake=editable&&wakeable(device,task),confirmWake=mayWake&&matchesWake(device,task);
      const disk=lowDisk(task);
      const waking=monitor&&!disk&&task.wakePending===true;
      const recover=waking?'<small>恢复请求待领取</small>':mayWake?
       '<button class="btn primary" type="button" onclick="collectorWake('+ids+')"'+(disabled||confirmWake?' disabled':'')+'>单独恢复</button>':'';
      const reboot=task.restartPending?'<small>重启待执行</small>':allow?
       '<button class="btn" type="button" onclick="collectorRestart('+ids+')"'+(blocked||confirm?' disabled':'')+'>重启</button>':'';
      const key=searchKey(device,task),review=!device.revokedAt&&needsReview(device,task);
      const show=visible(key,review);
      if(show)count++;
      const status=(s.error||!connected?'上次 · ':'')+(disk?'磁盘不足':loginWarning(task)?'登录需核对':monitor&&task.observedState==='stopped'?'未见原进程':monitor&&task.observedState==='blocked'?'进程待核实':states[task.observedState]);
      const tone=!connected||s.error?'':review?'is-attention':task.observedState==='running'?'is-online':'';
      const why=detailLabels[task.detailCode]??'请在本机管理器核对任务状态';
      html+='<section class="collector-card" data-collector-key="'+escape(key)+'" data-review="'+Number(review)+'"'+(show?'':' hidden')+'>'
       +'<div class="collector-card-heading"><strong>'+escape(task.label)+'</strong><span class="collector-badge '+tone+'">'+status+'</span></div>'
       +'<small>'+escape(task.id)+(task.pid?' · PID '+task.pid:'')+'</small>'
       +'<small>上次状态变化　'+stamp(task.updatedAt)+'</small>'
       +(disk?'<small>'+(s.error||!connected?'上次回报 · ':'')+(task.pid?'进程仍在':'进程状态待核实')+'，采集等待磁盘空间。</small>':monitor?mayWake||waking?'<small>原守护程序仅在确认进程已退出时尝试恢复。</small>':'<small>外部程序仅监测，不能在此启停或重启。</small>':'<small>计划'+(task.desiredState==='running'?'运行':'停止')+(pending?' · 等待电脑执行 / 核对':'')+(why?' · '+escape(why):'')+'</small>')
       +policyInfo(task,connected,ready)
       +'<div class="collector-task-actions">'+(monitor?recover:'<button class="btn primary" type="button" onclick="collectorDesired('+ids+',\'running\')"'+(blocked||task.desiredState==='running'?' disabled':'')+'>运行</button>'
       +reboot+'<button class="btn" type="button" onclick="collectorDesired('+ids+',\'stopped\')"'+(blocked||task.desiredState==='stopped'?' disabled':'')+'>停止任务</button>')
       +(settings&&!editing?'<button class="btn" type="button" onclick="collectorEditPolicy('+ids+')"'+(disabled||task.restartPending?' disabled':'')+'>运行设置</button>':'')+'</div>'
       +(editing?policyEditor(task,ids,ready):'');
      if(confirmWake)html+='<div class="collector-confirm" role="group" aria-label="确认单独恢复"><span>请确认仅请求恢复 '+escape(device.name)+' 上的 <strong>'+escape(task.label)+'</strong>。原守护程序只在确认进程已退出时尝试恢复，不会停止正在运行的进程。登记请求后还需核对新入库记录。</span><button type="button" class="btn" onclick="collectorCancelRestart()">取消</button><button type="button" class="btn primary" onclick="collectorWake('+ids+',true)"'+(disabled?' disabled':'')+'>确认恢复</button></div>';
      if(confirm)html+='<div class="collector-confirm" role="group" aria-label="确认重启"><span>重启 '+escape(device.name)+' 上的 <strong>'+escape(task.label)+'</strong>（PID '+task.pid+'）？该程序负责的所有平台都会短暂停采。旧进程退出后才会再启动。</span><button class="btn" onclick="collectorCancelRestart()">取消</button><button class="btn primary" onclick="collectorRestart('+ids+',true)"'+(disabled?' disabled':'')+'>确认重启</button></div>';
      html+='</section>';
     }
     html+='</div><p class="collector-empty"'+(count?' hidden':'')+'>这台电脑没有匹配的任务。</p>';
    }
    html+='</article>';
   }
   return html+'<p class="collector-footnote">'+last+'<span>页面停留时每15秒刷新。时间按当前浏览器时区显示。</span></p></section>';
  }
  return {render,refresh,pair,desired,editPolicy,policyInput,savePolicy,cancelPolicy,search,toggleFilter,wake,restart,cancelRestart,revoke,setName:value=>{s.name=String(value).slice(0,80)},cancelRevoke:()=>{s.confirmRevoke='';changed()},activate(){if(!started){started=true;void refresh()}},dispose(){disposed=true;root.clearTimeout(timer);s.pairing=null;selected=null;draft=null},snapshot:()=>({...s,pairing:s.pairing?{expiresAt:s.pairing.expiresAt}:null})};
 }
 root.HensemCollectorControl={create,validateOverview};
})(typeof window==='undefined'?globalThis:window);
