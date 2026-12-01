import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { freshDb, closeAll, one } from './harness.mjs';

after(closeAll);

const MIGRATION = new URL('../migrations/20261201000900_realtime.sql', import.meta.url);

test('realtime: changes is added to supabase_realtime when that publication exists (idempotent)', async () => {
  const db = await freshDb();
  // Without the publication (plain Postgres / PGlite) the migration already ran as a no-op.
  assert.equal((await one(db, `select count(*)::int n from pg_publication where pubname = 'supabase_realtime'`)).n, 0);
  await db.exec('create publication supabase_realtime');
  const sql = await readFile(MIGRATION, 'utf8');
  await db.exec(sql);
  await db.exec(sql);
  const r = await one(db, `select count(*)::int n from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'changes'`);
  assert.equal(r.n, 1);
});
