import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, closeAll, as, one, rows, createMonth, expenseId, DAVID, PAU } from './harness.mjs';

after(closeAll);

// Month starts relative to today's month in Costa Rica, so the trigger's notion
// of "current month" can be tested without a fake clock.
async function monthStarts(db) {
  return one(db, `
    with c as (select date_trunc('month', now() at time zone 'America/Costa_Rica')::date d)
    select to_char(d - interval '1 month', 'YYYY-MM-DD') prev,
           to_char(d, 'YYYY-MM-DD') cur,
           to_char(d + interval '1 month', 'YYYY-MM-DD') next,
           to_char(d + interval '2 month', 'YYYY-MM-DD') later
    from c`);
}

test('changing a base expense updates the current and later open months only', async () => {
  const db = await freshDb();
  const d = await monthStarts(db);
  const m = await as(db, DAVID, async (tx) => ({
    prev: await createMonth(tx, 'prev', d.prev),
    cur: await createMonth(tx, 'cur', d.cur),
    next: await createMonth(tx, 'next', d.next),
    later: await createMonth(tx, 'later', d.later),
  }));
  await as(db, DAVID, async (tx) => {
    // current month's Agua already paid at a different real amount
    await tx.query('update public.expenses set paid_at = now(), actual_amount_crc = 49100 where id = $1', [await expenseId(tx, m.cur, 'Agua')]);
    // a soft-deleted linked expense stays as it is
    await tx.query('update public.expenses set deleted_at = now() where id = $1', [await expenseId(tx, m.next, 'Internet')]);
    // a later month that is closed is history too
    await tx.query('update public.months set closed_at = now() where id = $1', [m.later]);
  });
  const changesBefore = (await one(db, 'select count(*)::int n from public.changes')).n;

  // Pau edits the template; the trigger propagates in the same statement.
  await as(db, PAU, async (tx) => {
    await tx.query(`update public.base_expenses set default_amount_crc = 51000 where name = 'Agua'`);
    await tx.query(`update public.base_expenses set name = 'Internet fibra', default_amount_crc = 30000 where name = 'Internet'`);
  });

  const agua = await rows(db, `
    select mo.label, e.amount_crc, e.actual_amount_crc from public.expenses e join public.months mo on mo.id = e.month_id
    where e.base_expense_id = (select id from public.base_expenses where name = 'Agua')`);
  const byLabel = Object.fromEntries(agua.map((r) => [r.label, r]));
  assert.equal(byLabel.prev.amount_crc, 48800);           // past month untouched
  assert.equal(byLabel.cur.amount_crc, 51000);
  assert.equal(byLabel.cur.actual_amount_crc, 49100);     // real paid amount untouched
  assert.equal(byLabel.next.amount_crc, 51000);
  assert.equal(byLabel.later.amount_crc, 48800);          // closed month untouched

  const internet = await rows(db, `
    select mo.label, e.name, e.amount_crc from public.expenses e join public.months mo on mo.id = e.month_id
    where e.base_expense_id = (select id from public.base_expenses where name = 'Internet fibra') order by mo.period_start`);
  assert.deepEqual(internet.map((r) => [r.label, r.name, r.amount_crc]), [
    ['prev', 'Internet', 27000],
    ['cur', 'Internet fibra', 30000],
    ['next', 'Internet', 27000],          // soft-deleted in that month
    ['later', 'Internet', 27000],
  ]);

  // 2 base_expenses rows + Agua in cur/next + Internet in cur
  const newChanges = await rows(db, 'select table_name, changed_by from public.changes order by id offset $1', [changesBefore]);
  assert.equal(newChanges.length, 5);
  assert.equal(newChanges.filter((c) => c.table_name === 'expenses').length, 3);
  assert.ok(newChanges.every((c) => c.changed_by === PAU));
});

test('apply_base_expense_change can be called directly with an explicit start month', async () => {
  const db = await freshDb();
  const [nov, dec] = await as(db, DAVID, async (tx) => [
    await createMonth(tx, 'Noviembre 2026', '2026-11-01'),
    await createMonth(tx, 'Diciembre 2026', '2026-12-01'),
  ]);
  // Change the base with the propagation trigger off (as an admin backfill would),
  // then apply explicitly from December: November must stay as it was.
  await db.query(`alter table public.base_expenses disable trigger t80_propagate`);
  await db.query(`update public.base_expenses set default_amount_crc = 45000 where name = 'Carne' and period_slot = 15`);
  await db.query(`alter table public.base_expenses enable trigger t80_propagate`);

  const n = await as(db, DAVID, (tx) => one(tx, `
    select public.apply_base_expense_change((select id from public.base_expenses where name = 'Carne' and period_slot = 15), '2026-12-01') n`));
  assert.equal(n.n, 1);
  assert.equal((await one(db, 'select amount_crc from public.expenses where id = $1', [await expenseId(db, nov, 'Carne', 15)])).amount_crc, 40000);
  assert.equal((await one(db, 'select amount_crc from public.expenses where id = $1', [await expenseId(db, dec, 'Carne', 15)])).amount_crc, 45000);
});
