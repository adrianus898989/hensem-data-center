/* Only the eight source-verified Brazil AR merchants use these PIX codes.
 * Test the actual deployment fragment. No credentials or live orders needed. */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {PGlite} = require('@electric-sql/pglite');
const read = kind => fs.readFileSync(path.resolve(__dirname,
  '../supabase/maintenance/ar-br-pix-recharge-20261228.' + kind + '.sql'), 'utf8');
const install = read('install'), rollback = read('rollback');
const fragments = text => [...text.matchAll(/-- br_ar_pix_dec27:[^\n]+\n([\s\S]*?end if;)/g)].map(m => m[1]);
const sites = ['POP555','POP678','POP888','POPBEM','POPBRA','POPCEU','POPLUA','POPPG'];
const names = {PIX35:'UnivePay',PIX16:'BestPay',PIX34:'GDP支付',PIX41:'QQPay'};

test('all five AR projections use the same guarded expression and rollback removes it',()=>{
  const parts = fragments(install);
  assert.equal(parts.length,5);
  assert.equal(new Set(parts).size,1);
  assert.deepEqual(parts,fragments(rollback));
  for(const sql of [install,rollback]){
    assert.doesNotMatch(sql,/\b(?:insert into|update|delete from|truncate)\s+(?:public|private)\./i);
    assert.match(sql,/b\.affected IS DISTINCT FROM \(b\.dep IS DISTINCT FROM a\.dep\)/);
  }
  assert.match(install,/c\.order_type='deposit'/);
  assert.match(install,/s USING\(source_origin,source_tenant_id,order_type,snapshot_id,observed_at\)/);
  assert.match(install,/v\.variants IS DISTINCT FROM 1/);
  assert.match(install,/prepared_aggregate_compute/);
});

test('provider names change before filters, preserving the raw identity and the historical boundary', async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  // The fixture keeps the same marker as the source SELECT and substitutes no user input.
  await db.exec(`
    create table scopes(source text,team text,scope_group text,currency text,timezone text,source_name text);
    create table orders(raw_channel text,order_kind text,applied_at timestamp,expected text);
    create function projected(v_platform scopes) returns text language plpgsql as $body$
    declare v_source text:=$q$
      select case when false then null else coalesce(nullif(btrim(a.raw_channel),''),'未识别通道') end as provider,
        a.raw_channel as raw_provider,a.expected from orders a
    $q$;
    begin ` + fragments(install)[0] + `
      return v_source;
    end $body$;
  `);
  const scope = ['ar','M8','BR','BRL','America/Sao_Paulo','POP555'];
  const cases = sites.map(site=>[...scope.slice(0,-1),site]);
  for(const [index,value] of ['panda','Other','IN','INR','UTC','Other'].entries())
    cases.push(scope.map((x,i)=>i===index?value:x));
  for(const row of cases)await db.query('insert into scopes values($1,$2,$3,$4,$5,$6)',row);
  for(const raw of [...Object.keys(names),'H88Pay','PIX22','PIX-35','PIX35X','PIX23']){
    for(const [kind,time,expected] of [
      ['recharge','2026-12-27',names[raw]||raw],['recharge','2026-12-28',names[raw]||raw],
      ['withdraw','2026-12-28',raw],['recharge','2026-12-26 23:59:59.999',raw]
    ])await db.query('insert into orders values ($1,$2,$3,$4)',[raw,kind,time,expected]);
  }
  const rows=(await db.query('select projected(s) expr from scopes s order by ctid')).rows;
  for(const [i,{expr}] of rows.entries()){
    for(const row of (await db.query(expr)).rows)
      assert.equal(row.provider, i<sites.length?row.expected:row.raw_provider);
    const subset=await db.query('select * from ('+expr+') t where provider=$1',['UnivePay']);
    assert.deepEqual(subset.rows.map(r=>r.raw_provider),i<sites.length?['PIX35','PIX35']:[]);
  }
});

test('configuration check flags missing, renamed and conflicting PIX providers without relabelling orders',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const check=read('verify');
  assert.doesNotMatch(check,/\b(?:insert|update|delete|truncate|alter)\b/i);
  await db.exec(`
    create schema private;
    create table private.dashboard_admin_provider_overrides(country text,platform text,raw_provider text);
    create table bindings(site text,code text,provider text,observed_at timestamptz default '2026-12-28 09:30Z');
    insert into bindings(site,code,provider) values
      ('POP555','PIX35','UnivePayBRL'),('POP555','PIX35',null),
      ('POPBRA','PIX35','NewPay'),('POPLUA','PIX35','UnivePayBRL'),
      ('POPCEU','PIX35','NewPay'),('POPCEU','PIX35','UnivePayBRL'),
      ('POPPG','PIX35','UnivePayBRL');
    insert into private.dashboard_admin_provider_overrides values ('BR','POPPG','PIX35');
  `);
  const query=check.replace(/live AS \([\s\S]*?\n\)\nSELECT s\.site/, 'live AS (table bindings) SELECT s.site');
  const {rows}=await db.query(query);
  assert.equal(rows.length,32);
  const found=Object.fromEntries(rows.filter(r=>r.code==='PIX35').map(r=>[r.site,r.verdict]));
  assert.deepEqual(found,{POP555:'missing_provider',POP678:'absent',POP888:'absent',
    POPBEM:'absent',POPBRA:'reassigned',POPCEU:'conflicting_providers',POPLUA:'match',POPPG:'override'});
});
