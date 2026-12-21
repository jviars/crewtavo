-- Tavo's memory: short facts and preferences it keeps between chats and reads at the start of every
-- answer in a person's own chat (apps/api/src/assistant-tools/memory.ts, and the note in
-- services/assistantChat.ts questionNote). A personal memory ("Josh prefers metric") is its person's
-- alone. A company memory ("We never mow on Sundays") is read by everyone at the business and written
-- by owners and admins, so it never holds anything only some roles may see.
--
-- Row-level security sees only the new row of an update, so the policies alone would let an owner
-- turn their own personal memory into the company's, or hand a row to someone else, and still pass.
-- A trigger keeps a memory with the business, person and scope it was saved for, and holds each
-- person to 100 personal memories and each business to 100 company ones.
--
-- supabase/tests/assistant_memories_test.sql covers it.

create table public.assistant_memories (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  -- The person a personal memory belongs to; whoever saved a company one.
  user_id uuid not null references auth.users (id) on delete cascade,
  personal boolean not null default true,
  text text not null check (length(text) between 1 and 500 and text = btrim(text, E' \t\r\n')),
  -- The chat Tavo saved it from, when it did; a memory written in Settings has none.
  source_chat_id uuid references public.assistant_chats (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index assistant_memories_company_idx on public.assistant_memories (company_id, personal, created_at desc);
create index assistant_memories_user_idx on public.assistant_memories (user_id);
create index assistant_memories_chat_idx on public.assistant_memories (source_chat_id) where source_chat_id is not null;

-- Trims what's saved, keeps a memory where it was saved, and keeps to the most of each.
create function private.assistant_memory_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_count integer;
begin
  new.text := btrim(new.text, E' \t\r\n');
  if tg_op = 'UPDATE' then
    if new.company_id is distinct from old.company_id or new.user_id is distinct from old.user_id or new.personal is distinct from old.personal then
      raise exception 'A saved memory stays with the person or business it was saved for. Save a new one instead.' using errcode = '42501';
    end if;
    new.created_at := old.created_at;
    new.updated_at := now();
    return new;
  end if;
  -- One save at a time for each person's memories, and for the business's, so two saves at once
  -- can't both take the last place.
  perform pg_advisory_xact_lock(hashtextextended('assistant_memories:' || new.company_id::text || ':' || case when new.personal then new.user_id::text else 'company' end, 0));
  select count(*) into v_count from public.assistant_memories m
  where m.company_id = new.company_id and m.personal = new.personal and (not new.personal or m.user_id = new.user_id);
  if v_count >= 100 then
    raise exception '%', case when new.personal
      then 'You have 100 saved memories, the most Tavo keeps for one person. Delete one you no longer need first.'
      else 'The business has 100 saved memories, the most Tavo keeps. Delete one it no longer needs first.' end
      using errcode = '54000';
  end if;
  return new;
end $$;
revoke all on function private.assistant_memory_rules() from public;

create trigger assistant_memories_rules before insert or update on public.assistant_memories
  for each row execute function private.assistant_memory_rules();

alter table public.assistant_memories enable row level security;

-- A personal memory: its own person, while they're a member of the business. A company memory: read
-- by every member, written by owners and admins (as company skills are). An update is checked on the
-- row as it was and as it would be.
create policy assistant_memories_read on public.assistant_memories for select to authenticated
  using (private.is_member(company_id) and (not personal or user_id = (select auth.uid())));
create policy assistant_memories_insert on public.assistant_memories for insert to authenticated
  with check (
    private.is_member(company_id)
    and user_id = (select auth.uid())
    and (personal or company_id = any ((select private.role_companies('{owner,admin}'))::uuid[]))
  );
create policy assistant_memories_update on public.assistant_memories for update to authenticated
  using (private.is_member(company_id) and ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[]))))
  with check (private.is_member(company_id) and ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[]))));
create policy assistant_memories_delete on public.assistant_memories for delete to authenticated
  using (private.is_member(company_id) and ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[]))));

revoke all on public.assistant_memories from anon;
grant select, insert, update, delete on public.assistant_memories to authenticated;

comment on table public.assistant_memories is 'Tavo''s memory: short facts and preferences read at the start of every answer in a person''s own chat. Personal ones are their person''s alone; company ones are read by everyone at the business and written by owners and admins.';
comment on column public.assistant_memories.user_id is 'The person a personal memory belongs to; whoever saved a company one.';
comment on column public.assistant_memories.source_chat_id is 'The chat Tavo saved it from, if it did.';

select private.fold_member_checks();

notify pgrst, 'reload schema';
