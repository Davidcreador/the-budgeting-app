// Shopping lists (migration 20261222000100_grocery_lists.sql): many at a time, attached to a pay
// split, started empty / from the usual list / as a copy, finished onto an expense, deleted and
// restored; the previous app's calls; and the migration on a database with trips from before.
// groceries.test.mjs, unchanged, covers the previous app's calls one by one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import {
  freshDb, closeAll, as, asAnon, one, rows, rejects, createDecember, createMonth, expenseId, payPeriodId, DAVID, PAU, STRANGER,
} from './harness.mjs';

const MIGRATION = '20261222000100_grocery_lists.sql';
const supabaseDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

after(closeAll);

const usual = (tx) =>
  tx.query(`insert into public.grocery_items (name, quantity, unit_price_crc, note, sort_order) values
    ('Arroz', '2', 1600, null, 1), ('Café', '500 g', 5200, 'molido', 2), ('Sal', null, null, null, 3)`);
const create = async (tx, { name = null, split = null, from = 'empty', copyOf = null } = {}) =>
  (await one(tx, 'select public.grocery_create_list($1, $2, $3, $4) as id', [name, split, from, copyOf])).id;
const add = async (tx, list, name, { quantity = null, price = null, note = null, always = false } = {}) =>
  (await one(tx, 'select public.grocery_add_to_list($1, $2, $3, $4, $5, $6) as id', [list, name, quantity, price, note, always])).id;
const finish = async (tx, list, { paid = null, expense = null, newName = null, split = null } = {}) =>
  (await one(tx, 'select public.grocery_finish_list($1, $2, $3, $4, $5) as id', [list, paid, expense, newName, split])).id;
const tick = (tx, list, ...names) =>
  tx.query('update public.grocery_trip_items set checked_at = now() where trip_id = $1 and name = any ($2)', [list, names]);
const list = (tx, id) => one(tx, `select *, item_count::int n, checked_count::int c, unpriced_count::int u, total_estimated::int total,
  in_cart::int cart, left_to_buy::int "left", paid_crc::int paid from public.grocery_lists where list_id = $1`, [id]);
const lines = async (tx, id) => (await rows(tx, `select name, quantity, unit_price_crc::int unit, price_crc::int price, note, checked_at is not null as "in"
  from public.grocery_trip_list where trip_id = $1 order by sort_order, created_at`, [id])).map((l) => [l.name, l.quantity, l.price, l.note, l.in]);
const state = async (tx, s) =>
  (await rows(tx, 'select name from public.grocery_lists where state = $1 order by list_position', [s])).map((r) => r.name);
const changes = async (db) => (await one(db, 'select coalesce(max(id), 0)::int n from public.changes')).n;

test('lists: created on purpose, several open at once, each with its own progress and total; nothing in the budget history', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const before = await changes(db);
  assert.deepEqual(await as(db, DAVID, (tx) => state(tx, 'open')), [], 'reading creates nothing');
  const shop = await as(db, DAVID, (tx) => create(tx, { from: 'usual' }));
  const party = await as(db, PAU, (tx) => create(tx, { name: '  Cumpleaños   de Sofi ' }));
  assert.deepEqual(await as(db, PAU, (tx) => lines(tx, shop)),
    [['Arroz', '2', 3200, null, false], ['Café', '500 g', 5200, 'molido', false], ['Sal', null, null, null, false]]);
  assert.deepEqual(await as(db, PAU, (tx) => lines(tx, party)), []);
  await as(db, PAU, (tx) => add(tx, party, 'Queque', { price: 9000 }));
  await as(db, PAU, (tx) => add(tx, party, 'Candelas'));
  await as(db, PAU, (tx) => tick(tx, party, 'Queque'));
  await as(db, DAVID, (tx) => tick(tx, shop, 'Arroz', 'Sal'));

  const a = await as(db, DAVID, (tx) => list(tx, shop));
  assert.deepEqual([a.state, a.n, a.c, a.u, a.total, a.cart, a.left, a.created_by_name, a.pay_period_id],
    ['open', 3, 2, 1, 8400, 3200, 5200, 'David', null]);
  const b = await as(db, DAVID, (tx) => list(tx, party));
  assert.deepEqual([b.name, b.n, b.c, b.u, b.total, b.cart, b.left, b.created_by_name], ['Cumpleaños de Sofi', 2, 1, 1, 9000, 9000, 0, 'pau']);
  assert.deepEqual((await as(db, DAVID, (tx) => state(tx, 'open')))[0], 'Cumpleaños de Sofi', 'the latest first');
  const s = await as(db, DAVID, (tx) => one(tx, `select open_count::int o, finished_count::int f, deleted_count::int d, usual_count::int n,
    usual_unpriced_count::int u, usual_total::int t from public.grocery_lists_summary`));
  assert.deepEqual(s, { o: 2, f: 0, d: 0, n: 3, u: 1, t: 8400 });
  assert.equal(await changes(db), before);
});

