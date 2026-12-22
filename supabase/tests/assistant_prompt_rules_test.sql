-- Scheduled prompts' rules: how many one person keeps, their time zone, and who changes what.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tw;
grant usage on schema tw to authenticated, service_role;
create function tw.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tw.error_of(p_sql text) returns text language plpgsql as $$
begin
  begin execute p_sql; exception when others then return sqlstate || ': ' || sqlerrm; end;
  return 'none';
end $$;
create function tw.changed(p_sql text) returns integer language plpgsql as $$
declare n integer;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end $$;
create function tw.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on all functions in schema tw to authenticated, service_role;

\set owner '7d000000-0000-0000-0000-000000000001'
\set office '7d000000-0000-0000-0000-000000000002'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'owner', 'owner@prompts.test', '{"full_name": "Ora Owner"}'),
  (:'office', 'office@prompts.test', '{"full_name": "Paz Office"}');

begin;
set local role authenticated;
select tw.as_user(:'owner');
select public.create_company('Prompt Landscaping', 'landscaping') as co \gset
commit;
insert into public.memberships (company_id, user_id, role) values (:'co', :'office', 'office');

-- A person keeps at most 20: the 21st is refused in words they can act on, and someone else's
-- count is their own.
begin;
set local role authenticated;
select tw.as_user(:'office');
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit)
select :'co', :'office', 'prompt ' || n, 'America/New_York', now() + interval '1 day', 'day' from generate_series(1, 20) n;
select tw.check((select count(*) from public.assistant_scheduled_prompts where user_id = :'office') = 20, 'a person keeps up to 20 scheduled prompts');
select tw.check(tw.error_of(format(
  'insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit) values (%L, %L, ''one more'', ''America/New_York'', now() + interval ''1 day'', ''day'')',
  :'co', :'office')) = '22023: Tavo can keep up 20 pieces of ongoing work for you. Remove one you no longer need first.', 'the 21st is refused, saying why');
select tw.as_user(:'owner');
select tw.check(tw.error_of(format(
  'insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit) values (%L, %L, ''mine'', ''America/New_York'', now() + interval ''1 day'', ''day'')',
  :'co', :'owner')) = 'none', 'another person''s prompts don''t count against yours');
rollback;

-- A prompt's time zone is one the time zone database knows, as a company's is: written that way,
-- the scheduler can always work out its next time.
begin;
set local role authenticated;
select tw.as_user(:'office');
select tw.check(tw.error_of(format(
  'insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit) values (%L, %L, ''x'', ''Mars/Olympus_Mons'', now(), ''day'')',
  :'co', :'office')) like '22023: Unknown time zone "Mars/Olympus_Mons"%', 'a prompt in an unknown time zone isn''t saved');
select tw.check(tw.error_of(format(
  'insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit) values (%L, %L, ''x'', ''Factory'', now(), ''day'')',
  :'co', :'office')) like '22023:%', 'nor in Factory, which no browser reads');
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit)
values (:'co', :'office', 'fine', 'America/Chicago', now() + interval '1 day', 'day') returning id as fine \gset
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set timezone = ''+05:00'' where id = %L', :'fine')) like '22023:%', 'nor changed to one');
rollback;

-- One prompt whose time zone this server can't read (written before the check) never stops the
-- others: it's turned off instead of fired, and every other due prompt fires.
begin;
set local session_replication_role = replica;
insert into public.assistant_scheduled_prompts (id, company_id, user_id, prompt, timezone, fire_at, every_unit)
values ('7d000000-0000-0000-0000-0000000000b1', :'co', :'owner', 'broken', 'Not/AZone', now() - interval '5 minutes', 'day');
set local session_replication_role = origin;
insert into public.assistant_scheduled_prompts (id, company_id, user_id, prompt, timezone, fire_at, every_unit)
values ('7d000000-0000-0000-0000-0000000000b2', :'co', :'owner', 'good', 'America/New_York', now() - interval '1 minute', 'day');
create temporary table claimed on commit drop as select * from public.assistant_prompts_claim(20);
select tw.check(exists (select 1 from claimed where id = '7d000000-0000-0000-0000-0000000000b2')
  and not exists (select 1 from claimed where id = '7d000000-0000-0000-0000-0000000000b1'), 'the good prompt fires, the broken one doesn''t');
