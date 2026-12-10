-- Database tests for 20261211140000_commissions.sql: commission on sold work (earned as a quote is
-- won, or as it's paid for) and on paid work (split among the people on the visits), at the most
-- particular rate; partial payments, refunds, write-offs, a changed or removed payment and a quote
-- that goes back; paid with the pay period and locked with it; and who sees and sets it.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tcom;
grant usage on schema tcom to anon, authenticated, service_role;
create function tcom.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tcom.error_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate || ': ' || sqlerrm;
end $$;
create function tcom.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
-- A person's commission, all of it or of one kind.
create function tcom.earned(p_user uuid, p_basis text default null) returns numeric language sql as $$
  select coalesce(sum(amount), 0) from public.commission_entries where user_id = p_user and (p_basis is null or basis = p_basis);
$$;
grant execute on all functions in schema tcom to anon, authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('c0aa0000-0000-0000-0000-000000000001', 'owner@com.test', '{"full_name": "Pat Owner"}'),
  ('c0aa0000-0000-0000-0000-000000000002', 'office@com.test', '{"full_name": "Oli Office"}'),
  ('c0aa0000-0000-0000-0000-000000000003', 'sales@com.test', '{"full_name": "Sam Sales"}'),
  ('c0aa0000-0000-0000-0000-000000000004', 'ann@com.test', '{"full_name": "Ann Crew"}'),
  ('c0aa0000-0000-0000-0000-000000000005', 'ben@com.test', '{"full_name": "Ben Crew"}'),
  ('c0aa0000-0000-0000-0000-000000000006', 'sub@com.test', '{"full_name": "Sid Sub"}');
\set owner 'c0aa0000-0000-0000-0000-000000000001'
\set office 'c0aa0000-0000-0000-0000-000000000002'
\set sales 'c0aa0000-0000-0000-0000-000000000003'
\set ann 'c0aa0000-0000-0000-0000-000000000004'
\set ben 'c0aa0000-0000-0000-0000-000000000005'
\set sub 'c0aa0000-0000-0000-0000-000000000006'

begin;
set local role authenticated;
select tcom.as_user(:'owner');
select public.create_company('Commission Lawns', 'general') as co \gset
insert into public.memberships (company_id, user_id, role) values
  (:'co', :'office', 'office'), (:'co', :'sales', 'estimator'), (:'co', :'ann', 'field_crew'), (:'co', :'ben', 'field_crew');
update public.companies set timezone = 'America/New_York' where id = :'co';
insert into public.services (company_id, name, category) values (:'co', 'Mow', 'Mowing') returning id as mow \gset
insert into public.services (company_id, name, category) values (:'co', 'Patio', 'Install') returning id as patio \gset
-- Sold work: 5% for estimators. Paid work: 10% for field crew, and Ann 20% on installs.
insert into public.commission_rules (company_id, basis, role, percent) values (:'co', 'sold', 'estimator', 5), (:'co', 'paid', 'field_crew', 10);
insert into public.commission_rules (company_id, basis, user_id, category, percent) values (:'co', 'paid', :'ann', 'install', 20);
insert into public.clients (company_id, display_name) values (:'co', 'Dana Diaz') returning id as client \gset
commit;

-- A sub on the visits too (their sign-in), who's never paid commission.
insert into public.subcontractors (company_id, name) values (:'co', 'Sid''s Mowing') returning id as subco \gset
insert into public.memberships (company_id, user_id, role, subcontractor_id) values (:'co', :'sub', 'subcontractor', :'subco');

\o
\echo 'Commissions'
\o /dev/null

-- ---------------------------------------------------------------------------------------------
-- Sold work, earned as it's won
-- ---------------------------------------------------------------------------------------------

insert into public.quotes (company_id, client_id, title, number, salesperson_id) values (:'co', :'client', 'Yard and patio', 101, :'sales') returning id as quote \gset
insert into public.quote_line_items (company_id, quote_id, name, quantity, unit_price, taxable, service_id, sort) values
  (:'co', :'quote', 'Mow', 1, 600, false, :'mow', 0), (:'co', :'quote', 'Patio', 1, 400, false, :'patio', 1);
select tcom.check((select total from public.quotes where id = :'quote') = 1000, 'the quote comes to $1,000');
update public.quotes set status = 'sent', sent_at = now() where id = :'quote';
select tcom.check(tcom.earned(:'sales') = 0, 'nothing is earned on a quote that''s only sent');
update public.quotes set status = 'approved', approved_at = '2026-10-13T15:00:00Z' where id = :'quote';
select tcom.check(tcom.earned(:'sales', 'sold') = 50, 'won, the salesperson earns 5% of $1,000');
select tcom.check((select count(*) = 2 from public.commission_entries where quote_id = :'quote'), 'one entry for each category');
select tcom.check((select won_on = '2026-10-13' and earned = 'sold' and amount = 50 from public.commission_sales where quote_id = :'quote'), 'on the day it was won, in the business''s zone');
update public.quotes set status = 'converted' where id = :'quote';
select tcom.check(tcom.earned(:'sales') = 50, 'converting it to a job doesn''t earn it twice');

-- ---------------------------------------------------------------------------------------------
-- Paid work: split among the people on the visits
-- ---------------------------------------------------------------------------------------------

insert into public.jobs (company_id, client_id, title, quote_id) values (:'co', :'client', 'Yard and patio', :'quote') returning id as job \gset
insert into public.invoices (company_id, client_id, job_id, subject, number, due_on) values (:'co', :'client', :'job', 'Yard and patio', 501, current_date + 30) returning id as inv \gset
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price, taxable, service_id, sort) values
  (:'co', :'inv', 'Mow', 1, 600, false, :'mow', 0), (:'co', :'inv', 'Patio', 1, 300, false, :'patio', 1);
