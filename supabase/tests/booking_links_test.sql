-- Database tests for someone's own booking link (20261219000600_booking_links): nobody signed in
-- reads, writes or books through the tables or functions (the API does), a link is a member's own,
-- book_meeting keeps to the link's days, hours, notice, free time and most a day and to whatever
-- keeps the person busy, holds one email to two upcoming times, and puts the time on their row of
-- the schedule; cancel_meeting cancels once and takes the entry off; leaving the team ends the link.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tbkl;
grant usage on schema tbkl to authenticated, anon, service_role;
create function tbkl.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tbkl.expect_error(p_sql text, p_what text, p_code text default null) returns void language plpgsql as $$
begin
  begin execute p_sql;
  exception when others then
    if p_code is not null and sqlstate <> p_code then raise exception 'FAIL (% instead of %): % (%)', sqlstate, p_code, p_what, sqlerrm; end if;
    raise notice 'ok - % (%)', p_what, sqlerrm;
    return;
  end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
grant execute on all functions in schema tbkl to authenticated, anon, service_role;

-- Ola owns Oak Gutters, where Cal leads Crew A and Fay is on it too; Ed owns Elm Snow.
insert into auth.users (id, email, raw_user_meta_data) values
  ('b0c10000-0000-0000-0000-000000000001', 'ola@oak.test', '{"full_name": "Ola Oak"}'),
  ('b0c10000-0000-0000-0000-000000000002', 'cal@oak.test', '{"full_name": "Cal Crew"}'),
  ('b0c10000-0000-0000-0000-000000000003', 'fay@oak.test', '{"full_name": "Fay Field"}'),
  ('b0c10000-0000-0000-0000-000000000009', 'ed@elm.test', '{"full_name": "Ed Elm"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "b0c10000-0000-0000-0000-000000000009", "role": "authenticated"}', true);
select public.create_company('Elm Snow', 'general') as other \gset
select set_config('request.jwt.claims', '{"sub": "b0c10000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Oak Gutters', 'gutters', 'America/Chicago') as co \gset
commit;

\set cal 'b0c10000-0000-0000-0000-000000000002'
\set fay 'b0c10000-0000-0000-0000-000000000003'
\set ed 'b0c10000-0000-0000-0000-000000000009'
insert into public.memberships (company_id, user_id, role) values (:'co', :'cal', 'crew_lead'), (:'co', :'fay', 'field_crew');
insert into public.crews (company_id, name) values (:'co', 'Crew A') returning id as crew \gset
insert into public.crew_members (company_id, crew_id, user_id) values (:'co', :'crew', :'cal'), (:'co', :'crew', :'fay');

-- Tomorrow and the day after, where Oak is, and times on them.
select ((now() at time zone 'America/Chicago')::date + 1) as d1, ((now() at time zone 'America/Chicago')::date + 2) as d2 \gset
select extract(dow from :'d1'::date)::int as dow1, extract(dow from :'d2'::date)::int as dow2 \gset
create function tbkl.at(p_day date, p_time text) returns timestamptz language sql as $$ select (p_day + p_time::time) at time zone 'America/Chicago' $$;
grant execute on function tbkl.at(date, text) to authenticated, anon, service_role;

-- Cal's link: every day, 9 to 5, half an hour, no notice.
insert into public.booking_links (company_id, user_id, slug, title, minutes, days, day_start, day_end, notice_minutes, horizon_days)
values (:'co', :'cal', 'cal-crew', 'Estimate visit', 30, '{0,1,2,3,4,5,6}', '09:00', '17:00', 0, 30) returning id as link \gset

-- Nobody signed in, from any business, reads, writes or books: the API does.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "b0c10000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
select tbkl.expect_error('select count(*) from public.booking_links', 'the person can''t read their link from the browser');
select tbkl.expect_error('select count(*) from public.meetings', 'or what was booked from it');
select tbkl.expect_error(format('update public.booking_links set active = false where id = %L', :'link'), 'or change it');
select tbkl.expect_error(format($s$select public.book_meeting(%L, now() + interval '1 day', 'x', null, 'Mal', 'mal@example.com', '', '', 'h', 's')$s$, :'link'), 'or book through the database');
select tbkl.expect_error(format('select * from public.person_busy_times(%L, %L, now(), now() + interval ''1 day'')', :'co', :'cal'), 'or read when someone is busy');
select tbkl.expect_error(format('select public.cancel_meeting(gen_random_uuid(), %L)', 'guest'), 'or cancel one');
commit;
begin;
set local role anon;
select tbkl.expect_error('select count(*) from public.booking_links', 'someone not signed in can''t read links either');
select tbkl.expect_error(format($s$select public.book_meeting(%L, now() + interval '1 day', 'x', null, 'Mal', 'mal@example.com', '', '', 'h', 's')$s$, :'link'), 'or book');
commit;

