-- Database tests for Tavo in Team chat (20261210110000_tavo_in_team_chat.sql,
-- 20261210120000_tavo_chat_words.sql): someone mentions <@tavo> and the server posts Tavo's reply, a
-- message with no author whose chat_messages.tavo says whose it is. Only the server writes tavo;
-- Tavo's replies mention no one and notify no one; its words growing isn't an edit; the person who
-- asked may delete it (as a manager may) but not edit it; a mention of Tavo reads "@Tavo" in
-- notifications; and the Tavo chat behind a reply goes with it. Its words are never in the message:
-- they're in chat_tavo_words, which the asker reads, and someone else in the channel only when their
-- role, as it is when they read, sees all the asker's does.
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
-- Whether p_user, signed in, reads Tavo's words in reply p_reply.
create function tavochat.reads(p_user uuid, p_reply uuid) returns boolean language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  return exists (select 1 from public.chat_tavo_words where message_id = p_reply);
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
select tavochat.expect_error(format('insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values (%L, %L, null, %L, %L)', :'co', :'general', '', '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "thinking"}'),
  'its state is one of the four');
select tavochat.expect_error(format('insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values (%L, %L, null, %L, %L)', :'co', :'general', '', '{"for": "Toby", "state": "done"}'),
  'it''s for a person, by id');
select tavochat.expect_error(format('insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values (%L, %L, %L, %L, %L)', :'co', :'general', 'fa7a0000-0000-0000-0000-000000000003', '', '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "done"}'),
  'and has no author');
select tavochat.expect_error(format('insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values (%L, %L, null, %L, %L)', :'co', :'general', 'Job 12''s margin is 32%%', '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "done"}'),
  'and holds no words of its own, which everyone in the channel would read');
select tavochat.expect_error(format('insert into public.chat_messages (company_id, channel_id, author_id, body) values (%L, %L, null, %L)', :'co', :'general', ''),
  'an empty message is still turned away when it isn''t Tavo''s');

-- Its words grow as it writes, kept apart from the message: not an edit, and its message mentions no one.
select tavochat.expect_error(format('update public.chat_messages set body = %L where id = %L', 'Two visits today. @everyone', :'reply'), 'not even the server puts its words in the message');
insert into public.chat_tavo_words (message_id, asker, body) values (:'reply', 'fa7a0000-0000-0000-0000-000000000001', 'Two visits today. @everyone <@fa7a0000-0000-0000-0000-000000000003> <@&field_crew>');
update public.chat_messages set tavo = tavo || '{"state": "done", "rev": 1}' where id = :'reply';
select tavochat.check((select asker = 'fa7a0000-0000-0000-0000-000000000005' and company_id = :'co' and channel_id = :'general' from public.chat_tavo_words where message_id = :'reply'),
  'its words are for the person its reply is for, in its channel, whoever the server names');
select tavochat.check((select edited_at is null and body = '' from public.chat_messages where id = :'reply'), 'Tavo writing on isn''t an edit');
select tavochat.check((select mention_users = '{}' and mention_roles = '{}' and not mention_all from public.chat_messages where id = :'reply'), 'Tavo''s reply mentions no one, whatever it says');
select tavochat.check((select tavo ->> 'state' = 'done' from public.chat_messages where id = :'reply'), 'the server moves it on');
select tavochat.check((select count(*) from public.notifications where company_id = :'co') = :notes_before, 'and still notifies no one');
select tavochat.expect_error(format('insert into public.chat_tavo_words (message_id, asker, body) values (%L, %L, %L)', :'asked', 'fa7a0000-0000-0000-0000-000000000005', 'Hi'),
  'words are only ever for a reply of Tavo''s');
-- The files it made go with its words, read under the same rule: a short list of what each is.
update public.chat_tavo_words set files = '[{"name": "Clients.xlsx", "kind": "spreadsheet", "size": 5120, "rows": 64}]' where message_id = :'reply';
select tavochat.check((select files -> 0 ->> 'name' = 'Clients.xlsx' from public.chat_tavo_words where message_id = :'reply'), 'the files it made are kept with its words');
select tavochat.expect_error(format('update public.chat_tavo_words set files = %L where message_id = %L', '{"name": "Clients.xlsx"}', :'reply'), 'its files are a list');
select tavochat.expect_error(format('update public.chat_tavo_words set files = %L where message_id = %L', (select jsonb_agg(jsonb_build_object('name', 'f' || g, 'kind', 'pdf', 'size', 1)) from generate_series(1, 7) g)::text, :'reply'),
  'and a short one, no longer than an answer makes');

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
select tavochat.check(not exists (select 1 from public.chat_tavo_words where message_id = :'reply'), 'and its words go with it');

