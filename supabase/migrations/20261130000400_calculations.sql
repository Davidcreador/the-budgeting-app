-- Calculations. Totals are always derived here, never stored.
-- Views use security_invoker so the caller's RLS applies (PostgreSQL 15+).

-- ---------------------------------------------------------------------------
-- Per month: salary in colones and what would remain ("Quedarían").
-- Only salary-funded, non-deleted expenses count. Extra income never enters here.
-- subs_usd is shown for reference only and is not used in any total.
-- ---------------------------------------------------------------------------
create view public.month_summary with (security_invoker = true) as
select
  m.id                                            as month_id,
  m.label,
  m.period_start,
  m.salary_usd,
  m.exchange_rate,
  m.actual_rate,
  m.subs_usd,
  m.closed_at,
  round(m.salary_usd * m.exchange_rate)::bigint   as salary_crc_planned,
  round(m.salary_usd * m.actual_rate)::bigint     as salary_crc_actual,   -- null until actual_rate is set
  coalesce(e.total, 0)::bigint                    as total_expenses_salary,
  round(m.salary_usd * m.exchange_rate)::bigint - coalesce(e.total, 0)::bigint as remaining
from public.months m
left join (
  select month_id, sum(amount_crc) as total
  from public.expenses
  where deleted_at is null and funded_by = 'salary'
  group by month_id
) e on e.month_id = m.id;

-- ---------------------------------------------------------------------------
-- Per split (30th / 15th). Includes expenses of both funding sources;
-- total_planned_salary is the salary-only part, matching month_summary.
-- ---------------------------------------------------------------------------
create view public.pay_period_summary with (security_invoker = true) as
select
  pp.id         as pay_period_id,
  pp.month_id,
  pp.slot,
  pp.pay_date,
  pp.sort_order,
  coalesce(sum(e.amount_crc), 0)::bigint                                           as total_planned,
  coalesce(sum(e.amount_crc) filter (where e.funded_by = 'salary'), 0)::bigint     as total_planned_salary,
  coalesce(sum(coalesce(e.actual_amount_crc, e.amount_crc))
           filter (where e.paid_at is not null), 0)::bigint                        as total_paid,
  coalesce(sum(e.amount_crc) filter (where e.paid_at is null), 0)::bigint          as left_to_pay,
  count(e.id)                                                                      as expense_count,
  count(e.id) filter (where e.paid_at is not null)                                 as paid_count
from public.pay_periods pp
left join public.expenses e on e.pay_period_id = pp.id and e.deleted_at is null
group by pp.id;

-- ---------------------------------------------------------------------------
-- Running extra balance across months, ordered by period_start.
-- received: non-deleted extra_income of the month.
-- used: non-deleted expenses funded_by 'extra' (actual amount if known, else planned).
-- carried_in: sum of (received - used) of all earlier months.
-- Income is attributed by month_id, not by received_on.
-- ---------------------------------------------------------------------------
create view public.extra_balance with (security_invoker = true) as
with per_month as (
  select
    m.id as month_id,
    m.period_start,
    coalesce((select sum(x.amount_crc) from public.extra_income x
              where x.month_id = m.id and x.deleted_at is null), 0)::bigint as received,
    coalesce((select sum(coalesce(e.actual_amount_crc, e.amount_crc)) from public.expenses e
              where e.month_id = m.id and e.deleted_at is null and e.funded_by = 'extra'), 0)::bigint as used
  from public.months m
), running as (
  select
    pm.*,
    coalesce(sum(pm.received - pm.used) over (
      order by pm.period_start rows between unbounded preceding and 1 preceding), 0)::bigint as carried_in
  from per_month pm
)
select month_id, period_start, carried_in, received, used,
       carried_in + received - used as available
from running;