update public.invoices set status = 'sent', sent_at = now() where id = :'inv';
-- Ann on both visits, Ben on one, the sub on one: Ann 2/3, Ben 1/3.
insert into public.visits (company_id, job_id, title, scheduled_on, invoice_id) values (:'co', :'job', 'Day 1', '2026-10-14', :'inv') returning id as v1 \gset
insert into public.visits (company_id, job_id, title, scheduled_on, invoice_id) values (:'co', :'job', 'Day 2', '2026-10-15', :'inv') returning id as v2 \gset
insert into public.visit_assignees (company_id, visit_id, user_id) values (:'co', :'v1', :'ann'), (:'co', :'v1', :'ben'), (:'co', :'v2', :'ann'), (:'co', :'v2', :'sub');
update public.visits set status = 'completed', completed_at = now() where id in (:'v1', :'v2');

-- A partial payment of $300 ($200 mowing, $100 install by the lines) plus a $30 tip.
insert into public.payments (company_id, client_id, invoice_id, amount, tip_amount, method, received_at)
values (:'co', :'client', :'inv', 330, 30, 'check', '2026-10-16T14:00:00Z') returning id as pay1 \gset
select tcom.check(tcom.earned(:'ann') = 26.66, 'Ann earns 2/3 of 10% of $200 and 2/3 of her 20% of $100 (13.33 each), not on the tip: ' || tcom.earned(:'ann'));
select tcom.check(tcom.earned(:'ben') = 10, 'Ben 1/3 of 10% of both: ' || tcom.earned(:'ben'));
select tcom.check(not exists (select 1 from public.commission_entries where user_id = :'sub'), 'the sub earns no commission');
select tcom.check(tcom.earned(:'sales') = 50, 'and the sale, already earned as it was won, earns nothing more as it''s paid');
select tcom.check((select bool_and(earned_on = '2026-10-16') from public.commission_entries where payment_id = :'pay1'), 'earned on the day it was paid');