-- The channel's managers can delete one too.
insert into public.chat_messages (company_id, channel_id, author_id, body, thread_root, also_in_channel, tavo)
  values (:'co', :'general', null, '', :'asked', false, '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "done"}')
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

-- ===== Who reads Tavo's words =================================================================
-- Ana is an admin, Cal a crew lead; Olive is office as "Front desk" (sales and the schedule only), and
-- Bea an admin as "Bookkeeper" (invoices and reports only).
insert into auth.users (id, email, raw_user_meta_data) values
  ('fa7a0000-0000-0000-0000-000000000002', 'ana@tavolawn.test', '{"full_name": "Ana Park"}'),
  ('fa7a0000-0000-0000-0000-000000000004', 'cal@tavolawn.test', '{"full_name": "Cal Reyes"}'),
  ('fa7a0000-0000-0000-0000-000000000007', 'olive@tavolawn.test', '{"full_name": "Olive Grant"}'),
  ('fa7a0000-0000-0000-0000-000000000008', 'bea@tavolawn.test', '{"full_name": "Bea Lund"}');
insert into public.company_roles (company_id, name, base_role, permissions) values (:'co', 'Front desk', 'office', '{sales,schedule}') returning id as front_desk \gset
insert into public.company_roles (company_id, name, base_role, permissions) values (:'co', 'Bookkeeper', 'admin', '{invoices,reports}') returning id as bookkeeper \gset
insert into public.memberships (company_id, user_id, role, role_id) values
  (:'co', 'fa7a0000-0000-0000-0000-000000000002', 'admin', null),
  (:'co', 'fa7a0000-0000-0000-0000-000000000004', 'crew_lead', null),
  (:'co', 'fa7a0000-0000-0000-0000-000000000007', 'office', :'front_desk'),
  (:'co', 'fa7a0000-0000-0000-0000-000000000008', 'admin', :'bookkeeper');

-- Replies in #general for Jo (owner), Dana (office), Olive (Front desk) and Toby (field crew), and one
-- for Toby in his direct conversation with Sid.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
select public.chat_start_direct(:'co', array['fa7a0000-0000-0000-0000-000000000006']::uuid[]) as dm \gset
commit;
insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values
  (:'co', :'general', null, '', '{"for": "fa7a0000-0000-0000-0000-000000000001", "state": "done"}') returning id as jo_reply \gset
insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values
  (:'co', :'general', null, '', '{"for": "fa7a0000-0000-0000-0000-000000000003", "state": "done"}') returning id as dana_reply \gset
insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values
  (:'co', :'general', null, '', '{"for": "fa7a0000-0000-0000-0000-000000000007", "state": "done"}') returning id as olive_reply \gset
insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values
  (:'co', :'general', null, '', '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "done"}') returning id as toby_reply \gset
insert into public.chat_messages (company_id, channel_id, author_id, body, tavo) values
  (:'co', :'dm', null, '', '{"for": "fa7a0000-0000-0000-0000-000000000005", "state": "done"}') returning id as dm_reply \gset
insert into public.chat_tavo_words (message_id, asker, body) values
  (:'jo_reply', 'fa7a0000-0000-0000-0000-000000000001', 'Job 12''s margin is 32%; the parts cost $418.'),
  (:'dana_reply', 'fa7a0000-0000-0000-0000-000000000003', 'Smith owes $1,240 on invoice 5.'),
  (:'olive_reply', 'fa7a0000-0000-0000-0000-000000000007', 'The Smith quote is $2,100.'),
  (:'toby_reply', 'fa7a0000-0000-0000-0000-000000000005', 'Your next visit is 14 Elm St; the gate code is 4471.'),
  (:'dm_reply', 'fa7a0000-0000-0000-0000-000000000005', 'Your pay this week is $612.');

