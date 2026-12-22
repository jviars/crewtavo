-- Database tests for 20261225090000_watch_visit_running_long.sql: a rule on a visit still open past its
-- booked time is queued once the length booked for it, counted from when it was started, and the rule's
-- own wait are both up. Once, and not for one that's done, called off, moved to another day, or booked
-- for no length anyone gave it. A rule on a visit nobody started, or a client nobody answered, is as it was.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema twl;
create function twl.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
-- How many times a rule has been queued for a visit.
create function twl.told(p_rule uuid, p_visit uuid) returns bigint language sql as $$
  select count(*) from public.automation_runs where rule_id = p_rule and subject_id = p_visit and status <> 'cancelled'
$$;
-- What the server does each minute, as it was at that moment.
create function twl.look(p_at timestamptz) returns integer language plpgsql as $$
declare v_n integer;
begin
  set local role service_role;
  v_n := public.emit_watch_events(p_at);
  reset role;
  return v_n;
end $$;
-- Start visit tapped at that moment: the app's own change, with its line on the timeline dated then.
create function twl.tap_start(p_visit uuid, p_at timestamptz) returns void language plpgsql as $$
declare v_last bigint;
begin
  update public.visits set status = 'in_progress' where id = p_visit;
  select max(id) into v_last from public.activity where subject_type = 'visit' and subject_id = p_visit and verb = 'visit.started';
  if v_last is null then raise exception 'FAIL: starting a visit left no line on the timeline'; end if;
  update public.activity set created_at = p_at where id = v_last;
end $$;
grant usage on schema twl to service_role;

\set owner 'ce590000-0000-0000-0000-000000000001'
\set cal 'ce590000-0000-0000-0000-000000000002'
\set dee 'ce590000-0000-0000-0000-000000000003'
\set eli 'ce590000-0000-0000-0000-000000000004'
\set fay 'ce590000-0000-0000-0000-000000000005'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'owner', 'wes@longwatch.test', '{"full_name": "Wes Owner"}'), (:'cal', 'cal@longwatch.test', '{"full_name": "Cal Crew"}'), (:'dee', 'dee@longwatch.test', '{"full_name": "Dee Crew"}'),
  (:'eli', 'eli@longwatch.test', '{"full_name": "Eli Crew"}'), (:'fay', 'fay@longwatch.test', '{"full_name": "Fay Crew"}');
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'owner', 'role', 'authenticated')::text, true);
select public.create_company('Long Watch Lawn', 'lawn_exterior', 'America/Chicago') as co \gset
commit;
insert into public.memberships (company_id, user_id, role) values (:'co', :'cal', 'field_crew'), (:'co', :'dee', 'field_crew'), (:'co', :'eli', 'field_crew'), (:'co', :'fay', 'field_crew');
insert into public.clients (company_id, display_name) values (:'co', 'Ada') returning id as ada \gset
insert into public.jobs (company_id, client_id, title) values (:'co', :'ada', 'Patio') returning id as patio \gset
insert into public.jobs (company_id, client_id, title, kind, recurrence_rule, starts_on, visit_duration_min) values (:'co', :'ada', 'Mow', 'recurring', 'FREQ=WEEKLY;BYDAY=TU', current_date, 45) returning id as mow \gset

-- A Tuesday that's two months off, at 9 in the morning where the business is.
select (date_trunc('week', now() + interval '60 days') + interval '1 day')::date as day \gset
select (:'day'::date + time '09:00') at time zone 'America/Chicago' as nine \gset

insert into public.automation_rules (company_id, name, trigger, delay_minutes, actions, enabled)
  values (:'co', 'Long', 'visit.running_long', 15, '[{"type": "notify", "roles": ["owner"], "title": "Long"}]', true) returning id as long \gset
insert into public.automation_rules (company_id, name, trigger, delay_minutes, actions, enabled)
  values (:'co', 'Very long', 'visit.running_long', 90, '[{"type": "notify", "roles": ["owner"], "title": "Very long"}]', true) returning id as very \gset
