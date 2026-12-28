const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {PGlite}=require('@electric-sql/pglite');
const root=path.join(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const {build}=require('../scripts/build-india-moneypay-rapay-alias-patch.cjs');
const previous=build(require('./fixtures/india-moneypay-rapay-alias-baseline.json')).changes
  .filter(f=>!f.signature.includes('team_provider'));
const pakistan=read('supabase/migrations/20261116130412_pakistan_provider_channel_aliases.sql');
const migration=read('supabase/migrations/20261204075108_arzupay_global_exact_provider_alias.sql');

test('only the approved entire label is shared across countries and query inputs',()=>{
  const ts=require('./load-typescript.cjs').loadTs(path.join(root,'src/lib/thirdPartyNameMap.ts'));
  const browser={window:{}};
  vm.runInNewContext(read('admin-preview/live-provider-aliases.js'),browser);
  for(const [canonical,query] of [[ts.canonicalThirdPartyName,ts.confirmedThirdPartyQueryNames],
    [browser.window.HensemProviderNames.canonical,browser.window.HensemProviderNames.queryNames]]){
    for(const country of ['IN','ID','PK',undefined]){
      assert.equal(canonical('ArzuPay-QR',country),'ArzuPay');
      for(const raw of ['ArzuPay-QR2','OtherPay-QR'])assert.equal(canonical(raw,country),raw);
      assert.deepEqual([...query(['ArzuPayINR'],country)],['ArzuPayINR']);
      for(const name of ['ArzuPay','ArzuPay-QR']){
        assert.deepEqual([...query([name],country,['ArzuPay-QR','ArzuPayINR','OtherPay-QR'])],['ArzuPay','ArzuPay-QR']);
      }
    }
  }
});

test('install preserves existing aliases and grants while both report resolvers accept the global alias',async()=>{
  const db=new PGlite();
  try{
    await db.exec('create schema private; create role authenticated; create role anon; create role service_role;');
    // Replay the version this hash-guarded migration was actually built for.
    // Today's generated aliases also include later additions in other countries.
    for(const f of previous){
      await db.exec(f.desired_definition);
      await db.exec('revoke all on function '+f.signature+' from public, anon, authenticated, service_role;'+
        'grant all on function '+f.signature+' to postgres;');
    }
    await db.exec(pakistan);
    await db.exec(migration);
    await db.exec(migration);
    for(const country of ['IN','ID','PK']){
      const {rows}=await db.query(`select private.dashboard_admin_live_provider_alias($1,name) AS display,
        private.dashboard_admin_live_confirmed_usdt_provider($1,name) AS confirmed
        from unnest(array['ArzuPay-QR','ArzuPayINR','ArzuPay-QR2','OtherPay-QR']) name`,[country]);
      assert.deepEqual(rows,[{display:'ArzuPay',confirmed:'ArzuPay'},
        {display:'ArzuPayINR',confirmed:null},{display:'ArzuPay-QR2',confirmed:null},{display:'OtherPay-QR',confirmed:null}]);
    }
    const {rows}=await db.query(`select private.dashboard_admin_live_provider_alias('IN','ATPay-QR') as existing,
      has_function_privilege('authenticated','private.dashboard_global_exact_provider_alias(text)','execute') as callable`);
    assert.deepEqual(rows,[{existing:'ATPay',callable:false}]);
  }finally{await db.close();}
});
