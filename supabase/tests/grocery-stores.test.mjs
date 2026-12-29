// Supermarkets (migration 20261229000100_grocery_stores.sql): where each product is bought. Set on
// the usual list, brought by every new list, changed on one list without touching the usual one,
// and the estimate split per supermarket.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, closeAll, as, asAnon, one, rows, rejects, DAVID, PAU, STRANGER } from './harness.mjs';

after(closeAll);

const create = async (tx, { from = 'usual', copyOf = null } = {}) =>
  (await one(tx, 'select public.grocery_create_list(null, null, $1, $2) as id', [from, copyOf])).id;
const byStore = (tx, id) =>
  rows(tx, `select store_name as store, item_count::int n, checked_count::int c, total_estimated::int total, in_cart::int cart, left_to_buy::int "left"
            from public.grocery_trip_by_store where trip_id = $1 order by sort_order`, [id]);
const where = async (db, id) => Object.fromEntries((await as(db, DAVID, (tx) =>
  rows(tx, 'select name, store_name from public.grocery_trip_list where trip_id = $1', [id]))).map((r) => [r.name, r.store_name]));
const stores = (db) => as(db, DAVID, (tx) => rows(tx, 'select id, name, color from public.grocery_stores where active order by sort_order'));
const usual = (tx, price, maxi) => tx.query(
  `insert into public.grocery_items (name, quantity, unit_price_crc, store_id, sort_order) values
     ('Papel', '2', 6000, $1, 1), ('Pollo', '1', 9000, $1, 2), ('Arroz', '3', 1500, $2, 3), ('Sal', null, 400, null, 4)`, [price, maxi]);

test('supermarkets: on the usual list, brought by a new list and by a copy; the estimate splits per supermarket and adds up', async () => {
  const db = await freshDb();
  const all = await stores(db);
  assert.deepEqual(all.map((s) => [s.name, s.color]), [['PriceSmart', 'blue'], ['Maxi Palí', 'amber'], ['Más x Menos', 'rose']]);
  const [price, maxi] = all.map((s) => s.id);
  await as(db, DAVID, (tx) => usual(tx, price, maxi));

  assert.deepEqual(
    await as(db, PAU, (tx) => rows(tx, 'select store_name as store, item_count::int n, total_estimated::int total from public.grocery_list_by_store order by sort_order')),
    [{ store: 'PriceSmart', n: 2, total: 21000 }, { store: 'Maxi Palí', n: 1, total: 4500 }, { store: null, n: 1, total: 400 }]);
  assert.deepEqual(
    (await as(db, PAU, (tx) => rows(tx, 'select name, store_name, store_color from public.grocery_list_items order by sort_order'))).map((r) => [r.name, r.store_name, r.store_color]),
    [['Papel', 'PriceSmart', 'blue'], ['Pollo', 'PriceSmart', 'blue'], ['Arroz', 'Maxi Palí', 'amber'], ['Sal', null, null]]);
  assert.equal((await as(db, PAU, (tx) => one(tx, 'select usual_total::int t from public.grocery_lists_summary'))).t, 25900);

  const id = await as(db, DAVID, (tx) => create(tx));
  assert.deepEqual(await where(db, id), { Papel: 'PriceSmart', Pollo: 'PriceSmart', Arroz: 'Maxi Palí', Sal: null });
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set checked_at = now() where trip_id = $1 and name = 'Papel'`, [id]));
  const parts = await as(db, DAVID, (tx) => byStore(tx, id));
  assert.deepEqual(parts, [
    { store: 'PriceSmart', n: 2, c: 1, total: 21000, cart: 12000, left: 9000 },
    { store: 'Maxi Palí', n: 1, c: 0, total: 4500, cart: 0, left: 4500 },
    { store: null, n: 1, c: 0, total: 400, cart: 0, left: 400 },
  ]);
  const whole = await as(db, DAVID, (tx) => one(tx, 'select total_estimated::int total, in_cart::int cart from public.grocery_lists where list_id = $1', [id]));
  assert.equal(parts.reduce((n, p) => n + p.total, 0), whole.total);
  assert.equal(parts.reduce((n, p) => n + p.cart, 0), whole.cart);

  // A copy brings the supermarkets of the list it copies, not the usual list's.
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set store_id = $2 where trip_id = $1 and name = 'Sal'`, [id, maxi]));
  const copy = await as(db, PAU, (tx) => create(tx, { from: 'copy', copyOf: id }));
  assert.deepEqual(await where(db, copy), { Papel: 'PriceSmart', Pollo: 'PriceSmart', Arroz: 'Maxi Palí', Sal: 'Maxi Palí' });
  assert.equal((await as(db, DAVID, (tx) => one(tx, `select store_id from public.grocery_items where name = 'Sal'`))).store_id, null);
});