-- A refund of $150 takes it back in proportion, from the crew and from the sale.
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at)
values (:'co', :'client', :'inv', -150, 'check', '2026-10-17T14:00:00Z') returning id as refund \gset
select tcom.check(tcom.earned(:'ann') = 13.32, 'a refund of half takes back half of Ann''s, a cent rounded on each category: ' || tcom.earned(:'ann'));
select tcom.check(tcom.earned(:'ben') = 5, 'and of Ben''s: ' || tcom.earned(:'ben'));
select tcom.check(tcom.earned(:'sales') = 42.5, 'and 5% of the $150 from the sale: ' || tcom.earned(:'sales'));
select tcom.check((select bool_and(event = 'refund' and amount < 0) from public.commission_entries where payment_id = :'refund'), 'as refund entries');

-- A payment changed is taken back and earned again; removed, it's taken back.
update public.payments set amount = 120, tip_amount = 0 where id = :'pay1';
select tcom.check((select sum(amount) = 10.66 from public.commission_entries where payment_id = :'pay1' and user_id = :'ann'), 'paid $120 in place of $300, Ann''s from it is what $120 earns');
select tcom.check(tcom.earned(:'ann') = -2.68, 'with the refund''s minus: ' || tcom.earned(:'ann'));
delete from public.payments where id = :'pay1';
select tcom.check(tcom.earned(:'ann') = -13.34 and tcom.earned(:'ben') = -5, 'removed, only the refund''s minus is left: ' || tcom.earned(:'ann') || ', ' || tcom.earned(:'ben'));
delete from public.payments where id = :'refund';
select tcom.check(tcom.earned(:'ann') = 0 and tcom.earned(:'ben') = 0 and tcom.earned(:'sales') = 50, 'and with the refund gone too, it all nets out');

-- ---------------------------------------------------------------------------------------------
-- Write-offs
-- ---------------------------------------------------------------------------------------------

insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv', 500, 'check', '2026-10-18T14:00:00Z');
update public.invoices set status = 'written_off', written_off_at = '2026-10-20T14:00:00Z' where id = :'inv';
select tcom.check(tcom.earned(:'sales') = 30, 'writing off the $400 left takes back 5% of it from the sale: ' || tcom.earned(:'sales'));
select tcom.check(tcom.earned(:'ann') = 44.44, 'the crew keep what was paid: ' || tcom.earned(:'ann'));
update public.invoices set status = 'sent' where id = :'inv';
select tcom.check(tcom.earned(:'sales') = 50, 'undoing the write-off gives it back');

-- ---------------------------------------------------------------------------------------------
-- Sold work, earned as it's paid for; a person's own rate for a category
-- ---------------------------------------------------------------------------------------------

insert into public.commission_settings (company_id, sold_earned) values (:'co', 'paid');
insert into public.commission_rules (company_id, basis, user_id, category, percent) values (:'co', 'sold', :'sales', 'Mowing', 8);
insert into public.quotes (company_id, client_id, title, number, salesperson_id) values (:'co', :'client', 'Weekly mowing', 102, :'sales') returning id as quote2 \gset
insert into public.quote_line_items (company_id, quote_id, name, quantity, unit_price, taxable, service_id, sort) values (:'co', :'quote2', 'Mow', 1, 400, false, :'mow', 0);
update public.quotes set status = 'approved', approved_at = now() where id = :'quote2';
select tcom.check((select earned = 'paid' and amount = 0 from public.commission_sales where quote_id = :'quote2'), 'won with commission earned as it''s paid: nothing yet');
select tcom.check(not exists (select 1 from public.commission_entries where quote_id = :'quote2'), 'no entries yet');
insert into public.jobs (company_id, client_id, title, quote_id) values (:'co', :'client', 'Weekly mowing', :'quote2') returning id as job2 \gset
insert into public.invoices (company_id, client_id, job_id, subject, number, due_on) values (:'co', :'client', :'job2', 'Mowing', 502, current_date + 30) returning id as inv2 \gset
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price, taxable, service_id, sort) values (:'co', :'inv2', 'Mow', 1, 400, false, :'mow', 0);
update public.invoices set status = 'sent', sent_at = now() where id = :'inv2';
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv2', 100, 'check', '2026-10-21T14:00:00Z');
select tcom.check((select sum(amount) = 8 from public.commission_entries where quote_id = :'quote2'), 'a $100 payment earns her own 8% mowing rate over the level''s 5%');
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv2', 200, 'check', '2026-10-22T14:00:00Z');
select tcom.check((select sum(amount) = 24 from public.commission_entries where quote_id = :'quote2'), 'and more as more is paid, 8% of $300');
update public.invoices set status = 'written_off', written_off_at = now() where id = :'inv2';
select tcom.check((select sum(amount) = 24 from public.commission_entries where quote_id = :'quote2'), 'writing off the $100 left takes nothing back when it''s earned as it''s paid');

