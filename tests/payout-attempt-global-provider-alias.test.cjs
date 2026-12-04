const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {PGlite}=require('@electric-sql/pglite');
const root=path.join(__dirname,'..');
const read=file=>fs.readFileSync(path.join(root,file),'utf8');
const aliases=read('supabase/admin-live-provider-aliases.sql');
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
    await db.exec(aliases);
    // Reconstruct the preceding version with only the two lookup hooks removed.
    const definitions=(await db.query(`select pg_get_functiondef(p.oid) as ddl from pg_proc p
      where p.oid in ('private.dashboard_admin_live_provider_alias(text,text)'::regprocedure,
      'private.dashboard_admin_live_confirmed_usdt_provider(text,text)'::regprocedure)`)).rows;
    for(const {ddl} of definitions){
      const previous=ddl.replace('private.dashboard_global_exact_provider_alias(raw_name),','')
        .replace('select coalesce(private.dashboard_global_exact_provider_alias(p_raw),(case','select (case')
        .replace(",'-','g'));",",'-','g');");
      await db.exec(previous);
    }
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
