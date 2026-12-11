-- Database tests for 20261211140000_commissions.sql: commission on sold work (earned as a quote is
-- won, or as it's paid for) and on paid work (split among the people on the visits), at the most
-- particular rate; partial payments, refunds, write-offs, a changed or removed payment and a quote
-- that goes back; paid with the pay period and locked with it; and who sees and sets it.
-- And 20261211190000_commission_fixes.sql: tips left out once, not twice; a refund at the rate the
-- commission was earned at; a refund and a write-off of the same money taking it back once; a
-- written-off invoice paid after all, in part or in full; and money paid before any visit is done.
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
  ('c0aa0000-0000-0000-0000-000000000006', 'sub@com.test', '{"full_name": "Sid Sub"}'),
  ('c0aa0000-0000-0000-0000-000000000007', 'cy@com.test', '{"full_name": "Cy Crew"}'),
  ('c0aa0000-0000-0000-0000-000000000008', 'eve@com.test', '{"full_name": "Eve Sales"}');
\set owner 'c0aa0000-0000-0000-0000-000000000001'
\set office 'c0aa0000-0000-0000-0000-000000000002'
\set sales 'c0aa0000-0000-0000-0000-000000000003'
\set ann 'c0aa0000-0000-0000-0000-000000000004'
\set ben 'c0aa0000-0000-0000-0000-000000000005'
\set sub 'c0aa0000-0000-0000-0000-000000000006'
\set cy 'c0aa0000-0000-0000-0000-000000000007'
\set eve 'c0aa0000-0000-0000-0000-000000000008'

begin;
set local role authenticated;
select tcom.as_user(:'owner');
select public.create_company('Commission Lawns', 'general') as co \gset
insert into public.memberships (company_id, user_id, role) values
  (:'co', :'office', 'office'), (:'co', :'sales', 'estimator'), (:'co', :'ann', 'field_crew'), (:'co', :'ben', 'field_crew'),
  (:'co', :'cy', 'field_crew'), (:'co', :'eve', 'estimator');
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

-- A partial payment of $300 ($200 mowing, $100 install by the lines), with a $30 tip on top of it:
-- payments.amount is what went to the invoice, and the tip is beside it, never in it. So commission
-- is on the $300, not on $270.
insert into public.payments (company_id, client_id, invoice_id, amount, tip_amount, method, received_at)
values (:'co', :'client', :'inv', 300, 30, 'check', '2026-10-16T14:00:00Z') returning id as pay1 \gset
select tcom.check((select amount_paid = 300 from public.invoices where id = :'inv'), 'a $300 payment with a $30 tip on top pays $300 of the invoice');
select tcom.check(tcom.earned(:'ann') = 26.66, 'Ann earns 2/3 of 10% of $200 and 2/3 of her 20% of $100 (13.33 each): on all $300, the tip neither added nor taken off: ' || tcom.earned(:'ann'));
select tcom.check(tcom.earned(:'ben') = 10, 'Ben 1/3 of 10% of both: ' || tcom.earned(:'ben'));
-- A payment that's only a tip (the client's credit paid the invoice) earns nothing and takes nothing.
insert into public.payments (company_id, client_id, invoice_id, amount, tip_amount, method, received_at)
values (:'co', :'client', :'inv', 0, 20, 'card', '2026-10-16T14:30:00Z') returning id as tip_only \gset
select tcom.check(not exists (select 1 from public.commission_entries where payment_id = :'tip_only') and tcom.earned(:'ann') = 26.66, 'a payment that''s only a tip earns no commission, and takes none back');
delete from public.payments where id = :'tip_only';
-- A tip changed is no change to the commission: nothing is taken back and earned again.
update public.payments set tip_amount = 45 where id = :'pay1';
select tcom.check((select count(*) = 4 and bool_and(event = 'paid') from public.commission_entries where payment_id = :'pay1') and tcom.earned(:'ann') = 26.66,
  'changing only the tip writes nothing new');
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
-- Her mowing rate drops to 2%, then half of the $300 is refunded: half of her $24 goes back, $12,
-- at the 8% it was earned at. Not 2% of $150 ($3).
update public.commission_rules set percent = 2 where company_id = :'co' and basis = 'sold' and user_id = :'sales';
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv2', -150, 'check', '2026-10-23T14:00:00Z') returning id as refund2 \gset
select tcom.check((select sum(amount) = 12 from public.commission_entries where quote_id = :'quote2'), 'a refund of half takes back half of the sale''s, at the rate it was earned at: ' || (select sum(amount) from public.commission_entries where quote_id = :'quote2'));
select tcom.check((select base = -150 and percent = 8 and amount = -12 from public.commission_entries where payment_id = :'refund2'), 'shown as 8% of the $150 given back');
delete from public.payments where id = :'refund2';
update public.commission_rules set percent = 8 where company_id = :'co' and basis = 'sold' and user_id = :'sales';
select tcom.check((select sum(amount) = 24 from public.commission_entries where quote_id = :'quote2'), 'and the refund removed gives it back');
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
-- A refund takes back at the rate the commission was earned at
-- ---------------------------------------------------------------------------------------------

