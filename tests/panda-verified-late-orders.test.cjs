const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const { createHash } = require('node:crypto');
const fs = require('node:fs'), path = require('node:path');
const { columns } = require('./fixtures/panda-schema.json');
const migrations = path.resolve(__dirname, '../supabase/migrations');
const script = fs.readFileSync(path.join(migrations, fs.readdirSync(migrations)
  .find(n => n.endsWith('_panda_verified_late_orders.sql'))), 'utf8');
const verifier = script.match(/CREATE OR REPLACE FUNCTION private\.dashboard_admin_panda_range_evidence\([\s\S]*?\$function\$;/)[0];
const db = new PGlite();
const digest = ids => createHash('sha256').update(JSON.stringify(ids)).digest('hex');
const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12,'0');
const start = '2025-01-01T03:00:00Z', end = '2025-01-01T03:30:00Z';
const next = '2025-01-01T04:00:00Z', created = '2025-01-01T03:28:18.681Z';
const earlier = '2025-01-01T03:32:00Z', later = '2025-01-01T04:02:00Z';
const withdraw = 'reviewed_withdrawal';
before(async () => {
  await db.exec('create schema private; create schema panda_private;');
  for (const table of ['order_scopes','order_scans','order_scan_members','panda_order_details','panda_order_coverage_receipts']) {
    const cols = columns.filter(c => c.table === table);
    await db.exec('create table '+cols[0].schema+'.'+table+' ('+cols.map(c=>c.column+' '+c.type).join(',')+');');
  }
  await db.exec("insert into panda_private.order_scopes(platform,platform_label,country_code,region_id,currency) values ('demo','Demo','BR',1,'BRL');");
  await db.exec(verifier);
});
after(async () => db.close());

