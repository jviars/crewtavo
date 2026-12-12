-- Database tests for what came into each stage of the workflow each day (20261211220000_workflow_by_day),
-- the lines behind Home's figures: requests by when they came in, quotes by when they were sent and
-- what they came to, jobs by when they were started, and invoices by their issue date, drafts, voided
-- invoices and quote templates never. A day is the company's own: a request at 11:30pm is that day's
-- though UTC is on the next. Nobody gets more than they could read from the tables.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema wbd;
grant usage on schema wbd to authenticated, service_role;
create function wbd.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function wbd.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function wbd.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
-- Each day as "MM-DD requests quoted jobs invoiced".
create function wbd.days(p_company uuid, p_from date, p_to date) returns text[] language sql as $$
  select coalesce(array_agg(format('%s %s %s %s %s', to_char(day, 'MM-DD'), requests, quoted::numeric(12, 2), jobs, invoiced::numeric(12, 2)) order by day), '{}')
  from public.workflow_by_day(p_company, p_from, p_to)
$$;
grant execute on all functions in schema wbd to authenticated, service_role;

\set tess 'c3080000-0000-0000-0000-000000000001'
\set otto 'c3080000-0000-0000-0000-000000000002'
\set pat 'c3080000-0000-0000-0000-000000000003'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'tess', 'tess@tidewater.test', '{"full_name": "Tess Tide"}'),
  (:'otto', 'otto@tidewater.test', '{"full_name": "Otto Ops"}'),
  (:'pat', 'pat@kauri.test', '{"full_name": "Pat Kauri"}');

-- Tess owns Tidewater Lawn in Los Angeles; Otto is its operations manager, without the invoices area.
-- Kauri Gardens is another business.
begin;
set local role authenticated;
select wbd.as_user(:'tess');
select public.create_company('Tidewater Lawn', 'lawn_exterior', 'America/Los_Angeles') as co \gset
select id as ops_role from public.company_roles where company_id = :'co' and name = 'Operations manager' \gset
commit;
insert into public.memberships (company_id, user_id, role, role_id) values (:'co', :'otto', 'office', :'ops_role');

begin;
set local role authenticated;
select wbd.as_user(:'tess');
insert into public.clients (company_id, display_name) values (:'co', 'Ana Reef') returning id as ana \gset

-- Requests: one at 11:30pm on Nov 10 (Nov 11 in UTC), two on Nov 11.
insert into public.requests (company_id, client_id, title, created_at) values
  (:'co', :'ana', 'Late call', '2026-11-10 23:30 America/Los_Angeles'),
  (:'co', :'ana', 'Aeration', '2026-11-11 09:00 America/Los_Angeles'),
  (:'co', :'ana', 'Hedges', '2026-11-11 10:00 America/Los_Angeles');

-- Quotes: $500 sent Nov 11, $200 sent at 11:45pm on Nov 9, a $300 draft never sent, and a template.
insert into public.quotes (company_id, client_id, title) values (:'co', :'ana', 'Cleanup') returning id as q1 \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'ana', 'Mulch') returning id as q2 \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'ana', 'Not sent') returning id as q3 \gset
insert into public.quotes (company_id, title, is_template) values (:'co', 'A template', true) returning id as tpl \gset
insert into public.quote_line_items (company_id, quote_id, name, quantity, unit_price) values
  (:'co', :'q1', 'Cleanup', 1, 500), (:'co', :'q2', 'Mulch', 1, 200), (:'co', :'q3', 'Edging', 1, 300), (:'co', :'tpl', 'Mowing', 1, 50);
update public.quotes set status = 'sent', sent_at = '2026-11-11 08:00 America/Los_Angeles' where id = :'q1';
update public.quotes set status = 'sent', sent_at = '2026-11-09 23:45 America/Los_Angeles' where id = :'q2';
update public.quotes set sent_at = '2026-11-11 08:00 America/Los_Angeles' where id = :'tpl';

