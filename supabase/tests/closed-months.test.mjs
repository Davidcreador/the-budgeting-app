import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  freshDb, closeAll, as, one, rows, rejects, createDecember, payPeriodId, expenseId, DAVID, PAU,
} from './harness.mjs';

after(closeAll);

test('closed month: rejects writes, allows only reopening; close and reopen are audited', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const agua = await as(db, DAVID, (tx) => expenseId(tx, monthId, 'Agua'));
  const pp30 = await as(db, DAVID, (tx) => payPeriodId(tx, monthId, 30));
  await as(db, DAVID, (tx) =>
    tx.query(`insert into public.extra_income (month_id, name, amount_crc) values ($1, 'Venta', 50000)`, [monthId]));
  const extraId = (await one(db, 'select id from public.extra_income')).id;

  // close (closed_by comes from the session user, not the client)
  await as(db, DAVID, (tx) => tx.query('update public.months set closed_at = now(), closed_by = $2 where id = $1', [monthId, PAU]));
  const m = await one(db, 'select closed_at, closed_by from public.months where id = $1', [monthId]);
  assert.notEqual(m.closed_at, null);
  assert.equal(m.closed_by, DAVID);
  let c = await one(db, `select * from public.changes where table_name = 'months' order by id desc limit 1`);
  assert.equal(c.action, 'updated');
  assert.equal(c.before.closed_at, null);
  assert.equal(c.after.closed_by, DAVID);

  const closed = /is closed/;
  await rejects(as(db, PAU, (tx) => tx.query('update public.expenses set amount_crc = 1 where id = $1', [agua])), closed);
  await rejects(as(db, PAU, (tx) => tx.query('update public.expenses set paid_at = now() where id = $1', [agua])), closed);
  await rejects(as(db, PAU, (tx) => tx.query('update public.expenses set deleted_at = now() where id = $1', [agua])), closed);
  await rejects(as(db, PAU, (tx) =>
    tx.query(`insert into public.expenses (pay_period_id, month_id, name, amount_crc) values ($1, $2, 'X', 1)`, [pp30, monthId])), closed);
  await rejects(as(db, PAU, (tx) =>
    tx.query(`insert into public.extra_income (month_id, name, amount_crc) values ($1, 'X', 1)`, [monthId])), closed);
  await rejects(as(db, PAU, (tx) => tx.query('update public.extra_income set amount_crc = 2 where id = $1', [extraId])), closed);
  await rejects(as(db, PAU, (tx) => tx.query(`update public.pay_periods set pay_date = '2026-12-01' where id = $1`, [pp30])), closed);
  await rejects(as(db, PAU, (tx) =>
    tx.query(`insert into public.pay_periods (month_id, pay_date, slot) values ($1, '2026-12-01', 15)`, [monthId])), closed);
  await rejects(as(db, PAU, (tx) => tx.query(`update public.months set note = 'x' where id = $1`, [monthId])), closed);
  await rejects(as(db, PAU, (tx) => tx.query(`update public.months set actual_rate = 440 where id = $1`, [monthId])), closed);
  // reopening must not smuggle in other changes
  await rejects(as(db, PAU, (tx) =>
    tx.query(`update public.months set closed_at = null, closed_by = null, salary_usd = 1 where id = $1`, [monthId])), closed);
  // physical delete of the closed month row (owner bypasses RLS, trigger still applies)
  await rejects(db.query('delete from public.months where id = $1', [monthId]), closed);

  // reopen
  await as(db, PAU, (tx) => tx.query('update public.months set closed_at = null, closed_by = null where id = $1', [monthId]));
  c = await one(db, `select * from public.changes where table_name = 'months' order by id desc limit 1`);
  assert.equal(c.action, 'updated');
  assert.equal(c.changed_by, PAU);
  assert.equal(c.before.closed_by, DAVID);
  assert.equal(c.after.closed_at, null);
  assert.equal(c.after.closed_by, null);

  // writable again
  await as(db, PAU, (tx) => tx.query('update public.expenses set amount_crc = 50000 where id = $1', [agua]));
  assert.equal((await one(db, 'select amount_crc from public.expenses where id = $1', [agua])).amount_crc, 50000);
});

test('expenses cannot be moved into a closed month', async () => {
  const db = await freshDb();
  const dec = await as(db, DAVID, createDecember);
  const nov = await as(db, DAVID, (tx) => one(tx, `select public.create_month_from_base(
    'Noviembre 2026', '2026-11-01', 3975, 430, null, '2026-10-30', '2026-11-15') id`)).then((r) => r.id);
  await as(db, DAVID, (tx) => tx.query('update public.months set closed_at = now() where id = $1', [nov]));
  const novPP = await as(db, DAVID, (tx) => payPeriodId(tx, nov, 30));
  const agua = await as(db, DAVID, (tx) => expenseId(tx, dec, 'Agua'));
  await rejects(as(db, DAVID, (tx) =>
    tx.query('update public.expenses set pay_period_id = $2, month_id = $3 where id = $1', [agua, novPP, nov])), /is closed/);
});

test('physical delete of expenses and extra_income is rejected', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  await as(db, DAVID, (tx) =>
    tx.query(`insert into public.extra_income (month_id, name, amount_crc) values ($1, 'Venta', 50000)`, [monthId]));

  // App role: no DELETE privilege at all.
  await rejects(as(db, DAVID, (tx) => tx.query('delete from public.expenses')), /permission denied/);
  await rejects(as(db, DAVID, (tx) => tx.query('delete from public.extra_income')), /permission denied/);
  // Owner / service role: the trigger still refuses.
  await rejects(db.query('delete from public.expenses'), /cannot be deleted/);
  await rejects(db.query('delete from public.extra_income'), /cannot be deleted/);

  assert.equal((await one(db, 'select count(*)::int n from public.expenses')).n, 12);
  assert.equal((await one(db, 'select count(*)::int n from public.extra_income')).n, 1);
});

test('expenses.month_id must match the pay period', async () => {
  const db = await freshDb();
  const dec = await as(db, DAVID, createDecember);
  const nov = await as(db, DAVID, (tx) => one(tx, `select public.create_month_from_base(
    'Noviembre 2026', '2026-11-01', 3975, 430, null, '2026-10-30', '2026-11-15') id`)).then((r) => r.id);
  const decPP = await as(db, DAVID, (tx) => payPeriodId(tx, dec, 30));
  await rejects(as(db, DAVID, (tx) =>
    tx.query(`insert into public.expenses (pay_period_id, month_id, name, amount_crc) values ($1, $2, 'X', 1)`, [decPP, nov])),
  /foreign key/);
  const r = await rows(db, 'select month_id from public.expenses where pay_period_id = $1', [decPP]);
  assert.ok(r.every((x) => x.month_id === dec));
});
