const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const root = path.resolve(__dirname, '..');
const migration = fs.readFileSync(path.join(root, 'supabase/operations/payout-attempt-role-catalog.sql'), 'utf8');
const frontend = require('../src/lib/dashboardRoleCatalog.json');
const id = 'payout_attempt_failures';
const original = {
  version: 1,
  pages: [{ id: 'provider_payout', moduleId: 'provider' }, { id: 'existing' }],
  permissions: [{ key: 'existing.view' }],
};

async function installFixture(db, catalog) {
  await db.exec('create schema private');
  const { rows } = await db.query(
    "select format('create function private.dashboard_role_catalog() returns jsonb language sql immutable set search_path='''' as %L', 'select ' || quote_literal($1::jsonb::text) || '::jsonb') ddl",
    [JSON.stringify(catalog)],
  );
  await db.exec(rows[0].ddl);
  await db.exec('revoke all on function private.dashboard_role_catalog() from public');
}

async function read(db) {
  return (await db.query('select private.dashboard_role_catalog() as catalog')).rows[0].catalog;
}

test('page registration matches the client and preserves other pages and permissions on replay', async () => {
  const db = new PGlite();
  try {
    await installFixture(db, original);
    await db.exec(migration);
    const page = frontend.pages.find(p => p.id === id);
    assert.ok(page);
    const expected = {
      ...original,
      pages: [original.pages[0], page, original.pages[1]],
      permissions: [...original.permissions, ...page.actions.map(action => ({ key: id + '.' + action.id }))],
    };
    assert.deepEqual(await read(db), expected);
    await db.exec(migration);
    assert.deepEqual(await read(db), expected);
  } finally { await db.close(); }
});

test('conflicting existing registrations cannot acquire new permissions', async () => {
  const db = new PGlite();
  try {
    const partial = { ...original, permissions: [...original.permissions, { key: id + '.detail' }] };
    await installFixture(db, partial);
    await assert.rejects(db.exec(migration), /payout_attempt_role_catalog_conflict/);
    assert.deepEqual(await read(db), partial);
  } finally { await db.close(); }
});

test('AR timing adds a separate assignable role and does not widen other menus on first install or replay', async () => {
  const db = new PGlite(), id = 'payout_stage_analysis';
  const operation = fs.readFileSync(path.join(root,'supabase/operations/payout-stage-role-catalog.sql'),'utf8');
  const previous = {pages: [{id:'auto_withdraw',moduleId:'merchant',requests:['autoWithdraw']},{id:'other'}],permissions:[{key:'auto_withdraw.view'}]};
  try {
    await installFixture(db,previous);
    const entry=frontend.pages.find(p=>p.id===id);
    const expected={pages:[previous.pages[0],entry,previous.pages[1]],permissions:[...previous.permissions,...['view','query','detail'].map(action=>({key:id+'.'+action}))]};
    await db.exec(operation);assert.deepEqual(await read(db),expected);
    await db.exec(operation);assert.deepEqual(await read(db),expected);
  } finally {await db.close();}
});
