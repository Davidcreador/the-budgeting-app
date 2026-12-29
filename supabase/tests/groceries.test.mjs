import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, closeAll, as, asAnon, one, rows, rejects, createDecember, expenseId, DAVID, PAU, STRANGER } from './harness.mjs';

after(closeAll);

const usual = (tx) =>
  tx.query(`insert into public.grocery_items (name, quantity, price_crc, sort_order) values
    ('Arroz', '2 kg', 3200, 1), ('Frijoles', '1 kg', 1900, 2), ('Huevos', 'cartón de 30', 4500, 3), ('Sal', null, null, 4)`);
const trip = async (tx) => (await one(tx, 'select public.grocery_current_trip() as id')).id;
const summary = (tx, id) =>
  one(tx, `select item_count::int n, checked_count::int c, total_estimated::int total, in_cart::int cart, left_to_buy::int "left"
           from public.grocery_trip_summary where trip_id = $1`, [id]);
const items = (tx, id) =>
  rows(tx, `select name, quantity, price_crc::int price, item_id is not null as usual, checked_at is not null as checked, checked_by
            from public.grocery_trip_items where trip_id = $1 and removed_at is null order by sort_order, created_at`, [id]);

test('a trip starts from the usual list, once; ticking stamps who and the totals follow', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const id = await as(db, DAVID, trip);
  assert.equal(await as(db, PAU, trip), id, 'the other person gets the same open trip');
  assert.deepEqual((await as(db, PAU, (tx) => items(tx, id))).map((i) => [i.name, i.quantity, i.price, i.usual]), [
    ['Arroz', '2 kg', 3200, true], ['Frijoles', '1 kg', 1900, true], ['Huevos', 'cartón de 30', 4500, true], ['Sal', null, null, true],
  ]);
  assert.deepEqual(await as(db, DAVID, (tx) => summary(tx, id)), { n: 4, c: 0, total: 9600, cart: 0, left: 9600 });

  // Pau ticks two; a forged checked_by is ignored.
  await as(db, PAU, (tx) => tx.query(
    `update public.grocery_trip_items set checked_at = now(), checked_by = $2 where trip_id = $1 and name in ('Arroz', 'Sal')`, [id, DAVID]));
  const after = await as(db, DAVID, (tx) => items(tx, id));
  assert.deepEqual(after.filter((i) => i.checked).map((i) => [i.name, i.checked_by]), [['Arroz', PAU], ['Sal', PAU]]);
  assert.deepEqual(await as(db, DAVID, (tx) => summary(tx, id)), { n: 4, c: 2, total: 9600, cart: 3200, left: 6400 });

  // Unticking clears who.
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_trip_items set checked_at = null where trip_id = $1 and name = 'Sal'`, [id]));
  assert.equal((await as(db, DAVID, (tx) => items(tx, id))).find((i) => i.name === 'Sal').checked_by, null);

  // Changing the usual list does not touch the trip in progress.
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_items set price_crc = 9999, active = false where name = 'Frijoles'`));
  assert.equal((await as(db, DAVID, (tx) => items(tx, id))).find((i) => i.name === 'Frijoles').price, 1900);
  assert.deepEqual(await one(db, 'select item_count::int n, total_estimated::int total from public.grocery_list_summary'), { n: 3, total: 7700 });

  // Nothing of this is in the budget's history.
  assert.equal((await one(db, `select count(*)::int n from public.changes where table_name like 'grocery%'`)).n, 0);
});

