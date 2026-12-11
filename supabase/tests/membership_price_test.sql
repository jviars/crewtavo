-- Database tests for a membership billing its plan's price and nothing else
-- (20261211160000_membership_price_is_the_plans.sql): its job gets no "Add to every job" items and
-- its invoices no minimum charge, while an ordinary job and its invoice get both as before; and a
-- membership ended before its start day bills no month, while one ended after it started is still
-- billed the month already started.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tmprice;
grant usage on schema tmprice to authenticated, service_role;
create function tmprice.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tmprice.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
-- 10 in the morning where the company is, on a day.
create function tmprice.at10(p_day date) returns timestamptz language sql as $$
  select (p_day + time '10:00') at time zone 'America/Denver'
$$;
grant execute on all functions in schema tmprice to authenticated, service_role;

\set sal 'ab920000-0000-0000-0000-000000000001'
insert into auth.users (id, email, raw_user_meta_data) values (:'sal', 'sal@sealed.test', '{"full_name": "Sal Seal"}');

-- Sal owns Sealed Drives: a $5 trip charge goes on every job, and no invoice is under $100.
begin;
set local role authenticated;
select tmprice.as_user(:'sal');
select public.create_company('Sealed Drives', 'general', 'America/Denver') as co \gset
insert into public.services (company_id, name, unit, unit_price, add_to_every_job) values (:'co', 'Trip charge', 'ea', 5, true) returning id as trip \gset
insert into public.membership_plans (company_id, name, price, billing, term_months, renewal) values (:'co', 'Sealcoat Care Plan', 45, 'monthly', 12, 'auto') returning id as monthly \gset
insert into public.membership_plans (company_id, name, price, billing, term_months, renewal) values (:'co', 'Crack Watch', 60, 'term', 12, 'auto') returning id as term \gset
insert into public.clients (company_id, display_name) values (:'co', 'Mo Monthly') returning id as c_mo \gset
insert into public.clients (company_id, display_name) values (:'co', 'Tia Term') returning id as c_tia \gset
insert into public.clients (company_id, display_name) values (:'co', 'Ora Ordinary') returning id as c_ora \gset
insert into public.clients (company_id, display_name) values (:'co', 'Ned Notyet') returning id as c_ned \gset
insert into public.clients (company_id, display_name) values (:'co', 'Sam Started') returning id as c_sam \gset
commit;
update public.companies set settings = settings || '{"minimum_charge": 100}' where id = :'co';

-- The 1st of this month (a plan can start up to a month back), and the 15th of next month.
select date_trunc('month', private.company_today(:'co')::timestamp)::date as this_month \gset
select (date_trunc('month', private.company_today(:'co')::timestamp) + interval '1 month')::date + 14 as later \gset

-- ===== The plan's price, and nothing added =========================================================

begin;
set local role authenticated;
select tmprice.as_user(:'sal');
select public.enroll_membership(:'monthly', :'c_mo', null, :'this_month') as m_mo \gset
select public.enroll_membership(:'term', :'c_tia', null, :'this_month') as m_tia \gset
-- An ordinary job, for the difference.
insert into public.jobs (company_id, client_id, title) values (:'co', :'c_ora', 'Patch a pothole') returning id as j_ora \gset
insert into public.job_line_items (company_id, job_id, name, quantity, unit, unit_price) values (:'co', :'j_ora', 'Cold patch', 1, 'ea', 30);
commit;
select job_id as j_mo from public.client_memberships where id = :'m_mo' \gset
select job_id as j_tia from public.client_memberships where id = :'m_tia' \gset

select tmprice.check((select count(*) = 1 and sum(round(quantity * unit_price, 2)) = 45 from public.job_line_items where job_id = :'j_mo'),
  'a monthly membership''s job is the plan''s one line at its price: no "Add to every job" item is put on it');
select tmprice.check((select count(*) = 1 and sum(round(quantity * unit_price, 2)) = 60 from public.job_line_items where job_id = :'j_tia'),
  'nor on the job of a plan paid by the term');
select tmprice.check((select count(*) = 1 from public.job_line_items where job_id = :'j_ora' and service_id = :'trip'),
  'an ordinary job still gets the trip charge');
