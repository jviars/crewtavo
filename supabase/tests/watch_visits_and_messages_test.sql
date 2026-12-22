-- Database tests for 20261224110000_watch_visits_and_messages.sql: a rule on a visit nobody has
-- started, or a client's message nobody has answered, is queued once its own wait is up, once, and
-- not for a visit that was started, moved, cancelled or done, or a conversation that was answered.
-- Every rule on anything else is left as it was.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema twv;
grant usage on schema twv to authenticated, service_role;
create function twv.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
-- How many times a rule has been queued for a record.
create function twv.told(p_rule uuid, p_subject uuid) returns bigint language sql security definer as $$
  select count(*) from public.automation_runs where rule_id = p_rule and subject_id = p_subject and status <> 'cancelled'
$$;
-- What the server does each minute, as it was at that moment.
create function twv.look(p_at timestamptz) returns integer language plpgsql as $$
declare v_n integer;
begin
  set local role service_role;
  v_n := public.emit_watch_events(p_at);
  reset role;
  return v_n;
end $$;
grant execute on all functions in schema twv to authenticated, service_role;

\set owner 'ce570000-0000-0000-0000-000000000001'
\set crew 'ce570000-0000-0000-0000-000000000002'
\set other 'ce570000-0000-0000-0000-000000000003'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'owner', 'wes@watchers.test', '{"full_name": "Wes Owner"}'), (:'crew', 'cal@watchers.test', '{"full_name": "Cal Crew"}'), (:'other', 'ona@elsewhere-watch.test', '{"full_name": "Ona Other"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'owner', 'role', 'authenticated')::text, true);
select public.create_company('Watchers Lawn', 'lawn_exterior', 'America/Chicago') as co \gset
select set_config('request.jwt.claims', json_build_object('sub', :'other', 'role', 'authenticated')::text, true);
select public.create_company('Elsewhere Watch', 'lawn_exterior', 'America/Chicago') as co2 \gset
commit;
insert into public.memberships (company_id, user_id, role) values (:'co', :'crew', 'field_crew');
insert into public.clients (company_id, display_name) values (:'co', 'Ada') returning id as ada \gset
insert into public.clients (company_id, display_name) values (:'co', 'Ben') returning id as ben \gset
insert into public.clients (company_id, display_name) values (:'co', 'Cy') returning id as cy \gset
insert into public.clients (company_id, display_name) values (:'co', 'Dot') returning id as dot \gset
insert into public.clients (company_id, display_name) values (:'co', 'Eve') returning id as eve \gset
insert into public.clients (company_id, display_name) values (:'co2', 'Far') returning id as far \gset
insert into public.jobs (company_id, client_id, title) values (:'co', :'ada', 'Mow') returning id as job \gset
insert into public.jobs (company_id, client_id, title) values (:'co2', :'far', 'Mow') returning id as job2 \gset

-- A Tuesday that's a month off, at 9 in the morning where the business is.
select (date_trunc('week', now() + interval '30 days') + interval '1 day')::date as day \gset
select (:'day'::date + time '09:00') at time zone 'America/Chicago' as nine \gset

-- Half an hour, an hour and a half, and one that's off.
insert into public.automation_rules (company_id, name, trigger, delay_minutes, actions, enabled)
  values (:'co', 'Half an hour late', 'visit.not_started', 30, '[{"type": "notify", "roles": ["owner"], "title": "Late"}]', true) returning id as half \gset
insert into public.automation_rules (company_id, name, trigger, delay_minutes, actions, enabled)
  values (:'co', 'Very late', 'visit.not_started', 90, '[{"type": "notify", "roles": ["owner"], "title": "Very late"}]', true) returning id as very \gset
insert into public.automation_rules (company_id, name, trigger, delay_minutes, actions, enabled)
  values (:'co', 'Off', 'visit.not_started', 0, '[{"type": "notify", "roles": ["owner"], "title": "Off"}]', false) returning id as off \gset

insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'job', 'Nobody there', :'day', :'nine', :'nine'::timestamptz + interval '1 hour') returning id as late \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, status) values (:'co', :'job', 'On the way', :'day', :'nine', 'en_route') returning id as onway \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, status) values (:'co', :'job', 'Under way', :'day', :'nine', 'in_progress') returning id as started \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, status) values (:'co', :'job', 'Done', :'day', :'nine', 'completed') returning id as done \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, status) values (:'co', :'job', 'Called off', :'day', :'nine', 'cancelled') returning id as called_off \gset
insert into public.visits (company_id, job_id, title, scheduled_on) values (:'co', :'job', 'Any time', :'day') returning id as anytime \gset
insert into public.visits (company_id, kind, title, scheduled_on, starts_at) values (:'co', 'task', 'Buy string', :'day', :'nine') returning id as task \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at) values (:'co', :'job', 'Moved away', :'day', :'nine') returning id as moved \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at) values (:'co', :'job', 'Clocked in on', :'day', :'nine') returning id as clocked \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at) values (:'co2', :'job2', 'No rule', :'day', :'nine') returning id as elsewhere \gset
insert into public.time_entries (company_id, user_id, visit_id, job_id, category, started_at) values (:'co', :'crew', :'clocked', :'job', 'visit', :'nine'::timestamptz + interval '2 minutes');
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at) values (:'co', :'job', 'Locked gate', :'day', :'nine') returning id as reported \gset
insert into public.visit_misses (company_id, visit_id, reason) values (:'co', :'reported', 'no_access');
update public.visits set starts_at = :'nine'::timestamptz + interval '4 hours' where id = :'moved';
select count(*) as runs_before from public.automation_runs \gset
-- Runs with no timeline line behind them that other rules had already: the tests before this one leave some.
select count(*) as others_before from public.automation_runs x join public.automation_rules r on r.id = x.rule_id where r.trigger not in ('visit.not_started', 'message.unanswered') and x.activity_id is null \gset
select count(*) as events_before from public.activity \gset

