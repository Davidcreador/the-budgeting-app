// Test harness: PGlite (Postgres in WASM) with minimal Supabase stubs.
// The stubs live here only; migrations must never contain them.
import { PGlite } from '@electric-sql/pglite';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const supabaseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal stand-in for what Supabase provides before user migrations run.
const SUPABASE_STUBS = `
  create role anon nologin;
  create role authenticated nologin;
  create schema auth;
  create table auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
`;

export const DAVID = '00000000-0000-4000-8000-00000000da71';
export const PAU = '00000000-0000-4000-8000-0000000000a0';
export const STRANGER = '00000000-0000-4000-8000-00000000057a';

let template;
const open = [];

/** Close every database opened by this file (PGlite keeps the process alive otherwise). */
export async function closeAll() {
  const all = open.splice(0);
  if (template) all.push(await template);
  template = undefined;
  await Promise.all(all.map((db) => db.close()));
}

async function buildTemplate() {
  const db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  const migrationsDir = path.join(supabaseDir, 'migrations');
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.length > 0, 'no migrations found');
  for (const f of files) {
    try {
      await db.exec(await readFile(path.join(migrationsDir, f), 'utf8'));
    } catch (e) {
      throw new Error(`migration ${f} failed: ${e.message}`);
    }
  }
  await db.exec(await readFile(path.join(supabaseDir, 'seed.sql'), 'utf8'));
  // Two household members; profiles are created by the auth.users trigger, only for
  // allowlisted emails (case-insensitive). Test data only: the real list ships empty.
  await db.exec(`insert into public.allowed_emails (email) values ('David@Example.com'), ('pau@example.com')`);
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data) values
       ($1, 'david@example.com', '{"name": "David"}'),
       ($2, 'pau@example.com', null)`,
    [DAVID, PAU],
  );
  return db;
}

/** A fresh database with migrations, seed and the two users applied. */
export async function freshDb() {
  template ??= buildTemplate();
  const db = await (await template).clone();
  open.push(db);
  return db;
}

/** Run fn inside a transaction as an authenticated user (RLS applies). */
export async function as(db, uid, fn) {
  return db.transaction(async (tx) => {
    await tx.exec('set local role authenticated');
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid]);
    return fn(tx);
  });
}

/** Run fn as the anon role. */
export async function asAnon(db, fn) {
  return db.transaction(async (tx) => {
    await tx.exec('set local role anon');
    return fn(tx);
  });
}

export async function one(db, sql, params = []) {
  const r = await db.query(sql, params);
  return r.rows[0];
}

export async function rows(db, sql, params = []) {
  return (await db.query(sql, params)).rows;
}

export async function rejects(promise, pattern) {
  await assert.rejects(promise, (e) => {
    assert.match(e.message, pattern);
    return true;
  });
}

export const DECEMBER = `select public.create_month_from_base(
  'Diciembre 2026', '2026-12-01', 3975, 436, '2026-11-30', '2026-11-30', '2026-12-15') as id`;

export async function createDecember(tx) {
  return (await one(tx, DECEMBER)).id;
}

/** Create a month from base: label, first day, salary, rate, optional exclusions. */
export async function createMonth(tx, label, periodStart, { salary = 3975, rate = 436, exclude = [] } = {}) {
  const r = await one(
    tx,
    `select public.create_month_from_base($1, $2::date, $3, $4, $2::date,
        ($2::date - 1), ($2::date + 14), $5::uuid[]) as id`,
    [label, periodStart, salary, rate, exclude],
  );
  return r.id;
}

export async function baseId(tx, name, slot) {
  return (await one(tx, 'select id from public.base_expenses where name = $1 and period_slot = $2', [name, slot])).id;
}

export async function expenseId(tx, monthId, name, slot = 30) {
  return (
    await one(
      tx,
      `select e.id from public.expenses e join public.pay_periods pp on pp.id = e.pay_period_id
       where e.month_id = $1 and e.name = $2 and pp.slot = $3`,
      [monthId, name, slot],
    )
  ).id;
}

export async function payPeriodId(tx, monthId, slot) {
  return (await one(tx, 'select id from public.pay_periods where month_id = $1 and slot = $2', [monthId, slot])).id;
}
