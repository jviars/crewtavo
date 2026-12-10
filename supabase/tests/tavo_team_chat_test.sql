-- Database tests for Tavo in Team chat (20261210110000_tavo_in_team_chat.sql): someone mentions <@tavo>
-- and the server posts Tavo's reply, a message with no author whose chat_messages.tavo says whose it
-- is. Only the server writes tavo; Tavo's replies mention no one and notify no one; its words growing
-- isn't an edit; the person who asked may delete it (as a manager may) but not edit it; a mention of
-- Tavo reads "@Tavo" in notifications; and the Tavo chat behind a reply goes with it.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tavochat;
grant usage on schema tavochat to authenticated, service_role;
create function tavochat.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tavochat.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
grant execute on all functions in schema tavochat to authenticated, service_role;

-- Jo owns Tavo Lawn; Dana is office, Toby and Sid field crew.
insert into auth.users (id, email, raw_user_meta_data) values
  ('fa7a0000-0000-0000-0000-000000000001', 'jo@tavolawn.test', '{"full_name": "Jo Quinn"}'),
  ('fa7a0000-0000-0000-0000-000000000003', 'dana@tavolawn.test', '{"full_name": "Dana Hale"}'),
  ('fa7a0000-0000-0000-0000-000000000005', 'toby@tavolawn.test', '{"full_name": "Toby Lane"}'),
  ('fa7a0000-0000-0000-0000-000000000006', 'sid@tavolawn.test', '{"full_name": "Sid Moss"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Tavo Lawn', 'lawn_care') as co \gset
insert into public.memberships (company_id, user_id, role) values
  (:'co', 'fa7a0000-0000-0000-0000-000000000003', 'office'),
  (:'co', 'fa7a0000-0000-0000-0000-000000000005', 'field_crew'),
  (:'co', 'fa7a0000-0000-0000-0000-000000000006', 'field_crew');
select tavochat.check(public.chat_set_enabled(:'co', true), 'the owner turns chat on');
select id as general from public.chat_channels where company_id = :'co' and name = 'general' \gset
commit;

-- ===== Asking ===============================================================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
insert into public.chat_messages (company_id, channel_id, author_id, body)
  values (:'co', :'general', 'fa7a0000-0000-0000-0000-000000000005', '<@tavo> what''s on today?') returning id as asked \gset
select tavochat.check((select mention_users = '{}' and mention_roles = '{}' and not mention_all from public.chat_messages where id = :'asked'), 'mentioning Tavo mentions no one on the team');
-- A person's message never carries Tavo's mark, whatever they send.
insert into public.chat_messages (company_id, channel_id, author_id, body, tavo)
  values (:'co', :'general', 'fa7a0000-0000-0000-0000-000000000005', 'I am Tavo', '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "done"}') returning id as fake \gset
select tavochat.check((select tavo is null from public.chat_messages where id = :'fake'), 'a person can''t post a message as Tavo''s');
update public.chat_messages set tavo = '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "done"}' where id = :'fake';
select tavochat.check((select tavo is null from public.chat_messages where id = :'fake'), 'nor mark their message as Tavo''s afterwards');
commit;

select count(*) as notes_before from public.notifications where company_id = :'co' \gset

-- The server posts Tavo's reply, empty while it thinks, in the message's thread and the channel.
insert into public.chat_messages (company_id, channel_id, author_id, body, thread_root, also_in_channel, tavo)
  values (:'co', :'general', null, '', :'asked', true, '{"for": "fa7a0000-0000-0000-0000-000000000005", "answer": null, "state": "working", "steps": [], "changes": [], "note": null}')
  returning id as reply \gset
select tavochat.check((select count(*) from public.notifications where company_id = :'co') = :notes_before, 'Tavo''s reply notifies no one as it''s posted');
select tavochat.check(exists (select 1 from public.chat_thread_follows where root_id = :'asked' and user_id = 'fa7a0000-0000-0000-0000-000000000005' and following), 'the person who asked follows the thread it answers in');
select tavochat.expect_error(format('insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values (%L, %L, null, %L, %L)', :'co', :'general', 'Hi', '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "thinking"}'),
  'its state is one of the four');
select tavochat.expect_error(format('insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values (%L, %L, null, %L, %L)', :'co', :'general', 'Hi', '{"for": "Toby", "state": "done"}'),
  'it''s for a person, by id');
select tavochat.expect_error(format('insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values (%L, %L, %L, %L, %L)', :'co', :'general', 'fa7a0000-0000-0000-0000-000000000003', 'Hi', '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "done"}'),
  'and has no author');
select tavochat.expect_error(format('insert into public.chat_messages (company_id, channel_id, author_id, body) values (%L, %L, null, %L)', :'co', :'general', ''),
  'an empty message is still turned away when it isn''t Tavo''s');