\o
\echo 'A visit nobody has started'
\o /dev/null
select twv.look(:'nine'::timestamptz + interval '29 minutes');
select twv.check((select count(*) = :runs_before from public.automation_runs), 'nothing before a rule''s wait is up');
select twv.look(:'nine'::timestamptz + interval '30 minutes');
select twv.check(twv.told(:'half', :'late') = 1, 'half an hour past its time, a visit nobody has started is told');
select twv.check((select status = 'pending' and subject_type = 'visit' and company_id = :'co' and run_after = :'nine'::timestamptz + interval '30 minutes' from public.automation_runs where rule_id = :'half' and subject_id = :'late'), 'and its run is due then, not after another wait');
select twv.check(twv.told(:'half', :'onway') = 1, 'so is one whose crew is on the way but hasn''t started');
select twv.check(twv.told(:'very', :'late') = 0, 'a rule that waits longer isn''t queued yet');
select twv.check((select count(*) = 2 from public.automation_runs where rule_id = :'half'), 'not one that''s under way, done, cancelled, any time, a task, moved to later, clocked in on, or reported as one they couldn''t do');
select twv.check(twv.told(:'off', :'late') = 0 and (select count(*) = 0 from public.automation_runs x join public.automation_rules r on r.id = x.rule_id where x.subject_id = :'elsewhere' and r.trigger = 'visit.not_started'), 'not for a rule that''s off, or a business with none');
select twv.check((select count(*) = :events_before from public.activity), 'nothing is written on the timeline');
select twv.look(:'nine'::timestamptz + interval '31 minutes');
select twv.look(:'nine'::timestamptz + interval '80 minutes');
select twv.check(twv.told(:'half', :'late') = 1, 'looking again tells nobody twice');
select twv.look(:'nine'::timestamptz + interval '90 minutes');
select twv.check(twv.told(:'very', :'late') = 1 and twv.told(:'half', :'late') = 1, 'the longer rule is told at its own time, once');

update public.visits set starts_at = :'nine'::timestamptz + interval '3 hours', ends_at = :'nine'::timestamptz + interval '4 hours' where id = :'late';
select twv.look(:'nine'::timestamptz + interval '3 hours 30 minutes');
select twv.check(twv.told(:'half', :'late') = 1, 'given a later time the same day, it isn''t told again');
select twv.look(:'nine'::timestamptz + interval '4 hours 30 minutes');
select twv.check(twv.told(:'half', :'moved') = 1, 'the one moved to 1 o''clock is told by its new time');
update public.visits set scheduled_on = :'day'::date + 2, starts_at = :'nine'::timestamptz + interval '2 days', ends_at = :'nine'::timestamptz + interval '2 days 1 hour' where id = :'late';
select twv.look(:'nine'::timestamptz + interval '2 days 30 minutes');
select twv.check(twv.told(:'half', :'late') = 2, 'moved to another day and not started then either, it''s told for that day');

