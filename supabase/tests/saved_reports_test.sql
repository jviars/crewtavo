-- Database tests for 20261211141000_saved_reports.sql: when a saved report is next sent (7am where
-- the business is, on its day, through a change of clocks) and the dates each send covers; who sees,
-- saves, changes and deletes saved reports, who's on their lists and who stops their own emails;
-- what a person can't set; and the server's claim, which queues what's due once.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tsr;
grant usage on schema tsr to anon, authenticated, service_role;
create function tsr.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tsr.error_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate || ': ' || sqlerrm;
end $$;
create function tsr.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
-- How many rows a statement changed, as the person running it.
create function tsr.changed(p_sql text) returns integer language plpgsql as $$
declare v integer;
begin
  execute p_sql;
  get diagnostics v = row_count;
  return v;
end $$;
grant execute on all functions in schema tsr to anon, authenticated, service_role;

-- When it's next sent: Thursday Dec 10 2026 in New York (UTC-5 until March).
select tsr.check(private.report_next_send('weekly', 1, 'America/New_York', '2026-12-10 12:00Z') = '2026-12-14 12:00Z', 'weekly on Mondays: the next Monday at 7am where the business is');
select tsr.check(private.report_next_send('weekly', 1, 'America/New_York', '2026-12-14 11:59Z') = '2026-12-14 12:00Z', 'on a Monday before 7am, that morning');
select tsr.check(private.report_next_send('weekly', 1, 'America/New_York', '2026-12-14 12:00Z') = '2026-12-21 12:00Z', 'at 7am on the Monday itself, the Monday after');
select tsr.check(private.report_next_send('weekly', 4, 'America/New_York', '2026-12-10 11:00Z') = '2026-12-10 12:00Z', 'weekly on Thursdays, on a Thursday at 6am: that day');
select tsr.check(private.report_next_send('weekly', 7, 'Pacific/Auckland', '2026-12-10 12:00Z') = '2026-12-12 18:00Z', 'Sunday 7am in Auckland is Saturday evening in UTC');
select tsr.check(private.report_next_send('monthly', 1, 'America/New_York', '2026-12-10 12:00Z') = '2027-01-01 12:00Z', 'monthly on the 1st: the 1st of next month');
select tsr.check(private.report_next_send('monthly', 28, 'America/New_York', '2026-12-10 12:00Z') = '2026-12-28 12:00Z', 'monthly on the 28th: later this month');
select tsr.check(private.report_next_send('monthly', 1, 'America/New_York', '2027-03-05 12:00Z') = '2027-04-01 11:00Z', 'after the clocks change, still 7am there (UTC-4)');
select tsr.check(private.report_next_send('none', 1, 'America/New_York', now()) is null, 'not scheduled: never');
select tsr.check(private.report_next_send('weekly', 1, null, '2026-12-10 12:00Z') = '2026-12-14 07:00Z', 'no time zone: UTC');

-- The dates each send covers.
select tsr.check((select (from_date, to_date) = ('2026-12-07'::date, '2026-12-13'::date) from private.report_period('weekly', '2026-12-14')), 'a weekly send covers the 7 days before it');
select tsr.check((select (from_date, to_date) = ('2026-12-01'::date, '2026-12-31'::date) from private.report_period('monthly', '2027-01-01')), 'a monthly send covers the month before it');
select tsr.check((select (from_date, to_date) = ('2027-02-01'::date, '2027-02-28'::date) from private.report_period('monthly', '2027-03-15')), 'sent mid-month, still the whole month before');

