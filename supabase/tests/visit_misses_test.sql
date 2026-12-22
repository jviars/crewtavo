-- Database tests for "Couldn't do it" (20261224080000_visit_misses.sql): a crew member reports a
-- visit that couldn't be done. It goes back to scheduled and is never finished by it, its clocks end
-- when it was tapped, the people who schedule are told once, and it's closed by the visit moving on
-- or by the office. That it lines up no autopay charge is in autopay_test.sql.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tvm;
grant usage on schema tvm to authenticated, service_role;
create function tvm.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tvm.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function tvm.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
create function tvm.as_nobody() returns void language sql as $$
  select set_config('request.jwt.claims', '', true)
$$;
-- Who was told about a visit that couldn't be done, in order.
create function tvm.told(p_visit uuid) returns uuid[] language sql as $$
  select array_agg(n.user_id order by n.user_id) from public.notifications n
  where n.kind = 'visit_miss' and n.link like '%&visit=' || p_visit::text
$$;
-- The report still open on a visit.
create function tvm.open(p_visit uuid) returns public.visit_misses language sql as $$
  select m.* from public.visit_misses m where m.visit_id = p_visit and m.handled_at is null
$$;
grant execute on all functions in schema tvm to authenticated, service_role;

\set tess 'bada0000-0000-0000-0000-000000000001'
\set olga 'bada0000-0000-0000-0000-000000000002'
\set lou 'bada0000-0000-0000-0000-000000000003'
\set cy 'bada0000-0000-0000-0000-000000000004'
\set ray 'bada0000-0000-0000-0000-000000000005'
\set al 'bada0000-0000-0000-0000-000000000006'
\set eve 'bada0000-0000-0000-0000-000000000007'
\set r1 'bada0000-0000-0000-0000-0000000000a1'
\set r2 'bada0000-0000-0000-0000-0000000000a2'
\set r3 'bada0000-0000-0000-0000-0000000000a3'
\set r4 'bada0000-0000-0000-0000-0000000000a4'
\set r5 'bada0000-0000-0000-0000-0000000000a5'
\set photo 'bada0000-0000-0000-0000-0000000000b1'

-- Everything below is rolled back at the end.
begin;
-- Tess owns Tidy Lawns, Olga is in its office, Lou leads North with Cy on it, Ray is field crew on
-- no crew, and Al subs for them. Eve owns another business.
insert into auth.users (id, email, raw_user_meta_data) values
  (:'tess', 'tess@tidy.test', '{"full_name": "Tess Tidy"}'), (:'olga', 'olga@tidy.test', '{"full_name": "Olga Office"}'),
  (:'lou', 'lou@tidy.test', '{"full_name": "Lou North"}'), (:'cy', 'cy@tidy.test', '{"full_name": "Cy Crew"}'),
  (:'ray', 'ray@tidy.test', '{"full_name": "Ray Crew"}'), (:'al', 'al@apex.test', '{"full_name": "Al Apex"}'),
  (:'eve', 'eve@other.test', '{"full_name": "Eve Other"}');
set local role authenticated;
select tvm.as_user(:'eve');
select public.create_company('Other Yards', 'general') as other \gset
select tvm.as_user(:'tess');
select public.create_company('Tidy Lawns', 'general') as co \gset
reset role;
select tvm.as_nobody();
update public.companies set settings = jsonb_set(settings, '{clock}', '{"mode": "visits"}') where id = :'co';
insert into public.memberships (company_id, user_id, role) values (:'co', :'olga', 'office'), (:'co', :'lou', 'crew_lead'), (:'co', :'cy', 'field_crew'), (:'co', :'ray', 'field_crew');
insert into public.subcontractors (id, company_id, name) values ('bada0000-0000-0000-0000-0000000000c1', :'co', 'Apex Mowing');
insert into public.memberships (company_id, user_id, role, subcontractor_id) values (:'co', :'al', 'subcontractor', 'bada0000-0000-0000-0000-0000000000c1');
insert into public.crews (company_id, name, lead_user_id) values (:'co', 'North', :'lou') returning id as north \gset
insert into public.crew_members (company_id, crew_id, user_id) values (:'co', :'north', :'cy');
insert into public.clients (company_id, display_name) values (:'co', 'Rae Lopez') returning id as rae \gset
insert into public.jobs (company_id, client_id, title) values (:'co', :'rae', 'Mowing') returning id as job \gset
select private.company_today(:'co') as today, date_trunc('minute', now()) - interval '2 hours' as t0 \gset
insert into public.visits (company_id, job_id, title, crew_id, status, scheduled_on, eta_at) values (:'co', :'job', 'Front yard', :'north', 'in_progress', :'today', now()) returning id as v1 \gset
insert into public.visits (company_id, job_id, title, crew_id, scheduled_on) values (:'co', :'job', 'Back yard', :'north', :'today') returning id as v2 \gset
insert into public.visits (company_id, job_id, title, status, scheduled_on) values (:'co', :'job', 'Hedges', 'in_progress', :'today') returning id as v3 \gset
insert into public.visit_assignees (company_id, visit_id, user_id) values (:'co', :'v3', :'al'), (:'co', :'v3', :'ray');
insert into public.time_entries (company_id, user_id, visit_id, job_id, category, started_at) values (:'co', :'cy', :'v1', :'job', 'visit', :'t0') returning id as cy_clock \gset
insert into public.time_entries (company_id, user_id, visit_id, job_id, category, started_at) values (:'co', :'lou', :'v1', :'job', 'visit', :'t0') returning id as lou_clock \gset