async function receipt(n, dir, ids, update = false) {
  const verified = !update || dir === 'deposit';
  const axis = update ? (verified ? 'source_updated_at' : 'completed_at') : 'created_at';
  const scope = [id(n),'demo',dir,axis,update?end:start,update?next:end,update?later:earlier];
  await db.query(`insert into panda_private.order_scans
    (scan_id,platform,direction,window_axis,window_start,window_end,observed_at,finalized_at)
    values($1,$2,$3,$4,$5,$6,$7,now())`,scope);
  await db.query(`insert into public.panda_order_coverage_receipts
    (scan_id,platform,direction,window_axis,window_start,window_end,observed_at,received_at,
     expected_count,member_ids_hash,row_axis_bounds_verified,coverage_kind)
    values ($1,$2,$3,$4,$5,$6,$7,now(),$8,$9,$10,$11)`,
    [...scope,ids.length,digest(ids),verified,verified?'row_axis_verified':'source_query_membership']);
  for (const key of ids) await db.query(`insert into panda_private.order_scan_members
    (scan_id,order_id,axis_value,row_hash) values($1,$2,$3,$4)`,
    [id(n),key,update ? (verified ? earlier : null) : created,update?'updated':'original']);
}
async function detail(key, dir=withdraw, updated=false) {
  await db.query(`insert into public.panda_order_details
    (platform,direction,order_id,created_at,source_updated_at,observed_at,row_hash,received_at)
    values('demo',$1,$2,$3,$4,$5,$6,now())`,
    [dir,key,created,dir==='deposit'?earlier:null,updated?later:earlier,updated?'updated':'original']);
}
async function read(d='withdraw', until=end) {
  return (await db.query("select private.dashboard_admin_panda_range_evidence('Demo',$1,$2,$3) as r",
    [d,start,until])).rows[0].r;
}
const run = (name,fn) => test(name,async () => {
  await db.exec('begin');
  try { await fn(); } finally { await db.exec('rollback'); }
});
run('no receipts is not a zero day; authenticated empty manifest is', async()=>{
  assert.equal((await read()).receiptGap,true);
  assert.equal((await read()).zeroConfirmed,false);
  await receipt(1,withdraw,[]);
  const r = await read();
  assert.equal(r.status,'zero_complete');
  assert.ok(r.complete && r.zeroConfirmed && r.received);
  assert.equal((await read('withdraw',next)).complete,false);
});
run('a reviewed withdrawal appearing later is proved by a finalized scan, not a fake completion',async()=>{
  await receipt(1,withdraw,['A']);
  await detail('A',withdraw,true);
  await detail('B',withdraw,true);
  assert.equal((await read()).unmatchedOrderCount,1);
  await receipt(2,withdraw,['B'],true);
  const r = await read();
  assert.equal(r.complete,true);
  assert.equal(r.count,2);
  assert.equal(r.lateOrderCount,1);
  assert.equal(r.missingOrderCount,0);
  assert.equal(r.coverageScope,'reviewed_withdrawal_list_only');
  assert.ok(!JSON.stringify(r).includes(id(2)));
});
run('equal totals do not hide a missing original even with a genuine late order',async()=>{
  await receipt(1,withdraw,['A','B']);
  await detail('A'); await detail('C',withdraw,true);
  await receipt(2,withdraw,['C'],true);
  const r=await read();
  assert.equal(r.count,2);
  assert.equal(r.missingOrderCount,1);
  assert.equal(r.lateOrderCount,1);
  assert.equal(r.complete,false);
  assert.equal((await read('withdraw','2025-01-01T03:15:00Z')).missingOrderCount,0);
});
run('same ID at another creation time is a mismatch, not a confirmed missing business order',async()=>{
  await receipt(1,withdraw,['A']); await detail('A');
  await db.exec("update public.panda_order_details set created_at=created_at+interval '1 millisecond'");
  const r=await read();
  assert.equal(r.receiptMismatch,true); assert.equal(r.complete,false); assert.equal(r.missingOrderCount,0);
});
run('broken member list and changed ID with same cardinality cannot certify missing orders',async()=>{
  await receipt(1,withdraw,['A']);
  await db.exec("update panda_private.order_scan_members set order_id='B'");
  assert.equal((await read()).receiptMismatch,true);
  assert.equal((await read()).missingOrderCount,0);
  await db.exec("delete from panda_private.order_scan_members");
  assert.equal((await read()).complete,false);
});
run('deposit update must prove the precise update timestamp inside the half-open interval',async()=>{
  await receipt(1,'deposit',[]); await detail('A','deposit',true);
  await receipt(2,'deposit',['A'],true);
  assert.equal((await read('charge')).lateOrderCount,1);
  assert.equal((await read('charge')).complete,true);
  await db.query("update panda_private.order_scan_members set axis_value=$1",[next]);
  await db.query("update public.panda_order_details set source_updated_at=$1",[next]);
  assert.equal((await read('charge')).complete,false);
});
for (const [name,sql] of [
 ['open scan','update panda_private.order_scans set finalized_at=null'],
 ['different platform',"update panda_private.order_scans set platform='other'"],
 ['wrong direction',"update public.panda_order_coverage_receipts set direction='deposit'"],
 ['changed row hash',"update panda_private.order_scan_members set row_hash='conflict'"],
 ['mismatched receipt',"update public.panda_order_coverage_receipts set window_end=window_end-interval '1 second'"],
 ['mislabelled membership',"update public.panda_order_coverage_receipts set coverage_kind='row_axis_verified'"],
 ['invented completion',"update panda_private.order_scan_members set axis_value='2025-01-01 03:31+00'"],
 ['future receipt',"update public.panda_order_coverage_receipts set received_at=now()+interval '1 day'"],
 ['unrelated order',"update panda_private.order_scan_members set order_id='other'"]
]) run('reject evidence from '+name,async()=>{
  await receipt(1,withdraw,[]); await detail('B',withdraw,true); await receipt(2,withdraw,['B'],true);
  await db.query(sql+' where scan_id=$1',[id(2)]);
  const r=await read();
  assert.equal(r.complete,false); assert.equal(r.unmatchedOrderCount,1);
});
run('verification cap fails closed',async()=>{
  await receipt(1,withdraw,[]);
  await db.exec('update public.panda_order_coverage_receipts set expected_count=250001');
  const r=await read();
  assert.equal(r.complete,false); assert.equal(r.verificationBudgetExceeded,true);
  assert.equal(r.missingOrderCount,null);
});
