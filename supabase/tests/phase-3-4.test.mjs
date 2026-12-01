// Phase 3/4 database support (migration 20261203000100): changes.tx_id and
// change_history.base_change_id, update_base_expense, base_expense_impact,
// make_expense_repeat, month_comparison_preview.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  freshDb, closeAll, as, asAnon, one, rows, rejects, createMonth, expenseId, baseId, DAVID, PAU,
} from './harness.mjs';

after(closeAll);

// Months relative to today in Costa Rica, so "current and later months" holds on any day.
async function monthStarts(db) {
  return one(db, `
    with c as (select date_trunc('month', now() at time zone 'America/Costa_Rica')::date d)
    select to_char(d - interval '1 month', 'YYYY-MM-DD') prev,
           to_char(d, 'YYYY-MM-DD') cur,
           to_char(d + interval '1 month', 'YYYY-MM-DD') next
    from c`);
}

test('changes.tx_id groups one operation; month_history keeps working with the new columns', async () => {
  const db = await freshDb();
  const d = await monthStarts(db);
  const id = await as(db, DAVID, (tx) => createMonth(tx, 'Mes', d.next));
  const created = await rows(db, 'select table_name, tx_id from public.changes where month_id = $1 order by id', [id]);
  assert.ok(created.length > 3);
  assert.equal(new Set(created.map((r) => String(r.tx_id))).size, 1, 'one transaction for month + splits + expenses');
  assert.equal(created[0].table_name, 'months');

  const agua = await as(db, PAU, (tx) => expenseId(tx, id, 'Agua'));
  await as(db, PAU, (tx) => tx.query(`update public.expenses set note = 'n' where id = $1`, [agua]));
  const hist = await as(db, PAU, (tx) => rows(tx, 'select id, tx_id, base_change_id, changed_by_name from public.month_history($1)', [id]));
  assert.equal(hist[0].changed_by_name, 'pau');
  assert.notEqual(String(hist[0].tx_id), String(created[0].tx_id));
  assert.equal(hist[0].base_change_id, null);
});

test('update_base_expense reports per month how many expenses it updated; history links them to the base change', async () => {
  const db = await freshDb();
  const d = await monthStarts(db);
  const m = await as(db, DAVID, async (tx) => ({
    prev: await createMonth(tx, 'Anterior', d.prev),
    cur: await createMonth(tx, 'Actual', d.cur),
    next: await createMonth(tx, 'Siguiente', d.next),
  }));
  const comida = await as(db, DAVID, (tx) => baseId(tx, 'Comida', 30));
  // current month: Comida paid (skipped). next month: hand edited the 30 one? keep it following.
  await as(db, DAVID, async (tx) => {
    await tx.query('update public.expenses set paid_at = now() where id = $1', [await expenseId(tx, m.cur, 'Comida', 30)]);
  });

  const impact = await as(db, PAU, (tx) =>
    rows(tx, 'select label, status from public.base_expense_impact($1)', [comida]));
  assert.deepEqual(impact, [{ label: 'Actual', status: 'paid' }, { label: 'Siguiente', status: 'follows' }]);

  const result = await as(db, PAU, (tx) =>
    rows(tx, 'select label, updated_count from public.update_base_expense($1, $2, $3, $4::smallint, $5)', [comida, ' Comida ', 250000, 30, null]));
  assert.deepEqual(result, [{ label: 'Siguiente', updated_count: 1 }]);

  const next = await one(db, 'select amount_crc::int a from public.expenses where id = $1', [await as(db, DAVID, (tx) => expenseId(tx, m.next, 'Comida', 30))]);
  assert.equal(next.a, 250000);
  const prev = await one(db, 'select amount_crc::int a from public.expenses where id = $1', [await as(db, DAVID, (tx) => expenseId(tx, m.prev, 'Comida', 30))]);
  assert.notEqual(prev.a, 250000);

  const [entry] = await as(db, PAU, (tx) =>
    rows(tx, `select h.base_change_id, h.changed_by_name, b.table_name, b.row_id
              from public.month_history($1) h join public.changes b on b.id = h.base_change_id
              where h.table_name = 'expenses'`, [m.next]));
  assert.deepEqual(entry.table_name, 'base_expenses');
  assert.equal(entry.row_id, comida);
  assert.equal(entry.changed_by_name, 'pau');

  // A hand edit of a linked expense is not marked as coming from the base.
  const handEdited = await as(db, DAVID, (tx) => expenseId(tx, m.next, 'Agua'));
  await as(db, DAVID, (tx) => tx.query('update public.expenses set amount_crc = 1 where id = $1', [handEdited]));
  const [hand] = await as(db, DAVID, (tx) => rows(tx, `select base_change_id from public.change_history where row_id = $1 and action = 'updated'`, [handEdited]));
  assert.equal(hand.base_change_id, null);
  assert.equal((await as(db, DAVID, (tx) => rows(tx, `select status from public.base_expense_impact((select base_expense_id from public.expenses where id = $1))`, [handEdited]))).at(-1).status, 'hand_edited');

  // Nothing to update: empty result; unknown id: not found; anon: no access.
  const none = await as(db, PAU, (tx) =>
    rows(tx, 'select * from public.update_base_expense($1, $2, $3, $4::smallint, $5)', [comida, 'Comida', 250000, 30, null]));
  assert.deepEqual(none, []);
  await rejects(as(db, PAU, (tx) => tx.query('select * from public.update_base_expense(gen_random_uuid(), $1, 1, 30::smallint, null)', ['x'])), /not found/);
  await rejects(asAnon(db, (tx) => tx.query('select * from public.update_base_expense($1, $2, 1, 30::smallint, null)', [comida, 'x'])), /permission denied/);
});