test('names: a default from the day in Costa Rica, told apart when taken; renamed; not blank, at most 60', async () => {
  const db = await freshDb();
  const nameOf = async (at) => (await one(db, 'select public.grocery_default_name($1) as n', [at])).n;
  assert.equal(await nameOf('2026-12-23T04:00:00Z'), 'Compra del 22 dic');
  assert.equal(await nameOf('2027-01-01T06:00:00Z'), 'Compra del 1 ene');
  const [a, b] = [await as(db, DAVID, (tx) => create(tx)), await as(db, PAU, (tx) => create(tx, { name: '   ' }))];
  const base = (await one(db, 'select public.grocery_default_name() as n')).n;
  assert.deepEqual([(await as(db, DAVID, (tx) => list(tx, a))).name, (await as(db, DAVID, (tx) => list(tx, b))).name], [base, `${base} (2)`]);
  const rename = (id, name) => as(db, PAU, (tx) => tx.query('update public.grocery_trips set name = $2 where id = $1', [id, name]));
  await rename(a, ' La quincena ');
  assert.equal((await as(db, DAVID, (tx) => list(tx, a))).name, 'La quincena');
  await rejects(rename(a, '  '), /null value in column "name"/);
  await rejects(rename(a, 'x'.repeat(61)), /grocery_trips_name_length/);
});

test('copy: the products of a finished list, bought or not, with nothing in the cart; the source must exist', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const first = await as(db, DAVID, (tx) => create(tx, { from: 'usual' }));
  await as(db, DAVID, (tx) => tick(tx, first, 'Arroz'));
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_trip_items set quantity = '3' where trip_id = $1 and name = 'Arroz'`, [first]));
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_trip_items set removed_at = now() where trip_id = $1 and name = 'Sal'`, [first]));
  await as(db, DAVID, (tx) => finish(tx, first));
  const copy = await as(db, PAU, (tx) => create(tx, { from: 'copy', copyOf: first }));
  assert.deepEqual(await as(db, PAU, (tx) => lines(tx, copy)), [['Arroz', '3', 4800, null, false], ['Café', '500 g', 5200, 'molido', false]]);
  await rejects(as(db, PAU, (tx) => create(tx, { from: 'copy' })), /a copy needs the list/);
  await rejects(as(db, PAU, (tx) => create(tx, { from: 'copy', copyOf: STRANGER })), /not found/);
  await rejects(as(db, PAU, (tx) => create(tx, { from: 'otra' })), /grocery_trips_started_from/);
});