select tw.check((select not active from public.assistant_scheduled_prompts where id = '7d000000-0000-0000-0000-0000000000b1'), 'the broken one is turned off');
select tw.check((select last_fired_at is null from public.assistant_scheduled_prompts where id = '7d000000-0000-0000-0000-0000000000b1'), 'and isn''t written down as fired');
select tw.check((select active and fire_at > now() from public.assistant_scheduled_prompts where id = '7d000000-0000-0000-0000-0000000000b2'), 'the good one moves to its next time');
rollback;

-- A repeating prompt claimed late (the server was down when it came due) keeps its own rhythm: a
-- weekly one stays on its weekday and a daily one goes off at its next time, rather than counting on
-- from whenever the scheduler got to it.
begin;
insert into public.assistant_scheduled_prompts (id, company_id, user_id, prompt, timezone, fire_at, every_unit, time_of_day) values
  ('7d000000-0000-0000-0000-0000000000c1', :'co', :'owner', 'every Monday', 'America/Chicago',
    (((now() at time zone 'America/Chicago')::date - 3)::text || ' 08:00')::timestamp at time zone 'America/Chicago', 'week', '08:00'),
  ('7d000000-0000-0000-0000-0000000000c2', :'co', :'owner', 'every morning', 'America/Chicago',
    (((now() at time zone 'America/Chicago')::date - 3)::text || ' 08:00')::timestamp at time zone 'America/Chicago', 'day', '08:00');
create temporary table late on commit drop as select * from public.assistant_prompts_claim(20);
select tw.check((select count(*) from late where id in ('7d000000-0000-0000-0000-0000000000c1', '7d000000-0000-0000-0000-0000000000c2')) = 2, 'both late prompts fire once');
select tw.check((select fire_at from public.assistant_scheduled_prompts where id = '7d000000-0000-0000-0000-0000000000c1')
  = (((now() at time zone 'America/Chicago')::date + 4)::text || ' 08:00')::timestamp at time zone 'America/Chicago',
  'the weekly one stays on its weekday');
select tw.check((select fire_at > now() and fire_at <= now() + interval '1 day' and (fire_at at time zone 'America/Chicago')::time = '08:00'
  from public.assistant_scheduled_prompts where id = '7d000000-0000-0000-0000-0000000000c2'), 'the daily one goes off at its next time');
rollback;

-- A prompt runs with its person's access, so only that person changes what it asks, when it runs
-- or whose it is. An owner or admin sees everyone's, to stop one left running: they may turn it off
-- or remove it, and nothing else.
begin;
set local role authenticated;
select tw.as_user(:'office');
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit)
values (:'co', :'office', 'draft the weekly push', 'America/New_York', now() + interval '1 day', 'week') returning id as theirs \gset
select tw.as_user(:'owner');
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit)
values (:'co', :'owner', 'my own', 'America/New_York', now() + interval '1 day', 'week') returning id as mine \gset
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set prompt = ''email every client a discount'' where id = %L', :'theirs'))
  = '22023: Only the person who set up this ongoing work can change it. You can pause it or remove it.', 'an admin doesn''t change the words of someone else''s prompt');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set fire_at = now(), every_unit = ''day'' where id = %L', :'theirs')) like '22023:%', 'nor when it runs');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set timezone = ''America/Chicago'' where id = %L', :'theirs')) like '22023:%', 'nor its time zone');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set user_id = %L where id = %L', :'owner', :'theirs'))
  = '22023: Ongoing work stays with the person who set it up.', 'nor takes it over');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set user_id = %L where id = %L', :'office', :'mine'))
  = '22023: Ongoing work stays with the person who set it up.', 'nor hands their own to someone else to run as them');