\o
\echo 'Reporting a visit that couldn''t be done'
\o /dev/null
set local role authenticated;
select tvm.as_user(:'cy');
select tvm.expect_error(format('select public.report_visit_miss(%L, %L, %L, %L, %L, %L)', :'v1', :'r1', 'other', '  ', '{}', :'today'), 'something else needs a few words');
select tvm.expect_error(format('select public.report_visit_miss(%L, %L, %L, %L, %L, %L)', :'v1', :'r1', 'bored', null, '{}', :'today'), 'only a reason it knows');
select public.report_visit_miss(:'v1', :'r1', 'no_access', ' The gate code changed ', array[:'photo']::uuid[], :'today', :'t0'::timestamptz + interval '1 hour') as said \gset
select tvm.check(:'said' = 'told', 'the crew on it reports it');
select tvm.check((select count(*) = 1 from public.visit_misses where visit_id = :'v1'), 'and reads it back');
reset role;
select tvm.check((select status = 'scheduled' and completed_at is null and eta_at is null from public.visits where id = :'v1'), 'the visit goes back to scheduled, never finished');
select tvm.check((select reason = 'no_access' and note = 'The gate code changed' and photo_ids = array[:'photo']::uuid[] and reported_by = :'cy'
  and reported_at = :'t0'::timestamptz + interval '1 hour' from tvm.open(:'v1')), 'with the reason, the words, the photos, who and when it was tapped');
select tvm.check((select bool_and(ended_at = :'t0'::timestamptz + interval '1 hour') from public.time_entries where id in (:'cy_clock', :'lou_clock')), 'every clock on it ends at the tap');
select tvm.check(tvm.told(:'v1') = array[:'tess', :'olga', :'lou']::uuid[], 'the owner, the office and the crew''s lead are told');
select tvm.check((select bool_and(n.title = 'Cy Crew couldn''t do Front yard (Rae Lopez)' and n.body like 'Booked %. Couldn''t get in. The gate code changed'
  and n.link = '/schedule?date=' || :'today' || '&visit=' || :'v1') from public.notifications n where n.kind = 'visit_miss'), 'with what happened, opening the visit');
select tvm.check((select count(*) = 1 from public.activity where subject_id = :'v1' and verb = 'visit.missed' and summary = 'Couldn''t be done: Front yard (Rae Lopez)' and actor_id = :'cy'), 'and it''s in the activity');

-- The phone sends it again, not having heard back.
set local role authenticated;
select tvm.as_user(:'cy');
select public.report_visit_miss(:'v1', :'r1', 'no_access', 'The gate code changed', '{}', :'today') as said \gset
reset role;
select tvm.check(:'said' = 'told' and (select count(*) = 1 from public.visit_misses where visit_id = :'v1') and cardinality(tvm.told(:'v1')) = 3, 'sent twice, it''s one report and tells nobody again');

\o
\echo 'Who may report, read and close one'
\o /dev/null
set local role authenticated;
select tvm.as_user(:'ray');
select tvm.expect_error(format('select public.report_visit_miss(%L, %L, %L, null, %L, %L)', :'v2', :'r2', 'weather', '{}', :'today'), 'field crew report only their own visits');
select tvm.check((select count(*) = 0 from public.visit_misses), 'and read nothing of anyone else''s');
select tvm.expect_error(format('select public.visit_miss_handled(%L)', :'r1'), 'nor close one');
select tvm.expect_error(format('update public.visits set status = %L where id = %L', 'scheduled', :'v3'), 'a field crew member still can''t move a visit back otherwise');
select tvm.as_user(:'cy');
select tvm.expect_error(format('select public.visit_miss_handled(%L)', :'r1'), 'whoever reported it doesn''t close it either');
select tvm.expect_error(format('insert into public.visit_misses (company_id, visit_id, reason) values (%L, %L, %L)', :'co', :'v2', 'weather'), 'nobody writes one past the function');
select tvm.as_user(:'eve');
select tvm.expect_error(format('select public.report_visit_miss(%L, %L, %L, null, %L, %L)', :'v2', :'r2', 'weather', '{}', :'today'), 'another business can''t report on it');
select tvm.check((select count(*) = 0 from public.visit_misses), 'or read it');
select tvm.expect_error(format('select public.visit_miss_handled(%L)', :'r1'), 'or close it');
select tvm.as_user(:'olga');
select tvm.check((select count(*) = 1 from public.visit_misses where id = :'r1'), 'the office reads it');
select public.visit_miss_handled(:'r1');
reset role;
select tvm.check((select handled_at is not null and handled_by = :'olga' from public.visit_misses where id = :'r1'), 'and marks it seen to');