test('attached to a pay split: choices are the splits of open months; change, detach; a closed month cannot be chosen, and a list in it can still be finished', async () => {
  const db = await freshDb();
  const dec = await as(db, DAVID, createDecember);
  const jan = await as(db, DAVID, (tx) => createMonth(tx, 'Enero 2027', '2027-01-01'));
  const [d30, d15, j30] = await as(db, DAVID, async (tx) => [await payPeriodId(tx, dec, 30), await payPeriodId(tx, dec, 15), await payPeriodId(tx, jan, 30)]);
  const choices = () => as(db, PAU, (tx) => rows(tx, 'select month_label m, slot from public.grocery_pay_period_choices order by choice_position'));
  assert.deepEqual((await choices()).map((c) => `${c.m} ${c.slot}`), ['Diciembre 2026 30', 'Diciembre 2026 15', 'Enero 2027 30', 'Enero 2027 15']);

  const summary = () => one(db, 'select remaining::int r, total_expenses_salary::int t from public.month_summary where month_id = $1', [dec]);
  const splits = () => rows(db, 'select slot, total_planned::int p, left_to_pay::int l from public.pay_period_summary where month_id = $1 order by slot', [dec]);
  const before = [await summary(), await splits(), await changes(db)];
  const id = await as(db, DAVID, (tx) => create(tx, { name: 'Quincena', split: d30 }));
  await as(db, DAVID, (tx) => add(tx, id, 'Pollo', { price: 7800 }));
  const other = await as(db, DAVID, (tx) => create(tx, { name: 'Feria', split: d15 }));
  const inMonth = async (m) => (await as(db, PAU, (tx) => rows(tx, 'select name, slot, state, total_estimated::int t from public.month_grocery_lists($1)', [m])));
  assert.deepEqual(await inMonth(dec), [{ name: 'Quincena', slot: 30, state: 'open', t: 7800 }, { name: 'Feria', slot: 15, state: 'open', t: 0 }]);
  assert.deepEqual([await summary(), await splits(), await changes(db)], before, "a list's money is not in the month");

  const attach = (listId, split) => as(db, PAU, (tx) => tx.query('update public.grocery_trips set pay_period_id = $2 where id = $1', [listId, split]));
  await attach(id, d15);
  assert.equal((await as(db, PAU, (tx) => list(tx, id))).slot, 15);
  await attach(id, null);
  assert.equal((await inMonth(dec)).length, 1);
  await attach(id, d30);

  await as(db, DAVID, (tx) => tx.query('update public.months set closed_at = now() where id = $1', [dec]));
  assert.deepEqual((await choices()).map((c) => c.m), ['Enero 2027', 'Enero 2027']);
  await rejects(attach(other, d30), /is closed/);
  await rejects(as(db, DAVID, (tx) => create(tx, { split: d30 })), /is closed/);
  // Still readable, usable and changeable, and it finishes without noting; noting there is refused and it stays open.
  await as(db, PAU, (tx) => tick(tx, id, 'Pollo'));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trips set name = 'La quincena' where id = $1`, [id]));
  const comida = await as(db, DAVID, (tx) => expenseId(tx, dec, 'Comida', 30));
  await rejects(as(db, PAU, (tx) => finish(tx, id, { paid: 7500, expense: comida })), /is closed/);
  await rejects(as(db, PAU, (tx) => finish(tx, id, { paid: 7500, newName: 'Súper', split: d30 })), /is closed/);
  assert.equal((await as(db, PAU, (tx) => list(tx, id))).state, 'open');
  await as(db, PAU, (tx) => finish(tx, id, { paid: 7500 }));
  const done = await as(db, PAU, (tx) => list(tx, id));
  assert.deepEqual([done.state, done.paid, done.expense_id, done.slot, done.month_closed], ['finished', 7500, null, 30, true]);
  await attach(other, j30);   // out of the closed month, into an open one
  assert.deepEqual((await inMonth(jan)).map((l) => l.name), ['Feria']);
});

test('finishing: on the food of its split by default; a second list adds to it; a new expense; one paid by hand is added to, never replaced', async () => {
  const db = await freshDb();
  const dec = await as(db, DAVID, createDecember);
  const d15 = await as(db, DAVID, (tx) => payPeriodId(tx, dec, 15));
  const [a, b, c] = await as(db, DAVID, async (tx) =>
    [await create(tx, { name: 'Semana 1', split: d15 }), await create(tx, { name: 'Semana 2', split: d15 }), await create(tx, { name: 'Suelta' })]);
  const targets = (id) => as(db, PAU, (tx) => rows(tx, `select expense_id id, name, slot, noted_crc::int noted, in_split, is_default from public.grocery_finish_targets($1) order by target_position`, [id]));
  const t = await targets(a);
  assert.deepEqual([t[0].name, t[0].slot, t[0].noted, t[0].is_default], ['Comida', 15, null, true]);
  assert.deepEqual(t.filter((x) => x.in_split).map((x) => x.name).sort(), ['Carne', 'Comida', 'Feria']);
  assert.ok(t.slice(3).every((x) => !x.in_split && !x.is_default));
  assert.ok((await targets(c)).every((x) => !x.is_default && !x.in_split), 'a list of no split has no default');

  const comida = t[0].id;
  const expense = (id) => one(db, 'select amount_crc::int plan, actual_amount_crc::int real, paid_at is not null paid, funded_by from public.expenses where id = $1', [id]);
  const remaining = async () => (await one(db, 'select remaining::int r from public.month_summary where month_id = $1', [dec])).r;
  const left = await remaining();
  let last = await changes(db);
  await rejects(as(db, PAU, (tx) => finish(tx, a, { expense: comida })), /amount paid is needed/);
  assert.equal(await as(db, PAU, (tx) => finish(tx, a, { paid: 53850, expense: comida })), comida);
  assert.deepEqual(await expense(comida), { plan: 130000, real: 53850, paid: true, funded_by: 'salary' });
  assert.deepEqual(await rows(db, 'select table_name, action, changed_by from public.changes where id > $1', [last]),
    [{ table_name: 'expenses', action: 'updated', changed_by: PAU }]);

  // The second shop from the same "Comida": still offered, says what it carries, and adds.
  const again = await targets(b);
  assert.deepEqual([again[0].id, again[0].noted, again[0].is_default], [comida, 53850, true]);
  await as(db, DAVID, (tx) => finish(tx, b, { paid: 40000, expense: comida }));
  assert.deepEqual(await expense(comida), { plan: 130000, real: 93850, paid: true, funded_by: 'salary' });
  assert.equal(await remaining(), left, 'the plan did not change, so neither did "Quedarían"');

  // Paid by hand: offered to a list of that split (not to others), and added to.
  const carne = t.find((x) => x.name === 'Carne').id;
  await as(db, DAVID, (tx) => tx.query('update public.expenses set paid_at = now(), actual_amount_crc = 30000 where id = $1', [carne]));
  const d = await as(db, DAVID, (tx) => create(tx, { name: 'Carnicería', split: d15 }));
  assert.equal((await targets(d)).find((x) => x.id === carne).noted, 30000);
  assert.ok(!(await targets(c)).some((x) => x.id === carne));
  await as(db, DAVID, (tx) => finish(tx, d, { paid: 5000, expense: carne }));
  assert.equal((await expense(carne)).real, 35000);

  // A new expense in a split: one row in the history, paid with what was paid.
  last = await changes(db);
  const made = await as(db, DAVID, (tx) => finish(tx, c, { paid: 12500, newName: ' Fiesta ', split: d15 }));
  assert.deepEqual(await expense(made), { plan: 12500, real: 12500, paid: true, funded_by: 'salary' });
  assert.deepEqual(await rows(db, 'select action, row_name from public.change_history where id > $1', [last]), [{ action: 'created', row_name: 'Fiesta' }]);
  assert.equal(await remaining(), left - 12500);
  const l = await as(db, PAU, (tx) => list(tx, c));
  assert.deepEqual([l.state, l.paid, l.expense_name, l.expense_month_label, l.finished_by_name], ['finished', 12500, 'Fiesta', 'Diciembre 2026', 'David']);

  await rejects(as(db, PAU, (tx) => finish(tx, c)), /shopping trip is finished/);
  await rejects(as(db, PAU, (tx) => tx.query('update public.grocery_trips set pay_period_id = null where id = $1', [a])), /shopping trip is finished/);
  await rejects(as(db, PAU, (tx) => finish(tx, a, { paid: 1, expense: comida, newName: 'x', split: d15 })), /give an expense, or/);
});

test('several lists on one expense: they add up, over the plan is said and allowed; the lists explain the real amount; a hand edit is the rest; undo; closed month', async () => {
  const db = await freshDb();
  const dec = await as(db, DAVID, createDecember);
  const split = await as(db, DAVID, (tx) => payPeriodId(tx, dec, 30));
  const comida = await as(db, DAVID, (tx) => expenseId(tx, dec, 'Comida', 30));
  const start = (name) => as(db, DAVID, (tx) => create(tx, { name, split }));
  const [a, b, c] = [await start('Semana 1'), await start('Semana 2'), await start('Semana 3')];
  const target = (id, paid) => as(db, PAU, (tx) => one(tx, `select noted_crc::int noted, result_crc::int result, over_crc::int "over"
    from public.grocery_finish_targets($1, $2) where expense_id = $3`, [id, paid, comida]));
  const real = async () => (await one(db, 'select actual_amount_crc::int r from public.expenses where id = $1', [comida])).r;
  const notes = () => as(db, PAU, (tx) => one(tx, `select real_crc::int real, list_count::int n, lists_crc::int lists, hand_crc::int hand
    from public.expense_grocery_notes where expense_id = $1`, [comida]));
  const behind = async () => (await as(db, PAU, (tx) => rows(tx, 'select name, paid_crc::int paid from public.expense_grocery_lists($1)', [comida]))).map((l) => [l.name, l.paid]);

  assert.equal(await notes(), undefined);
  assert.deepEqual(await target(a, 61850), { noted: null, result: 61850, over: 0 });
  assert.deepEqual(await target(a, null), { noted: null, result: null, over: null });
  await as(db, DAVID, (tx) => finish(tx, a, { paid: 61850, expense: comida }));
  assert.deepEqual(await target(b, 40000), { noted: 61850, result: 101850, over: 0 });
  assert.deepEqual(await target(b, 80000), { noted: 61850, result: 141850, over: 11850 });
  await as(db, PAU, (tx) => finish(tx, b, { paid: 80000, expense: comida }));
  assert.equal(await real(), 141850, 'over the plan is allowed');
  assert.deepEqual(await notes(), { real: 141850, n: 2, lists: 141850, hand: 0 });
  assert.deepEqual(await behind(), [['Semana 1', 61850], ['Semana 2', 80000]]);
  const last = await one(db, `select id, changed_by_name who, fields from public.change_history where row_id = $1 order by id desc limit 1`, [comida]);
  assert.deepEqual([last.who, last.fields], ['pau', [{ field: 'actual_amount_crc', before: 61850, after: 141850 }]]);
  // Another list still links to the change that noted it, whatever the client sends.
  assert.equal((await one(db, 'select expense_change_id::int id from public.grocery_trips where id = $1', [b])).id, Number(last.id));

  // Undo of the second note: the first total is back, and the second list no longer counts. Undoing the undo brings both back.
  const undo = async (id) => (await as(db, DAVID, (tx) => one(tx, 'select public.undo_change($1)::int id', [id]))).id;
  const first = (await one(db, 'select expense_change_id::int id from public.grocery_trips where id = $1', [a])).id;
  await rejects(undo(first), /changed again since/);
  const undone = await undo(Number(last.id));
  assert.equal(await real(), 61850);
  assert.deepEqual([await notes(), await behind()], [{ real: 61850, n: 1, lists: 61850, hand: 0 }, [['Semana 1', 61850]]]);
  const l = await as(db, DAVID, (tx) => list(tx, b));
  assert.deepEqual([l.state, l.paid, l.expense_id, l.note_undone], ['finished', 80000, null, true]);
  await undo(undone);
  assert.deepEqual([await real(), await notes()], [141850, { real: 141850, n: 2, lists: 141850, hand: 0 }]);

  // A real amount typed by hand is respected: the difference is the part put by hand, and the next list adds on top.
  const type = (amount) => as(db, DAVID, (tx) => tx.query('update public.expenses set actual_amount_crc = $2 where id = $1', [comida, amount]));
  await type(145000);
  assert.deepEqual(await notes(), { real: 145000, n: 2, lists: 141850, hand: 3150 });
  await type(140000);
  assert.deepEqual(await notes(), { real: 140000, n: 2, lists: 141850, hand: -1850 });
  // Not paid any more: no real amount to explain. Paid again without an amount counts as the plan.
  await as(db, DAVID, (tx) => tx.query('update public.expenses set paid_at = null where id = $1', [comida]));
  assert.deepEqual(await notes(), { real: null, n: 2, lists: 141850, hand: null });
  await as(db, DAVID, (tx) => tx.query('update public.expenses set paid_at = now() where id = $1', [comida]));
  assert.deepEqual(await target(c, 1000), { noted: 130000, result: 131000, over: 1000 });

  // A closed month refuses the note, and the list stays open.
  await as(db, DAVID, (tx) => tx.query('update public.months set closed_at = now() where id = $1', [dec]));
  const before = await changes(db);
  await rejects(as(db, DAVID, (tx) => finish(tx, c, { paid: 1000, expense: comida })), /is closed/);
  assert.deepEqual([await changes(db), (await as(db, DAVID, (tx) => list(tx, c))).state, await target(c, 1000)], [before, 'open', undefined]);
});

test('adding: what is known of a product comes with its name; a repeated product is refused; "always" keeps it; suggestions', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const old = await as(db, DAVID, (tx) => create(tx));
  await as(db, DAVID, (tx) => add(tx, old, 'Carbón', { quantity: '2', price: 3000 }));
  await as(db, DAVID, (tx) => add(tx, old, 'Azúcar'));
  await as(db, DAVID, (tx) => finish(tx, old));
  const id = await as(db, PAU, (tx) => create(tx));
  const suggest = async (q) => (await as(db, PAU, (tx) => rows(tx, 'select name, quantity, unit_price_crc::int unit, is_usual from public.grocery_suggestions($1, $2)', [id, q])));
  assert.deepEqual((await suggest('')).map((s) => s.name), ['Arroz', 'Café', 'Sal', 'Azúcar', 'Carbón']);
  assert.deepEqual(await suggest(' CA'), [
    { name: 'Café', quantity: '500 g', unit: 5200, is_usual: true }, { name: 'Carbón', quantity: '2', unit: 3000, is_usual: false },
    { name: 'Azúcar', quantity: null, unit: null, is_usual: false }], 'the ones that start with it first');
  assert.deepEqual((await suggest('az')).map((s) => s.name), ['Azúcar']);
  assert.deepEqual((await suggest('%')).length, 0);

  await as(db, PAU, (tx) => add(tx, id, 'cafe'));                              // known: quantity, price and note come with it
  await as(db, PAU, (tx) => add(tx, id, 'Arroz', { quantity: '5', price: 1500 }));   // what was typed wins
  await as(db, PAU, (tx) => add(tx, id, 'Hielo', { price: 900, always: true }));
  assert.deepEqual(await as(db, PAU, (tx) => lines(tx, id)),
    [['cafe', '500 g', 5200, 'molido', false], ['Arroz', '5', 7500, null, false], ['Hielo', null, 900, null, false]]);
  assert.deepEqual((await suggest('')).map((s) => s.name), ['Sal', 'Azúcar', 'Carbón'], 'not what is already on the list');
  assert.deepEqual((await rows(db, 'select name from public.grocery_items order by sort_order')).map((r) => r.name), ['Arroz', 'Café', 'Sal', 'Hielo']);
  await rejects(as(db, DAVID, (tx) => add(tx, id, ' CAFÉ ')), /already on this list/);
  await rejects(as(db, DAVID, (tx) => add(tx, id, '  ')), /violates check constraint/);
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set removed_at = now() where trip_id = $1 and name = 'cafe'`, [id]));
  await as(db, PAU, (tx) => add(tx, id, 'Café', { always: true }));   // taken off, so it can come back; not twice on the usual list
  assert.equal((await one(db, 'select count(*)::int n from public.grocery_items')).n, 4);
});