insert into public.automation_rules (company_id, name, trigger, delay_minutes, actions, enabled)
  values (:'co', 'Off', 'visit.running_long', 0, '[{"type": "notify", "roles": ["owner"], "title": "Off"}]', false) returning id as off \gset

\o
\echo 'A visit still open past its booked time'
\o /dev/null
-- Booked 9 to 10, each started at 9 unless it says so.
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'On time', :'day', :'nine', :'nine'::timestamptz + interval '1 hour') returning id as usual \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Started at 8:30', :'day', :'nine', :'nine'::timestamptz + interval '1 hour') returning id as early \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Started at 11', :'day', :'nine', :'nine'::timestamptz + interval '1 hour') returning id as late \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Done', :'day', :'nine', :'nine'::timestamptz + interval '1 hour') returning id as done \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Called off', :'day', :'nine', :'nine'::timestamptz + interval '1 hour') returning id as called_off \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Never started', :'day', :'nine', :'nine'::timestamptz + interval '1 hour') returning id as never \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Couldn''t do it', :'day', :'nine', :'nine'::timestamptz + interval '1 hour') returning id as missed \gset
insert into public.visits (company_id, kind, title, scheduled_on, starts_at, ends_at) values (:'co', 'task', 'Buy string', :'day', :'nine', :'nine'::timestamptz + interval '1 hour') returning id as task \gset
insert into public.visits (company_id, job_id, title, scheduled_on) values (:'co', :'mow', 'Any time, 45 minutes', :'day') returning id as anytime \gset
insert into public.visits (company_id, job_id, title, scheduled_on) values (:'co', :'patio', 'Any time, no length', :'day') returning id as no_length \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at, status) values (:'co', :'patio', 'Nobody knows when', :'day', :'nine', :'nine'::timestamptz + interval '1 hour', 'in_progress') returning id as unknown \gset
select twl.tap_start(v::uuid, :'nine') from unnest(array[:'usual', :'done', :'called_off', :'missed', :'task', :'anytime', :'no_length']) v;
select twl.tap_start(:'early', :'nine'::timestamptz - interval '30 minutes');
select twl.tap_start(:'late', :'nine'::timestamptz + interval '2 hours');
update public.visits set status = 'completed' where id = :'done';
update public.visits set status = 'cancelled' where id = :'called_off';
update public.visits set status = 'scheduled' where id = :'missed';
select count(*) as events_before from public.activity \gset

select twl.look(:'nine'::timestamptz + interval '44 minutes');
select twl.check((select count(*) = 0 from public.automation_runs where rule_id = :'long'), 'nothing before a visit''s booked length and the rule''s wait are up');
select twl.look(:'nine'::timestamptz + interval '45 minutes');
select twl.check(twl.told(:'long', :'early') = 1 and twl.told(:'long', :'usual') = 0, 'one started half an hour early is long half an hour sooner');
select twl.look(:'nine'::timestamptz + interval '60 minutes');
select twl.check(twl.told(:'long', :'anytime') = 1, 'one at any time that day goes by its recurring job''s minutes per visit');
select twl.look(:'nine'::timestamptz + interval '74 minutes');
select twl.check(twl.told(:'long', :'usual') = 0, 'a minute short of its hour and the wait, it isn''t told');
select twl.look(:'nine'::timestamptz + interval '75 minutes');
select twl.check(twl.told(:'long', :'usual') = 1, 'an hour''s visit still open 15 minutes past its hour is told');
select twl.check((select status = 'pending' and subject_type = 'visit' and company_id = :'co' and activity_id is null and run_after = :'nine'::timestamptz + interval '75 minutes' from public.automation_runs where rule_id = :'long' and subject_id = :'usual'), 'and its run is due then, not after another wait');
select twl.check(twl.told(:'very', :'usual') = 0, 'a rule that waits longer isn''t queued yet');
select twl.look(:'nine'::timestamptz + interval '150 minutes');
select twl.check(twl.told(:'very', :'usual') = 1 and twl.told(:'long', :'usual') = 1, 'the longer rule is told at its own time, and looking again tells nobody twice');
select twl.look(:'nine'::timestamptz + interval '194 minutes');
select twl.check(twl.told(:'long', :'late') = 0, 'one started two hours late isn''t long by the clock on the wall');
select twl.look(:'nine'::timestamptz + interval '195 minutes');
select twl.check(twl.told(:'long', :'late') = 1, 'but by its length, from when they started');
select twl.check((select count(*) = 4 from public.automation_runs where rule_id = :'long'), 'not one that''s done, called off, never started, couldn''t be done, a task, with no length anyone gave it, or started nobody knows when');
select twl.check((select count(*) = 0 from public.automation_runs where rule_id = :'off'), 'not for a rule that''s off');
select twl.check((select count(*) = :events_before from public.activity), 'nothing is written on the timeline');