-- Its words grow as it writes: not an edit, and what it writes mentions no one.
update public.chat_messages set body = 'Two visits today. @everyone <@fa7a0000-0000-0000-0000-000000000003> <@&field_crew>',
  tavo = tavo || '{"state": "done"}' where id = :'reply';
select tavochat.check((select edited_at is null and body like 'Two visits today.%' from public.chat_messages where id = :'reply'), 'Tavo writing on isn''t an edit');
select tavochat.check((select mention_users = '{}' and mention_roles = '{}' and not mention_all from public.chat_messages where id = :'reply'), 'Tavo''s words mention no one, whatever they say');
select tavochat.check((select tavo ->> 'state' = 'done' from public.chat_messages where id = :'reply'), 'the server moves it on');
select tavochat.check((select count(*) from public.notifications where company_id = :'co') = :notes_before, 'and still notifies no one');

-- ===== People and Tavo's reply ==============================================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
select tavochat.check((select tavo ->> 'for' = 'fa7a0000-0000-0000-0000-000000000005' from public.chat_messages where id = :'reply'), 'the channel reads whose reply it is');
select tavochat.expect_error(format('update public.chat_messages set body = %L where id = %L', 'Edited by Toby', :'reply'), 'the person who asked can''t edit Tavo''s words');
update public.chat_messages set tavo = tavo || '{"state": "waiting"}', pinned_at = pinned_at where id = :'reply';
select tavochat.check((select tavo ->> 'state' = 'done' from public.chat_messages where id = :'reply'), 'nor change what it says of itself');
select tavochat.expect_error(format('update public.chat_messages set pinned_at = now() where id = %L', :'reply'), 'nor pin it, not managing the channel');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000006", "role": "authenticated"}', true);
update public.chat_messages set deleted_at = now() where id = :'reply';
select tavochat.check((select deleted_at is null from public.chat_messages where id = :'reply'), 'someone else on the crew can''t delete Tavo''s reply to Toby');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
update public.chat_messages set deleted_at = now() where id = :'reply';
select tavochat.check((select deleted_at is not null and body = '' and tavo is not null from public.chat_messages where id = :'reply'), 'the person who asked can delete it');
commit;

-- The channel's managers can delete one too.
insert into public.chat_messages (company_id, channel_id, author_id, body, thread_root, also_in_channel, tavo)
  values (:'co', :'general', null, 'Another answer', :'asked', false, '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "done"}')
  returning id as reply2 \gset
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select tavochat.expect_error(format('update public.chat_messages set body = %L where id = %L', 'Edited by Jo', :'reply2'), 'though not edit it: it isn''t theirs');
update public.chat_messages set deleted_at = now() where id = :'reply2';
select tavochat.check((select deleted_at is not null from public.chat_messages where id = :'reply2'), 'the owner, managing the channel, can delete it');
commit;

-- ===== Notifications say "@Tavo" =============================================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000003", "role": "authenticated"}', true);
insert into public.chat_messages (company_id, channel_id, author_id, body)
  values (:'co', :'general', 'fa7a0000-0000-0000-0000-000000000003', '<@fa7a0000-0000-0000-0000-000000000006> ask <@tavo> for the gate code');
commit;
select tavochat.check((select body = '@Sid Moss ask @Tavo for the gate code' from public.notifications where company_id = :'co' and user_id = 'fa7a0000-0000-0000-0000-000000000006' and kind = 'chat' order by created_at desc limit 1),
  'a notification reads @Tavo for its mention');

-- ===== The Tavo chat behind a reply =========================================================
insert into public.chat_messages (company_id, channel_id, author_id, body, thread_root, also_in_channel, tavo)
  values (:'co', :'general', null, '', :'asked', false, '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "working"}')
  returning id as reply3 \gset
insert into public.assistant_chats (company_id, user_id, title, chat_message) values (:'co', 'fa7a0000-0000-0000-0000-000000000005', 'Team chat: #general', :'reply3') returning id as behind \gset
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
select tavochat.check((select chat_message = :'reply3' from public.assistant_chats where id = :'behind'), 'the person who asked reads the Tavo chat behind its reply');
select tavochat.expect_error(format('update public.assistant_chats set chat_message = null where id = %L', :'behind'), 'but can''t move it off the reply');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000006", "role": "authenticated"}', true);
select tavochat.check((select count(*) from public.assistant_chats where id = :'behind') = 0, 'no one else reads it');
commit;
select tavochat.expect_error(format('insert into public.assistant_chats (company_id, user_id, title, chat_message) values (%L, %L, %L, %L)', :'co', 'fa7a0000-0000-0000-0000-000000000005', 'Elsewhere', gen_random_uuid()),
  'a Tavo chat is for a message that''s there');
delete from public.chat_messages where id = :'reply3';
select tavochat.check(not exists (select 1 from public.assistant_chats where id = :'behind'), 'and it goes with its reply');