-- Turned on, or the server back up, long after.
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at) values (:'co', :'job', 'This morning', :'day'::date + 3, :'nine'::timestamptz + interval '3 days') returning id as stale \gset
select twv.look(:'nine'::timestamptz + interval '3 days 6 hours');
select twv.check(twv.told(:'half', :'stale') = 0, 'one that came due hours ago isn''t brought up');

-- The arrival window clients are given: 9 to 11 isn't late at 10.
update public.companies set settings = settings || '{"arrival_window_min": 120}' where id = :'co';
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at) values (:'co', :'job', 'Nine to eleven', :'day'::date + 4, :'nine'::timestamptz + interval '4 days') returning id as windowed \gset
select twv.look(:'nine'::timestamptz + interval '4 days 2 hours');
select twv.check(twv.told(:'half', :'windowed') = 0, 'inside the arrival window, a visit isn''t late');
select twv.look(:'nine'::timestamptz + interval '4 days 2 hours 30 minutes');
select twv.check(twv.told(:'half', :'windowed') = 1, 'the wait counts from the end of the arrival window');

\o
\echo 'A client nobody has answered'
\o /dev/null
insert into public.automation_rules (company_id, name, trigger, delay_minutes, actions, enabled)
  values (:'co', 'An hour with no answer', 'message.unanswered', 60, '[{"type": "notify", "roles": ["owner"], "title": "Unanswered"}]', true) returning id as hour \gset
--   Ada  texts at 9, and again at 9:40.
--   Ben  texts at 9 and is answered at 9:20.
--   Cy   misses us: a call nobody took, and no message.
--   Dot  emails at 9, then calls and someone picks up.
--   Eve  texted "Thanks!" at 9 and was marked done.
insert into public.messages (company_id, client_id, channel, direction, body, status, created_at) values
  (:'co', :'ada', 'sms', 'out', 'See you Tuesday.', 'sent', :'nine'::timestamptz - interval '5 days'),
  (:'co', :'ada', 'sms', 'in', 'Is the gate open?', 'received', :'nine'),
  (:'co', :'ada', 'sms', 'in', 'Hello?', 'received', :'nine'::timestamptz + interval '40 minutes'),
  (:'co', :'ben', 'sms', 'in', 'What time?', 'received', :'nine'),
  (:'co', :'ben', 'email', 'out', 'Ten.', 'sent', :'nine'::timestamptz + interval '20 minutes'),
  (:'co', :'dot', 'email', 'in', 'Can you add mulch?', 'received', :'nine'),
  (:'co', :'eve', 'sms', 'in', 'Thanks!', 'received', :'nine');
insert into public.messages (company_id, client_id, channel, direction, body, status, created_at, call) values
  (:'co', :'cy', 'call', 'in', 'Missed call', 'received', :'nine', '{"outcome": "missed", "seconds": null, "quo_id": "AC1"}'),
  (:'co', :'dot', 'call', 'in', 'Call · 4 min', 'received', :'nine'::timestamptz + interval '10 minutes', '{"outcome": "answered", "seconds": 240, "quo_id": "AC2"}');
insert into public.conversations_done (company_id, client_id) values (:'co', :'eve');
set session_replication_role = replica;
update public.conversations_done set done_at = :'nine'::timestamptz + interval '5 minutes' where client_id = :'eve';
set session_replication_role = origin;

begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'owner', 'role', 'authenticated')::text, true);
select twv.check((select count(*) = public.waiting_conversations(:'co') and count(*) = 3 from public.conversations_waiting_since(:'co')), 'who waits is who Messages says does: Ada, Cy and Dot');
select twv.check((select since = :'nine' and written_since = :'nine' and messages = 2 from public.conversations_waiting_since(:'co') where client_id = :'ada'), 'and since when: from the first message nobody answered, with how many there are');
select twv.check((select since = :'nine' and written_since is null from public.conversations_waiting_since(:'co') where client_id = :'cy'), 'a missed call waits, but isn''t a message');
select twv.check((select since = :'nine' and written_since is null and messages = 2 from public.conversations_waiting_since(:'co') where client_id = :'dot'), 'a message someone has talked with them about since isn''t unanswered');
select set_config('request.jwt.claims', json_build_object('sub', :'other', 'role', 'authenticated')::text, true);
select twv.check((select count(*) = 0 from public.conversations_waiting_since(:'co')), 'another business''s owner is given none of it');
commit;