select tmprice.check((select count(*) = 1 and bool_and(i.subtotal = 60 and i.total = 60 and i.minimum_charge is null) from public.invoices i where i.job_id = :'j_tia')
    and (select count(*) = 0 from public.invoice_line_items l join public.invoices i on i.id = l.invoice_id where i.job_id = :'j_tia' and l.kind = 'minimum'),
  'the term''s invoice is the plan''s $60, not topped up to the $100 minimum');

begin;
set local role authenticated;
select tmprice.as_user(:'sal');
select public.create_invoice_for_job(:'j_mo', 'standard', null, :'this_month') as i_mo \gset
select public.create_invoice_for_job(:'j_ora') as i_ora \gset
commit;
select tmprice.check((select subtotal = 45 and total = 45 and minimum_charge is null from public.invoices where id = :'i_mo')
    and (select count(*) = 1 from public.invoice_line_items where invoice_id = :'i_mo'),
  'a month of the plan is invoiced at $45: one line, no trip charge, no minimum charge');
select tmprice.check((select subtotal = 100 and minimum_charge = 100 from public.invoices where id = :'i_ora')
    and (select count(*) = 1 and min(unit_price) = 65 from public.invoice_line_items where invoice_id = :'i_ora' and kind = 'minimum'),
  'an ordinary job''s invoice ($30 and the $5 trip charge) is still topped up to the $100 minimum');

-- ===== Ended before it starts: nothing is billed ===================================================

begin;
set local role authenticated;
select tmprice.as_user(:'sal');
-- Ned's starts on the 15th of next month; Sam's started on the 1st of this one. Both are ended today.
select public.enroll_membership(:'monthly', :'c_ned', null, :'later', 'FREQ=WEEKLY;BYDAY=MO') as m_ned \gset
select public.enroll_membership(:'monthly', :'c_sam', null, :'this_month') as m_sam \gset
select public.end_membership(:'m_ned') as j_ned \gset
select public.end_membership(:'m_sam') as j_sam \gset
commit;
select tmprice.check((select status = 'cancelled' and ended_on = :'later' and end_reason = 'office' from public.client_memberships where id = :'m_ned')
    and (select starts_on = :'later' and ends_on = :'later'::date - 1 from public.jobs where id = :'j_ned'),
  'a membership ended before its start day: its job ends the day before it would have started');
select tmprice.check((select count(*) = 1 from public.job_line_items where job_id = :'j_ned'), 'its job has its line, so only its dates keep it from being billed');
-- Every invoice day that could be its first: the day before the start day, and each month's for three months on.
select public.emit_invoice_reminders(tmprice.at10(:'later'::date - 1));
select public.emit_invoice_reminders(tmprice.at10((:'later'::date + interval '1 month')::date - 1));
select public.emit_invoice_reminders(tmprice.at10((:'later'::date + interval '2 months')::date - 1));
select public.emit_invoice_reminders(tmprice.at10((:'later'::date + interval '3 months')::date - 1));
select tmprice.check((select count(*) = 0 from public.invoice_reminders where job_id = :'j_ned')
    and (select count(*) = 0 from public.autopay_charges where job_id = :'j_ned')
    and (select count(*) = 0 from public.invoices where job_id = :'j_ned'),
  'it bills nothing: no month comes due, on autopay or for the office to invoice');

-- Ended after it started: the month already started is still billed, on its day (the month's last).
select tmprice.check((select ends_on = private.company_today(:'co') from public.jobs where id = :'j_sam'), 'one ended after it started: its job ends today');
select public.emit_invoice_reminders(tmprice.at10((:'this_month'::date + interval '1 month')::date - 1));
select tmprice.check((select count(*) = 1 from public.invoice_reminders where job_id = :'j_sam' and month = :'this_month'),
  'and the month it had started is still billed on its day');
select public.emit_invoice_reminders(tmprice.at10((:'this_month'::date + interval '2 months')::date - 1));
select tmprice.check((select count(*) = 1 from public.invoice_reminders where job_id = :'j_sam'), 'and no month after it');

reset role;
\o
\echo 'All membership price tests passed.'
