-- "Editar mes" can also correct WHICH month it is (period_start), not only its name.
--
-- Until now a month created as the wrong one could be renamed but not moved: the name said
-- December, period_start still said January, and the real January was refused as a duplicate.
--
-- update_month_details gains p_period_start, last and optional: null leaves the month as it is,
-- which is what the previous version of the app gets (it calls by name, without it). Any day of
-- the month is accepted; the first one is stored. Two budgets for one month stay impossible
-- (unique period_start), and nothing of the call is kept when that refuses it.
--
-- Replaced, not overloaded: with two versions a call without p_period_start would be ambiguous.

drop function if exists public.update_month_details(uuid, text, numeric, numeric, date, numeric, date, date);

create or replace function public.update_month_details(
  p_month_id      uuid,
  p_label         text,
  p_salary_usd    numeric,
  p_exchange_rate numeric,
  p_rate_date     date,
  p_subs_usd      numeric,
  p_pay_date_30   date,
  p_pay_date_15   date,
  p_period_start  date default null
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_period date := date_trunc('month', p_period_start::timestamp)::date;
begin
  if not exists (select 1 from public.months where id = p_month_id) then
    raise exception 'month % not found', p_month_id using errcode = 'no_data_found';
  end if;

  update public.months
     set label = btrim(p_label),
         period_start = coalesce(v_period, period_start),
         salary_usd = p_salary_usd,
         exchange_rate = p_exchange_rate,
         rate_date = p_rate_date,
         subs_usd = p_subs_usd
   where id = p_month_id
     and (label, period_start, salary_usd, exchange_rate, rate_date, subs_usd)
         is distinct from
         (btrim(p_label), coalesce(v_period, period_start), p_salary_usd, p_exchange_rate, p_rate_date, p_subs_usd);

  update public.pay_periods
     set pay_date = case slot when 30 then p_pay_date_30 else p_pay_date_15 end
   where month_id = p_month_id
     and pay_date is distinct from (case slot when 30 then p_pay_date_30 else p_pay_date_15 end);
end;
$$;

revoke execute on function public.update_month_details(uuid, text, numeric, numeric, date, numeric, date, date, date)
  from public, anon, authenticated;
grant execute on function public.update_month_details(uuid, text, numeric, numeric, date, numeric, date, date, date)
  to authenticated;
