import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  freshDb, closeAll, as, one, rows, createDecember, createMonth, payPeriodId, expenseId, baseId, DAVID,
} from './harness.mjs';

after(closeAll);

const summary = (tx, id) => one(tx, 'select * from public.month_summary where month_id = $1', [id]);

test('month_summary for the seeded December example', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const s = await as(db, DAVID, (tx) => summary(tx, id));
  assert.equal(s.salary_crc_planned, 1733100);      // 3975 * 436
  assert.equal(s.salary_crc_actual, null);
  // 30th: 420000+100000+48800+12000+54000+27000+130000+40000+30000 = 861800; 15th: 195000
  assert.equal(s.total_expenses_salary, 1056800);
  assert.equal(s.remaining, 676300);
  assert.equal(s.remaining_rate_source, 'planned');
  assert.equal(Number(s.remaining_rate), 436);
  assert.equal(s.salary_crc, 1733100);

  await as(db, DAVID, (tx) => tx.query(`update public.months set actual_rate = 440.5, subs_usd = 30 where id = $1`, [id]));
  const s2 = await as(db, DAVID, (tx) => summary(tx, id));
  assert.equal(s2.salary_crc_actual, 1750988);       // round(3975 * 440.5 = 1750987.5)
  assert.equal(s2.salary_crc_planned, 1733100);      // planned stays available
  // Once the real rate is known, remaining uses it (product decision, migration 20261201000100);
  // subs_usd is still ignored.
  assert.equal(s2.remaining_rate_source, 'actual');
  assert.equal(s2.salary_crc, 1750988);
  assert.equal(s2.remaining, 1750988 - 1056800);

  // soft-deleted expenses do not count
  const agua = await as(db, DAVID, (tx) => expenseId(tx, id, 'Agua'));
  await as(db, DAVID, (tx) => tx.query('update public.expenses set deleted_at = now() where id = $1', [agua]));
  assert.equal((await as(db, DAVID, (tx) => summary(tx, id))).remaining, 1750988 - 1056800 + 48800);
});

test('extra income and extra-funded expenses never affect remaining', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  const pp15 = await as(db, DAVID, (tx) => payPeriodId(tx, id, 15));
  await as(db, DAVID, async (tx) => {
    await tx.query(`insert into public.extra_income (month_id, name, amount_crc) values ($1, 'Venta', 500000)`, [id]);
    await tx.query(`insert into public.expenses (pay_period_id, name, amount_crc, funded_by) values ($1, 'Viaje', 100000, 'extra')`, [pp15]);
  });
  const s = await as(db, DAVID, (tx) => summary(tx, id));
  assert.equal(s.total_expenses_salary, 1056800);
  assert.equal(s.remaining, 676300);
});

test('pay_period_summary: planned, paid (actual when known) and left to pay', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, createDecember);
  await as(db, DAVID, async (tx) => {
    const hanna = await expenseId(tx, id, 'Hanna');
    const casa = await expenseId(tx, id, 'Casa');
    const agua = await expenseId(tx, id, 'Agua');
    await tx.query('update public.expenses set paid_at = now(), actual_amount_crc = 425000 where id = $1', [hanna]);
    await tx.query('update public.expenses set paid_at = now() where id = $1', [casa]);
    await tx.query('update public.expenses set deleted_at = now() where id = $1', [agua]);
  });
  const p = await as(db, DAVID, (tx) => rows(tx, 'select * from public.pay_period_summary where month_id = $1 order by sort_order', [id]));
  assert.equal(p[0].slot, 30);
  assert.equal(p[0].total_planned, 861800 - 48800);
  assert.equal(p[0].total_paid, 425000 + 100000);
  assert.equal(p[0].left_to_pay, 861800 - 48800 - 420000 - 100000);
  assert.equal(p[0].paid_count, 2);
  assert.equal(p[1].slot, 15);
  assert.equal(p[1].total_planned, 195000);
  assert.equal(p[1].total_paid, 0);
  assert.equal(p[1].left_to_pay, 195000);
  // planned amount is never overwritten by the actual one
  assert.equal((await one(db, `select amount_crc from public.expenses where name = 'Hanna'`)).amount_crc, 420000);
});

test('extra balance rolls across months', async () => {
  const db = await freshDb();
  const { nov, dec } = await as(db, DAVID, async (tx) => {
    // created out of order on purpose: ordering is by period_start
    const dec = await createDecember(tx);
    const nov = await createMonth(tx, 'Noviembre 2026', '2026-11-01');
    const novPP = await payPeriodId(tx, nov, 15);
    const decPP = await payPeriodId(tx, dec, 30);
    await tx.query(`insert into public.extra_income (month_id, name, amount_crc) values ($1, 'Aguinaldo', 200000)`, [nov]);
    await tx.query(`insert into public.extra_income (month_id, name, amount_crc, deleted_at) values ($1, 'Borrado', 999999, now())`, [nov]);
    // used = actual amount when known
    await tx.query(`insert into public.expenses (pay_period_id, name, amount_crc, actual_amount_crc, paid_at, funded_by)
                    values ($1, 'Llantas', 50000, 60000, now(), 'extra')`, [novPP]);
    await tx.query(`insert into public.extra_income (month_id, name, amount_crc) values ($1, 'Venta', 100000)`, [dec]);
    await tx.query(`insert into public.expenses (pay_period_id, name, amount_crc, funded_by) values ($1, 'Regalos', 30000, 'extra')`, [decPP]);
    return { nov, dec };
  });
  const b = await as(db, DAVID, (tx) => rows(tx, 'select * from public.extra_balance order by period_start'));
  assert.equal(b.length, 2);
  assert.deepEqual(
    { ...b[0], period_start: undefined },
    { month_id: nov, period_start: undefined, carried_in: 0, received: 200000, used: 60000, available: 140000 },
  );
  assert.deepEqual(
    { ...b[1], period_start: undefined },
    { month_id: dec, period_start: undefined, carried_in: 140000, received: 100000, used: 30000, available: 210000 },
  );
});

