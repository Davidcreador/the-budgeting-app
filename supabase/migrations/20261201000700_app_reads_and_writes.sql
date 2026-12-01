-- Reads and writes the app needs that are better done in SQL than in the client.
--
-- salary_crc(usd, rate): the one rounding rule for salary in colones, used by
--   month_summary's numbers and by the "Nuevo mes" preview (so the preview cannot
--   disagree with what the month will show).
-- month_expenses (view): a month's expenses with their split's slot and pay date and
--   previous_amount_crc = the planned amount before the latest change of amount_crc
--   (what the UI shows crossed out next to the current amount), null if never changed.
-- add_expense(...): adds an expense and, with p_repeat ("Repetir cada mes"), creates the
--   base expense and links the expense to it, in one transaction.

create function public.salary_crc(p_salary_usd numeric, p_rate numeric) returns bigint
language sql
immutable
set search_path = ''
as $$
  select round(p_salary_usd * p_rate)::bigint;
$$;

create view public.month_expenses with (security_invoker = true) as
select
  e.id,
  e.month_id,
  e.pay_period_id,
  pp.slot,
  pp.pay_date,
  e.name,
  e.amount_crc,
  e.actual_amount_crc,
  e.paid_at,
  e.funded_by,
  e.base_expense_id,
  e.base_synced,
  e.note,
  e.sort_order,
  e.deleted_at,
  e.created_by,
  e.created_at,
  e.updated_at,
  (
    select (c.before ->> 'amount_crc')::bigint
    from public.changes c
    where c.table_name = 'expenses'
      and c.row_id = e.id
      and c.action = 'updated'
      and (c.before -> 'amount_crc') is distinct from (c.after -> 'amount_crc')
    order by c.id desc
    limit 1
  ) as previous_amount_crc
from public.expenses e
join public.pay_periods pp on pp.id = e.pay_period_id;

create function public.add_expense(
  p_pay_period_id uuid,
  p_name          text,
  p_amount_crc    bigint,
  p_funded_by     text default 'salary',
  p_note          text default null,
  p_repeat        boolean default false
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_base_id uuid;
  v_slot    smallint;
  v_id      uuid;
begin
  if p_repeat then
    select slot into v_slot from public.pay_periods where id = p_pay_period_id;
    if not found then
      raise exception 'pay period % not found', p_pay_period_id using errcode = 'no_data_found';
    end if;
    insert into public.base_expenses (name, default_amount_crc, period_slot, note, sort_order)
    values (btrim(p_name), p_amount_crc, v_slot, p_note,
            coalesce((select max(sort_order) + 1 from public.base_expenses where period_slot = v_slot), 1))
    returning id into v_base_id;
  end if;

  insert into public.expenses (pay_period_id, name, amount_crc, funded_by, note, base_expense_id, sort_order)
  values (p_pay_period_id, btrim(p_name), p_amount_crc, coalesce(p_funded_by, 'salary'), p_note, v_base_id,
          coalesce((select max(sort_order) + 1 from public.expenses where pay_period_id = p_pay_period_id), 1))
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on public.month_expenses from public, anon, authenticated;
grant select on public.month_expenses to authenticated;
revoke execute on function public.salary_crc(numeric, numeric),
  public.add_expense(uuid, text, bigint, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.salary_crc(numeric, numeric),
  public.add_expense(uuid, text, bigint, text, text, boolean)
  to authenticated;
