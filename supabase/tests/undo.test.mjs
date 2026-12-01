import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  freshDb, closeAll, as, asAnon, one, rows, rejects, createDecember, expenseId, payPeriodId, DAVID, PAU,
} from './harness.mjs';

after(closeAll);

const lastChange = (db, rowId) => one(db, 'select * from public.changes where row_id = $1 order by id desc limit 1', [rowId]);
const undo = (db, uid, changeId) => as(db, uid, (tx) => one(tx, 'select public.undo_change($1) as id', [changeId])).then((r) => r.id);

test('undo of an update writes the before values back, and is itself recorded', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const cel = await as(db, DAVID, (tx) => expenseId(tx, id, 'Cel David'));
  await as(db, PAU, (tx) => tx.query(`update public.expenses set amount_crc = 17000, note = 'sube' where id = $1`, [cel]));
  const change = await lastChange(db, cel);

  const undoId = await undo(db, DAVID, change.id);
  const e = await one(db, 'select amount_crc, note, base_synced from public.expenses where id = $1', [cel]);
  assert.deepEqual(e, { amount_crc: 12000, note: null, base_synced: true });
  const u = await lastChange(db, cel);
  assert.equal(u.id, undoId);
  assert.equal(u.action, 'updated');
  assert.equal(u.undo_of, change.id);
  assert.equal(u.changed_by, DAVID);
  assert.equal(u.before.amount_crc, 17000);
  assert.equal(u.after.amount_crc, 12000);
  // the setting does not leak into later writes of the same transaction
  await as(db, DAVID, async (tx) => {
    await tx.query('select public.undo_change($1)', [undoId]);    // redo = undo of the undo
    await tx.query(`update public.expenses set note = 'luego' where id = $1`, [cel]);
  });
  const last2 = await rows(db, 'select undo_of, after from public.changes where row_id = $1 order by id desc limit 2', [cel]);
  assert.equal(last2[0].undo_of, null);
  assert.equal(last2[1].undo_of, undoId);
  assert.equal(last2[1].after.amount_crc, 17000);
});

test('undo applies only the fields of that change and refuses when they changed again since', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const agua = await as(db, DAVID, (tx) => expenseId(tx, id, 'Agua'));
  await as(db, DAVID, (tx) => tx.query('update public.expenses set amount_crc = 50000 where id = $1', [agua]));
  const amountChange = await lastChange(db, agua);
  await as(db, PAU, (tx) => tx.query(`update public.expenses set note = 'AyA' where id = $1`, [agua]));
  const noteChange = await lastChange(db, agua);

  // Undoing the older amount change keeps Pau's newer note.
  await undo(db, PAU, amountChange.id);
  assert.deepEqual(await one(db, 'select amount_crc, note from public.expenses where id = $1', [agua]), { amount_crc: 48800, note: 'AyA' });

  // Amount changed again after a change: undoing that change would clobber it.
  await as(db, DAVID, (tx) => tx.query('update public.expenses set amount_crc = 51000 where id = $1', [agua]));
  const c1 = await lastChange(db, agua);
  await as(db, DAVID, (tx) => tx.query('update public.expenses set amount_crc = 52000 where id = $1', [agua]));
  await rejects(undo(db, DAVID, c1.id), /amount_crc changed again since/);
  assert.equal((await one(db, 'select amount_crc from public.expenses where id = $1', [agua])).amount_crc, 52000);
  // the unrelated note change can still be undone
  await undo(db, DAVID, noteChange.id);
  assert.equal((await one(db, 'select note from public.expenses where id = $1', [agua])).note, null);
});

test('undo of paid with a real amount, and of unmarking paid', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const agua = await as(db, DAVID, (tx) => expenseId(tx, id, 'Agua'));
  await as(db, DAVID, (tx) => tx.query('update public.expenses set paid_at = now(), actual_amount_crc = 49100 where id = $1', [agua]));
  const paid = await lastChange(db, agua);
  await as(db, DAVID, (tx) => tx.query('update public.expenses set paid_at = null where id = $1', [agua]));
  const unpaid = await lastChange(db, agua);
  await undo(db, PAU, unpaid.id);
  let e = await one(db, 'select paid_at, actual_amount_crc from public.expenses where id = $1', [agua]);
  assert.equal(e.actual_amount_crc, 49100);
  assert.notEqual(e.paid_at, null);
  // the paid change's fields are back to its after values, so it can be undone too
  await undo(db, PAU, paid.id);
  e = await one(db, 'select paid_at, actual_amount_crc from public.expenses where id = $1', [agua]);
  assert.deepEqual(e, { paid_at: null, actual_amount_crc: null });
});