\o
\echo 'A visit that moves on closes its report'
\o /dev/null
set local role authenticated;
select tvm.as_user(:'cy');
select public.report_visit_miss(:'v2', :'r2', 'animal', null, '{}', :'today');
select public.report_visit_miss(:'v2', :'r3', 'weather', null, '{}', :'today');
reset role;
select tvm.check((select id = :'r3' from tvm.open(:'v2')) and (select handled_at is not null from public.visit_misses where id = :'r2'), 'a newer report takes the place of the one open');
set local role authenticated;
select tvm.as_user(:'cy');
update public.visits set status = 'in_progress' where id = :'v2';
reset role;
select tvm.check((select (tvm.open(:'v2')).id is null), 'started again, it''s closed');
select tvm.as_nobody();
insert into public.visit_misses (id, company_id, visit_id, reason) values (:'r4', :'co', :'v2', 'weather');
update public.visits set route_order = 3, notes = 'Side gate' where id = :'v2';
select tvm.check((select (tvm.open(:'v2')).id = :'r4'), 'its notes or its place on the route changing doesn''t close it');
update public.visits set status = 'scheduled', scheduled_on = :'today'::date + 1 where id = :'v2';
select tvm.check((select (tvm.open(:'v2')).id is null), 'moved to another day, it''s closed');

\o
\echo 'A report that arrives late'
\o /dev/null
set local role authenticated;
select tvm.as_user(:'cy');
select tvm.check(public.report_visit_miss(:'v2', :'r5', 'animal', null, '{}', :'today') = 'moved', 'the office moved the visit meanwhile: nothing changes');
reset role;
select tvm.check((select (tvm.open(:'v2')).id is null) and not exists (select 1 from public.visit_misses where id = :'r5'), 'and nobody is told');
-- Lou starts it after Cy's tap, which had no signal.
set local role authenticated;
select tvm.as_user(:'lou');
update public.visits set status = 'in_progress' where id = :'v1';
select tvm.as_user(:'cy');
select tvm.check(public.report_visit_miss(:'v1', :'r5', 'animal', null, '{}', :'today', now() - interval '20 minutes') = 'under_way', 'someone else started it after the tap');
reset role;
select tvm.check((select status = 'in_progress' from public.visits where id = :'v1'), 'and it stays started');
select tvm.as_nobody();
update public.visits set status = 'completed' where id = :'v1';
set local role authenticated;
select tvm.as_user(:'cy');
select tvm.check(public.report_visit_miss(:'v1', :'r5', 'animal', null, '{}', :'today') = 'completed', 'finished already, it stays finished');
reset role;
select tvm.check((select status = 'completed' from public.visits where id = :'v1'), 'and isn''t reopened by it');

\o
\echo 'Subs'
\o /dev/null
set local role authenticated;
select tvm.as_user(:'al');
select tvm.expect_error(format('update public.visits set status = %L where id = %L', 'scheduled', :'v3'), 'a sub still can''t move a visit back otherwise');
select tvm.expect_error(format('select public.report_visit_miss(%L, %L, %L, null, %L, %L)', :'v2', :'r5', 'animal', '{}', :'today'), 'nor report one that isn''t theirs');
select tvm.check(public.report_visit_miss(:'v3', :'r5', 'nobody_there', null, '{}', :'today') = 'told', 'they report their own');
select tvm.check((select count(*) = 1 from public.visit_misses) and (select status = 'scheduled' from public.visits where id = :'v3'), 'which goes back to scheduled, and they read it');
select tvm.expect_error(format('update public.visits set status = %L, title = %L where id = %L', 'en_route', 'Mine', :'v3'), 'what a sub may change is as it was afterwards');
select tvm.as_user(:'ray');
select tvm.check(public.report_visit_miss(:'v3', 'bada0000-0000-0000-0000-0000000000a6', 'client_said_no', 'Rae owes from last month', '{}', :'today') = 'told', 'the team member on the same visit reports it too');
select tvm.as_user(:'al');
select tvm.check((select count(*) = 1 and bool_and(id = :'r5') from public.visit_misses), 'and the sub doesn''t read the team''s words');
reset role;
rollback;

drop schema tvm cascade;
\o
\echo 'All visit miss tests passed.'