test('a trip opened before the list had anything takes the list once it has products, and only then', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, trip);
  assert.deepEqual(await as(db, DAVID, (tx) => items(tx, id)), []);
  await as(db, PAU, usual);
  assert.equal(await as(db, PAU, trip), id);
  assert.equal((await as(db, PAU, (tx) => items(tx, id))).length, 4);
  // Now it has lines: later additions to the usual list do not join this trip.
  await as(db, DAVID, (tx) => tx.query(`insert into public.grocery_items (name, sort_order) values ('Café', 9)`));
  await as(db, DAVID, trip);
  assert.equal((await as(db, DAVID, (tx) => items(tx, id))).length, 4);
  // Not even after every line was taken off: removed lines still count as "had lines".
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_trip_items set removed_at = now() where trip_id = $1`, [id]));
  await as(db, DAVID, trip);
  assert.deepEqual(await as(db, DAVID, (tx) => items(tx, id)), []);
});

test('adding: only this time, or also to the usual list; removing from a trip', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const id = await as(db, DAVID, trip);
  await as(db, PAU, (tx) => tx.query(`select public.grocery_add_to_trip(' Queque ', ' ', 9000, false)`));
  await as(db, PAU, (tx) => tx.query(`select public.grocery_add_to_trip('Aguacates', '4', 2400, true)`));
  const list = await as(db, DAVID, (tx) => items(tx, id));
  assert.deepEqual(list.slice(-2).map((i) => [i.name, i.quantity, i.price, i.usual]), [['Queque', null, 9000, false], ['Aguacates', '4', 2400, true]]);
  assert.deepEqual(await rows(db, `select name from public.grocery_items where active order by sort_order`),
    [{ name: 'Arroz' }, { name: 'Frijoles' }, { name: 'Huevos' }, { name: 'Sal' }, { name: 'Aguacates' }]);

  await as(db, DAVID, (tx) => tx.query(`update public.grocery_trip_items set removed_at = now() where trip_id = $1 and name = 'Huevos'`, [id]));
  assert.deepEqual(await as(db, DAVID, (tx) => summary(tx, id)), { n: 5, c: 0, total: 16500, cart: 0, left: 16500 });
  await rejects(as(db, DAVID, (tx) => tx.query(`select public.grocery_add_to_trip('  ', null, null, false)`)), /violates check constraint/);
});

test('finishing: noted on an expense (paid with the real amount, audited), then the next trip starts over', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const month = await as(db, DAVID, createDecember);
  const comida = await as(db, DAVID, (tx) => expenseId(tx, month, 'Comida', 30));
  const id = await as(db, DAVID, trip);
  await as(db, DAVID, (tx) => tx.query(`select public.grocery_add_to_trip('Queque', null, 9000, false)`));
  await as(db, DAVID, (tx) => tx.query(`select public.grocery_add_to_trip('Aguacates', '4', 2400, true)`));
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_trip_items set checked_at = now() where trip_id = $1 and name <> 'Sal'`, [id]));

  // The targets: unpaid expenses of open months, food first when asked that way.
  const targets = await as(db, PAU, (tx) => rows(tx,
    `select name, slot, amount_crc::int amount, is_food from public.grocery_expense_targets order by is_food desc, pay_date, sort_order limit 2`));
  assert.deepEqual(targets, [{ name: 'Comida', slot: 30, amount: 130000, is_food: true }, { name: 'Comida', slot: 15, amount: 130000, is_food: true }]);

  // An expense needs the amount.
  await rejects(as(db, PAU, (tx) => tx.query(`select public.grocery_finish_trip($1, null, $2)`, [id, comida])), /amount paid is needed/);
  const before = (await one(db, 'select coalesce(max(id), 0)::int n from public.changes')).n;
  await as(db, PAU, (tx) => tx.query(`select public.grocery_finish_trip($1, 53850, $2)`, [id, comida]));

  const e = await one(db, 'select amount_crc::int plan, actual_amount_crc::int actual, paid_at is not null paid from public.expenses where id = $1', [comida]);
  assert.deepEqual(e, { plan: 130000, actual: 53850, paid: true });
  assert.deepEqual(await rows(db, 'select table_name, action, changed_by from public.changes where id > $1', [before]),
    [{ table_name: 'expenses', action: 'updated', changed_by: PAU }]);
  const done = await one(db, 'select finished_at is not null finished, finished_by, paid_crc::int paid, expense_id from public.grocery_trips where id = $1', [id]);
  assert.deepEqual(done, { finished: true, finished_by: PAU, paid: 53850, expense_id: comida });
  assert.equal((await one(db, `select count(*)::int n from public.grocery_expense_targets where expense_id = $1`, [comida])).n, 0);

  // A finished trip is frozen.
  await rejects(as(db, DAVID, (tx) => tx.query(`update public.grocery_trip_items set checked_at = null where trip_id = $1`, [id])), /shopping trip is finished/);
  await rejects(as(db, DAVID, (tx) => tx.query(`update public.grocery_trips set paid_crc = 1 where id = $1`, [id])), /shopping trip is finished/);
  await rejects(as(db, DAVID, (tx) => tx.query(`select public.grocery_finish_trip($1, 1, null)`, [id])), /shopping trip is finished/);

  // The next trip: the usual list again (with the product added "always"), nothing ticked, no one-off.
  const next = await as(db, DAVID, trip);
  assert.notEqual(next, id);
  assert.deepEqual((await as(db, DAVID, (tx) => items(tx, next))).map((i) => [i.name, i.checked]),
    [['Arroz', false], ['Frijoles', false], ['Huevos', false], ['Sal', false], ['Aguacates', false]]);
});