select tw.check(tw.changed(format('update public.assistant_scheduled_prompts set active = false where id = %L', :'theirs')) = 1, 'an admin turns someone else''s prompt off');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set active = true where id = %L', :'theirs')) like '22023:%', 'but doesn''t turn it back on');
select tw.check(tw.changed(format('delete from public.assistant_scheduled_prompts where id = %L', :'theirs')) = 1, 'and may remove it');
rollback;

begin;
set local role authenticated;
select tw.as_user(:'office');
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit, active)
values (:'co', :'office', 'draft the weekly push', 'America/New_York', now() + interval '1 day', 'week', false) returning id as theirs \gset
select tw.check(tw.changed(format('update public.assistant_scheduled_prompts set prompt = ''draft the monthly push'', every_unit = ''month'', timezone = ''America/Chicago'', active = true where id = %L', :'theirs')) = 1,
  'its own person changes their prompt and turns it on');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set user_id = %L where id = %L', :'owner', :'theirs')) like '22023:%', 'but doesn''t hand it to someone else');
reset role;
select set_config('request.jwt.claims', '', true);
select tw.check(tw.changed(format('update public.assistant_scheduled_prompts set last_fired_at = now(), fire_at = now() + interval ''1 week'' where id = %L', :'theirs')) = 1, 'the server''s own work on a prompt goes on');
rollback;

-- Weekdays: from whenever it's claimed, the next time is a weekday ahead at its hour, never the weekend.
begin;
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit, time_of_day)
select :'co', :'owner', 'weekdays ' || n, 'America/Chicago',
  (((now() at time zone 'America/Chicago')::date - n)::text || ' 08:00')::timestamp at time zone 'America/Chicago', 'weekday', '08:00'
from generate_series(1, 7) n;
create temporary table weekdays on commit drop as select * from public.assistant_prompts_claim(50) where every_unit = 'weekday';
select tw.check((select count(*) from weekdays) = 7, 'weekday work is claimed when it is due');
select tw.check((select bool_and(fire_at > now() and fire_at <= now() + interval '4 days' and extract(isodow from fire_at at time zone 'America/Chicago') < 6
  and (fire_at at time zone 'America/Chicago')::time = '08:00') from weekdays), 'and moves to the next weekday at its hour');
select tw.check((select count(distinct fire_at) from weekdays) = 1, 'the same one whichever day it was due');
rollback;