insert into auth.users (id, email, raw_user_meta_data) values
  ('5aa00000-0000-0000-0000-000000000001', 'owner@sr.test', '{"full_name": "Pat Owner"}'),
  ('5aa00000-0000-0000-0000-000000000002', 'admin@sr.test', '{"full_name": "Ada Admin"}'),
  ('5aa00000-0000-0000-0000-000000000003', 'office@sr.test', '{"full_name": "Oli Office"}'),
  ('5aa00000-0000-0000-0000-000000000004', 'desk@sr.test', '{"full_name": "Dee Desk"}'),
  ('5aa00000-0000-0000-0000-000000000005', 'crew@sr.test', '{"full_name": "Cal Crew"}'),
  ('5aa00000-0000-0000-0000-000000000006', 'other@sr.test', '{"full_name": "Otto Other"}');
\set owner '5aa00000-0000-0000-0000-000000000001'
\set admin '5aa00000-0000-0000-0000-000000000002'
\set office '5aa00000-0000-0000-0000-000000000003'
\set desk '5aa00000-0000-0000-0000-000000000004'
\set crew '5aa00000-0000-0000-0000-000000000005'
\set other '5aa00000-0000-0000-0000-000000000006'

begin;
set local role authenticated;
select tsr.as_user(:'owner');
select public.create_company('Report Lawns', 'general') as co \gset
update public.companies set timezone = 'America/New_York' where id = :'co';
-- Dee is office staff without "Finance and metrics".
insert into public.company_roles (company_id, name, base_role, permissions) values (:'co', 'Front desk', 'office', '{sales,invoices}') returning id as desk_role \gset
select tsr.as_user(:'other');
select public.create_company('Other Lawns', 'general') as other_co \gset
commit;
-- Admins are made in Settings → People; here, straight in.
insert into public.memberships (company_id, user_id, role, role_id) values
  (:'co', :'admin', 'admin', null), (:'co', :'office', 'office', null), (:'co', :'desk', 'office', :'desk_role'), (:'co', :'crew', 'field_crew', null);

-- Saving: the dates and the next send are the database's to work out.
begin;
set local role authenticated;
select tsr.as_user(:'owner');
insert into public.saved_reports (company_id, name, view, range_preset, schedule, send_day, created_by, next_send_at, last_sent_at)
values (:'co', 'Weekly sales', 'sales', 'last_month', 'weekly', 1, :'office', now() - interval '1 day', now())
returning id as weekly, created_by as weekly_by, next_send_at as weekly_next \gset
select tsr.check(:'weekly_by' = :'owner', 'who saved it is whoever saved it, whatever was sent');
select tsr.check((select last_sent_at is null from public.saved_reports where id = :'weekly'), 'it has never been sent');
select tsr.check(:'weekly_next'::timestamptz = private.report_next_send('weekly', 1, 'America/New_York', now()), 'its next send follows its schedule, not what was sent');
select tsr.check(extract(isodow from (:'weekly_next'::timestamptz at time zone 'America/New_York')) = 1 and (:'weekly_next'::timestamptz at time zone 'America/New_York')::time = '07:00', 'a Monday at 7am in New York');
insert into public.saved_reports (company_id, name, view, range_preset, range_from, range_to) values (:'co', 'Summer work', 'work', 'custom', '2026-06-01', '2026-08-31') returning id as summer \gset
select tsr.check((select next_send_at is null from public.saved_reports where id = :'summer'), 'a report that isn''t scheduled is never due');
select tsr.check(tsr.error_of(format('insert into public.saved_reports (company_id, name, view, range_preset) values (%L, %L, %L, %L)', :'co', 'Bad', 'sales', 'custom')) like '23514:%', 'custom dates need both dates');
select tsr.check(tsr.error_of(format('insert into public.saved_reports (company_id, name, view) values (%L, %L, %L)', :'co', 'Bad', 'payroll')) like '23514:%', 'only the Metrics views');
select tsr.check(tsr.error_of(format('insert into public.saved_reports (company_id, name, view, schedule, send_day) values (%L, %L, %L, %L, 9)', :'co', 'Bad', 'sales', 'weekly')) like '23514:%', 'a weekly report''s day is a weekday');
select tsr.check(tsr.error_of(format('insert into public.saved_reports (company_id, name, view, formats) values (%L, %L, %L, %L)', :'co', 'Bad', 'sales', '{xlsx}')) like '23514:%', 'sent as PDF or CSV');
select tsr.check(tsr.error_of(format('insert into public.saved_reports (company_id, name, view) values (%L, %L, %L)', :'co', '   ', 'sales')) like '23514:%', 'it has a name');
select tsr.check(tsr.error_of(format('update public.saved_reports set last_sent_at = now() where id = %L', :'weekly')) like '42501:%', 'nobody marks it sent but the server');
select tsr.check(tsr.error_of(format('update public.saved_reports set next_send_at = now() where id = %L', :'weekly')) like '42501:%', 'nobody makes it due but the server');
update public.saved_reports set schedule = 'monthly', send_day = 15 where id = :'weekly';
select tsr.check((select next_send_at = private.report_next_send('monthly', 15, 'America/New_York', now()) from public.saved_reports where id = :'weekly'), 'a new schedule, a new next send');
update public.saved_reports set name = 'Monthly sales' where id = :'weekly';
select tsr.check((select next_send_at = private.report_next_send('monthly', 15, 'America/New_York', now()) from public.saved_reports where id = :'weekly'), 'renaming it keeps it');
update public.saved_reports set schedule = 'none' where id = :'summer';
select tsr.check((select next_send_at is null from public.saved_reports where id = :'summer'), 'not scheduled: no next send');
-- Someone in the company, on the list.
insert into public.saved_report_recipients (report_id, company_id, user_id) values (:'weekly', :'co', :'office'), (:'weekly', :'co', :'admin');
select tsr.check(tsr.error_of(format('insert into public.saved_report_recipients (report_id, company_id, user_id) values (%L, %L, %L)', :'weekly', :'co', :'other')) like '23503:%', 'only the company''s own team');
select tsr.check(tsr.error_of(format('insert into public.saved_report_recipients (report_id, company_id, user_id) values (%L, %L, %L)', :'weekly', :'other_co', :'other')) <> 'none', 'never on another company''s report');
commit;

