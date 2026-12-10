-- Tavo in Team chat answers as the person who asked (20261210110000_tavo_in_team_chat.sql), so its
-- words can hold what only they may see: a job's margin, a part's cost, someone's pay. Everyone in the
-- channel reads its reply, so the words aren't in the reply itself:
--
--   * chat_tavo_words holds them, one row for each reply of Tavo's, written only by the server. They're
--     read by the person who asked, and by someone else who can see the channel only when they can see
--     in Crewtavo all that the asker can (private.chat_tavo_covers). That's asked as each person reads,
--     so someone who joins the channel later, or whose role changes, sees what their role allows now.
--     Everyone else sees that Tavo answered, and not what it said.
--   * A reply of Tavo's keeps no words in its body (chat_messages_tavo_body_check), so nothing that
--     reads messages (search, previews, notifications, threads) can show them to the wrong person.
--   * Deleting the reply takes its words with it, as a voice note's transcript goes with its message.

create table public.chat_tavo_words (
  company_id uuid not null,
  channel_id uuid not null,
  message_id uuid primary key,
  -- Who asked (the reply's tavo ->> 'for'): set from the reply, never chosen.
  asker uuid not null,
  body text not null default '' check (length(body) <= 20000),
  updated_at timestamptz not null default now(),
  foreign key (company_id, message_id) references public.chat_messages (company_id, id) on delete cascade,
  foreign key (company_id, channel_id) references public.chat_channels (company_id, id) on delete cascade
);
create index chat_tavo_words_channel_idx on public.chat_tavo_words (channel_id);

-- Whether p_reader can see in Crewtavo all that p_asker can: the same person; an owner; an admin with
-- the built-in admin access (all but what's the owner's alone); or, between admins and office staff,
-- someone at the same level or above with every area the asker has. Field crew, crew leads and
-- estimators see records by what they're assigned, which no list of areas covers, so only an owner or
-- an admin sees what they do.
create function private.chat_tavo_covers(p_company uuid, p_reader uuid, p_asker uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_reader is not null and (p_reader = p_asker or coalesce((
    select case
      when r.role = 'owner' then true
      when a.role is null or a.role = 'owner' then false
      when r.role = 'admin' and r.role_id is null then true
      when r.role in ('admin', 'office') and a.role in ('admin', 'office') and (r.role = 'admin' or a.role = 'office') then
        coalesce(rr.permissions, private.level_permissions(r.role)) @> coalesce(ar.permissions, private.level_permissions(a.role))
      else false
    end
    from public.memberships r
    left join public.company_roles rr on rr.id = r.role_id
    left join public.memberships a on a.company_id = r.company_id and a.user_id = p_asker
    left join public.company_roles ar on ar.id = a.role_id
    where r.company_id = p_company and r.user_id = p_reader and r.active
  ), false))
$$;

alter table public.chat_tavo_words enable row level security;
create policy chat_tavo_words_read on public.chat_tavo_words for select to authenticated
  using (
    private.chat_can(channel_id, 'see')
    and exists (select 1 from public.chat_messages m where m.id = message_id and m.deleted_at is null)
    and private.chat_tavo_covers(company_id, (select auth.uid()), asker)
  );

-- The words belong to a reply of Tavo's, in its channel, for the person it answers.
create function private.chat_tavo_words_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select m.company_id, m.channel_id, (m.tavo ->> 'for')::uuid into new.company_id, new.channel_id, new.asker
  from public.chat_messages m
  where m.id = new.message_id and m.tavo is not null and m.deleted_at is null;
  if new.asker is null then raise exception 'Those words aren''t for a reply of Tavo''s' using errcode = '22023'; end if;
  new.updated_at := now();
  return new;
end $$;
create trigger chat_tavo_words_guard before insert or update on public.chat_tavo_words
  for each row execute function private.chat_tavo_words_guard();

create function private.chat_tavo_words_follow_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.chat_tavo_words w where w.message_id = new.id;
  return null;
end $$;
create trigger chat_tavo_words_follow_delete after update of deleted_at on public.chat_messages
  for each row when (new.deleted_at is not null and old.deleted_at is null and new.tavo is not null)
  execute function private.chat_tavo_words_follow_delete();

revoke all on function private.chat_tavo_covers(uuid, uuid, uuid), private.chat_tavo_words_guard(), private.chat_tavo_words_follow_delete() from public;
-- The read rule asks it as the person reading.
grant execute on function private.chat_tavo_covers(uuid, uuid, uuid) to authenticated, service_role;

-- Replies written before this keep their words, now where only the right people read them.
insert into public.chat_tavo_words (company_id, channel_id, message_id, asker, body)
select company_id, channel_id, id, (tavo ->> 'for')::uuid, left(body, 20000)
from public.chat_messages where tavo is not null and deleted_at is null;
update public.chat_messages set body = '' where tavo is not null and body <> '';

alter table public.chat_messages add constraint chat_messages_tavo_body_check check (tavo is null or body = '');
