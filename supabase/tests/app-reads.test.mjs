import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, closeAll, as, asAnon, one, rows, rejects, createDecember, expenseId, payPeriodId, DAVID, PAU } from './harness.mjs';

after(closeAll);

test('salary_crc is the same rounding rule month_summary uses', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const r = await as(db, DAVID, (tx) => one(tx, 'select public.salary_crc(3975, 436) a, public.salary_crc(3975, 440.5) b'));
  assert.equal(Number(r.a), 1733100);
  assert.equal(Number(r.b), 1750988);
  const s = await as(db, DAVID, (tx) => one(tx, 'select salary_crc_planned from public.month_summary where month_id = $1', [id]));
  assert.equal(Number(s.salary_crc_planned), Number(r.a));
  await rejects(asAnon(db, (tx) => tx.query('select public.salary_crc(1, 1)')), /permission denied/);
});

test('month_expenses: slot, pay date and the previous planned amount', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const cel = await as(db, DAVID, (tx) => expenseId(tx, id, 'Cel David'));
  await as(db, PAU, (tx) => tx.query('update public.expenses set amount_crc = 17000 where id = $1', [cel]));
  await as(db, PAU, (tx) => tx.query(`update public.expenses set note = 'x' where id = $1`, [cel]));
  await as(db, PAU, (tx) => tx.query('update public.expenses set amount_crc = 12500 where id = $1', [cel]));
  const r = await as(db, DAVID, (tx) => rows(tx, 'select * from public.month_expenses where month_id = $1 order by slot desc, sort_order', [id]));
  assert.equal(r.length, 12);
  const c = r.find((x) => x.id === cel);
  assert.equal(c.slot, 30);
  assert.equal(c.amount_crc, 12500);
  assert.equal(Number(c.previous_amount_crc), 17000);
  assert.equal(r.find((x) => x.name === 'Agua').previous_amount_crc, null);
});

test('add_expense with repeat creates and links a base expense atomically', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const pp15 = await as(db, DAVID, (tx) => payPeriodId(tx, id, 15));
  const plain = await as(db, DAVID, (tx) => one(tx, `select public.add_expense($1, ' Marchamo ', 90000, 'extra', 'anual') id`, [pp15]));
  const e1 = await one(db, 'select name, funded_by, base_expense_id, month_id, note from public.expenses where id = $1', [plain.id]);
  assert.deepEqual(e1, { name: 'Marchamo', funded_by: 'extra', base_expense_id: null, month_id: id, note: 'anual' });

  const rep = await as(db, PAU, (tx) => one(tx, `select public.add_expense($1, 'Gimnasio', 15000, p_repeat => true) id`, [pp15]));
  const e2 = await one(db, 'select base_expense_id, base_synced from public.expenses where id = $1', [rep.id]);
  assert.equal(e2.base_synced, true);
  const b = await one(db, 'select name, default_amount_crc, period_slot, active, created_by from public.base_expenses where id = $1', [e2.base_expense_id]);
  assert.deepEqual(b, { name: 'Gimnasio', default_amount_crc: 15000, period_slot: 15, active: true, created_by: PAU });

  // atomic: a failing expense insert leaves no base expense behind
  const before = (await one(db, 'select count(*)::int n from public.base_expenses')).n;
  await rejects(as(db, DAVID, (tx) => tx.query(`select public.add_expense($1, 'X', -1, p_repeat => true)`, [pp15])), /check/);
  assert.equal((await one(db, 'select count(*)::int n from public.base_expenses')).n, before);
});

test('month_summary carries the month header: rate dates, note and who closed it', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  await as(db, DAVID, (tx) => tx.query(`update public.months set note = 'Aguinaldo en diciembre', actual_rate = 440, actual_rate_date = '2026-11-30' where id = $1`, [id]));
  await as(db, PAU, (tx) => tx.query('update public.months set closed_at = now() where id = $1', [id]));
  const s = await as(db, DAVID, (tx) => one(tx, `select to_jsonb(s) j from public.month_summary s where month_id = $1`, [id]));
  assert.equal(s.j.note, 'Aguinaldo en diciembre');
  assert.equal(s.j.rate_date, '2026-11-30');
  assert.equal(s.j.actual_rate_date, '2026-11-30');
  assert.equal(s.j.closed_by, PAU);
  assert.equal(s.j.closed_by_name, 'pau');
  assert.equal(s.j.salary_crc_planned, 1733100);
  assert.equal(s.j.salary_crc, 1749000);
  assert.equal(s.j.remaining, 1749000 - 1056800);
});
