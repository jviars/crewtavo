-- Tavo in Team chat: someone writes "@Tavo" (the <@tavo> token, core chat.ts) in a channel or a direct
-- conversation, and Tavo answers in that message's thread, as the person who asked: their role, areas,
-- limits and AI budget, through the same tools and OKs as Tavo's own chat (routes/chatTavo.ts).
--
--   * chat_messages.tavo marks a reply of Tavo's, which has no author: who asked ("for"), the answer
--     it shows (assistant_messages, which only the asker reads, with the changes waiting for their
--     OK), how far it has got ("state": working, waiting, done, failed), the tools it used ("steps"),
--     its changes in a word each ("changes": label and state, for everyone in the channel), and why it
--     couldn't answer ("note", shown to the asker). Only the server writes it: a person's own message
--     never carries one, and a person's edit, pin or delete never changes it.
--   * Tavo's words grow as it writes and after an OK: that isn't an edit. A reply of Tavo's mentions no
--     one (it could be steered to "@everyone" by what it read), starts empty while it thinks, and
--     sends no notifications of its own: the server tells the person who asked once it has answered.
--   * The person who asked may delete Tavo's reply to them, as a channel's managers may; no one edits it.
--   * A notification about a message with "@Tavo" in it says "@Tavo" (private.chat_plain, as
--     20261130100000_chat_longer_messages.sql).
--   * assistant_chats.chat_message: the reply in Team chat a Tavo chat is for. Such a chat holds one
--     question (the thread, and what was asked) and its answer, and isn't listed on the Assistant page.

