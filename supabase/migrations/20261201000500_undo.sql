-- Undo ("Deshacer") and restore ("Restaurar") of one recorded change.
--
-- undo_change(p_change_id) reverts one `changes` row. It is SECURITY INVOKER, so the
-- caller's privileges and RLS apply and the closed-month guards reject undoing anything
-- in a closed month. The revert is an ordinary write, so the audit trigger records it
-- like any other change; changes.undo_of links that new row to the change it undid.
--
-- What each action does:
--   updated  -> writes back the `before` value of ONLY the fields that change modified.
--               Refused when any of those fields has been changed again since (its
--               current value is not the change's `after` value): undoing would clobber a
--               newer edit. Undo the newer change first. Fields of other changes are kept.
--   deleted  -> restores the row (deleted_at = null). Refused if it is not deleted now.
--   restored -> soft-deletes the row again. Refused if it is deleted now.
--   created  -> expenses / extra_income: soft delete. base_expenses: deactivate
--               (active = false). Refused if already deleted / inactive.
--               months / pay_periods: not supported (a month is not removed by undo).
-- Derived or bookkeeping columns are never written back: id, created_at, created_by,
-- updated_at, closed_by (stamped by the close guard), base_synced (maintained by trigger).
-- Returns the id of the `changes` row written by the undo.

alter table public.changes add column undo_of bigint references public.changes (id);
create index changes_undo_of_idx on public.changes (undo_of);

-- Same audit function, plus undo_of from the transaction-local setting that
-- undo_change sets. An app role cannot set it (no SQL access through the API), and
-- a forged value would only mislabel the caller's own write.
create or replace function public.tg_audit() returns trigger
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

  insert into public.changes (month_id, table_name, row_id, action, before, after, changed_by, undo_of)
  values (
    case when tg_table_name = 'months' then (v_row ->> 'id')::uuid
         else (v_row ->> 'month_id')::uuid end,   -- null for base_expenses (no month_id key)
    tg_table_name,
    (v_row ->> 'id')::uuid,
    v_action,
    v_old,
    v_new,
    auth.uid(),
    nullif(current_setting('budget.undo_of', true), '')::bigint);
  return null;
end;
$$;

revoke execute on function public.tg_audit() from public, anon, authenticated;

create function public.undo_change(p_change_id bigint) returns bigint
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
  v_skip     constant text[] := array['id', 'created_at', 'created_by', 'updated_at', 'closed_by', 'base_synced'];
begin
  select * into c from public.changes where id = p_change_id;   -- RLS: members only
  if not found then
    raise exception 'change % not found', p_change_id using errcode = 'no_data_found';
  end if;

  v_table := c.table_name;
  if v_table not in ('months', 'pay_periods', 'expenses', 'extra_income', 'base_expenses') then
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
    if v_table in ('expenses', 'extra_income') then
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

revoke execute on function public.undo_change(bigint) from public, anon, authenticated;
grant execute on function public.undo_change(bigint) to authenticated;
