-- Tavo Bot's Auto: on a bot its person has switched it on for, a change that plainly does what they
-- asked in its conversation is made without a card. Only the API writes it (nobody may update the
-- column themselves), and it's read again before every change made that way.
alter table public.assistant_chats
  add column bot_auto boolean not null default false,
  add constraint assistant_chats_bot_auto_check check (not bot_auto or bot_look is not null);

comment on column public.assistant_chats.bot_auto is 'Auto: what its person plainly asks this bot for is done without a card.';

-- As it was (20261224070000_tavo_ongoing_work.sql), with whether each is on Auto.
drop function public.assistant_bots(uuid);
create function public.assistant_bots(p_company_id uuid)
returns table (id uuid, name text, look text, created_at timestamptz, last_message uuid, last_line text, last_at timestamptz, working boolean, waiting boolean, unread boolean, auto boolean)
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
        and r.updated_at > coalesce(b.bot_seen_at, b.created_at)),
    b.bot_auto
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

notify pgrst, 'reload schema';
