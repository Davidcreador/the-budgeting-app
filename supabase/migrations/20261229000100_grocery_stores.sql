-- "Súper": the supermarket each product is bought at.
--
-- A product of the usual list is bought at one supermarket (PriceSmart, Maxi Palí, Más x
-- Menos) until someone changes it, or at none ("Sin supermercado"). A new list copies the
-- supermarket with each line, so the checklist shows where every product goes and the
-- estimate can be split per supermarket.
--
-- * grocery_stores: the supermarkets. `color` is a key of the app's palette, not a colour
--   value. Never deleted (active false hides one from the form; old trips keep it).
-- * grocery_items.store_id / grocery_trip_items.store_id: nullable. A line of a list keeps
--   its own supermarket, so a finished list remembers where things were bought even if the
--   usual list changes afterwards.
-- * tg_grocery_item_store_follow: changing a product's supermarket on the usual list also
--   changes its line on every open list, unless that line was given another supermarket on
--   that list. (Everything else on the usual list still leaves the lists alone.)
-- * grocery_list_items: the usual list with each product's supermarket (name, colour).
-- * grocery_trip_list gains store_id, store_name, store_color at the end.
-- * grocery_list_by_store (the usual list) / grocery_trip_by_store (each list): the estimate
--   per supermarket, one row per supermarket that has lines plus one with store_id null for
--   the lines without one. Their sums equal the usual_total of grocery_lists_summary and the
--   totals of grocery_lists.
-- * grocery_create_list copies the supermarket with each line (from the usual list, or from the
--   list that is copied); grocery_add_to_list gains p_store_id (the 6-argument function is
--   dropped so a call has exactly one match) and, for a product added by name only, uses the
--   supermarket it is known by (grocery_known_products gains store_id at the end).
-- * grocery_current_trip (what the previous app calls) copies it too.

