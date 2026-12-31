/* A business-facing intake view. Catalog metadata never implies that orders exist. */
(function(root){
 'use strict';
 const directions={charge:'代收',withdraw:'代付',payout_config:'自动出款配置'};
 const labels={orders:'订单',lg_orders:'LG订单',lg_success:'经营日报',collection_success:'成功数据快照',volume:'三方金额 / 笔数日报',panda_success:'成功率日报',auto:'自动出款日报',newar_third_party_volume:'三方日报',newar_auto_withdraw_bundle:'自动出款日报',ar_config:'AR 自动出款配置',panda_config:'熊猫自动出款配置',wg_config:'WG 自动出款配置',newar_config:'新 AR 自动出款配置',game66_config:'自动出款配置'};
 const metricLabels={amount:'金额',count:'笔数',success:'成功笔数',successAmount:'成功金额',unknown:'未知状态笔数',failed:'失败笔数',rejected:'驳回笔数',auto:'自动出款笔数',manual:'人工笔数',avgSeconds:'平均用时（秒）'};
 const configs=new Set(['ar_config','panda_config','wg_config','newar_config','game66_config']);
 const reports=new Set(['lg_orders','lg_success','collection_success','volume','panda_success','auto','newar_third_party_volume','newar_auto_withdraw_bundle']);
 const maxCoverageDays=93;
 const normalizeDirection=value=>({recharge:'charge',deposit:'charge','代收':'charge',payout:'withdraw','代付':'withdraw',config:'payout_config'})[value]||value;
 root.HensemLiveCollectedData={create({L,E,C,N,table,box,request,render,onQuery,onDraft,canQuery=()=>true}){
  const S={rows:[],loaded:false,busy:false,error:'',serial:0,team:'all',country:'all',query:'',page:1,detail:null,detailRows:null,detailError:'',detailBusy:false,detailSerial:0,offset:0,from:'',to:'',rangeFrom:null,rangeTo:'',dataset:'all',status:'all',coverage:{},coverageBusy:false,coverageSerial:0,coverageError:'',coverageCheckedAt:'',coverageTotal:0,coverageDone:0,coverageFailed:[],coverageApplied:null,coverageDirty:false,expanded:{}};
  const initialState={...S};
  let coverageController=null,coverageDrain=null;
  function abortCoverage(){
    coverageController?.abort();
    coverageController=null;
  }
  function pauseCoverage(){
    if(!S.coverageBusy)return;
    S.coverageSerial++;
    abortCoverage();
    S.coverageBusy=false;
    S.coverageDirty=true;
  }
  const identity=row=>root.HensemLiveReportData?.normalizeIdentity(row)||row;
  const identityKey=row=>root.HensemLiveReportData?.identityKey(row)||JSON.stringify([row.identityCountry??row.country,row.name]);
  const platformRows=()=>[...(L.catalog||[]),...(L.withdrawCatalog||[])].filter(p=>p.name&&!['胖虎巴西','BR_PANGHU','PANGHU BRAZIL'].includes(String(p.name).toUpperCase())).map(p=>({...p,dataset:'catalog',name:p.name,country:p.country,rawCountry:p.rawCountry??p.country,rawPlatform:p.sourceName||(String(p.source||'').toLowerCase()==='wg'?p.source_name:null)||p.name,team:p.team||'待归类',system:p.source,platformId:p.id}));
  const allRows=()=>[...platformRows(),...S.rows];
  function groups(){const map=new Map();for(const raw of allRows()){const r=identity(raw),key=identityKey(r);if(!map.has(key))map.set(key,{team:r.team||'待归类',country:r.country,name:r.name,feeds:[]});const g=map.get(key);g.feeds.push(r);const teams=[...new Set(g.feeds.map(f=>f.team).filter(t=>t&&!['待归类','__unassigned__'].includes(t)))];g.team=teams.length===1?teams[0]:teams.length>1?'归属待核对':'待归类'}return [...map.values()].sort((a,b)=>(a.team+' '+a.country+' '+a.name).localeCompare(b.team+' '+b.country+' '+b.name))}
  const countrySelectable=value=>root.HensemLiveReportData?.countrySelectable?.(value)!==false;
  function filtered(){if(!countrySelectable(S.country))return [];const q=S.query.trim().toLocaleLowerCase();return groups().filter(g=>(S.team==='all'||g.team===S.team)&&(S.country==='all'||g.country===S.country)&&(!q||[g.name,g.team,g.country,...g.feeds.map(f=>f.rawPlatform)].join(' ').toLocaleLowerCase().includes(q)))}
  const eligible=f=>f.dataset==='orders'||reports.has(f.dataset)||configs.has(f.dataset);
  function feedDirections(f){if(!eligible(f))return [];if(configs.has(f.dataset))return ['payout_config'];const explicit=Array.isArray(f.directions)?f.directions:Array.isArray(f.capabilities)?f.capabilities:f.direction?[f.direction]:[];const found=[...new Set(explicit.map(normalizeDirection).filter(d=>['charge','withdraw'].includes(d)))];if(found.length)return found;if(f.dataset==='collection_success')return ['charge'];if(['auto','newar_auto_withdraw_bundle'].includes(f.dataset))return ['withdraw'];return []}
  function sourceLabel(f){const p=f.provenance||{};return p.kind==='google_sheets'?'源日报（原来源标签：'+String(f.system||'REPORT')+' / google_sheets；传输方式待核对）':p.kind==='direct'?'直接写入 Supabase':p.kind==='mixed'?'直传 / Google 表格混合':p.kind==='google_sheets_live'?'Google 表格':'来源链路待核对'}
  const stamp=f=>'<small class="muted">源日期：'+E(f.lastDate||'未提供')+'<br>'+(f.dataset==='orders'?'此条同步：':'最近同步：')+E(f.updatedAt||'未提供')+'</small>';
  const readableSource=f=>f.dataset!=='volume'||[undefined,null,'direct','google_sheets','unknown'].includes(f.provenance?.kind);
  function clearDetail(){S.detailSerial++;S.detail=null;S.detailRows=null;S.detailError='';S.detailBusy=false}
  function platformFor(f){return (L.catalog||[]).find(p=>f.platformId&&p.id===f.platformId||identityKey({...p,name:''})===identityKey({...f,name:''})&&[p.name,p.sourceName,...(String(p.source||'').toLowerCase()==='wg'?[p.source_name]:[])].filter(Boolean).some(n=>n===f.name||n===f.rawPlatform)&&(!f.system||String(p.source).replace(/_/g,'').toLowerCase()===String(f.system).replace(/_/g,'').toLowerCase()))}
  const statusNames={complete:'已完整',zero_complete:'零笔已确认',received:'已收到 · 未证实完整',partial:'部分收到',pending:'采集中',failed:'采集失败',not_started:'未见采集任务',not_received:'未收到',not_expected:'接入前 · 不计缺失',unverified:'待核对'};
  const coverageStatuses=new Set(Object.keys(statusNames));
  const notes={yash_created_windows_complete:'创建日采集窗口已全部核验',yash_created_windows_zero_confirmed:'创建日完整采集，已确认零订单',yash_created_windows_incomplete:'已收到创建订单，完整采集窗口待核验',duoli_updated_stream_only:'提现仅收到更新时间流，创建日完整性未确认',duoli_created_windows_status_unverified:'充值已收到实时创建订单，源状态覆盖尚未核验',source_full_day_not_published:'已有记录，尚无整日完整发布证明',no_daily_report_received:'未收到当日日报',no_created_orders_received:'未收到该创建日订单',no_daily_configuration_snapshot:'未收到当日配置快照',configuration_history_unavailable:'来源只保留当前配置，不能核实历史日期',source_timezone_unknown:'来源时区不明确，不能判断当地日期',source_collection_failed:'来源任务失败，已收到记录仍保留',source_task_not_finished:'任务尚未完成',unsupported_source:'该来源暂不能逐日核实',before_onboarding:'早于已确认接入日期，不计缺失',before_verified_launch:'早于已确认接入日期，不计缺失',source_direction_unknown:'来源未区分业务方向，不能核实逐日状态',only_success_day_records_received:'仅有该日成功记录，未见该创建日订单',no_collection_run_evidence:'未见该日采集任务或记录',source_counts_not_verified:'来源总数尚未核对，不能确认收齐',source_task_state_unknown:'采集任务状态待核对',source_created_counts_reconciled:'创建总数及渠道分组已核对',source_created_count_mismatch:'创建笔数与完整日快照不一致',source_created_channel_mismatch:'创建渠道分组与完整日快照不一致',source_snapshot_invalid:'日快照未通过完整性核验',source_completed_zero_rows:'来源完整任务已发布，确认零笔',source_day_task_completed:'整日完整任务已发布且来源笔数核对一致',completed_zero_conflicts_with_records:'零笔任务与现存记录冲突，需核对',source_snapshot_not_published:'完整快照尚未发布',records_received_completeness_unverified:'已收到记录，尚无整日收齐证明',published_records_not_received:'任务已发布，但未见对应正式订单，需核对'};
  const validDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  function fallbackEnd(){const d=new Date();d.setDate(d.getDate()-1);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')}
  function scopeFeeds(){return filtered().flatMap((g,i)=>g.feeds.map((f,j)=>({g,f,i,j})).filter(({f})=>f.id&&eligible(f)&&(S.dataset==='all'||f.dataset===S.dataset)))}
  function defaults(){
   const to=S.rows.map(f=>f.defaultEnd).filter(validDate).sort().at(-1)||fallbackEnd();
   const firstDay='2026-09-01';
   if(to<=firstDay)return {from:to,to};
   const rollingStart=new Date(Date.parse(to+'T00:00:00Z')-(maxCoverageDays-1)*86400000).toISOString().slice(0,10);
   return {from:rollingStart>firstDay?rollingStart:firstDay,to};
  }
  function dirtyCoverage(){onDraft?.();S.coverageSerial++;abortCoverage();S.coverageBusy=false;S.coverageDirty=true;S.coverageError='';S.expanded={};S.page=1;clearDetail()}
  function days(from,to){const result=[];for(let t=Date.parse(from+'T00:00:00Z'),end=Date.parse(to+'T00:00:00Z');t<=end;t+=86400000)result.push(new Date(t).toISOString().slice(0,10));return result}
  function checkedYesterday(at,timezone){if(typeof timezone!=='string'||!timezone)return null;try{const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:timezone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(at)).filter(p=>['year','month','day'].includes(p.type)).map(p=>[p.type,p.value]));return new Date(Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day))-86400000).toISOString().slice(0,10)}catch{return null}}
  function validateCoverage(result,feeds,from,to){
   if(!result||result.complete!==true||result.version!==1||result.startAt!==from||result.endAt!==to||!Array.isArray(result.feedIds)||result.feedIds.length!==feeds.length||new Set(result.feedIds).size!==feeds.length||!feeds.every(f=>result.feedIds.includes(f.id))||!Array.isArray(result.rows)||!Number.isFinite(Date.parse(result.checkedAt)))throw Error('日期核对结果不完整，请重试');
   const grouped={},byFeed=new Map(feeds.map(f=>[f.id,f]));for(const f of feeds)grouped[f.id]=[];
   for(const row of result.rows){if(!grouped[row.feedId]||!coverageStatuses.has(row.status)||!['received','complete','zeroConfirmed','expected'].every(k=>typeof row[k]==='boolean')||row.date!==null&&(!validDate(row.date)||row.date<from||row.date>to)||row.status==='zero_complete'&&(!row.zeroConfirmed||!row.complete)||row.complete&&!['complete','zero_complete'].includes(row.status))throw Error('日期核对结果不完整，请重试');grouped[row.feedId].push({...row,pandaCheck:root.HensemProviderIntake?.pandaDay?.(row,byFeed.get(row.feedId))})}
   for(const f of feeds){const rows=grouped[f.id],dates=rows.map(r=>r.date);if(new Set(dates).size!==dates.length)throw Error('日期核对返回重复日期');if(dates.includes(null)){if(rows.length!==1||rows[0].status!=='unverified'||rows[0].expected)throw Error('来源日期未核实');continue}const cutoff=checkedYesterday(result.checkedAt,f.timezone),expected=cutoff?days(from,to<cutoff?to:cutoff):[];if(!cutoff||dates.length!==expected.length||!expected.every(d=>dates.includes(d)))throw Error('日期核对缺少部分日期，请重试')}
   return grouped;
  }
  async function coverageLoad(retry=false){
   if(S.busy||S.coverageBusy||!canQuery())return;
   // The first explicit click obtains the permitted directory only.
   if(!S.loaded){if(!retry)return load(true);return;}
   if(!countrySelectable(S.country)){S.coverageError='请选择具体国家后查询。';render();return;}const from=S.rangeFrom,to=S.rangeTo;
   if(!validDate(from)||!validDate(to)||to<from||(Date.parse(to)-Date.parse(from))/86400000>=maxCoverageDays){S.coverageError='请选择有效日期，单次最多核对 '+maxCoverageDays+' 天';render();return}
   const all=scopeFeeds().map(x=>x.f),ids=all.map(f=>f.id);let feeds=retry?all.filter(f=>S.coverageFailed.includes(f.id)):all;
   if(retry&&(S.coverageDirty||!S.coverageApplied||S.coverageApplied.from!==from||S.coverageApplied.to!==to)){S.coverageError='筛选已修改，请点击查询重新核对';render();return}
   if(onQuery?.('coverage')===false)return;
   const serial=++S.coverageSerial;
   const controller=typeof AbortController==='function'?new AbortController():null;
   const previous=coverageDrain;
   let release;
   const drain=new Promise(resolve=>{release=resolve;});
   coverageDrain=drain;
   coverageController=controller;
   clearDetail();S.coverageBusy=true;S.coverageDirty=false;S.coverageError='';S.coverageTotal=ids.length;S.coverageDone=retry?ids.filter(id=>S.coverage[id]).length:0;
   if(!retry){S.coverage={};S.coverageFailed=[];S.expanded={};S.coverageApplied={from,to,ids};S.page=1}
   const batches=[];for(let i=0;i<feeds.length;i+=8)batches.push(feeds.slice(i,i+8));let index=0;
   async function worker(){while(index<batches.length&&serial===S.coverageSerial){const batch=batches[index++];try{const result=await request({action:'intakeCoverage',operation:'rows',feedIds:batch.map(f=>f.id),startAt:from,endAt:to},controller?{signal:controller.signal}:undefined);if(serial!==S.coverageSerial)return;const grouped=validateCoverage(result,batch,from,to);Object.assign(S.coverage,grouped);S.coverageFailed=S.coverageFailed.filter(id=>!batch.some(f=>f.id===id));S.coverageCheckedAt=result.checkedAt}catch(e){if(serial!==S.coverageSerial)return;S.coverageFailed=[...new Set([...S.coverageFailed,...batch.map(f=>f.id)])];S.coverageError=e.message||'部分来源读取失败'}finally{if(serial===S.coverageSerial){S.coverageDone=ids.filter(id=>S.coverage[id]||S.coverageFailed.includes(id)).length;render()}}}}
   try{
    render();
    if(previous)await previous;
    if(serial!==S.coverageSerial)return;
    await Promise.all([worker(),worker()]);
   }finally{
    release();
    if(coverageDrain===drain)coverageDrain=null;
    if(coverageController===controller)coverageController=null;
    if(serial===S.coverageSerial){S.coverageBusy=false;render();}
   }
  }
  async function load(force=false,readKind='catalog'){if(!canQuery())return;if(S.busy||S.loaded&&!force){render();return}if(force){dirtyCoverage();if(onQuery?.(readKind)===false)return;}const serial=++S.serial;S.rows=[];S.loaded=false;S.coverage={};S.coverageApplied=null;S.coverageCheckedAt='';S.coverageFailed=[];S.coverageTotal=0;S.coverageDone=0;S.busy=true;S.error='';render();try{const result=await request({action:'intakeCoverage',operation:'catalog'});if(serial!==S.serial)return;
   if(result?.complete!==true||result.version!==1||!Array.isArray(result.feeds)||new Set(result.feeds.map(f=>f.id)).size!==result.feeds.length||result.feeds.some(f=>typeof f.id!=='string'||!f.id||typeof f.dataset!=='string'||typeof f.name!=='string'||typeof f.rawCountry!=='string'||typeof f.rawPlatform!=='string'))throw Error('接入目录返回不完整，请重试');
   S.rows=result.feeds.map(f=>({...f,directions:[normalizeDirection(f.direction)],provenance:{kind:f.sourceKind}}));S.loaded=true;
   const d=defaults();
   if(S.rangeFrom===null)S.rangeFrom=d.from;
   if(!S.rangeTo)S.rangeTo=d.to;
  }catch(e){if(serial===S.serial){S.error=e.message||'接入状态读取失败';S.loaded=false;S.coverage={};S.coverageApplied=null}}finally{if(serial===S.serial){S.busy=false;render()}}}
  async function detailLoad(reset=true){if(!S.detail)return;if(reset)S.offset=0;const serial=++S.detailSerial;S.detailBusy=true;S.detailError='';render();try{const f=S.detail;const result=await request({action:'collectedData',operation:'rows',dataset:f.dataset,country:f.rawCountry,platform:f.rawPlatform,startAt:S.from,endAt:S.to,offset:S.offset,limit:50,...(f.selectedDirection?{direction:f.selectedDirection}:{}),...(f.dataset==='volume'?{sourceKind:['direct','google_sheets','unknown'].includes(f.provenance?.kind)?f.provenance.kind:'unknown'}:{})});if(serial===S.detailSerial){if(!Array.isArray(result?.rows)||!Number.isFinite(Number(result.total))||Number(result.total)<0)throw Error('平台数据返回不完整，请重试');S.detailRows=result}}catch(e){if(serial===S.detailSerial)S.detailError=e.message||'平台数据读取失败'}finally{if(serial===S.detailSerial){S.detailBusy=false;render()}}}
  function select(key,label,values){if(key==='country')values=values.filter(countrySelectable);return '<div class="live-field"><label>'+label+'</label><select onchange="collectedSet(\''+key+'\',this.value)"><option value="all">全部</option>'+(key==='country'&&!countrySelectable(S.country)?'<option value="" selected disabled>请选择国家</option>':'')+values.map(v=>'<option value="'+E(v)+'" '+(S[key]===v?'selected':'')+'>'+E(v)+'</option>').join('')+'</select></div>'}
  function sourceToday(f){if(typeof f?.timezone!=='string'||!f.timezone)return null;try{const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:f.timezone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date()).map(p=>[p.type,p.value]));return p.year+'-'+p.month+'-'+p.day}catch{return null}}
  function detailView(){if(!S.detail)return '';const f=S.detail,r=S.detailRows;const keys=Object.keys(metricLabels).filter(k=>(f.dataset!=='volume'||['amount','count'].includes(k))&&(r?.rows||[]).some(x=>x.metrics?.[k]!=null));
   const toolbar='<div class="live-filters m8-query-inline"><div class="live-field"><label>源日报开始日期</label><input type="date" value="'+E(S.from)+'" onchange="collectedDate(\'from\',this.value)"></div><div class="live-field"><label>结束日期</label><input type="date" value="'+E(S.to)+'" onchange="collectedDate(\'to\',this.value)"></div><button type="button" class="btn" '+(sourceToday(f)?'title="按来源当地日期查看今日已入库记录"':'disabled title="来源时区未确认"')+' onclick="collectedToday()">今天</button><button class="btn primary" onclick="collectedQuery()">查询</button><button class="btn" onclick="collectedClose()">收起数据</button></div>';
   const body=S.detailBusy?'<div class="live-status">正在读取该平台的数据…</div>':S.detailError?'<div class="live-status live-error">'+E(S.detailError)+'</div>':!r?'<div class="live-status">日期已修改，点击查询读取对应记录。</div>':table(['源日期',...(f.dataset==='lg_orders'?['订单号','状态','创建时间','成功时间']:[]),'方向','三方',...keys.map(k=>metricLabels[k]),...(f.dataset==='volume'?['来源位置']:[]),'最近同步'],(r?.rows||[]).map(x=>[E(x.date),...(f.dataset==='lg_orders'?[E(x.orderNumber),E(x.status),E(x.createdAt||'—'),E(x.successAt||'—')]:[]),E(directions[normalizeDirection(x.direction)]||x.direction||'—'),E(x.provider||'—'),...keys.map(k=>x.metrics?.[k]==null?'—':N(x.metrics[k])),...(f.dataset==='volume'?[E(x.sourceReference?.sheetName||'—')+(x.sourceReference?.row!=null?' · 第 '+E(x.sourceReference.row)+' 行':'')]:[]),E(x.updatedAt||'—')]))+'<div class="withdraw-pager"><span>共 '+C(r?.total)+' 条来源记录</span><button class="btn" '+(!S.offset?'disabled':'')+' onclick="collectedDetailPage(-1)">上一页</button><span>'+C(S.offset/50+1)+' / '+C(Math.max(1,Math.ceil((r?.total||0)/50)))+'</span><button class="btn" '+(S.offset+50>=Number(r?.total||0)?'disabled':'')+' onclick="collectedDetailPage(1)">下一页</button></div>';
   return box(E(f.name)+' · '+E(directions[f.selectedDirection]||labels[f.dataset]||'业务数据')+' · '+E(labels[f.dataset]||''),toolbar+body,'数据来源：'+E(sourceLabel(f))+'。按源日报日期展示；日报金额、笔数保留来源口径，不替代订单成功时间统计。');
  }
  function pandaBadges(st,f){
   if(st.state!=='ready'||f.dataset!=='orders'||f.system!=='panda')return '';
   if(!st.rows.length)return '<span class="collected-state muted">仅核对已结束日期。当天请查订单列表</span>';
   const days=st.rows.map(r=>r.pandaCheck).filter(Boolean);
   const sum=k=>days.reduce((n,d)=>n+(d[k]||0),0);
   const badge=(n,style,label,unit='笔')=>n?' <span class="collected-state '+style+'">'+label+' '+C(n)+' '+unit+'</span>':'';
   return badge(sum('missing'),'bad','确认缺单')+badge(sum('late'),'good','迟到已补')+
    badge(sum('gap'),'warn','时段缺回执','天')+badge(sum('mismatch'),'warn','回执不符','天')+
    badge(sum('extra'),'warn','来源待核')+badge(sum('overLimit'),'warn','核验超限','天');
  }
  function stats(f){const rows=S.coverage[f.id];if(S.coverageDirty&&S.coverageApplied)return {state:'dirty'};if(S.coverageFailed.includes(f.id))return {state:'error'};if(!rows)return {state:S.coverageBusy?'loading':'idle'};const expected=rows.filter(r=>r.expected),missing=expected.filter(r=>['not_received','not_started'].includes(r.status)||r.pandaCheck?.missing>0);return {state:'ready',rows:[...rows].sort((a,b)=>String(a.date||'').localeCompare(String(b.date||''))),expected:expected.length,received:expected.filter(r=>r.received||r.zeroConfirmed).length,complete:expected.filter(r=>r.complete).length,missing:missing.map(r=>r.date).sort(),needs:rows.some(r=>r.status!=='not_expected'&&!r.complete),latest:rows.map(r=>r.recordReceivedAt).filter(Boolean).sort().at(-1)||'',counts:rows.reduce((a,r)=>(a[r.status]=(a[r.status]||0)+1,a),{})}}
  function statusCell(st){if(st.state!=='ready')return '<span class="collected-state '+(st.state==='error'?'bad':'muted')+'">'+({error:'读取失败 · 未判缺失',dirty:'待重新查询',loading:'核对中',idle:'待查询'}[st.state])+'</span>';const order=['failed','not_started','not_received','partial','pending','unverified','received','zero_complete','complete','not_expected'];return order.filter(k=>st.counts[k]).map(k=>'<span class="collected-state '+(['failed','not_received','not_started'].includes(k)?'bad':['partial','pending','received','unverified'].includes(k)?'warn':'good')+'">'+E(statusNames[k])+(st.rows.some(r=>r.status===k&&r.date)?' '+C(st.counts[k])+'天':'')+'</span>').join(' ')}
  function compactDates(dates){if(!dates.length)return '—';const ranges=[];let a=dates[0],b=a;for(const d of dates.slice(1)){if(Date.parse(d)-Date.parse(b)===86400000)b=d;else{ranges.push(a===b?a.slice(5):a.slice(5)+'–'+b.slice(5));a=b=d}}ranges.push(a===b?a.slice(5):a.slice(5)+'–'+b.slice(5));return ranges.slice(0,3).join('、')+(ranges.length>3?' …':'')}
  function visibleFeeds(){return scopeFeeds().filter(({f})=>{const st=stats(f);return S.coverageDirty||S.coverageBusy||S.status==='all'||S.status==='needs'&&(st.state==='error'||st.state==='ready'&&st.needs)||S.status==='gaps'&&st.state==='ready'&&st.missing.length>0||S.status==='check'&&st.state==='ready'&&st.needs||S.status==='verified'&&st.state==='ready'&&st.expected>0&&!st.needs||S.status==='complete'&&st.state==='ready'&&!st.needs||S.status==='unread'&&st.state!=='ready'||st.state==='ready'&&!!st.counts[S.status]})}
  function evidenceTime(value,f){if(!value)return '—';let label='时间待核对';try{if(f.timezone)label=new Intl.DateTimeFormat('sv-SE',{timeZone:f.timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(value));else label=String(value).slice(0,16).replace('T',' ')+' UTC'}catch{}return '<span title="'+E(value+' · '+(f.timezone||'来源时区待核对')+' · 样本记录或完整任务时间，非最新同步')+'">'+E(label)+'</span>'}
  function dayRows(f){const st=stats(f);if(st.state!=='ready')return '';return '<div class="collected-days"><table><thead><tr>'+['日期','状态','收到记录','完整证明','核对依据','采集证据时间','操作'].map(t=>'<th>'+t+'</th>').join('')+'</tr></thead><tbody>'+st.rows.map(r=>'<tr><td>'+E(r.date||'日期待核对')+'</td><td>'+E(statusNames[r.status])+'</td><td>'+(!r.expected&&r.status==='not_expected'?'不计入':r.received?'已收到':r.zeroConfirmed?'零笔已确认':'未收到')+'</td><td>'+(r.zeroConfirmed?'已确认零笔':r.complete?'已确认完整':'未提供')+'</td><td>'+E(r.pandaCheck?.text||notes[r.evidence]||r.evidence||'—')+'</td><td>'+evidenceTime(r.recordReceivedAt,f)+'</td><td>'+(r.date&&r.status!=='not_expected'&&!configs.has(f.dataset)?'<button class="link" onclick="collectedOpenDay(&quot;'+E(encodeURIComponent(f.id))+'&quot;,&quot;'+E(r.date)+'&quot;)">查看当日数据</button>':'—')+'</td></tr>').join('')+'</tbody></table></div>'}
  const quickDays=[[1,'昨日'],[7,'近 7 天'],[30,'近 30 天']];
  // The authorized catalog supplies the last closed day for each source.
  // In a mixed timezone selection we use a common calendar range and the
  // service still limits each source independently.
  function quickEnd(scoped){
   let max='';
   for(const {f} of scoped)if(validDate(f.defaultEnd)&&f.defaultEnd>max)max=f.defaultEnd;
   return max;
  }
  function firstDay(end,n){return new Date(Date.parse(end+'T00:00:00Z')-(n-1)*86400000).toISOString().slice(0,10)}
  root.collectedQuickDays=n=>{
   if(!S.loaded||!quickDays.some(([size])=>size===n)||S.coverageBusy||!canQuery())return;
   const end=quickEnd(scopeFeeds());if(!end)return;
   const start=firstDay(end,n);
   if(start===S.rangeFrom&&end===S.rangeTo)return;
   dirtyCoverage();S.rangeFrom=start;S.rangeTo=end;render();
  };
  function shortcuts(scoped){
   const end=quickEnd(scoped);
   if(!end)return '';
   const mixed=scoped.some(({f})=>f.defaultEnd!==end);
   return '<div class="intake-quick" role="group" aria-label="按来源目录选择已结束日期">'+quickDays.map(([n,title])=>{
    const start=firstDay(end,n),active=start===S.rangeFrom&&end===S.rangeTo;
    return '<button type="button" class="btn small" aria-pressed="'+active+'" title="'+start+' 至 '+end+'，各来源以当地昨日为限" onclick="collectedQuickDays('+n+')"'+(S.coverageBusy?' disabled':'')+'> '+(n===1&&mixed?end.slice(5):title)+'</button>';
   }).join('')+'</div>';
  }
  function summary(scoped){
   if(!S.coverageApplied||S.coverageDirty||S.coverageBusy||!scoped.length)return '';
   const counts={all:scoped.length,gaps:0,check:0,unread:0,verified:0};
   for(const {f} of scoped){
    const st=stats(f);
    if(st.state!=='ready'){counts.unread++;continue}
    if(st.missing.length)counts.gaps++;
    if(st.needs)counts.check++;
    else if(st.expected>0)counts.verified++;
   }
   return '<div class="intake-summary" role="group" aria-label="按来源筛选核对结果">'+
    [['all','全部来源'],['gaps','有缺失日期'],['check','待核对'],['unread','未读到结果'],['verified','全部应核日已完整']].map(([key,label])=>{
     const value=counts[key];
     return '<button title="按来源统计，分类可能重叠" type="button" aria-pressed="'+(S.status===key)+'" onclick="collectedSet(&quot;status&quot;,&quot;'+key+'&quot;)">'+label+' <strong>'+C(value)+'</strong></button>';
    }).join('')+'<span>按来源统计，分类可能重叠</span></div>';
  }
  function draw(){const full=groups(),scoped=scopeFeeds(),visible=visibleFeeds(),start=(S.page-1)*30,page=visible.slice(start,start+30),range=S.rangeTo||defaults().to;
   if(!canQuery())return '<div class="live-status">当前账号没有平台数据核对权限。</div>';
   if(!S.loaded)return '<section class="panel intake-start"><div><strong>核对各平台的入库日期</strong><p>'+(S.busy?'正在读取已授权的平台与来源目录…':S.error?'平台目录读取失败，不能据此判断平台没有数据。'+E(S.error):'先读取已授权的平台目录，再选择平台和日期。读取目录不会触发采集。')+'</p></div><button type="button" class="btn primary" onclick="collectedCoverageQuery()"'+(S.busy?' disabled':'')+'>'+(S.busy?'读取中…':S.error?'重试目录':'读取平台目录')+'</button></section>';
   const toolbar='<section class="panel collected-toolbar report-filter-host"><div class="live-filters live-business-filters"><div class="live-filter-fields">'+select('team','集团 / 团队',[...new Set(full.map(r=>r.team))].sort())+select('country','国家 / 地区',[...new Set(full.filter(r=>S.team==='all'||r.team===S.team).map(r=>r.country))].sort())+'<div class="live-field wide"><label>平台搜索</label><input type="search" aria-label="搜索全部平台" value="'+E(S.query)+'" placeholder="平台名称或原名称" maxlength="200" oninput="collectedSearch(this.value)"></div><div class="live-field"><label>数据类型</label><select onchange="collectedSet(&quot;dataset&quot;,this.value)"><option value="all">全部类型</option>'+[...new Set(S.rows.filter(eligible).map(f=>f.dataset))].map(d=>'<option value="'+E(d)+'" '+(S.dataset===d?'selected':'')+'>'+E(labels[d]||d)+'</option>').join('')+'</select></div><div class="live-field"><label>缺数状态</label><select onchange="collectedSet(&quot;status&quot;,this.value)">'+[['all','全部状态'],['needs','只看需补 / 核对'],['gaps','有缺失日期'],['check','待核对'],['verified','全部应核日已完整'],['not_received','未收到'],['not_started','未见采集任务'],['partial','部分收到'],['failed','采集失败'],['received','收到但未证实完整'],['unread','读取失败 / 待查询'],['complete','已完整或不适用']].map(([v,t])=>'<option value="'+v+'" '+(S.status===v?'selected':'')+'>'+t+'</option>').join('')+'</select></div></div><div class="live-metric-windows"><div class="live-metric-window"><label class="live-metric-endpoint"><span>开始日期</span><input type="date" value="'+E(S.rangeFrom)+'" onchange="collectedRange(&quot;from&quot;,this.value)"></label><label class="live-metric-endpoint"><span>结束日期</span><input type="date" value="'+E(range)+'" onchange="collectedRange(&quot;to&quot;,this.value)"></label></div>'+shortcuts(scoped)+'</div><div class="live-actions live-query-actions"><button class="btn primary" '+(S.busy||S.coverageBusy?'disabled':'')+' onclick="collectedCoverageQuery()">查询</button><button class="btn" onclick="collectedReset()">重置</button></div></div><div class="live-scope">'+C(full.length)+' 个平台 · 当前 '+C(new Set(scoped.map(x=>x.g)).size)+' 个平台 / '+C(scoped.length)+' 项来源 · 日期按各来源当地昨日截止；接入前不计缺失</div></section>';
   const status=S.busy?'<div class="live-status">正在读取已授权的平台与来源目录…</div>':S.error?'<div class="live-status live-error">接入目录读取未完成，不能据此判断平台没有数据。'+E(S.error)+' <button class="link" onclick="collectedRefresh()">重试目录</button></div>':S.coverageBusy?'<div class="live-status">核对进度 '+C(S.coverageDone)+' / '+C(S.coverageTotal)+' 项来源；尚未完成的来源不判为缺失。</div>':'';
   const error=S.coverageError?'<div class="live-status live-error">'+E(S.coverageError)+(S.coverageFailed.length?' · '+C(S.coverageFailed.length)+' 项来源读取失败，未列作缺失。<button class="link" onclick="collectedCoverageRetry()">仅重试失败来源</button>':'')+'</div>':'';
   const rows=page.map(({g,f})=>{const st=stats(f),ready=st.state==='ready',id=E(encodeURIComponent(f.id));return '<tr><td>'+E(g.team)+'</td><td>'+E(g.country)+'</td><td>'+E(g.name)+'</td><td>'+E(labels[f.dataset]||f.dataset)+'</td><td title="'+E(sourceLabel(f))+'">'+E(f.system||'—')+' · '+E(f.sourceKind==='google_sheets'?'源日报':f.sourceKind==='direct'?'直传':'待核对')+'</td><td>'+E(f.dataset==='orders'&&f.system==='panda'&&f.direction==='withdraw'?'已审核提现列表':directions[normalizeDirection(f.direction)]||'待核对')+'</td><td>'+(ready?C(st.expected):'—')+'</td><td>'+(ready?C(st.received):'—')+'</td><td>'+(ready?C(st.complete):'—')+'</td><td class="collected-missing" title="'+E(ready?st.missing.join('、'):'')+'">'+(ready?compactDates(st.missing):'—')+'</td><td class="collected-status-cell">'+statusCell(st)+pandaBadges(st,f)+'</td><td>'+(ready?evidenceTime(st.latest,f):'—')+'</td><td><button class="link" '+(!ready?'disabled':'')+' onclick="collectedExpand(&quot;'+id+'&quot;)">'+(S.expanded[f.id]?'收起':'逐日明细')+'</button>'+(configs.has(f.dataset)&&typeof root.HensemLivePayoutConfig?.openTarget==='function'?'<button class="link" onclick="collectedOpenConfig(&quot;'+id+'&quot;)">当前配置</button>':'')+'</td></tr>'+(S.expanded[f.id]&&ready?'<tr class="collected-expanded"><td colspan="13">'+dayRows(f)+'</td></tr>':'')}).join('');
   const grid='<div class="collected-coverage-table"><table><thead><tr>'+['团队','国家','平台','数据类型','来源','方向','应检查天数','已收到天数','已完整天数','缺失日期','核对状态','采集证据时间','明细'].map(t=>'<th'+(t==='采集证据时间'?' title="样本记录或完整任务时间，非最新同步；按来源当地时间显示"':t==='缺失日期'?' title="列出未收到、未见采集任务或有回执且确认缺单的日期。其余情况见核对状态"':t==='已收到天数'?' title="有记录或确认零笔；不等于整日收齐"':t==='应检查天数'?' title="以各来源当地昨日截止；权威接入日期前不计入"':'')+'>'+t+'</th>').join('')+'</tr></thead><tbody>'+rows+(!rows?'<tr><td colspan="13" class="collected-empty">'+(S.error?'目录尚未核实':S.loaded?(scoped.length&&S.status!=='all'?'此状态下没有匹配来源，切换到全部来源查看。':'当前筛选下没有匹配来源'):'等待来源目录')+'</td></tr>':'')+'</tbody></table></div>';
   return toolbar+status+error+summary(scoped)+(S.coverageDirty&&S.coverageApplied?'<div class="live-status">筛选或日期已修改，点击查询核对当前范围。</div>':S.loaded&&!S.coverageApplied?'<div class="live-status">选择平台和日期范围后，点击查询核对缺失日期。</div>':'')+detailView()+box('平台数据日期核对 · '+E(S.coverageApplied&&!S.coverageDirty?S.coverageApplied.from+' 至 '+S.coverageApplied.to:'待查询'),grid+'<div class="withdraw-pager"><span>共 '+C(visible.length)+' 项来源</span><button class="btn" '+(S.page<=1?'disabled':'')+' onclick="collectedPage(-1)">上一页</button><span>'+S.page+' / '+Math.max(1,Math.ceil(visible.length/30))+'</span><button class="btn" '+(start+30>=visible.length?'disabled':'')+' onclick="collectedPage(1)">下一页</button></div>','已收到 ≠ 已完整；展开查看逐日依据。');
  }
  root.collectedSet=(key,value)=>{if(key==='country'&&!countrySelectable(value))return;if(!['team','country','dataset','status'].includes(key))return;S[key]=value;if(key!=='status')dirtyCoverage();if(key==='team'&&S.country!=='all'&&!groups().some(g=>(value==='all'||g.team===value)&&g.country===S.country))S.country='all';S.page=1;render()};
  root.collectedSearch=value=>{dirtyCoverage();S.query=String(value).slice(0,200);const input=document.activeElement,pos=input?.selectionStart;render();const next=document.querySelector('.collected-toolbar input[type="search"]');next?.focus?.();if(pos!=null)next?.setSelectionRange?.(pos,pos)};
  root.collectedReset=()=>{dirtyCoverage();S.team=S.country=S.dataset=S.status='all';S.query='';const d=defaults();S.rangeFrom=d.from;S.rangeTo=d.to;render()};
  root.collectedPage=delta=>{S.page=Math.max(1,Math.min(Math.ceil(visibleFeeds().length/30)||1,S.page+delta));render()};
  root.collectedRange=(key,value)=>{if(['from','to'].includes(key)){dirtyCoverage();S[key==='from'?'rangeFrom':'rangeTo']=String(value);render()}};
  root.collectedCoverageQuery=()=>coverageLoad();root.collectedCoverageRetry=()=>coverageLoad(true);
  root.collectedExpand=encoded=>{let id;try{id=decodeURIComponent(encoded)}catch{return}if(!scopeFeeds().some(x=>x.f.id===id)||stats({id}).state!=='ready')return;S.expanded[id]=!S.expanded[id];render()};
  root.collectedOpenConfig=encoded=>{let id;try{id=decodeURIComponent(encoded)}catch{return}const f=scopeFeeds().find(x=>x.f.id===id)?.f;if(f&&configs.has(f.dataset))openFeed(f,'payout_config')};
  root.collectedOpenDay=(encoded,date)=>{let id;try{id=decodeURIComponent(encoded)}catch{return}const entry=scopeFeeds().find(x=>x.f.id===id);if(!entry||configs.has(entry.f.dataset)||S.coverageDirty||!validDate(date)||!S.coverage[id]?.some(r=>r.date===date&&r.status!=='not_expected'))return;openFeed({...entry.f,lastDate:date},normalizeDirection(entry.f.direction))};
  function openFeed(f,direction){if(!f||!eligible(f)||!readableSource(f)||direction&&!feedDirections(f).includes(direction))return;clearDetail();if(configs.has(f.dataset)){if(typeof root.HensemLivePayoutConfig?.openTarget==='function'){root.HensemLivePayoutConfig.openTarget({system:f.system,country:f.rawCountry,platform:f.rawPlatform});root.setPage('payout_config')}return}if(f.dataset==='orders'||f.dataset==='lg_orders'&&platformFor(f)){const p=platformFor(f);if(!p)return;root.liveSet('country',identity(p).country);if(/^\d{4}-\d{2}-\d{2}$/.test(f.lastDate||'')){root.liveSet('from',f.lastDate+'T00:00:00');root.liveSet('to',f.lastDate+'T23:59:59')}if(direction)root.liveSet('direction',direction);root.liveChoosePlatform(p.id);return}S.detail={...f,selectedDirection:direction||''};S.detailRows=null;S.from=S.to=f.lastDate||L.to.slice(0,10);detailLoad()}
  root.collectedOpen=(i,j,direction)=>{const f=filtered()[i]?.feeds[j];if(f?.available===false||f?.records===0)return;openFeed(f,direction)};

  root.collectedClose=()=>{clearDetail();render()};
  root.collectedDate=(key,value)=>{if(['from','to'].includes(key)&&/^\d{4}-\d{2}-\d{2}$/.test(value)){S[key]=value;S.detailSerial++;S.detailBusy=false;S.detailRows=null;render()}};
  root.collectedToday=()=>{const date=sourceToday(S.detail);if(!date)return;S.from=S.to=date;S.detailSerial++;S.detailBusy=false;S.detailRows=null;S.detailError='';S.offset=0;render()};
  root.collectedQuery=()=>detailLoad();root.collectedDetailPage=delta=>{S.offset=Math.max(0,S.offset+delta*50);detailLoad(false)};
  root.collectedRefresh=()=>load(true);
  function clear(){
   abortCoverage();
   const serial=S.serial+1,detailSerial=S.detailSerial+1,coverageSerial=S.coverageSerial+1;
   Object.assign(S,initialState,{rows:[],coverage:{},expanded:{},coverageFailed:[],serial,detailSerial,coverageSerial});
  }
  function pause(){
   const {team,country,dataset,status,query,rangeFrom,rangeTo}=S;clear();
   Object.assign(S,{team,country,dataset,status,query,rangeFrom,rangeTo});
  }
  async function resumeQuery(kind){
   const serial=S.serial+1;
   await load(true,kind==='coverage'?'coverage':'catalog');
   if(kind==='coverage'&&S.serial===serial&&S.loaded)await coverageLoad();
  }
  return {load,render:draw,state:S,pauseCoverage,pause,clear,resumeQuery};
 }};
})(typeof window!=='undefined'?window:globalThis);