-- Cy alone on a $400 mowing visit, at a rate of his own: 10% of $400 is $40.
insert into public.commission_rules (company_id, basis, user_id, percent) values (:'co', 'paid', :'cy', 10) returning id as cy_rule \gset
insert into public.jobs (company_id, client_id, title) values (:'co', :'client', 'Hedges') returning id as job4 \gset
insert into public.invoices (company_id, client_id, job_id, subject, number, due_on) values (:'co', :'client', :'job4', 'Hedges', 504, current_date + 30) returning id as inv4 \gset
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price, taxable, service_id, sort) values (:'co', :'inv4', 'Mow', 1, 400, false, :'mow', 0);
insert into public.visits (company_id, job_id, title, scheduled_on, invoice_id) values (:'co', :'job4', 'Hedges', '2026-11-02', :'inv4') returning id as v4 \gset
insert into public.visit_assignees (company_id, visit_id, user_id) values (:'co', :'v4', :'cy');
update public.visits set status = 'completed', completed_at = now() where id = :'v4';
update public.invoices set status = 'sent', sent_at = now() where id = :'inv4';
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv4', 400, 'check', '2026-11-02T15:00:00Z');
select tcom.check(tcom.earned(:'cy') = 40, 'Cy earns 10% of the $400 paid: ' || tcom.earned(:'cy'));
-- His rate drops to 4%, and $100 of the $400 is refunded, a quarter: a quarter of his $40 goes
-- back, $10, at the 10% it was earned at. Not 4% of $100 ($4). He's left 10% of the $300 still paid.
update public.commission_rules set percent = 4 where id = :'cy_rule';
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv4', -100, 'check', '2026-11-03T15:00:00Z') returning id as refund4a \gset
select tcom.check(tcom.earned(:'cy') = 30, 'a refund after his rate changed takes back at the rate it was earned at: ' || tcom.earned(:'cy'));
select tcom.check((select base = -100 and percent = 10 and amount = -10 and event = 'refund' from public.commission_entries where payment_id = :'refund4a'), 'shown as 10% of the $100 given back');
-- With no rate any more (0%), and taken off the visit, $150 more is refunded: half of the $300
-- still paid, so half of the $30 he still holds, $15. He's left 10% of the $150 still paid.
update public.commission_rules set percent = 0 where id = :'cy_rule';
delete from public.visit_assignees where visit_id = :'v4' and user_id = :'cy';
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv4', -150, 'check', '2026-11-04T15:00:00Z');
select tcom.check(tcom.earned(:'cy') = 15, 'and from someone with no rate now, who''s no longer on the visit: ' || tcom.earned(:'cy'));
-- Back on the visit at 6%, $100 more comes in: $6. He holds $15 earned at 10% and $6 at 6%.
insert into public.visit_assignees (company_id, visit_id, user_id) values (:'co', :'v4', :'cy');
update public.commission_rules set percent = 6 where id = :'cy_rule';
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv4', 100, 'check', '2026-11-05T15:00:00Z');
select tcom.check(tcom.earned(:'cy') = 21, 'money that comes in later earns at the rate of that day: ' || tcom.earned(:'cy'));
-- All $250 still paid is refunded: each part goes back at its own rate, $15 and $6, to the cent.
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv4', -250, 'check', '2026-11-06T15:00:00Z') returning id as refund4c \gset
select tcom.check(tcom.earned(:'cy') = 0, 'everything refunded takes back everything, each part at its own rate: ' || tcom.earned(:'cy'));
select tcom.check((select count(*) = 2 and sum(amount) = -21 and sum(base) = -250 from public.commission_entries where payment_id = :'refund4c'), 'one line for each rate');

-- ---------------------------------------------------------------------------------------------
-- Paid work that's paid for before it's done
-- ---------------------------------------------------------------------------------------------