-- What a link can hold.
select tbkl.expect_error(format($i$insert into public.booking_links (company_id, user_id, slug) values (%L, %L, 'ed-elm')$i$, :'co', :'ed'), 'a link is one of the business''s own people''s');
select tbkl.expect_error(format($i$insert into public.booking_links (company_id, user_id, slug) values (%L, %L, 'cal-crew')$i$, :'co', :'fay'), 'two links in a business never share a name');
select tbkl.expect_error(format($i$insert into public.booking_links (company_id, user_id, slug) values (%L, %L, 'Fay Field')$i$, :'co', :'fay'), 'a link''s name is letters, numbers and dashes');
select tbkl.expect_error(format($i$insert into public.booking_links (company_id, user_id, slug, day_start, day_end) values (%L, %L, 'fay', '17:00', '09:00')$i$, :'co', :'fay'), 'its day ends after it starts');
select tbkl.expect_error(format($i$insert into public.booking_links (company_id, user_id, slug, days) values (%L, %L, 'fay', '{1,7}')$i$, :'co', :'fay'), 'its days are days of the week');
select tbkl.expect_error(format($i$insert into public.booking_links (company_id, user_id, slug, minutes) values (%L, %L, 'fay', 5)$i$, :'co', :'fay'), 'and a meeting is 15 minutes at least');

-- A booking: on Cal's row of the schedule, as an entry of the office's own, listed for Cal.
select public.book_meeting(:'link', tbkl.at(:'d1', '10:00'), 'Estimate visit with Mal Ames', 'Booked from your booking link by Mal Ames.', 'Mal Ames', 'mal@example.com', '918-555-0111', 'Gate on the left', 'hash-1', 'sealed-1') as booked \gset
select (:'booked'::jsonb ->> 'visit_id') as visit, (:'booked'::jsonb ->> 'meeting_id') as meeting \gset
select tbkl.check((select kind = 'event' and status = 'scheduled' and title = 'Estimate visit with Mal Ames' and starts_at = tbkl.at(:'d1', '10:00') and ends_at = tbkl.at(:'d1', '10:30') and job_id is null and address is null from public.visits where id = :'visit'),
  'the time is an entry on the schedule, with no job, client or address');
select tbkl.check((select array_agg(user_id) = array[:'cal'::uuid] from public.visit_assignees where visit_id = :'visit'), 'with the person whose link it is on it');
select tbkl.check((select link_id = :'link'::uuid and host_id = :'cal'::uuid and status = 'booked' and guest_note = 'Gate on the left' and cancel_token_hash = 'hash-1' from public.meetings where id = :'meeting'), 'and the meeting keeps who booked it and the key to their page');

-- Times it doesn't offer.
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '10:00'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d1'), 'a time already booked isn''t booked twice', 'CBTKN');
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '10:15'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d1'), 'nor one that overlaps it', 'CBTKN');
insert into public.visits (company_id, kind, title, starts_at, ends_at, crew_id) values (:'co', 'event', 'Crew meeting', tbkl.at(:'d1', '13:00'), tbkl.at(:'d1', '14:00'), :'crew');
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '13:30'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d1'), 'nor one while their crew has a visit with nobody picked', 'CBTKN');
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '08:30'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d1'), 'nor one before the link''s hours', 'CBTKN');
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '16:45'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d1'), 'nor one that runs past them', 'CBTKN');
select tbkl.expect_error(format($s$select public.book_meeting(%L, now() - interval '1 hour', 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link'), 'nor one that has passed', 'CBTKN');
update public.booking_links set buffer_minutes = 30 where id = :'link';
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '10:45'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d1'), 'nor one inside the free time kept around another', 'CBTKN');
update public.booking_links set buffer_minutes = 0, days = array[:dow2]::smallint[] where id = :'link';
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '11:00'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d1'), 'nor one on a day the link doesn''t offer', 'CBTKN');
update public.booking_links set days = '{0,1,2,3,4,5,6}', max_per_day = 1 where id = :'link';
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '15:00'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d1'), 'nor one on a day with its most bookings', 'CBTKN');
update public.booking_links set max_per_day = null, notice_minutes = 2880 where id = :'link';
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '15:00'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d1'), 'nor one sooner than its notice', 'CBTKN');
update public.booking_links set notice_minutes = 0, horizon_days = 1 where id = :'link';
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '15:00'), 'x', null, 'Bo', 'bo@example.com', '', '', 'h2', 's')$s$, :'link', :'d2'), 'nor one past how far ahead it books', 'CBTKN');
update public.booking_links set horizon_days = 30 where id = :'link';

-- Somebody else on the crew being busy doesn't make Cal busy.
insert into public.visits (company_id, kind, title, starts_at, ends_at, crew_id) values (:'co', 'task', 'Fay''s stop', tbkl.at(:'d1', '15:00'), tbkl.at(:'d1', '16:00'), :'crew') returning id as fays \gset
insert into public.visit_assignees (company_id, visit_id, user_id) values (:'co', :'fays', :'fay');
select public.book_meeting(:'link', tbkl.at(:'d1', '15:00'), 'x', null, 'Mal Ames', 'MAL@example.com', '', '', 'hash-2', 'sealed-2') as second \gset
select tbkl.check(true, 'a time a crewmate is busy, with Cal not on it, is offered');

