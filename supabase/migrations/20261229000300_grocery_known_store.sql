-- "Súper": the supermarket when a product is written on a list.
--
-- Until now a product brought the supermarket it is known by only when it was added by name alone:
-- with a quantity or a price (which is also how a suggestion is added) it came without one. And
-- "no supermarket" could not be said about a product that has one.
--
-- * grocery_add_to_list gains p_use_known_store (default true): without p_store_id, the product
--   comes with the supermarket it is known by, whatever else was given. false = p_store_id is the
--   answer, null included. (The 7-argument function is dropped so a call has exactly one match;
--   the calls of the previous versions of the app still resolve.)
-- * grocery_suggestions gains store_id and is_exact (the product written is this one, accents and
--   capitals aside) at the end, and lists that one first, so the form can show the supermarket
--   before the product is added.

drop function public.grocery_add_to_list(uuid, text, text, bigint, text, boolean, uuid);

create function public.grocery_add_to_list(
  p_list_id         uuid,
  p_name            text,
  p_quantity        text default null,
  p_unit_price_crc  bigint default null,
  p_note            text default null,
  p_always          boolean default false,
  p_store_id        uuid default null,
  p_use_known_store boolean default true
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
    if v_qty is null and v_price is null and v_note is null then
      v_qty := v_known.quantity;
      v_price := v_known.unit_price_crc;
      v_note := v_known.note;
    end if;
    if v_store is null and coalesce(p_use_known_store, true) then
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

drop function public.grocery_suggestions(uuid, text, integer);

create function public.grocery_suggestions(p_list_id uuid, p_query text default '', p_limit integer default 6)
returns table (name text, quantity text, unit_price_crc bigint, note text, is_usual boolean,
               store_id uuid, is_exact boolean)
language sql
stable
security invoker
set search_path = ''
as $$
  select k.name, k.quantity, k.unit_price_crc, k.note, k.is_usual, k.store_id, k.key = public.grocery_key(p_query)
  from public.grocery_known_products k
  where strpos(k.key, public.grocery_key(p_query)) > 0
    and not exists (select 1 from public.grocery_trip_items i
                    where i.trip_id = p_list_id and i.removed_at is null and public.grocery_key(i.name) = k.key)
  order by k.key = public.grocery_key(p_query) desc, starts_with(k.key, public.grocery_key(p_query)) desc,
           k.is_usual desc, k.times desc, k.name
  limit greatest(0, least(coalesce(p_limit, 6), 50));
$$;

revoke execute on function
  public.grocery_add_to_list(uuid, text, text, bigint, text, boolean, uuid, boolean),
  public.grocery_suggestions(uuid, text, integer)
  from public, anon, authenticated;
grant execute on function
  public.grocery_add_to_list(uuid, text, text, bigint, text, boolean, uuid, boolean),
  public.grocery_suggestions(uuid, text, integer)
  to authenticated;
