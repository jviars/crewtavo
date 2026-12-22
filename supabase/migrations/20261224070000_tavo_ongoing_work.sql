-- Ongoing work (part of Tavo's beta): what Tavo keeps up by itself between chats. A repeating
-- scheduled prompt becomes one: it has a name, and notes Tavo leaves itself at the end of each check
-- and reads at the start of the next, so it carries on rather than starting over. Each check is still
-- a chat of its own, which now says which work it's a check of, what came of it in a line, and
-- whether it was quiet: nothing new, so nobody was told and it stays out of the chat list.
--
--   the notes   are never one of Tavo's memories: only this work's own checks read them, and its
--               person can read, change and clear them.
--   the web     is off for new work unless its person turns it on: with nobody there to see, words a
--               client wrote have nowhere to send anything. Prompts scheduled before keep it.
--   weekdays    a rhythm of their own, so a daily check needn't run (or cost) on the weekend.
--
-- The work is kept by a bot of the person's own (Tavo Bot): one lasting chat they text like a
-- coworker, with a name and a face. What they write is in that chat; each check stays a chat of its
-- own, marked as the bot's, and the bot's page shows the two together as one conversation.

alter table public.assistant_scheduled_prompts
  add column title text not null default '' check (length(title) <= 80),
  add column notes text not null default '' check (length(notes) <= 4000),
  add column web boolean not null default false;
update public.assistant_scheduled_prompts set web = true;

alter table public.assistant_scheduled_prompts drop constraint assistant_scheduled_prompts_every_unit_check;
alter table public.assistant_scheduled_prompts add constraint assistant_scheduled_prompts_every_unit_check
  check (every_unit is null or every_unit in ('day', 'weekday', 'week', 'month'));

alter table public.assistant_chats
  add column prompt_id uuid references public.assistant_scheduled_prompts (id) on delete set null,
  add column check_result text not null default '' check (length(check_result) <= 300),
  add column quiet boolean not null default false;
comment on column public.assistant_chats.prompt_id is 'The ongoing work this chat is a check of (assistant_scheduled_prompts, a repeating one).';
comment on column public.assistant_chats.check_result is 'What came of the check, in one line, as Tavo put it.';
comment on column public.assistant_chats.quiet is 'A check with nothing new: its person wasn''t told, and its bot''s conversation leaves it out.';
create index assistant_chats_prompt_idx on public.assistant_chats (prompt_id, created_at desc) where prompt_id is not null;

-- A bot is its lasting chat: bot_id is its own id, its title the bot's name. A chat its work ran in
-- has the bot's id too, and nothing else of a bot's. Deleting the bot takes its work and all of its
-- conversation with it.
alter table public.assistant_chats
  add column bot_id uuid references public.assistant_chats (id) on delete cascade,
  add column bot_look text check (bot_look in ('tavo', 'leaf', 'drop', 'sun', 'stone', 'flower', 'cloud', 'acorn')),
  add column bot_about text not null default '' check (length(bot_about) <= 1000),
  add column bot_seen_at timestamptz,
  add constraint assistant_chats_bot_check check (coalesce(bot_id = id, false) = (bot_look is not null));
comment on column public.assistant_chats.bot_id is 'The bot this chat belongs to: its own id for the bot''s lasting chat, and that chat''s id for one its ongoing work ran in.';
comment on column public.assistant_chats.bot_look is 'A bot''s face. Every person''s first bot is tavo.';
comment on column public.assistant_chats.bot_about is 'What a bot looks after, as it was told.';
comment on column public.assistant_chats.bot_seen_at is 'When its person last had the bot''s conversation open.';
create index assistant_chats_bot_idx on public.assistant_chats (bot_id, created_at desc) where bot_id is not null;
-- One first bot each, however many times its page is opened at once.
create unique index assistant_chats_first_bot_idx on public.assistant_chats (user_id, company_id) where bot_look = 'tavo';

alter table public.assistant_scheduled_prompts
  add column bot_id uuid references public.assistant_chats (id) on delete cascade;
comment on column public.assistant_scheduled_prompts.bot_id is 'The bot that keeps it up. Null for one scheduled before there were bots: its person''s first bot takes it.';
create index assistant_scheduled_prompts_bot_idx on public.assistant_scheduled_prompts (bot_id) where bot_id is not null;

create function private.assistant_scheduled_prompts_own_bot() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.bot_id is not null and not exists (
    select 1 from public.assistant_chats c
    where c.id = new.bot_id and c.bot_id = c.id and c.user_id = new.user_id and c.company_id = new.company_id
  ) then
    raise exception 'That bot isn''t there anymore.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.assistant_scheduled_prompts_own_bot() from public;
create trigger assistant_scheduled_prompts_own_bot before insert or update of bot_id on public.assistant_scheduled_prompts
  for each row execute function private.assistant_scheduled_prompts_own_bot();

-- The person's bots for the list beside the conversation, newest first: the last thing said in each
-- (a message, or what a check came to), whether it's working, waits for its person, or has said
-- something since they last looked. Read as the person, under row-level security.
create function public.assistant_bots(p_company_id uuid)
returns table (id uuid, name text, look text, created_at timestamptz, last_message uuid, last_line text, last_at timestamptz, working boolean, waiting boolean, unread boolean)
language sql stable security invoker set search_path = '' as $$
  select b.id, b.title, b.bot_look, b.created_at, m.id, coalesce(m.check_result, ''), coalesce(m.created_at, b.created_at),
    exists (
      select 1 from public.assistant_chats c join public.assistant_runs r on r.chat_id = c.id
      where c.bot_id = b.id and r.status = 'running'),
    exists (
      select 1 from public.assistant_chats c join public.assistant_messages w on w.chat_id = c.id
      where c.bot_id = b.id and w.state = 'waiting' and w.current),
    exists (
      select 1 from public.assistant_chats c join public.assistant_runs r on r.chat_id = c.id
      where c.bot_id = b.id and not c.quiet and r.status in ('done', 'failed', 'paused')
        and r.updated_at > coalesce(b.bot_seen_at, b.created_at))
  from public.assistant_chats b
  left join lateral (
    select l.id, l.created_at, c.check_result
    from public.assistant_chats c
    cross join lateral (
      select x.id, x.created_at from public.assistant_messages x
      where x.chat_id = c.id and x.current and (c.id = b.id or x.role = 'assistant') and (x.role = 'user' or x.state <> 'working')
      order by x.created_at desc, x.id desc limit 1
    ) l
    where c.bot_id = b.id and not c.quiet
    order by l.created_at desc limit 1
  ) m on true
  where b.user_id = (select auth.uid()) and b.company_id = p_company_id and b.bot_id = b.id
  order by coalesce(m.created_at, b.created_at) desc;
$$;
revoke all on function public.assistant_bots(uuid) from public;
revoke all on function public.assistant_bots(uuid) from anon;
grant execute on function public.assistant_bots(uuid) to authenticated;

-- Removed, it takes its quiet checks with it: they're shown nowhere, so nobody could find them to
-- delete. The checks its person was told about stay in its bot's conversation. After the row is gone,
-- when prompt_id has been set null: before that, deleting its last check would change the very row
-- being deleted (last_chat_id), which Postgres refuses.
create or replace function private.assistant_scheduled_prompts_quiet_checks() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.assistant_chats where user_id = old.user_id and company_id = old.company_id and quiet and prompt_id is null;
  return null;
end $$;
revoke all on function private.assistant_scheduled_prompts_quiet_checks() from public;
create trigger assistant_scheduled_prompts_quiet_checks after delete on public.assistant_scheduled_prompts
  for each row execute function private.assistant_scheduled_prompts_quiet_checks();

-- Its name, notes and use of the web are its person's too: an owner or admin may only turn someone
-- else's off, or remove it.
create or replace function private.assistant_scheduled_prompts_who_changes() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
begin
  if v_me is null then
    return new;
  end if;
  if new.user_id is distinct from old.user_id or new.company_id is distinct from old.company_id then
    raise exception 'Ongoing work stays with the person who set it up.' using errcode = '22023';
  end if;
  if old.user_id <> v_me and (
    (new.active and not old.active)
    or (new.prompt, new.timezone, new.fire_at, new.every_unit, new.time_of_day, new.last_fired_at, new.last_chat_id, new.title, new.notes, new.web, new.bot_id)
       is distinct from (old.prompt, old.timezone, old.fire_at, old.every_unit, old.time_of_day, old.last_fired_at, old.last_chat_id, old.title, old.notes, old.web, old.bot_id)
  ) then
    raise exception 'Only the person who set up this ongoing work can change it. You can pause it or remove it.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.assistant_scheduled_prompts_who_changes() from public;

-- As it was, in the words it's known by now.
create or replace function private.assistant_scheduled_prompts_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('assistant-prompts:' || new.company_id::text || ':' || new.user_id::text, 0));
  if (select count(*) from public.assistant_scheduled_prompts p where p.company_id = new.company_id and p.user_id = new.user_id) >= 20 then
    raise exception 'Tavo can keep up 20 pieces of ongoing work for you. Remove one you no longer need first.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.assistant_scheduled_prompts_cap() from public;

