import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, closeAll, as, asAnon, one, rows, rejects, createDecember, expenseId, payPeriodId, DAVID, PAU } from './harness.mjs';

after(closeAll);

test('month_history: newest first, display name, changed fields only, author name, undo links', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const cel = await as(db, DAVID, (tx) => expenseId(tx, id, 'Cel David'));
  const pp = await as(db, DAVID, (tx) => payPeriodId(tx, id, 15));
  await as(db, PAU, (tx) => tx.query('update public.expenses set amount_crc = 17000 where id = $1', [cel]));
  const feria = await as(db, DAVID, (tx) => one(tx,
    `insert into public.expenses (pay_period_id, name, amount_crc) values ($1, 'Feria extra', 25000) returning id`, [pp]));
  await as(db, DAVID, (tx) => tx.query('update public.expenses set deleted_at = now() where id = $1', [feria.id]));
  const del = await one(db, 'select id from public.changes where row_id = $1 order by id desc limit 1', [feria.id]);
  await as(db, PAU, (tx) => tx.query('select public.undo_change($1)', [del.id]));

  const h = await as(db, PAU, (tx) => rows(tx, 'select * from public.month_history($1)', [id]));
  // 1 month + 2 pay periods + 12 expenses created, 1 update, 1 create, 1 delete, 1 restore
  assert.equal(h.length, 19);
  assert.deepEqual(h.slice(0, 4).map((r) => [r.action, r.row_name, r.changed_by_name]), [
    ['restored', 'Feria extra', 'pau'],
    ['deleted', 'Feria extra', 'David'],
    ['created', 'Feria extra', 'David'],
    ['updated', 'Cel David', 'pau'],
  ]);
  const ids = h.map((r) => Number(r.id));
  assert.deepEqual(ids, [...ids].sort((a, b) => b - a));
  assert.deepEqual(h[3].fields, [{ field: 'amount_crc', before: 12000, after: 17000 }]);
  assert.equal(h[0].undo_of, del.id);
  assert.equal(h[1].undone_by, h[0].id);
  assert.equal(h[1].fields.length, 1);
  assert.equal(h[1].fields[0].field, 'deleted_at');
  assert.equal(h[1].fields[0].before, null);
  // created: every non-null field, no bookkeeping columns
  const created = Object.fromEntries(h[2].fields.map((f) => [f.field, f.after]));
  assert.equal(created.name, 'Feria extra');
  assert.equal(created.amount_crc, 25000);
  assert.equal(created.funded_by, 'salary');
  for (const k of ['id', 'month_id', 'created_at', 'updated_at', 'created_by', 'base_synced', 'note', 'paid_at']) {
    assert.ok(!(k in created), k);
  }
  assert.ok(h[2].fields.every((f) => f.before === null));
  // months and pay periods get readable names
  const names = new Set(h.map((r) => r.row_name));
  for (const n of ['Diciembre 2026', 'Pago 30', 'Pago 15']) assert.ok(names.has(n), n);
});

test('change_history follows RLS; anon has no access', async () => {
  const db = await freshDb();
  await as(db, DAVID, createDecember);
  const stranger = '00000000-0000-4000-8000-00000000057a';
  assert.equal((await as(db, stranger, (tx) => one(tx, 'select count(*)::int n from public.change_history'))).n, 0);
  assert.ok((await as(db, DAVID, (tx) => one(tx, 'select count(*)::int n from public.change_history'))).n > 0);
  await rejects(asAnon(db, (tx) => tx.query('select * from public.change_history')), /permission denied/);
});
