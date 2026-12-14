-- "Súper": the finished shopping trips, to look back at ("Compras anteriores").
--
-- A finished trip already keeps everything (its lines with who ticked them, what was paid, the
-- expense it was noted on, its notes); nothing showed it. grocery_trip_history is one row per
-- finished trip with its totals, who finished it and the expense it was noted on. The lines of
-- a past trip are read from grocery_trip_list, like the open trip's.
create view public.grocery_trip_history with (security_invoker = true) as
select
  t.id                                                                              as trip_id,
  t.created_at                                                                      as started_at,
  t.finished_at,
  p.name                                                                            as finished_by_name,
  t.paid_crc,
  t.expense_id,
  e.name                                                                            as expense_name,
  m.label                                                                           as month_label,
  (select count(*) from public.grocery_trip_items i
    where i.trip_id = t.id and i.removed_at is null)                                as item_count,
  (select count(*) from public.grocery_trip_items i
    where i.trip_id = t.id and i.removed_at is null and i.checked_at is not null)   as checked_count,
  (select coalesce(sum(i.price_crc), 0)::bigint from public.grocery_trip_items i
    where i.trip_id = t.id and i.removed_at is null)                                as total_estimated,
  (select coalesce(sum(i.price_crc), 0)::bigint from public.grocery_trip_items i
    where i.trip_id = t.id and i.removed_at is null and i.checked_at is not null)   as in_cart
from public.grocery_trips t
left join public.profiles p on p.id = t.finished_by
left join public.expenses e on e.id = t.expense_id
left join public.months m on m.id = e.month_id
where t.finished_at is not null;

revoke all on public.grocery_trip_history from public, anon, authenticated;
grant select on public.grocery_trip_history to authenticated;
