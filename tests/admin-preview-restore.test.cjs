/* Synthetic HTML only. No endpoint calls, credentials, or private snapshots. */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const filename=path.resolve(__dirname,'../src/lib/adminPreviewRestore.ts');
const source=fs.readFileSync(filename,'utf8');
// Reviewed deployed c2247c0 adapter. Keep independent from generated UI/source
// so editing both cannot silently change what authenticated HTML we accept.
const DEPLOYED_ADAPTER_SHA256='da886af1bf4c96efbbd1bfcb568b41b88d057208214e031d53307b40a91a3c90';
const compile=text=>ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const compiled=compile(source),fixture={oldAdapter:'(function(){window.syntheticOld=true;})();',newModules:'(function(){window.syntheticNew="$&-$1-`";})();',restoredCss:'.synthetic-layout{color:navy}'};
function load(generated=fixture){const module={exports:{}};vm.runInNewContext(compiled,{module,exports:module.exports,require:name=>{assert.equal(name,'./adminPreviewRestore.generated');return generated}},{filename});return module.exports.restoreApprovedAdmin}
const html=old=>'<!doctype html><html><head><style>.original{color:red}</style><style>.secondary{display:block}</style></head><body><div id="private">SYNTHETIC_ONLY</div><script>window.before="kept";\n'+old+'\nwindow.after="kept";</script></body></html>';
const inlineScripts=text=>[...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m=>m[1]);

