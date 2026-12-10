-- Database tests for 20261211110000_book_and_pay_online.sql: what can be booked online, a priced
-- time held while its deposit is paid (busy for everyone else, given back when the hold runs out),
-- paying books it (the client, request, job and first visit, the deposit invoice paid), once,
-- weekly mowing at $45 a visit with a $20 deposit taken off its first visit's invoice, a booking
-- the office OKs, files sent with it, who sees bookings, and holds nobody paid being forgotten.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tpb;
grant usage on schema tpb to anon, authenticated, service_role;
create function tpb.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
-- 'none', or the code a statement was refused with.
create function tpb.error_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate;
end $$;
create table tpb.ctx (co uuid);
create function tpb.day(p_days integer) returns date language sql security definer as $$
  select private.company_today(co) + p_days from tpb.ctx
$$;
create function tpb.at(p_days integer, p_time time) returns timestamptz language sql security definer as $$
  select (tpb.day(p_days) + p_time) at time zone 'America/Chicago'
$$;
-- A price list item as the API puts it on a booking.
create function tpb.line(p_name text, p_every_job boolean default false) returns jsonb language sql security definer as $$
  select jsonb_build_object('service_id', s.id, 'name', s.name, 'description', s.description, 'unit', s.unit, 'unit_price', s.unit_price,
                            'taxable', s.taxable, 'every_weeks', s.book_every_weeks, 'every_job', p_every_job)
  from public.services s, tpb.ctx where s.company_id = co and s.name = p_name
$$;
-- What was booked, priced as the API prices it (no tax here).
create function tpb.booking(p_title text, p_lines jsonb, p_every integer, p_total numeric, p_per_visit numeric, p_deposit numeric) returns jsonb language sql as $$
  select jsonb_build_object('title', p_title, 'notes', 'Gate code: 1234', 'lines', p_lines, 'every_weeks', p_every, 'subtotal', p_total,
                            'tax_rate', 0, 'tax', 0, 'total', p_total, 'per_visit', p_per_visit, 'deposit', p_deposit, 'currency', 'usd')
$$;
create function tpb.mowing(p_deposit numeric) returns jsonb language sql as $$
  select tpb.booking('Weekly mowing', jsonb_build_array(tpb.line('Weekly mowing')), 1, 45, 45, p_deposit)
$$;
create function tpb.cleanup(p_deposit numeric) returns jsonb language sql as $$
  select tpb.booking('Spring cleanup', jsonb_build_array(tpb.line('Spring cleanup')), null, 120, null, p_deposit)
