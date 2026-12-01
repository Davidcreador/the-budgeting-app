-- "Súper": the supermarket list.
--
-- grocery_items       the usual list ("lista de siempre"): what is bought almost every time.
--                     Each has a name, an optional quantity (free text: "2 kg", "cartón de 30")
--                     and an optional estimated price FOR THE WHOLE LINE (not per unit).
--                     Removed = active false (never deleted).
-- grocery_trips       one shopping trip. At most one is open (finished_at null). Finishing may
--                     record what was paid at the till and, optionally, note it on one of the
--                     month's expenses (that expense becomes paid with that real amount).
-- grocery_trip_items  the checklist of a trip: a copy of the usual list made when the trip
--                     starts, plus anything added for that trip. Ticking sets checked_at /
--                     checked_by. "Solo esta vez" items have item_id null.
--
-- The grocery tables are NOT audited into `changes`: ticks in the store would bury the
-- budget's history. What a trip does to the budget (the expense marked paid) is an ordinary
-- write to `expenses`, so it is audited and guarded (closed months) like any other.
--
-- Totals are derived here (grocery_trip_summary, grocery_list_summary), never in the app.

create table public.grocery_items (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (btrim(name) <> ''),
  quantity   text,
  price_crc  bigint check (price_crc >= 0),          -- estimated, for the whole line
  active     boolean not null default true,
  sort_order int not null default 0,
  created_by uuid references public.profiles (id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.grocery_trips (
  id          uuid primary key default gen_random_uuid(),
  finished_at timestamptz,
  finished_by uuid references public.profiles (id),
  paid_crc    bigint check (paid_crc >= 0),           -- what was paid at the till, if noted
  expense_id  uuid references public.expenses (id),   -- the expense it was noted on, if any
  created_by  uuid references public.profiles (id) default auth.uid(),
  created_at  timestamptz not null default now(),     -- when the trip started
  updated_at  timestamptz not null default now(),
  constraint grocery_trips_finished_by_only_when_finished check (finished_at is not null or finished_by is null)
);

-- At most one open trip.
create unique index grocery_trips_one_open on public.grocery_trips ((true)) where finished_at is null;

create table public.grocery_trip_items (
  id         uuid primary key default gen_random_uuid(),
  trip_id    uuid not null references public.grocery_trips (id) on delete restrict,
  item_id    uuid references public.grocery_items (id) on delete restrict,   -- null: only this time
  name       text not null check (btrim(name) <> ''),
  quantity   text,
  price_crc  bigint check (price_crc >= 0),
  checked_at timestamptz,                                -- in the cart
  checked_by uuid references public.profiles (id),
  removed_at timestamptz,                                -- taken off this trip
  sort_order int not null default 0,
  created_by uuid references public.profiles (id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint grocery_trip_items_checked_by_only_when_checked check (checked_at is not null or checked_by is null)
);

create index grocery_trip_items_trip_idx on public.grocery_trip_items (trip_id);

-- ---------------------------------------------------------------------------
-- Rules.
-- ---------------------------------------------------------------------------

-- A finished trip is history: it and its items cannot change.
create function public.tg_grocery_trip_guard() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.finished_at is not null then
    raise exception 'this shopping trip is finished' using errcode = 'check_violation';
  end if;
  if new.finished_at is not null then
    new.finished_by := coalesce(auth.uid(), new.finished_by);
  end if;
  return new;
end;
$$;

create function public.tg_grocery_trip_item_guard() returns trigger
language plpgsql
security definer        -- sees the trip whatever the caller's RLS; only checks its state
set search_path = ''
as $$
begin
  if exists (select 1 from public.grocery_trips t
             where t.id in (new.trip_id, case when tg_op = 'UPDATE' then old.trip_id end)
               and t.finished_at is not null) then
    raise exception 'this shopping trip is finished' using errcode = 'check_violation';
  end if;
  -- Who put it in the cart: stamped here, client values ignored.
  if new.checked_at is null then
    new.checked_by := null;
  elsif tg_op = 'INSERT' or old.checked_at is null then
    new.checked_by := auth.uid();
  else
    new.checked_by := old.checked_by;
  end if;
  return new;
end;
$$;

create trigger t20_guard before update on public.grocery_trips
  for each row execute function public.tg_grocery_trip_guard();
create trigger t40_stamp before insert or update on public.grocery_trips
  for each row execute function public.tg_stamp();

create trigger t20_guard before insert or update on public.grocery_trip_items
  for each row execute function public.tg_grocery_trip_item_guard();
create trigger t40_stamp before insert or update on public.grocery_trip_items
  for each row execute function public.tg_stamp();

create trigger t40_stamp before insert or update on public.grocery_items
  for each row execute function public.tg_stamp();

-- ---------------------------------------------------------------------------
-- Totals.
-- ---------------------------------------------------------------------------
create view public.grocery_trip_summary with (security_invoker = true) as
select
  t.id                                                                              as trip_id,
  t.created_at                                                                      as started_at,
  t.finished_at,
  t.paid_crc,
  t.expense_id,
  count(i.id)                                                                       as item_count,
  count(i.id) filter (where i.checked_at is not null)                               as checked_count,
  coalesce(sum(i.price_crc), 0)::bigint                                             as total_estimated,
  coalesce(sum(i.price_crc) filter (where i.checked_at is not null), 0)::bigint     as in_cart,
  coalesce(sum(i.price_crc) filter (where i.checked_at is null), 0)::bigint         as left_to_buy
from public.grocery_trips t
left join public.grocery_trip_items i on i.trip_id = t.id and i.removed_at is null
group by t.id;

-- The checklist as the screen reads it: the items still on the trip, with who ticked each.
create view public.grocery_trip_list with (security_invoker = true) as
select i.id, i.trip_id, i.item_id, i.name, i.quantity, i.price_crc, i.checked_at, i.checked_by,
       p.name as checked_by_name, i.sort_order, i.created_at
from public.grocery_trip_items i
left join public.profiles p on p.id = i.checked_by
where i.removed_at is null;

create view public.grocery_list_summary with (security_invoker = true) as
select count(*)                                as item_count,
       coalesce(sum(price_crc), 0)::bigint     as total_estimated
from public.grocery_items
where active;

-- The expenses a finished trip can be noted on: unpaid, not deleted, in an open month.
-- is_food marks the ones named like "Comida" so the app can list them first.
create view public.grocery_expense_targets with (security_invoker = true) as
select e.id as expense_id, e.month_id, m.label as month_label, m.period_start, e.name, e.amount_crc,
       pp.slot, pp.pay_date, e.sort_order,
       lower(btrim(e.name)) like 'comida%' as is_food
from public.expenses e
join public.months m on m.id = e.month_id
join public.pay_periods pp on pp.id = e.pay_period_id
where e.deleted_at is null and e.paid_at is null and m.closed_at is null;

-- ---------------------------------------------------------------------------
-- Operations (security invoker: the caller's privileges and RLS apply).
-- ---------------------------------------------------------------------------

-- The open trip; when there is none, a new one starting from the usual list.
-- (An open trip that is still empty is filled from the list too.)
create function public.grocery_current_trip() returns uuid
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
  -- A trip that never had a line takes the usual list as it is now: the first time, the trip
  -- exists (the screen was opened) before anything was written on the list.
  if exists (select 1 from public.grocery_trip_items where trip_id = v_trip) then
    return v_trip;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, price_crc, sort_order)
  select v_trip, g.id, g.name, g.quantity, g.price_crc, g.sort_order
  from public.grocery_items g
  where g.active;
  return v_trip;
end;
$$;

-- Adds a product to the open trip. p_always: also to the usual list, for the next trips.
create function public.grocery_add_to_trip(
  p_name      text,
  p_quantity  text default null,
  p_price_crc bigint default null,
  p_always    boolean default false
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
begin
  if p_always then
    insert into public.grocery_items (name, quantity, price_crc, sort_order)
    values (btrim(p_name), v_qty, p_price_crc,
            coalesce((select max(sort_order) + 1 from public.grocery_items), 1))
    returning id into v_item;
  end if;
  insert into public.grocery_trip_items (trip_id, item_id, name, quantity, price_crc, sort_order)
  values (v_trip, v_item, btrim(p_name), v_qty, p_price_crc,
          coalesce((select max(sort_order) + 1 from public.grocery_trip_items where trip_id = v_trip), 1))
  returning id into v_id;
  return v_id;
end;
$$;

-- Finishes the trip. With p_expense_id, that expense becomes paid with p_paid_crc as its real
-- amount (its planned amount stays): an ordinary, audited write, refused in a closed month.
create function public.grocery_finish_trip(
  p_trip_id    uuid,
  p_paid_crc   bigint default null,
  p_expense_id uuid default null
) returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_expense_id is not null then
    if p_paid_crc is null then
      raise exception 'the amount paid is needed to note the trip on an expense' using errcode = 'check_violation';
    end if;
    update public.expenses
       set paid_at = coalesce(paid_at, now()),
           actual_amount_crc = p_paid_crc
     where id = p_expense_id and deleted_at is null;
    if not found then
      raise exception 'expense % not found', p_expense_id using errcode = 'no_data_found';
    end if;
  end if;

  update public.grocery_trips
     set finished_at = now(), paid_crc = p_paid_crc, expense_id = p_expense_id
   where id = p_trip_id;
  if not found then
    raise exception 'shopping trip % not found', p_trip_id using errcode = 'no_data_found';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges and row level security: household members only, no deletes.
-- ---------------------------------------------------------------------------
revoke all on public.grocery_items, public.grocery_trips, public.grocery_trip_items,
              public.grocery_trip_summary, public.grocery_trip_list, public.grocery_list_summary,
              public.grocery_expense_targets
  from public, anon, authenticated;
grant select, insert, update on public.grocery_items, public.grocery_trips, public.grocery_trip_items
  to authenticated;
grant select on public.grocery_trip_summary, public.grocery_trip_list, public.grocery_list_summary,
                public.grocery_expense_targets
  to authenticated;

alter table public.grocery_items      enable row level security;
alter table public.grocery_trips      enable row level security;
alter table public.grocery_trip_items enable row level security;

create policy grocery_items_select on public.grocery_items
  for select to authenticated using (public.is_household_member());
create policy grocery_items_insert on public.grocery_items
  for insert to authenticated with check (public.is_household_member());
create policy grocery_items_update on public.grocery_items
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

create policy grocery_trips_select on public.grocery_trips
  for select to authenticated using (public.is_household_member());
create policy grocery_trips_insert on public.grocery_trips
  for insert to authenticated with check (public.is_household_member());
create policy grocery_trips_update on public.grocery_trips
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

create policy grocery_trip_items_select on public.grocery_trip_items
  for select to authenticated using (public.is_household_member());
create policy grocery_trip_items_insert on public.grocery_trip_items
  for insert to authenticated with check (public.is_household_member());
create policy grocery_trip_items_update on public.grocery_trip_items
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

revoke execute on function
  public.tg_grocery_trip_guard(), public.tg_grocery_trip_item_guard(),
  public.grocery_current_trip(), public.grocery_add_to_trip(text, text, bigint, boolean),
  public.grocery_finish_trip(uuid, bigint, uuid)
  from public, anon, authenticated;
grant execute on function
  public.grocery_current_trip(), public.grocery_add_to_trip(text, text, bigint, boolean),
  public.grocery_finish_trip(uuid, bigint, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- Live updates: ticks made on one phone show on the other. These tables are not in
-- `changes`, so they are published themselves (Supabase only; a no-op elsewhere).
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['grocery_items', 'grocery_trips', 'grocery_trip_items'] loop
      if not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;
