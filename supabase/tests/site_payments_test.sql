-- Database tests for cash or a check a crew takes on site staying within the balance
-- (20261211161000_site_payments_within_balance.sql). The server writes these with its own key, for
-- the person it names (payments.recorded_by): they're held to what the invoice owes like a payment
-- the office records, and two recorded at the same moment from two phones pay the invoice once.
-- What Stripe records with the same key (recorded_by null) goes in as before.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tsitepay;
grant usage on schema tsitepay to authenticated, service_role;
create function tsitepay.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
-- The error p_sql stops with ("state: message"), or 'none'.
create function tsitepay.error_of(p_sql text) returns text language plpgsql as $$
begin
  begin execute p_sql; exception when others then return sqlstate || ': ' || sqlerrm; end;
  return 'none';
end $$;
-- A sent invoice for p_amount.
create function tsitepay.invoice(p_company uuid, p_client uuid, p_amount numeric) returns uuid language plpgsql as $$
declare v_invoice uuid;
begin
  insert into public.invoices (company_id, client_id, tax_rate) values (p_company, p_client, 0) returning id into v_invoice;
  insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit, unit_price) values (p_company, v_invoice, 'Mowing', 1, 'ea', p_amount);
  update public.invoices set status = 'sent' where id = v_invoice;
  return v_invoice;
end $$;
create function tsitepay.figures(p_invoice uuid) returns text language sql stable as $$
  select amount_paid || '/' || balance_due || '/' || status from public.invoices where id = p_invoice
$$;
-- Waits (up to 5 seconds) for another connection to be waiting on a row; false if none does.
create function tsitepay.waiting_on_a_row() returns boolean language plpgsql as $$
begin
  for i in 1..50 loop
    if exists (select 1 from pg_locks where locktype in ('transactionid', 'tuple') and not granted) then return true; end if;
    perform pg_sleep(0.1);
  end loop;
  return false;
end $$;
grant execute on all functions in schema tsitepay to authenticated, service_role;
set client_min_messages = warning;
create extension if not exists dblink schema tsitepay;
reset client_min_messages;
select extnamespace::regnamespace as dbl from pg_extension where extname = 'dblink' \gset

-- Rae owns Radford Lawn Care; Lee and Cy are on its crew; Pat is their client.
\set rae 'ab930000-0000-0000-0000-000000000001'
\set lee 'ab930000-0000-0000-0000-000000000002'
\set cy 'ab930000-0000-0000-0000-000000000003'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'rae', 'rae@radford.test', '{"full_name": "Rae Radford"}'),
  (:'lee', 'lee@radford.test', '{"full_name": "Lee Lead"}'),
  (:'cy', 'cy@radford.test', '{"full_name": "Cy Crew"}');
begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'rae', 'role', 'authenticated')::text, true);
select public.create_company('Radford Lawn Care', 'lawn_exterior') as co \gset
reset role;
insert into public.memberships (company_id, user_id, role) values (:'co', :'lee', 'crew_lead'), (:'co', :'cy', 'field_crew');
insert into public.clients (company_id, display_name) values (:'co', 'Pat Lee') returning id as pat \gset
commit;
select tsitepay.invoice(:'co', :'pat', 200) as bill \gset
select tsitepay.invoice(:'co', :'pat', 200) as twice \gset
select tsitepay.invoice(:'co', :'pat', 200) as online \gset

-- ===== The server, for a crew member: no more than what's owed =====================================
set role service_role;
select tsitepay.check(tsitepay.error_of(format('insert into public.payments (company_id, invoice_id, client_id, amount, method, recorded_by) values (%L, %L, %L, 250, %L, %L)', :'co', :'bill', :'pat', 'cash', :'cy'))
    like '22023: That''s more than the 200.00 still owed on this invoice%',
  'cash the server records for a crew member can''t be more than the invoice owes');
insert into public.payments (company_id, invoice_id, client_id, amount, method, recorded_by) values (:'co', :'bill', :'pat', 120, 'cash', :'cy');
select tsitepay.check(tsitepay.error_of(format('insert into public.payments (company_id, invoice_id, client_id, amount, method, recorded_by) values (%L, %L, %L, 80.01, %L, %L)', :'co', :'bill', :'pat', 'cash', :'lee'))
    like '22023: That''s more than the 80.00 still owed%',
  'nor a cent more than what''s left after a part payment');