test('replaces exactly the approved adapter and inserts CSS only in the first style, preserving all other bytes',()=>{
 const restore=load(),original=html(fixture.oldAdapter),out=restore(original);assert(!out.includes(fixture.oldAdapter));assert(out.includes(fixture.newModules));assert.equal(inlineScripts(out).length,1);assert(out.indexOf(fixture.restoredCss)<out.indexOf('</style>'));assert(out.includes('<style>.secondary{display:block}</style>'));assert(out.includes('<div id="private">SYNTHETIC_ONLY</div>'));assert(out.includes('window.before="kept";'));assert(out.includes('window.after="kept";'));assert(out.includes('window.syntheticNew="$&-$1-`"'));const recovered=out.replace(/\/\* HENSEM_APPROVED_ADMIN_RESTORE:v1:SCRIPT:BEGIN \*\/[\s\S]*?\/\* HENSEM_APPROVED_ADMIN_RESTORE:v1:SCRIPT:END \*\//,()=>fixture.oldAdapter).replace(/\n\/\* HENSEM_APPROVED_ADMIN_RESTORE:v1:STYLE:BEGIN \*\/[\s\S]*?\/\* HENSEM_APPROVED_ADMIN_RESTORE:v1:STYLE:END \*\/\n/,'');assert.equal(recovered,original);
 const context={window:{}};vm.runInNewContext(inlineScripts(out)[0],context);assert.equal(context.window.syntheticOld,undefined);assert.equal(context.window.syntheticNew,'$&-$1-`');assert.equal(context.window.before,'kept');assert.equal(context.window.after,'kept');
});

test('approved exact revision is idempotent without repeated scripts or CSS',()=>{
 const restore=load(),once=restore(html(fixture.oldAdapter));assert.equal(restore(once),once);assert.equal((once.match(/SCRIPT:BEGIN/g)||[]).length,1);assert.equal((once.match(/STYLE:BEGIN/g)||[]).length,1);
});

test('missing or duplicate legacy adapters fail closed without reflecting document content in errors',()=>{
 const restore=load();for(const input of [html('SYNTHETIC_PRIVATE_TEXT'),html(fixture.oldAdapter+'\n'+fixture.oldAdapter),'',null,42])assert.throws(()=>restore(input),error=>/版本不匹配/.test(error.message)&&!error.message.includes('SYNTHETIC_PRIVATE_TEXT'));
});

test('unknown, partial, duplicated or modified restored revisions are rejected',()=>{
 const restore=load(),once=restore(html(fixture.oldAdapter));for(const changed of [once.replace('v1:SCRIPT','v2:SCRIPT'),once.replace(fixture.newModules,fixture.newModules+'\nwindow.modified=true;'),once.replace(fixture.restoredCss,'.other{color:red}'),once.replace('STYLE:END','STYLE:MISSING'),once.replace('</body>','<!-- HENSEM_APPROVED_ADMIN_RESTORE:unexpected --></body>'),once.replace('</body>','<script>'+fixture.oldAdapter+'</script></body>'),once.replace('</body>','<script>'+inlineScripts(once)[0]+'</script></body>')])assert.throws(()=>restore(changed));assert.throws(()=>load({...fixture,newModules:fixture.newModules+'\n// next approved revision'})(once));assert.throws(()=>load({...fixture,restoredCss:fixture.restoredCss+'\n.next{}'})(once));
});

test('requires real inline script and first style containers, not matching body text or external script fallback',()=>{
 const restore=load();for(const input of ['<style>.x{}</style><div>'+fixture.oldAdapter+'</div>','<style>.x{}</style><script src="/synthetic.js">'+fixture.oldAdapter+'</script>','<script>'+fixture.oldAdapter+'</script>','<script>'+fixture.oldAdapter+'</script><style>.late{}</style>'])assert.throws(()=>restore(input));const mixed=html(fixture.oldAdapter).replace('<style>','<STYLE>').replace('</style>','</STYLE >').replace('<script>','<SCRIPT>').replace('</script>','</SCRIPT >');assert(load()(mixed).includes(fixture.newModules));
});

test('unsafe generated raw-text terminators and marker collisions are rejected before HTML is returned',()=>{
 for(const patch of [{newModules:'window.x="</script><script>bad()</script>";'}, {newModules:'window.x="</ScRiPt >";'}, {restoredCss:'a{content:"</STYLE><script>bad()"}'},{oldAdapter:''},{newModules:''},{restoredCss:''},{newModules:fixture.oldAdapter},{newModules:fixture.oldAdapter+'\nwindow.new=true;'}, {newModules:'/* HENSEM_APPROVED_ADMIN_RESTORE:collision */'}])assert.throws(()=>load({...fixture,...patch})(html(fixture.oldAdapter)));
});

test('restored markers cannot be moved outside the inline script or into a later style container',()=>{
 const restore=load(),once=restore(html(fixture.oldAdapter)),scriptBlock=once.match(/\/\* HENSEM_APPROVED_ADMIN_RESTORE:v1:SCRIPT:BEGIN \*\/[\s\S]*?\/\* HENSEM_APPROVED_ADMIN_RESTORE:v1:SCRIPT:END \*\//)[0],cssBlock=once.match(/\n\/\* HENSEM_APPROVED_ADMIN_RESTORE:v1:STYLE:BEGIN \*\/[\s\S]*?\/\* HENSEM_APPROVED_ADMIN_RESTORE:v1:STYLE:END \*\/\n/)[0];assert.throws(()=>restore(once.replace(scriptBlock,'').replace('</body>',scriptBlock+'</body>')));assert.throws(()=>restore(once.replace(cssBlock,'').replace('.secondary{display:block}','.secondary{display:block}'+cssBlock)));
});

test('actual generated code bundle has valid script syntax and cannot close the HTML script element',()=>{
 const file=path.resolve(__dirname,'../src/lib/adminPreviewRestore.generated.ts'),module={exports:{}};vm.runInNewContext(compile(fs.readFileSync(file,'utf8')),{module,exports:module.exports},{filename:file});const generated=module.exports;assert(generated.oldAdapter.length>100);assert(generated.newModules.length>100);assert.doesNotMatch(generated.newModules,/<\/script/i);assert.doesNotMatch(generated.restoredCss,/<\/style/i);const restore=load(generated),out=restore(html(generated.oldAdapter));assert.equal(restore(out),out);assert.equal(inlineScripts(out).length,1);assert.doesNotThrow(()=>new vm.Script(inlineScripts(out)[0]));
});

test('deployed legacy matcher stays frozen while the current UI overlay can evolve',()=>{
 const crypto=require('node:crypto'),digest=value=>crypto.createHash('sha256').update(value,'utf8').digest('hex');
 const m={exports:{}};vm.runInNewContext(compile(fs.readFileSync(path.resolve(__dirname,'../src/lib/adminPreviewRestore.generated.ts'),'utf8')),{module:m,exports:m.exports});
 const deployed=fs.readFileSync(path.resolve(__dirname,'../admin-preview/legacy-live-data.js'),'utf8');
 assert.equal(digest(deployed),DEPLOYED_ADAPTER_SHA256,'Legacy matcher drift prevents the deployed document from loading');
 assert.equal(digest(m.exports.oldAdapter),DEPLOYED_ADAPTER_SHA256,'Generated matcher must recognize the deployed adapter');
 const future={...m.exports,newModules:m.exports.newModules+'\n// Next UI-only release',restoredCss:m.exports.restoredCss+'\n.next-ui{}'};
 const restored=load(future)(html(deployed));assert(restored.includes(future.newModules));assert(restored.includes(future.restoredCss));
 assert.equal(load(future)(restored),restored);
});

test('overlay generation rejects legacy matcher drift before writing a bundle',()=>{
 const os=require('node:os'),cp=require('node:child_process'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'hensem-frozen-adapter-'));
 try{
  fs.copyFileSync(path.resolve(__dirname,'../admin-preview/build-restoration.py'),path.join(temp,'build-restoration.py'));
  fs.writeFileSync(path.join(temp,'legacy-live-data.js'),'// Accidental UI edit to frozen deployed matcher');
  const result=cp.spawnSync('python3',[path.join(temp,'build-restoration.py')],{encoding:'utf8'});
  assert.equal(result.status,1);assert.match(result.stderr,/Deployed legacy adapter mismatch/);
 }finally{fs.rmSync(temp,{recursive:true,force:true})}
});

test('host restores only the authorized HTML body, while authorization checks and the original endpoint stay unchanged',()=>{
 const component=fs.readFileSync(path.resolve(__dirname,'../src/components/OwnerAdminPreview.tsx'),'utf8'),client=fs.readFileSync(path.resolve(__dirname,'../src/lib/adminPreviewClient.ts'),'utf8');
 assert.match(component,/ownerPreviewVerificationAttempt\(async attemptSignal=>/);
 assert.match(component,/\},controller\.signal,nextAttempt=>/);
 assert.match(component,/const policy=await readDashboardRoleAccess\(beginAuthority\(\),attemptSignal,observeSession\)/);
 assert.match(component,/if\(!policy\.canView\)throw Error/);
 assert.match(component,/const quick=check&&published&&!changed&&!recovering&&!suspendedRef\.current/);
 assert.match(component,/await adminPreviewRequest\(beginAuthority\(\),quick\?"\?check=1":"",\{signal:attemptSignal\},observeSession\)/);
 assert.match(component,/access\.ok!==true\|\|access\.canView!==true\|\|typeof access\.canManage!=="boolean"\)throw Error/);
 assert.doesNotMatch(component,/if\(quick&&\(!published\|\|changed\)\)/);
 assert.match(component,/const html=quick\?null:await ownerPreviewTransportRead\(\(\)=>response\.text\(\),attemptSignal\)/);
 assert.match(component,/makeAdminLiveDocument\(restoreApprovedAdmin\(result\.html\),channel\.current,result\.policy,\{mode:dataScope\.mode,identity:scopeIdentity\}\)/);
 assert.equal((component.match(/restoreApprovedAdmin\(result\.html\)/g)||[]).length,1);
 assert.match(component,/if\(html!==null\)\{published=true;setDocumentHtml\(html\)\}/);
 assert.match(component,/void request\(\)/);
 // The request owns single-flight cleanup for initial loads and later checks;
 // callers must not reintroduce a separate finally that can clear a newer read.
 assert.match(component,/const request=async\(check=false\)=>\{\s*checking=true;const mine=\+\+revision/);
 assert.match(component,/finally\{if\(mine===revision\)checking=false\}/);
 assert.match(component,/const verify=\(\)=>\{if\(checking\|\|cancelled\|\|retrying\)return;void request\(true\)\}/);
 assert.match(component,/const fail=\(e:unknown\)=>\{[^\n]*controller\.abort\(\);clearPreview\(\)/);
 assert.match(component,/const clearPreview=\(\)=>\{[\s\S]*?setDocumentHtml\(""\);roleAccessRef\.current=null;setRoleAccess\(null\)/);
 assert.match(client,/base\+"\/functions\/v1\/owner-admin-preview"\+query/);
 assert.doesNotMatch(source,/\bfetch\s*\(|localStorage|sessionStorage|access_token|Authorization|window\.|document\./);
});

test('published overlay matches every reviewed renderer and style source exactly',()=>{
 const m={exports:{}};vm.runInNewContext(compile(fs.readFileSync(path.resolve(__dirname,'../src/lib/adminPreviewRestore.generated.ts'),'utf8')),{module:m,exports:m.exports});
 const read=n=>fs.readFileSync(path.resolve(__dirname,'../admin-preview',n),'utf8');
 assert.equal(m.exports.oldAdapter,read('legacy-live-data.js'));
 assert.equal(m.exports.newModules,['live-chart-tooltip.js','live-amount-bands.js','live-order-business.js','live-member-counts.js','live-submission-analysis.js','live-comparison.js','live-reference-layout.js','live-empty-pages.js','live-hourly-rate-data.js', 'live-amount-rate-data.js', 'live-hourly-rate-windows.js', 'live-band-success-matrices-ui.js', 'live-hourly-rate-controller.js', 'live-analysis-drilldown.js','live-matrix-custom-range.js','live-pages-reference.js','live-rates-restored.js','live-duration-reference.js','live-payout-config.js','live-filter-controls.js','live-configuration.js','live-provider-aliases.js','live-provider-intake.js','live-provider-summary.js','live-provider-orders.js','live-provider-sticky.js','live-collected-data.js','live-report-data.js','live-team-sheet-query.js','live-pending-snapshot.js','live-pending-analysis.js','live-pending-orders.js','live-withdraw-pages.js','live-workorder-reconciliation-batch.js','live-deposit-tickets.js','live-workorder-operations.js','live-sync-health.js','live-presence.js','live-success-analysis.js','live-daily-comparison.js','live-collector-control.js','live-collector-records.js','live-channel-status.js','live-provider-snapshot-shadow.js','live-provider-published.js','live-statistic-windows.js','live-prepared-aggregates.js','live-platform-lifecycle.js','live-payout-attempts.js','live-payout-stage-analysis.js','live-data.js'].map(read).join('\n'));
 assert.equal(m.exports.restoredCss,['live-chart-tooltip.css','live-restored.css','live-matrix-custom-range.css','live-reference-pages.css','live-payout-config.css','live-configuration.css','live-sync-health.css','live-band-success-matrices-ui.css', 'live-analysis-drilldown.css','live-report-data.css','live-pending-analysis.css','live-pending-orders.css','live-presence.css','live-success-analysis.css','live-platform-coverage.css','live-daily-comparison.css','live-collector-control.css','live-collector-records.css','live-channel-status.css','live-statistic-windows.css','live-payout-attempts.css','live-search-controls.css'].map(read).join('\n'));
});
