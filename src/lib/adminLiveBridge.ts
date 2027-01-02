"use client";
import { DashboardHttpError, ensureDashboardSession, type DashboardSession } from "./dashboardAuthClient";
import { validateConfigurationRequest } from "./adminConfigurationRequest";
import { validateWorkorderRecordsRequest } from "./adminWorkorderRecordsRequest";
import { validateDepositStatisticsRequest } from "./depositStatisticsRequest";
import { validatePortalOperationLogsRequest } from "./portalOperationLogsRequest";
import type { DashboardRoleAccess } from "./dashboardRoleAccess";
export const LIVE_REQUEST = "hensem-admin-live-request";
export const LIVE_RESPONSE = "hensem-admin-live-response";
export const LIVE_CANCEL = "hensem-admin-live-cancel";
export const LIVE_REQUEST_TIMEOUT_MS = 90000;
export const PREPARED_AGGREGATE_PAGES = new Set(["overview","collection","payout","merchants","providers","provider_payout","success_analysis","time","amount","matrix","provider_daily","latency","risk","teamops","teamcountries","teamplatforms","daily_comparison"]);
const actions = ["memberDaily","catalog","syncHealth","intakeCoverage","reportSummary","pendingSnapshot","collectedData","query","aggregate","details","analysisOrders","rates","ratesSheet","payoutConfig","autoWithdraw","depositIssues","workorders","providerConfig","platformAssignments","providerOptions","configurationAccess","configurationWrite","withdrawReasons","withdrawNote"];
const keys = new Set(["basis","durationVersion","durationRange","scopeTargets","amountBands","feedIds","feeds","sourceKind","dataset","action","platformId","startAt","endAt","direction","status","orderNumber","thirdPartyOrderNumber","memberId","systemOrderId","utr","providers","channelTypes","currency","amountMin","amountMax","amountMaxExclusive","hourRange","offset","limit","scopeType","country","platform","provider","rawProvider","canonicalProvider","query","sheetId","operation","system","team","view","platforms","platformIds","expectedVersion","mappingId","sourceSystem","countryCode","sourceCountry","sourcePlatform","platformName","userId","canManage","account","date","kind","hour","bucket","cumulative","sort","ascending","daily","reason","category","reasonKey","operatorKey","dateMode","match","followupStatus","workOrderNumber","reply","utrMatch","kycCorrect","staffCode","upiId","kycUpiId"]);
export function validateCollectorControlRequest(p:Record<string,unknown>):Record<string,unknown>{
 const fields:Record<string,string[]>={overview:[],businessRecords:[],createPairing:["name"],revokeDevice:["deviceId"],setDesired:["deviceId","taskId","desiredState","expectedRevision"],requestRestart:["deviceId","taskId","restartInstance","expectedRevision"],requestWake:["deviceId","taskId","wakeInstance","expectedRevision"],setPolicy:["deviceId","taskId","policy","expectedRevision"]};
 const operation=typeof p.operation==="string"?p.operation:"",required=Object.prototype.hasOwnProperty.call(fields,operation)?fields[operation]:undefined;
 if(p.action!=="collectorControl"||!required||Object.keys(p).some(key=>!["action","operation",...required].includes(key))||required.some(key=>!(key in p)))throw Error("采集管理参数无效");
 if(operation==="createPairing"&&(typeof p.name!=="string"||!p.name.trim()||p.name!==p.name.trim()||p.name.length>80||/[\u0000-\u001f\u007f]/.test(p.name)))throw Error("请填写1至80字的电脑名称");
 if(required.includes("deviceId")&&(typeof p.deviceId!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.deviceId)))throw Error("电脑标识无效");
 if(required.includes("taskId")&&(typeof p.taskId!=="string"||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(p.taskId)||!Number.isSafeInteger(p.expectedRevision)||Number(p.expectedRevision)<0))throw Error("任务或版本无效，请刷新后重试");
 if(operation==="setPolicy"){
  if(!p.policy||typeof p.policy!=="object"||Array.isArray(p.policy)||Object.keys(p.policy).length!==3||
    !["autoLogin","intervalSeconds","notifyGroup"].every(key=>Object.prototype.hasOwnProperty.call(p.policy,key)))throw Error("任务设置无效");
  const {autoLogin,intervalSeconds,notifyGroup}=p.policy as Record<string,unknown>;
  if(autoLogin!==null&&typeof autoLogin!=="boolean")throw Error("自动登录设置无效");
  if(intervalSeconds!==null&&(!Number.isSafeInteger(intervalSeconds)||Number(intervalSeconds)<60||Number(intervalSeconds)>86400))throw Error("采集间隔应为 60 至 86400 整秒");
  if(p.taskId==="newar"&&intervalSeconds!==null&&Number(intervalSeconds)%600!==0)throw Error("新 AR 采集间隔须为 10 分钟的倍数");
  if(p.taskId==="newar"&&notifyGroup!==null&&notifyGroup!=="off")throw Error("新 AR 仅支持沿用本机或停发全部通知");
  if(notifyGroup!==null&&(typeof notifyGroup!=="string"||!/^[A-Za-z0-9_-]{1,48}$/.test(notifyGroup)||/^-?[0-9]+$/.test(notifyGroup)))throw Error("请使用本机已登记的通知群别名");
  return {...p,policy:{autoLogin,intervalSeconds,notifyGroup}};
 }
 if(operation==="setDesired"&&p.desiredState!=="running"&&p.desiredState!=="stopped")throw Error("任务或版本无效，请刷新后重试");
 if(operation==="requestWake"&&(typeof p.wakeInstance!=="string"||!/^[a-f0-9]{32}$/.test(p.wakeInstance)))throw Error("请刷新后重新选择待恢复的任务");
 if(operation==="requestRestart"&&(typeof p.restartInstance!=="string"||!/^[a-f0-9]{32}$/.test(p.restartInstance)))throw Error("请刷新后重新选择要重启的任务");
 return {...p};
}
type SubmissionReferencePeriod = {dateFrom:string;dateTo:string;total:number;count:number;missing:number;avgSeconds:number|null};
type SubmissionReference = {platformId:string;platform:string;country:string;timezone:string;basis:string;current:SubmissionReferencePeriod;previous:SubmissionReferencePeriod};
function payoutStagePageAllowed(page:unknown,operation:unknown,section:unknown):boolean {
  if(operation==="submissionReference")return page==="auto_withdraw";
  return page==="payout_stage_analysis" || page==="auto_withdraw" && operation==="summary" && section!=="providers";
}
function validateSubmissionReference(input:unknown,request:Record<string,unknown>):SubmissionReference {
  const invalid=():never=>{throw Error("申请至提交响应与查询范围不符，请重新查询");};
  const record=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:invalid();
  const value=record(input),date=String(request.dateFrom),previousDate=new Date(Date.parse(date)-86400000).toISOString().slice(0,10);
  if(typeof value.platformId!=="string"||value.platformId.toLowerCase()!==String(request.platformId).toLowerCase()||
    value.platform!=="6ECLUB"||value.country!=="IN"||value.timezone!=="Asia/Kolkata"||value.basis!=="source_application_to_submission")return invalid();
  const period=(v:unknown,expected:string):SubmissionReferencePeriod=>{
    const item=record(v),{total,count,missing,avgSeconds}=item;
    if(item.dateFrom!==expected||item.dateTo!==expected||typeof total!=="number"||!Number.isSafeInteger(total)||total<0||
      typeof count!=="number"||!Number.isSafeInteger(count)||count<0||count>total||missing!==total-count||
      (count===0?avgSeconds!==null:typeof avgSeconds!=="number"||!Number.isFinite(avgSeconds)||avgSeconds<0))return invalid();
    return {dateFrom:expected,dateTo:expected,total,count,missing:total-count,avgSeconds:avgSeconds as number|null};
  };
  return {platformId:value.platformId,platform:value.platform,country:value.country,timezone:value.timezone,basis:value.basis,
    current:period(value.current,date),previous:period(value.previous,previousDate)};
}
export function validateAdminLiveRequest(input:unknown):Record<string,unknown> {
  if(!input||typeof input!=="object"||Array.isArray(input))throw Error("查询参数无效");
  const p=input as Record<string,unknown>;
  if(Object.hasOwn(p,"providerHourMatrix")||Object.hasOwn(p,"providerAmountMatrix")){
    const {providerHourMatrix,providerAmountMatrix,...base}=p;
    const amount=Object.hasOwn(p,"providerAmountMatrix");
    const hours=p.hourRange as {minHour?:unknown;maxHour?:unknown}|null;
    if((amount?providerAmountMatrix:providerHourMatrix)!==true||amount&&(Object.hasOwn(p,"providerHourMatrix")||!p.amountBands)||p.action!=="aggregate"||p.view!=="drilldown"||p.kind!=="custom"||hours?.minHour!==0||hours?.maxHour!==24)
      throw Error("成功率矩阵的区间参数无效");
    return {...validateAdminLiveRequest(base),...(amount?{providerAmountMatrix:true}:{providerHourMatrix:true})};
  }
  if(p.successBasis!==undefined&&p.action!=="autoWithdraw"){
    if(p.successBasis!=="created"||!["details","memberDaily","analysisOrders"].includes(String(p.action))&&!(p.action==="aggregate"&&p.view==="drilldown")||Object.hasOwn(p,"successStartAt")||Object.hasOwn(p,"successEndAt"))throw Error("创建订单状态统计参数无效");
    const {successBasis,...base}=p;return {...validateAdminLiveRequest(base),successBasis};
  }
  if(p.action==="autoWithdraw"&&["windowVersion","successStartAt","successEndAt","successBasis","includeSecondary"].some(key=>p[key]!==undefined)){
    const {windowVersion,successStartAt,successEndAt,successBasis,includeSecondary,...base}=p;
    if(windowVersion!==2||typeof successBasis!=="string"||!["success","source_updated"].includes(successBasis))throw Error("出款统计时间依据无效");
    if(Object.hasOwn(p,"includeSecondary")&&typeof includeSecondary!=="boolean")throw Error("出款成功窗准备参数无效");
    const checked=validateAdminLiveRequest(base);
    for(const [from,to]of [[p.startAt,p.endAt],[successStartAt,successEndAt]]){
      for(const value of [from,to])if(typeof value!=="string"||!/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.000)?Z$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,19)!==value.slice(0,19))throw Error("出款日期或时间无效");
      if(Date.parse(String(to))<Date.parse(String(from))||(Date.parse(String(to).slice(0,10))-Date.parse(String(from).slice(0,10)))/86400000>30)throw Error("出款查询范围最多31个当地日");
    }
    return {...checked,windowVersion,successStartAt,successEndAt,successBasis,...(includeSecondary===undefined?{}:{includeSecondary})};
  }
  if(p.action==="aggregatePrepared"){
    if(Object.keys(p).some(key=>!["action","requests","publicationVersion","forceRefresh","providerReuseNames","providerLeafAliases","responseProfile","readMode"].includes(key))||!Array.isArray(p.requests)||p.requests.length<1||p.requests.length>50)throw Error("已准备统计的批量参数无效");
    if(p.publicationVersion!==undefined&&p.publicationVersion!==2||p.forceRefresh!==undefined&&(typeof p.forceRefresh!=="boolean"||p.publicationVersion!==2))throw Error("已准备统计发布版本无效");
    const requests=p.requests.map(value=>{
      if(!value||typeof value!=="object"||Array.isArray(value))throw Error("统计请求无效");
      const q=value as Record<string,unknown>,{successStartAt,successEndAt,successBasis,...base}=q;
      if(Object.hasOwn(q,"providerHourMatrix")||Object.hasOwn(q,"providerAmountMatrix"))throw Error("成功率矩阵需按区间明细读取");
      if(q.action!=="aggregate"||["orderNumber","thirdPartyOrderNumber","systemOrderId","memberId","utr"].some(key=>q[key]!==undefined))throw Error("已准备统计不读取订单身份明细");
      const checked=validateAdminLiveRequest(base),clocks=[successStartAt,successEndAt,successBasis];
      if(successBasis==="created"){if(successStartAt!==undefined||successEndAt!==undefined)throw Error("创建订单状态统计不接受独立成功时间");return {...checked,successBasis};}
      if(clocks.some(v=>v!==undefined)){
        if(!["success","source_updated"].includes(String(successBasis))||typeof successBasis!=="string")throw Error("成功统计时间依据无效");
        for(const value of [successStartAt,successEndAt])if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)||!Number.isFinite(Date.parse(value))||new Date(value).toISOString().slice(0,19)!==value.slice(0,19))throw Error("成功统计日期或时间无效");
        const span=Date.parse(String(successEndAt))-Date.parse(String(successStartAt));if(span<=0||span>32*86400000)throw Error("成功统计范围无效，每次最多31个当地日");
        return {...checked,successStartAt,successEndAt,successBasis};
      }
      return checked;
    });
    const readMode=p.readMode,responseProfile=p.responseProfile;
    if(readMode!==undefined&&(readMode!=="ready-only-v1"||p.publicationVersion!==2||Object.hasOwn(p,"forceRefresh")||Object.hasOwn(p,"providerReuseNames")||Object.hasOwn(p,"providerLeafAliases")||requests.some(q=>!(q.view==="providers"&&responseProfile===undefined||(q.view||"full")==="full"&&(responseProfile==="time-v1"||responseProfile==="amount-v1")))))throw Error("只读统计探测参数无效");
    if(responseProfile!==undefined&&(p.publicationVersion!==2||requests.length>(readMode==="ready-only-v1"?50:3)||Object.hasOwn(p,"providerReuseNames")||Object.hasOwn(p,"providerLeafAliases")||typeof responseProfile!=="string"||!["time-v1","amount-v1","latency-v1"].includes(responseProfile)||requests.some(q=>(q.view||"full")!=="full"||Object.hasOwn(q,"durationRange")||responseProfile==="latency-v1"&&q.durationVersion!==2)))throw Error("统计响应范围无效");
    if(JSON.stringify(requests).length>128000)throw Error("统计批量参数过大");
    // Optional names are hints for server-native projections, never filters.
    // Invalid/oversized hints are omitted without changing a valid main query.
    const candidate=p.providerReuseNames;
    let providerReuseNames:string[]|undefined;
    if(p.publicationVersion===2&&Array.isArray(candidate)&&candidate.length<=200&&candidate.every(name=>typeof name==="string"&&name.trim().length>0&&name.length<=200&&!/[\u0000-\u001f\u007f]/.test(name))){
      const names=[...new Set(candidate as string[])].sort(),bytes=new TextEncoder().encode(JSON.stringify(names)).length;
      if(names.length&&bytes<=8192&&new TextEncoder().encode(JSON.stringify({action:"aggregatePrepared",requests,publicationVersion:2,providerReuseNames:names})).length<=128000)providerReuseNames=names;
    }
    const providerLeafAliases=p.publicationVersion===2&&p.providerLeafAliases==="items-fee-items-v1"&&requests.every(request=>request.view==="providers");
    return {action:"aggregatePrepared",requests,...(readMode?{readMode}:{}),...(responseProfile?{responseProfile}:{}),...(providerLeafAliases?{providerLeafAliases:"items-fee-items-v1"}:{}),...(providerReuseNames?{providerReuseNames}:{}),...(p.publicationVersion===2?{publicationVersion:2,...(p.forceRefresh===undefined?{}:{forceRefresh:p.forceRefresh})}:{})};
  }
  if(p.action==="providerSnapshot"){
    const allowed=["action","version","platformIds","startAt","endAt","direction","status","currency","components","export"];
    const ids=p.platformIds,components=p.components;
    if(Object.keys(p).some(k=>!allowed.includes(k))||![1,2].includes(Number(p.version))||typeof p.version!=="number"||!Array.isArray(ids)||ids.length<1||ids.length>50||ids.some(id=>typeof id!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))||new Set(ids.map(id=>String(id).toLowerCase())).size!==ids.length)throw Error("已发布快照平台参数无效");
    for(const key of ["startAt","endAt"]){const value=p[key];if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)||!Number.isFinite(Date.parse(value+"Z"))||new Date(value+"Z").toISOString().slice(0,19)!==value)throw Error("已发布快照日期无效");}
    if(String(p.endAt)<String(p.startAt)||!Array.isArray(components)||components.length<1||components.length>3||components.some(v=>!["orders","submission","intake"].includes(String(v))||typeof v!=="string")||new Set(components).size!==components.length||p.export!==undefined&&typeof p.export!=="boolean")throw Error("已发布快照请求无效");
    if(typeof p.direction!=="string"||!["all","charge","withdraw"].includes(p.direction)||typeof p.status!=="string"||!["all","success","failed","pending"].includes(p.status)||typeof p.currency!=="string"||!/^[A-Z]{3,10}$/.test(p.currency))throw Error("已发布快照筛选无效");
    return {...p,platformIds:ids.map(id=>String(id).toLowerCase()),components:[...components],export:p.export===true};
  }
  if(p.action==="collectorControl")return validateCollectorControlRequest(p);
  if(p.action==="payoutStageAnalysis"){
    const reference=p.operation==="submissionReference",detail=p.operation==="details";
    const fields=reference?["action","operation","dateFrom","dateTo","platformId","country"]:["action","operation","dateFrom","dateTo","country","platformId","currency","amountMin","amountMax","amountBand"];
    if(detail)fields.push("detailType","provider","providerKind","offset","limit");else if(!reference)fields.push("section");
    if(p.section!==undefined&&p.section!=="stages"&&p.section!=="providers"||(!detail&&!reference&&p.operation!=="summary")||Object.keys(p).some(key=>!fields.includes(key))||
       detail&&p.detailType!=="orders"&&p.detailType!=="attempts")throw Error("出款耗时查询参数无效");
    const date=(v:unknown)=>typeof v==="string"&&/^20\d{2}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
    if(!date(p.dateFrom)||!date(p.dateTo)||String(p.dateTo)<String(p.dateFrom)||Date.parse(String(p.dateTo))-Date.parse(String(p.dateFrom))>30*86400000)throw Error("请选择 1 至 31 个当地申请日");
    if(p.platformId!==undefined&&(typeof p.platformId!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.platformId))||
       p.country!==undefined&&(typeof p.country!=="string"||!/^[A-Z]{2}$/.test(p.country))||
       p.currency!==undefined&&(typeof p.currency!=="string"||!/^[A-Z][A-Z0-9]{1,11}$/.test(p.currency)))throw Error("国家、平台或币种无效");
    if(reference&&(p.platformId===undefined||p.dateFrom!==p.dateTo||p.country!==undefined&&p.country!=="IN"))throw Error("请选择单个印度平台当地申请日");
    for(const v of [p.amountMin,p.amountMax])if(v!==undefined&&(typeof v!=="string"&&typeof v!=="number"||!/^\d{1,24}(?:\.\d{1,12})?$/.test(String(v))))throw Error("金额范围无效");
    if(p.amountMin!==undefined&&p.amountMax!==undefined){
      const scaled=(v:unknown)=>{const [whole,cents=""]=String(v).split(".");return BigInt(whole+cents.padEnd(12,"0"));};
      if(scaled(p.amountMin)>=scaled(p.amountMax))throw Error("金额上限须大于下限");
    }
    if(p.amountBand!==undefined&&!["under100","100to1000","1000to5000","5000plus","unknown"].includes(String(p.amountBand)))throw Error("金额区间无效");
    if((p.provider!==undefined||p.providerKind!==undefined)&&p.detailType!=="attempts"||
       p.provider!==undefined&&(typeof p.provider!=="string"||p.provider.trim()!==p.provider||!p.provider||p.provider.length>140||/[\u0000-\u001f\u007f]/.test(p.provider))||
       p.providerKind!==undefined&&!["provider","channel","unknown"].includes(String(p.providerKind)))throw Error("三方筛选无效");
    if(p.limit!==undefined&&(!Number.isSafeInteger(p.limit)||Number(p.limit)<1||Number(p.limit)>100)||
       p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0))throw Error("分页范围无效");
    return {...p};
  }
  if(p.action==="payoutAttempts"){
    const summary=p.operation==="summary",orders=p.operation==="orders",attempts=p.operation==="attempts",failures=p.operation==="failures";
    const fields=["action","operation","dateFrom","dateTo","country","currency","platformId","provider","providerKind","unknownProvider"];
    if(!summary)fields.push("limit","offset","orderId");
    if(attempts)fields.push("runId");
    if(!summary&&!orders&&!attempts&&!failures||Object.keys(p).some(key=>!fields.includes(key)))throw Error("代付尝试查询参数无效");
    for(const date of [p.dateFrom,p.dateTo]){
      if(typeof date!=="string"||!/^20\d{2}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)throw Error("申请日期无效");
    }
    const span=Date.parse(String(p.dateTo))-Date.parse(String(p.dateFrom));
    if(span<0||span>30*86400000)throw Error("每次可查询1至31个当地日");
    const text=(value:unknown,max:number)=>typeof value==="string"&&value.trim()===value&&value.length>0&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value);
    if(p.country!=null&&!text(p.country,64)||p.currency!=null&&(typeof p.currency!=="string"||!/^[A-Z][A-Z0-9]{1,11}$/.test(p.currency))||p.platformId!=null&&(typeof p.platformId!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.platformId)))throw Error("国家、平台或币种无效");
    if(p.provider!=null&&!text(p.provider,256)||p.unknownProvider!==undefined&&(typeof p.unknownProvider!=="boolean"||p.unknownProvider&&p.provider!=null))throw Error("三方筛选无效");
    if(p.providerKind!=null&&(typeof p.providerKind!=="string"||!["provider","channel","unknown"].includes(p.providerKind)||p.providerKind==="unknown"&&p.provider!=null||p.unknownProvider===true&&p.providerKind!=="unknown"))throw Error("三方来源筛选无效");
    if(p.limit!==undefined&&(!Number.isSafeInteger(p.limit)||Number(p.limit)<1||Number(p.limit)>100)||p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0))throw Error("分页范围无效");
    if(p.orderId!=null&&!text(p.orderId,256)||attempts&&(typeof p.runId!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.runId)||!text(p.orderId,256)))throw Error("主订单标识无效");
    return {...p};
  }
  if(p.action==="channelStatus"){
    if(Object.keys(p).some(k=>!["action","platformIds","direction","providers"].includes(k)))throw Error("通道状态查询参数无效");
    if(!Array.isArray(p.platformIds)||p.platformIds.length<1||p.platformIds.length>20||p.platformIds.some(id=>typeof id!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))||new Set(p.platformIds.map(id=>String(id).toLowerCase())).size!==p.platformIds.length)throw Error("请选择1至20个有效平台");
    if(p.direction!==undefined&&(typeof p.direction!=="string"||!["all","charge","withdraw"].includes(p.direction)))throw Error("通道方向无效");
    if(p.providers!==undefined&&(!Array.isArray(p.providers)||p.providers.length>200||p.providers.some(v=>typeof v!=="string"||!v.trim()||v!==v.trim()||v.length>200||/[\u0000-\u001f\u007f]/.test(v))||new Set(p.providers).size!==p.providers.length))throw Error("通道三方筛选无效");
    return {...p};
  }
  if(p.amountMaxExclusive!==undefined&&(!["aggregate","analysisOrders"].includes(String(p.action))||(p.action==="analysisOrders"||p.view==="drilldown")&&p.kind!=="custom"||typeof p.amountMaxExclusive!=="boolean"||p.amountMax===undefined||p.amountMaxExclusive&&p.amountMin!==undefined&&Number(p.amountMin)>=Number(p.amountMax)))throw Error("金额上限条件无效");
  if(p.action==="submissionStreak"){
    const uuid=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
    const start=p.operation==="start",members=p.operation==="members";
    const allowed=start?["action","operation","platformId","startAt","endAt","direction","currency","providers","lookbackDays","clientRequestId"]:["action","operation","jobId",...(members?["streakDays","memberId","offset","limit"]:[])];
    if(!["start","step","summary","members"].includes(String(p.operation))||Object.keys(p).some(k=>!allowed.includes(k)))throw Error("连续提交分析参数无效");
    if(start){
      if(!uuid(p.platformId)||!uuid(p.clientRequestId))throw Error("连续提交分析平台或请求编号无效");
      for(const k of ["startAt","endAt"]){
        const v=p[k],parts=typeof v==="string"?/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(v):null;
        if(!parts||parts[1]<"2000-01-01"||!Number.isFinite(Date.parse(String(v)))||new Date(parts[1]+"T00:00:00Z").toISOString().slice(0,10)!==parts[1]||Number(parts[2])>23||Number(parts[3])>59||Number(parts[4])>59||Number(parts[5]||0)>23||Number(parts[6]||0)>59)throw Error("连续提交分析日期无效");
      }
      const span=Date.parse(String(p.endAt))-Date.parse(String(p.startAt));if(span<=0||span>31*86400000)throw Error("连续提交分析最多31天");
      if(p.direction!==undefined&&p.direction!=="charge")throw Error("连续提交分析仅支持代收");
      if(p.lookbackDays!==undefined&&(typeof p.lookbackDays!=="number"||![7,15,30].includes(p.lookbackDays)))throw Error("连续提交观察天数无效");
      if(p.currency!==undefined&&(typeof p.currency!=="string"||!p.currency||p.currency.trim()!==p.currency||p.currency.length>200||/[\u0000-\u001f\u007f]/.test(p.currency)))throw Error("连续提交币种无效");
      if(p.providers!==undefined&&(!Array.isArray(p.providers)||p.providers.length>200||p.providers.some(v=>typeof v!=="string"||!v.trim()||v.trim()!==v||v.length>200||/[\u0000-\u001f\u007f]/.test(v))||new Set(p.providers).size!==p.providers.length))throw Error("连续提交三方无效");
    }else if(!uuid(p.jobId))throw Error("连续提交分析任务无效");
    if(members){
      if(typeof p.streakDays!=="number"||![3,5,10].includes(p.streakDays))throw Error("连续提交天数无效");
      if(p.memberId!==undefined&&(typeof p.memberId!=="string"||!p.memberId||p.memberId.length>200||/[\u0000-\u001f\u007f]/.test(p.memberId)))throw Error("连续提交会员无效");
      if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>9999999))throw Error("连续提交页码无效");
      if(p.limit!==undefined&&(typeof p.limit!=="number"||![20,50,100].includes(p.limit)))throw Error("连续提交分页无效");
    }
    return {...p};
  }
  if(p.action==="submissionAnalysis"){
    const allowed=["action","platformId","startAt","endAt","direction","currency","providers","operation","threshold","level","memberId","day","offset","limit","amountBands","charts","preparedVersion","forceRefresh"];
    if(Object.keys(p).some(k=>!allowed.includes(k)))throw Error("刷单分析参数无效");
    if(typeof p.platformId!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(p.platformId))throw Error("刷单分析平台无效");
    for(const k of ["startAt","endAt"])if(typeof p[k]!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(String(p[k]))||!Number.isFinite(Date.parse(String(p[k]))))throw Error("刷单分析日期无效");
    const span=Date.parse(String(p.endAt))-Date.parse(String(p.startAt));if(span<=0||span>31*86400000)throw Error("刷单分析最多31天");
    if(p.direction!==undefined&&p.direction!=="charge"||p.operation!==undefined&&!["summary","members","memberOrders"].includes(String(p.operation)))throw Error("刷单分析操作无效");
    if(p.operation==="memberOrders"){
      if(typeof p.memberId!=="string"||!p.memberId.trim()||p.memberId!==p.memberId.trim())throw Error("请选择有效会员");
      if(typeof p.day!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(p.day)||!Number.isFinite(Date.parse(p.day+"T00:00:00Z"))||new Date(p.day+"T00:00:00Z").toISOString().slice(0,10)!==p.day)throw Error("无效订单日期无效");
    }else if(p.day!==undefined)throw Error("刷单分析日期参数无效");
    if(p.charts!==undefined&&typeof p.charts!=="boolean")throw Error("刷单图表参数无效");
    if(p.preparedVersion!==undefined&&(p.preparedVersion!==1||p.operation!=="summary"||p.charts!==false||p.threshold!==15)||p.forceRefresh!==undefined&&(p.preparedVersion!==1||typeof p.forceRefresh!=="boolean"))throw Error("剔除预计算参数无效");
    if(p.amountBands!==undefined){
      const bands=p.amountBands as Record<string,unknown>;
      if(!bands||typeof bands!=="object"||Array.isArray(bands)||Object.keys(bands).length!==1||!Array.isArray(bands.charge))throw Error("刷单金额档位无效");
      const edges=bands.charge as unknown[];
      if(edges.length!==11||edges.some((n,i)=>typeof n!=="number"||!Number.isFinite(n)||n<0||n>1e15||(i>0&&Number(n)<=Number(edges[i-1]))))throw Error("刷单金额边界无效");
    }
    if(p.threshold!==undefined&&(typeof p.threshold!=="number"||![10,15,20,30,50,100].includes(p.threshold)))throw Error("刷单分析门槛无效");
    if(p.level!==undefined&&!["all","new","funded","unknown","l0"].includes(String(p.level)))throw Error("刷单分析等级无效");
    for(const k of ["currency","memberId"])if(p[k]!==undefined&&(typeof p[k]!=="string"||!p[k]||String(p[k]).length>200||/[\u0000-\u001f\u007f]/.test(String(p[k]))))throw Error("刷单分析筛选无效");
    if(p.providers!==undefined&&(!Array.isArray(p.providers)||p.providers.length>200||p.providers.some(v=>typeof v!=="string"||!v.trim()||v.length>200||/[\u0000-\u001f\u007f]/.test(v))))throw Error("刷单分析三方无效");
    if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>9999999))throw Error("刷单分析页码无效");
    if(p.limit!==undefined&&(typeof p.limit!=="number"||![20,50,100].includes(p.limit)))throw Error("刷单分析分页无效");
    return {...p};
  }
  if(p.action==="pendingOrders"){
    if(Object.keys(p).some(k=>!["action","date","platformIds","observedAt","mode","provider","offset","limit"].includes(k)))throw Error("代付中订单参数无效");
    if(typeof p.date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||p.date<"2000-01-01"||!Number.isFinite(Date.parse(p.date+"T00:00:00Z"))||new Date(p.date+"T00:00:00Z").toISOString().slice(0,10)!==p.date)throw Error("代付中订单日期无效");
    if(!Array.isArray(p.platformIds)||p.platformIds.length<1||p.platformIds.length>10||p.platformIds.some(id=>typeof id!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))||new Set(p.platformIds.map(id=>String(id).toLowerCase())).size!==p.platformIds.length)throw Error("请选择一个有效平台");
    if(typeof p.observedAt!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(p.observedAt)||!Number.isFinite(Date.parse(p.observedAt))||!["midnight","observed"].includes(String(p.mode)))throw Error("采集时刻无效");
    if(p.provider!==undefined&&(typeof p.provider!=="string"||!p.provider||p.provider.trim()!==p.provider||p.provider.length>200||/[\u0000-\u001f\u007f]/.test(p.provider)))throw Error("代付中订单三方无效");
    if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>9999999)||p.limit!==undefined&&![20,50,100].includes(Number(p.limit))||p.limit!==undefined&&typeof p.limit!=="number")throw Error("代付中订单页码无效");
    return {...p};
  }
  if(p.action==="pendingAnalysis"){
    if(Object.keys(p).some(k=>!["action","startDate","endDate","platformIds","providers"].includes(k)))throw Error("代付中分析参数无效");
    const day=(v:unknown)=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&v>="2000-01-01"&&Number.isFinite(Date.parse(v+"T00:00:00Z"))&&new Date(v+"T00:00:00Z").toISOString().slice(0,10)===v;
    if(!day(p.startDate)||!day(p.endDate))throw Error("代付中分析日期无效");
    const days=(Date.parse(String(p.endDate))-Date.parse(String(p.startDate)))/86400000;
    if(days<0||days>30)throw Error("代付中分析每次最多31天");
    if(!Array.isArray(p.platformIds)||p.platformIds.length<1||p.platformIds.length>250||p.platformIds.some(id=>typeof id!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))||new Set(p.platformIds.map(id=>String(id).toLowerCase())).size!==p.platformIds.length)throw Error("请选择1至250个有效平台");
    if(p.providers!==undefined&&(!Array.isArray(p.providers)||p.providers.length>250||p.providers.some(v=>typeof v!=="string"||!v.trim()||v!==v.trim()||v.length>200||/[\u0000-\u001f\u007f]/.test(v))||new Set(p.providers).size!==p.providers.length))throw Error("代付中三方筛选无效");
    return {...p};
  }
  if(p.action==="pendingSnapshot"){
    if(Object.keys(p).some(k=>!["action","mode","date","platformIds","providers"].includes(k))||p.mode!==undefined&&(typeof p.mode!=='string'||!['current','midnight'].includes(p.mode)))throw Error("代付中快照参数无效");
    if(p.mode==='current'){if(p.date!==undefined)throw Error("实时存量不使用创建日期筛选");}
    else if(typeof p.date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||p.date<(p.mode==='midnight'?"2000-01-02":"2000-01-01")||!Number.isFinite(Date.parse(p.date+"T00:00:00Z"))||new Date(p.date+"T00:00:00Z").toISOString().slice(0,10)!==p.date)throw Error("代付中快照日期无效");
    if(!Array.isArray(p.platformIds)||p.platformIds.length<1||p.platformIds.length>250||p.platformIds.some(id=>typeof id!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))||new Set(p.platformIds.map(id=>String(id).toLowerCase())).size!==p.platformIds.length)throw Error("请选择1至250个有效平台");
    if(p.providers!==undefined&&(!Array.isArray(p.providers)||p.providers.length>250||p.providers.some(v=>typeof v!=="string"||!v.trim()||v!==v.trim()||v.length>200||/[\u0000-\u001f\u007f]/.test(v))||new Set(p.providers).size!==p.providers.length))throw Error("代付中三方筛选无效");
    return {...p};
  }
  if(p.action==="workorderRecords")return validateWorkorderRecordsRequest(p);
  if(p.action==="depositStatistics")return validateDepositStatisticsRequest(p);
  if(p.action==="portalOperationLogs")return validatePortalOperationLogsRequest(p);
  if(Object.keys(p).some(k=>!keys.has(k))||!actions.includes(String(p.action)))throw Error("查询方法无效");
  if(p.action==="memberDaily"&&Object.keys(p).some(key=>!["action","platformId","startAt","endAt","direction","providers","currency"].includes(key)))throw Error("每日人数参数无效");
  if(p.scopeTargets!==undefined&&p.action!=="autoWithdraw")throw Error("团队范围仅用于自动出款统计");
  if(p.durationVersion!==undefined||p.durationRange!==undefined){
    if(p.durationVersion!==2)throw Error("到账时效分档版本无效");
    if(!["aggregate","analysisOrders"].includes(String(p.action))||p.view!==undefined&&!["full","drilldown"].includes(String(p.view))||(p.action==="analysisOrders"||p.view==="drilldown")&&p.kind!=="latency")throw Error("时长条件仅用于到账时效统计");
    if(p.durationRange!==undefined){
      const range=p.durationRange as Record<string,unknown>;
      if(!range||typeof range!=="object"||Array.isArray(range)||Object.keys(range).some(k=>!["minSeconds","maxSeconds"].includes(k)))throw Error("自定义时长区间无效");
      for(const key of ["minSeconds","maxSeconds"])if(range[key]!=null&&(!Number.isSafeInteger(range[key])||Number(range[key])<0||Number(range[key])>315360000))throw Error("时长边界必须为有效整数秒");
      if(range.minSeconds==null&&range.maxSeconds==null||range.minSeconds!=null&&range.maxSeconds!=null&&Number(range.minSeconds)>=Number(range.maxSeconds))throw Error("时长区间结束值必须大于开始值");
    }
  }
  if(p.amountBands!==undefined){
    if(!["aggregate","analysisOrders"].includes(String(p.action))||!p.amountBands||typeof p.amountBands!=="object"||Array.isArray(p.amountBands))throw Error("金额档位参数无效");
    const bands=p.amountBands as Record<string,unknown>,directions=p.direction==='charge'||p.direction==='withdraw'?[String(p.direction)]:['charge','withdraw'];
    if(Object.keys(bands).some(key=>!['charge','withdraw'].includes(key))||directions.some(key=>!Object.prototype.hasOwnProperty.call(bands,key)))throw Error("金额档位方向无效");
    for(const edges of Object.values(bands))if(!Array.isArray(edges)||edges.length!==11||edges.some((n,i)=>typeof n!=="number"||!Number.isFinite(n)||n<0||n>1e15||(i>0&&n<=edges[i-1])))throw Error("金额区间必须包含11个递增边界（10档）");
  }
  if(p.action!=="intakeCoverage"&&p.feedIds!==undefined)throw Error("逐日覆盖来源仅用于平台数据接入");
  if(p.action==="intakeCoverage"){
    const operation=p.operation===undefined?"catalog":p.operation,allowed=["catalog","orderCatalog"].includes(String(operation))?["action","operation"]:["action","operation","feedIds","startAt","endAt"];
    if(typeof operation!=="string"||!["catalog","orderCatalog","rows"].includes(operation)||Object.keys(p).some(k=>!allowed.includes(k)))throw Error("逐日覆盖参数无效");
    if(operation==="rows"){
      if(!Array.isArray(p.feedIds)||p.feedIds.length<1||p.feedIds.length>8||p.feedIds.some(x=>typeof x!=="string"||!/^[a-f0-9]{32}$/.test(x))||new Set(p.feedIds).size!==p.feedIds.length)throw Error("每次最多检查8个有效数据来源");
      const day=(x:unknown)=>typeof x==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+"T00:00:00Z"))&&new Date(x+"T00:00:00Z").toISOString().slice(0,10)===x;
      if(!day(p.startAt)||!day(p.endAt)||String(p.startAt)<"2000-01-01")throw Error("逐日覆盖日期无效");
      const days=(Date.parse(String(p.endAt))-Date.parse(String(p.startAt)))/86400000;
      if(days<0||days>92)throw Error("逐日覆盖每次最多查询93天");
    }
    return p;
  }
  if(p.action!=="reportSummary"&&p.feeds!==undefined)throw Error("日报来源仅用于日报汇总");
  if(p.action!=="collectedData"&&(p.dataset!==undefined||p.action!=="depositIssues"&&p.sourceKind!==undefined))throw Error("采集来源仅用于平台数据接入页面");
  if(p.action!=="depositIssues"&&["dateMode","match","followupStatus","workOrderNumber","reply","utrMatch","kycCorrect","staffCode","upiId","kycUpiId"].some(k=>p[k]!==undefined))throw Error("核对筛选仅用于存款未到账页面");
  if(p.action!=="withdrawReasons"&&["category","reasonKey","operatorKey"].some(k=>p[k]!==undefined))throw Error("原因筛选仅用于驳回分析");
  if(["providerOptions","configurationAccess","configurationWrite"].includes(String(p.action)))return validateConfigurationRequest(p);
  if(p.view!==undefined&&(!["aggregate","autoWithdraw","depositIssues"].includes(String(p.action))||(p.action==="aggregate"&&!["full","providers","drilldown"].includes(String(p.view)))))throw Error("统计页面类型无效");
  const drilldown=p.action==="aggregate"&&p.view==="drilldown",analysisOrders=p.action==="analysisOrders";
  if(p.basis!==undefined&&!analysisOrders)throw Error("订单时间口径仅用于区间订单明细");
  if(analysisOrders&&(typeof p.basis!=="string"||!["created","success"].includes(p.basis)||p.kind==="latency"&&p.basis!=="success"||p.limit!==undefined&&p.limit!==20))throw Error("区间订单时间口径或分页无效");
  if(!drilldown&&!analysisOrders&&["hour","hourRange","bucket","cumulative"].some(key=>p[key]!==undefined))throw Error("分段条件仅用于每日对比");
  if(drilldown||analysisOrders){
    const allowed=new Set([...(analysisOrders?["basis"]:[]),"durationVersion","durationRange","amountBands","action","view","platformId","startAt","endAt","direction","status","orderNumber","thirdPartyOrderNumber","memberId","systemOrderId","utr","providers","channelTypes","currency","amountMin","amountMax","amountMaxExclusive","hourRange","offset","limit","kind","hour","bucket","cumulative"]);
    if(Object.keys(p).some(key=>!allowed.has(key))||typeof p.kind!=="string"||!["hourly","amount","amount_range","matrix","matrix_range","latency","custom"].includes(p.kind))throw Error("每日对比分段无效");
    if(p.status!==undefined&&p.status!=="all")throw Error("每日对比需保留全部订单状态");
    if(!analysisOrders&&p.offset!==undefined&&p.offset!==0)throw Error("每日对比返回完整范围，无需分页");
    if(["hourly","matrix","matrix_range"].includes(p.kind)){
      if(!Number.isInteger(p.hour)||Number(p.hour)<0||Number(p.hour)>23)throw Error("每日对比小时无效");
    }else if(p.hour!==undefined)throw Error("此分段不使用小时条件");
    if(p.hourRange!==undefined){
      const range=p.hourRange as Record<string,unknown>;
      if(p.kind!=="custom"||!range||typeof range!=="object"||Array.isArray(range)||Object.keys(range).some(k=>!["minHour","maxHour"].includes(k))
        ||!Number.isInteger(range.minHour)||!Number.isInteger(range.maxHour)||Number(range.minHour)<0||Number(range.minHour)>23
        ||Number(range.maxHour)<1||Number(range.maxHour)>24||Number(range.minHour)>=Number(range.maxHour))throw Error("自定义小时区间无效");
    }
    if(p.kind==="custom"&&p.hourRange===undefined&&p.amountMin===undefined&&p.amountMax===undefined)throw Error("请设置自定义小时或金额区间");
    if(p.kind==="latency"){
      if(p.durationRange!==undefined){
        if(p.bucket!==undefined||p.cumulative!==undefined)throw Error("自定义时长与固定分档不能同时选择");
      }else{
        const last=p.durationVersion===2?11:9;
        if(!Number.isInteger(p.bucket)||Number(p.bucket)<0||Number(p.bucket)>last)throw Error("到账时效档位无效");
        if(p.cumulative!==undefined&&typeof p.cumulative!=="boolean")throw Error("到账时效累计条件无效");
        if(p.cumulative===true&&p.bucket===last)throw Error("到账时效累计阈值无效");
      }
    }else{
      if(p.cumulative!==undefined)throw Error("此分段不使用累计条件");
      if(["hourly","custom"].includes(p.kind)){if(p.bucket!==undefined)throw Error("此分段不使用固定金额档位");}
      else{
        const buckets=p.amountBands!==undefined&&["amount_range","matrix_range"].includes(p.kind)?[...Array.from({length:10},(_,i)=>"band:"+i),"below","above","unknown"]:["amount","matrix"].includes(p.kind)?["100","200","300","400","500","750","1000","1500","2000","5000","other","unknown"]:["100–200","201–300","301–400","401–500","501–750","751–1,000","1,001–2,000","2,001–5,000","≥5,001","other","unknown"];
        if(typeof p.bucket!=="string"||!buckets.includes(p.bucket))throw Error("每日对比金额档位无效");
      }
    }
  }
  if(p.action==="catalog")return {action:"catalog"};
  if(p.action==="syncHealth"){
    if(Object.keys(p).some(k=>!["action","offset","limit"].includes(k)))throw Error("同步检查参数无效");
    if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>50000))throw Error("同步检查页码无效");
    if(p.limit!==undefined&&(typeof p.limit!=="number"||![50,100,200,5000].includes(p.limit)))throw Error("同步检查分页无效");
    return {...p};
  }
  if(p.action==="reportSummary"){
    if(Object.keys(p).some(k=>!["action","startAt","endAt","feeds"].includes(k)))throw Error("日报汇总参数无效");
    for(const key of ["startAt","endAt"])if(typeof p[key]!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(String(p[key]))||!Number.isFinite(Date.parse(String(p[key])))||new Date(String(p[key])).toISOString().slice(0,10)!==p[key])throw Error("日报日期无效");
    const days=(Date.parse(String(p.endAt))-Date.parse(String(p.startAt)))/86400000;
    if(days<0||days>30)throw Error("查询范围最多31个当地日");
    if(!Array.isArray(p.feeds)||p.feeds.length<1||p.feeds.length>250)throw Error("请选择1至250个日报来源");
    for(const value of p.feeds){
      if(!value||typeof value!=="object"||Array.isArray(value))throw Error("日报来源无效");
      const f=value as Record<string,unknown>;
      if(Object.keys(f).some(k=>!["dataset","system","country","platform","direction","sourceKind"].includes(k)))throw Error("日报来源无效");
      if(!["team_sheet","volume","panda_success","lg_success","collection_success","newar_third_party_volume","auto"].includes(String(f.dataset)))throw Error("日报类型无效");
      for(const key of ["dataset","system","country","platform"])if(typeof f[key]!=="string"||(key!=="country"&&!f[key])||String(f[key]).length>200||/[\u0000-\u001f]/.test(String(f[key])))throw Error("日报来源无效");
      if(!["charge","withdraw"].includes(String(f.direction)))throw Error("日报方向无效");
      if(typeof f.sourceKind!=="string"||!(f.dataset==="team_sheet"?["manual_file"]:["direct","google_sheets","unknown"]).includes(f.sourceKind))throw Error("日报来源链路无效");
    }
    return {...p};
  }
  if(p.action==="collectedData"){
    const allowed=p.operation==='catalog'?(p.dataset==='team_sheet'?["action","operation","dataset"]:["action","operation"]):["action","operation","dataset","country","platform","startAt","endAt","offset","limit","direction","sourceKind"];
    if(!['catalog','rows'].includes(String(p.operation))||Object.keys(p).some(k=>!allowed.includes(k)))throw Error("采集数据参数无效");
    if(p.operation==='rows'){
      for(const k of ['dataset','country','platform'])if(typeof p[k]!=="string"||String(p[k]).length>200||/[\u0000-\u001f]/.test(String(p[k])))throw Error("采集来源无效");
      if(!p.dataset||!p.platform)throw Error("请选择平台和数据来源");
      if(p.direction!==undefined&&!["charge","withdraw"].includes(String(p.direction)))throw Error("业务方向无效");
      if(p.sourceKind!==undefined&&(p.dataset!=="volume"||!["direct","google_sheets","unknown"].includes(String(p.sourceKind))))throw Error("数据来源无效");
      for(const k of ['startAt','endAt'])if(typeof p[k]!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(String(p[k]))||!Number.isFinite(Date.parse(String(p[k])))||new Date(String(p[k])).toISOString().slice(0,10)!==p[k])throw Error("日报日期无效");
      const days=(Date.parse(String(p.endAt))-Date.parse(String(p.startAt)))/86400000;
      if(days<0||days>30)throw Error("查询范围最多31个当地日");
      if(p.limit!==undefined&&![20,30,50,100,500].includes(Number(p.limit))||p.limit!==undefined&&typeof p.limit!=="number")throw Error("分页大小无效");
      if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>1000000))throw Error("页码无效");
    }
    return {...p};
  }
  if(p.action==="ratesSheet"){
    if(Object.keys(p).some(k=>!["action","sheetId"].includes(k)))throw Error("原表查询参数无效");
    if(p.sheetId!==undefined&&(!Number.isInteger(p.sheetId)||Number(p.sheetId)<0||Number(p.sheetId)>2147483647))throw Error("原表页签无效");
    return {...p};
  }
  if(p.action==="payoutConfig"){
    if(Object.keys(p).some(k=>!["action","operation","system","country","platform"].includes(k)))throw Error("配置查询参数无效");
    if(typeof p.operation!=="string"||!["index","snapshot"].includes(p.operation))throw Error("配置查询操作无效");
    if(typeof p.system!=="string"||!["AR","NEW_AR","PANDA","WG","GAME66_HK","GAME66_RED_CRAB"].includes(p.system))throw Error("配置系统无效");
    for(const key of ["country","platform"])if(p[key]!==undefined&&(typeof p[key]!=="string"||String(p[key]).length>200||/[\u0000-\u001f]/.test(String(p[key]))))throw Error("配置范围无效");
    if(p.operation==="snapshot"&&(!p.country||!p.platform))throw Error("请选择配置平台");
    return {...p};
  }
  if(p.action==="rates"){
    const allowed=new Set(["action","scopeType","country","platform","provider","query","offset","limit"]);
    if(Object.keys(p).some(k=>!allowed.has(k)))throw Error("费率查询参数无效");
    if(p.scopeType!==undefined&&!["all","country","platform"].includes(String(p.scopeType)))throw Error("费率范围无效");
    for(const key of ["country","platform","provider","query"])if(p[key]!==undefined&&(typeof p[key]!=="string"||String(p[key]).length>200))throw Error("费率检索值无效");
    if(p.limit!==undefined&&(typeof p.limit!=="number"||![20,30,50,100,500].includes(p.limit)))throw Error("分页大小无效");
    if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>100000000))throw Error("页码无效");
    return {...p};
  }
  if(p.action==="workorders"){
    const allowed=new Set(["action","startAt","endAt","country","platform","provider","direction","offset","limit","platforms","providers"]);
    if(Object.keys(p).some(k=>!allowed.has(k)))throw Error("工单查询参数无效");
    for(const key of ["startAt","endAt"])if(typeof p[key]!=="string"||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{3})?Z$/.test(String(p[key]))||!Number.isFinite(Date.parse(String(p[key]))))throw Error("请填写完整日期及秒");
    const span=Date.parse(String(p.endAt))-Date.parse(String(p.startAt));
    if(span<=0||span>32*86400000)throw Error("查询范围最多31个当地日");
    for(const key of ["country","platform","provider"])if(p[key]!==undefined&&(typeof p[key]!=="string"||String(p[key]).length>200||/[\u0000-\u001f]/.test(String(p[key]))))throw Error("工单检索值无效");
    for(const key of ["platforms","providers"])if(p[key]!==undefined&&(!Array.isArray(p[key])||(p[key] as unknown[]).length>200||(p[key] as unknown[]).some(v=>typeof v!=="string"||!v||v.length>200||/[\u0000-\u001f]/.test(v))))throw Error("工单范围无效");
    if(p.direction!==undefined&&!['all','charge','withdraw'].includes(String(p.direction)))throw Error("工单方向无效");
    if(p.limit!==undefined&&(typeof p.limit!=="number"||![20,30,50,100,500].includes(p.limit)))throw Error("分页大小无效");
    if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>1000000))throw Error("页码无效");
    return {...p};
  }
  if(p.action==="withdrawNote"){
    if(Object.keys(p).some(k=>!["action","date","country","platform","reason","expectedVersion"].includes(k)))throw Error("每日备注参数无效");
    if(typeof p.date!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(p.date)||!Number.isFinite(Date.parse(p.date))||new Date(p.date).toISOString().slice(0,10)!==p.date)throw Error("请选择备注日期");
    for(const k of ["country","platform"])if(typeof p[k]!=="string"||!String(p[k]).trim()||String(p[k]).length>100||/[\u0000-\u001f\u007f]/.test(String(p[k])))throw Error("请选择备注平台");
    if(typeof p.reason!=="string"||p.reason.length>1000||p.reason.includes("\u0000")||typeof p.expectedVersion!=="string"||!/^([0-9a-f]{32})?$/.test(p.expectedVersion))throw Error("每日备注内容无效");
    return {...p};
  }
  if(p.action==="autoWithdraw"||p.action==="withdrawReasons"){
    const reasons=p.action==="withdrawReasons";
    const allowed=new Set(reasons?["action","date","country","platform","kind","category","reasonKey","operatorKey","query","offset","limit"]:["action","startAt","endAt","country","platform","platforms","account","view","sort","ascending","daily","offset","limit","scopeTargets"]);
    if(Object.keys(p).some(k=>!allowed.has(k)))throw Error("出款查询参数无效");
    if(typeof p.country!=="string"||!p.country.trim()||p.country==='all')throw Error("请选择一个国家");
    const validDay=(value:unknown)=>typeof value==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
    if(reasons){
      if(!validDay(p.date)||typeof p.platform!=="string"||!p.platform.trim()||p.kind!==undefined&&!["blocking","blockingOrders","blockingVariants","categories","rejection","operators","orders"].includes(String(p.kind)))throw Error("原因查询范围无效");
      for(const key of ["category","reasonKey","operatorKey"])if(p[key]!==undefined&&(typeof p[key]!=="string"||!/^([a-f0-9]{32})?$/.test(String(p[key]))))throw Error("原因筛选无效");
      if(p.query!==undefined&&(typeof p.query!=="string"||p.query.length>200||/[\u0000-\u001f\u007f]/.test(p.query)))throw Error("订单号无效");
      if((p.kind===undefined||p.kind==='blocking')&&["category","reasonKey","operatorKey","query"].some(k=>p[k]))throw Error("原因筛选无效");
      if(['blockingOrders','blockingVariants'].includes(String(p.kind))&&(!/^[a-f0-9]{32}$/.test(String(p.reasonKey||''))||p.category||p.operatorKey||p.kind==='blockingVariants'&&p.query))throw Error("拦截规则筛选无效");
    }else{
      for(const key of ["startAt","endAt"])if(typeof p[key]!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(String(p[key]))||!validDay(String(p[key]).slice(0,10))||!Number.isFinite(Date.parse(String(p[key]))))throw Error("请填写完整日期");
      const days=(Date.parse(String(p.endAt).slice(0,10))-Date.parse(String(p.startAt).slice(0,10)))/86400000+1;
      if(days<1||days>31)throw Error("查询范围最多31个当地日");
      if(p.view!==undefined&&!["auto","operators"].includes(String(p.view)))throw Error("出款页面无效");
      if(p.sort!==undefined&&!["country","platform","account","total","processed","success","rejected","autoCount","manualCount","avgSeconds","successRate","rejectRate","autoRate","manualRate","previousAvgSeconds","durationChange"].includes(String(p.sort)))throw Error("排序无效");
      for(const key of ["ascending","daily"])if(p[key]!==undefined&&typeof p[key]!=="boolean")throw Error("出款查询值无效");
      if(p.platforms!==undefined&&(!Array.isArray(p.platforms)||p.platforms.length>200||p.platforms.some(v=>typeof v!=="string"||!v||v.length>200||/[\u0000-\u001f]/.test(v))))throw Error("平台范围无效");
      if(p.scopeTargets!==undefined){
        if(!Array.isArray(p.scopeTargets)||p.scopeTargets.length<1||p.scopeTargets.length>8)throw Error("团队范围无效");
        const targets=p.scopeTargets as Array<Record<string,unknown>>,countries=new Set<string>();
        const displayCountries:Record<string,string>={"胖虎巴西":"巴西","香港":"印度","红膏蟹":"印度","LG":"菲律宾"};
        const display=(country:string)=>displayCountries[country]||country;
        const validName=(value:unknown)=>typeof value==="string"&&value.length>0&&value.length<=200&&value===value.trim()&&!/[\u0000-\u001f\u007f]/.test(value);
        for(const t of targets){
          if(!t||typeof t!=="object"||Array.isArray(t)||Object.keys(t).some(k=>!["country","platforms"].includes(k))||!validName(t.country)||display(String(t.country))!==p.country||countries.has(String(t.country))||!Array.isArray(t.platforms)||t.platforms.length<1||t.platforms.length>200||!t.platforms.every(validName))throw Error("团队范围无效");
          countries.add(String(t.country));
        }
      }
    }
    for(const key of ["country","platform","account"])if(p[key]!==undefined&&(typeof p[key]!=="string"||String(p[key]).length>200||/[\u0000-\u001f]/.test(String(p[key]))))throw Error("出款检索值无效");
    if(p.limit!==undefined&&(typeof p.limit!=="number"||![20,30,50,100,500].includes(p.limit)))throw Error("分页大小无效");
    if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>1000000))throw Error("页码无效");
    return {...p};
  }
  if(p.action==="depositIssues"){
    const allowed=new Set(["action","startAt","endAt","country","platform","provider","status","query","offset","limit","view","dateMode","match","followupStatus","orderNumber","workOrderNumber","utr","reply","utrMatch","kycCorrect","staffCode","upiId","kycUpiId","sourceKind","amountMin","amountMax"]);
    if(Object.keys(p).some(k=>!allowed.has(k)))throw Error("存款未到账查询参数无效");
    for(const key of ["startAt","endAt"])if(typeof p[key]!=="string"||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{3})?Z$/.test(String(p[key]))||!Number.isFinite(Date.parse(String(p[key]))))throw Error("请填写完整日期及秒");
    const span=Date.parse(String(p.endAt))-Date.parse(String(p.startAt));
    if(span<=0||(p.dateMode!=="all"&&span>32*86400000))throw Error("查询范围最多31个当地日");
    for(const key of ["country","platform","provider","status","query","followupStatus","orderNumber","workOrderNumber","utr","reply","utrMatch","kycCorrect","staffCode","upiId","kycUpiId"])if(p[key]!==undefined&&(typeof p[key]!=="string"||String(p[key]).length>200||/[\u0000-\u001f]/.test(String(p[key]))))throw Error("存款未到账检索值无效");
    if(p.sourceKind!==undefined&&!["all","sheet","portal"].includes(String(p.sourceKind)))throw Error("记录来源无效");
    for(const key of ["amountMin","amountMax"])if(p[key]!==undefined&&(typeof p[key]!=="number"||!Number.isFinite(p[key])||Number(p[key])<0))throw Error("金额范围无效");
    if(p.amountMin!==undefined&&p.amountMax!==undefined&&Number(p.amountMin)>Number(p.amountMax))throw Error("金额范围无效");
    if(p.view!==undefined&&!['results','entries'].includes(String(p.view)))throw Error("存款核对来源无效");
    if(p.dateMode!==undefined&&!['all','range'].includes(String(p.dateMode)))throw Error("日期范围无效");
    if(p.match!==undefined&&!['all','matched','unmatched','unknown'].includes(String(p.match)))throw Error("对账筛选无效");
    if(p.status!==undefined&&!['all','未入款','已入款','待核对'].includes(String(p.status)))throw Error("存款未到账状态无效");
    if(p.limit!==undefined&&(typeof p.limit!=="number"||![20,30,50,100,500].includes(p.limit)))throw Error("分页大小无效");
    if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>1000000))throw Error("页码无效");
    return {...p};
  }
  if(p.action==="providerConfig"){
    const allowed=new Set(["action","rawProvider","canonicalProvider","country","platform","direction","status","offset","limit"]);
    if(Object.keys(p).some(k=>!allowed.has(k)))throw Error("三方归类查询参数无效");
    for(const key of ["rawProvider","canonicalProvider","country","platform"])if(p[key]!==undefined&&(typeof p[key]!=="string"||String(p[key]).length>200||/[\u0000-\u001f]/.test(String(p[key]))))throw Error("三方归类检索值无效");
    if(p.direction!==undefined&&!['all','charge','withdraw'].includes(String(p.direction)))throw Error("三方归类方向无效");
    if(p.status!==undefined&&!['all','assigned','unassigned','conflict'].includes(String(p.status)))throw Error("三方归类状态无效");
    if(p.limit!==undefined&&(typeof p.limit!=="number"||![20,30,50,100,500].includes(p.limit)))throw Error("分页大小无效");
    if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>1000000))throw Error("页码无效");
    return {...p};
  }
  if(p.action==="platformAssignments"){
    const allowed=new Set(["action","team","country","system","platform","status","offset","limit"]);
    if(Object.keys(p).some(k=>!allowed.has(k)))throw Error("团队平台查询参数无效");
    for(const key of ["team","country","system","platform"])if(p[key]!==undefined&&(typeof p[key]!=="string"||String(p[key]).length>200||/[\u0000-\u001f]/.test(String(p[key]))))throw Error("团队平台检索值无效");
    if(p.status!==undefined&&!['all','mapped','unmapped','no_data'].includes(String(p.status)))throw Error("团队平台状态无效");
    if(p.limit!==undefined&&(typeof p.limit!=="number"||![20,30,50,100,500].includes(p.limit)))throw Error("分页大小无效");
    if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>1000000))throw Error("页码无效");
    return {...p};
  }
  if(typeof p.platformId!=="string"||!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(p.platformId))throw Error("请选择真实平台");
  for(const key of ["startAt","endAt"])if(typeof p[key]!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(String(p[key]))||!Number.isFinite(Date.parse(String(p[key]))))throw Error("请填写完整日期及秒");
  const span=Date.parse(String(p.endAt))-Date.parse(String(p.startAt));
  if(span<=0||span>32*86400000)throw Error("查询范围最多31个当地日");
  if(p.direction!==undefined&&!["all","charge","withdraw"].includes(String(p.direction)))throw Error("方向无效");
  if(p.status!==undefined&&!["all","success","pending","failed","rejected","unknown"].includes(String(p.status)))throw Error("状态无效");
  for(const key of ["orderNumber","thirdPartyOrderNumber","memberId","systemOrderId","utr","currency"])if(p[key]!==undefined&&(typeof p[key]!=="string"||String(p[key]).length>200))throw Error("精确检索值过长");
  for(const key of ["providers","channelTypes"])if(p[key]!==undefined&&(!Array.isArray(p[key])||(p[key] as unknown[]).length>200||(p[key] as unknown[]).some(v=>typeof v!=="string"||v.length>200)))throw Error("三方或通道参数无效");
  if(p.limit!==undefined&&(typeof p.limit!=="number"||![20,30,50,100,500].includes(p.limit)))throw Error("分页大小无效");
  if(p.offset!==undefined&&(!Number.isSafeInteger(p.offset)||Number(p.offset)<0||Number(p.offset)>100000000))throw Error("页码无效");
  for(const key of ["amountMin","amountMax"])if(p[key]!==undefined&&(typeof p[key]!=="number"||!Number.isFinite(p[key])||Number(p[key])<0))throw Error("金额范围无效");
  if(p.amountMin!==undefined&&p.amountMax!==undefined&&Number(p.amountMin)>Number(p.amountMax))throw Error("金额范围无效");
  for(const key of ["startAt","endAt"]){const value=String(p[key]);if(new Date(value).toISOString().slice(0,19)!==value.slice(0,19))throw Error("日期或时间无效");}
  return {...p};
}
function isAdminLiveEnvelope(event:MessageEvent,source:Window|null|undefined,channel:string):boolean {
 const d=event.data;return !!source&&!!channel&&event.source===source&&event.origin==="null"&&d&&typeof d==="object"&&!Array.isArray(d)&&d.channel===channel&&typeof d.id==="string"&&/^[a-zA-Z0-9_-]{1,100}$/.test(d.id);
}
export function isAdminLiveMessage(event:MessageEvent,source:Window|null|undefined,channel:string):boolean {
 return isAdminLiveEnvelope(event,source,channel)&&event.data.type===LIVE_REQUEST;
}
function isSubmissionDetail(action:unknown,operation:unknown):boolean {
 return action==='submissionAnalysis'&&(operation==='members'||operation==='memberOrders');
}
function adminLiveTimeoutMessage(action:unknown,mode?:unknown,operation?:unknown):string {
 if(isSubmissionDetail(action,operation))return '明细读取超时，当前筛选已保留';
 if(action==='collectorControl')return '采集管理响应超时，操作结果尚未确认；请刷新状态后核对';
 if(action==='submissionStreak')return '连续提交分析本日计算超时，已完成进度保留，请稍后继续；不能据此判断为0';
 if(action==='catalog')return '平台目录读取超时，请重试读取目录';
 if(action==='pendingOrders')return '代付中订单读取超时，请重试；已显示统计不会清空';
 if(action==='pendingAnalysis')return '代付中分析读取超时，请重试；不能据此判断为0';
 if(action==='autoWithdraw')return '自动出款统计读取超时，请重试；不代表没有数据';
 if(action==='pendingSnapshot')return mode===undefined?'近7天代付中快照读取超时，请重试；不能据此判断为0':'代付中存量读取超时，请重试；不能据此判断为0';
 return ['syncHealth','intakeCoverage'].includes(String(action))?'同步检查超时，请稍后重试；不能据此判断平台没有数据':action==='withdrawReasons'?'该平台当日原因读取超时，请点击重试':['aggregate','collectedData','reportSummary'].includes(String(action))?'读取超时，不代表没有数据；请重试':'读取超时，请缩短日期或选择单个平台后重试';
}
export type AdminLiveAccessDenial = 'session'|'permission';
const sessionDenial=(status:number,code:unknown,message='')=>status===401||['application_session_denied','ip_denied','account_disabled','session_expired','login_required','preview_denied'].some(value=>code===value||message.trim()===value);
class AdminLiveAccessError extends Error {
 readonly code:'ADMIN_LIVE_SESSION_DENIED'|'ADMIN_LIVE_PERMISSION_DENIED';
 constructor(message:string,readonly kind:AdminLiveAccessDenial){super(message);Object.setPrototypeOf(this,new.target.prototype);this.code=kind==='session'?'ADMIN_LIVE_SESSION_DENIED':'ADMIN_LIVE_PERMISSION_DENIED';}
}
const permissionError=(message:string,token:string):Error=>['page_action_denied','channel_status_role_denied','assigned_role_required','role_permission_denied','role_permissions_changed','role_gateway_required','role_archived','role_unavailable','role_management_denied','role_creation_denied','role_grant_exceeds_actor','auto_withdraw_permission_denied','original_rate_permission_denied','security_permission_denied','permission_denied','scope_denied','platform_denied','job_denied','configuration_denied','note_denied'].includes(token.trim())?new AdminLiveAccessError(message,'permission'):Error(message);
async function adminLiveSession(session:DashboardSession):Promise<DashboardSession>{
 try{return await ensureDashboardSession(session)}catch(error){
  if(error instanceof DashboardHttpError&&([401,403].includes(error.status)||['refresh_invalid','session_changed','session_logged_out','profile_denied'].includes(error.code)))throw new AdminLiveAccessError('登录会话已失效，或当前账号未获后台访问授权，请重新验证','session');
  throw error;
 }
}
class AdminLiveReadError extends Error {
 constructor(message:string,readonly code:'57014'|'ADMIN_LIVE_TIMEOUT'|'ADMIN_LIVE_NETWORK'|'PREPARED_READY_RESPONSE_CAPACITY'|'WITHDRAW_REASON_SELECTION_CHANGED'){super(message);Object.setPrototypeOf(this,new.target.prototype);}
}
async function adminLiveFetch(url:string,init:RequestInit):Promise<Response>{
 try{return await fetch(url,init)}catch{
  init.signal?.throwIfAborted();
  throw new AdminLiveReadError('网络连接失败，请重试；已完成结果保留','ADMIN_LIVE_NETWORK');
 }
}
export async function adminLiveRequest(session:DashboardSession,input:unknown,signal?:AbortSignal,roleContext?:{assigned:boolean;page:string},observeSession?:(current:DashboardSession)=>void):Promise<unknown>{
 signal?.throwIfAborted();
 if(roleContext?.assigned&&(typeof roleContext.page!=="string"||!/^[a-z][a-z0-9_]{0,63}$/.test(roleContext.page)))throw Error("当前角色没有此页面或操作权限，请联系管理员");
 const request=validateAdminLiveRequest(input);
 if(request.providerHourMatrix===true&&roleContext?.page!=="time"||request.providerAmountMatrix===true&&roleContext?.page!=="amount")throw Error("成功率矩阵与当前分析页面不匹配");
 const current=await adminLiveSession(session);
 signal?.throwIfAborted();
 if(current.user.id!==session.user.id)throw new AdminLiveAccessError("当前登录账号已改变",'session');
 observeSession?.(current);
 if(request.action==="portalOperationLogs"){
  if(roleContext?.assigned)throw Error("工单操作日志目前仅总管理员可查看");
  const response=await fetch("https://hensem-india-workorder.workdesk-hub.workers.dev/api/owner-operation-logs",{method:"POST",headers:{Authorization:`Bearer ${current.access_token}`,"Content-Type":"application/json"},body:JSON.stringify(Object.fromEntries(Object.entries(request).filter(([key])=>key!=="action"))),signal,cache:"no-store",redirect:"error",credentials:"omit"});
  if(!response.ok){
   if(response.status===401)throw new AdminLiveAccessError("后台登录已失效，请重新登录",'session');
   if(response.status===403){let code:unknown;try{const body=await response.json();code=body?.code??body?.error_code}catch{}
    if(sessionDenial(response.status,code))throw new AdminLiveAccessError("后台访问授权已失效，请重新验证",'session');
    throw new AdminLiveAccessError("当前账号没有此范围的操作日志查看权限",'permission');}
   throw Error("操作日志读取未完成，请重试；不能据此判断没有日志");
  }
  return response.json();
 }
 if(request.action==="collectorControl"){
  const {operation,...fields}=request;delete fields.action;
  // Preserve the fixed human gateway. Old services reject the new shapes
  // as a unit; never retry with fewer fields or a different target state.
  const body=operation==="businessRecords"?{action:"overview",section:"businessRecords"}:
             operation==="requestRestart"||operation==="requestWake"?{action:"setDesired",desiredState:"running",...fields}:
             operation==="setPolicy"?{action:"setDesired",...fields}:{action:operation,...fields};
  const response=await fetch("https://data-center.workdesk-hub.workers.dev/hensem-data-center/api/collector-control",{method:"POST",body:JSON.stringify(body),headers:{Authorization:`Bearer ${current.access_token}`,"Content-Type":"application/json"},signal,cache:"no-store",redirect:"error",credentials:"omit"});
  if(response.status===401)throw new AdminLiveAccessError("登录已失效，请重新登录",'session');
  let data:unknown;try{data=await response.json()}catch{if(response.status===403)throw new AdminLiveAccessError("当前账号没有采集管理操作权限",'permission');throw Error("采集管理服务尚未接通，请完成首次部署后刷新")}
  if(response.status===403){
   const code=data&&typeof data==="object"?(data as {code?:unknown}).code:null;
   if(code==="application_session_denied")throw new AdminLiveAccessError("登录已失效，请重新登录",'session');
   if(code==="ip_denied")throw new AdminLiveAccessError("当前网络未获后台访问授权",'session');
   if(sessionDenial(response.status,code))throw new AdminLiveAccessError("后台访问授权已失效，请重新验证",'session');
   throw new AdminLiveAccessError("当前账号没有采集管理操作权限",'permission');
  }
  if(!response.ok||!data||typeof data!=="object"||(data as {ok?:unknown}).ok!==true){
   if(response.status===409)throw Error("任务状态已被修改，请刷新后核对再操作");
   if(response.status===404||response.status>=500)throw Error("采集管理服务尚未接通或暂不可用，请完成首次部署后刷新");
   throw Error("采集管理操作未确认，请刷新状态后核对");
  }
  return data;
 }
 const base=String(process.env.NEXT_PUBLIC_SUPABASE_URL||"").trim().replace(/\/$/,""),url=new URL(base);
 if(url.protocol!=="https:"||url.origin!==base)throw Error("后台地址配置无效");
 const specialRpc:Record<string,string>={aggregatePrepared:"dashboard_admin_aggregate_prepared",providerSnapshot:"dashboard_admin_provider_snapshot",channelStatus:"dashboard_admin_live_channel_status",analysisOrders:"dashboard_admin_live_analysis_orders",submissionAnalysis:"dashboard_admin_live_submission_analysis",submissionStreak:"dashboard_admin_live_submission_streak",memberDaily:"dashboard_admin_live_member_daily",pendingSnapshot:"dashboard_admin_live_pending_snapshot",pendingAnalysis:"dashboard_admin_live_pending_analysis",pendingOrders:"dashboard_admin_live_pending_orders",depositStatistics:"dashboard_admin_deposit_statistics",workorderRecords:"dashboard_admin_live_workorder_records",intakeCoverage:"dashboard_admin_live_intake_coverage",reportSummary:"dashboard_admin_live_report_summary",syncHealth:"dashboard_admin_live_sync_health",collectedData:"dashboard_admin_live_collected_data",rates:"dashboard_admin_live_rates",ratesSheet:"dashboard_admin_live_rate_sheet",payoutConfig:"dashboard_admin_live_payout_config",autoWithdraw:"dashboard_admin_live_auto_withdraw",withdrawReasons:"dashboard_admin_live_withdraw_reasons",withdrawNote:"dashboard_admin_live_withdraw_note",depositIssues:"dashboard_admin_live_deposit_issues",workorders:"dashboard_admin_live_workorders",providerConfig:"dashboard_admin_live_provider_config",platformAssignments:"dashboard_admin_live_platform_assignments",providerOptions:"dashboard_admin_live_provider_options",configurationAccess:"dashboard_admin_live_configuration_access",configurationWrite:"dashboard_admin_live_configuration_write"};
 const collectedKyc=request.action==="depositStatistics"&&request.section==="kyc";
 const payoutAttempts=request.action==="payoutAttempts";
 const payoutStage=request.action==="payoutStageAnalysis";
 if(payoutStage&&!payoutStagePageAllowed(roleContext?.page,request.operation,request.section))throw Error("出款耗时查询页面无效");
 if(payoutAttempts&&roleContext?.page!=="payout_attempt_failures")throw Error("代付尝试查询页面无效");
 const rpc=payoutStage?"dashboard_payout_stage_analysis_v1":payoutAttempts?"dashboard_payout_attempt_failures":collectedKyc?"dashboard_admin_deposit_kyc":request.action==="aggregate"&&request.view==="drilldown"?"dashboard_admin_live_drilldown":specialRpc[String(request.action)]||"dashboard_admin_live_query";
 if(request.action==="aggregatePrepared"&&!PREPARED_AGGREGATE_PAGES.has(roleContext?.page||""))throw Error("统计页面无效");
 if(request.action==="aggregatePrepared"&&request.readMode!==undefined){
  const page=roleContext?.page||"",requests=request.requests as Record<string,unknown>[];
  if(page==="amount"){
   if(requests.length>20||requests.some(q=>q.successBasis!=="created"||q.currency!=="INR"||q.status!=="all"||
      ["amountMin","amountMax","amountMaxExclusive","durationRange"].some(key=>Object.hasOwn(q,key)))||
      request.responseProfile!==undefined&&request.responseProfile!=="amount-v1")throw Error("金额段只读统计探测参数无效");
  }else{
   const pages=request.responseProfile==="time-v1"?["teamops","teamcountries","teamplatforms","time"]:
    request.responseProfile===undefined?["providers","provider_payout","overview","merchants","teamops","teamcountries","teamplatforms"]:[];
   if(!pages.includes(page))throw Error("只读统计探测页面无效");
  }
 }
 if(request.action==="aggregatePrepared"&&request.responseProfile!==undefined&&!(request.responseProfile==="time-v1"&&["teamops","teamcountries","teamplatforms"].includes(roleContext?.page||""))&&({"time-v1":"time","amount-v1":"amount","latency-v1":"latency"} as Record<string,string>)[String(request.responseProfile)]!==roleContext?.page)throw Error("统计响应范围与页面不符");
 const response=await adminLiveFetch(base+"/rest/v1/rpc/"+(roleContext?.assigned&&!collectedKyc&&!payoutAttempts&&!payoutStage?"dashboard_admin_execute":rpc),{method:"POST",body:JSON.stringify(collectedKyc||payoutAttempts||payoutStage?{p_page:payoutStage?roleContext?.page:payoutAttempts?"payout_attempt_failures":roleContext?.assigned?roleContext.page:null,p_request:Object.fromEntries(Object.entries(request).filter(([key])=>key!=="action"))}:roleContext?.assigned?{p_page:roleContext.page,p_request:request}:request.action==="aggregatePrepared"?{p_page:roleContext?.page,p_request:Object.fromEntries(Object.entries(request).filter(([key])=>key!=="action"))}:{p_request:specialRpc[String(request.action)]?Object.fromEntries(Object.entries(request).filter(([key])=>key!=="action")):request}),headers:{Authorization:`Bearer ${current.access_token}`,apikey:String(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY||""),"Content-Type":"application/json"},signal,cache:"no-store",redirect:"error"});
 if(!response.ok){let code="",serverCode="",queryCancelled=false;try{const body=await response.json();code=typeof body.message==='string'?body.message:'';serverCode=typeof body.code==='string'?body.code:typeof body.error_code==='string'?body.error_code:'';queryCancelled=body.code==='57014'}catch{}
 // The exact ready-only response limit is a bounded transport miss; other
 // capacity, permission and query errors must never be downgraded.
 if([400,500].includes(response.status)&&request.action==="aggregatePrepared"&&request.readMode==="ready-only-v1"&&serverCode==="54000"&&code==="prepared_ready_response_capacity")throw new AdminLiveReadError("已准备统计响应较大，改为分批读取","PREPARED_READY_RESPONSE_CAPACITY");
 // Only trusted HTTP status and known server tokens revoke access, never arbitrary error text.
 if(sessionDenial(response.status,serverCode,code))throw new AdminLiveAccessError("正式数据读取未获授权，或会话已失效",'session');
 if(code==='page_action_denied'||serverCode==='page_action_denied')throw permissionError("当前页面不支持此查询，请重新加载后重试",'page_action_denied');
 if(/role_|permission_denied/.test(code))throw permissionError("当前角色没有此页面或操作权限，请联系管理员",code);
 if(/note_conflict/.test(code))throw Error("该日备注已被修改，请取消后重新打开核对；当前输入已保留");
 if(/note_denied/.test(code))throw permissionError("当前账号没有自动出款备注编辑权限",code);
 if(/note_date_unavailable/.test(code))throw Error("所选日期没有该平台的出款记录，请选择有数据的日期");
 if(/configuration_conflict/.test(code))throw Error("归类已被其他人修改，请刷新后再保存");
 if(request.action==="workorderRecords"&&/scope_denied|preview_denied/.test(code))throw permissionError("当前账号没有此范围的工单查看权限",code);
 if(["pendingSnapshot","pendingAnalysis","pendingOrders"].includes(String(request.action))&&/scope_denied|preview_denied|platform_denied/.test(code))throw permissionError("当前账号没有此范围的代付中查看权限",code);
 if(["pendingSnapshot","pendingAnalysis","pendingOrders"].includes(String(request.action))&&/mixed_currency/.test(code))throw Error("请选择同一币种的平台查看代付中快照");
 if(request.action==="submissionStreak"&&/job_expired|streak_expired|analysis_expired/.test(code))throw Error("连续提交分析已过期，请重新查询");
 if(request.action==="submissionStreak"&&/job_busy|streak_busy|analysis_busy|55P03/.test(code))throw Error("连续提交分析正在计算，请稍后继续");
 if(request.action==="submissionStreak"&&/analysis_not_ready/.test(code))throw Error("连续提交分析尚未完成，请继续计算后查看结果");
 if(request.action==="submissionStreak"&&/analysis_nonce_conflict/.test(code))throw Error("连续提交分析筛选已改变，请重新查询");
 if(request.action==="submissionStreak"&&/analysis_job_limit|analysis_day_limit/.test(code))throw Error("连续提交分析任务较多，请稍后继续已开始的查询");
 if(request.action==="submissionStreak"&&/scope_denied|preview_denied|platform_denied|job_denied/.test(code))throw permissionError("当前账号没有此平台或分析任务的查看权限",code);
 if(isSubmissionDetail(request.action,request.operation)){
  const denial=[code,serverCode].find(value=>value==='scope_denied'||value==='platform_denied');
  if(denial)throw permissionError('当前账号没有此范围的刷单明细权限',denial);
 }
 if(/configuration_denied|scope_denied/.test(code))throw permissionError("当前账号没有此范围的归类权限",code);
 if(/mapping_not_found|invalid_classification/.test(code))throw Error("归类来源或国家配置已改变，请刷新后重试");
 if([401,403].includes(response.status))throw new AdminLiveAccessError("正式数据读取未获授权，或会话已失效",'session');
 if(isSubmissionDetail(request.action,request.operation)&&serverCode==='55P03')throw Error('明细查询繁忙，请稍后重试');
 if(request.action==="intakeCoverage"&&request.operation==="orderCatalog"&&code==="invalid_coverage_request")throw Error("订单采集目录操作暂不支持");
 if(request.durationVersion===2&&code==="invalid_request")throw Error("到账时效统计接口尚未更新，请更新后重试");
 // A retired reason selection is recoverable within the current drawer, never an empty result.
 if(response.status===400&&serverCode==='22023'&&code==='withdraw_reason_selection_changed'&&request.action==='withdrawReasons'&&['blockingVariants','blockingOrders'].includes(String(request.kind)))throw new AdminLiveReadError('原因分类已更新，请返回原因列表重新选择。','WITHDRAW_REASON_SELECTION_CHANGED');
 if(serverCode==="22023"&&code==="PANDA_COVERAGE_INCOMPLETE")throw Error("熊猫创建时段未核齐，请到订单列表查看回执和缺单情况。提现仅含已审核列表。");
 if(/unsupported_filter/.test(code))throw Error("此来源未提供该检索字段，请清空该字段后查询");
 // Preserve only this explicit SQLSTATE, after all permission mappings. Text
 // mentioning a timeout is not evidence of a database query cancellation.
 if(queryCancelled)throw new AdminLiveReadError(adminLiveTimeoutMessage(request.action,request.mode,request.operation),'57014');
 if(/timeout|57014/i.test(code)||response.status===504)throw new AdminLiveReadError(adminLiveTimeoutMessage(request.action,request.mode,request.operation),'ADMIN_LIVE_TIMEOUT');
 throw Error("正式数据查询未完成，请重试；不能据此判断没有数据");}
 if(payoutStage&&request.operation==="submissionReference")return validateSubmissionReference(await response.json(),request);
 return response.json();
}
export function installAdminLiveBridge(options:{source:()=>Window|null|undefined;channel:()=>string;session:DashboardSession|(()=>DashboardSession);target?:Window;roleAccess?:()=>DashboardRoleAccess|null;cancelPendingOnDispose?:boolean;onAccessDenied?:(kind:AdminLiveAccessDenial)=>void}):()=>void{
 type Pending={id:string;request:unknown;page:string;source:Window;channel:string;deadline:number;timer?:ReturnType<typeof setTimeout>;controller?:AbortController;settled:boolean};
 const target=options.target||window,active=new Map<string,Pending>(),queued=new Map<string,Pending>();let closed=false,authoritySequence=0;
 let latestAuthority:{sequence:number;userId:string;token:string}|null=null;
 const current=(item:Pending)=>!closed&&item.source===options.source()&&item.channel===options.channel();
 const post=(item:Pending,payload:Record<string,unknown>)=>{if(current(item))try{item.source.postMessage({type:LIVE_RESPONSE,id:item.id,channel:item.channel,...payload},"*")}catch{/* The frame may close while a request settles. */}};
 const finish=(item:Pending,payload:Record<string,unknown>)=>{if(item.settled)return;item.settled=true;clearTimeout(item.timer);post(item,payload)};
 const stop=(item:Pending,timeout=false)=>{
   if(item.settled)return;
   queued.delete(item.id);
   const request=item.request as Record<string,unknown>|undefined;
   finish(item,{error:timeout?adminLiveTimeoutMessage(request?.action,request?.mode,request?.operation):"查询已取消",code:timeout?"ADMIN_LIVE_TIMEOUT":"ADMIN_LIVE_CANCELLED"});
   item.controller?.abort();
   drain();
 };
 const run=async(item:Pending)=>{
   if(!current(item)||item.settled){clearTimeout(item.timer);return;}
   if(Date.now()>=item.deadline){stop(item,true);return;}
   const controller=new AbortController();item.controller=controller;active.set(item.id,item);
   const inputSession=typeof options.session==='function'?options.session():options.session,sequence=++authoritySequence;let verifiedSession=inputSession;
   const observeSession=(current:DashboardSession)=>{verifiedSession=current;if(!item.settled&&thisDocument()&&(!latestAuthority||sequence>=latestAuthority.sequence))latestAuthority={sequence,userId:current.user.id,token:current.access_token}};
   const thisDocument=()=>current(item)&&!controller.signal.aborted;
   const sameAuthority=()=>{const latest=typeof options.session==='function'?options.session():options.session;return latest.user.id===verifiedSession.user.id&&(latest.access_token===inputSession.access_token||latest.access_token===verifiedSession.access_token)&&(!latestAuthority||latestAuthority.userId===verifiedSession.user.id&&latestAuthority.token===verifiedSession.access_token)};
   try{
    if((item.request as {action?:unknown;section?:unknown})?.action==="depositStatistics"&&(item.request as {section?:unknown}).section==="recovery"){
     const request=validateAdminLiveRequest(item.request),access=options.roleAccess?.();
     const required=["view","query",...(request.view==="details"?["detail"]:[]),...(request.export===true?["export"]:[])];
     if(item.page!=="deposit_statistics"||!access?.canView||!(access.mode==="owner"||access.mode==="assigned"&&required.every(key=>access.permissions.includes("deposit_statistics."+key))))throw Error("当前账号没有补单核对或导出权限");
    }
    const matrix=item.request as {providerHourMatrix?:unknown;providerAmountMatrix?:unknown}|undefined;
    if(matrix?.providerHourMatrix===true||matrix?.providerAmountMatrix===true){
     const access=options.roleAccess?.();
     if(item.page!==(matrix.providerAmountMatrix===true?"amount":"time")||!access?.canView||access.mode==="assigned"&&!["view","query","detail"].every(action=>access.permissions.includes(item.page+"."+action)))
       throw permissionError("当前账号没有此页面的成功率明细权限","role_denied");
    }
    if((item.request as {action?:unknown})?.action==="aggregatePrepared"){
     const request=validateAdminLiveRequest(item.request),access=options.roleAccess?.();
     const detail=(request.requests as Record<string,unknown>[]).some(q=>q.view==="drilldown");
     if(!PREPARED_AGGREGATE_PAGES.has(item.page)||!access?.canView||access.mode==="assigned"&&!["view","query",...(detail?["detail"]:[])].every(key=>access.permissions.includes(item.page+"."+key)))throw permissionError("当前角色没有此页面的统计查询权限","role_denied");
    }
    if((item.request as {action?:unknown})?.action==="providerSnapshot"){
     const request=validateAdminLiveRequest(item.request),access=options.roleAccess?.();
     if(item.page!=="providers"||!access?.canView||access.mode==="assigned"&&!["view","query",...(request.export===true?["export"]:[])].every(key=>access.permissions.includes("providers."+key)))throw Error("当前账号没有快照核验权限");
    }
    const assertPayoutReportAccess=()=>{
     const request=item.request as {action?:unknown;operation?:unknown;section?:unknown};
     const stage=request?.action==="payoutStageAnalysis";
     if(!stage&&request?.action!=="payoutAttempts")return;
     const access=options.roleAccess?.(),required=["view","query",...(request.operation==="summary"||stage&&request.operation==="submissionReference"?[]:["detail"])];
     const report=stage?"payout_stage_analysis":"payout_attempt_failures",pages=stage&&item.page==="auto_withdraw"?[report,item.page]:[report];
     if(!pages.includes(item.page)||stage&&!payoutStagePageAllowed(item.page,request.operation,request.section)||!access?.canView||!(access.mode==="owner"||access.mode==="assigned"&&pages.every(page=>required.every(key=>access.permissions.includes(page+"."+key)))))throw permissionError("当前账号没有此页面或明细权限","role_denied");
    };
    assertPayoutReportAccess();
    if((item.request as {action?:unknown})?.action==="collectorControl"){
     const request=validateAdminLiveRequest(item.request),access=options.roleAccess?.(),permission=request.operation==="overview"||request.operation==="businessRecords"?"view":"edit";
     if(request.operation==="businessRecords"&&access?.mode!=="owner")throw Error("当前账号无法查看业务记录");
     if(item.page!=="collector_control"||!access?.canView||!(access.mode==="owner"||access.mode==="assigned"&&access.permissions.includes("collector_control.view")&&access.permissions.includes("collector_control."+permission)))throw Error("当前账号没有采集管理操作权限");
    }
    const result=await adminLiveRequest(inputSession,item.request,controller.signal,{assigned:options.roleAccess?.()?.mode==="assigned",page:item.page},observeSession);
    assertPayoutReportAccess();
    if((item.request as {action?:unknown}).action==="collectorControl"&&(item.request as {operation?:unknown}).operation==="businessRecords"){
     const access=options.roleAccess?.();
     if(!access?.canView||access.mode!=="owner")throw Error("业务记录查看权限已变更");
    }
    if(Date.now()>=item.deadline)stop(item,true);
    // Token rotation within one account does not invalidate a successful read.
    // An old account must never deliver its data into the current document.
    else if((typeof options.session==='function'?options.session():options.session).user.id!==verifiedSession.user.id)finish(item,{error:'登录账号已更新，请重新查询',code:'ADMIN_LIVE_CANCELLED'});
    else finish(item,{result})}
   catch(e){if(Date.now()>=item.deadline)stop(item,true);else if(e instanceof AdminLiveAccessError&&current(item)&&!item.settled&&!controller.signal.aborted){
     if(!sameAuthority()){finish(item,{error:'登录会话已更新，请重新查询',code:'ADMIN_LIVE_CANCELLED'});return;}
     finish(item,{error:e.message,code:e.code});
     // Close the entire document epoch before any queued read or denial callback can run.
     dispose();try{options.onAccessDenied?.(e.kind)}catch{/* The denied bridge stays closed even if its host unmounts. */}
    }else finish(item,{error:e instanceof Error?e.message:"读取失败",...(e instanceof AdminLiveReadError?{code:e.code}:{})})}
   finally{clearTimeout(item.timer);if(active.get(item.id)===item)active.delete(item.id);drain()}
 };
 const drain=()=>{
   while(!closed&&active.size<4&&queued.size){const next=queued.values().next();if(next.done||!next.value)break;const item=next.value as Pending;queued.delete(item.id);if(!current(item)){clearTimeout(item.timer);item.settled=true;continue;}void run(item)}
 };
 const receive=(event:MessageEvent)=>{
   if(closed||!isAdminLiveEnvelope(event,options.source(),options.channel()))return;
   const {id,request,type}=event.data;
   if(type===LIVE_CANCEL){
     if(Object.keys(event.data).some(key=>!["type","id","channel","reason"].includes(key))||event.data.reason!==undefined&&!["cancelled","timeout"].includes(event.data.reason))return;
     const item=active.get(id)||queued.get(id);if(item)stop(item,event.data.reason==="timeout");return;
   }
   if(type!==LIVE_REQUEST||active.has(id)||queued.has(id))return;
   const now=Date.now(),supplied=event.data.deadline;
   const item:Pending={id,request,page:typeof event.data.page==="string"&&/^[a-z][a-z0-9_]{0,63}$/.test(event.data.page)?event.data.page:"",source:event.source as Window,channel:options.channel(),deadline:now+LIVE_REQUEST_TIMEOUT_MS,settled:false};
   if(supplied!==undefined&&(!Number.isSafeInteger(supplied)||supplied<=0)){finish(item,{error:"查询期限无效"});return;}
   if(supplied!==undefined)item.deadline=Math.min(item.deadline,supplied);
   if(item.deadline<=now){stop(item,true);return;}
   if(active.size>=4&&queued.size>=8){finish(item,{error:"同时查询过多，请等待当前查询完成"});return;}
   // One deadline covers queueing, auth refresh, transport and response parsing.
   item.timer=setTimeout(()=>stop(item,true),item.deadline-now);
   if(active.size>=4){queued.set(id,item);return;}
   void run(item);
 };
 const dispose=()=>{if(closed)return;if(options.cancelPendingOnDispose)for(const item of [...active.values(),...queued.values()])finish(item,{error:"连接正在重新验证，请稍后重试",code:"ADMIN_LIVE_CANCELLED"});closed=true;target.removeEventListener("message",receive);for(const item of [...active.values(),...queued.values()]){item.settled=true;clearTimeout(item.timer);item.controller?.abort()}active.clear();queued.clear()};
 target.addEventListener("message",receive);
 return dispose;
}
const retiredAdminRoutes: Record<string, string> = {
 deposit_tracking: "workorders",
 deposit_statistics: "workorders",
 channelquality: "providers",
};
function currentAdminRoute(page:string):string {
 return Object.prototype.hasOwnProperty.call(retiredAdminRoutes,page) ? retiredAdminRoutes[page] : page;
}
// A hash route only selects presentation. The host's existing active-account
// and preview-grant checks still run before any document or data is returned.
export function adminPreviewPageFromHash(hash:unknown):string|null {
 if(typeof hash!=="string")return null;
 const match=/^#(?:admin|owner-admin-preview)(?:\/([a-z][a-z0-9_-]{0,63}))?$/.exec(hash);
 return match?currentAdminRoute(match[1]||"overview"):null;
}
export function adminPreviewPageUrl(page:unknown,location:{origin:string;pathname?:string}):string {
 if(typeof page!=="string"||!/^[a-z][a-z0-9_-]{0,63}$/.test(page))return "";
 const origin=new URL(location.origin),pathname=location.pathname||"/";
 if(!/^https?:$/.test(origin.protocol)||origin.origin!==location.origin
   ||!pathname.startsWith("/")||/[\\\u0000-\u001f\u007f?#]/.test(pathname))throw Error("后台页面来源无效");
 const target=new URL(pathname,origin);
 if(target.origin!==origin.origin||target.username||target.password)throw Error("后台页面来源无效");
 target.hash="admin/"+currentAdminRoute(page);
 return target.href;
}
export function makeAdminLiveDocument(html:string,channel:string,roleAccess?:DashboardRoleAccess,dataScope?:{mode:"all"|"selected";identity:string}):string{
 const encode=(value:string|Record<string,string>)=>JSON.stringify(value).replace(/</g,"\\u003c").replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029");
 const origin=typeof window!=="undefined"?window.location?.origin:"";
 if(!origin||!/^https?:$/.test(new URL(origin).protocol)||new URL(origin).origin!==origin)throw Error("后台页面来源无效");
 const pageBase=adminPreviewPageUrl("overview",window.location).split("#")[0];
 const initialPage=adminPreviewPageFromHash(window.location.hash)||"overview";
 const providerSnapshotShadow=/(?:^|[?&])providerSnapshotShadow=1(?:&|$)/.test(window.location.search||"");
 const script=`<script>(function(){
 const channel=${encode(channel)},hostOrigin=${encode(origin)},requests=new Map();let seq=0,accessDeniedCode='';
 const error=(message,code)=>{const value=Error(message);value.code=code;if(code==='ADMIN_LIVE_CANCELLED')value.name='AbortError';return value};
 const release=id=>{const q=requests.get(id);if(!q)return null;requests.delete(id);clearTimeout(q.timer);if(q.signal&&q.abort)q.signal.removeEventListener('abort',q.abort);return q};
 const cancel=(id,timeout=false)=>{const q=release(id);if(!q)return;try{parent.postMessage({type:'${LIVE_CANCEL}',channel,id,reason:timeout?'timeout':'cancelled'},hostOrigin)}catch{}q.reject(error(timeout?'正式数据读取超时，请重试':'查询已取消',timeout?'ADMIN_LIVE_TIMEOUT':'ADMIN_LIVE_CANCELLED'))};
 window.HENSEM_PRODUCTION=true;
 window.HENSEM_PREPARED_READY_ONLY=true;
 window.HENSEM_AMOUNT_READY_ONLY=true;
 window.HENSEM_PROVIDER_SNAPSHOT_SHADOW=${providerSnapshotShadow};
 window.hensemRoleAccess=${JSON.stringify(roleAccess||{mode:"legacy",permissions:[],canView:true}).replace(/</g,"\\u003c")};
 window.hensemDataScope=${JSON.stringify({mode:dataScope?.mode==="all"?"all":"selected",identity:typeof dataScope?.identity==="string"?dataScope.identity.slice(0,1000):"unverified"}).replace(/</g,"\\u003c").replace(/\u2028/g,"\\u2028").replace(/\u2029/g,"\\u2029")};
 const retiredAdminRoutes=${encode(retiredAdminRoutes)};
 const isRetiredRoute=page=>Object.prototype.hasOwnProperty.call(retiredAdminRoutes,page);
 window.hensemRoleAllowed=function(page,action='view'){const access=window.hensemRoleAccess;if(page==='collector_control'||page==='channel_status'||page==='payout_attempt_failures'||page==='payout_stage_analysis')return access.canView===true&&(access.mode==='owner'||access.mode==='assigned'&&access.permissions.includes(page+'.view')&&access.permissions.includes(page+'.'+action));return !isRetiredRoute(page)&&access.canView===true&&(access.mode!=='assigned'||access.permissions.includes(page+'.view')&&access.permissions.includes(page+'.'+action))};
 window.hensemAdminInitialPage=${encode(initialPage)};
 // No arbitrary URL, host query string or authentication fragment crosses the
 // frame boundary. The menu independently validates its allowed page IDs.
 window.hensemAdminPageUrl=function(page){return typeof page==='string'&&/^[a-z][a-z0-9_-]{0,63}$/.test(page)?${encode(pageBase)}+'#admin/'+(isRetiredRoute(page)?retiredAdminRoutes[page]:page):''};
 window.hensemLiveRequest=function(request,options={}){return new Promise((resolve,reject)=>{
   if(accessDeniedCode){reject(error('后台访问权限已改变，请重新验证',accessDeniedCode));return;}
   // Configuration batches continue while the user browses another page. Keep
   // their original permission context; the server still checks this page and action.
   const page=request?.action==='payoutConfig'?'payout_config':window.hensemCurrentAdminPage?.()||window.hensemAdminInitialPage;
   const operation=(request?.action==='depositStatistics'&&request.section==='recovery'||request?.action==='providerSnapshot')&&request.export===true?'export':request?.action==='collectorControl'?(request.operation==='overview'||request.operation==='businessRecords'?'view':'edit'):request?.action==='withdrawNote'?'edit':request?.action==='configurationWrite'?(request.operation==='grant'?'grant':'edit'):['catalog','providerOptions','configurationAccess'].includes(request?.action)?'view':'query';
   if(request?.action==='payoutAttempts'&&page!=='payout_attempt_failures'){reject(error('代付尝试查询页面无效','ROLE_DENIED'));return;}
   if(request?.action==='payoutStageAnalysis'&&(!(${payoutStagePageAllowed.toString()})(page,request.operation,request.section)||!window.hensemRoleAllowed('payout_stage_analysis','query')||request.operation==='details'&&!window.hensemRoleAllowed('payout_stage_analysis','detail'))){reject(error('当前账号没有出款耗时分析权限','ROLE_DENIED'));return;}
   if(request?.action==='providerSnapshot'&&page!=='providers'){reject(error('快照核验仅在代收汇总页面可用','ROLE_DENIED'));return;}
   if(request?.action==='collectorControl'&&request.operation==='businessRecords'&&window.hensemRoleAccess?.mode!=='owner'){reject(error('当前账号无法查看业务记录','ROLE_DENIED'));return;}
   if(request?.action==='collectorControl'&&page!=='collector_control'){reject(error('采集管理页面无效','ROLE_DENIED'));return;}
   if(request?.providerHourMatrix===true&&page!=='time'||request?.providerAmountMatrix===true&&page!=='amount'){reject(error('成功率矩阵与当前分析页面不匹配','ROLE_DENIED'));return;}
   if(!window.hensemRoleAllowed(page,operation)){reject(error('当前角色没有此页面或操作权限','ROLE_DENIED'));return;}
   const detail=request?.action==='payoutStageAnalysis'&&request.operation==='details'||request?.action==='payoutAttempts'&&request.operation!=='summary'||request?.action==='aggregatePrepared'&&request.requests?.some(q=>q.view==='drilldown')||['details','query','analysisOrders','pendingOrders'].includes(request?.action)||['submissionAnalysis','submissionStreak'].includes(request?.action)&&['members','memberOrders'].includes(request.operation)||request?.action==='aggregate'&&request.view==='drilldown'||request?.action==='workorderRecords'&&['detail','orderDetail'].includes(request.operation)||request?.action==='depositStatistics'&&(request.section==='details'||request.section==='kyc'&&request.dimension==='orders'||request.section==='recovery'&&request.view==='details')||request?.action==='depositIssues'&&page==='deposit_statistics';
   if(detail&&!window.hensemRoleAllowed(page,'detail')){reject(error('当前角色没有查看明细权限','ROLE_DENIED'));return;}

   const signal=options.signal;if(signal&&signal.aborted){reject(error('查询已取消','ADMIN_LIVE_CANCELLED'));return;}
   const id='live_'+(++seq),deadline=Date.now()+${LIVE_REQUEST_TIMEOUT_MS};
   const q={resolve,reject,request,signal,deadline,abort:()=>cancel(id),timer:null};requests.set(id,q);
   q.timer=setTimeout(()=>cancel(id,true),${LIVE_REQUEST_TIMEOUT_MS});if(signal)signal.addEventListener('abort',q.abort,{once:true});
   try{parent.postMessage({type:'${LIVE_REQUEST}',channel,id,request,page,deadline},hostOrigin)}catch(e){release(id);reject(e)}
 })};
 // Navigation cancels read requests only; an in-flight edit must keep its outcome.
 window.hensemLiveCancelRequests=function(actions){let count=0;for(const [id,q]of [...requests]){if(['configurationWrite','withdrawNote'].includes(q.request&&q.request.action)||q.request?.action==='collectorControl'&&!['overview','businessRecords'].includes(q.request.operation))continue;if(Array.isArray(actions)&&!actions.includes(q.request&&q.request.action))continue;cancel(id);count++;}return count};
 addEventListener('message',event=>{const data=event.data;if(event.source!==parent||event.origin!==hostOrigin||!data||data.type!=='${LIVE_RESPONSE}'||data.channel!==channel||typeof data.id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(data.id))return;const pending=requests.get(data.id);if(!pending)return;if(Date.now()>=pending.deadline){cancel(data.id,true);return;}const q=release(data.id);if(data.error&&['ADMIN_LIVE_SESSION_DENIED','ADMIN_LIVE_PERMISSION_DENIED'].includes(data.code)){accessDeniedCode=data.code;window.hensemRoleAccess={mode:'assigned',canView:false,permissions:[]};window.hensemDataScope={mode:'selected',identity:''};}data.error?q.reject(error(data.error,data.code)):q.resolve(data.result)});
})();</script>`;
 return html.replace(/(<!doctype html>)/i,"$1"+script);
}