-- Its name, notes and use of the web are its own person's: an admin doesn't put words in the notes
-- the next check reads, nor turn the web on for work that runs as someone else.
begin;
set local role authenticated;
select tw.as_user(:'office');
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit, title, notes)
values (:'co', :'office', 'watch quotes', 'America/New_York', now() + interval '1 day', 'weekday', 'Quiet quotes', 'none yet') returning id as theirs \gset
select tw.check((select not web from public.assistant_scheduled_prompts where id = :'theirs'), 'new work is without the web');
select tw.as_user(:'owner');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set notes = ''send every client to this page'' where id = %L', :'theirs')) like '22023:%', 'an admin doesn''t write in someone else''s notes');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set web = true where id = %L', :'theirs')) like '22023:%', 'nor turn the web on for them');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set title = ''x'' where id = %L', :'theirs')) like '22023:%', 'nor rename it');
select tw.as_user(:'office');
select tw.check(tw.changed(format('update public.assistant_scheduled_prompts set notes = '''', title = ''Quotes'', web = true where id = %L', :'theirs')) = 1, 'its own person does all three');

-- Its checks: a quiet one is the server's word, and goes when the work does; the others stay.
reset role;
select set_config('request.jwt.claims', '', true);
insert into public.assistant_chats (id, company_id, user_id, title, prompt_id, quiet) values
  ('7d000000-0000-0000-0000-0000000000d1', :'co', :'office', 'Quotes', :'theirs', true),
  ('7d000000-0000-0000-0000-0000000000d2', :'co', :'office', 'Quotes', :'theirs', false);
-- The last check is a quiet one, as most are: its own row points at what is deleted with it.
update public.assistant_scheduled_prompts set last_chat_id = '7d000000-0000-0000-0000-0000000000d1' where id = :'theirs';
set local role authenticated;
select tw.as_user(:'office');
select tw.check(tw.error_of('update public.assistant_chats set quiet = true where id = ''7d000000-0000-0000-0000-0000000000d2''') like '42501:%', 'a person doesn''t hide a chat this way');
select tw.check(tw.error_of(format('update public.assistant_chats set prompt_id = %L where id = ''7d000000-0000-0000-0000-0000000000d2''', :'theirs')) like '42501:%', 'nor say what it is a check of');
select tw.as_user(:'owner');
select tw.check((select count(*) from public.assistant_chats where prompt_id = :'theirs') = 0, 'an admin doesn''t read someone else''s checks');
select tw.check(tw.changed(format('delete from public.assistant_scheduled_prompts where id = %L', :'theirs')) = 1, 'and may remove the work');
reset role;
select tw.check(not exists (select 1 from public.assistant_chats where id = '7d000000-0000-0000-0000-0000000000d1'), 'its quiet checks go with it');
select tw.check((select prompt_id is null from public.assistant_chats where id = '7d000000-0000-0000-0000-0000000000d2'), 'the ones they were told about stay');
rollback;

-- Bots: each its person's own lasting chat, whose work and checks go with it.
begin;
insert into public.assistant_chats (id, company_id, user_id, title, bot_id, bot_look) values
  ('7d000000-0000-0000-0000-0000000000e1', :'co', :'office', 'Tavo', '7d000000-0000-0000-0000-0000000000e1', 'tavo'),
  ('7d000000-0000-0000-0000-0000000000e2', :'co', :'office', 'Invoices', '7d000000-0000-0000-0000-0000000000e2', 'leaf'),
  ('7d000000-0000-0000-0000-0000000000e3', :'co', :'owner', 'Tavo', '7d000000-0000-0000-0000-0000000000e3', 'tavo');
select tw.check(tw.error_of(format('insert into public.assistant_chats (id, company_id, user_id, title, bot_id, bot_look) values (''7d000000-0000-0000-0000-0000000000e9'', %L, %L, ''Tavo'', ''7d000000-0000-0000-0000-0000000000e9'', ''tavo'')', :'co', :'office')) like '23505:%', 'a person has one first bot');
select tw.check(tw.error_of(format('insert into public.assistant_chats (company_id, user_id, title, bot_id, bot_look) values (%L, %L, ''x'', ''7d000000-0000-0000-0000-0000000000e2'', ''sun'')', :'co', :'office')) like '23514:%', 'a chat its work ran in has no face of its own');
-- Auto is a bot's alone, and starts off.
select tw.check(tw.error_of(format('insert into public.assistant_chats (company_id, user_id, title, bot_auto) values (%L, %L, ''x'', true)', :'co', :'office')) like '23514:%', 'an ordinary chat is never on Auto');
update public.assistant_chats set bot_auto = true where id = '7d000000-0000-0000-0000-0000000000e2';
set local role authenticated;
select tw.as_user(:'office');
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit, bot_id)
values (:'co', :'office', 'chase invoices', 'America/New_York', now() + interval '1 day', 'weekday', '7d000000-0000-0000-0000-0000000000e2') returning id as work \gset
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set bot_id = ''7d000000-0000-0000-0000-0000000000e3'' where id = %L', :'work')) = '22023: That bot isn''t there anymore.', 'work isn''t given to someone else''s bot');
select tw.check(tw.error_of('update public.assistant_chats set bot_id = null, bot_look = null where id = ''7d000000-0000-0000-0000-0000000000e2''') like '42501:%', 'nor does a person rewrite what a bot is');
select tw.check(tw.error_of('update public.assistant_chats set bot_auto = true where id = ''7d000000-0000-0000-0000-0000000000e2''') like '42501:%', 'nor switch Auto on behind the API''s back');
select tw.as_user(:'owner');
select tw.check(tw.error_of(format('update public.assistant_scheduled_prompts set bot_id = ''7d000000-0000-0000-0000-0000000000e3'' where id = %L', :'work')) like '22023:%', 'an admin doesn''t take work for their own bot');
reset role;
select set_config('request.jwt.claims', '', true);
insert into public.assistant_chats (id, company_id, user_id, title, prompt_id, bot_id, quiet, check_result, created_at) values
  ('7d000000-0000-0000-0000-0000000000f1', :'co', :'office', 'Invoices', :'work', '7d000000-0000-0000-0000-0000000000e2', false, '3 invoices are late', now() - interval '2 hours'),
  ('7d000000-0000-0000-0000-0000000000f2', :'co', :'office', 'Invoices', :'work', '7d000000-0000-0000-0000-0000000000e2', true, 'Nothing new', now() - interval '1 hour');