create table public.grocery_stores (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (btrim(name) <> ''),
  color      text not null check (color in ('blue', 'amber', 'rose', 'green', 'violet')),
  active     boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index grocery_stores_name_key on public.grocery_stores (lower(btrim(name)));

create trigger t40_stamp before insert or update on public.grocery_stores
  for each row execute function public.tg_stamp();

insert into public.grocery_stores (name, color, sort_order) values
  ('PriceSmart',  'blue',  1),
  ('Maxi Palí',   'amber', 2),
  ('Más x Menos', 'rose',  3);

alter table public.grocery_items      add column store_id uuid references public.grocery_stores (id) on delete restrict;
alter table public.grocery_trip_items add column store_id uuid references public.grocery_stores (id) on delete restrict;

create index grocery_items_store_idx      on public.grocery_items (store_id);
create index grocery_trip_items_store_idx on public.grocery_trip_items (store_id);

-- The usual list's supermarket reaches the open lists (lines not overridden there).
create function public.tg_grocery_item_store_follow() returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.grocery_trip_items i
     set store_id = new.store_id
    from public.grocery_trips t
   where t.id = i.trip_id and t.finished_at is null and t.deleted_at is null
     and i.item_id = new.id and i.removed_at is null
     and i.store_id is not distinct from old.store_id;
  return null;
end;
$$;

create trigger t50_store_follow after update of store_id on public.grocery_items
  for each row when (new.store_id is distinct from old.store_id)
  execute function public.tg_grocery_item_store_follow();

-- ---------------------------------------------------------------------------
-- Reads.
-- ---------------------------------------------------------------------------
create view public.grocery_list_items with (security_invoker = true) as
select g.id, g.name, g.quantity, g.unit_price_crc, g.price_crc, g.note, g.active, g.sort_order, g.created_at,
       g.store_id, s.name as store_name, s.color as store_color
from public.grocery_items g
left join public.grocery_stores s on s.id = g.store_id;

create or replace view public.grocery_trip_list with (security_invoker = true) as
select i.id, i.trip_id, i.item_id, i.name, i.quantity, i.price_crc, i.checked_at, i.checked_by,
       p.name as checked_by_name, i.sort_order, i.created_at, i.note, i.unit_price_crc,
       i.store_id, s.name as store_name, s.color as store_color
from public.grocery_trip_items i
left join public.profiles p on p.id = i.checked_by
left join public.grocery_stores s on s.id = i.store_id
where i.removed_at is null;

create view public.grocery_list_by_store with (security_invoker = true) as
select s.id                                    as store_id,
       s.name                                  as store_name,
       s.color                                 as store_color,
       coalesce(s.sort_order, 2147483647)      as sort_order,
       count(*)                                as item_count,
       coalesce(sum(g.price_crc), 0)::bigint   as total_estimated
from public.grocery_items g
left join public.grocery_stores s on s.id = g.store_id
where g.active
group by s.id;

create view public.grocery_trip_by_store with (security_invoker = true) as
select i.trip_id,
       s.id                                                                           as store_id,
       s.name                                                                         as store_name,
       s.color                                                                        as store_color,
       coalesce(s.sort_order, 2147483647)                                             as sort_order,
       count(*)                                                                       as item_count,
       count(*) filter (where i.checked_at is not null)                               as checked_count,
       coalesce(sum(i.price_crc), 0)::bigint                                          as total_estimated,
       coalesce(sum(i.price_crc) filter (where i.checked_at is not null), 0)::bigint  as in_cart,
       coalesce(sum(i.price_crc) filter (where i.checked_at is null), 0)::bigint      as left_to_buy
from public.grocery_trip_items i
left join public.grocery_stores s on s.id = i.store_id
where i.removed_at is null
group by i.trip_id, s.id;

-- ---------------------------------------------------------------------------
-- Operations.
-- ---------------------------------------------------------------------------

-- What is known of a product now includes where it is bought.
create or replace view public.grocery_known_products with (security_invoker = true) as
select distinct on (k.key) k.key, k.item_id, k.name, k.quantity, k.unit_price_crc, k.note,
       k.item_id is not null as is_usual,
       count(*) over (partition by k.key) as times,
       k.store_id
from (
  select public.grocery_key(g.name) as key, g.id as item_id, g.name, g.quantity, g.unit_price_crc, g.note, g.created_at as at, g.store_id
  from public.grocery_items g
  where g.active
  union all
  select public.grocery_key(i.name), null, i.name, i.quantity,
         coalesce(i.unit_price_crc, case when public.grocery_quantity_units(i.quantity) = 0 then i.price_crc
           else round(i.price_crc / public.grocery_quantity_units(i.quantity))::bigint end),
         i.note, i.created_at, i.store_id
  from public.grocery_trip_items i
  join public.grocery_trips t on t.id = i.trip_id
  where i.removed_at is null and t.deleted_at is null
) k
order by k.key, (k.item_id is not null) desc, k.at desc;

-- The same function, now copying each line's supermarket.
create or replace function public.grocery_create_list(
  p_name          text default null,
  p_pay_period_id uuid default null,
  p_from          text default 'empty',
  p_copy_of       uuid default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if (p_from = 'copy') is distinct from (p_copy_of is not null) then
    raise exception 'a copy needs the list to copy, and only a copy' using errcode = 'invalid_parameter_value';
  end if;
  insert into public.grocery_trips (name, pay_period_id, started_from)
  values (p_name, p_pay_period_id, p_from) returning id into v_id;
  if p_from = 'usual' then
    insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, store_id, sort_order)
    select v_id, g.id, g.name, g.quantity, g.unit_price_crc, g.price_crc, g.note, g.store_id, g.sort_order
    from public.grocery_items g where g.active;
  elsif p_from = 'copy' then
    perform 1 from public.grocery_trips where id = p_copy_of and deleted_at is null;
    if not found then
      raise exception 'shopping list % not found', p_copy_of using errcode = 'no_data_found';
    end if;
    insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, store_id, sort_order)
    select v_id, i.item_id, i.name, i.quantity, i.unit_price_crc, i.price_crc, i.note, i.store_id, i.sort_order
    from public.grocery_trip_items i where i.trip_id = p_copy_of and i.removed_at is null;
  end if;
  return v_id;
end;
$$;

drop function public.grocery_add_to_list(uuid, text, text, bigint, text, boolean);