-- A job started Nov 11.
insert into public.jobs (company_id, client_id, title, created_at) values (:'co', :'ana', 'Spring cleanup', '2026-11-11 12:00 America/Los_Angeles');

-- Invoices issued Nov 11: $400 sent, a $999 draft, and $100 sent then voided.
insert into public.invoices (company_id, client_id, issued_on, due_on) values (:'co', :'ana', '2026-11-11', '2026-12-11') returning id as sent \gset
insert into public.invoices (company_id, client_id, issued_on) values (:'co', :'ana', '2026-11-11') returning id as draft \gset
insert into public.invoices (company_id, client_id, issued_on, due_on) values (:'co', :'ana', '2026-11-11', '2026-12-11') returning id as voided \gset
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price) values
  (:'co', :'sent', 'Aeration', 1, 400), (:'co', :'draft', 'Not sent', 1, 999), (:'co', :'voided', 'Mistake', 1, 100);
update public.invoices set status = 'sent' where id in (:'sent', :'voided');
update public.invoices set status = 'void' where id = :'voided';

select wbd.as_user(:'pat');
select public.create_company('Kauri Gardens', 'lawn_exterior', 'Pacific/Auckland') as other \gset
insert into public.clients (company_id, display_name) values (:'other', 'Kiri Fern') returning id as kiri \gset
insert into public.requests (company_id, client_id, title, created_at) values (:'other', :'kiri', 'Lawn', '2026-11-11 12:00 Pacific/Auckland');
commit;

-- ===== The owner ================================================================================
begin;
set local role authenticated;
select wbd.as_user(:'tess');
select wbd.check(wbd.days(:'co', '2026-11-01', '2026-11-12') = '{"11-09 0 200.00 0 0.00","11-10 1 0.00 0 0.00","11-11 2 500.00 1 400.00"}',
  'each day''s requests, quotes sent, jobs started and invoiced; a draft quote, a template, a draft invoice and a voided one don''t count');
select wbd.check(wbd.days(:'co', '2026-11-10', '2026-11-10') = '{"11-10 1 0.00 0 0.00"}',
  'a request at 11:30pm is that day''s in the company''s zone, though UTC is already on the next, and so is a quote sent at 11:45pm');
select wbd.check(wbd.days(:'co', '2026-11-12', '2026-11-30') = '{}', 'days with nothing aren''t listed');
select wbd.check(wbd.days(:'other', '2026-11-01', '2026-11-30') = '{}', 'and nothing of another business''s');
select wbd.expect_error(format('select * from public.workflow_by_day(%L, %L, %L)', :'co', '2024-01-01', '2026-11-12'),
  'more days than the API hands over in one request are refused, rather than cut short');
commit;

-- ===== Everyone else ============================================================================
begin;
set local role authenticated;
-- Without the invoices area: requests, quotes and jobs, which he can read, but nothing invoiced.
select wbd.as_user(:'otto');
select wbd.check(wbd.days(:'co', '2026-11-01', '2026-11-12') = '{"11-09 0 200.00 0 0.00","11-10 1 0.00 0 0.00","11-11 2 500.00 1 0.00"}',
  'an operations manager without the invoices area sees what came in, nothing invoiced');
select wbd.as_user(:'pat');
select wbd.check(wbd.days(:'co', '2026-11-01', '2026-11-12') = '{}', 'another business gets nothing of Tidewater''s');
select wbd.check(wbd.days(:'other', '2026-11-01', '2026-11-30') = '{"11-11 1 0.00 0 0.00"}', 'and its own, by its own calendar');
commit;

select wbd.check(not has_function_privilege('anon', 'public.workflow_by_day(uuid, date, date)', 'execute')
  and has_function_privilege('authenticated', 'public.workflow_by_day(uuid, date, date)', 'execute')
  and not (select prosecdef from pg_proc where oid = 'public.workflow_by_day(uuid, date, date)'::regprocedure),
  'it''s for signed-in people only, and runs with the caller''s own access');

\echo 'All workflow by day tests passed.'