test('delete and restore: out of every place, frozen while deleted, back as it was; never physically; not a finished one', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const dec = await as(db, DAVID, createDecember);
  const split = await as(db, DAVID, (tx) => payPeriodId(tx, dec, 30));
  const id = await as(db, DAVID, (tx) => create(tx, { name: 'Quincena', from: 'usual', split }));
  await as(db, DAVID, (tx) => tick(tx, id, 'Arroz'));
  const before = await as(db, DAVID, (tx) => lines(tx, id));
  const set = (value) => as(db, PAU, (tx) => tx.query('update public.grocery_trips set deleted_at = $2, deleted_by = $3 where id = $1', [id, value, DAVID]));
  await set('2020-01-01');
  const gone = await as(db, DAVID, (tx) => list(tx, id));
  assert.deepEqual([gone.state, gone.deleted_by_name, new Date(gone.deleted_at).getFullYear() > 2020], ['deleted', 'pau', true]);
  assert.deepEqual(await as(db, DAVID, (tx) => rows(tx, 'select 1 from public.month_grocery_lists($1)', [dec])), []);
  assert.deepEqual([await as(db, DAVID, (tx) => state(tx, 'open')), await as(db, DAVID, (tx) => state(tx, 'deleted'))], [[], ['Quincena']]);
  for (const write of [
    (tx) => tick(tx, id, 'Sal'), (tx) => add(tx, id, 'Pan'), (tx) => finish(tx, id), (tx) => create(tx, { from: 'copy', copyOf: id }).then(() => assert.fail()),
    (tx) => tx.query(`update public.grocery_trips set name = 'x' where id = $1`, [id]),
    (tx) => tx.query(`insert into public.notes (grocery_trip_id, body) values ($1, 'x')`, [id]),
  ]) await rejects(as(db, DAVID, write), /was deleted|not found/);
  await set(null);
  const back = await as(db, DAVID, (tx) => list(tx, id));
  assert.deepEqual([back.state, back.deleted_by_name, back.name, back.slot], ['open', null, 'Quincena', 30]);
  assert.deepEqual(await as(db, DAVID, (tx) => lines(tx, id)), before);
  await rejects(as(db, DAVID, (tx) => tx.query('delete from public.grocery_trips where id = $1', [id])), /permission denied/);
  await rejects(db.query('delete from public.grocery_trips where id = $1', [id]), /cannot be deleted/);
  await as(db, DAVID, (tx) => finish(tx, id));
  await rejects(set('2026-12-01'), /shopping trip is finished/);
});