test('finishing without noting it changes nothing in the budget; a closed month refuses the note and the trip stays open', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const month = await as(db, DAVID, createDecember);
  const comida = await as(db, DAVID, (tx) => expenseId(tx, month, 'Comida', 30));
  const id = await as(db, DAVID, trip);
  await as(db, DAVID, (tx) => tx.query('update public.months set closed_at = now() where id = $1', [month]));
  await rejects(as(db, DAVID, (tx) => tx.query(`select public.grocery_finish_trip($1, 50000, $2)`, [id, comida])), /is closed/);
  assert.equal((await one(db, 'select finished_at from public.grocery_trips where id = $1', [id])).finished_at, null);

  const before = (await one(db, 'select max(id)::int n from public.changes')).n;
  await as(db, DAVID, (tx) => tx.query(`select public.grocery_finish_trip($1, 50000, null)`, [id]));
  assert.equal((await one(db, 'select max(id)::int n from public.changes')).n, before);
  assert.deepEqual(await one(db, 'select paid_crc::int paid, expense_id from public.grocery_trips where id = $1', [id]), { paid: 50000, expense_id: null });
});

test('only household members: a stranger and a signed-out client see and change nothing', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const id = await as(db, DAVID, trip);
  await db.query(`insert into auth.users (id, email) values ($1, 'stranger@example.com')`, [STRANGER]);
  const seen = await as(db, STRANGER, (tx) => one(tx,
    `select (select count(*)::int from public.grocery_items) a, (select count(*)::int from public.grocery_trips) b,
            (select count(*)::int from public.grocery_trip_items) c, (select count(*)::int from public.grocery_trip_summary) d`));
  assert.deepEqual(seen, { a: 0, b: 0, c: 0, d: 0 });
  await rejects(as(db, STRANGER, (tx) => tx.query(`insert into public.grocery_items (name) values ('x')`)), /row-level security/);
  await rejects(as(db, STRANGER, (tx) => tx.query(`select public.grocery_current_trip()`)), /row-level security/);
  await rejects(asAnon(db, (tx) => tx.query('select * from public.grocery_trip_items')), /permission denied/);
  await rejects(asAnon(db, (tx) => tx.query('select public.grocery_current_trip()')), /permission denied/);
  await rejects(as(db, DAVID, (tx) => tx.query('delete from public.grocery_trip_items where trip_id = $1', [id])), /permission denied/);
});