-- A $500 deposit on a patio, paid before anyone has been out. The deposit's invoice bills no visit
-- of its own, so it's for the job's visits: Ann and Ben on day 1, Ann on day 2.
select tcom.earned(:'ann') as ann_was, tcom.earned(:'ben') as ben_was \gset
insert into public.jobs (company_id, client_id, title) values (:'co', :'client', 'New patio') returning id as job5 \gset
insert into public.invoices (company_id, client_id, job_id, subject, number, due_on) values (:'co', :'client', :'job5', 'Patio deposit', 505, current_date + 30) returning id as inv5 \gset
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price, taxable, service_id, sort) values (:'co', :'inv5', 'Patio', 1, 500, false, :'patio', 0);
update public.invoices set status = 'sent', sent_at = now() where id = :'inv5';
insert into public.visits (company_id, job_id, title, scheduled_on) values (:'co', :'job5', 'Patio day 1', '2026-11-09') returning id as v5a \gset
insert into public.visits (company_id, job_id, title, scheduled_on) values (:'co', :'job5', 'Patio day 2', '2026-11-10') returning id as v5b \gset
insert into public.visit_assignees (company_id, visit_id, user_id) values (:'co', :'v5a', :'ann'), (:'co', :'v5a', :'ben'), (:'co', :'v5b', :'ann');
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv5', 500, 'check', '2026-11-02T15:00:00Z') returning id as deposit \gset
select tcom.check(tcom.earned(:'ann') = :ann_was and tcom.earned(:'ben') = :ben_was and exists (select 1 from public.commission_waiting where payment_id = :'deposit'),
  'money paid before any visit is finished earns nothing yet: it waits for the work');
-- $100 of it is refunded meanwhile: nothing has been earned to take back, and $400 is left to earn on.
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv5', -100, 'check', '2026-11-03T15:00:00Z');
select tcom.check(tcom.earned(:'ann') = :ann_was and tcom.earned(:'ben') = :ben_was, 'a refund while it waits takes nothing back');
-- Day 1 is finished by Ann and Ben. The $400 still paid is earned then, half each: Ann her 20% for
-- installs of $200, $40; Ben 10% of $200, $20.
update public.visits set status = 'completed', completed_at = '2026-11-09T20:00:00Z' where id = :'v5a';
select tcom.check(tcom.earned(:'ann') - :ann_was = 40 and tcom.earned(:'ben') - :ben_was = 20,
  'the first visit finished, what''s still paid of the deposit is earned by the people on it: ' || (tcom.earned(:'ann') - :ann_was) || ', ' || (tcom.earned(:'ben') - :ben_was));
select tcom.check((select count(*) = 2 and bool_and(event = 'paid' and payment_id = :'deposit' and earned_on = '2026-11-09' and base = 400 and share = 0.5) from public.commission_entries where invoice_id = :'inv5'),
  'on the day the visit was finished, as a payment of the $400');
select tcom.check(not exists (select 1 from public.commission_waiting where payment_id = :'deposit'), 'and it waits no longer');
update public.visits set status = 'completed', completed_at = '2026-11-10T20:00:00Z' where id = :'v5b';
select tcom.check(tcom.earned(:'ann') - :ann_was = 40 and tcom.earned(:'ben') - :ben_was = 20, 'another visit finished doesn''t earn it twice');
-- $90 more comes in after: earned as it comes, by then two visits for Ann and one for Ben. Ann 20%
-- of 2/3 of $90, $12; Ben 10% of 1/3 of $90, $3.
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv5', 90, 'check', '2026-11-11T15:00:00Z');
select tcom.check(tcom.earned(:'ann') - :ann_was = 52 and tcom.earned(:'ben') - :ben_was = 23, 'money paid once work is finished is earned as it comes in, as before');

-- ---------------------------------------------------------------------------------------------
-- A refund, a write-off and money that comes in after all (sold work earned as it's won)
-- ---------------------------------------------------------------------------------------------

update public.commission_settings set sold_earned = 'sold' where company_id = :'co';
-- Eve wins a $2,000 quote: 5%, $100, earned then.
insert into public.quotes (company_id, client_id, title, number, salesperson_id) values (:'co', :'client', 'Retaining wall', 103, :'eve') returning id as quote3 \gset
insert into public.quote_line_items (company_id, quote_id, name, quantity, unit_price, taxable, sort) values (:'co', :'quote3', 'Wall', 1, 2000, false, 0);
update public.quotes set status = 'sent', sent_at = now() where id = :'quote3';
update public.quotes set status = 'approved', approved_at = '2026-11-01T15:00:00Z' where id = :'quote3';
select tcom.check(tcom.earned(:'eve') = 100, 'Eve earns 5% of the $2,000 quote as it''s won');
insert into public.jobs (company_id, client_id, title, quote_id) values (:'co', :'client', 'Retaining wall', :'quote3') returning id as job7 \gset
insert into public.invoices (company_id, client_id, job_id, subject, number, due_on) values (:'co', :'client', :'job7', 'Retaining wall', 507, current_date + 30) returning id as inv7 \gset
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price, taxable, sort) values (:'co', :'inv7', 'Wall', 1, 2000, false, 0);
update public.invoices set status = 'sent', sent_at = now() where id = :'inv7';
-- $1,200 comes in, then $200 of it is refunded: $1,000 is paid and $1,000 owed. The refund takes
-- back 5% of the $200, $10.
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv7', 1200, 'check', '2026-11-02T15:00:00Z') returning id as pay7 \gset
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv7', -200, 'check', '2026-11-03T15:00:00Z');
select tcom.check(tcom.earned(:'eve') = 90, 'a refund of $200 takes back 5% of it: ' || tcom.earned(:'eve'));
-- The first payment's amount corrected (it came in before the refund) isn't money paid after it.
update public.payments set amount = 1250 where id = :'pay7';
select tcom.check(tcom.earned(:'eve') = 90, 'correcting a payment from before the refund gives none of it back: ' || tcom.earned(:'eve'));
update public.payments set amount = 1200 where id = :'pay7';
-- The $1,000 owed is written off. 5% of it is $50, and $10 of that the refund has already taken
-- (its $200 is part of the $1,000): $40 more. She keeps $50, 5% of the $1,000 that came in.
update public.invoices set status = 'written_off', written_off_at = '2026-11-04T15:00:00Z' where id = :'inv7';
select tcom.check(tcom.earned(:'eve') = 50, 'a write-off after a refund takes the commission on that money back once, not twice: ' || tcom.earned(:'eve'));
select tcom.check((select count(*) = 1 and sum(amount) = -40 and sum(base) = -800 and bool_and(earned_on = '2026-11-04') from public.commission_entries where invoice_id = :'inv7' and event = 'written_off'),
  'as one line, 5% of the $800 nothing had been taken for');