test('make_expense_repeat turns a one-off expense into a base expense, once, and not in a closed month', async () => {
  const db = await freshDb();
  const d = await monthStarts(db);
  const id = await as(db, DAVID, (tx) => createMonth(tx, 'Mes', d.next));
  const pp = (await one(db, 'select id from public.pay_periods where month_id = $1 and slot = 15', [id])).id;
  const gym = await as(db, PAU, async (tx) =>
    (await one(tx, `select public.add_expense($1, 'Gimnasio', 15000) as id`, [pp])).id);

  const base = await as(db, PAU, async (tx) => (await one(tx, 'select public.make_expense_repeat($1) as id', [gym])).id);
  const b = await one(db, 'select name, default_amount_crc::int a, period_slot::int s, active, created_by from public.base_expenses where id = $1', [base]);
  assert.deepEqual(b, { name: 'Gimnasio', a: 15000, s: 15, active: true, created_by: PAU });
  const e = await one(db, 'select base_expense_id, base_synced from public.expenses where id = $1', [gym]);
  assert.deepEqual(e, { base_expense_id: base, base_synced: true });
  // Both writes in one transaction, recorded under Pau.
  const ch = await rows(db, `select table_name, action, tx_id from public.changes where (row_id = $1 or row_id = $2) and changed_by = $3 order by id`, [gym, base, PAU]);
  assert.deepEqual(ch.slice(1).map((c) => [c.table_name, c.action]), [['base_expenses', 'created'], ['expenses', 'updated']]);
  assert.equal(String(ch[1].tx_id), String(ch[2].tx_id));

  await rejects(as(db, PAU, (tx) => tx.query('select public.make_expense_repeat($1)', [gym])), /already repeats/);

  const other = await as(db, PAU, async (tx) =>
    (await one(tx, `select public.add_expense($1, 'Regalo', 20000) as id`, [pp])).id);
  await as(db, DAVID, (tx) => tx.query('update public.months set closed_at = now() where id = $1', [id]));
  const basesBefore = (await one(db, 'select count(*)::int n from public.base_expenses')).n;
  await rejects(as(db, PAU, (tx) => tx.query('select public.make_expense_repeat($1)', [other])), /is closed/);
  assert.equal((await one(db, 'select count(*)::int n from public.base_expenses')).n, basesBefore);
  await rejects(asAnon(db, (tx) => tx.query('select public.make_expense_repeat($1)', [other])), /permission denied/);
});

test('month_comparison_preview matches month_comparison of the month created with the same choices', async () => {
  const db = await freshDb();
  const prevId = await as(db, DAVID, (tx) => createMonth(tx, 'Diciembre', '2026-12-01'));
  // Change December: one more expense, one removed, one amount changed.
  await as(db, DAVID, async (tx) => {
    const pp = (await one(tx, 'select id from public.pay_periods where month_id = $1 and slot = 30', [prevId])).id;
    await tx.query(`select public.add_expense($1, 'Regalos', 80000)`, [pp]);
    await tx.query('update public.expenses set amount_crc = amount_crc + 1000 where id = $1', [await expenseId(tx, prevId, 'Agua')]);
    await tx.query('update public.expenses set deleted_at = now() where id = $1', [await expenseId(tx, prevId, 'Casa')]);
  });
  const exclude = [await as(db, DAVID, (tx) => baseId(tx, 'Feria', 15))];
  const cols = 'change, base_expense_id, name, slot, previous_amount_crc::float8 p, current_amount_crc::float8 c, difference_crc::float8 d';
  const preview = await as(db, DAVID, (tx) =>
    rows(tx, `select ${cols} from public.month_comparison_preview('2027-01-01', $1::uuid[])`, [exclude]));
  const janId = await as(db, DAVID, (tx) => createMonth(tx, 'Enero', '2027-01-01', { exclude }));
  const actual = await as(db, DAVID, (tx) => rows(tx, `select ${cols} from public.month_comparison($1)`, [janId]));
  assert.deepEqual(preview, actual);
  assert.deepEqual(preview.map((r) => [r.change, r.name]).sort(), [
    ['added', 'Casa'], ['changed', 'Agua'], ['removed', 'Feria'], ['removed', 'Regalos'],
  ].sort());

  // No earlier month: everything is added.
  const first = await as(db, DAVID, (tx) => rows(tx, `select change from public.month_comparison_preview('2020-01-01')`));
  assert.ok(first.length > 0 && first.every((r) => r.change === 'added'));
  await rejects(asAnon(db, (tx) => tx.query(`select * from public.month_comparison_preview('2027-01-01')`)), /permission denied/);
});