-- Nobody taps done. It's told the once, and not again each day.
select twl.look(:'nine'::timestamptz + make_interval(mins => m)) from generate_series(200, 2880, 20) m;
select twl.check(twl.told(:'long', :'usual') = 1 and twl.told(:'very', :'usual') = 1, 'left open for two days, it was told once');

\o
\echo 'The clock'
\o /dev/null
select :'nine'::timestamptz + interval '7 days' as nine2, :'day'::date + 7 as day2 \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Clocked in, no Start', :'day2', :'nine2', :'nine2'::timestamptz + interval '1 hour') returning id as clocked \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Clocked in and gone, no Start', :'day2', :'nine2', :'nine2'::timestamptz + interval '1 hour') returning id as gone \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Clocked in by the lead, then Start', :'day2', :'nine2', :'nine2'::timestamptz + interval '1 hour') returning id as both \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Two hours with lunch', :'day2', :'nine2', :'nine2'::timestamptz + interval '2 hours') returning id as lunch \gset
insert into public.time_entries (company_id, user_id, visit_id, job_id, category, started_at, ended_at) values
  (:'co', :'cal', :'clocked', :'patio', 'visit', :'nine2'::timestamptz + interval '10 minutes', null),
  (:'co', :'dee', :'clocked', :'patio', 'visit', :'nine2'::timestamptz + interval '30 minutes', null),
  (:'co', :'owner', :'gone', :'patio', 'visit', :'nine2', :'nine2'::timestamptz + interval '40 minutes'),
  (:'co', :'eli', :'both', :'patio', 'visit', :'nine2', null),
  (:'co', :'fay', :'lunch', :'patio', 'visit', :'nine2', :'nine2'::timestamptz + interval '1 hour'),
  (:'co', :'fay', :'lunch', :'patio', 'visit', :'nine2'::timestamptz + interval '1 hour 30 minutes', null);
select twl.tap_start(:'both', :'nine2'::timestamptz + interval '20 minutes');
select twl.tap_start(:'lunch', :'nine2');
select twl.look(:'nine2'::timestamptz + interval '75 minutes');
select twl.check(twl.told(:'long', :'both') = 1, 'a crew clocked in before Start was tapped counts from the clock');
select twl.look(:'nine2'::timestamptz + interval '84 minutes');
select twl.check(twl.told(:'long', :'clocked') = 0, 'a clock nobody tapped Start for: not yet');
select twl.look(:'nine2'::timestamptz + interval '85 minutes');
select twl.check(twl.told(:'long', :'clocked') = 1, 'told an hour and the wait after the first of the crew clocked in, however many are there');
select twl.look(:'nine2'::timestamptz + interval '135 minutes');
select twl.check(twl.told(:'long', :'lunch') = 1, 'lunch doesn''t stop the count');
select twl.check(twl.told(:'long', :'gone') = 0, 'nobody on it and never marked started, it isn''t open');
update public.time_entries set ended_at = :'nine2'::timestamptz + interval '6 hours' where company_id = :'co' and ended_at is null;