select twv.look(:'nine'::timestamptz + interval '59 minutes');
select twv.check((select count(*) = 0 from public.automation_runs where rule_id = :'hour'), 'nothing before the hour is up');
select twv.look(:'nine'::timestamptz + interval '60 minutes');
select twv.check(twv.told(:'hour', :'ada') = 1 and (select count(*) = 1 from public.automation_runs where rule_id = :'hour'), 'an hour after her first text, Ada is told of, and nobody else');
select twv.check((select subject_type = 'client' and activity_id is null and result = '[]' from public.automation_runs where rule_id = :'hour' and subject_id = :'ada'), 'the run says who, never what they wrote');
select twv.look(:'nine'::timestamptz + interval '101 minutes');
select twv.look(:'nine'::timestamptz + interval '6 hours');
select twv.check(twv.told(:'hour', :'ada') = 1, 'still waiting, and having written twice, she''s told of once');

-- Answered, and then she writes again: a wait of its own.
insert into public.messages (company_id, client_id, channel, direction, body, status, created_at) values
  (:'co', :'ada', 'sms', 'out', 'It is.', 'sent', :'nine'::timestamptz + interval '6 hours 10 minutes'),
  (:'co', :'ada', 'sms', 'in', 'And the back one?', 'received', :'nine'::timestamptz + interval '6 hours 20 minutes');
select twv.look(:'nine'::timestamptz + interval '7 hours 20 minutes');
select twv.check(twv.told(:'hour', :'ada') = 2, 'answered and then written again, that''s another wait, told once');

-- Ben texts at 9:30 at night: told at 8 in the morning, not at 10:30.
insert into public.messages (company_id, client_id, channel, direction, body, status, created_at) values (:'co', :'ben', 'sms', 'in', 'Raining here', 'received', :'nine'::timestamptz + interval '12 hours 30 minutes');
select twv.look(:'nine'::timestamptz + interval '13 hours 30 minutes');
select twv.look(:'nine'::timestamptz + interval '22 hours 59 minutes');
select twv.check(twv.told(:'hour', :'ben') = 0, 'nobody is told at night');
select twv.look(:'nine'::timestamptz + interval '23 hours');
select twv.check(twv.told(:'hour', :'ben') = 1, 'what came due at night is told at 8 in the morning');

-- A rule made today isn't a list of last week's.
insert into public.automation_rules (company_id, name, trigger, delay_minutes, actions, enabled)
  values (:'co', 'Made later', 'message.unanswered', 60, '[{"type": "notify", "roles": ["owner"], "title": "Unanswered"}]', true) returning id as later \gset
select twv.look(:'nine'::timestamptz + interval '27 hours');
select twv.check((select count(*) = 0 from public.automation_runs where rule_id = :'later'), 'a rule turned on later doesn''t bring up old waits, though both still wait');

-- Marked done, and then she writes again: only what came after counts.
insert into public.messages (company_id, client_id, channel, direction, body, status, created_at) values (:'co', :'eve', 'sms', 'in', 'One more thing', 'received', :'nine'::timestamptz + interval '27 hours');
select twv.check((select since = :'nine'::timestamptz + interval '27 hours' and written_since = since and messages = 1 from public.conversations_waiting_since(:'co') where client_id = :'eve'), 'after being marked done, a wait starts from what they write next');
select twv.look(:'nine'::timestamptz + interval '28 hours');
select twv.check(twv.told(:'hour', :'eve') = 1 and twv.told(:'later', :'eve') = 1 and twv.told(:'later', :'ada') = 0, 'and is told by each rule on it, once');

\o
\echo 'Everything else'
\o /dev/null
select twv.check((select count(*) = :others_before from public.automation_runs x join public.automation_rules r on r.id = x.rule_id where r.trigger not in ('visit.not_started', 'message.unanswered') and x.activity_id is null), 'every other rule is still queued only by what''s on the timeline');
select twv.check(not has_function_privilege('authenticated', 'public.emit_watch_events(timestamptz)', 'execute') and not has_function_privilege('anon', 'public.emit_watch_events(timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.conversations_waiting_since(uuid)', 'execute'), 'only the server looks, and only someone signed in asks who waits');

\echo 'All watching tests passed.'