-- p_store_id: the supermarket. With only a name, the one the product is known by is used, like
-- its quantity, price and note.
create function public.grocery_add_to_list(
  p_list_id        uuid,
  p_name           text,
  p_quantity       text default null,
  p_unit_price_crc bigint default null,
  p_note           text default null,
  p_always         boolean default false,
  p_store_id       uuid default null
) returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_key   text := public.grocery_key(p_name);
  v_qty   text := nullif(btrim(coalesce(p_quantity, '')), '');
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_price bigint := p_unit_price_crc;
  v_store uuid := p_store_id;
  v_known public.grocery_known_products;
  v_item  uuid;
  v_id    uuid;
begin
  perform 1 from public.grocery_trips where id = p_list_id for update;   -- two phones adding the same product
  if not found then
    raise exception 'shopping list % not found', p_list_id using errcode = 'no_data_found';
  end if;
  if exists (select 1 from public.grocery_trip_items i
             where i.trip_id = p_list_id and i.removed_at is null and public.grocery_key(i.name) = v_key) then
    raise exception 'product already on this list' using errcode = 'check_violation';
  end if;
  select * into v_known from public.grocery_known_products k where k.key = v_key;
  if found then
    v_item := v_known.item_id;
    if v_qty is null and v_price is null and v_note is null and v_store is null then
      v_qty := v_known.quantity;
      v_price := v_known.unit_price_crc;
      v_note := v_known.note;
      v_store := v_known.store_id;
    end if;
  end if;
  if p_always and v_item is null then
    insert into public.grocery_items (name, quantity, unit_price_crc, note, store_id, sort_order)
    values (btrim(p_name), v_qty, v_price, v_note, v_store, coalesce((select max(sort_order) + 1 from public.grocery_items), 1))
    returning id into v_item;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, note, store_id, sort_order)
  values (p_list_id, v_item, btrim(p_name), v_qty, v_price, v_note, v_store,
          coalesce((select max(sort_order) + 1 from public.grocery_trip_items where trip_id = p_list_id), 1))
  returning id into v_id;
  return v_id;
end;
$$;

-- What the previous version of the app calls: the same, copying the supermarket.
create or replace function public.grocery_current_trip() returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_trip uuid;
  v_from text;
begin
  select id, started_from into v_trip, v_from from public.grocery_trips
  where finished_at is null and deleted_at is null order by created_at, id limit 1;
  if not found then
    -- Two phones at the same moment: the second one waits here and then sees the first one's trip.
    perform pg_advisory_xact_lock(hashtext('public.grocery_current_trip'));
    select id, started_from into v_trip, v_from from public.grocery_trips
    where finished_at is null and deleted_at is null order by created_at, id limit 1;
    if not found then
      insert into public.grocery_trips (started_from) values ('visit') returning id, started_from into v_trip, v_from;
    end if;
  end if;
  if v_from <> 'visit' or exists (select 1 from public.grocery_trip_items where trip_id = v_trip) then
    return v_trip;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, unit_price_crc, price_crc, note, store_id, sort_order)
  select v_trip, g.id, g.name, g.quantity, g.unit_price_crc, g.price_crc, g.note, g.store_id, g.sort_order
  from public.grocery_items g
  where g.active;
  return v_trip;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges and row level security: household members only, no deletes.
-- ---------------------------------------------------------------------------
revoke all on public.grocery_stores, public.grocery_list_items, public.grocery_trip_list,
              public.grocery_list_by_store, public.grocery_trip_by_store, public.grocery_known_products
  from public, anon, authenticated;
grant select, insert, update on public.grocery_stores to authenticated;
grant select on public.grocery_list_items, public.grocery_trip_list,
                public.grocery_list_by_store, public.grocery_trip_by_store, public.grocery_known_products
  to authenticated;

alter table public.grocery_stores enable row level security;

create policy grocery_stores_select on public.grocery_stores
  for select to authenticated using (public.is_household_member());
create policy grocery_stores_insert on public.grocery_stores
  for insert to authenticated with check (public.is_household_member());
create policy grocery_stores_update on public.grocery_stores
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

revoke execute on function public.tg_grocery_item_store_follow() from public, anon, authenticated;
revoke execute on function public.grocery_add_to_list(uuid, text, text, bigint, text, boolean, uuid) from public, anon, authenticated;
grant execute on function public.grocery_add_to_list(uuid, text, text, bigint, text, boolean, uuid) to authenticated;
