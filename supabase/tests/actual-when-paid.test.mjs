import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, closeAll, as, one, rows, rejects, createDecember, expenseId, payPeriodId, DAVID, PAU } from './harness.mjs';

after(closeAll);

test('the real amount is rejected on an expense that is not paid', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const agua = await as(db, DAVID, (tx) => expenseId(tx, id, 'Agua'));
  const pp = await as(db, DAVID, (tx) => payPeriodId(tx, id, 15));
  const onlyPaid = /only be set on a paid expense/;
  await rejects(as(db, DAVID, (tx) => tx.query('update public.expenses set actual_amount_crc = 50000 where id = $1', [agua])), onlyPaid);
  await rejects(as(db, DAVID, (tx) => tx.query(
    `insert into public.expenses (pay_period_id, name, amount_crc, actual_amount_crc) values ($1, 'X', 1, 2)`, [pp])), onlyPaid);
  // the owner is held to it too (CHECK constraint behind the trigger)
  await rejects(db.query('update public.expenses set actual_amount_crc = 50000 where id = $1', [agua]), onlyPaid);
  // paid with a real amount, in one update or two: fine
  await as(db, DAVID, async (tx) => {
    await tx.query('update public.expenses set paid_at = now() where id = $1', [agua]);
    await tx.query('update public.expenses set actual_amount_crc = 50000 where id = $1', [agua]);
  });
  assert.equal((await one(db, 'select actual_amount_crc from public.expenses where id = $1', [agua])).actual_amount_crc, 50000);
});

test('unmarking paid clears the real amount, and history keeps it', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const agua = await as(db, DAVID, (tx) => expenseId(tx, id, 'Agua'));
  await as(db, DAVID, (tx) => tx.query('update public.expenses set paid_at = now(), actual_amount_crc = 49100 where id = $1', [agua]));
  await as(db, PAU, (tx) => tx.query('update public.expenses set paid_at = null where id = $1', [agua]));
  const e = await one(db, 'select paid_at, actual_amount_crc, amount_crc from public.expenses where id = $1', [agua]);
  assert.deepEqual(e, { paid_at: null, actual_amount_crc: null, amount_crc: 48800 });
  const c = await one(db, `select * from public.changes where row_id = $1 order by id desc limit 1`, [agua]);
  assert.equal(c.action, 'updated');
  assert.equal(c.changed_by, PAU);
  assert.equal(c.before.actual_amount_crc, 49100);
  assert.equal(c.after.actual_amount_crc, null);
  assert.equal(c.after.paid_at, null);

  // Unmarking while sending a different real amount is contradictory: rejected.
  await as(db, DAVID, (tx) => tx.query('update public.expenses set paid_at = now(), actual_amount_crc = 49100 where id = $1', [agua]));
  await rejects(as(db, DAVID, (tx) => tx.query('update public.expenses set paid_at = null, actual_amount_crc = 1 where id = $1', [agua])),
    /only be set on a paid expense/);
  assert.equal((await rows(db, 'select 1 from public.expenses where id = $1 and actual_amount_crc = 49100', [agua])).length, 1);
});