test('notes: a product note travels from the usual list into the trip; a trip note belongs to its trip', async () => {
  const db = await freshDb();
  await as(db, DAVID, (tx) => tx.query(
    `insert into public.grocery_items (name, note, sort_order) values ('Leche', 'sin lactosa', 1), ('Arroz', null, 2)`));
  const id = await as(db, DAVID, trip);
  const lines = (tx) => rows(tx, 'select name, note from public.grocery_trip_list where trip_id = $1 order by sort_order, created_at', [id]);
  assert.deepEqual(await as(db, PAU, lines), [{ name: 'Leche', note: 'sin lactosa' }, { name: 'Arroz', note: null }]);

  // Changing the note in the trip does not touch the usual list; adding with a note, once or always.
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set note = 'la de caja azul' where trip_id = $1 and name = 'Leche'`, [id]));
  await as(db, PAU, (tx) => tx.query(`select public.grocery_add_to_trip('Queque', null, 9000, false, ' de chocolate ')`));
  await as(db, PAU, (tx) => tx.query(`select public.grocery_add_to_trip('Café', '500 g', null, true, '   ')`));
  await as(db, PAU, (tx) => tx.query(`select public.grocery_add_to_trip('Sal')`));
  assert.deepEqual((await as(db, DAVID, lines)).map((l) => [l.name, l.note]),
    [['Leche', 'la de caja azul'], ['Arroz', null], ['Queque', 'de chocolate'], ['Café', null], ['Sal', null]]);
  assert.deepEqual(await rows(db, 'select name, note from public.grocery_items order by sort_order'),
    [{ name: 'Leche', note: 'sin lactosa' }, { name: 'Arroz', note: null }, { name: 'Café', note: null }]);

  // The trip's own note: in the summary, kept by the finished trip, gone from the next one.
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_trips set note = 'pasar por la farmacia' where id = $1`, [id]));
  assert.equal((await as(db, PAU, (tx) => one(tx, 'select note from public.grocery_trip_summary where trip_id = $1', [id]))).note, 'pasar por la farmacia');
  await as(db, DAVID, (tx) => tx.query(`select public.grocery_finish_trip($1)`, [id]));
  await rejects(as(db, DAVID, (tx) => tx.query(`update public.grocery_trips set note = 'otra' where id = $1`, [id])), /shopping trip is finished/);
  const next = await as(db, DAVID, trip);
  assert.equal((await one(db, 'select note from public.grocery_trip_summary where trip_id = $1', [next])).note, null);
  assert.equal((await one(db, 'select note from public.grocery_trips where id = $1', [id])).note, 'pasar por la farmacia');
  // The next trip takes the notes of the usual list again, not the one changed in the last trip.
  assert.equal((await one(db, `select note from public.grocery_trip_list where trip_id = $1 and name = 'Leche'`, [next])).note, 'sin lactosa');
});