-- The claim as it was (20261224010400_assistant_prompts_rhythm.sql), with weekdays: a day at a time
-- to the first one ahead that isn't a Saturday or Sunday where the work is.
create or replace function public.assistant_prompts_claim(p_limit integer default 20)
returns setof public.assistant_scheduled_prompts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_due public.assistant_scheduled_prompts;
  v_base date;
  v_step interval;
  v_steps integer;
  v_day date;
  v_next timestamptz;
  v_claimed public.assistant_scheduled_prompts;
begin
  for v_due in
    select *
    from public.assistant_scheduled_prompts
    where active and fire_at <= now()
    order by fire_at
    limit greatest(p_limit, 1)
    for update skip locked
  loop
    if v_due.every_unit is null then
      v_next := v_due.fire_at;
    else
      begin
        v_base := (v_due.fire_at at time zone v_due.timezone)::date;
        v_step := case v_due.every_unit when 'week' then interval '1 week' when 'month' then interval '1 month' else interval '1 day' end;
        -- Each step counted from when it was due (base + n steps), not from the step before.
        v_steps := 1;
        loop
          v_day := (v_base + v_steps * v_step)::date;
          v_next := (v_day::text || ' ' || v_due.time_of_day::text)::timestamp at time zone v_due.timezone;
          exit when v_steps >= 4000 or (v_next > now() and (v_due.every_unit <> 'weekday' or extract(isodow from v_day) < 6));
          v_steps := v_steps + 1;
        end loop;
      exception when others then
        -- A repeating prompt whose next time can't be worked out (a zone this server can't read)
        -- is turned off and not handed out; the others go on.
        update public.assistant_scheduled_prompts set active = false, updated_at = now() where id = v_due.id;
        continue;
      end;
    end if;
    update public.assistant_scheduled_prompts p
    set fire_at = v_next,
      active = v_due.every_unit is not null,
      last_fired_at = now(),
      updated_at = now()
    where p.id = v_due.id
    returning p.* into v_claimed;
    return next v_claimed;
  end loop;
end $$;
revoke all on function public.assistant_prompts_claim(integer) from public;
revoke all on function public.assistant_prompts_claim(integer) from anon;
revoke all on function public.assistant_prompts_claim(integer) from authenticated;
grant execute on function public.assistant_prompts_claim(integer) to service_role;