-- A won quote going back to draft takes back all its sale earned.
update public.quotes set status = 'draft' where id = :'quote2';
select tcom.check((select sum(amount) = 0 from public.commission_entries where quote_id = :'quote2'), 'back to draft, the sale nets to nothing');
select tcom.check(not exists (select 1 from public.commission_sales where quote_id = :'quote2'), 'and isn''t a sale');

-- A refund of work paid for before anyone had a rate takes back nothing (there's nothing to take).
insert into public.jobs (company_id, client_id, title) values (:'co', :'client', 'Old patio') returning id as job3 \gset
insert into public.invoices (company_id, client_id, job_id, subject, number, due_on) values (:'co', :'client', :'job3', 'Old patio', 503, current_date + 30) returning id as inv3 \gset
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price, taxable, service_id, sort) values (:'co', :'inv3', 'Patio', 1, 200, false, :'patio', 0);
insert into public.visits (company_id, job_id, title, scheduled_on, invoice_id) values (:'co', :'job3', 'Old patio', '2026-10-14', :'inv3') returning id as v3 \gset
insert into public.visit_assignees (company_id, visit_id, user_id) values (:'co', :'v3', :'ben');
update public.visits set status = 'completed', completed_at = now() where id = :'v3';
update public.invoices set status = 'sent', sent_at = now() where id = :'inv3';
select percent as crew_rate from public.commission_rules where company_id = :'co' and role = 'field_crew' and basis = 'paid' \gset
update public.commission_rules set percent = 0.001 where company_id = :'co' and role = 'field_crew' and basis = 'paid';
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv3', 200, 'check', '2026-10-15T14:00:00Z');
update public.commission_rules set percent = :crew_rate where company_id = :'co' and role = 'field_crew' and basis = 'paid';
select tcom.check(not exists (select 1 from public.commission_entries where invoice_id = :'inv3'), 'paid at next to no rate, nothing was earned');
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv3', -200, 'check', '2026-10-16T14:00:00Z');
select tcom.check(not exists (select 1 from public.commission_entries where invoice_id = :'inv3'), 'and refunded at 10%, nothing is taken back that was never earned');
-- Part paid at the rate, then refunded in full: only what was earned is taken back, its math still adding up.
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv3', 50, 'check', '2026-10-16T15:00:00Z');
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv3', -200, 'check', '2026-10-16T16:00:00Z') returning id as refund3 \gset
select tcom.check((select sum(amount) = 0 from public.commission_entries where invoice_id = :'inv3'), 'a bigger refund takes back only the $5 earned: ' || (select sum(amount) from public.commission_entries where invoice_id = :'inv3'));
select tcom.check((select base = -50 and amount = -5 from public.commission_entries where payment_id = :'refund3'), 'shown as 10% of the $50 it could take back');

-- ---------------------------------------------------------------------------------------------
-- Paid with the pay period
-- ---------------------------------------------------------------------------------------------

