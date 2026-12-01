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