test('supermarkets: adding by name brings the known one; a line moved on one list stays there; the usual list reaches open lists only', async () => {
  const db = await freshDb();
  const [price, maxi, mas] = (await stores(db)).map((s) => s.id);
  await as(db, DAVID, (tx) => usual(tx, price, maxi));
  const first = await as(db, DAVID, (tx) => create(tx));
  const add = (tx, list, name, { qty = null, unit = null, always = false, store = null } = {}) =>
    tx.query('select public.grocery_add_to_list($1, $2, $3, $4, null, $5, $6)', [list, name, qty, unit, always, store]);

  // With a supermarket: on this list only, or also kept on the usual list.
  await as(db, DAVID, (tx) => add(tx, first, 'Vino', { qty: '1', unit: 5000, store: mas }));
  await as(db, DAVID, (tx) => add(tx, first, 'Café', { qty: '1', unit: 3000, always: true, store: mas }));
  assert.equal((await as(db, DAVID, (tx) => one(tx, `select store_id from public.grocery_items where name = 'Café'`))).store_id, mas);
  assert.deepEqual((await as(db, DAVID, (tx) => byStore(tx, first))).find((p) => p.store === 'Más x Menos'),
    { store: 'Más x Menos', n: 2, c: 0, total: 8000, cart: 0, left: 8000 });

  // By name only on another list: what is known of it comes along, the supermarket too.
  const second = await as(db, PAU, (tx) => create(tx, { from: 'empty' }));
  await as(db, PAU, (tx) => add(tx, second, 'vino'));
  await as(db, PAU, (tx) => add(tx, second, ' cafe '));
  assert.deepEqual(await where(db, second), { vino: 'Más x Menos', cafe: 'Más x Menos' });
  // The same six arguments the previous version of the app sends still work.
  await as(db, PAU, (tx) => tx.query(`select public.grocery_add_to_list(p_list_id => $1, p_name => 'Pan', p_quantity => null,
    p_unit_price_crc => 900, p_note => null, p_always => false)`, [second]));
  assert.equal((await where(db, second)).Pan, null);

  // Pollo goes to Más x Menos on the first list only. Then the usual list changes: open lists
  // follow, except that line; finished and deleted lists never change.
  const done = await as(db, DAVID, (tx) => create(tx));
  await as(db, DAVID, (tx) => tx.query('select public.grocery_finish_list($1, null, null, null, null)', [done]));
  const gone = await as(db, DAVID, (tx) => create(tx));
  await as(db, DAVID, (tx) => tx.query('update public.grocery_trips set deleted_at = now() where id = $1', [gone]));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set store_id = $2 where trip_id = $1 and name = 'Pollo'`, [first, mas]));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_items set store_id = $1 where name in ('Papel', 'Pollo', 'Sal')`, [maxi]));
  assert.deepEqual(await where(db, first),
    { Papel: 'Maxi Palí', Pollo: 'Más x Menos', Arroz: 'Maxi Palí', Sal: 'Maxi Palí', Vino: 'Más x Menos', 'Café': 'Más x Menos' });
  assert.deepEqual(await where(db, done), { Papel: 'PriceSmart', Pollo: 'PriceSmart', Arroz: 'Maxi Palí', Sal: null, 'Café': 'Más x Menos' });
  assert.deepEqual(await where(db, gone), { Papel: 'PriceSmart', Pollo: 'PriceSmart', Arroz: 'Maxi Palí', Sal: null, 'Café': 'Más x Menos' });

  // The next list takes the usual list as it is now.
  const next = await as(db, PAU, (tx) => create(tx));
  assert.deepEqual((await as(db, PAU, (tx) => byStore(tx, next))).map((p) => [p.store, p.n]), [['Maxi Palí', 4], ['Más x Menos', 1]]);
});

test('supermarkets: household only, never deleted, colours from the palette; the previous app still gets its trip', async () => {
  const db = await freshDb();
  const [price, maxi] = (await stores(db)).map((s) => s.id);
  await as(db, DAVID, (tx) => usual(tx, price, maxi));
  const trip = (await as(db, DAVID, (tx) => one(tx, 'select public.grocery_current_trip() as id'))).id;
  assert.deepEqual(await where(db, trip), { Papel: 'PriceSmart', Pollo: 'PriceSmart', Arroz: 'Maxi Palí', Sal: null });

  await db.query(`insert into auth.users (id, email) values ($1, 'stranger@example.com')`, [STRANGER]);
  assert.equal((await as(db, STRANGER, (tx) => rows(tx, 'select 1 from public.grocery_stores'))).length, 0);
  assert.equal((await as(db, STRANGER, (tx) => rows(tx, 'select 1 from public.grocery_trip_by_store'))).length, 0);
  assert.equal((await as(db, STRANGER, (tx) => rows(tx, 'select 1 from public.grocery_list_items'))).length, 0);
  await rejects(asAnon(db, (tx) => tx.query('select 1 from public.grocery_stores')), /permission denied/);
  await rejects(asAnon(db, (tx) => tx.query('select 1 from public.grocery_trip_by_store')), /permission denied/);
  await rejects(as(db, DAVID, (tx) => tx.query('delete from public.grocery_stores')), /permission denied/);
  await rejects(as(db, DAVID, (tx) => tx.query(`insert into public.grocery_stores (name, color) values ('Otro', 'orange')`)), /check constraint/);
});
