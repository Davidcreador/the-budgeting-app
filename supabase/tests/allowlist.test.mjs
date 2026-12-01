import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, closeAll, as, asAnon, one, rows, rejects, DAVID } from './harness.mjs';

after(closeAll);

const NEW_USER = '00000000-0000-4000-8000-0000000000b1';

test('allowlist: a profile is created only for allowlisted emails, case-insensitively', async () => {
  const db = await freshDb();
  // Harness allowlists 'David@Example.com' (mixed case) and signs up 'david@example.com'.
  assert.equal((await one(db, 'select name from public.profiles where id = $1', [DAVID])).name, 'David');

  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'stranger@example.com', '{"name":"S"}')`, [NEW_USER]);
  assert.equal((await rows(db, 'select 1 from public.profiles where id = $1', [NEW_USER])).length, 0);
  // and without a profile, nothing is visible
  assert.equal((await as(db, NEW_USER, (tx) => one(tx, 'select count(*)::int n from public.base_expenses'))).n, 0);
});

test('allowlist: the name from the allowlist wins over auth metadata', async () => {
  const db = await freshDb();
  await db.query(`insert into public.allowed_emails (email, name) values ('Third@Example.com', 'Tercera')`);
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'THIRD@example.com ', '{"name":"T"}')`, [NEW_USER]);
  assert.equal((await one(db, 'select name from public.profiles where id = $1', [NEW_USER])).name, 'Tercera');
  // one entry per address whatever its case
  await rejects(db.query(`insert into public.allowed_emails (email) values ('third@example.com')`), /duplicate key/);
});

test('allowlist: no API role can read or write it', async () => {
  const db = await freshDb();
  for (const sql of [
    'select * from public.allowed_emails',
    `insert into public.allowed_emails (email) values ('x@y.z')`,
    `update public.allowed_emails set name = 'x'`,
    'delete from public.allowed_emails',
  ]) {
    await rejects(as(db, DAVID, (tx) => tx.query(sql)), /permission denied/);
    await rejects(asAnon(db, (tx) => tx.query(sql)), /permission denied/);
  }
});

test('allowlist: seed.sql leaves the table empty (real emails are added by the owner)', async () => {
  const { readFile } = await import('node:fs/promises');
  const seed = await readFile(new URL('../seed.sql', import.meta.url), 'utf8');
  const active = seed.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.doesNotMatch(active, /allowed_emails/);
});