-- One email, two upcoming times from a link at most.
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '11:00'), 'x', null, 'Mal', ' mal@EXAMPLE.com ', '', '', 'h3', 's')$s$, :'link', :'d2'), 'a third upcoming time for the same email is refused', 'CBONE');

-- Busy times read for one person: theirs, their crew's with nobody picked, calendars that block theirs.
insert into public.calendar_sources (company_id, kind, app, name) values (:'co', 'file', 'ics_calendar', 'Holidays') returning id as holidays \gset
insert into public.calendar_events (company_id, source_id, key, title, starts_on, ends_on, starts_at, ends_at) values (:'co', :'holidays', 'k1', 'Closed', :'d2', :'d2', tbkl.at(:'d2', '12:00'), tbkl.at(:'d2', '13:00'));
insert into public.calendar_sources (company_id, kind, app, name, user_id) values (:'co', 'file', 'ics_calendar', 'Fay''s own', :'fay') returning id as fays_cal \gset
insert into public.calendar_events (company_id, source_id, key, title, starts_on, ends_on, starts_at, ends_at) values (:'co', :'fays_cal', 'k2', 'Dentist', :'d2', :'d2', tbkl.at(:'d2', '14:00'), tbkl.at(:'d2', '15:00'));
create temp table busy as select * from public.person_busy_times(:'co', :'cal', tbkl.at(:'d1', '00:00'), tbkl.at(:'d2', '23:59'));
select tbkl.check(exists (select 1 from busy where starts_at = tbkl.at(:'d1', '10:00')), 'Cal is busy when they''re on a visit');
select tbkl.check(exists (select 1 from busy where starts_at = tbkl.at(:'d1', '13:00')), 'and when their crew has one with nobody picked');
select tbkl.check(not exists (select 1 from busy where starts_at = tbkl.at(:'d1', '15:00') and ends_at = tbkl.at(:'d1', '16:00')), 'but not for a crewmate''s own stop');
select tbkl.check(exists (select 1 from busy where starts_at = tbkl.at(:'d2', '12:00')), 'and when the whole team''s calendar blocks time');
select tbkl.check(not exists (select 1 from busy where starts_at = tbkl.at(:'d2', '14:00')), 'but not for someone else''s own calendar');
select tbkl.check(not exists (select 1 from public.person_busy_times(:'other', :'cal', tbkl.at(:'d1', '00:00'), tbkl.at(:'d2', '23:59'))), 'nor anything of another business');

-- Cancelling: once, and the entry comes off the schedule.
select tbkl.check(public.cancel_meeting(:'meeting', 'guest'), 'whoever booked cancels');
select tbkl.check((select status = 'cancelled' and cancelled_by = 'guest' and cancelled_at is not null from public.meetings where id = :'meeting'), 'the meeting says who cancelled');
select tbkl.check((select status = 'cancelled' from public.visits where id = :'visit'), 'and its entry is cancelled');
select tbkl.check(not public.cancel_meeting(:'meeting', 'business', true), 'a second cancel finds it cancelled already');
select tbkl.expect_error(format('select public.cancel_meeting(%L, %L)', :'meeting', 'someone'), 'only whoever booked or the business cancels');
select public.book_meeting(:'link', tbkl.at(:'d1', '10:00'), 'x', null, 'Bo', 'bo@example.com', '', '', 'hash-4', 'sealed-4') as again \gset
select tbkl.check(true, 'a cancelled time is offered again');
select tbkl.expect_error($s$select public.book_meeting(gen_random_uuid(), now(), 'x', null, 'Bo', 'bo@example.com', '', '', 'h', 's')$s$, 'a link that isn''t there takes no bookings', 'P0002');
update public.booking_links set active = false where id = :'link';
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '11:00'), 'x', null, 'Cy', 'cy@example.com', '', '', 'h5', 's')$s$, :'link', :'d2'), 'a link turned off takes no bookings', 'P0002');
update public.booking_links set active = true where id = :'link';
update public.memberships set active = false where company_id = :'co' and user_id = :'cal';
select tbkl.expect_error(format($s$select public.book_meeting(%L, tbkl.at(%L, '11:00'), 'x', null, 'Cy', 'cy@example.com', '', '', 'h5', 's')$s$, :'link', :'d2'), 'nor does the link of someone taken off the team', 'P0002');

-- The entry deleted: the meeting stays, for the task that tells whoever booked.
delete from public.visits where id = (:'second'::jsonb ->> 'visit_id')::uuid;
select tbkl.check((select visit_id is null and status = 'booked' from public.meetings where id = (:'second'::jsonb ->> 'meeting_id')::uuid), 'deleting the entry keeps the meeting, without it');

-- Leaving the team ends the link; what was booked stays.
delete from public.memberships where company_id = :'co' and user_id = :'cal';
select tbkl.check(not exists (select 1 from public.booking_links where id = :'link'), 'someone who leaves takes their link with them');
select tbkl.check((select count(*) = 3 and bool_and(link_id is null) from public.meetings where company_id = :'co'), 'and what was booked from it stays');

delete from public.companies where id in (:'co', :'other');
select tbkl.check(not exists (select 1 from public.meetings), 'a business''s meetings go with it');

\echo 'All booking link tests passed.'