begin;
set local role authenticated;
select tavochat.check(tavochat.reads('fa7a0000-0000-0000-0000-000000000001', :'jo_reply'), 'the owner reads Tavo''s answer to them');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000002', :'jo_reply'), 'an admin doesn''t read the owner''s: some of it may be the owner''s alone');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000003', :'jo_reply'), 'nor does the office');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000004', :'jo_reply') and not tavochat.reads('fa7a0000-0000-0000-0000-000000000005', :'jo_reply'),
  'nor the crew: the owner''s margin and part costs never reach them');

select tavochat.check(tavochat.reads('fa7a0000-0000-0000-0000-000000000003', :'dana_reply'), 'the office reads its own answer');
select tavochat.check(tavochat.reads('fa7a0000-0000-0000-0000-000000000001', :'dana_reply') and tavochat.reads('fa7a0000-0000-0000-0000-000000000002', :'dana_reply'),
  'the owner and an admin read the office''s: they see all it does');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000008', :'dana_reply'), 'an admin whose role leaves out areas the office has doesn''t');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000007', :'dana_reply'), 'nor office staff with fewer areas');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000004', :'dana_reply') and not tavochat.reads('fa7a0000-0000-0000-0000-000000000006', :'dana_reply'),
  'nor a crew lead or field crew');

select tavochat.check(tavochat.reads('fa7a0000-0000-0000-0000-000000000003', :'olive_reply'), 'office staff with every area the Front desk has read its answers');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000008', :'olive_reply'), 'a Bookkeeper, with other areas, doesn''t');

select tavochat.check(tavochat.reads('fa7a0000-0000-0000-0000-000000000005', :'toby_reply'), 'field crew read their own answer');
select tavochat.check(tavochat.reads('fa7a0000-0000-0000-0000-000000000001', :'toby_reply') and tavochat.reads('fa7a0000-0000-0000-0000-000000000002', :'toby_reply'),
  'the owner and an admin read field crew''s');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000006', :'toby_reply'), 'other field crew don''t: they see their own visits, not his');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000004', :'toby_reply'), 'nor a crew lead');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000003', :'toby_reply') and not tavochat.reads('fa7a0000-0000-0000-0000-000000000008', :'toby_reply'),
  'nor the office or a Bookkeeper, whose areas don''t reach what a crew member is assigned');

select tavochat.check(tavochat.reads('fa7a0000-0000-0000-0000-000000000005', :'dm_reply'), 'in a direct conversation, the person who asked reads it');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000006', :'dm_reply'), 'the other person in it doesn''t');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000001', :'dm_reply'), 'and the owner, who can''t see the conversation, doesn''t either');

-- Nobody writes them but the server.
select set_config('request.jwt.claims', '{"sub": "fa7a0000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
select tavochat.expect_error(format('insert into public.chat_tavo_words (message_id, asker, body) values (%L, %L, %L)', :'jo_reply', 'fa7a0000-0000-0000-0000-000000000005', 'Mine now'),
  'a person can''t write Tavo''s words');
update public.chat_tavo_words set body = 'Your next visit is canceled.' where message_id = :'toby_reply';
commit;
select tavochat.check((select body like 'Your next visit is 14 Elm St%' from public.chat_tavo_words where message_id = :'toby_reply'), 'nor change them, even in their own answer');

-- Asked as each person reads: a role given or taken away counts at once.
update public.memberships set role = 'admin' where company_id = :'co' and user_id = 'fa7a0000-0000-0000-0000-000000000006';
begin;
set local role authenticated;
select tavochat.check(tavochat.reads('fa7a0000-0000-0000-0000-000000000006', :'toby_reply'), 'made an admin, Sid reads it');
commit;
update public.memberships set role = 'field_crew' where company_id = :'co' and user_id = 'fa7a0000-0000-0000-0000-000000000006';
update public.memberships set active = false where company_id = :'co' and user_id = 'fa7a0000-0000-0000-0000-000000000002';
begin;
set local role authenticated;
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000006', :'toby_reply'), 'field crew again, he doesn''t');
select tavochat.check(not tavochat.reads('fa7a0000-0000-0000-0000-000000000002', :'toby_reply'), 'and an admin who has left doesn''t either');
commit;