$$;
-- A client holds a time on a form, as the API does for them (the server's key: who else may is checked below).
create function tpb.hold(p_form uuid, p_email text, p_days integer, p_time time, p_booking jsonb, p_minutes integer default 35) returns uuid language plpgsql as $$
declare made jsonb;
begin
  select public.hold_form_booking(co, p_form, 'Morgan Mower', p_email, null, '{"line1": "12 Elm St", "city": "Radford", "postal_code": "24141"}',
                                  '{"dog": "Yes, friendly"}', tpb.at(p_days, p_time), p_booking, p_minutes) into made
  from tpb.ctx;
  return (made ->> 'booking_id')::uuid;
end $$;
-- The same, answering 'held' or the code it was turned away with.
create function tpb.try_hold(p_form uuid, p_email text, p_days integer, p_time time, p_booking jsonb) returns text language plpgsql as $$
begin
  perform tpb.hold(p_form, p_email, p_days, p_time, p_booking);
  return 'held';
exception when others then
  return sqlstate;
end $$;
-- What Stripe took, as the API passes it on.
create function tpb.paid(p_ref text, p_amount numeric) returns jsonb language sql as $$
  select jsonb_build_object('amount', p_amount, 'fee', 0.88, 'method', 'card', 'ref', p_ref, 'received_at', now())
$$;
create function tpb.confirm(p_booking uuid, p_payment jsonb default null) returns jsonb language sql as $$
  select public.confirm_form_booking(p_booking, p_payment)
$$;
create function tpb.try_confirm(p_booking uuid, p_payment jsonb default null) returns text language plpgsql as $$
begin
  perform tpb.confirm(p_booking, p_payment);
  return 'booked';
exception when others then
  return sqlstate;
end $$;
create function tpb.busy(p_crew uuid, p_days integer, p_time time) returns boolean language sql security definer as $$
  select exists (
    select 1 from tpb.ctx, public.booking_busy_times(co, p_crew, tpb.at(p_days, p_time), tpb.at(p_days, p_time) + interval '1 hour') b
    where b.starts_at < tpb.at(p_days, p_time) + interval '1 hour' and b.ends_at > tpb.at(p_days, p_time)
  )
$$;
create function tpb.count_on(p_form uuid, p_days integer) returns integer language sql security definer as $$
  select coalesce((select booked from tpb.ctx, public.booking_day_counts(co, p_form, tpb.day(p_days), tpb.day(p_days))), 0)
$$;
-- An invoice's lines, in order: "name amount" each.
create function tpb.lines(p_invoice uuid) returns text language sql security definer as $$
  select string_agg(name || ' ' || round(quantity * unit_price, 2), ', ' order by sort, name) from public.invoice_line_items where invoice_id = p_invoice
$$;
grant execute on all functions in schema tpb to anon, authenticated, service_role;
grant select on tpb.ctx to anon, authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('0c000000-0000-0000-0000-000000000001', 'lana@greenacres.test', '{"full_name": "Lana Lawn"}'),
  ('0c000000-0000-0000-0000-000000000002', 'otto@greenacres.test', '{"full_name": "Otto Office"}'),
  ('0c000000-0000-0000-0000-000000000003', 'fern@greenacres.test', '{"full_name": "Fern Field"}');
\set owner '0c000000-0000-0000-0000-000000000001'
\set office '0c000000-0000-0000-0000-000000000002'
\set fern '0c000000-0000-0000-0000-000000000003'

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0c000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Green Acres Lawn', 'general', 'America/Chicago') as co \gset
insert into public.memberships (company_id, user_id, role) values (:'co', :'office', 'office'), (:'co', :'fern', 'field_crew');
commit;
update public.companies set settings = public.company_settings(id) || '{"default_tax_rate": 0}' where id = :'co';
insert into tpb.ctx values (:'co');
insert into public.crews (company_id, name) values (:'co', 'Crew A') returning id as crew_a \gset
insert into public.crews (company_id, name) values (:'co', 'Crew B') returning id as crew_b \gset
insert into public.services (company_id, name, description, unit, unit_price, taxable, book_online, book_every_weeks) values
  (:'co', 'Weekly mowing', 'Mow, trim and blow off', 'visit', 45, true, true, 1),
  (:'co', 'Spring cleanup', 'Beds, leaves and edging', 'ea', 120, true, true, null);
insert into public.services (company_id, name, unit_price) values (:'co', 'Aeration', 90);
delete from public.automation_rules where company_id = :'co' and trigger = 'invoice.sent';
insert into public.automation_rules (company_id, name, trigger, actions) values (:'co', 'Invoice sent', 'invoice.sent', '[{"type": "add_note", "body": "Sent"}]');
-- Books mowing at once for Crew A, with a $20 deposit.
insert into public.intake_forms (company_id, slug, name, kind, pick_time, offers_services, crew_id, slot_minutes, lead_time_days, deposit_kind, deposit_value)
values (:'co', 'mowing', 'Book mowing', 'booking', true, true, :'crew_a', 60, 1, 'fixed', 20) returning id as f_pay \gset
-- Waits for the office's OK, any crew, with a deposit.
insert into public.intake_forms (company_id, slug, name, kind, pick_time, offers_services, requires_approval, slot_minutes, lead_time_days, deposit_kind, deposit_value)
values (:'co', 'cleanup', 'Book a cleanup', 'booking', true, true, true, 60, 1, 'fixed', 30) returning id as f_ok \gset
-- Nothing to pay, Crew B, one booking a day.
insert into public.intake_forms (company_id, slug, name, kind, pick_time, offers_services, crew_id, slot_minutes, lead_time_days, max_per_day)
values (:'co', 'free', 'Book a visit', 'booking', true, true, :'crew_b', 60, 1, 1) returning id as f_free \gset
-- A form that books an unpriced time, for Crew A, as every form did before.
insert into public.intake_forms (company_id, slug, name, kind, pick_time, crew_id, slot_minutes, lead_time_days)
values (:'co', 'visit', 'Free estimate', 'assessment', true, :'crew_a', 60, 1) returning id as f_plain \gset

\o
\echo 'What can be booked'
\o /dev/null
select tpb.check((select not book_online and book_every_weeks is null from public.services where company_id = :'co' and name = 'Aeration'),
  'a price list item isn''t booked online until the office says so');
select tpb.check(tpb.error_of(format('update public.services set book_every_weeks = 9 where company_id = %L', :'co')) = '23514', 'an item repeats every 1 to 8 weeks');
select tpb.check((select not offers_services and deposit_kind = 'none' and deposit_value = 0 from public.intake_forms where id = :'f_plain'),
  'a form offers no services and takes no deposit until the office says so');
select tpb.check(tpb.error_of(format('update public.intake_forms set deposit_kind = %L, deposit_value = 120 where id = %L', 'percent', :'f_pay')) = '23514',
  'a deposit is at most 100%');
select tpb.check(tpb.error_of(format('update public.intake_forms set deposit_kind = %L where id = %L', 'half', :'f_pay')) = '23514', 'a deposit is none, fixed or percent');

\o
\echo 'Holding a time while the deposit is paid'
\o /dev/null
select tpb.check(tpb.try_hold(:'f_plain', 'morgan@lawn.test', 2, '09:00', tpb.mowing(20)) = 'P0002', 'a form that doesn''t offer services takes no priced booking');
select tpb.check(tpb.try_hold(:'f_pay', 'morgan@lawn.test', 2, '09:00', tpb.booking('Nothing', '[]', null, 0, null, 0)) = '22023', 'nor one with nothing picked');
select tpb.check(tpb.try_hold(:'f_pay', 'morgan@lawn.test', 2, '09:00', tpb.mowing(50)) = '22023', 'nor a deposit over the total');
select tpb.check(tpb.try_hold(:'f_pay', 'morgan@lawn.test', 0, '15:00', tpb.mowing(20)) = 'CBTKN', 'nor a time sooner than the form books');
select tpb.hold(:'f_pay', 'morgan@lawn.test', 2, '09:00', tpb.mowing(20)) as h1 \gset
select tpb.check((select status = 'held' and makes = 'job' and hold_until between now() + interval '34 minutes' and now() + interval '36 minutes'
                    and starts_at = tpb.at(2, '09:00') and ends_at = tpb.at(2, '10:00') and total = 45 and deposit = 20 and every_weeks = 1 and per_visit = 45
                    and currency = 'USD' and name = 'Morgan Mower' and client_id is null and request_id is null
                  from public.form_bookings where id = :'h1'),
  'the time is held for 35 minutes, priced as the client saw it, and nothing is made yet');
select tpb.check(tpb.busy(:'crew_a', 2, '09:00') and tpb.busy(null, 2, '09:00'), 'a held time is busy for the form''s crew');
select tpb.check(not tpb.busy(:'crew_b', 2, '09:00'), 'and not for another crew');
select tpb.check(tpb.count_on(:'f_pay', 2) = 1, 'and counts toward the form''s day');
select tpb.check(tpb.try_hold(:'f_pay', 'sam@lawn.test', 2, '09:00', tpb.mowing(20)) = 'CBTKN', 'nobody else can hold it');
select tpb.check(tpb.error_of(format($q$select public.book_form_time(%L, %L, 'Sam', 'sam@lawn.test', null, '{"line1": "1 Oak St"}', '{}', %L)$q$,
                                     :'co', :'f_plain', tpb.at(2, '09:30'))) = 'CBTKN',
  'nor book it from a form with no prices');
select tpb.check(tpb.try_hold(:'f_pay', 'morgan@lawn.test', 3, '09:00', tpb.mowing(20)) = 'held', 'someone paying a deposit can hold a second time');
update public.form_bookings set status = 'released' where company_id = :'co' and starts_at = tpb.at(3, '09:00');
select tpb.check(not tpb.busy(:'crew_a', 3, '09:00'), 'a hold let go gives its time back');
select tpb.check(tpb.try_confirm(:'h1') = 'CBPAY', 'it isn''t booked before the deposit is paid');

\o
\echo 'Paying books it: weekly mowing at $45, $20 down'
\o /dev/null
select tpb.confirm(:'h1', tpb.paid('pi_mow', 20)) as c1 \gset
select b.client_id as mc, b.property_id as mp, b.request_id as mr, b.job_id as mj, b.visit_id as mv, b.deposit_invoice_id as md
from public.form_bookings b where b.id = :'h1' \gset
select tpb.check((:'c1'::jsonb ->> 'new')::boolean and (:'c1'::jsonb ->> 'booked')::boolean and :'c1'::jsonb ->> 'job_id' = :'mj', 'it answers what it made');
select tpb.check((select status = 'booked' and hold_until is null and paid_at is not null and booked_at is not null from public.form_bookings where id = :'h1'),
  'the booking is booked and paid');
select tpb.check((select display_name = 'Morgan Mower' and status = 'lead' from public.clients where id = :'mc'), 'a new client is a lead');
select tpb.check((select line1 = '12 Elm St' from public.properties where id = :'mp'), 'with the address as their property');
select tpb.check((select source = 'web_form' and status = 'converted' and intake_form_id = :'f_pay' and asked_starts_at is null and answers ->> 'dog' = 'Yes, friendly'
                    and details like 'Booked online: Weekly mowing ($45.00 a visit, every week).%' and details like '%Deposit paid online: $20.00.'
                  from public.requests where id = :'mr'),
  'the request says what was booked, and is converted');
select tpb.check((select kind = 'recurring' and recurrence_rule = 'FREQ=WEEKLY;INTERVAL=1;BYDAY=' || (array['SU','MO','TU','WE','TH','FR','SA'])[extract(dow from tpb.day(2))::integer + 1]
                    and starts_on = tpb.day(2) and visit_start_time = '09:00' and visit_duration_min = 60 and visit_time_fixed and default_crew_id = :'crew_a'
                    and pricing = 'per_visit' and invoice_schedule = 'after_visit' and instructions = 'Gate code: 1234'
                    and client_id = :'mc' and property_id = :'mp' and title = 'Weekly mowing' and status = 'active'
                  from public.jobs where id = :'mj'),
  'a recurring job billed per visit, every week on that day at that time, for the form''s crew');
select tpb.check((select string_agg(name || ' ' || quantity::integer || ' ' || unit || ' ' || unit_price, ', ') = 'Weekly mowing 1 visit 45.00'
                  from public.job_line_items where job_id = :'mj'),
  'its price is the item booked');
select tpb.check((select kind = 'job' and status = 'scheduled' and starts_at = tpb.at(2, '09:00') and ends_at = tpb.at(2, '10:00') and crew_id = :'crew_a'
                    and time_fixed and recurrence_key = tpb.day(2)::text and scheduled_on = tpb.day(2) and property_id = :'mp'
                  from public.visits where id = :'mv'),
  'its first visit is at the time picked, as the job''s own first visit');
select tpb.check((select kind = 'deposit' and job_id = :'mj' and client_id = :'mc' and subject = 'Deposit: Weekly mowing' and total = 20 and status = 'paid' and balance_due = 0
                  from public.invoices where id = :'md'),
  'the deposit is a paid deposit invoice on the job');
select tpb.check((select count(*) = 1 and min(amount) = 20 and min(fee_amount) = 0.88 and min(method) = 'card' and min(processor) = 'stripe' and bool_and(recorded_by is null)
                  from public.payments where processor_ref = 'pi_mow' and invoice_id = :'md'),
  'with Stripe''s payment on it');
select tpb.check(not exists (select 1 from public.automation_runs r join public.automation_rules ru on ru.id = r.rule_id
                             where r.subject_type = 'invoice' and r.subject_id = :'md' and r.status = 'pending' and ru.trigger = 'invoice.sent')
                 and exists (select 1 from public.automation_runs r join public.automation_rules ru on ru.id = r.rule_id
                             where r.subject_type = 'invoice' and r.subject_id = :'md' and r.status = 'cancelled' and ru.trigger = 'invoice.sent'),
  'and no "invoice sent" message asks for it');
select tpb.confirm(:'h1', tpb.paid('pi_mow', 20)) as c1b \gset
select tpb.check(not (:'c1b'::jsonb ->> 'new')::boolean and :'c1b'::jsonb ->> 'job_id' = :'mj', 'booked again (the webhook and the return page), it answers what it made');
select tpb.check((select count(*) from public.payments where processor_ref = 'pi_mow') = 1 and (select count(*) from public.requests where client_id = :'mc') = 1
                 and (select count(*) from public.jobs where client_id = :'mc') = 1,
  'and makes nothing twice');
select tpb.check(tpb.busy(:'crew_a', 2, '09:00') and tpb.count_on(:'f_pay', 2) = 1, 'the time stays taken, and the day counts it once');

\o
\echo 'The deposit comes off the first visit''s invoice'
\o /dev/null
update public.visits set status = 'completed' where id = :'mv';
insert into public.visits (company_id, job_id, property_id, kind, title, scheduled_on, status, recurrence_key)
values (:'co', :'mj', :'mp', 'job', 'Weekly mowing', tpb.day(9), 'completed', tpb.day(9)::text) returning id as mv2 \gset
update public.visits set status = 'scheduled' where id = :'mv2';
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0c000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_invoice_for_job(:'mj', 'visits') as inv1 \gset
commit;
select number as dep_no from public.invoices where id = :'md' \gset
select tpb.check(tpb.lines(:'inv1') = 'Weekly mowing 45.00, Less deposit (invoice #' || :'dep_no' || ') -20.00', 'the first visit''s invoice takes the deposit off');
select tpb.check((select total = 25 from public.invoices where id = :'inv1') and (select credited_invoice_id = :'inv1' from public.form_bookings where id = :'h1'),
  'so it comes to $25');
update public.visits set status = 'completed' where id = :'mv2';
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0c000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_invoice_for_job(:'mj', 'visits') as inv2 \gset
commit;
select tpb.check(tpb.lines(:'inv2') = 'Weekly mowing 45.00', 'the next visit''s invoice doesn''t take it off again');
update public.invoices set status = 'void' where id = :'inv1';
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0c000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_invoice_for_job(:'mj', 'visits') as inv3 \gset
commit;
select tpb.check(tpb.lines(:'inv3') = 'Weekly mowing 45.00, Less deposit (invoice #' || :'dep_no' || ') -20.00', 'voided, the invoice that bills that visit again takes it off');

\o
\echo 'With nothing to pay'
\o /dev/null
select tpb.hold(:'f_free', 'riley@lawn.test', 3, '10:00', tpb.cleanup(0), 5) as h2 \gset
select tpb.confirm(:'h2') as c2 \gset
select b.job_id as cj, b.visit_id as cv, b.request_id as cr from public.form_bookings b where b.id = :'h2' \gset
select tpb.check((select kind = 'one_off' and recurrence_rule is null and pricing is null and default_crew_id = :'crew_b' from public.jobs where id = :'cj')
                 and (select string_agg(name || ' ' || unit_price, ', ') = 'Spring cleanup 120.00' from public.job_line_items where job_id = :'cj'),
  'a one-time item is a one-off job at its price');
select tpb.check((select starts_at = tpb.at(3, '10:00') and recurrence_key is null and crew_id = :'crew_b' from public.visits where id = :'cv'), 'with its visit at the time picked');
select tpb.check((select deposit_invoice_id is null and paid_at is null from public.form_bookings where id = :'h2')
                 and (select status = 'converted' from public.requests where id = :'cr'),
  'and no deposit invoice');
select tpb.check(tpb.try_hold(:'f_free', 'riley@lawn.test', 4, '10:00', tpb.cleanup(0)) = 'CBONE', 'with nothing to pay, one booking coming up a person');
select tpb.check(tpb.try_hold(:'f_free', 'jo@lawn.test', 3, '13:00', tpb.cleanup(0)) = 'CBFUL', 'and the form''s most a day still holds');
select tpb.hold(:'f_free', 'kim@lawn.test', 5, '10:00', tpb.cleanup(0), 5) as h3 \gset
update public.form_bookings set hold_until = now() - interval '1 minute' where id = :'h3';
select tpb.check(not tpb.busy(:'crew_b', 5, '10:00') and tpb.count_on(:'f_free', 5) = 0, 'a hold that ran out gives its time back');
select tpb.check(tpb.try_confirm(:'h3') = 'CBGON', 'and isn''t booked');

\o
\echo 'Paid after the hold was let go'
\o /dev/null
select tpb.hold(:'f_pay', 'pat@lawn.test', 6, '09:00', tpb.mowing(20)) as h4 \gset
update public.form_bookings set status = 'released' where id = :'h4';
select tpb.try_confirm(:'h4', tpb.paid('pi_late', 20)) as late \gset
select tpb.check(:'late' = 'booked' and (select status = 'booked' and job_id is not null from public.form_bookings where id = :'h4'),
  'the money was taken, so it''s booked all the same');

\o
\echo 'A one-time item booked with a repeating one'
\o /dev/null
select tpb.hold(:'f_pay', 'alex@lawn.test', 8, '11:00',
                tpb.booking('Weekly mowing', jsonb_build_array(tpb.line('Weekly mowing'), tpb.line('Spring cleanup')), 1, 165, 45, 20)) as h5 \gset
select tpb.confirm(:'h5', tpb.paid('pi_both', 20)) as c5 \gset
select b.job_id as bj, b.visit_id as bv from public.form_bookings b where b.id = :'h5' \gset
select tpb.check((select string_agg(name, ', ') = 'Weekly mowing' from public.job_line_items where job_id = :'bj'), 'the job''s price is what repeats');
select tpb.check((select string_agg(name || ' ' || unit_price, ', ') = 'Spring cleanup 120.00' from public.visit_extras where visit_id = :'bv' and job_id = :'bj'),
  'and the one-time item is extra work on the first visit');

\o
\echo 'A booking the office OKs'
\o /dev/null
select tpb.hold(:'f_ok', 'dee@lawn.test', 4, '14:00', tpb.cleanup(30)) as h6 \gset
select tpb.confirm(:'h6', tpb.paid('pi_ok', 30)) as c6 \gset
select b.request_id as or_, b.deposit_invoice_id as od, b.client_id as oc from public.form_bookings b where b.id = :'h6' \gset
select tpb.check((:'c6'::jsonb ->> 'makes') = 'request' and not (:'c6'::jsonb ->> 'booked')::boolean
                 and (select job_id is null and visit_id is null from public.form_bookings where id = :'h6'),
  'paid, it waits for the office: no job yet');
select tpb.check((select status = 'new' and asked_starts_at = tpb.at(4, '14:00') and asked_ends_at = tpb.at(4, '15:00') from public.requests where id = :'or_'),
  'the request holds the time asked for');
select tpb.check(tpb.busy(:'crew_b', 4, '14:00'), 'so nobody else is offered it');
select tpb.check((select kind = 'deposit' and job_id is null and client_id = :'oc' and status = 'paid' from public.invoices where id = :'od'),
  'the deposit is the client''s, paid');
select tpb.check(tpb.error_of(format('select public.book_form_booking_request(%L)', :'h1')) = 'P0002', 'a booking that made its job has no request to book');
set role service_role;
select public.book_form_booking_request(:'h6') as ok1 \gset
select public.book_form_booking_request(:'h6') as ok2 \gset
reset role;
select (:'ok1'::jsonb ->> 'job_id') as oj, (:'ok1'::jsonb ->> 'visit_id') as ov \gset
select tpb.check((:'ok1'::jsonb ->> 'new')::boolean and not (:'ok2'::jsonb ->> 'new')::boolean and :'ok2'::jsonb ->> 'job_id' = :'oj', 'the office''s OK makes the job, once');
select tpb.check((select job_id = :'oj' from public.invoices where id = :'od') and (select status = 'converted' from public.requests where id = :'or_')
                 and (select starts_at = tpb.at(4, '14:00') from public.visits where id = :'ov'),
  'at the time asked for, with the deposit on the job');
update public.visits set status = 'completed' where id = :'ov';
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0c000000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_invoice_for_job(:'oj', 'standard') as ofinal \gset
commit;
select number as od_no from public.invoices where id = :'od' \gset
select tpb.check(tpb.lines(:'ofinal') = 'Spring cleanup 120.00, Less deposit (invoice #' || :'od_no' || ') -30.00', 'and the job''s final invoice takes the deposit off');

\o
\echo 'Files sent with a booking'
\o /dev/null
select tpb.hold(:'f_pay', 'gus@lawn.test', 10, '09:00', tpb.mowing(20)) as h7 \gset
update public.form_bookings set files = jsonb_build_array(
  jsonb_build_object('path', :'co' || '/plans/0c0000aa-0000-0000-0000-000000000001.jpg', 'title', 'Front yard', 'file_name', 'yard.jpg', 'content_type', 'image/jpeg', 'size_bytes', 1000),
  jsonb_build_object('path', '00000000-0000-0000-0000-000000000000/plans/0c0000aa-0000-0000-0000-000000000002.jpg', 'title', 'Not ours', 'file_name', 'other.jpg', 'content_type', 'image/jpeg', 'size_bytes', 10))
where id = :'h7';
select tpb.confirm(:'h7', tpb.paid('pi_files', 20)) as c7 \gset
select tpb.check((select string_agg(f.title || ' ' || f.file_name || ' ' || f.size_bytes, ', ') = 'Front yard yard.jpg 1000'
                  from public.plan_files f join public.form_bookings b on b.request_id = f.request_id where b.id = :'h7'),
  'the files go on the request, only the business''s own');

\o
\echo 'Who sees bookings'
\o /dev/null
select count(*) as all_bookings from public.form_bookings where company_id = :'co' \gset
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "0c000000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
select tpb.check((select count(*) from public.form_bookings) = :'all_bookings', 'the office sees the bookings');
select tpb.check(tpb.error_of(format('update public.form_bookings set deposit = 0 where id = %L', :'h1')) = '42501', 'and can''t change one');
select tpb.check(tpb.error_of(format('select public.confirm_form_booking(%L, null)', :'h1')) = '42501', 'nor book one');
select set_config('request.jwt.claims', '{"sub": "0c000000-0000-0000-0000-000000000003", "role": "authenticated"}', true);
select tpb.check((select count(*) from public.form_bookings) = 0, 'field crew don''t see them');
commit;
begin;
set local role anon;
select tpb.check(tpb.error_of('select 1 from public.form_bookings') = '42501', 'nor does anyone signed out');
select tpb.check(tpb.error_of(format($q$select public.hold_form_booking(%L, %L, 'X', 'x@x.test', null, '{}', '{}', now() + interval '3 days', '{}', 5)$q$, :'co', :'f_pay')) = '42501',
  'nor can they hold a time but through the server');
commit;

\o
\echo 'The server''s key books it all'
\o /dev/null
-- As the API calls them, with the server's key: none of it may lean on a helper only signed-in people can run.
set role service_role;
select (public.hold_form_booking(:'co', :'f_pay', 'Sid Server', 'sid@lawn.test', '540-555-0199', '{"line1": "3 Ash St"}', '{}', tpb.at(11, '09:00'),
                                 tpb.mowing(20), 35) ->> 'booking_id') as h9 \gset
select public.confirm_form_booking(:'h9', tpb.paid('pi_server', 20)) as c9 \gset
select (public.hold_form_booking(:'co', :'f_ok', 'Sid Server', 'sid@lawn.test', null, '{"line1": "3 Ash St"}', '{}', tpb.at(11, '13:00'),
                                 tpb.cleanup(30), 35) ->> 'booking_id') as h10 \gset
select public.confirm_form_booking(:'h10', tpb.paid('pi_server_ok', 30)) as c10 \gset
select public.book_form_booking_request(:'h10') as ok10 \gset
reset role;
select tpb.check((:'c9'::jsonb ->> 'booked')::boolean and (:'ok10'::jsonb ->> 'new')::boolean
                 and (select count(*) from public.payments where processor_ref in ('pi_server', 'pi_server_ok')) = 2,
  'holding, booking and the office''s OK run with the server''s key');

\o
\echo 'Holds nobody paid are forgotten'
\o /dev/null
select tpb.hold(:'f_pay', 'gone@lawn.test', 12, '09:00', tpb.mowing(20)) as h8 \gset
update public.form_bookings set hold_until = now() - interval '2 days' where id = :'h8' or (company_id = :'co' and starts_at = tpb.at(3, '09:00'));
set role service_role;
select public.forget_lapsed_form_bookings() as forgot \gset
reset role;
select tpb.check(:'forgot'::integer >= 2 and not exists (select 1 from public.form_bookings where id = :'h8')
                 and not exists (select 1 from public.form_bookings where company_id = :'co' and starts_at = tpb.at(3, '09:00')),
  'a day after it ran out (or was let go), a hold is forgotten, name and all');
select tpb.check(exists (select 1 from public.form_bookings where id = :'h1') and exists (select 1 from public.form_bookings where id = :'h3'),
  'a booking stays, and so does a hold that ran out less than a day ago');

-- Leave nothing behind for the tests that run after this one (plan_files_test counts every file).
delete from public.companies where id = :'co';
delete from auth.users where id::text like '0c000000-0000-0000-0000-00000000000_';
select tpb.check(not exists (select 1 from public.form_bookings where company_id = :'co'), 'deleting the company takes its bookings with it');
set client_min_messages = warning;
drop schema tpb cascade;
reset client_min_messages;

\o
\echo 'Book and pay online: all checks passed'
