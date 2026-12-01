-- "Quedarían" switches to the real exchange rate once it is known.
--
-- remaining = round(salary_usd * coalesce(actual_rate, exchange_rate)) - salary-funded expenses.
-- salary_crc_planned and salary_crc_actual stay as they were. New columns (appended,
-- as CREATE OR REPLACE VIEW requires):
--   remaining_rate_source  'actual' when actual_rate is set, else 'planned'
--   remaining_rate         the rate remaining used
--   salary_crc             the salary in colones remaining used

create or replace view public.month_summary with (security_invoker = true) as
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
  round(m.salary_usd * coalesce(m.actual_rate, m.exchange_rate))::bigint
    - coalesce(e.total, 0)::bigint                as remaining,
  case when m.actual_rate is not null then 'actual' else 'planned' end as remaining_rate_source,
  coalesce(m.actual_rate, m.exchange_rate)        as remaining_rate,
  round(m.salary_usd * coalesce(m.actual_rate, m.exchange_rate))::bigint as salary_crc
from public.months m
left join (
  select month_id, sum(amount_crc) as total
  from public.expenses
  where deleted_at is null and funded_by = 'salary'
  group by month_id
) e on e.month_id = m.id;

-- CREATE OR REPLACE keeps existing privileges; restated for clarity.
revoke all on public.month_summary from public, anon, authenticated;
grant select on public.month_summary to authenticated;
