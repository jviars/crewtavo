-- Database tests for 20261224100000_home_numbers_right.sql, the dashboard Home and Tavo read:
-- "to invoice" counts the jobs the Invoices page lists as ready, those invoiced after each visit
-- too, and not one autopay is about to bill; what needs attention has money first, each kind's
-- longest wait first, no kind hiding the others, and says how many there are in all.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema thn;
grant usage on schema thn to authenticated, service_role;
create function thn.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function thn.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
-- Home's jobs to invoice, as "count/value".
create function thn.to_invoice(p_company uuid) returns text language sql as $$
  select (j ->> 'to_invoice') || '/' || (j ->> 'to_invoice_value')::numeric::integer from (select public.dashboard(p_company) -> 'workflow' -> 'jobs' as j) x
$$;
-- One field of each thing that needs attention, in the order given.
create function thn.attention(p_company uuid, p_field text) returns text[] language sql as $$
  select coalesce(array_agg(item ->> p_field order by n), '{}') from jsonb_array_elements(public.dashboard(p_company) -> 'attention') with ordinality a (item, n)
$$;
create function thn.total(p_company uuid) returns integer language sql as $$
  select (public.dashboard(p_company) ->> 'attention_total')::integer
$$;
grant execute on all functions in schema thn to authenticated, service_role;

\set hal 'ce550000-0000-0000-0000-000000000001'
\set ola 'ce550000-0000-0000-0000-000000000002'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'hal', 'hal@hollis-mowing.test', '{"full_name": "Hal Hollis"}'),
  (:'ola', 'ola@hollis-mowing.test', '{"full_name": "Ola Ops"}');

-- Hal owns Hollis Mowing; Ola is an operations manager there (no invoices area).
begin;
set local role authenticated;
select thn.as_user(:'hal');
select public.create_company('Hollis Mowing', 'lawn_exterior', 'America/Chicago') as co \gset
select id as ops_role from public.company_roles where company_id = :'co' and name = 'Operations manager' \gset
reset role;
insert into public.memberships (company_id, user_id, role, role_id) values (:'co', :'ola', 'office', :'ops_role');
set local role authenticated;
select thn.check(thn.to_invoice(:'co') = '0/0' and thn.attention(:'co', 'kind') = '{}' and thn.total(:'co') = 0, 'a new business has nothing to invoice and nothing that needs it');
insert into public.clients (company_id, display_name) values (:'co', 'June Park') returning id as june \gset

-- ===== To invoice ===============================================================================
-- Finished one-off jobs: $200, and $90 that autopay is about to charge.
insert into public.jobs (company_id, client_id, title, kind, billing_mode, status) values (:'co', :'june', 'Cleanup', 'one_off', 'on_completion', 'requires_invoicing') returning id as cleanup \gset
insert into public.jobs (company_id, client_id, title, kind, billing_mode, status) values (:'co', :'june', 'Cleanup on autopay', 'one_off', 'on_completion', 'requires_invoicing') returning id as cleanup_auto \gset
-- Mowing invoiced after each visit: $45 a visit, $60 on autopay, and one nobody has mowed yet.
insert into public.jobs (company_id, client_id, title, kind, recurrence_rule, starts_on, billing_mode) values (:'co', :'june', 'Mow', 'recurring', 'FREQ=WEEKLY;BYDAY=MO', '2026-06-01', 'per_visit') returning id as mow \gset
insert into public.jobs (company_id, client_id, title, kind, recurrence_rule, starts_on, billing_mode) values (:'co', :'june', 'Mow on autopay', 'recurring', 'FREQ=WEEKLY;BYDAY=TU', '2026-06-01', 'per_visit') returning id as mow_auto \gset
insert into public.jobs (company_id, client_id, title, kind, recurrence_rule, starts_on, billing_mode) values (:'co', :'june', 'Mow not yet', 'recurring', 'FREQ=WEEKLY;BYDAY=WE', '2026-06-01', 'per_visit') returning id as mow_none \gset
insert into public.job_line_items (company_id, job_id, name, quantity, unit_price) values
  (:'co', :'cleanup', 'Cleanup', 1, 200), (:'co', :'cleanup_auto', 'Cleanup', 1, 90),
  (:'co', :'mow', 'Mow', 1, 45), (:'co', :'mow_auto', 'Mow', 1, 60), (:'co', :'mow_none', 'Mow', 1, 50);
-- One visit of Mow billed already, then three finished since, and one still to come.
insert into public.visits (company_id, job_id, title, status, scheduled_on, completed_at) values (:'co', :'mow', 'Mow', 'completed', '2026-06-01', '2026-06-01 15:00Z');
select public.create_invoice_for_job(:'mow', 'visits');
select thn.check(thn.to_invoice(:'co') = '2/290', 'with every finished visit billed, only the finished jobs');
insert into public.visits (company_id, job_id, title, status, scheduled_on, completed_at) values
  (:'co', :'mow', 'Mow', 'completed', '2026-06-08', '2026-06-08 15:00Z'), (:'co', :'mow', 'Mow', 'completed', '2026-06-15', '2026-06-15 15:00Z'),
  (:'co', :'mow', 'Mow', 'completed', '2026-06-22', '2026-06-22 15:00Z'), (:'co', :'mow_auto', 'Mow', 'completed', '2026-06-09', '2026-06-09 15:00Z');
insert into public.visits (company_id, job_id, title, status, scheduled_on) values
  (:'co', :'mow', 'Mow', 'scheduled', private.company_today(:'co') + 3), (:'co', :'mow_none', 'Mow', 'scheduled', private.company_today(:'co') + 4);
