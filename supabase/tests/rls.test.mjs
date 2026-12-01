// RLS is tested for real: PGlite supports SET ROLE, so these run as the
// `authenticated` / `anon` roles with the JWT subject set like PostgREST does.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  freshDb, closeAll, as, asAnon, one, rows, rejects, createDecember, payPeriodId, DAVID, PAU, STRANGER,
} from './harness.mjs';

after(closeAll);

test('profiles are created on sign-up with a name from metadata or the email', async () => {
  const db = await freshDb();
  const p = await rows(db, 'select id, name from public.profiles order by name');
  assert.deepEqual(p, [{ id: DAVID, name: 'David' }, { id: PAU, name: 'pau' }]);
});

test('profiles: members read all, update only their own name', async () => {
  const db = await freshDb();
  assert.equal((await as(db, DAVID, (tx) => rows(tx, 'select * from public.profiles'))).length, 2);
  await as(db, PAU, (tx) => tx.query(`update public.profiles set name = 'Pau' where id = $1`, [PAU]));
  const r = await as(db, DAVID, (tx) => tx.query(`update public.profiles set name = 'Hacked' where id = $1`, [PAU]));
  assert.equal(r.affectedRows, 0);
  assert.equal((await one(db, 'select name from public.profiles where id = $1', [PAU])).name, 'Pau');
  await rejects(as(db, DAVID, (tx) => tx.query(`update public.profiles set id = gen_random_uuid() where id = $1`, [DAVID])), /permission denied/);
  await rejects(as(db, DAVID, (tx) => tx.query(`insert into public.profiles (id, name) values (gen_random_uuid(), 'x')`)), /permission denied/);
});

test('an authenticated user without a profile row sees nothing and cannot write', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const pp = await as(db, DAVID, (tx) => payPeriodId(tx, monthId, 30));
  // Simulate an auth user that is not part of the household.
  await db.query(`insert into auth.users (id, email) values ($1, 'stranger@example.com')`, [STRANGER]);
  await db.query('delete from public.profiles where id = $1', [STRANGER]);

  await as(db, STRANGER, async (tx) => {
    for (const t of ['profiles', 'months', 'pay_periods', 'base_expenses', 'expenses', 'extra_income', 'changes',
      'month_summary', 'pay_period_summary', 'extra_balance']) {
      assert.equal((await one(tx, `select count(*)::int n from public.${t}`)).n, 0, t);
    }
    assert.equal((await rows(tx, 'select * from public.month_comparison($1)', [monthId])).length, 0);
    const u = await tx.query(`update public.months set note = 'x'`);
    assert.equal(u.affectedRows, 0);
    const u2 = await tx.query(`update public.expenses set amount_crc = 1`);
    assert.equal(u2.affectedRows, 0);
  });
  const rls = /row-level security/;
  await rejects(as(db, STRANGER, (tx) => tx.query(
    `insert into public.months (label, period_start, salary_usd, exchange_rate) values ('x', '2027-01-01', 1, 1)`)), rls);
  await rejects(as(db, STRANGER, (tx) => tx.query(
    `insert into public.expenses (pay_period_id, month_id, name, amount_crc) values ($1, $2, 'x', 1)`, [pp, monthId])), rls);
  await rejects(as(db, STRANGER, (tx) => tx.query(
    `insert into public.extra_income (month_id, name, amount_crc) values ($1, 'x', 1)`, [monthId])), rls);
  await rejects(as(db, STRANGER, (tx) => tx.query(
    `insert into public.base_expenses (name, default_amount_crc, period_slot) values ('x', 1, 30)`)), rls);
  await rejects(as(db, STRANGER, (tx) => tx.query(
    `select public.create_month_from_base('x', '2027-01-01', 1, 1, null, '2026-12-30', '2027-01-15')`)), rls);
  // and nothing changed
  assert.equal((await one(db, `select count(*)::int n from public.months where note is not null`)).n, 0);
  assert.equal((await one(db, 'select count(*)::int n from public.months')).n, 1);
});

test('anon has no access at all', async () => {
  const db = await freshDb();
  await as(db, DAVID, createDecember);
  for (const t of ['profiles', 'months', 'expenses', 'changes', 'month_summary']) {
    await rejects(asAnon(db, (tx) => tx.query(`select * from public.${t}`)), /permission denied/);
  }
  await rejects(asAnon(db, (tx) => tx.query(
    `select public.create_month_from_base('x', '2027-01-01', 1, 1, null, '2026-12-30', '2027-01-15')`)), /permission denied/);
});

test('created_by cannot be spoofed', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const pp = await as(db, DAVID, (tx) => payPeriodId(tx, monthId, 15));
  const r = await as(db, DAVID, (tx) => one(tx,
    `insert into public.expenses (pay_period_id, name, amount_crc, created_by) values ($1, 'x', 1, $2) returning created_by`, [pp, PAU]));
  assert.equal(r.created_by, DAVID);
});