\o
\echo 'Moved, started again, and old news'
\o /dev/null
select :'nine'::timestamptz + interval '14 days' as nine3, :'day'::date + 14 as day3 \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Moved while open', :'day3', :'nine3', :'nine3'::timestamptz + interval '1 hour') returning id as moved \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Moved, and they''re still there', :'day3', :'nine3', :'nine3'::timestamptz + interval '1 hour') returning id as still_there \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Two days', :'day3', :'nine3', :'nine3'::timestamptz + interval '2 hours') returning id as again \gset
select twl.tap_start(v::uuid, :'nine3') from unnest(array[:'moved', :'still_there', :'again']) v;
insert into public.time_entries (company_id, user_id, visit_id, job_id, category, started_at, ended_at) values
  (:'co', :'cal', :'still_there', :'patio', 'visit', :'nine3', null),
  (:'co', :'dee', :'again', :'patio', 'visit', :'nine3', :'nine3'::timestamptz + interval '3 hours');
update public.visits set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' where id in (:'moved', :'still_there');
select twl.look(:'nine3'::timestamptz + interval '75 minutes');
select twl.check(twl.told(:'long', :'moved') = 0, 'moved to tomorrow while it was open, it isn''t told today');
select twl.check(twl.told(:'long', :'still_there') = 1, 'unless someone''s clock is still on it');
select twl.look(:'nine3'::timestamptz + interval '76 minutes');
select twl.look(:'nine3'::timestamptz + interval '110 minutes');
select twl.check(twl.told(:'long', :'still_there') = 1, 'and then once, though the day it''s on now hasn''t come');
select twl.look(:'nine3'::timestamptz + interval '135 minutes');
select twl.check(twl.told(:'long', :'again') = 1, 'the first day of the other one is long');
-- The next day: Moved is started by the clock, and the crew comes back to Two days, still open.
insert into public.time_entries (company_id, user_id, visit_id, job_id, category, started_at) values
  (:'co', :'eli', :'moved', :'patio', 'visit', :'nine3'::timestamptz + interval '1 day 30 minutes'),
  (:'co', :'fay', :'again', :'patio', 'visit', :'nine3'::timestamptz + interval '1 day');
select twl.look(:'nine3'::timestamptz + interval '1 day 104 minutes');
select twl.check(twl.told(:'long', :'moved') = 0, 'the day it was moved to counts from when they came back to it, not from yesterday');
select twl.look(:'nine3'::timestamptz + interval '1 day 105 minutes');
select twl.check(twl.told(:'long', :'moved') = 1, 'and it''s told when that''s long');
select twl.look(:'nine3'::timestamptz + interval '1 day 135 minutes');
select twl.look(:'nine3'::timestamptz + interval '1 day 3 hours');
select twl.check(twl.told(:'long', :'again') = 1, 'one left open since yesterday and worked on again isn''t told again');
-- Put back on the schedule for two days on, and started again there.
update public.time_entries set ended_at = :'nine3'::timestamptz + interval '1 day 5 hours' where company_id = :'co' and ended_at is null;
update public.visits set status = 'scheduled', starts_at = :'nine3'::timestamptz + interval '3 days', ends_at = :'nine3'::timestamptz + interval '3 days 2 hours' where id = :'again';
select twl.look(:'nine3'::timestamptz + interval '3 days 2 hours');
select twl.check(twl.told(:'long', :'again') = 1, 'put back on the schedule, it''s waiting, not open');
select twl.tap_start(:'again', :'nine3'::timestamptz + interval '3 days');
select twl.look(:'nine3'::timestamptz + interval '3 days 135 minutes');
select twl.check(twl.told(:'long', :'again') = 2, 'started again on another day and long then too, it''s told for that day');