test('unit price: the line is units x unit price, worked out by the database; a line-only price is kept', async () => {
  const db = await freshDb();
  // How many units a quantity means: just a number is that many, anything else is one thing.
  const units = async (q) => Number((await one(db, 'select public.grocery_quantity_units($1) as u', [q])).u);
  for (const [q, u] of [['4', 4], [' 4 ', 4], ['1,5', 1.5], ['2.5', 2.5], ['0', 0], [null, 1], ['', 1], ['3l', 1], ['2 kg', 1], ['cartón de 30', 1], ['4 x', 1]]) {
    assert.equal(await units(q), u, `units of ${JSON.stringify(q)}`);
  }

  const list = (tx) => rows(tx, `select name, quantity, unit_price_crc::int unit, price_crc::int price from public.grocery_items order by sort_order`);
  await as(db, DAVID, (tx) => tx.query(`insert into public.grocery_items (name, quantity, unit_price_crc, sort_order) values
    ('Yogurt', '4', 1000, 1), ('Leche', '3l', 3500, 2), ('Queso', '1,5', 3333, 3), ('Sal', '2', null, 4)`));
  assert.deepEqual(await as(db, DAVID, list), [
    { name: 'Yogurt', quantity: '4', unit: 1000, price: 4000 },
    { name: 'Leche', quantity: '3l', unit: 3500, price: 3500 },
    { name: 'Queso', quantity: '1,5', unit: 3333, price: 5000 },   // 4999.5 rounds up
    { name: 'Sal', quantity: '2', unit: null, price: null },
  ]);
  assert.equal((await as(db, DAVID, (tx) => one(tx, 'select total_estimated::int t from public.grocery_list_summary'))).t, 12500);

  // Changing the quantity or the unit price redoes the line; clearing the unit price clears it.
  await as(db, PAU, (tx) => tx.query(`update public.grocery_items set quantity = '6' where name = 'Yogurt'`));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_items set unit_price_crc = 4000 where name = 'Leche'`));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_items set unit_price_crc = null where name = 'Queso'`));
  assert.deepEqual((await as(db, DAVID, list)).map((i) => [i.name, i.unit, i.price]),
    [['Yogurt', 1000, 6000], ['Leche', 4000, 4000], ['Queso', null, null], ['Sal', null, null]]);

  // A write that only gives the line's price keeps it and works the unit price back.
  await as(db, DAVID, (tx) => tx.query(`insert into public.grocery_items (name, quantity, price_crc, sort_order) values ('Atún', '3', 1300, 5)`));
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_items set price_crc = 9000 where name = 'Yogurt'`));
  assert.deepEqual((await as(db, DAVID, list)).filter((i) => ['Atún', 'Yogurt'].includes(i.name)).map((i) => [i.name, i.unit, i.price]),
    [['Yogurt', 1500, 9000], ['Atún', 433, 1300]]);
  // ...and a write that touches neither (a rename) leaves that price alone.
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_items set name = 'Atún en agua' where name = 'Atún'`));
  assert.equal((await as(db, DAVID, list)).find((i) => i.name === 'Atún en agua').price, 1300);

  // The trip copies both; the trip's own lines follow the same rule; ticking does not touch prices.
  const id = await as(db, DAVID, trip);
  const lines = (tx) => rows(tx, `select name, quantity, unit_price_crc::int unit, price_crc::int price from public.grocery_trip_list where trip_id = $1 order by sort_order, created_at`, [id]);
  assert.deepEqual((await as(db, DAVID, lines)).map((i) => [i.name, i.unit, i.price]),
    [['Yogurt', 1500, 9000], ['Leche', 4000, 4000], ['Queso', null, null], ['Sal', null, null], ['Atún en agua', 433, 1300]]);
  await as(db, PAU, (tx) => tx.query(`select public.grocery_add_to_trip(p_name => 'Aguacates', p_quantity => '4', p_always => true, p_unit_price_crc => 600)`));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set quantity = '2' where trip_id = $1 and name = 'Yogurt'`, [id]));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set checked_at = now() where trip_id = $1 and name = 'Atún en agua'`, [id]));
  assert.deepEqual((await as(db, DAVID, lines)).filter((i) => i.price !== null).map((i) => [i.name, i.quantity, i.unit, i.price]),
    [['Yogurt', '2', 1500, 3000], ['Leche', '3l', 4000, 4000], ['Atún en agua', '3', 433, 1300], ['Aguacates', '4', 600, 2400]]);
  assert.deepEqual(await as(db, DAVID, (tx) => summary(tx, id)), { n: 6, c: 1, total: 10700, cart: 1300, left: 9400 });
  assert.deepEqual(await as(db, DAVID, (tx) => one(tx, `select unit_price_crc::int unit, price_crc::int price from public.grocery_items where name = 'Aguacates'`)),
    { unit: 600, price: 2400 });
});