-- Who sees and changes them.
begin;
set local role authenticated;
select tsr.as_user(:'office');
select tsr.check((select count(*) from public.saved_reports where company_id = :'co') = 2, 'office staff with Finance and metrics see the company''s saved reports');
select tsr.check((select count(*) from public.saved_report_recipients where report_id = :'weekly') = 2, 'and who each goes to');
insert into public.saved_reports (company_id, name, view) values (:'co', 'My team hours', 'team') returning id as mine \gset
select tsr.check(tsr.changed(format('update public.saved_reports set name = %L where id = %L', 'Mine now', :'weekly')) = 0, 'office staff don''t change someone else''s');
select tsr.check(tsr.changed(format('delete from public.saved_reports where id = %L', :'weekly')) = 0, 'or delete it');
select tsr.check(tsr.error_of(format('insert into public.saved_report_recipients (report_id, company_id, user_id) values (%L, %L, %L)', :'weekly', :'co', :'office')) like '42501:%', 'or change who it goes to');
select tsr.check(tsr.changed(format('delete from public.saved_report_recipients where report_id = %L', :'weekly')) = 0, 'or take people off it');
select tsr.check(tsr.changed(format('update public.saved_reports set name = %L where id = %L', 'My hours', :'mine')) = 1, 'they change their own');
insert into public.saved_report_recipients (report_id, company_id, user_id) values (:'mine', :'co', :'owner');
select tsr.check(tsr.error_of(format('update public.saved_reports set company_id = %L where id = %L', :'other_co', :'mine')) like '42501:%', 'a report stays in its company');
select tsr.as_user(:'admin');
select tsr.check(tsr.changed(format('update public.saved_reports set formats = %L where id = %L', '{csv}', :'mine')) = 1, 'admins change anyone''s');
select tsr.as_user(:'desk');
select tsr.check((select count(*) from public.saved_reports) = 0 and (select count(*) from public.saved_report_recipients) = 0, 'office staff without Finance and metrics see none');
select tsr.check(tsr.error_of(format('insert into public.saved_reports (company_id, name, view) values (%L, %L, %L)', :'co', 'Sneaky', 'sales')) like '42501:%', 'and save none');
select tsr.as_user(:'crew');
select tsr.check((select count(*) from public.saved_reports) = 0, 'field crews see none');
select tsr.check(tsr.error_of('select public.claim_saved_reports()') like '42501:%', 'only the server claims what''s due');
select tsr.as_user(:'other');
select tsr.check((select count(*) from public.saved_reports) = 0, 'another company sees none');
select tsr.as_user(:'owner');
select tsr.check(tsr.changed(format('delete from public.saved_reports where id = %L', :'mine')) = 1, 'the owner deletes anyone''s');
select tsr.check((select count(*) from public.saved_report_recipients where report_id = :'mine') = 0, 'its list goes with it');
commit;