test('only household members read or change lists', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const dec = await as(db, DAVID, createDecember);
  const id = await as(db, DAVID, (tx) => create(tx, { from: 'usual' }));
  await db.query(`insert into auth.users (id, email) values ($1, 'stranger@example.com')`, [STRANGER]);
  for (const q of ['public.grocery_lists', 'public.grocery_pay_period_choices', 'public.grocery_known_products',
    `public.month_grocery_lists('${dec}')`, `public.grocery_suggestions('${id}', '')`, `public.grocery_finish_targets('${id}')`, 'public.expense_grocery_notes', `public.expense_grocery_lists('${id}')`]) {
    assert.deepEqual(await as(db, STRANGER, (tx) => rows(tx, `select 1 from ${q}`)), [], q);
    await rejects(asAnon(db, (tx) => tx.query(`select 1 from ${q}`)), /permission denied/);
  }
  await rejects(as(db, STRANGER, (tx) => create(tx)), /row-level security/);
  await rejects(as(db, STRANGER, (tx) => add(tx, id, 'Pan')), /not found/);
  await rejects(as(db, STRANGER, (tx) => finish(tx, id)), /not found/);
  await rejects(asAnon(db, (tx) => create(tx)), /permission denied/);
});

test("the previous app's calls: it keeps one trip on its screen, makes one only when none is open, and never fills a list started empty", async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const current = (who) => as(db, who, async (tx) => (await one(tx, 'select public.grocery_current_trip() as id')).id);
  const empty = await as(db, DAVID, (tx) => create(tx, { name: 'Vacía' }));
  assert.equal(await current(PAU), empty);
  assert.deepEqual(await as(db, PAU, (tx) => lines(tx, empty)), []);
  await as(db, DAVID, (tx) => create(tx, { name: 'Otra', from: 'usual' }));
  assert.equal(await current(PAU), empty, 'a newer list does not take its place');
  await as(db, PAU, (tx) => tx.query(`select public.grocery_add_to_trip('Queque', null, null, false, null, 9000)`));
  assert.equal((await as(db, DAVID, (tx) => list(tx, empty))).total, 9000);
  await as(db, PAU, (tx) => tx.query('select public.grocery_finish_trip($1, 9000, null)', [empty]));
  assert.notEqual(await current(PAU), empty);
  await db.exec('update public.grocery_trips set deleted_at = now() where finished_at is null');
  const made = await current(PAU);
  const l = await as(db, DAVID, (tx) => list(tx, made));
  assert.deepEqual([l.state, l.started_from ?? (await one(db, 'select started_from from public.grocery_trips where id = $1', [made])).started_from, l.n], ['open', 'visit', 3]);
  assert.match(l.name, /^Compra del /);
  assert.deepEqual((await as(db, PAU, (tx) => rows(tx, 'select trip_id from public.grocery_trip_history'))).map((r) => r.trip_id), [empty]);
});