-- Started, given up on or tapped by mistake, and started again the same day: it's the second start that counts.
select :'nine'::timestamptz + interval '21 days' as nine4, :'day'::date + 21 as day4 \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Locked gate, back at 11', :'day4', :'nine4', :'nine4'::timestamptz + interval '1 hour') returning id as gate \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Start tapped by mistake, begun at 2', :'day4', :'nine4', :'nine4'::timestamptz + interval '1 hour') returning id as mistake \gset
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'Locked gate, clocked in again', :'day4', :'nine4', :'nine4'::timestamptz + interval '1 hour') returning id as reported \gset
select twl.tap_start(v::uuid, :'nine4'::timestamptz + interval '1 second') from unnest(array[:'gate', :'mistake', :'reported']) v;
insert into public.time_entries (company_id, user_id, visit_id, job_id, category, started_at, ended_at) values
  (:'co', :'cal', :'gate', :'patio', 'visit', :'nine4', :'nine4'::timestamptz + interval '10 minutes'),
  (:'co', :'dee', :'gate', :'patio', 'visit', :'nine4'::timestamptz + interval '5 minutes', :'nine4'::timestamptz + interval '10 minutes');
update public.visits set status = 'scheduled' where id in (:'gate', :'mistake', :'reported');
insert into public.visit_misses (company_id, visit_id, reason) values (:'co', :'gate', 'no_access'), (:'co', :'reported', 'no_access');
insert into public.time_entries (company_id, user_id, visit_id, job_id, category, started_at) values
  (:'co', :'cal', :'gate', :'patio', 'visit', :'nine4'::timestamptz + interval '2 hours'),
  (:'co', :'eli', :'reported', :'patio', 'visit', :'nine4'::timestamptz + interval '30 minutes');
select twl.tap_start(:'gate', :'nine4'::timestamptz + interval '2 hours 1 second');
select twl.look(:'nine4'::timestamptz + interval '2 hours 5 minutes');
select twl.look(:'nine4'::timestamptz + interval '3 hours 14 minutes');
select twl.check(twl.told(:'long', :'gate') = 0, 'couldn''t be done at 9 and started again at 11, it isn''t long the minute they''re back');
select twl.look(:'nine4'::timestamptz + interval '3 hours 15 minutes');
select twl.check(twl.told(:'long', :'gate') = 1, 'but its length and the wait after that');
select twl.check(twl.told(:'long', :'reported') = 0, 'one reported as couldn''t be done, and not started since, isn''t told: the office was');
select twl.tap_start(:'mistake', :'nine4'::timestamptz + interval '5 hours');
select twl.look(:'nine4'::timestamptz + interval '6 hours 14 minutes');
select twl.check(twl.told(:'long', :'mistake') = 0, 'put back and begun at 2, not from the first tap');
select twl.look(:'nine4'::timestamptz + interval '6 hours 15 minutes');
select twl.check(twl.told(:'long', :'mistake') = 1, 'and it''s still told, when that''s long');
update public.time_entries set ended_at = :'nine4'::timestamptz + interval '8 hours' where company_id = :'co' and ended_at is null;

-- Turned on, or the server back up, long after.
insert into public.visits (company_id, job_id, title, scheduled_on, starts_at, ends_at) values (:'co', :'patio', 'This morning', :'day3'::date + 4, :'nine3'::timestamptz + interval '4 days', :'nine3'::timestamptz + interval '4 days 1 hour') returning id as stale \gset
select twl.tap_start(:'stale', :'nine3'::timestamptz + interval '4 days');
select twl.look(:'nine3'::timestamptz + interval '4 days 6 hours');
select twl.check(twl.told(:'long', :'stale') = 0, 'one that came due hours ago isn''t brought up');

\o
\echo 'Everything else'
\o /dev/null
select twl.check((select count(*) = 0 from public.automation_runs where company_id = :'co' and subject_type = 'client'), 'a rule on a visit never looks at who''s waiting in Messages');
select twl.check(not has_function_privilege('authenticated', 'public.emit_watch_events(timestamptz)', 'execute') and not has_function_privilege('anon', 'public.emit_watch_events(timestamptz)', 'execute')
  and has_function_privilege('service_role', 'public.emit_watch_events(timestamptz)', 'execute'), 'only the server looks');
-- The tests after this one look at other days with their own rules.
update public.automation_rules set enabled = false where company_id = :'co';

\echo 'All running-long tests passed.'
