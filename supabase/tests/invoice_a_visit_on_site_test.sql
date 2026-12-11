-- Database tests for making a visit's invoice on site (20261210130000_invoice_a_visit_on_site): the
-- server makes the invoice a finished visit is billed on, for a crew it has let take payments, by
-- create_invoice_for_job's own rules; nobody signed in can call it, and crews still can't make
-- invoices themselves. Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check
-- stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tvo;
grant usage on schema tvo to authenticated, service_role;
create function tvo.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tvo.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
grant execute on all functions in schema tvo to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('e1a70000-0000-0000-0000-000000000001', 'rae@radford-lawn.test', '{"full_name": "Rae Radford"}'),
  ('e1a70000-0000-0000-0000-000000000002', 'lee@radford-lawn.test', '{"full_name": "Lee Lead"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e1a70000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Radford Lawn Care', 'lawn_care', 'America/Chicago') as co \gset
insert into public.clients (company_id, display_name) values (:'co', 'Ivy Moss') returning id as ivy \gset
-- Weekly mowing billed visit by visit, and a one-off cleanup.
insert into public.jobs (company_id, client_id, title, kind, recurrence_rule, starts_on, billing_mode)
values (:'co', :'ivy', 'Ivy weekly', 'recurring', 'FREQ=WEEKLY;BYDAY=MO', '2026-06-01', 'per_visit') returning id as weekly \gset
insert into public.job_line_items (company_id, job_id, name, quantity, unit_price, sort) values (:'co', :'weekly', 'Mow and trim', 1, 45, 0);
insert into public.visits (company_id, job_id, title, kind, status, scheduled_on, completed_at)
values (:'co', :'weekly', 'Mowing', 'job', 'completed', '2026-06-01', '2026-06-01 15:00Z') returning id as mowed \gset
insert into public.visits (company_id, job_id, title, kind, status, scheduled_on)
values (:'co', :'weekly', 'Mowing', 'job', 'scheduled', '2026-06-08') returning id as next \gset
insert into public.jobs (company_id, client_id, title, kind, starts_on) values (:'co', :'ivy', 'Fall cleanup', 'one_off', '2026-06-02') returning id as cleanup \gset
insert into public.job_line_items (company_id, job_id, name, quantity, unit_price, sort) values (:'co', :'cleanup', 'Leaf cleanup', 1, 180, 0);
insert into public.visits (company_id, job_id, title, kind, status, scheduled_on, completed_at)
values (:'co', :'cleanup', 'Cleanup', 'job', 'completed', '2026-06-02', '2026-06-02 15:00Z') returning id as cleaned \gset
commit;
insert into public.memberships (company_id, user_id, role) values (:'co', 'e1a70000-0000-0000-0000-000000000002', 'crew_lead');

-- ===== Nobody signed in calls it ===============================================================
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e1a70000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
select tvo.expect_error(format('select public.invoice_visit_on_site(%L, %L)', :'mowed', 'visits'), 'a crew lead can''t call it from the browser');
select tvo.expect_error(format('select public.create_invoice_for_job(%L, %L)', :'weekly', 'visits'), 'nor make the invoice themselves');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e1a70000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select tvo.expect_error(format('select public.invoice_visit_on_site(%L, %L)', :'mowed', 'visits'), 'nor can the owner: the office has Create invoice');
commit;

-- ===== The server makes it ======================================================================
begin;
set local role service_role;
select set_config('request.jwt.claims', '{"role": "service_role"}', true);
select tvo.expect_error(format('select public.invoice_visit_on_site(%L, %L)', :'next', 'visits'), 'not for a visit that isn''t finished');
select tvo.expect_error(format('select public.invoice_visit_on_site(%L, %L)', :'mowed', 'deposit'), 'nor any other kind of invoice');
select public.invoice_visit_on_site(:'mowed', 'visits') as per_visit \gset
select public.invoice_visit_on_site(:'cleaned', 'standard') as final \gset
commit;

select tvo.check((select invoice_id = :'per_visit' from public.visits where id = :'mowed'), 'a per-visit job''s finished visit is billed on the invoice it makes');
select tvo.check((select invoice_id is null from public.visits where id = :'next'), 'and the visit still to come isn''t');
select tvo.check((select status = 'draft' and kind = 'visits' and total = 45 and client_id = :'ivy' from public.invoices where id = :'per_visit'),
  'as a draft of the visit''s work, as the office''s Create invoice makes it');
select tvo.check((select status = 'draft' and kind = 'standard' and total = 180 from public.invoices where id = :'final'), 'and a one-off job''s final invoice');

\echo 'All invoice a visit on site tests passed.'