test('data migration: the open trip and the finished ones become lists with names from their dates; nothing lost, no history, twice is once', async () => {
  const db = new PGlite();
  try {
    const dir = path.join(supabaseDir, 'migrations');
    await db.exec(await readFile(path.join(supabaseDir, 'tests', 'supabase-stubs.sql'), 'utf8'));
    for (const f of (await readdir(dir)).filter((f) => f.endsWith('.sql') && f < MIGRATION).sort()) await db.exec(await readFile(path.join(dir, f), 'utf8'));
    await db.exec(await readFile(path.join(supabaseDir, 'seed.sql'), 'utf8'));
    await db.exec(`insert into public.allowed_emails (email, name) values ('david@example.com', 'David'), ('pau@example.com', 'Pau')`);
    await db.query(`insert into auth.users (id, email) values ($1, 'david@example.com'), ($2, 'pau@example.com')`, [DAVID, PAU]);
    const dec = await as(db, DAVID, createDecember);
    const comida = await as(db, DAVID, (tx) => expenseId(tx, dec, 'Comida', 30));
    await as(db, DAVID, usual);
    // As the previous app does it: three finished (two on the same day, one noted on Comida) and one open, half done, with a note.
    const old = async (who, day, finished) => {
      const id = await as(db, who, async (tx) => (await one(tx, 'select public.grocery_current_trip() as id')).id);
      await as(db, who, (tx) => tick(tx, id, 'Arroz'));
      await as(db, who, (tx) => tx.query(`insert into public.notes (grocery_trip_id, body) values ($1, 'Pasar por la farmacia')`, [id]));
      if (finished) await as(db, who, (tx) => tx.query('select public.grocery_finish_trip($1, $2, $3)', [id, finished.paid, finished.expense]));
      await db.exec('alter table public.grocery_trips disable trigger user');
      await db.query(`update public.grocery_trips set created_at = $2, finished_at = case when finished_at is null then null else $2::timestamptz + interval '1 hour' end, updated_at = $2 where id = $1`, [id, day]);
      await db.exec('alter table public.grocery_trips enable trigger user');
      return id;
    };
    const a = await old(DAVID, '2026-12-05T16:00:00Z', { paid: 53850, expense: comida });
    const b = await old(PAU, '2026-12-06T03:30:00Z', { paid: null, expense: null });      // still the 5th in Costa Rica
    const c = await old(PAU, '2026-12-13T16:00:00Z', { paid: 20000, expense: null });
    const open = await old(DAVID, '2026-12-20T16:00:00Z', null);
    const snapshot = () => Promise.all([
      rows(db, 'select id, finished_at, finished_by, paid_crc, expense_id, created_by, created_at, updated_at, note from public.grocery_trips order by id'),
      rows(db, 'select * from public.grocery_trip_items order by id'), rows(db, 'select * from public.notes order by id'),
      rows(db, 'select * from public.expenses order by id'), rows(db, 'select * from public.grocery_trip_history order by trip_id'),
      rows(db, 'select * from public.grocery_trip_summary order by trip_id'), rows(db, 'select count(*)::int n from public.changes'),
    ]);
    const before = await snapshot();
    const sql = await readFile(path.join(dir, MIGRATION), 'utf8');
    await db.exec(sql);
    assert.deepEqual(await snapshot(), before, 'every trip, line, note and expense as it was, and nothing in the history');
    const names = async () => Object.fromEntries((await rows(db, 'select list_id, name, state from public.grocery_lists')).map((l) => [l.list_id, `${l.state}: ${l.name}`]));
    const expected = { [a]: 'finished: Compra del 5 dic', [b]: 'finished: Compra del 5 dic (2)', [c]: 'finished: Compra del 13 dic', [open]: 'open: Compra del 20 dic' };
    assert.deepEqual(await names(), expected);
    // The one noted on Comida before is what explains its real amount, and is linked to the change that noted it.
    assert.deepEqual(await one(db, 'select real_crc::int real, lists_crc::int lists, hand_crc::int hand from public.expense_grocery_notes where expense_id = $1', [comida]),
      { real: 53850, lists: 53850, hand: 0 });
    assert.ok((await rows(db, `select tgenabled e from pg_trigger where tgrelid = 'public.grocery_trips'::regclass and not tgisinternal`)).every((t) => t.e === 'O'));

    // The previous app, still running: the same trip, ticking, finishing and starting the next one.
    assert.equal(await as(db, PAU, async (tx) => (await one(tx, 'select public.grocery_current_trip() as id')).id), open);
    await as(db, PAU, (tx) => tick(tx, open, 'Sal'));
    await as(db, PAU, (tx) => tx.query('select public.grocery_finish_trip($1, 5000, null)', [open]));
    const next = await as(db, PAU, async (tx) => (await one(tx, 'select public.grocery_current_trip() as id')).id);
    assert.equal((await as(db, PAU, (tx) => lines(tx, next))).length, 3);
    await as(db, PAU, (tx) => tx.query(`update public.grocery_trips set name = 'Con otro nombre' where id = $1`, [next]));

    // Run again: nothing changes.
    const again = await snapshot();
    await db.exec(sql);
    assert.deepEqual(await snapshot(), again);
    assert.deepEqual(await names(), { ...expected, [open]: 'finished: Compra del 20 dic', [next]: 'open: Con otro nombre' });
  } finally {
    await db.close();
  }
});
