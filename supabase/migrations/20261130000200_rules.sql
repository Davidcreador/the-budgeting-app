-- Data rules enforced by the database itself: timestamps, audit log, closed months,
-- soft delete only, and expenses.month_id consistency.
--
-- BEFORE triggers fire in name order, so names carry a numeric prefix:
--   t10 fill derived columns, t20 guards, t40 stamps; t90 is the AFTER audit trigger.

-- ---------------------------------------------------------------------------
-- created_by / created_at / updated_at
-- created_by is taken from the session user when there is one, and is immutable,
-- so nobody can attribute a row to the other person. updated_at only moves when
-- something else in the row actually changed.
-- ---------------------------------------------------------------------------
create function public.tg_stamp() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if tg_op = 'INSERT' then
    -- jsonb_populate_record ignores keys the table does not have.
    new := jsonb_populate_record(new,
      jsonb_strip_nulls(jsonb_build_object('created_by', v_uid))
      || jsonb_build_object('created_at', now(), 'updated_at', now()));
  else
    new := jsonb_populate_record(new, jsonb_build_object(
      'created_by', to_jsonb(old) -> 'created_by',
      'created_at', to_jsonb(old) -> 'created_at',
      'updated_at', case when (to_jsonb(new) - 'updated_at') = (to_jsonb(old) - 'updated_at')
                         then to_jsonb(old) -> 'updated_at'
                         else to_jsonb(now()) end));
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Audit log. SECURITY DEFINER (owned by the migration role, which owns `changes`)
-- so it can write to `changes` while app roles have no INSERT privilege there.
-- Fixed empty search_path: every name below is schema-qualified.
-- ---------------------------------------------------------------------------
create function public.tg_audit() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old    jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new    jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row    jsonb := coalesce(v_new, v_old);
  v_action text;
begin
  if tg_op = 'INSERT' then
    v_action := 'created';
  elsif tg_op = 'DELETE' then
    v_action := 'deleted';
  else
    -- No-op update (only updated_at, or nothing, changed): nothing to record.
    if (v_new - 'updated_at') = (v_old - 'updated_at') then
      return null;
    end if;
    if v_row ? 'deleted_at' and (v_old ->> 'deleted_at') is null and (v_new ->> 'deleted_at') is not null then
      v_action := 'deleted';
    elsif v_row ? 'deleted_at' and (v_old ->> 'deleted_at') is not null and (v_new ->> 'deleted_at') is null then
      v_action := 'restored';
    else
      v_action := 'updated';
    end if;
  end if;

  insert into public.changes (month_id, table_name, row_id, action, before, after, changed_by)
  values (
    case when tg_table_name = 'months' then (v_row ->> 'id')::uuid
         else (v_row ->> 'month_id')::uuid end,   -- null for base_expenses (no month_id key)
    tg_table_name,
    (v_row ->> 'id')::uuid,
    v_action,
    v_old,
    v_new,
    auth.uid());
  return null;
end;
$$;

-- `changes` is append-only. Privileges and RLS already prevent this for app roles;
-- this trigger also stops the table owner / service role from rewriting history.
create function public.tg_changes_append_only() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'changes is append-only: % is not allowed', tg_op
    using errcode = 'insufficient_privilege';
end;
$$;

create trigger t20_append_only before update or delete on public.changes
  for each row execute function public.tg_changes_append_only();
create trigger t20_append_only_truncate before truncate on public.changes
  for each statement execute function public.tg_changes_append_only();

-- ---------------------------------------------------------------------------
-- Closed months.
-- A closed month's row can only be reopened (closed_at and closed_by back to null,
-- nothing else changed). Closing stamps closed_by with the session user.
-- ---------------------------------------------------------------------------
create function public.tg_months_guard() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ignore text[] := array['updated_at', 'closed_at', 'closed_by'];
begin
  if tg_op = 'DELETE' then
    if old.closed_at is not null then
      raise exception 'month % is closed', old.label using errcode = 'check_violation';
    end if;
    return old;
  end if;

  if old.closed_at is not null then
    if new.closed_at is null
       and (to_jsonb(new) - v_ignore) = (to_jsonb(old) - v_ignore) then
      new.closed_by := null;                -- reopening
      return new;
    end if;
    raise exception 'month % is closed; the only allowed change is reopening it', old.label
      using errcode = 'check_violation';
  end if;

  if new.closed_at is not null then         -- closing
    new.closed_by := coalesce(auth.uid(), new.closed_by);
  end if;
  return new;
end;
$$;

create trigger t20_guard_closed before update or delete on public.months
  for each row execute function public.tg_months_guard();

-- Rejects writes to pay_periods / expenses / extra_income of a closed month
-- (both the old and the new month, so rows cannot be moved in or out).
-- SECURITY DEFINER so the check sees the real month state regardless of RLS;
-- FOR SHARE blocks a concurrent close until this transaction ends.
create function public.tg_guard_closed_month() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ids   uuid[];
  v_label text;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    v_ids := v_ids || old.month_id;
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    v_ids := v_ids || new.month_id;
  end if;

  select label into v_label
  from public.months
  where id = any (v_ids) and closed_at is not null
  limit 1
  for share;

  if found then
    raise exception 'month % is closed', v_label using errcode = 'check_violation';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- Physical deletes are rejected on soft-deletable tables: set deleted_at instead.
create function public.tg_no_hard_delete() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception '% rows cannot be deleted; set deleted_at instead', tg_table_name
    using errcode = 'restrict_violation';
end;
$$;

-- Fills expenses.month_id from the pay period when the client omits it.
-- A wrong explicit value is not corrected: the composite FK rejects it.
create function public.tg_expenses_fill_month() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.month_id is null then
    select pp.month_id into new.month_id
    from public.pay_periods pp
    where pp.id = new.pay_period_id;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Wire the triggers.
-- ---------------------------------------------------------------------------
create trigger t40_stamp before insert or update on public.months
  for each row execute function public.tg_stamp();
create trigger t90_audit after insert or update or delete on public.months
  for each row execute function public.tg_audit();

create trigger t20_guard_closed before insert or update or delete on public.pay_periods
  for each row execute function public.tg_guard_closed_month();
create trigger t40_stamp before insert or update on public.pay_periods
  for each row execute function public.tg_stamp();
create trigger t90_audit after insert or update or delete on public.pay_periods
  for each row execute function public.tg_audit();

create trigger t10_fill_month before insert or update on public.expenses
  for each row execute function public.tg_expenses_fill_month();
create trigger t20_guard_closed before insert or update or delete on public.expenses
  for each row execute function public.tg_guard_closed_month();
create trigger t30_no_hard_delete before delete on public.expenses
  for each row execute function public.tg_no_hard_delete();
create trigger t40_stamp before insert or update on public.expenses
  for each row execute function public.tg_stamp();
create trigger t90_audit after insert or update or delete on public.expenses
  for each row execute function public.tg_audit();

create trigger t20_guard_closed before insert or update or delete on public.extra_income
  for each row execute function public.tg_guard_closed_month();
create trigger t30_no_hard_delete before delete on public.extra_income
  for each row execute function public.tg_no_hard_delete();
create trigger t40_stamp before insert or update on public.extra_income
  for each row execute function public.tg_stamp();
create trigger t90_audit after insert or update or delete on public.extra_income
  for each row execute function public.tg_audit();

create trigger t40_stamp before insert or update on public.base_expenses
  for each row execute function public.tg_stamp();
create trigger t90_audit after insert or update or delete on public.base_expenses
  for each row execute function public.tg_audit();