-- The client pays $400 of it after all. $600 stays written off, and of the $2,000, $1,400 has come
-- in: 5% is $70. ($10 back for the refund's money paid again, $10 back from the write-off.)
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv7', 400, 'check', '2026-11-05T15:00:00Z');
select tcom.check((select status = 'written_off' and balance_due = 600 from public.invoices where id = :'inv7'), 'part paid after all, the rest stays written off');
select tcom.check(tcom.earned(:'eve') = 70, 'and the commission on the part that came in is given back: ' || tcom.earned(:'eve'));
-- Then the other $600: the payment itself makes the invoice paid, and all $100 is hers again.
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv7', 600, 'check', '2026-11-06T15:00:00Z');
select tcom.check((select status = 'paid' from public.invoices where id = :'inv7'), 'paid in full after all, a written-off invoice is paid');
select tcom.check(tcom.earned(:'eve') = 100, 'and the write-off''s commission is given back in full: ' || tcom.earned(:'eve'));
-- "Refunded and taken off": $500 is refunded (5%, $25) and that $500 written off. Taken back once.
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values (:'co', :'client', :'inv7', -500, 'check', '2026-11-07T15:00:00Z') returning id as refund7 \gset
select tcom.check(tcom.earned(:'eve') = 75, 'a refund of $500 takes back $25: ' || tcom.earned(:'eve'));
update public.invoices set status = 'written_off', written_off_at = '2026-11-08T15:00:00Z' where id = :'inv7';
select tcom.check(tcom.earned(:'eve') = 75, 'and writing off what the refund left owed takes nothing more: ' || tcom.earned(:'eve'));
update public.invoices set status = 'sent' where id = :'inv7';
select tcom.check(tcom.earned(:'eve') = 75, 'the write-off undone, there''s nothing of its own to give back');
delete from public.payments where id = :'refund7';
select tcom.check(tcom.earned(:'eve') = 100, 'and with the refund removed it''s all hers again: ' || tcom.earned(:'eve'));
-- (Nobody was ever on a visit for this invoice, so its payments are left waiting: rows for the
-- sweep in sub_isolation_test.sql to be kept from a sub.)
select tcom.check((select count(*) = 3 from public.commission_waiting where invoice_id = :'inv7'), 'payments for work nobody has done yet are still waiting');

-- ---------------------------------------------------------------------------------------------
-- Who sees and sets it
-- ---------------------------------------------------------------------------------------------

begin;
set local role authenticated;
select tcom.as_user(:'ann');
select tcom.check((select count(*) = 0 from public.commission_entries), 'field crew don''t see commission');
select tcom.check((select count(*) = 0 from public.commission_rules), 'or the rates');
select tcom.check((select count(*) = 0 from public.commission_waiting), 'or what''s waiting to be earned');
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
select tcom.check((select count(*) > 0 from public.commission_waiting), 'the office sees the payments waiting for their work');
select tcom.check(tcom.error_of('delete from public.commission_waiting') like '42501:%', 'and only the database changes them');
select tcom.as_user(:'owner');
select tcom.check(tcom.error_of(format('insert into public.commission_rules (company_id, basis, role, percent) values (%L, %L, %L, 2)', :'co', 'paid', 'owner')) = 'none', 'an owner sets their own');
rollback;

\o
\echo 'Commissions: all checks passed'