-- Ann's commission in Oct 12–18: what's left of the payments in it.
select coalesce(sum(amount), 0) as ann_owed from public.commission_entries where user_id = :'ann' and earned_on between '2026-10-12' and '2026-10-18' and pay_period_id is null \gset
insert into public.pay_periods (company_id, starts_on, ends_on) values (:'co', '2026-10-12', '2026-10-18') returning id as period \gset
select tcom.check(tcom.error_of(format('insert into public.pay_period_lines (company_id, period_id, user_id, amount, paid_amount, commission_amount, method, paid_at) values (%L, %L, %L, 1, 1, 1, %L, now())', :'co', :'period', :'ann', 'check')) like '22023: Their commission for this period has changed%',
  'a paid line has to carry the commission the database counts');
insert into public.pay_period_lines (company_id, period_id, user_id, amount, paid_amount, commission_amount, method, paid_at)
values (:'co', :'period', :'ann', :'ann_owed', :'ann_owed', :'ann_owed', 'check', now());
select tcom.check((select bool_and(pay_period_id = :'period') from public.commission_entries where user_id = :'ann' and earned_on between '2026-10-12' and '2026-10-18'), 'marked paid, her commission in it is paid with it');
-- A payment back-dated into the paid week is earned on the next day she isn't paid for.
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv', 90, 'check', '2026-10-17T14:00:00Z') returning id as late \gset
select tcom.check((select bool_and(earned_on = '2026-10-19') from public.commission_entries where payment_id = :'late' and user_id = :'ann'), 'earned in a closed period, it''s put on the next open day');
select tcom.check((select bool_and(earned_on = '2026-10-17') from public.commission_entries where payment_id = :'late' and user_id = :'ben'), 'but not for Ben, who wasn''t paid for it');
update public.pay_period_lines set paid_at = null, paid_amount = null, method = null where period_id = :'period' and user_id = :'ann';
select tcom.check(not exists (select 1 from public.commission_entries where pay_period_id = :'period'), 'taking the mark back makes it owed again');

-- ---------------------------------------------------------------------------------------------
-- Who sees and sets it
-- ---------------------------------------------------------------------------------------------

begin;
set local role authenticated;
select tcom.as_user(:'ann');
select tcom.check((select count(*) = 0 from public.commission_entries), 'field crew don''t see commission');
select tcom.check((select count(*) = 0 from public.commission_rules), 'or the rates');
select tcom.as_user(:'sales');
select tcom.check((select count(*) = 0 from public.commission_entries), 'nor does the estimator, even their own, as with other pay');
select tcom.check(tcom.error_of(format('insert into public.commission_rules (company_id, basis, user_id, percent) values (%L, %L, %L, 50)', :'co', 'sold', :'sales')) like '42501:%', 'or set their own rate');
select tcom.as_user(:'office');
select tcom.check((select count(*) > 0 from public.commission_entries), 'the office with job costs sees it');
select tcom.check(tcom.error_of(format('insert into public.commission_rules (company_id, basis, user_id, percent) values (%L, %L, %L, 3)', :'co', 'paid', :'ben')) = 'none', 'and sets the team''s rates');
select tcom.check(tcom.error_of(format('insert into public.commission_rules (company_id, basis, role, percent) values (%L, %L, %L, 3)', :'co', 'sold', 'office')) like '42501: Ask an owner to set your own pay%', 'but not their own level''s');
select tcom.check(tcom.error_of(format('insert into public.commission_rules (company_id, basis, user_id, percent) values (%L, %L, %L, 3)', :'co', 'sold', :'office')) like '42501:%', 'or their own');
select tcom.check(tcom.error_of(format('insert into public.commission_entries (company_id, user_id, basis, event, base, percent, amount, earned_on) values (%L, %L, %L, %L, 1, 1, 100, current_date)', :'co', :'office', 'sold', 'sold')) like '42501:%', 'and nobody writes an entry');
select tcom.check(tcom.error_of(format('update public.commission_entries set amount = 0 where user_id = %L', :'ann')) like '42501:%', 'or changes one');
select tcom.as_user(:'owner');
select tcom.check(tcom.error_of(format('insert into public.commission_rules (company_id, basis, role, percent) values (%L, %L, %L, 2)', :'co', 'paid', 'owner')) = 'none', 'an owner sets their own');
rollback;

\o
\echo 'Commissions: all checks passed'
