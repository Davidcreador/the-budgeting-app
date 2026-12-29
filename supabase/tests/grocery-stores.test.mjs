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
  // Theirs to keep: either of them adds, renames, recolours and hides; a name is used once; a stranger cannot.
  await as(db, PAU, (tx) => tx.query(`insert into public.grocery_stores (name, color, sort_order) values ('Walmart', 'green', 4)`));
  await rejects(as(db, DAVID, (tx) => tx.query(`insert into public.grocery_stores (name, color) values (' walmart ', 'violet')`)), /grocery_stores_name_key/);
  await as(db, DAVID, (tx) => tx.query(`update public.grocery_stores set name = 'Pricemart', color = 'violet', active = false where name = 'PriceSmart'`));
  assert.deepEqual(await where(db, trip), { Papel: 'Pricemart', Pollo: 'Pricemart', Arroz: 'Maxi Palí', Sal: null });
  await rejects(as(db, STRANGER, (tx) => tx.query(`insert into public.grocery_stores (name, color) values ('Ajeno', 'blue')`)), /row-level security/);
  assert.equal((await as(db, STRANGER, (tx) => tx.query(`update public.grocery_stores set name = 'Ajeno'`))).rowCount ?? 0, 0);
});

test('paid per supermarket: finishing records each amount, the list is paid their sum, and spending reads per month and supermarket', async () => {
  const db = await freshDb();
  const [price, maxi, mas] = (await stores(db)).map((s) => s.id);
  await as(db, DAVID, (tx) => usual(tx, price, maxi));
  const id = await as(db, DAVID, (tx) => create(tx));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set checked_at = now() where trip_id = $1 and name <> 'Pollo'`, [id]));
  const finish = (tx, list, paid, split) =>
    tx.query('select public.grocery_finish_list(p_list_id => $1, p_paid_crc => $2, p_paid_by_store => $3::jsonb)', [list, paid, split === null ? null : JSON.stringify(split)]);
  const split = [{ store_id: price, paid_crc: 12500 }, { store_id: maxi, paid_crc: 4300 }, { store_id: null, paid_crc: 450 }];

  // Refused, and nothing written: a total that is not the sum, a supermarket with nothing on the list, a negative amount.
  await rejects(as(db, DAVID, (tx) => finish(tx, id, 20000, split)), /add up/);
  await rejects(as(db, DAVID, (tx) => finish(tx, id, null, [{ store_id: mas, paid_crc: 100 }])), /no products/);
  await rejects(as(db, DAVID, (tx) => finish(tx, id, null, [{ store_id: price, paid_crc: -1 }])), /check constraint/);
  await rejects(as(db, DAVID, (tx) => finish(tx, id, null, [{ store_id: price, paid_crc: 1 }, { store_id: price, paid_crc: 2 }])), /duplicate key/);
  assert.equal((await as(db, DAVID, (tx) => rows(tx, 'select 1 from public.grocery_trip_store_payments'))).length, 0);
  assert.equal((await as(db, DAVID, (tx) => one(tx, 'select state from public.grocery_lists where list_id = $1', [id]))).state, 'open');

  await as(db, DAVID, (tx) => finish(tx, id, null, split));
  assert.deepEqual(
    await as(db, PAU, (tx) => one(tx, 'select state, paid_crc::int paid from public.grocery_lists where list_id = $1', [id])),
    { state: 'finished', paid: 17250 });
  assert.deepEqual(
    await as(db, PAU, (tx) => rows(tx, 'select store_name as store, in_cart::int cart, paid_crc::int paid from public.grocery_trip_by_store where trip_id = $1 order by sort_order', [id])),
    [{ store: 'PriceSmart', cart: 12000, paid: 12500 }, { store: 'Maxi Palí', cart: 4500, paid: 4300 }, { store: null, cart: 400, paid: 450 }]);
  // A finished list takes no more amounts, by any road.
  await rejects(as(db, PAU, (tx) => tx.query('insert into public.grocery_trip_store_payments (trip_id, store_id, paid_crc) values ($1, $2, 1)', [id, mas])), /finished/);
  await rejects(as(db, PAU, (tx) => tx.query('update public.grocery_trip_store_payments set paid_crc = 1')), /permission denied/);
  await rejects(as(db, PAU, (tx) => tx.query('delete from public.grocery_trip_store_payments')), /permission denied/);

  // A second list, one supermarket only, with the total given too; one without amounts per
  // supermarket (as the previous app finishes): it counts for no supermarket.
  const second = await as(db, PAU, (tx) => create(tx));
  await as(db, PAU, (tx) => tx.query(`update public.grocery_trip_items set checked_at = now() where trip_id = $1 and name = 'Papel'`, [second]));
  await as(db, PAU, (tx) => finish(tx, second, 11800, [{ store_id: price, paid_crc: 11800 }]));
  const third = await as(db, PAU, (tx) => create(tx));
  await as(db, PAU, (tx) => tx.query('select public.grocery_finish_list($1, 9000, null, null, null)', [third]));
  assert.equal((await as(db, PAU, (tx) => rows(tx, 'select 1 from public.grocery_trip_by_store where trip_id = $1 and paid_crc is not null', [third]))).length, 0);

  const spending = await as(db, DAVID, (tx) => rows(tx,
    'select month, store_name as store, list_count::int lists, paid_crc::int paid, estimated_crc::int estimated from public.grocery_store_spending order by sort_order'));
  const month = (await db.query(`select to_char(now() at time zone 'America/Costa_Rica', 'YYYY-MM') m`)).rows[0].m;
  assert.deepEqual(spending, [
    { month, store: 'PriceSmart', lists: 2, paid: 24300, estimated: 24000 },
    { month, store: 'Maxi Palí', lists: 1, paid: 4300, estimated: 4500 },
    { month, store: null, lists: 1, paid: 450, estimated: 400 },
  ]);

  await db.query(`insert into auth.users (id, email) values ($1, 'stranger@example.com')`, [STRANGER]);
  assert.equal((await as(db, STRANGER, (tx) => rows(tx, 'select 1 from public.grocery_trip_store_payments'))).length, 0);
  assert.equal((await as(db, STRANGER, (tx) => rows(tx, 'select 1 from public.grocery_store_spending'))).length, 0);
  await rejects(asAnon(db, (tx) => tx.query('select 1 from public.grocery_store_spending')), /permission denied/);
});

test('adding with a quantity or from a suggestion keeps the supermarket a product is known by; "none" can be chosen; suggestions say which one', async () => {
  const db = await freshDb();
  const [price, maxi] = (await stores(db)).map((s) => s.id);
  await as(db, DAVID, (tx) => usual(tx, price, maxi));
  const id = await as(db, DAVID, (tx) => create(tx, { from: 'empty' }));

  // The product written comes first and marked, with its supermarket.
  await as(db, DAVID, (tx) => tx.query(`insert into public.grocery_items (name, sort_order) values ('Arroz con leche', 5)`));
  assert.deepEqual(
    await as(db, PAU, (tx) => rows(tx, `select name, store_id, is_exact from public.grocery_suggestions($1, ' ARROZ')`, [id])),
    [{ name: 'Arroz', store_id: maxi, is_exact: true }, { name: 'Arroz con leche', store_id: null, is_exact: false }]);

  // As the app before this one calls it (no p_use_known_store): with a quantity and a price.
  await as(db, PAU, (tx) => tx.query(`select public.grocery_add_to_list(p_list_id => $1, p_name => 'arroz', p_quantity => '2',
    p_unit_price_crc => 1400, p_note => null, p_always => false, p_store_id => null)`, [id]));
  const add = (tx, name, qty, store, known) =>
    tx.query('select public.grocery_add_to_list($1, $2, $3, null, null, false, $4, $5)', [id, name, qty, store, known]);
  await as(db, PAU, (tx) => add(tx, 'Papel', null, null, false));   // "Sin supermercado", chosen
  await as(db, PAU, (tx) => add(tx, 'Pollo', '2', maxi, false));    // another one, chosen
  assert.deepEqual(await where(db, id), { arroz: 'Maxi Palí', Papel: null, Pollo: 'Maxi Palí' });
  // Its quantity still comes with the name; the usual list is as it was.
  assert.equal((await as(db, PAU, (tx) => one(tx, `select quantity from public.grocery_trip_list where trip_id = $1 and name = 'Papel'`, [id]))).quantity, '2');
  assert.deepEqual((await as(db, PAU, (tx) => rows(tx, `select name, store_name from public.grocery_list_items where name in ('Papel', 'Pollo') order by sort_order`))).map((r) => r.store_name),
    ['PriceSmart', 'PriceSmart']);
  await rejects(asAnon(db, (tx) => tx.query('select * from public.grocery_suggestions($1)', [id])), /permission denied/);
});