test('undo of delete restores, of restore deletes again, of create soft-deletes', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const pp = await as(db, DAVID, (tx) => payPeriodId(tx, id, 15));
  const x = await as(db, DAVID, (tx) => one(tx, `insert into public.expenses (pay_period_id, name, amount_crc) values ($1, 'Regalos', 20000) returning id`, [pp]));
  const created = await lastChange(db, x.id);
  await as(db, DAVID, (tx) => tx.query('update public.expenses set deleted_at = now() where id = $1', [x.id]));
  const deleted = await lastChange(db, x.id);

  await undo(db, PAU, deleted.id);
  assert.equal((await one(db, 'select deleted_at from public.expenses where id = $1', [x.id])).deleted_at, null);
  const restored = await lastChange(db, x.id);
  assert.equal(restored.action, 'restored');
  assert.equal(restored.undo_of, deleted.id);
  // the same delete cannot be undone twice
  await rejects(undo(db, PAU, deleted.id), /not deleted/);

  await undo(db, PAU, restored.id);
  assert.equal((await lastChange(db, x.id)).action, 'deleted');
  await as(db, PAU, (tx) => tx.query('update public.expenses set deleted_at = null where id = $1', [x.id]));

  await undo(db, DAVID, created.id);
  const c = await lastChange(db, x.id);
  assert.equal(c.action, 'deleted');
  assert.equal(c.undo_of, created.id);

  // extra_income too
  const inc = await as(db, DAVID, (tx) => one(tx, `insert into public.extra_income (month_id, name, amount_crc) values ($1, 'Venta', 5000) returning id`, [id]));
  await undo(db, DAVID, (await lastChange(db, inc.id)).id);
  assert.notEqual((await one(db, 'select deleted_at from public.extra_income where id = $1', [inc.id])).deleted_at, null);
});

test('undo on base expenses: an update propagates back; a created one is deactivated', async () => {
  const db = await freshDb();
  // a month in the far future so it counts as "current or later"
  const m = await as(db, DAVID, (tx) => one(tx, `select public.create_month_from_base('F', '2099-01-01', 1, 1, null, '2098-12-31', '2099-01-15') id`));
  await as(db, DAVID, (tx) => tx.query(`update public.base_expenses set default_amount_crc = 30000 where name = 'Internet'`));
  const baseInternet = (await one(db, `select id from public.base_expenses where name = 'Internet'`)).id;
  assert.equal((await one(db, 'select amount_crc from public.expenses where month_id = $1 and name = $2', [m.id, 'Internet'])).amount_crc, 30000);
  await undo(db, PAU, (await lastChange(db, baseInternet)).id);
  assert.equal((await one(db, 'select default_amount_crc from public.base_expenses where id = $1', [baseInternet])).default_amount_crc, 27000);
  assert.equal((await one(db, 'select amount_crc from public.expenses where month_id = $1 and name = $2', [m.id, 'Internet'])).amount_crc, 27000);

  const b = await as(db, DAVID, (tx) => one(tx, `insert into public.base_expenses (name, default_amount_crc, period_slot) values ('Gym', 1, 15) returning id`));
  await undo(db, DAVID, (await lastChange(db, b.id)).id);
  assert.equal((await one(db, 'select active from public.base_expenses where id = $1', [b.id])).active, false);
});

test('undo respects closed months, unsupported cases, RLS and privileges', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const agua = await as(db, DAVID, (tx) => expenseId(tx, id, 'Agua'));
  await as(db, DAVID, (tx) => tx.query('update public.expenses set amount_crc = 50000 where id = $1', [agua]));
  const change = await lastChange(db, agua);
  const monthCreated = await one(db, `select id from public.changes where table_name = 'months' and action = 'created'`);

  await as(db, DAVID, (tx) => tx.query('update public.months set closed_at = now() where id = $1', [id]));
  const closeChange = await one(db, `select id from public.changes where table_name = 'months' order by id desc limit 1`);
  await rejects(undo(db, PAU, change.id), /is closed/);
  assert.equal((await one(db, 'select amount_crc from public.expenses where id = $1', [agua])).amount_crc, 50000);

  // undoing the close reopens the month (recorded), after which the expense undo works
  await undo(db, PAU, closeChange.id);
  assert.equal((await one(db, 'select closed_at from public.months where id = $1', [id])).closed_at, null);
  await undo(db, PAU, change.id);
  assert.equal((await one(db, 'select amount_crc from public.expenses where id = $1', [agua])).amount_crc, 48800);

  await rejects(undo(db, PAU, monthCreated.id), /not supported/);
  await rejects(undo(db, PAU, 999999), /not found/);
  // a user without a profile sees no changes, so finds nothing to undo
  const stranger = '00000000-0000-4000-8000-00000000057a';
  await rejects(undo(db, stranger, change.id), /not found/);
  await rejects(asAnon(db, (tx) => tx.query('select public.undo_change($1)', [change.id])), /permission denied/);
});
