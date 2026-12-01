-- "Editar mes" saves the month header and both pay dates in ONE transaction, so a refused
-- change (closed month, bad value) never leaves the month half-saved.
--
-- update_month_details(month, label, salary_usd, exchange_rate, rate_date, subs_usd,
--                      pay_date_30, pay_date_15)
--   security invoker: RLS, privileges, the closed-month guards and the audit trigger all apply.
--   Only rows whose values actually change are updated, so history records just the real
--   changes (the audit trigger already skips no-op updates; this also avoids touching a
--   closed month's pay periods when nothing changed there).

create function public.update_month_details(
  p_month_id      uuid,
  p_label         text,
  p_salary_usd    numeric,
  p_exchange_rate numeric,
  p_rate_date     date,
  p_subs_usd      numeric,
  p_pay_date_30   date,
  p_pay_date_15   date
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not exists (select 1 from public.months where id = p_month_id) then
    raise exception 'month % not found', p_month_id using errcode = 'no_data_found';
  end if;

  update public.months
     set label = btrim(p_label),
         salary_usd = p_salary_usd,
         exchange_rate = p_exchange_rate,
         rate_date = p_rate_date,
         subs_usd = p_subs_usd
   where id = p_month_id
     and (label, salary_usd, exchange_rate, rate_date, subs_usd)
         is distinct from (btrim(p_label), p_salary_usd, p_exchange_rate, p_rate_date, p_subs_usd);

  update public.pay_periods
     set pay_date = case slot when 30 then p_pay_date_30 else p_pay_date_15 end
   where month_id = p_month_id
     and pay_date is distinct from (case slot when 30 then p_pay_date_30 else p_pay_date_15 end);
end;
$$;

revoke execute on function public.update_month_details(uuid, text, numeric, numeric, date, numeric, date, date)
  from public, anon, authenticated;
grant execute on function public.update_month_details(uuid, text, numeric, numeric, date, numeric, date, date)
  to authenticated;