test('history: finished trips with their totals, who finished them and the expense; the open trip is not in it', async () => {
  const db = await freshDb();
  await as(db, DAVID, usual);
  const monthId = await as(db, DAVID, createDecember);
  const history = (tx) => rows(tx, `select trip_id, finished_by_name who, paid_crc::int paid, expense_name, month_label,
      item_count::int n, checked_count::int c, total_estimated::int total, in_cart::int cart
    from public.grocery_trip_history order by finished_at desc`);
  const first = await as(db, DAVID, trip);
  assert.deepEqual(await as(db, DAVID, history), []);

  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set checked_at = now() where trip_id = $1 and name in ('Arroz', 'Huevos')`, [first]));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set removed_at = now() where trip_id = $1 and name = 'Sal'`, [first]));
  const comida = await as(db, DAVID, (tx) => expenseId(tx, monthId, 'Comida', 30));
  await as(db, PAU, (tx) => tx.query('select public.grocery_finish_trip($1, 8100, $2)', [first, comida]));
  const second = await as(db, DAVID, trip);
  await as(db, DAVID, (tx) => tx.query('select public.grocery_finish_trip($1, null, null)', [second]));
  await as(db, DAVID, trip);   // a third one, open

  const month = (await one(db, 'select label from public.months')).label;
  assert.deepEqual(await as(db, DAVID, history), [
    { trip_id: second, who: 'David', paid: null, expense_name: null, month_label: null, n: 4, c: 0, total: 9600, cart: 0 },
    { trip_id: first, who: 'pau', paid: 8100, expense_name: 'Comida', month_label: month, n: 3, c: 2, total: 9600, cart: 7700 },
  ]);
  // The lines of a past trip, with who ticked them.
  assert.deepEqual(await as(db, DAVID, (tx) => rows(tx, `select name, checked_by_name who from public.grocery_trip_list where trip_id = $1 order by sort_order`, [first])),
    [{ name: 'Arroz', who: 'pau' }, { name: 'Frijoles', who: null }, { name: 'Huevos', who: 'pau' }]);
  assert.deepEqual(await as(db, STRANGER, history), []);
  await rejects(asAnon(db, history), /permission denied/);
});

