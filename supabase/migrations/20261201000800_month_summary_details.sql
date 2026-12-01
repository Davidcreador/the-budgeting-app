-- month_summary also carries the month's own columns the "Mes" screen shows, so one
-- select (PostgREST or SQL) reads the whole header: rate dates, note, who closed it.
-- Columns are appended (CREATE OR REPLACE VIEW keeps the existing ones in place).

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
  public.salary_crc(m.salary_usd, m.exchange_rate) as salary_crc_planned,
  public.salary_crc(m.salary_usd, m.actual_rate)   as salary_crc_actual,   -- null until actual_rate is set
  coalesce(e.total, 0)::bigint                    as total_expenses_salary,
  public.salary_crc(m.salary_usd, coalesce(m.actual_rate, m.exchange_rate))
    - coalesce(e.total, 0)::bigint                as remaining,
  case when m.actual_rate is not null then 'actual' else 'planned' end as remaining_rate_source,
  coalesce(m.actual_rate, m.exchange_rate)        as remaining_rate,
  public.salary_crc(m.salary_usd, coalesce(m.actual_rate, m.exchange_rate)) as salary_crc,
  m.rate_date,
  m.actual_rate_date,
  m.note,
  m.closed_by,
  p.name                                          as closed_by_name
from public.months m
left join (
  select month_id, sum(amount_crc) as total
  from public.expenses
  where deleted_at is null and funded_by = 'salary'
  group by month_id
) e on e.month_id = m.id
left join public.profiles p on p.id = m.closed_by;

revoke all on public.month_summary from public, anon, authenticated;
grant select on public.month_summary to authenticated;
