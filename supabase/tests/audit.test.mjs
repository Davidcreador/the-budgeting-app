import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  freshDb, closeAll, as, one, rows, rejects, createDecember, payPeriodId, DAVID, PAU,
} from './harness.mjs';

after(closeAll);

const lastChange = (tx, rowId) =>
  one(tx, 'select * from public.changes where row_id = $1 order by id desc limit 1', [rowId]);

test('audit: create, update, soft delete and restore are recorded with before/after and author', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const pp15 = await as(db, DAVID, (tx) => payPeriodId(tx, monthId, 15));

  // created (month_id is filled from the pay period when omitted)
  const exp = await as(db, DAVID, (tx) =>
    one(tx, `insert into public.expenses (pay_period_id, name, amount_crc) values ($1, 'Regalos', 20000) returning *`, [pp15]));
  assert.equal(exp.month_id, monthId);
  assert.equal(exp.created_by, DAVID);
  let c = await lastChange(db, exp.id);
  assert.equal(c.action, 'created');
  assert.equal(c.table_name, 'expenses');
  assert.equal(c.month_id, monthId);
  assert.equal(c.changed_by, DAVID);
  assert.equal(c.before, null);
  assert.equal(c.after.amount_crc, 20000);

  // updated, by the other user
  await as(db, PAU, (tx) => tx.query('update public.expenses set amount_crc = 25000 where id = $1', [exp.id]));
  c = await lastChange(db, exp.id);
  assert.equal(c.action, 'updated');
  assert.equal(c.changed_by, PAU);
  assert.equal(c.before.amount_crc, 20000);
  assert.equal(c.after.amount_crc, 25000);
  // created_by is immutable even though Pau edited the row
  assert.equal((await one(db, 'select created_by from public.expenses where id = $1', [exp.id])).created_by, DAVID);

  // soft delete
  await as(db, PAU, (tx) => tx.query('update public.expenses set deleted_at = now() where id = $1', [exp.id]));
  c = await lastChange(db, exp.id);
  assert.equal(c.action, 'deleted');
  assert.equal(c.before.deleted_at, null);
  assert.notEqual(c.after.deleted_at, null);

  // restore
  await as(db, DAVID, (tx) => tx.query('update public.expenses set deleted_at = null where id = $1', [exp.id]));
  c = await lastChange(db, exp.id);
  assert.equal(c.action, 'restored');
  assert.equal(c.changed_by, DAVID);
  assert.notEqual(c.before.deleted_at, null);
  assert.equal(c.after.deleted_at, null);

  const actions = (await rows(db, 'select action from public.changes where row_id = $1 order by id', [exp.id])).map((r) => r.action);
  assert.deepEqual(actions, ['created', 'updated', 'deleted', 'restored']);
});

test('audit: every audited table writes a row; month_id is null only for base_expenses', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  await as(db, DAVID, async (tx) => {
    await tx.query(`insert into public.extra_income (month_id, name, amount_crc) values ($1, 'Venta', 50000)`, [monthId]);
    await tx.query(`insert into public.base_expenses (name, default_amount_crc, period_slot) values ('Gimnasio', 15000, 15)`);
  });
  const byTable = await rows(db, `
    select table_name, count(*)::int n, bool_and(month_id = $1) all_this_month, bool_and(month_id is null) all_null
    from public.changes group by table_name order by table_name`, [monthId]);
  const t = Object.fromEntries(byTable.map((r) => [r.table_name, r]));
  assert.equal(t.months.n, 1);
  assert.equal(t.pay_periods.n, 2);
  assert.equal(t.expenses.n, 12);           // all seeded base expenses copied
  assert.equal(t.extra_income.n, 1);
  assert.equal(t.base_expenses.n, 13);      // 12 from seed.sql (also audited) + 1 here
  for (const name of ['months', 'pay_periods', 'expenses', 'extra_income']) assert.equal(t[name].all_this_month, true, name);
  assert.equal(t.base_expenses.all_null, true);
});

test('audit: a no-op update writes nothing and keeps updated_at', async () => {
  const db = await freshDb();
  const monthId = await as(db, DAVID, createDecember);
  const before = await one(db, 'select count(*)::int n from public.changes');
  const exp = await one(db, `select id, updated_at from public.expenses where month_id = $1 and name = 'Agua'`, [monthId]);

  await as(db, PAU, async (tx) => {
    await tx.query('update public.expenses set name = name, amount_crc = amount_crc where id = $1', [exp.id]);
    await tx.query(`update public.months set label = label, updated_at = now() + interval '1 day' where id = $1`, [monthId]);
  });

  assert.equal((await one(db, 'select count(*)::int n from public.changes')).n, before.n);
  const now = await one(db, 'select updated_at from public.expenses where id = $1', [exp.id]);
  assert.equal(now.updated_at.getTime(), exp.updated_at.getTime());
});

test('audit: changes is append-only (app roles and table owner)', async () => {
  const db = await freshDb();
  await as(db, DAVID, createDecember);
  const n = (await one(db, 'select count(*)::int n from public.changes')).n;
  assert.ok(n > 0);

  await rejects(as(db, DAVID, (tx) => tx.query(`update public.changes set action = 'updated'`)), /permission denied/);
  await rejects(as(db, DAVID, (tx) => tx.query('delete from public.changes')), /permission denied/);
  await rejects(
    as(db, DAVID, (tx) => tx.query(`insert into public.changes (table_name, row_id, action) values ('expenses', gen_random_uuid(), 'created')`)),
    /permission denied/,
  );
  // Second guard: even the owner (superuser here) cannot rewrite history.
  await rejects(db.query(`update public.changes set action = 'updated'`), /append-only/);
  await rejects(db.query('delete from public.changes'), /append-only/);
  await rejects(db.query('truncate public.changes'), /append-only/);

  assert.equal((await one(db, 'select count(*)::int n from public.changes')).n, n);
});