insert into public.payments (id, company_id, invoice_id, client_id, amount, method, notes, recorded_by) values ('ab930000-0000-0000-0000-0000000000a1', :'co', :'bill', :'pat', 80, 'check', '1042', :'lee');
select tsitepay.check(tsitepay.figures(:'bill') = '200.00/0.00/paid', 'up to what''s owed, it''s recorded and pays the invoice');
select tsitepay.check(tsitepay.error_of(format('insert into public.payments (id, company_id, invoice_id, client_id, amount, method, notes, recorded_by) values (%L, %L, %L, %L, 80, %L, %L, %L)',
      'ab930000-0000-0000-0000-0000000000a1', :'co', :'bill', :'pat', 'check', '1042', :'lee')) like '23505:%',
  'the same payment sent again is a duplicate (which the app takes as already recorded), not "nothing is left to pay"');
select tsitepay.check(tsitepay.error_of(format('insert into public.payments (company_id, invoice_id, client_id, amount, method, recorded_by) values (%L, %L, %L, 80, %L, %L)', :'co', :'bill', :'pat', 'cash', :'cy'))
    like '22023: Nothing is left to pay on this invoice%',
  'another payment on the paid invoice is turned down');
reset role;

-- ===== Two phones at the same moment ===============================================================
-- Lee's phone records $200 cash and hasn't finished saving when Cy's records the same $200.
select :"dbl".dblink_connect('cy', 'dbname=' || current_database());
select :"dbl".dblink_exec('cy', 'set role service_role');
begin;
set local role service_role;
insert into public.payments (company_id, invoice_id, client_id, amount, method, recorded_by) values (:'co', :'twice', :'pat', 200, 'cash', :'lee');
reset role;
select :"dbl".dblink_send_query('cy', format('insert into public.payments (company_id, invoice_id, client_id, amount, method, recorded_by) values (%L, %L, %L, 200, %L, %L)', :'co', :'twice', :'pat', 'cash', :'cy'));
select tsitepay.waiting_on_a_row() as cy_waited \gset
commit;
-- Cy's answer: an error, read without stopping this script (or its notice being printed).
set client_min_messages = warning;
select count(*) from :"dbl".dblink_get_result('cy', false) as t(answer text);
select :"dbl".dblink_error_message('cy') as cy_error \gset
select count(*) from :"dbl".dblink_get_result('cy', false) as t(answer text);
reset client_min_messages;
select tsitepay.check(:'cy_waited', 'the second phone''s payment waits for the first to finish saving');
select tsitepay.check(:'cy_error' like '%Nothing is left to pay on this invoice%', 'then it''s turned down: nothing is left to pay');
select tsitepay.check(tsitepay.figures(:'twice') = '200.00/0.00/paid' and (select count(*) = 1 and min(recorded_by::text) = :'lee' from public.payments where invoice_id = :'twice'),
  'so the invoice is paid once, by the first');
select :"dbl".dblink_disconnect('cy');
-- Other tests make dblink their own way: it goes again if it was this file's.
do $$
begin
  if exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'dblink' and n.nspname = 'tsitepay') then
    drop extension dblink;
  end if;
end $$;

-- ===== What Stripe records goes in as before =======================================================
-- Money that has already moved, recorded with nobody's name: never turned down.
set role service_role;
insert into public.payments (company_id, invoice_id, client_id, amount, method, processor, processor_ref, recorded_by) values (:'co', :'online', :'pat', 200, 'card', 'stripe', 'pi_sitepay_1', null);
insert into public.payments (company_id, invoice_id, client_id, amount, method, processor, processor_ref, recorded_by) values (:'co', :'online', :'pat', 200, 'card', 'stripe', 'pi_sitepay_2', null);
-- A refund the server records for the person who gave it isn't held to the balance either.
insert into public.payments (company_id, invoice_id, client_id, amount, method, notes, recorded_by) values (:'co', :'online', :'pat', -200, 'cash', 'Refund', :'lee');
reset role;
select tsitepay.check(tsitepay.figures(:'online') = '200.00/0.00/paid', 'a payment Stripe took is recorded even when the invoice was already paid, and a refund goes in');

\o
\echo 'All site payment tests passed.'
