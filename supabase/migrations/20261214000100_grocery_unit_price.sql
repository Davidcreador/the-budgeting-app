-- "Súper": the price of one unit, and the line's price worked out from it.
--
-- Until now a product had one price, for the whole line: to buy 4 of something the person had
-- to multiply by hand. Now a product has `unit_price_crc` (what one costs) and the line's
-- `price_crc` is derived here: units x unit price. Every total (grocery_trip_summary,
-- grocery_list_summary) keeps summing `price_crc`, so nothing else changes.
--
-- * grocery_quantity_units(quantity): how many units a quantity means. The quantity stays free
--   text. When it is just a number ("4", "1,5") that is the number of units; anything else
--   ("3l", "2 kg", "cartón de 30", nothing) describes one thing to buy: 1 unit.
-- * tg_grocery_line_price (t10_price, on both tables): sets price_crc = round(units x unit
--   price). A write that only gives the line's price (the previous version of the app, or SQL
--   by hand) is still accepted: the line keeps that price and the unit price is worked back.
--   A write that touches neither the quantity nor a price (a tick) leaves the price alone, so
--   a line kept from before (1.300 for 3) does not drift to 1.299.
-- * Data: the prices already there are for the whole line and stay as they are; their unit
--   price is worked back (price / units, rounded). Finished trips are history and are left
--   alone (their lines keep their price, with no unit price).
-- * grocery_trip_list gains unit_price_crc at the end; grocery_current_trip copies it;
--   grocery_add_to_trip gains p_unit_price_crc (the old 5-argument function is dropped so a
--   call without it has exactly one match).

create function public.grocery_quantity_units(p_quantity text) returns numeric
language sql
immutable
set search_path = ''
as $$
  select case
    when btrim(coalesce(p_quantity, '')) ~ '^\d{1,6}([.,]\d{1,3})?$'
      then replace(btrim(p_quantity), ',', '.')::numeric
    else 1
  end
$$;

revoke execute on function public.grocery_quantity_units(text) from public, anon;
grant execute on function public.grocery_quantity_units(text) to authenticated;

alter table public.grocery_items      add column unit_price_crc bigint check (unit_price_crc >= 0);
alter table public.grocery_trip_items add column unit_price_crc bigint check (unit_price_crc >= 0);

-- Existing prices are for the whole line: keep them, work the unit price back.
update public.grocery_items
set unit_price_crc = case when public.grocery_quantity_units(quantity) = 0 then price_crc
                          else round(price_crc / public.grocery_quantity_units(quantity))::bigint end
where price_crc is not null;

update public.grocery_trip_items i
set unit_price_crc = case when public.grocery_quantity_units(i.quantity) = 0 then i.price_crc
                          else round(i.price_crc / public.grocery_quantity_units(i.quantity))::bigint end
from public.grocery_trips t
where t.id = i.trip_id and t.finished_at is null and i.price_crc is not null;

create function public.tg_grocery_line_price() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_units numeric := public.grocery_quantity_units(new.quantity);
  v_line_only boolean;
begin
  -- Only the line's price was given: keep it, work the unit price back.
  if tg_op = 'INSERT' then
    v_line_only := new.unit_price_crc is null and new.price_crc is not null;
  else
    v_line_only := new.price_crc is distinct from old.price_crc
                   and new.unit_price_crc is not distinct from old.unit_price_crc;
  end if;
  if v_line_only then
    new.unit_price_crc := case when v_units = 0 then new.price_crc
                               else round(new.price_crc / v_units)::bigint end;
  elsif tg_op = 'INSERT' and new.price_crc is not null then
    null;   -- both given: a copy (the trip takes the usual list's lines as they are)
  elsif tg_op = 'INSERT'
        or new.unit_price_crc is distinct from old.unit_price_crc
        or new.quantity is distinct from old.quantity then
    -- No unit price, no price. A write that touches neither (a tick) leaves the price alone.
    new.price_crc := round(new.unit_price_crc * v_units)::bigint;
  end if;
  return new;
end;
$$;

create trigger t10_price before insert or update on public.grocery_items
  for each row execute function public.tg_grocery_line_price();
create trigger t10_price before insert or update on public.grocery_trip_items
  for each row execute function public.tg_grocery_line_price();

create or replace view public.grocery_trip_list with (security_invoker = true) as
select i.id, i.trip_id, i.item_id, i.name, i.quantity, i.price_crc, i.checked_at, i.checked_by,
       p.name as checked_by_name, i.sort_order, i.created_at, i.note, i.unit_price_crc
from public.grocery_trip_items i
left join public.profiles p on p.id = i.checked_by
where i.removed_at is null;

revoke all on public.grocery_trip_list from public, anon, authenticated;
grant select on public.grocery_trip_list to authenticated;

-- The same function, now copying each product's unit price into the trip.
create or replace function public.grocery_current_trip() returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_trip uuid;
begin
  select id into v_trip from public.grocery_trips where finished_at is null;
  if not found then
    begin
      insert into public.grocery_trips default values returning id into v_trip;
    exception when unique_violation then        -- the other person started it at the same moment
      select id into v_trip from public.grocery_trips where finished_at is null;
      return v_trip;
    end;
  end if;
  -- A trip that never had a line takes the usual list as it is now.
  if exists (select 1 from public.grocery_trip_items where trip_id = v_trip) then
    return v_trip;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, sort_order)
  select v_trip, g.id, g.name, g.quantity, g.unit_price_crc, g.price_crc, g.note, g.sort_order
  from public.grocery_items g
  where g.active;
  return v_trip;
end;
$$;

drop function public.grocery_add_to_trip(text, text, bigint, boolean, text);

-- p_unit_price_crc: what one unit costs (the line's price is derived). p_price_crc stays for
-- callers that only know the line's price.
create function public.grocery_add_to_trip(
  p_name           text,
  p_quantity       text default null,
  p_price_crc      bigint default null,
  p_always         boolean default false,
  p_note           text default null,
  p_unit_price_crc bigint default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_trip uuid := public.grocery_current_trip();
  v_item uuid;
  v_id   uuid;
  v_qty  text := nullif(btrim(coalesce(p_quantity, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  -- With a unit price the line's price is derived; without one the line's price is kept.
  v_line bigint := case when p_unit_price_crc is null then p_price_crc end;
begin
  if p_always then
    insert into public.grocery_items (name, quantity, unit_price_crc, price_crc, note, sort_order)
    values (btrim(p_name), v_qty, p_unit_price_crc, v_line, v_note,
            coalesce((select max(sort_order) + 1 from public.grocery_items), 1))
    returning id into v_item;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, sort_order)
  values (v_trip, v_item, btrim(p_name), v_qty, p_unit_price_crc, v_line, v_note,
          coalesce((select max(sort_order) + 1 from public.grocery_trip_items where trip_id = v_trip), 1))
  returning id into v_id;
  return v_id;
end;
$$;

revoke execute on function public.grocery_add_to_trip(text, text, bigint, boolean, text, bigint) from public, anon, authenticated;
grant execute on function public.grocery_add_to_trip(text, text, bigint, boolean, text, bigint) to authenticated;
