-- Notes as individual notes ("notas"), shown as paper notes on the Mes and Súper screens.
--
-- Until now a month had ONE free-text note (months.note, a text box with "Guardar nota") and so
-- did each shopping trip (grocery_trips.note). This migration adds `notes`: one row per note,
-- each with its own text, colour, "lista" (done) state, author and history.
--
-- 1. public.notes. Exactly one scope: a month (month_id) or a shopping trip (grocery_trip_id).
--    body: trimmed (spaces and line breaks), not blank, at most 500 characters. color: a small fixed set (keys in English; the app shows
--    Spanish names). done_at: "lista" (stamped by the database). Soft delete only (deleted_at).
--    created_by / updated_by are stamped from auth.uid(); client values are ignored.
--    imported_from: set only on the rows this migration makes from the old text boxes.
-- 2. Same guarantees as the budget tables: RLS for household members, no DELETE, the audit
--    trigger into `changes` (created / updated / deleted / restored, with who and when), the
--    closed-month lock for month notes, and the finished-trip freeze for trip notes (the same
--    rule grocery_trips and grocery_trip_items follow). A note cannot move to another scope.
--    Month notes have changes.month_id = the month, so they appear in that month's Historial.
--    Trip notes have changes.month_id = null (like base expenses): they are in `changes`,
--    in each note's own history and in realtime, but not in a month's Historial (grocery
--    changes stay out of the budget's history, as decided for "Súper").
-- 3. undo_change handles notes (updated -> fields back, created -> soft delete,
--    deleted <-> restored); change_history names a note by a short excerpt of its body and
--    leaves the bookkeeping columns (updated_by, grocery_trip_id, imported_from) out of `fields`.
-- 4. Reads, so the app neither filters nor counts: note_list (every note with author names and
--    whether its scope is locked), month_notes(month) / trip_notes(trip) (the board: not
--    deleted, newest first), note_board_info(month, trip) (open / done counts, locked, the
--    signed-in person's default colour), note_history(note).
-- 5. Data: every non-empty months.note and grocery_trips.note becomes a note
--    (import_legacy_notes(), idempotent, see there). The old columns stay, deprecated: the
--    app no longer writes them.
--
-- Realtime: nothing to add. Every note change lands in `changes`, which is already published.

-- ---------------------------------------------------------------------------
-- 1. The table.
-- ---------------------------------------------------------------------------

-- Colour of a new note when the app does not choose one: one per household member, so the two
-- people's notes are told apart at a glance (members ranked by when they joined, then name).
create function public.note_default_color(p_user uuid default null) returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce((
    select (array['yellow', 'blue', 'green', 'pink', 'peach'])[((r.n - 1) % 5) + 1]
    from (select p.id, row_number() over (order by p.created_at, p.name, p.id) as n from public.profiles p) r
    where r.id = coalesce(p_user, auth.uid())
  ), 'yellow');
$$;

create table public.notes (
  id              uuid primary key default gen_random_uuid(),
  month_id        uuid references public.months (id) on delete restrict,
  grocery_trip_id uuid references public.grocery_trips (id) on delete restrict,
  body            text not null,
  color           text not null default public.note_default_color(),
  done_at         timestamptz,                          -- "lista"
  sort_order      int not null default 0,               -- position in its board (set on insert)
  deleted_at      timestamptz,                          -- soft delete only
  imported_from   text,                                 -- made from an old text box (see import_legacy_notes)
  created_by      uuid references public.profiles (id) default auth.uid(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.profiles (id) default auth.uid(),
  constraint notes_one_scope check (num_nonnulls(month_id, grocery_trip_id) = 1),
  constraint notes_body_length check (body ~ '\S' and char_length(body) <= 500),   -- not blank, at most 500
  constraint notes_color check (color in ('yellow', 'blue', 'green', 'pink', 'peach')),
  constraint notes_imported_from check (imported_from in ('months.note', 'grocery_trips.note'))
);

create index notes_month_idx on public.notes (month_id) where month_id is not null;
create index notes_trip_idx on public.notes (grocery_trip_id) where grocery_trip_id is not null;

-- ---------------------------------------------------------------------------
-- 2. Rules.
-- ---------------------------------------------------------------------------

-- t10: tidy the text, place a new note at the top of its board, keep the scope, stamp
-- "lista" and who last changed it. updated_by moves only when something else changed, so a
-- no-op update stays a no-op (nothing recorded).
create function public.tg_notes_fill() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.body := regexp_replace(new.body, '^\s+|\s+$', '', 'g');   -- spaces and line breaks at both ends
  if tg_op = 'INSERT' then
    new.sort_order := coalesce((
      select max(n.sort_order) + 1 from public.notes n
      where n.month_id is not distinct from new.month_id
        and n.grocery_trip_id is not distinct from new.grocery_trip_id), 1);
    new.updated_by := coalesce(auth.uid(), new.updated_by);
    if new.done_at is not null then
      new.done_at := now();
    end if;
    return new;
  end if;

  if new.month_id is distinct from old.month_id or new.grocery_trip_id is distinct from old.grocery_trip_id then
    raise exception 'a note cannot move to another month or shopping trip' using errcode = 'check_violation';
  end if;
  if new.done_at is not null and old.done_at is null then
    new.done_at := now();                       -- marked "lista" now (client clocks are not trusted)
  elsif new.done_at is not null then
    new.done_at := old.done_at;                 -- already done: keeps its time
  end if;
  if (to_jsonb(new) - array['updated_at', 'updated_by']) = (to_jsonb(old) - array['updated_at', 'updated_by']) then
    new.updated_by := old.updated_by;
  else
    new.updated_by := coalesce(auth.uid(), old.updated_by);
  end if;
  return new;
end;
$$;

-- t20: a closed month's notes and a finished trip's notes cannot change (both the old and the
-- new state of the row are checked). SECURITY DEFINER: sees the month / trip whatever the
-- caller's RLS; FOR SHARE blocks a concurrent close or finish until this transaction ends.
create function public.tg_notes_guard() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_months uuid[];
  v_trips  uuid[];
  v_label  text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_months := v_months || old.month_id;
    v_trips := v_trips || old.grocery_trip_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_months := v_months || new.month_id;
    v_trips := v_trips || new.grocery_trip_id;
  end if;

  select label into v_label from public.months
  where id = any (v_months) and closed_at is not null
  limit 1
  for share;
  if found then
    raise exception 'month % is closed', v_label using errcode = 'check_violation';
  end if;

  perform 1 from public.grocery_trips
  where id = any (v_trips) and finished_at is not null
  limit 1
  for share;
  if found then
    raise exception 'this shopping trip is finished' using errcode = 'check_violation';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

create trigger t10_fill before insert or update on public.notes
  for each row execute function public.tg_notes_fill();
create trigger t20_guard before insert or update or delete on public.notes
  for each row execute function public.tg_notes_guard();
create trigger t30_no_hard_delete before delete on public.notes
  for each row execute function public.tg_no_hard_delete();
create trigger t40_stamp before insert or update on public.notes
  for each row execute function public.tg_stamp();
create trigger t90_audit after insert or update or delete on public.notes
  for each row execute function public.tg_audit();

-- ---------------------------------------------------------------------------
-- 3. History and undo.
-- ---------------------------------------------------------------------------

-- "Pagar el marchamo antes del 31 de dic…": the first 40 characters, on one line.
create function public.note_excerpt(p_body text) returns text
language sql
immutable
set search_path = ''
as $$
  select case when char_length(v) > 40 then btrim(left(v, 39)) || '…' else v end
  from (select btrim(regexp_replace(coalesce(p_body, ''), '\s+', ' ', 'g')) as v) t;
$$;

-- Same columns as before (CREATE OR REPLACE VIEW keeps them in place); notes get a row_name.
create or replace view public.change_history with (security_invoker = true) as
select
  c.id,
  c.month_id,
  c.table_name,
  c.action,
  c.row_id,
  coalesce(
    r ->> 'name',
    r ->> 'label',
    case when c.table_name = 'pay_periods' then 'Pago ' || (r ->> 'slot') end,
    case when c.table_name = 'notes' then public.note_excerpt(r ->> 'body') end
  )                                      as row_name,
  coalesce((
    select jsonb_agg(jsonb_build_object(
             'field', k,
             'before', c.before -> k,
             'after', c.after -> k) order by k)
    from (
      select k from jsonb_object_keys(coalesce(c.after, c.before)) k
    ) keys
    where k not in ('id', 'month_id', 'created_at', 'created_by', 'updated_at', 'base_synced',
                    'updated_by', 'grocery_trip_id', 'imported_from')
      and (c.before -> k) is distinct from (c.after -> k)
      and not (c.before is null and jsonb_typeof(c.after -> k) = 'null')
  ), '[]'::jsonb)                        as fields,
  c.changed_by,
  p.name                                 as changed_by_name,
  c.changed_at,
  c.undo_of,
  (select max(u.id) from public.changes u where u.undo_of = c.id) as undone_by,
  c.tx_id,
  case when c.table_name = 'expenses' and c.action = 'updated' and c.tx_id is not null then (
    select min(b.id) from public.changes b
    where b.tx_id = c.tx_id and b.table_name = 'base_expenses' and b.action = 'updated'
      and b.row_id = coalesce((c.after ->> 'base_expense_id')::uuid, (c.before ->> 'base_expense_id')::uuid)
  ) end                                  as base_change_id,
  (r ->> 'amount_crc')::bigint           as row_amount_crc,
  (r ->> 'pay_period_id')::uuid          as row_pay_period_id
from public.changes c
cross join lateral (select coalesce(c.after, c.before) as r) rr
left join public.profiles p on p.id = c.changed_by;

revoke all on public.change_history from public, anon, authenticated;
grant select on public.change_history to authenticated;

-- One note's changes, newest first ("Cambios de esta nota").
create function public.note_history(p_note_id uuid)
returns setof public.change_history
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.change_history
  where table_name = 'notes' and row_id = p_note_id
  order by changed_at desc, id desc;
$$;

-- undo_change as in 20261201000500_undo.sql, plus notes: an update writes back its fields,
-- a created note is soft-deleted, deleted <-> restored. updated_by is bookkeeping (stamped by
-- trigger), never written back nor compared.
create or replace function public.undo_change(p_change_id bigint) returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  c          public.changes;
  v_table    text;
  v_cur      jsonb;
  v_before   jsonb;
  v_after    jsonb;
  v_fields   text[];
  v_conflict text[];
  v_set      text;
  v_count    integer;
  v_result   bigint;
  v_skip     constant text[] := array['id', 'created_at', 'created_by', 'updated_at', 'closed_by', 'base_synced', 'updated_by'];
begin
  select * into c from public.changes where id = p_change_id;   -- RLS: members only
  if not found then
    raise exception 'change % not found', p_change_id using errcode = 'no_data_found';
  end if;

  v_table := c.table_name;
  if v_table not in ('months', 'pay_periods', 'expenses', 'extra_income', 'base_expenses', 'notes') then
    raise exception 'undo is not supported for %', v_table using errcode = 'feature_not_supported';
  end if;

  -- Current row, as the caller sees it (RLS applies).
  execute format('select to_jsonb(t) from public.%I t where t.id = $1', v_table)
    into v_cur using c.row_id;
  if v_cur is null then
    raise exception 'the row of change % no longer exists', p_change_id using errcode = 'no_data_found';
  end if;

  -- Re-serialise the recorded rows in this session, so values (e.g. timestamps,
  -- whose text depends on the session time zone) compare equal to the current row.
  if c.before is not null then
    execute format('select to_jsonb(jsonb_populate_record(null::public.%I, $1))', v_table)
      into v_before using c.before;
  end if;
  if c.after is not null then
    execute format('select to_jsonb(jsonb_populate_record(null::public.%I, $1))', v_table)
      into v_after using c.after;
  end if;

  perform set_config('budget.undo_of', p_change_id::text, true);

  if c.action = 'updated' then
    select array_agg(k order by k) into v_fields
    from jsonb_object_keys(v_after) k
    where k <> all (v_skip)
      and (v_before -> k) is distinct from (v_after -> k);
    if v_fields is null then
      raise exception 'change % has nothing to undo', p_change_id using errcode = 'no_data_found';
    end if;

    select array_agg(f) into v_conflict
    from unnest(v_fields) f
    where (v_cur -> f) is distinct from (v_after -> f);
    if v_conflict is not null then
      raise exception 'cannot undo change %: % changed again since; undo the newer change first',
        p_change_id, array_to_string(v_conflict, ', ')
        using errcode = 'serialization_failure';
    end if;

    select string_agg(format('%I = r.%I', f, f), ', ') into v_set from unnest(v_fields) f;
    execute format(
      'update public.%I t set %s from jsonb_populate_record(null::public.%I, $1) r where t.id = $2',
      v_table, v_set, v_table)
      using c.before, c.row_id;

  elsif c.action in ('deleted', 'restored', 'created') then
    if v_table in ('expenses', 'extra_income', 'notes') then
      if c.action = 'deleted' then
        if (v_cur ->> 'deleted_at') is null then
          raise exception 'cannot undo change %: the row is not deleted', p_change_id using errcode = 'serialization_failure';
        end if;
        execute format('update public.%I set deleted_at = null where id = $1', v_table) using c.row_id;
      else
        if (v_cur ->> 'deleted_at') is not null then
          raise exception 'cannot undo change %: the row is already deleted', p_change_id using errcode = 'serialization_failure';
        end if;
        execute format('update public.%I set deleted_at = now() where id = $1', v_table) using c.row_id;
      end if;
    elsif v_table = 'base_expenses' and c.action = 'created' then
      if not (v_cur ->> 'active')::boolean then
        raise exception 'cannot undo change %: the base expense is already inactive', p_change_id using errcode = 'serialization_failure';
      end if;
      update public.base_expenses set active = false where id = c.row_id;
    else
      raise exception 'undo of % on % is not supported', c.action, v_table using errcode = 'feature_not_supported';
    end if;
  else
    raise exception 'unknown action %', c.action;
  end if;

  get diagnostics v_count = row_count;
  if v_count = 0 then
    raise exception 'change % could not be undone (no row updated)', p_change_id using errcode = 'no_data_found';
  end if;

  perform set_config('budget.undo_of', '', true);

  select max(id) into v_result from public.changes
  where undo_of = p_change_id and table_name = v_table and row_id = c.row_id;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Reads.
-- ---------------------------------------------------------------------------

-- Every note (deleted ones too: the editor says so and offers "Restaurar"), with who wrote it,
-- who last changed it, who marked it "lista" (from its history), and whether its month is
-- closed / its trip finished.
create view public.note_list with (security_invoker = true) as
select
  n.id,
  n.month_id,
  n.grocery_trip_id,
  n.body,
  n.color,
  n.done_at,
  n.sort_order,
  n.deleted_at,
  n.imported_from,
  n.created_by,
  cp.name                                                  as created_by_name,
  n.created_at,
  n.updated_by,
  up.name                                                  as updated_by_name,
  n.updated_at,
  (m.closed_at is not null or t.finished_at is not null)   as locked,
  case when n.done_at is not null then (
    select dp.name from public.changes c
    join public.profiles dp on dp.id = c.changed_by
    where c.table_name = 'notes' and c.row_id = n.id
      and (c.after ->> 'done_at') is not null and (c.before ->> 'done_at') is null
    order by c.id desc
    limit 1
  ) end                                                    as done_by_name
from public.notes n
left join public.profiles cp on cp.id = n.created_by
left join public.profiles up on up.id = n.updated_by
left join public.months m on m.id = n.month_id
left join public.grocery_trips t on t.id = n.grocery_trip_id;

-- The board of a month / of a trip: notes not deleted, newest first.
create function public.month_notes(p_month_id uuid)
returns setof public.note_list
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.note_list
  where month_id = p_month_id and deleted_at is null
  order by sort_order desc, created_at desc, id;
$$;

create function public.trip_notes(p_trip_id uuid)
returns setof public.note_list
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.note_list
  where grocery_trip_id = p_trip_id and deleted_at is null
  order by sort_order desc, created_at desc, id;
$$;

-- What the board shows around the notes: how many are open / done, whether the month is closed
-- (or the trip finished), and the colour a new note of the signed-in person starts with.
-- Exactly one of the two ids.
create function public.note_board_info(p_month_id uuid default null, p_trip_id uuid default null)
returns table (open_count integer, done_count integer, deleted_count integer, locked boolean, default_color text)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_locked boolean;
begin
  if num_nonnulls(p_month_id, p_trip_id) <> 1 then
    raise exception 'give a month or a shopping trip' using errcode = 'invalid_parameter_value';
  end if;
  if p_month_id is not null then
    select m.closed_at is not null into v_locked from public.months m where m.id = p_month_id;
  else
    select t.finished_at is not null into v_locked from public.grocery_trips t where t.id = p_trip_id;
  end if;
  if v_locked is null then
    raise exception 'month or shopping trip not found' using errcode = 'no_data_found';
  end if;
  return query
    select (count(*) filter (where n.deleted_at is null and n.done_at is null))::integer,
           (count(*) filter (where n.deleted_at is null and n.done_at is not null))::integer,
           (count(*) filter (where n.deleted_at is not null))::integer,
           v_locked,
           public.note_default_color()
    from public.notes n
    where (p_month_id is not null and n.month_id = p_month_id)
       or (p_trip_id is not null and n.grocery_trip_id = p_trip_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges and row level security: household members only, no deletes.
-- ---------------------------------------------------------------------------
revoke all on public.notes, public.note_list from public, anon, authenticated;
grant select, insert, update on public.notes to authenticated;
grant select on public.note_list to authenticated;

alter table public.notes enable row level security;

create policy notes_select on public.notes
  for select to authenticated using (public.is_household_member());
create policy notes_insert on public.notes
  for insert to authenticated with check (public.is_household_member());
create policy notes_update on public.notes
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

revoke execute on function
  public.tg_notes_fill(), public.tg_notes_guard(),
  public.note_default_color(uuid), public.note_excerpt(text), public.note_history(uuid),
  public.month_notes(uuid), public.trip_notes(uuid), public.note_board_info(uuid, uuid)
  from public, anon, authenticated;
-- note_default_color is the column default, so inserting needs it.
grant execute on function
  public.note_default_color(uuid), public.note_excerpt(text), public.note_history(uuid),
  public.month_notes(uuid), public.trip_notes(uuid), public.note_board_info(uuid, uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- 5. The old text boxes become notes.
-- ---------------------------------------------------------------------------

-- A long old note becomes several notes of at most 500 characters, cut at a space (or a line
-- break) after the 300th character when there is one.
create function public.note_pieces(p_text text)
returns table (piece_no integer, piece text)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_rest text := regexp_replace(coalesce(p_text, ''), '^\s+|\s+$', '', 'g');
  v_cut  integer;
  v_no   integer := 0;
begin
  while char_length(v_rest) > 500 loop
    v_cut := 500;
    for k in reverse 500..301 loop
      if substr(v_rest, k, 1) ~ '\s' then
        v_cut := k;
        exit;
      end if;
    end loop;
    v_no := v_no + 1;
    piece_no := v_no;
    piece := regexp_replace(left(v_rest, v_cut), '^\s+|\s+$', '', 'g');
    return next;
    v_rest := regexp_replace(substr(v_rest, v_cut + 1), '^\s+|\s+$', '', 'g');
  end loop;
  if v_rest <> '' then
    piece_no := v_no + 1;
    piece := v_rest;
    return next;
  end if;
end;
$$;

-- Makes one note (or a few, for a long text) from every non-empty months.note and
-- grocery_trips.note. Run by this migration; safe to run again (e.g. after the rollout, to pick
-- up a note typed in the old app in the meantime): a piece is skipped when a note imported from
-- the same box of the same month / trip with the same text already exists, deleted or not.
--
-- Who and when:
--   month: the person and time of the last recorded change of months.note (from `changes`);
--          without one (a note written before the history existed, or by the owner), the
--          month's creator and its updated_at.
--   trip:  the trip's creator (whoever started it) and its updated_at; grocery trips are not in
--          `changes`, so there is nothing more precise.
-- Colour: the author's default colour. Order: kept within each old note.
--
-- No audit rows and no guards: the triggers of `notes` are switched off for the insert (it is
-- one transaction; they are on again before it ends), so the Historial does not fill with
-- "Nota agregada" by nobody at migration time, and notes of closed months and finished trips
-- are brought over too. The note keeps its real author and time in created_by / created_at.
-- Owner only: needs to own the table (no app role can run it).
create function public.import_legacy_notes() returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_count integer := 0;
  v_rows  integer;
begin
  alter table public.notes disable trigger user;

  insert into public.notes (month_id, body, color, sort_order, imported_from,
                            created_by, created_at, updated_by, updated_at)
  select m.id, pc.piece, public.note_default_color(a.author), pc.piece_no, 'months.note',
         a.author, a.at, a.author, a.at
  from public.months m
  cross join lateral (
    select coalesce(last_change.changed_by, m.created_by) as author,
           coalesce(last_change.changed_at, m.updated_at) as at
    from (select 1) one
    left join lateral (
      select c.changed_by, c.changed_at
      from public.changes c
      where c.table_name = 'months' and c.row_id = m.id
        and (c.after ->> 'note') is not distinct from m.note
        and (c.before ->> 'note') is distinct from (c.after ->> 'note')
      order by c.id desc
      limit 1
    ) last_change on true
  ) a
  cross join lateral public.note_pieces(m.note) pc
  where coalesce(m.note, '') ~ '\S'
    and not exists (
      select 1 from public.notes n
      where n.imported_from = 'months.note' and n.month_id = m.id and n.body = pc.piece);
  get diagnostics v_rows = row_count;
  v_count := v_count + v_rows;

  insert into public.notes (grocery_trip_id, body, color, sort_order, imported_from,
                            created_by, created_at, updated_by, updated_at)
  select t.id, pc.piece, public.note_default_color(t.created_by), pc.piece_no, 'grocery_trips.note',
         t.created_by, t.updated_at, t.created_by, t.updated_at
  from public.grocery_trips t
  cross join lateral public.note_pieces(t.note) pc
  where coalesce(t.note, '') ~ '\S'
    and not exists (
      select 1 from public.notes n
      where n.imported_from = 'grocery_trips.note' and n.grocery_trip_id = t.id and n.body = pc.piece);
  get diagnostics v_rows = row_count;
  v_count := v_count + v_rows;

  alter table public.notes enable trigger user;
  return v_count;
end;
$$;

revoke execute on function public.note_pieces(text), public.import_legacy_notes() from public, anon, authenticated;

select public.import_legacy_notes();

comment on column public.months.note is
  'Deprecated (20261208000100_notes.sql): month notes are rows of public.notes. Kept for the record; the app no longer writes it.';
comment on column public.grocery_trips.note is
  'Deprecated (20261208000100_notes.sql): trip notes are rows of public.notes. Kept for the record; the app no longer writes it.';