-- ---------------------------------------------------------------------------
-- Create a month, its two splits, and copy active base expenses (minus exclusions).
-- One function call = one transaction, so it is all-or-nothing.
-- SECURITY INVOKER: runs with the caller's privileges and RLS.
-- ---------------------------------------------------------------------------
create function public.create_month_from_base(
  p_label            text,
  p_period_start     date,
  p_salary_usd       numeric,
  p_exchange_rate    numeric,
  p_rate_date        date,
  p_pay_date_30      date,
  p_pay_date_15      date,
  p_exclude_base_ids uuid[] default '{}'
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_month_id uuid;
begin
  insert into public.months (label, period_start, salary_usd, exchange_rate, rate_date)
  values (p_label, p_period_start, p_salary_usd, p_exchange_rate, p_rate_date)
  returning id into v_month_id;

  -- The 30th split is paid first (end of the previous calendar month).
  insert into public.pay_periods (month_id, pay_date, slot, sort_order)
  values (v_month_id, p_pay_date_30, 30, 1),
         (v_month_id, p_pay_date_15, 15, 2);

  insert into public.expenses (pay_period_id, month_id, name, amount_crc, base_expense_id, note, sort_order)
  select pp.id, v_month_id, b.name, b.default_amount_crc, b.id, b.note, b.sort_order
  from public.base_expenses b
  join public.pay_periods pp on pp.month_id = v_month_id and pp.slot = b.period_slot
  where b.active
    and not (b.id = any (coalesce(p_exclude_base_ids, '{}')));

  return v_month_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Compare a month with the previous one (by period_start), on planned amounts of
-- non-deleted expenses. Rows are matched by base_expense_id, or by name + slot when
-- base_expense_id is null. Several rows with the same key are summed.
-- With no previous month, every expense is reported as 'added'.
-- ---------------------------------------------------------------------------
create function public.month_comparison(p_month_id uuid)
returns table (
  change              text,      -- 'added' | 'removed' | 'changed'
  base_expense_id     uuid,
  name                text,
  slot                smallint,
  previous_amount_crc bigint,
  current_amount_crc  bigint,
  difference_crc      bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with cur_month as (
    select id, period_start from public.months where id = p_month_id
  ), prev_month as (
    select m.id
    from public.months m, cur_month c
    where m.period_start < c.period_start
    order by m.period_start desc
    limit 1
  ), items as (
    select
      e.month_id,
      case when e.base_expense_id is not null then 'b:' || e.base_expense_id::text
           else 'n:' || lower(btrim(e.name)) || ':' || pp.slot::text end as key,
      e.base_expense_id, e.name, pp.slot, e.amount_crc, e.sort_order
    from public.expenses e
    join public.pay_periods pp on pp.id = e.pay_period_id
    where e.deleted_at is null
      and (e.month_id = p_month_id or e.month_id = (select id from prev_month))
  ), grouped as (
    select month_id, key,
           (array_agg(base_expense_id))[1]          as base_expense_id,
           (array_agg(name order by sort_order))[1] as name,
           (array_agg(slot))[1]                     as slot,
           sum(amount_crc)::bigint                  as amount
    from items
    group by month_id, key
  ), cur as (
    select * from grouped where month_id = p_month_id
  ), prev as (
    select * from grouped where month_id = (select id from prev_month)
  )
  select
    case when p.key is null then 'added' when c.key is null then 'removed' else 'changed' end,
    coalesce(c.base_expense_id, p.base_expense_id),
    coalesce(c.name, p.name),
    coalesce(c.slot, p.slot),
    p.amount,
    c.amount,
    coalesce(c.amount, 0) - coalesce(p.amount, 0)
  from cur c
  full join prev p on p.key = c.key
  where c.key is null or p.key is null or c.amount <> p.amount
  order by 4 desc, 3;
$$;

-- ---------------------------------------------------------------------------
-- Base expense changes apply to the current month and later ones, never past ones.
-- "Current month" = the month whose period_start is the first day of today's
-- calendar month in Costa Rica; p_from overrides it (used by tests and backfills).
-- Only open months, only non-deleted linked expenses. Name and planned amount are
-- updated; actual_amount_crc / paid_at are never touched. Returns rows changed.
-- ---------------------------------------------------------------------------
create function public.apply_base_expense_change(p_base_expense_id uuid, p_from date default null)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_from  date := coalesce(p_from, date_trunc('month', now() at time zone 'America/Costa_Rica')::date);
  v_count integer;
begin
  update public.expenses e
  set name = b.name,
      amount_crc = b.default_amount_crc
  from public.base_expenses b, public.months m
  where b.id = p_base_expense_id
    and e.base_expense_id = b.id
    and m.id = e.month_id
    and m.closed_at is null
    and m.period_start >= v_from
    and e.deleted_at is null
    and (e.name is distinct from b.name or e.amount_crc is distinct from b.default_amount_crc);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Trigger so the rule cannot be forgotten by a client: editing a base expense's
-- name or default amount propagates in the same transaction (and is audited).
create function public.tg_base_expense_propagate() returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform public.apply_base_expense_change(new.id);
  return null;
end;
$$;

create trigger t80_propagate
  after update of name, default_amount_crc on public.base_expenses
  for each row
  when (old.name is distinct from new.name or old.default_amount_crc is distinct from new.default_amount_crc)
  execute function public.tg_base_expense_propagate();

-- ---------------------------------------------------------------------------
-- Privileges.
-- ---------------------------------------------------------------------------
revoke all on public.month_summary, public.pay_period_summary, public.extra_balance
  from public, anon, authenticated;
grant select on public.month_summary, public.pay_period_summary, public.extra_balance
  to authenticated;

revoke execute on function
  public.create_month_from_base(text, date, numeric, numeric, date, date, date, uuid[]),
  public.month_comparison(uuid),
  public.apply_base_expense_change(uuid, date),
  public.tg_base_expense_propagate()
  from public, anon, authenticated;
grant execute on function
  public.create_month_from_base(text, date, numeric, numeric, date, date, date, uuid[]),
  public.month_comparison(uuid),
  public.apply_base_expense_change(uuid, date)
  to authenticated;
