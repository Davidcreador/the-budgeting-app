import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb, closeAll, as, asAnon, one, rows, rejects, createDecember, DAVID, PAU } from './harness.mjs';

after(closeAll);

const CALL = `select public.update_month_details($1, $2, $3, $4, $5, $6, $7, $8)`;

test('update_month_details saves the header and both pay dates in one go, recording only real changes', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const before = (await one(db, 'select max(id)::int n from public.changes')).n;

  await as(db, PAU, (tx) =>
    tx.query(CALL, [id, ' Diciembre 26 ', 4000, 440.5, '2026-11-29', 150, '2026-11-28', '2026-12-15']));

  const m = await one(db, 'select label, salary_usd::float8 s, exchange_rate::float8 r, rate_date::text d, subs_usd::float8 subs from public.months where id = $1', [id]);
  assert.deepEqual(m, { label: 'Diciembre 26', s: 4000, r: 440.5, d: '2026-11-29', subs: 150 });
  const dates = await rows(db, 'select slot, pay_date::text d from public.pay_periods where month_id = $1 order by slot desc', [id]);
  assert.deepEqual(dates, [{ slot: 30, d: '2026-11-28' }, { slot: 15, d: '2026-12-15' }]);

  // One change for the month, one for the 30 split (the 15 split did not change), both by Pau.
  const changes = await rows(db, 'select table_name, action, changed_by from public.changes where id > $1 order by id', [before]);
  assert.deepEqual(changes, [
    { table_name: 'months', action: 'updated', changed_by: PAU },
    { table_name: 'pay_periods', action: 'updated', changed_by: PAU },
  ]);
  const summary = await one(db, 'select salary_crc::float8 v from public.month_summary where month_id = $1', [id]);
  assert.equal(summary.v, Math.round(4000 * 440.5));

  // Same values again: nothing recorded.
  const n = (await one(db, 'select count(*)::int n from public.changes')).n;
  await as(db, PAU, (tx) =>
    tx.query(CALL, [id, 'Diciembre 26', 4000, 440.5, '2026-11-29', 150, '2026-11-28', '2026-12-15']));
  assert.equal((await one(db, 'select count(*)::int n from public.changes')).n, n);
});

test('update_month_details is atomic and respects closed months, RLS and privileges', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);

  // A bad value in the month row: the pay date change in the same call is not kept.
  await rejects(
    as(db, DAVID, (tx) => tx.query(CALL, [id, 'Diciembre 2026', 3975, -1, null, null, '2026-11-27', '2026-12-15'])),
    /check/,
  );
  assert.equal((await one(db, `select pay_date::text d from public.pay_periods where month_id = $1 and slot = 30`, [id])).d, '2026-11-30');

  // Closed month: refused.
  await as(db, DAVID, (tx) => tx.query('update public.months set closed_at = now() where id = $1', [id]));
  await rejects(
    as(db, DAVID, (tx) => tx.query(CALL, [id, 'Diciembre 2026', 4000, 436, null, null, '2026-11-30', '2026-12-15'])),
    /is closed/,
  );
  await rejects(
    as(db, DAVID, (tx) => tx.query(CALL, [id, 'Diciembre 2026', 3975, 436, '2026-11-30', null, '2026-11-29', '2026-12-15'])),
    /is closed/,
  );

  // Unknown month, anon.
  await rejects(
    as(db, DAVID, (tx) => tx.query(CALL, ['00000000-0000-4000-8000-000000000000', 'x', 1, 1, null, null, '2026-11-30', '2026-12-15'])),
    /not found/,
  );
  await rejects(asAnon(db, (tx) => tx.query(CALL, [id, 'x', 1, 1, null, null, '2026-11-30', '2026-12-15'])), /permission denied/);
});

const MOVE = `select public.update_month_details($1, $2, 3975, 436, '2026-11-30', null, '2026-12-01', '2026-12-15', $3)`;

test('update_month_details corrects which month it is: recorded, undoable, and never two budgets for one month', async () => {
  const db = await freshDb();
  const create = (label, start) => as(db, PAU, async (tx) => (await one(tx,
    `select public.create_month_from_base($1, $2, 3975, 436, '2026-11-30', '2026-12-01', '2026-12-15') id`, [label, start])).id);
  const month = (id) => one(db, 'select label, period_start::text p from public.months where id = $1', [id]);

  // What happened: created as January, renamed December. January could then not be created.
  const id = await create('Enero 2027', '2027-01-01');
  await as(db, PAU, (tx) => tx.query(CALL, [id, 'Diciembre 2026', 3975, 436, '2026-11-30', null, '2026-12-01', '2026-12-15']));
  assert.deepEqual(await month(id), { label: 'Diciembre 2026', p: '2027-01-01' }, 'without a month (the previous app) it stays');
  await rejects(create('Enero 2027', '2027-01-01'), /duplicate key/);

  const totals = () => one(db, 'select count(*)::int n, sum(amount_crc)::float8 s from public.expenses where month_id = $1', [id]);
  const before = await totals();
  await as(db, DAVID, (tx) => tx.query(MOVE, [id, 'Diciembre 2026', '2026-12-20']));   // any day of the month
  assert.deepEqual(await month(id), { label: 'Diciembre 2026', p: '2026-12-01' });
  assert.deepEqual(await totals(), before);
  const change = await one(db, `select id::int, changed_by_name who, fields from public.change_history where table_name = 'months' order by id desc limit 1`);
  assert.equal(change.who, 'David');
  assert.deepEqual(change.fields, [{ field: 'period_start', before: '2027-01-01', after: '2026-12-01' }]);

  // January can be created now; moving December onto it is refused whole, and so is undoing.
  const january = await create('Enero 2027', '2027-01-01');
  await rejects(as(db, DAVID, (tx) => tx.query(MOVE, [id, 'Otro nombre', '2027-01-01'])), /duplicate key/);
  await rejects(as(db, DAVID, (tx) => tx.query('select public.undo_change($1)', [change.id])), /duplicate key/);
  assert.deepEqual(await month(id), { label: 'Diciembre 2026', p: '2026-12-01' });
  assert.equal((await month(january)).p, '2027-01-01');

  // A closed month does not move.
  await as(db, DAVID, (tx) => tx.query('update public.months set closed_at = now() where id = $1', [id]));
  await rejects(as(db, DAVID, (tx) => tx.query(MOVE, [id, 'Diciembre 2026', '2026-10-01'])), /is closed/);
});