alter table public.chat_messages add column tavo jsonb;
alter table public.chat_messages add constraint chat_messages_tavo_check check (
  tavo is null
  or (author_id is null and jsonb_typeof(tavo) = 'object'
      and coalesce(tavo ->> 'for', '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and coalesce(tavo ->> 'state', '') in ('working', 'waiting', 'done', 'failed'))
);

alter table public.assistant_chats add column chat_message uuid;
alter table public.assistant_chats add constraint assistant_chats_chat_message_fkey
  foreign key (company_id, chat_message) references public.chat_messages (company_id, id) on delete cascade;
create index assistant_chats_chat_message_idx on public.assistant_chats (chat_message) where chat_message is not null;

-- Authors edit and delete their own, managers pin and remove anyone's (chat_message_guard says what
-- each may change), and the person who asked Tavo may remove its reply to them.
drop policy chat_messages_update on public.chat_messages;
create policy chat_messages_update on public.chat_messages for update to authenticated
  using (private.chat_can(channel_id, 'see') and (
    author_id = (select auth.uid())
    or (tavo is not null and tavo ->> 'for' = (select auth.uid())::text)
    or private.chat_can(channel_id, 'manage')))
  with check (private.chat_can(channel_id, 'see'));

-- As 20261130100100_chat_checks.sql, with Tavo's replies.
create or replace function private.chat_message_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_author boolean;
  v_asker boolean;
  v_manager boolean;
  v_bad boolean;
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.edited_at := null;
    new.deleted_at := null;
    new.pinned_at := null;
    new.pinned_by := null;
    -- Tavo's replies are the server's to write.
    if v_user is not null then new.tavo := null; end if;
  else
    if v_user is not null then new.tavo := old.tavo; end if;
    if (new.id, new.company_id, new.channel_id, new.author_id, new.created_at) is distinct from (old.id, old.company_id, old.channel_id, old.author_id, old.created_at) then
      raise exception 'A message can''t be moved or reassigned' using errcode = '42501';
    end if;
    if old.deleted_at is not null then
      raise exception 'That message was deleted' using errcode = '42501';
    end if;
    -- A deleted job or replied-to message clears its link here, and only that changes. (The search
    -- columns are worked out from the body after this, so they aren't compared.)
    if ((new.job_id is null and old.job_id is not null) or (new.reply_to is null and old.reply_to is not null))
       and (new.job_id is null or new.job_id = old.job_id) and (new.reply_to is null or new.reply_to = old.reply_to)
       and to_jsonb(new) - '{job_id,reply_to,search_text,search}'::text[] = to_jsonb(old) - '{job_id,reply_to,search_text,search}'::text[] then
      return new;
    end if;
    -- Not null for a message with no author (Tavo's, Crewtavo's own), so it says no.
    v_author := v_user is not null and v_user is not distinct from old.author_id;
    v_asker := v_user is not null and old.tavo is not null and old.tavo ->> 'for' = v_user::text;
    v_manager := v_user is null or private.chat_can(old.channel_id, 'manage');
    if new.deleted_at is not null then
      if not (v_author or v_asker or v_manager) then raise exception 'You can only delete your own messages' using errcode = '42501'; end if;
      new.deleted_at := now();
      new.body := '';
      new.attachments := '[]';
      new.job_id := null;
      new.mention_users := '{}';
      new.mention_roles := '{}';
      new.mention_all := false;
      new.pinned_at := null;
      new.pinned_by := null;
      return new;
    end if;
    if (new.attachments, new.job_id, new.reply_to) is distinct from (old.attachments, old.job_id, old.reply_to) then
      raise exception 'Files and links can''t be changed after sending' using errcode = '42501';
    end if;
    if new.pinned_at is distinct from old.pinned_at then
      if not v_manager then raise exception 'Only people who manage this channel can pin messages' using errcode = '42501'; end if;
      if new.pinned_at is null then new.pinned_by := null; else new.pinned_at := now(); new.pinned_by := v_user; end if;
    else
      new.pinned_by := old.pinned_by;
    end if;
    if new.body is distinct from old.body then
      if v_user is not null and not (v_author and private.chat_can(old.channel_id, 'post')) then
        raise exception 'You can only edit your own messages' using errcode = '42501';
      end if;
      -- Tavo writing on (as it answers, and after an OK) isn't an edit.
      new.edited_at := case when old.tavo is not null and v_user is null then old.edited_at else now() end;
    else
      new.edited_at := old.edited_at;
      new.mention_users := old.mention_users;
      new.mention_roles := old.mention_roles;
      new.mention_all := old.mention_all;
      return new;
    end if;
  end if;

  -- A reply of Tavo's is empty while it thinks.
  if length(trim(new.body)) = 0 and jsonb_array_length(new.attachments) = 0 and new.job_id is null and new.tavo is null then
    raise exception 'Write a message first' using errcode = '23514';
  end if;
  select exists (
    select 1 from jsonb_array_elements(new.attachments) a
    where jsonb_typeof(a) <> 'object'
       or coalesce(a ->> 'path', '') !~ ('^' || new.company_id || '/chat/' || new.channel_id || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(' || private.chat_file_endings() || ')$')
  ) into v_bad;
  if v_bad then
    raise exception 'Files must be uploaded to this channel first' using errcode = '22023';
  end if;
  if new.reply_to is not null and not exists (select 1 from public.chat_messages r where r.id = new.reply_to and r.channel_id = new.channel_id) then
    raise exception 'You can only reply to a message in the same channel' using errcode = '22023';
  end if;
  new := private.chat_read_mentions(new);
  -- Tavo mentions no one: what it read could have steered it to ping the channel.
  if new.tavo is not null then
    new.mention_users := '{}';
    new.mention_roles := '{}';
    new.mention_all := false;
  end if;
  return new;
end $$;

-- Tavo's replies tell no one as they're posted (they start empty, while it thinks): the server tells
-- the person who asked once it has answered (routes/chatTavo.ts).
drop trigger chat_notify_mentions on public.chat_messages;
create trigger chat_notify_mentions after insert on public.chat_messages
  for each row when (new.tavo is null) execute function private.chat_notify_mentions();

-- As 20261130100000_chat_longer_messages.sql, with "@Tavo" for its token.
create or replace function private.chat_plain(p_company uuid, p_body text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v text := replace(p_body, '<@tavo>', '@Tavo');
  r record;
  -- Stands in front of a character a backslash kept as a word, until the marks are taken out.
  v_kept constant text := chr(57344);
begin
  for r in select distinct x[1] as id from regexp_matches(p_body, '<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>', 'g') as t(x) loop
    v := replace(v, '<@' || r.id || '>', '@' || coalesce((select nullif(p.full_name, '') from public.profiles p where p.user_id = r.id::uuid), 'someone'));
  end loop;
  for r in select distinct x[1] as k from regexp_matches(p_body, '<@&([a-z_]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>', 'g') as t(x) loop
    v := replace(v, '<@&' || r.k || '>', '@' || coalesce(private.chat_role_label(p_company, r.k), 'role'));
  end loop;
  -- "\*" is a star, not a mark (core chatInline's escapes).
  v := regexp_replace(v, '\\([][\\`*_~()#>+.!|-])', v_kept || '\1', 'g');
  -- [words](address) keeps its words; bold, strikethrough and code marks go; so do a line's quote
  -- and heading marks.
  v := regexp_replace(v, '\[([^]\n]+)\]\((https?://|mailto:|tel:)[^)[:space:]]+\)', '\1', 'g');
  v := regexp_replace(v, '(?<!' || v_kept || ')(\*\*|__|~~|`)', '', 'g');
  v := regexp_replace(v, '^[ \t]*(>[ \t]?|#{1,3}[ \t]+)', '', 'gn');
  return replace(v, v_kept, '');
end $$;

-- The new policy looks the person's companies up once per query, as every other policy does.
select private.fold_member_checks();