select thn.check(thn.to_invoice(:'co') = '4/485', 'a job invoiced after each visit counts once, with its price for each finished visit no invoice has: 3 x $45 and $60');
commit;

-- Autopay queues the two jobs on it; Mow on autopay has a charge being made and the next one gathering visits.
insert into public.autopay_charges (company_id, client_id, job_id, bill, due_at, status, claim_token, locked_until) values
  (:'co', :'june', :'cleanup_auto', 'standard', now() + interval '1 day', 'waiting', null, null),
  (:'co', :'june', :'mow_auto', 'visits', now() + interval '1 day', 'waiting', null, null),
  (:'co', :'june', :'mow_auto', 'visits', now(), 'charging', gen_random_uuid(), now() + interval '5 minutes');

begin;
set local role authenticated;
select thn.as_user(:'hal');
select thn.check(thn.to_invoice(:'co') = '2/335', 'one autopay is about to bill isn''t the office''s to invoice, finished job or visits');
select thn.check((public.dashboard(:'co') -> 'workflow' -> 'jobs' ->> 'active')::integer = 3, 'and a job with two charges is still one active job');
select thn.as_user(:'ola');
select thn.check((public.dashboard(:'co') -> 'workflow' -> 'jobs' ->> 'to_invoice')::integer = 2, 'without the invoices area it''s the finished jobs only, as it was');
select thn.as_user(:'hal');
select public.create_invoice_for_job(:'mow', 'visits');
select thn.check(thn.to_invoice(:'co') = '1/200', 'and its visits invoiced, the job is off the count');
commit;

-- ===== What needs attention =====================================================================
-- Set up as it would be after weeks of work: twelve invoices past due (1 to 12 days), an autopay
-- charge that failed and one over the limit, five approved quotes and one with changes asked for, a
-- visit on a weather hold and four requests nobody picked up.
insert into public.invoices (company_id, client_id, subject, issued_on, due_on)
select :'co', :'june', 'Late ' || g, private.company_today(:'co') - 40, private.company_today(:'co') - g from generate_series(1, 12) g;
insert into public.invoices (company_id, client_id, subject, issued_on, due_on) values
  (:'co', :'june', 'Declined', private.company_today(:'co'), private.company_today(:'co') + 30), (:'co', :'june', 'Over the limit', private.company_today(:'co'), private.company_today(:'co') + 30);
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price)
select company_id, id, 'Mowing', 1, 100 from public.invoices where company_id = :'co' and (subject like 'Late %' or subject in ('Declined', 'Over the limit'));
update public.invoices set status = 'sent' where company_id = :'co' and (subject like 'Late %' or subject = 'Declined');
insert into public.autopay_charges (company_id, client_id, bill, invoice_id, due_at, status, last_error)
select company_id, client_id, 'visits', id, now(), case subject when 'Declined' then 'failed' else 'needs_approval' end, case subject when 'Declined' then 'Card declined' end
from public.invoices where company_id = :'co' and subject in ('Declined', 'Over the limit');
insert into public.quotes (company_id, client_id, title, status, approved_at) select :'co', :'june', 'Approved ' || g, 'approved', now() - g * interval '1 day' from generate_series(1, 5) g;
insert into public.quotes (company_id, client_id, title, status) values (:'co', :'june', 'Patio', 'changes_requested');
insert into public.visits (company_id, job_id, title, status, scheduled_on, hold_reason) values (:'co', :'mow', 'Mow', 'scheduled', private.company_today(:'co') + 1, 'Rain likely');
insert into public.requests (company_id, client_id, title, created_at) select :'co', :'june', 'Asked ' || g, now() - (g + 2) * interval '1 day' from generate_series(1, 4) g;

begin;
set local role authenticated;
select thn.as_user(:'hal');
select thn.check((select count(*) from public.invoices where company_id = :'co' and status = 'overdue') = 12, 'twelve invoices stand past due');
select thn.check(thn.attention(:'co', 'kind') = '{autopay_failed,autopay_approval,invoice,invoice,invoice,quote,quote,quote,quote,visit}',
  'money comes first, and twelve invoices past due don''t hide the quotes to act on or the weather hold');
select thn.check((thn.attention(:'co', 'link'))[3:5] = array(select '/invoices/' || id from public.invoices where company_id = :'co' and status = 'overdue' order by due_on limit 3),
  'the invoices longest past due first');
select thn.check((thn.attention(:'co', 'detail'))[6:9] = '{Patio,"Approved 5","Approved 4","Approved 3"}', 'the quote with changes asked for, then the ones approved longest ago');
select thn.check(thn.total(:'co') = 25, 'and it says there are 25 in all: 1 + 1 + 12 + 1 + 5 + 1 + 4');

-- Ola sees no money, so what she sees is the rest: three of each kind, then the ones left.
select thn.as_user(:'ola');
select thn.check(thn.attention(:'co', 'kind') = '{quote,quote,quote,quote,visit,request,request,request,quote,quote}' and thn.total(:'co') = 11,
  'someone without the invoices area gets none of the money, in the list or in its total, and the ones left fill the ten');
commit;

-- Nobody signed out can call it, and it runs as the person calling.
select thn.check(not has_function_privilege('anon', 'public.dashboard(uuid)', 'execute') and has_function_privilege('authenticated', 'public.dashboard(uuid)', 'execute')
  and not (select prosecdef from pg_proc where oid = 'public.dashboard(uuid)'::regprocedure), 'for signed-in people only, with the caller''s own access');

\echo 'All Home numbers tests passed.'
