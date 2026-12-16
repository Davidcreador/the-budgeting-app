-- "Asistente": a finance helper that talks to the Claude API through the `assistant` Edge
-- Function (supabase/functions/assistant). The function holds the API key; the app runs the
-- conversation and the assistant's tools with the signed-in person's own session, so every
-- change it makes goes through the same rules, history and undo as a change made by hand.
--
-- Stored here:
--   assistant_conversations  one person's conversation (the API transcript as JSON)
--   assistant_memory         what the assistant was asked to remember (shared by the household)
--   assistant_usage          tokens and estimated cost of every model call (written by the function)
--   assistant_settings       one row: the monthly spending cap and "apply without asking"
-- None of this is budget data: nothing is written to `changes`.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table public.assistant_conversations (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles (id) default auth.uid(),
  -- The conversation exactly as it is sent to the model (user, assistant and tool messages).
  messages   jsonb not null default '[]'::jsonb,
  -- What each proposed change said it would do, by tool call id (shown on screen).
  descriptions jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Set when the person starts a new conversation; the latest open one is the current one.
  closed_at  timestamptz,
  constraint assistant_conversations_messages_array check (jsonb_typeof(messages) = 'array')
);
create index assistant_conversations_owner on public.assistant_conversations (owner_id, created_at desc);

create table public.assistant_memory (
  id         uuid primary key default gen_random_uuid(),
  content    text not null,
  created_by uuid references public.profiles (id) default auth.uid(),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint assistant_memory_content_length check (char_length(btrim(content)) between 1 and 500)
);

create table public.assistant_usage (
  id                 bigint generated always as identity primary key,
  created_at         timestamptz not null default now(),
  user_id            uuid references public.profiles (id) default auth.uid(),
  model              text not null,
  input_tokens       integer not null default 0 check (input_tokens >= 0),
  output_tokens      integer not null default 0 check (output_tokens >= 0),
  cache_read_tokens  integer not null default 0 check (cache_read_tokens >= 0),
  cache_write_tokens integer not null default 0 check (cache_write_tokens >= 0),
  -- Estimated from the public price list at the time of the call.
  cost_usd           numeric(10, 4) not null default 0 check (cost_usd >= 0)
);
create index assistant_usage_created on public.assistant_usage (created_at);

create table public.assistant_settings (
  id              boolean primary key default true,
  monthly_cap_usd numeric(8, 2) not null default 15,
  -- false: the assistant proposes each change and a person approves it.
  auto_apply      boolean not null default false,
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.profiles (id),
  constraint assistant_settings_one_row check (id),
  constraint assistant_settings_cap_range check (monthly_cap_usd between 0 and 500)
);
insert into public.assistant_settings (id) values (true);

-- ---------------------------------------------------------------------------
-- Rules
-- ---------------------------------------------------------------------------
create function public.tg_assistant_stamp() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  if tg_table_name = 'assistant_settings' then
    new.updated_by := auth.uid();
  elsif tg_table_name = 'assistant_conversations' then
    new.owner_id := old.owner_id;
  end if;
  return new;
end;
$$;

create trigger t10_stamp before update on public.assistant_conversations
  for each row execute function public.tg_assistant_stamp();
create trigger t10_stamp before update on public.assistant_settings
  for each row execute function public.tg_assistant_stamp();

-- Who wrote a usage row or a memory is the signed-in person, whatever the request says.
create function public.tg_assistant_author() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_table_name = 'assistant_usage' then
    new.user_id := auth.uid();
    new.created_at := now();
  elsif tg_table_name = 'assistant_memory' then
    new.created_by := auth.uid();
  else
    new.owner_id := auth.uid();
  end if;
  return new;
end;
$$;

create trigger t10_author before insert on public.assistant_usage
  for each row execute function public.tg_assistant_author();
create trigger t10_author before insert on public.assistant_memory
  for each row execute function public.tg_assistant_author();
create trigger t10_author before insert on public.assistant_conversations
  for each row execute function public.tg_assistant_author();

-- The signed-in person's current conversation; a new empty one when there is none.
create function public.assistant_current_conversation() returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select c.id into v_id from public.assistant_conversations c
  where c.owner_id = auth.uid() and c.closed_at is null
  order by c.created_at desc limit 1;
  if v_id is null then
    insert into public.assistant_conversations default values returning id into v_id;
  end if;
  return v_id;
end;
$$;

-- "Nueva conversación": closes the open ones and starts an empty one.
create function public.assistant_new_conversation() returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  update public.assistant_conversations set closed_at = now()
  where owner_id = auth.uid() and closed_at is null;
  insert into public.assistant_conversations default values returning id into v_id;
  return v_id;
end;
$$;

-- The cap, the mode and what this calendar month (Costa Rica time) has cost so far.
create view public.assistant_status with (security_invoker = true) as
select
  s.monthly_cap_usd,
  s.auto_apply,
  coalesce((
    select sum(u.cost_usd) from public.assistant_usage u
    where u.created_at >= (date_trunc('month', now() at time zone 'America/Costa_Rica') at time zone 'America/Costa_Rica')
  ), 0)::numeric(10, 4) as spent_usd
from public.assistant_settings s;

-- ---------------------------------------------------------------------------
-- Privileges and row level security: household members only, no deletes.
-- A conversation is its owner's; memory, usage and settings are the household's.
-- ---------------------------------------------------------------------------
revoke all on public.assistant_conversations, public.assistant_memory, public.assistant_usage,
              public.assistant_settings, public.assistant_status
  from public, anon, authenticated;
grant select, insert, update on public.assistant_conversations, public.assistant_memory to authenticated;
grant select, insert on public.assistant_usage to authenticated;
grant select, update on public.assistant_settings to authenticated;
grant select on public.assistant_status to authenticated;

alter table public.assistant_conversations enable row level security;
alter table public.assistant_memory        enable row level security;
alter table public.assistant_usage         enable row level security;
alter table public.assistant_settings      enable row level security;

create policy assistant_conversations_select on public.assistant_conversations
  for select to authenticated using (public.is_household_member() and owner_id = auth.uid());
create policy assistant_conversations_insert on public.assistant_conversations
  for insert to authenticated with check (public.is_household_member());
create policy assistant_conversations_update on public.assistant_conversations
  for update to authenticated
  using (public.is_household_member() and owner_id = auth.uid())
  with check (public.is_household_member() and owner_id = auth.uid());

create policy assistant_memory_select on public.assistant_memory
  for select to authenticated using (public.is_household_member());
create policy assistant_memory_insert on public.assistant_memory
  for insert to authenticated with check (public.is_household_member());
create policy assistant_memory_update on public.assistant_memory
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

create policy assistant_usage_select on public.assistant_usage
  for select to authenticated using (public.is_household_member());
create policy assistant_usage_insert on public.assistant_usage
  for insert to authenticated with check (public.is_household_member());

create policy assistant_settings_select on public.assistant_settings
  for select to authenticated using (public.is_household_member());
create policy assistant_settings_update on public.assistant_settings
  for update to authenticated using (public.is_household_member()) with check (public.is_household_member());

revoke execute on function
  public.tg_assistant_stamp(), public.tg_assistant_author(),
  public.assistant_current_conversation(), public.assistant_new_conversation()
  from public, anon, authenticated;
grant execute on function
  public.assistant_current_conversation(), public.assistant_new_conversation()
  to authenticated;