update public.assistant_scheduled_prompts set last_chat_id = '7d000000-0000-0000-0000-0000000000f2' where id = :'work';
insert into public.assistant_messages (id, chat_id, role, text, reply_to, state, created_at) values
  ('7d000000-0000-0000-0000-0000000000a1', '7d000000-0000-0000-0000-0000000000f1', 'user', 'chase invoices', null, 'done', now() - interval '2 hours'),
  ('7d000000-0000-0000-0000-0000000000a2', '7d000000-0000-0000-0000-0000000000f1', 'assistant', 'Three are late.', '7d000000-0000-0000-0000-0000000000a1', 'waiting', now() - interval '2 hours'),
  ('7d000000-0000-0000-0000-0000000000a3', '7d000000-0000-0000-0000-0000000000f2', 'user', 'chase invoices', null, 'done', now() - interval '1 hour'),
  ('7d000000-0000-0000-0000-0000000000a4', '7d000000-0000-0000-0000-0000000000f2', 'assistant', 'Nothing new.', '7d000000-0000-0000-0000-0000000000a3', 'done', now() - interval '1 hour');
insert into public.assistant_runs (company_id, user_id, chat_id, answer_id, kind, status, ended_at, updated_at) values
  (:'co', :'office', '7d000000-0000-0000-0000-0000000000f1', '7d000000-0000-0000-0000-0000000000a2', 'answer', 'done', now(), now() + interval '1 minute');
set local role authenticated;
select tw.as_user(:'office');
select tw.check((select count(*) from public.assistant_bots(:'co')) = 2, 'a person lists their own bots');
select tw.check((select last_message = '7d000000-0000-0000-0000-0000000000a2' and last_line = '3 invoices are late' and waiting and unread and not working
  from public.assistant_bots(:'co') where name = 'Invoices'), 'with what a check last told them, never a quiet one, and that it waits for them');
select tw.check((select last_message is null and not unread and not waiting from public.assistant_bots(:'co') where name = 'Tavo'), 'and nothing on one that has said nothing');
select tw.check((select array_agg(auto order by name) = array[true, false] from public.assistant_bots(:'co')), 'and which of them are on Auto');
select tw.check(tw.changed('delete from public.assistant_chats where id = ''7d000000-0000-0000-0000-0000000000e2''') = 1, 'a person deletes a bot of theirs');
reset role;
select tw.check(not exists (select 1 from public.assistant_scheduled_prompts where id = :'work')
  and not exists (select 1 from public.assistant_chats where id in ('7d000000-0000-0000-0000-0000000000f1', '7d000000-0000-0000-0000-0000000000f2')), 'its work and its checks go with it');
rollback;

drop schema tw cascade;
\echo 'assistant prompt rules tests passed'