test('supermarkets: set on the usual list, copied into each new trip, and the estimate splits per supermarket', async () => {
  const db = await freshDb();
  const stores = await as(db, DAVID, (tx) => rows(tx, 'select id, name, color from public.grocery_stores where active order by sort_order'));
  assert.deepEqual(stores.map((s) => [s.name, s.color]), [['PriceSmart', 'blue'], ['Maxi Palí', 'amber'], ['Más x Menos', 'rose']]);
  const [price, maxi, mas] = stores.map((s) => s.id);
  const byStore = (tx, id) =>
    rows(tx, `select store_name as store, item_count::int n, checked_count::int c, total_estimated::int total, in_cart::int cart, left_to_buy::int "left"
              from public.grocery_trip_by_store where trip_id = $1 order by sort_order`, [id]);
  const listByStore = (tx) =>
    rows(tx, 'select store_name as store, item_count::int n, total_estimated::int total from public.grocery_list_by_store order by sort_order');

  await as(db, DAVID, (tx) => tx.query(
    `insert into public.grocery_items (name, quantity, unit_price_crc, store_id, sort_order) values
       ('Papel', '2', 6000, $1, 1), ('Pollo', '1', 9000, $1, 2), ('Arroz', '3', 1500, $2, 3), ('Sal', null, 400, null, 4)`, [price, maxi]));
  assert.deepEqual(await as(db, PAU, listByStore), [
    { store: 'PriceSmart', n: 2, total: 21000 }, { store: 'Maxi Palí', n: 1, total: 4500 }, { store: null, n: 1, total: 400 },
  ]);
  assert.deepEqual(
    (await as(db, PAU, (tx) => rows(tx, 'select name, store_name, store_color from public.grocery_list_items order by sort_order'))).map((r) => [r.name, r.store_name, r.store_color]),
    [['Papel', 'PriceSmart', 'blue'], ['Pollo', 'PriceSmart', 'blue'], ['Arroz', 'Maxi Palí', 'amber'], ['Sal', null, null]]);

  // The trip takes each line's supermarket; the split adds up to the trip's totals.
  const id = await as(db, DAVID, trip);
  assert.deepEqual(
    (await as(db, PAU, (tx) => rows(tx, 'select name, store_name from public.grocery_trip_list where trip_id = $1 order by sort_order', [id]))).map((r) => [r.name, r.store_name]),
    [['Papel', 'PriceSmart'], ['Pollo', 'PriceSmart'], ['Arroz', 'Maxi Palí'], ['Sal', null]]);
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set checked_at = now() where trip_id = $1 and name = 'Papel'`, [id]));
  assert.deepEqual(await as(db, DAVID, (tx) => byStore(tx, id)), [
    { store: 'PriceSmart', n: 2, c: 1, total: 21000, cart: 12000, left: 9000 },
    { store: 'Maxi Palí', n: 1, c: 0, total: 4500, cart: 0, left: 4500 },
    { store: null, n: 1, c: 0, total: 400, cart: 0, left: 400 },
  ]);
  const whole = await as(db, DAVID, (tx) => summary(tx, id));
  const parts = await as(db, DAVID, (tx) => byStore(tx, id));
  assert.equal(parts.reduce((n, p) => n + p.total, 0), whole.total);
  assert.equal(parts.reduce((n, p) => n + p.cart, 0), whole.cart);

  // Adding with a supermarket: this trip only, or also the usual list.
  await as(db, DAVID, (tx) => tx.query(`select public.grocery_add_to_trip('Vino', '1', null, false, null, 5000, $1)`, [mas]));
  await as(db, DAVID, (tx) => tx.query(`select public.grocery_add_to_trip('Café', '1', null, true, null, 3000, $1)`, [mas]));
  assert.deepEqual((await as(db, DAVID, (tx) => byStore(tx, id))).find((p) => p.store === 'Más x Menos'),
    { store: 'Más x Menos', n: 2, c: 0, total: 8000, cart: 0, left: 8000 });
  assert.equal((await as(db, DAVID, (tx) => one(tx, `select store_id from public.grocery_items where name = 'Café'`))).store_id, mas);

  // A line can go to another supermarket for this trip only. Then the usual list changes:
  // the trip in progress follows, except the line that was changed for this trip.
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set store_id = $2 where trip_id = $1 and name = 'Pollo'`, [id, mas]));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_items set store_id = $1 where name in ('Papel', 'Pollo', 'Sal')`, [maxi]));
  const where = async () => Object.fromEntries((await as(db, DAVID, (tx) =>
    rows(tx, 'select name, store_name from public.grocery_trip_list where trip_id = $1', [id]))).map((r) => [r.name, r.store_name]));
  assert.deepEqual(await where(), { Papel: 'Maxi Palí', Pollo: 'Más x Menos', Arroz: 'Maxi Palí', Sal: 'Maxi Palí', Vino: 'Más x Menos', 'Café': 'Más x Menos' });

  // A finished trip keeps where things were bought; the next one takes the list as it is now.
  await as(db, DAVID, (tx) => tx.query('select public.grocery_finish_trip($1, 30000, null)', [id]));
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_items set store_id = null where name = 'Arroz'`));
  assert.equal((await where()).Arroz, 'Maxi Palí');
  const next = await as(db, PAU, trip);
  assert.notEqual(next, id);
  assert.deepEqual((await as(db, PAU, (tx) => byStore(tx, next))).map((p) => [p.store, p.n]),
    [['Maxi Palí', 3], ['Más x Menos', 1], [null, 1]]);

  // Household only; nobody deletes a supermarket, and its colour is one of the palette's.
  await db.query(`insert into auth.users (id, email) values ($1, 'stranger@example.com')`, [STRANGER]);
  assert.equal((await as(db, STRANGER, (tx) => rows(tx, 'select 1 from public.grocery_stores'))).length, 0);
  assert.equal((await as(db, STRANGER, (tx) => rows(tx, 'select 1 from public.grocery_trip_by_store'))).length, 0);
  await rejects(asAnon(db, (tx) => tx.query('select 1 from public.grocery_stores')), /permission denied/);
  await rejects(as(db, DAVID, (tx) => tx.query('delete from public.grocery_stores')), /permission denied/);
  await rejects(as(db, DAVID, (tx) => tx.query(`insert into public.grocery_stores (name, color) values ('Otro', 'orange')`)), /check constraint/);
});