-- Stopping one's own emails.
begin;
set local role authenticated;
select tsr.as_user(:'office');
insert into public.saved_report_optouts (report_id, company_id, user_id) values (:'weekly', :'co', :'office');
select tsr.check(tsr.error_of(format('insert into public.saved_report_optouts (report_id, company_id, user_id) values (%L, %L, %L)', :'weekly', :'co', :'admin')) like '42501:%', 'nobody stops someone else''s');
select tsr.as_user(:'owner');
select tsr.check((select count(*) from public.saved_report_optouts) = 0, 'and nobody sees another''s');
select tsr.check(tsr.changed(format('delete from public.saved_report_optouts where report_id = %L', :'weekly')) = 0, 'so nobody turns them back on');
delete from public.saved_report_recipients where report_id = :'weekly' and user_id = :'office';
insert into public.saved_report_recipients (report_id, company_id, user_id) values (:'weekly', :'co', :'office');
commit;
select tsr.check((select count(*) from public.saved_report_optouts where report_id = :'weekly' and user_id = :'office') = 1, 'taken off the list and put back, it stays stopped');
begin;
set local role authenticated;
select tsr.as_user(:'office');
select tsr.check(tsr.changed(format('delete from public.saved_report_optouts where report_id = %L', :'weekly')) = 1, 'they start it again themselves');
commit;

-- The server's claim: what's due is queued once, with the dates it covers, and moved on.
update public.saved_reports set next_send_at = '2026-12-07 12:00Z', schedule = 'weekly', send_day = 1 where id = :'weekly';
select tsr.check((select next_send_at = '2026-12-07 12:00Z' from public.saved_reports where id = :'weekly'), 'the server sets when it''s due');
update public.saved_reports set next_send_at = now() - interval '1 hour' where id = :'summer';
begin;
set local role service_role;
select tsr.check(public.claim_saved_reports() = 1, 'one report is due');
select tsr.check(public.claim_saved_reports() = 0, 'claimed again: nothing more');
commit;
select tsr.check((select payload = jsonb_build_object('report_id', :'weekly', 'from', '2026-11-30', 'to', '2026-12-06') and company_id = :'co'::uuid
                  from public.outbox where topic = 'report.send'), 'queued to send, covering the week before Monday the 7th');
select tsr.check((select next_send_at > now() and extract(isodow from (next_send_at at time zone 'America/New_York')) = 1 and last_sent_at is not null from public.saved_reports where id = :'weekly'),
                 'moved on to the next Monday after now: a server that was off sends what''s due once');
select tsr.check((select count(*) from public.outbox where topic = 'report.send' and payload->>'report_id' = :'summer') = 0, 'a report that isn''t scheduled is never sent on its own');

-- Someone who leaves the team comes off every list.
delete from public.memberships where company_id = :'co' and user_id = :'admin';
select tsr.check((select count(*) from public.saved_report_recipients where user_id = :'admin') = 0, 'a person who leaves comes off the list');

\o
\echo 'All saved report tests passed.'