test('create_month_from_base copies active base expenses into the right split, minus exclusions', async () => {
  const db = await freshDb();
  const id = await as(db, DAVID, async (tx) => {
    await tx.query(`update public.base_expenses set active = false where name = 'Internet'`);
    const hanna = await baseId(tx, 'Hanna', 30);
    const feria15 = await baseId(tx, 'Feria', 15);
    return createMonth(tx, 'Diciembre 2026', '2026-12-01', { exclude: [hanna, feria15] });
  });
  const pps = await rows(db, 'select slot, pay_date, sort_order from public.pay_periods where month_id = $1 order by sort_order', [id]);
  assert.deepEqual(pps.map((p) => [p.slot, p.pay_date.toISOString().slice(0, 10)]), [[30, '2026-11-30'], [15, '2026-12-15']]);

  const exps = await rows(db, `
    select pp.slot, e.name, e.amount_crc, e.base_expense_id, b.period_slot, e.created_by, e.funded_by
    from public.expenses e join public.pay_periods pp on pp.id = e.pay_period_id
    left join public.base_expenses b on b.id = e.base_expense_id
    where e.month_id = $1`, [id]);
  assert.equal(exps.length, 9);   // 12 - Internet (inactive) - Hanna - Feria(15)
  assert.equal(exps.filter((e) => e.slot === 30).length, 7);
  assert.deepEqual(exps.filter((e) => e.slot === 15).map((e) => e.name).sort(), ['Carne', 'Comida']);
  assert.ok(exps.every((e) => e.slot === e.period_slot && e.base_expense_id && e.created_by === DAVID && e.funded_by === 'salary'));
  assert.ok(!exps.some((e) => ['Hanna', 'Internet'].includes(e.name)));
  assert.equal(exps.find((e) => e.slot === 15 && e.name === 'Carne').amount_crc, 40000);
});

test('create_month_from_base is atomic', async () => {
  const db = await freshDb();
  await as(db, DAVID, createDecember);
  // Second call for the same period_start fails on the unique constraint; nothing is left behind.
  await assert.rejects(as(db, DAVID, createDecember), /duplicate key/);
  assert.equal((await one(db, 'select count(*)::int n from public.months')).n, 1);
  assert.equal((await one(db, 'select count(*)::int n from public.pay_periods')).n, 2);
  assert.equal((await one(db, 'select count(*)::int n from public.expenses')).n, 12);
});

test('month_comparison reports added, removed and changed expenses vs the previous month', async () => {
  const db = await freshDb();
  const dec = await as(db, DAVID, async (tx) => {
    const internet = await baseId(tx, 'Internet', 30);
    const nov = await createMonth(tx, 'Noviembre 2026', '2026-11-01');
    const dec = await createMonth(tx, 'Diciembre 2026', '2026-12-01', { exclude: [internet] });
    await createMonth(tx, 'Enero 2027', '2027-01-01'); // a later month must not be used as "previous"
    const novPP15 = await payPeriodId(tx, nov, 15);
    const decPP15 = await payPeriodId(tx, dec, 15);
    await tx.query('update public.expenses set amount_crc = 52000 where id = $1', [await expenseId(tx, dec, 'Agua')]);
    // ad-hoc (no base) expenses are matched by name + slot
    await tx.query(`insert into public.expenses (pay_period_id, name, amount_crc) values
      ($1, 'Gas', 9000), ($1, 'Luz', 30000), ($1, 'Viejo', 5000)`, [novPP15]);
    await tx.query(`insert into public.expenses (pay_period_id, name, amount_crc) values
      ($1, 'Gas', 9000), ($1, 'luz ', 35000), ($1, 'Regalos', 20000)`, [decPP15]);
    // soft-deleted rows are ignored
    await tx.query(`update public.expenses set deleted_at = now() where id = $1`, [await expenseId(tx, dec, 'Casa')]);
    return dec;
  });
  const r = await as(db, DAVID, (tx) => rows(tx, 'select * from public.month_comparison($1) order by change, name', [dec]));
  const simple = r.map((x) => [x.change, x.name, x.slot, x.previous_amount_crc, x.current_amount_crc, x.difference_crc]);
  assert.deepEqual(simple, [
    ['added', 'Regalos', 15, null, 20000, 20000],
    ['changed', 'Agua', 30, 48800, 52000, 3200],
    ['changed', 'luz ', 15, 30000, 35000, 5000],
    ['removed', 'Casa', 30, 100000, null, -100000],
    ['removed', 'Internet', 30, 27000, null, -27000],
    ['removed', 'Viejo', 15, 5000, null, -5000],
  ]);
  assert.ok(r.find((x) => x.name === 'Agua').base_expense_id);
});

test('month_comparison with no previous month lists everything as added', async () => {
  const db = await freshDb();
  const dec = await as(db, DAVID, createDecember);
  const r = await as(db, DAVID, (tx) => rows(tx, 'select * from public.month_comparison($1)', [dec]));
  assert.equal(r.length, 12);
  assert.ok(r.every((x) => x.change === 'added'));
});
