-- Database tests for memberships (20261211100000_memberships.sql, docs/memberships.md): plans the
-- office writes and crews never read; enrolling makes the membership and its job (a fixed price
-- billed monthly on autopay, ending with the term) or a term paid up front (its invoice made);
-- member prices on quote, job and invoice lines, never twice; a membership's job billed every month
-- of its term whatever its season, and none after; visits used this term; a visit's plan names for
-- the crew who can see it; the reminder before a term ends, renewing, lapsing, ending now and a
-- client's cancel from the Hub; and another company seeing none of it.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tmem;
grant usage on schema tmem to authenticated, service_role;
create function tmem.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tmem.error_of(p_sql text) returns text language plpgsql as $$
begin
  begin execute p_sql; exception when others then return sqlstate || ': ' || sqlerrm; end;
  return 'none';
end $$;
create function tmem.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
grant execute on all functions in schema tmem to authenticated, service_role;

-- A client, with a card they agreed to when p_terms is given (the server records agreements as made).
create function tmem.client(p_company uuid, p_name text, p_terms text) returns uuid language plpgsql as $$
declare
  v_client uuid;
  v_key text := 'pm_mem_' || replace(lower(p_name), ' ', '_');
  v_pm uuid;
begin
  insert into public.clients (company_id, display_name, email) values (p_company, p_name, replace(lower(p_name), ' ', '.') || '@green.test') returning id into v_client;
  insert into public.properties (company_id, client_id, line1) values (p_company, v_client, '1 ' || p_name || ' Way');
  if p_terms is null then return v_client; end if;
  v_pm := public.autopay_save_payment_method(p_company, v_client, jsonb_build_object(
    'stripe_payment_method_id', v_key, 'stripe_customer_id', 'cus' || v_key, 'stripe_account', 'acct_green', 'livemode', false,
    'type', 'card', 'brand', 'visa', 'last4', '4242', 'exp_month', 8, 'exp_year', 2035, 'status', 'active', 'source', 'hub', 'make_default', true));
  insert into public.autopay_authorizations (company_id, client_id, payment_method_id, terms, terms_version, source, link_kind, link_via, accepted_at)
  values (p_company, v_client, v_pm, p_terms, private.autopay_terms_version(p_company), 'hub', 'client', 'client', now() - interval '1 day');
  return v_client;
end $$;
create function tmem.property_of(p_client uuid) returns uuid language sql as $$
  select id from public.properties where client_id = p_client limit 1
$$;
-- 10 in the morning where the company is, on a day.
create function tmem.at10(p_day date) returns timestamptz language sql as $$
  select (p_day + time '10:00') at time zone 'America/Denver'
$$;

\set bea 'ab910000-0000-0000-0000-000000000001'
\set oli 'ab910000-0000-0000-0000-000000000002'
\set eve 'ab910000-0000-0000-0000-000000000003'
\set fin 'ab910000-0000-0000-0000-000000000004'
\set ty 'ab910000-0000-0000-0000-000000000009'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'bea', 'bea@green.test', '{"full_name": "Bea Green"}'),
  (:'oli', 'oli@green.test', '{"full_name": "Oli Office"}'),
  (:'eve', 'eve@green.test', '{"full_name": "Eve Estimator"}'),
  (:'fin', 'fin@green.test', '{"full_name": "Fin Field"}'),
  (:'ty', 'ty@tarn.test', '{"full_name": "Ty Tarn"}');

-- ===== Green Lawn ==================================================================================
-- Bea owns it, Oli is in its office, Eve estimates, Fin is on a crew. Ty owns Tarn Lawn.
select private.autopay_starter_terms('lawn_exterior') as lawn_terms \gset
begin;
set local role authenticated;
select tmem.as_user(:'bea');
select public.create_company('Green Lawn', 'lawn_exterior', 'America/Denver') as co \gset
reset role;
insert into public.memberships (company_id, user_id, role) values (:'co', :'oli', 'office'), (:'co', :'eve', 'estimator'), (:'co', :'fin', 'field_crew');
insert into public.integrations (company_id, provider, status, settings) values (:'co', 'stripe', 'connected', '{"autopay": true}');
set local role authenticated;
select public.autopay_set_settings(:'co', jsonb_build_object('enabled', true, 'terms', :'lawn_terms'::text, 'timing', 'end_of_day',
  'max_amount', 500, 'receipts', true, 'jobs_default', true, 'card_required', false));
insert into public.services (company_id, name, unit, unit_price) values (:'co', 'Fertilizer application', 'visit', 60) returning id as s_fert \gset
insert into public.services (company_id, name, unit, unit_price) values (:'co', 'Core aeration', 'visit', 120) returning id as s_aer \gset
insert into public.services (company_id, name, unit, unit_price) values (:'co', 'Weekly mow', 'visit', 45) returning id as s_mow \gset
select tmem.as_user(:'ty');
select public.create_company('Tarn Lawn', 'lawn_exterior', 'America/Denver') as other \gset
commit;

-- ===== Plans =======================================================================================

begin;
set local role authenticated;
select tmem.as_user(:'oli');
insert into public.membership_plans (company_id, name, description, price, billing, term_months, renewal, remind_days, discount_percent, client_can_cancel)
values (:'co', '6-Step Fertilizer Program', 'Six applications a year', 45, 'monthly', 12, 'auto', 30, 10, true) returning id as plan \gset
insert into public.membership_plan_services (company_id, plan_id, service_id, included) values (:'co', :'plan', :'s_fert', 6);
insert into public.membership_plan_services (company_id, plan_id, service_id, member_price) values (:'co', :'plan', :'s_aer', 99);
insert into public.membership_plans (company_id, name, price, billing, term_months, renewal) values (:'co', 'Lawn Care Club', 300, 'term', 12, 'auto') returning id as club \gset
insert into public.membership_plans (company_id, name, price, billing, renewal) values (:'co', 'Mow Club', 30, 'monthly', 'lapse') returning id as mow_club \gset
commit;
select tmem.check((select count(*) = 3 from public.membership_plans where company_id = :'co'), 'the office writes plans');
select tmem.check(tmem.error_of(format($$insert into public.membership_plan_services (company_id, plan_id, service_id) values (%L, %L, %L)$$, :'co', :'club', :'s_mow')) like '23514:%',
  'a plan item includes something or has a member price');

begin;
set local role authenticated;
select tmem.as_user(:'fin');
select tmem.check((select count(*) = 0 from public.membership_plans) and (select count(*) = 0 from public.membership_plan_services), 'the crew can''t read plans or their prices');
select tmem.check(tmem.error_of(format($$insert into public.membership_plans (company_id, name, price) values (%L, 'Mine', 1)$$, :'co')) like '42501:%', 'the crew can''t write a plan');
select tmem.as_user(:'eve');
select tmem.check((select count(*) = 3 from public.membership_plans), 'an estimator reads the plans (they quote members)');
select tmem.check(tmem.error_of(format($$update public.membership_plans set price = 1 where id = %L$$, :'plan')) = 'none'
    and (select price = 45 from public.membership_plans where id = :'plan'), 'an estimator doesn''t change one');
select tmem.as_user(:'ty');
select tmem.check((select count(*) = 0 from public.membership_plans), 'another company sees no plans');
commit;

-- ===== Enrolling ===================================================================================

select tmem.client(:'co', 'Pia Plan', private.autopay_terms_shown(:'co')) as c_pia \gset
select tmem.client(:'co', 'Lou Lapse', null) as c_lou \gset
select tmem.client(:'co', 'Tess Term', null) as c_tess \gset
select tmem.client(:'co', 'Cy None', null) as c_cy \gset
select tmem.client(:'co', 'Ned Now', null) as c_ned \gset
-- The 15th of next month.
select (date_trunc('month', private.company_today(:'co')::timestamp) + interval '1 month')::date + 14 as start \gset
select (:'start'::date + interval '12 months')::date - 1 as term_end \gset
-- Tess's plan is sold on a quote she approved; Ned's quote is still a draft.
insert into public.quotes (company_id, client_id, title, status) values (:'co', :'c_tess', 'Lawn Club', 'approved') returning id as q_tess \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'c_ned', 'Mowing') returning id as q_ned \gset

begin;
set local role authenticated;
select tmem.as_user(:'fin');
select tmem.check(tmem.error_of(format('select public.enroll_membership(%L, %L, null, %L)', :'plan', :'c_pia', :'start')) like '42501:%', 'the crew can''t enrol a client');
select tmem.as_user(:'eve');
select tmem.check(tmem.error_of(format('select public.enroll_membership(%L, %L, null, %L)', :'plan', :'c_pia', :'start')) like '42501:%', 'nor can an estimator (it bills)');
select tmem.as_user(:'ty');
select tmem.check(tmem.error_of(format('select public.enroll_membership(%L, %L, null, %L)', :'plan', :'c_pia', :'start')) like 'P0002:%', 'another company can''t use the plan');
select tmem.as_user(:'oli');
select tmem.check(tmem.error_of(format('select public.enroll_membership(%L, %L, null, %L, %L)', :'plan', :'c_pia', :'start', 'FREQ=WEEKLY;INTERVAL=6;COUNT=6')) like '22023:%end with its term%',
  'a schedule that ends after some visits isn''t a plan''s');
select tmem.check(tmem.error_of(format('select public.enroll_membership(%L, %L, null, %L)', :'plan', :'c_pia', (:'start'::date + 14)::text)) like '22023:%1st to the 28th%',
  'a monthly plan starts on the 1st to the 28th');
select public.enroll_membership(:'plan', :'c_pia', tmem.property_of(:'c_pia'), :'start', 'FREQ=WEEKLY;INTERVAL=6;BYDAY=MO', '{3,4,5,6,7,8,9,10}') as m_pia \gset
select tmem.check(tmem.error_of(format('select public.enroll_membership(%L, %L, null, %L)', :'plan', :'c_pia', :'start')) like '23505:%already on this plan%', 'a client is on a plan once');
select public.enroll_membership(:'plan', :'c_lou', null, :'start', 'FREQ=WEEKLY;INTERVAL=6;BYDAY=MO') as m_lou \gset
select tmem.check(tmem.error_of(format('select public.enroll_membership(%L, %L, null, %L, p_quote => %L)', :'club', :'c_tess', :'start', :'q_ned')) like '22023:%isn''t this client''s%',
  'a plan is sold on the client''s own quote');
select tmem.check(tmem.error_of(format('select public.enroll_membership(%L, %L, null, %L, p_quote => %L)', :'mow_club', :'c_ned', :'start', :'q_ned')) like '22023:%approved quote%this one is draft%',
  'and only on one they approved');
select public.enroll_membership(:'club', :'c_tess', null, :'start', p_quote => :'q_tess') as m_tess \gset
select public.enroll_membership(:'mow_club', :'c_ned', null, :'start', 'FREQ=WEEKLY;BYDAY=TU') as m_ned \gset
commit;

select job_id as j_pia from public.client_memberships where id = :'m_pia' \gset
select job_id as j_lou from public.client_memberships where id = :'m_lou' \gset
select job_id as j_tess from public.client_memberships where id = :'m_tess' \gset
select job_id as j_ned from public.client_memberships where id = :'m_ned' \gset
select tmem.check((select status = 'active' and renews and price = 45 and billing = 'monthly' and term_starts_on = :'start' and term_ends_on = :'term_end'
                     and property_id = tmem.property_of(:'c_pia') and created_by = :'oli'::uuid from public.client_memberships where id = :'m_pia'),
  'the membership keeps its term (a year from the 15th), renewal and price');
select tmem.check((select kind = 'recurring' and title = '6-Step Fertilizer Program' and pricing = 'fixed' and invoice_schedule = 'monthly' and invoice_day = 14
                     and starts_on = :'start' and ends_on = :'term_end' and active_months = '{3,4,5,6,7,8,9,10}' and recurrence_rule = 'FREQ=WEEKLY;INTERVAL=6;BYDAY=MO'
                     and autopay and autopay_since is not null and client_id = :'c_pia' from public.jobs where id = :'j_pia'),
  'its job is a monthly plan on autopay, billed the day before the start day, ending with the term');
select tmem.check((select count(*) = 1 and bool_and(unit_price = 45 and service_id is null and not member_priced) from public.job_line_items where job_id = :'j_pia'),
  'the job''s one line is the plan at its price');
select tmem.check((select ends_on = :'term_end' and renews = false from public.jobs, public.client_memberships where jobs.id = :'j_ned' and client_memberships.id = :'m_ned'),
  'a plan that lapses doesn''t renew');
select tmem.check((select pricing = 'fixed' and invoice_schedule = 'as_needed' and not autopay and recurrence_rule = 'FREQ=YEARLY;COUNT=0' from public.jobs where id = :'j_tess'),
  'a plan paid by the term with nothing to visit for: its job only bills, as needed');
select tmem.check((select count(*) = 1 and bool_and(i.status = 'draft' and i.total = 300 and i.billing_month is null) from public.invoices i where i.job_id = :'j_tess'),
  'the term''s invoice is made up front, a draft for the office');
select tmem.check((select q.status = 'converted' and q.converted_at is not null and j.quote_id = q.id from public.quotes q, public.jobs j where q.id = :'q_tess' and j.id = :'j_tess')
    and (select quote_id = :'q_tess'::uuid from public.client_memberships where id = :'m_tess')
    and (select status = 'draft' from public.quotes where id = :'q_ned'),
  'the quote it was sold on is converted into the plan''s job, so it can''t become a second job');
select tmem.check((select count(*) = 1 from public.activity where company_id = :'co' and verb = 'membership.started' and subject_id = :'c_pia'), 'joining is in the history (automations can follow it)');

begin;
set local role authenticated;
select tmem.as_user(:'fin');
select tmem.check((select count(*) = 0 from public.client_memberships), 'the crew doesn''t read memberships');
select tmem.check(tmem.error_of(format('update public.client_memberships set renews = false where id = %L', :'m_pia')) like '42501:%', 'nobody writes one directly');
select tmem.as_user(:'ty');
select tmem.check((select count(*) = 0 from public.client_memberships) and (select count(*) = 0 from public.client_membership_usage), 'another company sees none');
commit;

-- ===== Member prices ===============================================================================

begin;
set local role authenticated;
select tmem.as_user(:'oli');
insert into public.quotes (company_id, client_id, title) values (:'co', :'c_pia', 'Extras') returning id as q_pia \gset
insert into public.quote_line_items (company_id, quote_id, service_id, name, quantity, unit_price, sort) values
  (:'co', :'q_pia', :'s_mow', 'Weekly mow', 2, 45, 0),
  (:'co', :'q_pia', :'s_aer', 'Core aeration', 1, 120, 1),
  (:'co', :'q_pia', :'s_mow', 'Weekly mow, typed', 1, 50, 2),
  (:'co', :'q_pia', null, 'Cleanup', 1, 80, 3);
insert into public.quotes (company_id, client_id, title) values (:'co', :'c_cy', 'Extras') returning id as q_cy \gset
insert into public.quote_line_items (company_id, quote_id, service_id, name, quantity, unit_price) values (:'co', :'q_cy', :'s_mow', 'Weekly mow', 1, 45);
commit;
select tmem.check((select unit_price = 40.50 and list_price = 45 and member_priced from public.quote_line_items where quote_id = :'q_pia' and sort = 0),
  'a member''s price-list line goes on at 10% off, the regular price beside it');
select tmem.check((select unit_price = 99 and list_price = 120 and member_priced from public.quote_line_items where quote_id = :'q_pia' and sort = 1),
  'an item''s own member price wins over the percent');
select tmem.check((select unit_price = 50 and list_price is null and not member_priced from public.quote_line_items where quote_id = :'q_pia' and sort = 2)
    and (select unit_price = 80 and not member_priced from public.quote_line_items where quote_id = :'q_pia' and sort = 3),
  'a typed price and a line not from the price list are left alone');
select tmem.check((select subtotal = 2 * 40.50 + 99 + 50 + 80 from public.quotes where id = :'q_pia'), 'the quote''s total counts the member prices');
select tmem.check((select unit_price = 45 and list_price is null and not member_priced from public.quote_line_items where quote_id = :'q_cy'), 'a client who isn''t a member pays the regular price');

begin;
set local role authenticated;
select tmem.as_user(:'oli');
insert into public.jobs (company_id, client_id, title) values (:'co', :'c_pia', 'Spring cleanup') returning id as j_one \gset
insert into public.job_line_items (company_id, job_id, service_id, name, quantity, unit_price, sort) values
  (:'co', :'j_one', :'s_mow', 'Weekly mow', 1, 45, 0),
  -- As a member's quote line comes across: at its member price already.
  (:'co', :'j_one', :'s_mow', 'Weekly mow from the quote', 1, 40.50, 1);
insert into public.invoices (company_id, client_id, subject) values (:'co', :'c_pia', 'Extras') returning id as i_pia \gset
insert into public.invoice_line_items (company_id, invoice_id, service_id, name, quantity, unit_price, sort) values (:'co', :'i_pia', :'s_aer', 'Core aeration', 1, 120, 0);
commit;
select tmem.check((select unit_price = 40.50 and list_price = 45 and member_priced from public.job_line_items where job_id = :'j_one' and sort = 0)
    and (select unit_price = 40.50 and list_price is null and not member_priced from public.job_line_items where job_id = :'j_one' and sort = 1),
  'job lines get the member price, and one at it already isn''t taken off twice');
select tmem.check((select unit_price = 99 and list_price = 120 and member_priced from public.invoice_line_items where invoice_id = :'i_pia'),
  'invoice lines get the member price too');

-- Carried on by what copies the price alone: a member's price from the quote to its job, and from the
-- job to its invoice, keeps its regular price and its mark (and isn't taken off again).
begin;
set local role authenticated;
select tmem.as_user(:'oli');
insert into public.job_line_items (company_id, job_id, service_id, source_quote_id, name, quantity, unit_price, sort) values
  (:'co', :'j_one', :'s_aer', :'q_pia', 'Core aeration', 1, 99, 2);
insert into public.invoices (company_id, client_id, job_id, subject) values (:'co', :'c_pia', :'j_one', 'Spring cleanup') returning id as i_job \gset
insert into public.invoice_line_items (company_id, invoice_id, service_id, name, quantity, unit_price, sort) values
  (:'co', :'i_job', :'s_mow', 'Weekly mow', 1, 40.50, 0),
  (:'co', :'i_job', :'s_mow', 'Weekly mow, typed', 1, 42, 1);
commit;
select tmem.check((select unit_price = 99 and list_price = 120 and member_priced from public.job_line_items where job_id = :'j_one' and sort = 2),
  'a member''s price from the quote keeps its regular price on the job');
select tmem.check((select unit_price = 40.50 and list_price = 45 and member_priced from public.invoice_line_items where invoice_id = :'i_job' and sort = 0)
    and (select unit_price = 42 and list_price is null and not member_priced from public.invoice_line_items where invoice_id = :'i_job' and sort = 1),
  'and from the job on its invoice; a price typed stays plain');

-- ===== Billed all term, whatever the season ========================================================

-- The first January of the term: out of the job's season, still a month of the plan.
select (date_trunc('year', :'start'::date::timestamp) + interval '1 year')::date as january \gset
select period_end as jan_bill from private.invoice_period(14, :'january') \gset
-- A seasonal monthly job that isn't a membership, for the difference.
begin;
set local role authenticated;
select tmem.as_user(:'oli');
insert into public.jobs (company_id, client_id, title, kind, recurrence_rule, starts_on, active_months, pricing, invoice_schedule, invoice_day)
values (:'co', :'c_cy', 'Seasonal plan', 'recurring', 'FREQ=WEEKLY;BYDAY=WE', :'start', '{3,4,5,6,7,8,9,10}', 'fixed', 'monthly', 14) returning id as j_season \gset
insert into public.job_line_items (company_id, job_id, name, quantity, unit_price) values (:'co', :'j_season', 'Seasonal plan', 1, 50);
commit;
select public.emit_invoice_reminders(tmem.at10(:'jan_bill'));
select tmem.check((select count(*) = 1 from public.invoice_reminders where job_id = :'j_pia' and month = :'january')
    and (select count(*) = 1 from public.autopay_charges where job_id = :'j_pia' and bill = 'month' and billing_month = :'january'),
  'a membership''s job is billed in January, out of its season, and autopay queues the charge');
select tmem.check((select count(*) = 0 from public.invoice_reminders where job_id = :'j_season'), 'a seasonal monthly job that isn''t one isn''t, as before');
select tmem.check((select count(*) = 0 from public.invoice_reminders where job_id = :'j_tess'), 'a plan paid by the term isn''t billed monthly');
-- The month after the term: nothing.
select period_end as after_bill from private.invoice_period(14, (:'term_end'::date + interval '1 month')::date) \gset
select public.emit_invoice_reminders(tmem.at10(:'after_bill'));
select tmem.check((select count(*) = 0 from public.invoice_reminders where job_id = :'j_ned' and period_start > :'term_end'),
  'nothing is billed after a term that doesn''t renew');

-- ===== Used and remaining ==========================================================================

insert into public.visits (company_id, job_id, title, scheduled_on, status) values
  (:'co', :'j_pia', 'Round 1', :'start', 'completed'),
  (:'co', :'j_pia', 'Round 2', :'start'::date + 42, 'completed'),
  (:'co', :'j_pia', 'Before the term', :'start'::date - 3, 'completed');
insert into public.visits (company_id, job_id, title, scheduled_on, status) values (:'co', :'j_pia', 'Round 3', :'start'::date + 84, 'scheduled') returning id as v_pia \gset
begin;
set local role authenticated;
select tmem.as_user(:'oli');
select tmem.check((select included = 6 and used = 2 and scheduled >= 1 and next_visit is not null from public.client_membership_usage where membership_id = :'m_pia'),
  'two of six included visits used this term (one before it doesn''t count)');
commit;

-- ===== What the crew sees ==========================================================================

insert into public.visit_assignees (company_id, visit_id, user_id) values (:'co', :'v_pia', :'fin');
insert into public.visits (company_id, job_id, title, scheduled_on) values (:'co', :'j_lou', 'Round 1', :'start') returning id as v_lou \gset
begin;
set local role authenticated;
select tmem.as_user(:'fin');
select tmem.check(public.visit_membership(:'v_pia') = '{6-Step Fertilizer Program}', 'the crew on a visit sees the client''s plan, by name');
select tmem.check(public.visit_membership(:'v_lou') = '{}', 'and nothing for a visit they''re not on');
select tmem.as_user(:'ty');
select tmem.check(public.visit_membership(:'v_pia') = '{}', 'another company learns nothing');
commit;

-- ===== The Client Hub ==============================================================================

select tmem.check(tmem.error_of(format('select public.hub_cancel_membership(%L, %L, %L)', :'co', :'c_tess', :'m_tess')) like '42501:%Call or message us%',
  'a plan that doesn''t let clients cancel online says to get in touch');
select tmem.check(tmem.error_of(format('select public.hub_cancel_membership(%L, %L, %L)', :'co', :'c_cy', :'m_pia')) like 'P0002:%',
  'one client''s link can''t cancel another''s plan');
-- Lou cancels online: it runs to the end of the term.
select public.hub_cancel_membership(:'co', :'c_lou', :'m_lou') as lou_ends \gset
select tmem.check(:'lou_ends'::date = :'term_end'::date
    and (select not renews and client_cancelled_at is not null and status = 'active' from public.client_memberships where id = :'m_lou'),
  'a client cancels from the Hub: it won''t renew, and runs to the end of the term');
select tmem.check((select count(*) = 2 from public.notifications where company_id = :'co' and kind = 'membership' and title = 'Lou Lapse won''t renew 6-Step Fertilizer Program'),
  'the office (owner and office with invoices) is told');
begin;
set local role authenticated;
select tmem.as_user(:'oli');
select tmem.check(tmem.error_of(format('select public.hub_cancel_membership(%L, %L, %L)', :'co', :'c_lou', :'m_lou')) like '42501:%', 'only the server cancels for a Hub link');
commit;

-- ===== Ending now ==================================================================================

select tmem.client(:'co', 'Ed End', null) as c_ed \gset
begin;
set local role authenticated;
select tmem.as_user(:'oli');
select public.enroll_membership(:'plan', :'c_ed', null, date_trunc('month', private.company_today(:'co')::timestamp)::date) as m_ed \gset
select job_id as j_ed from public.client_memberships where id = :'m_ed' \gset
select tmem.as_user(:'fin');
select tmem.check(tmem.error_of(format('select public.end_membership(%L)', :'m_ed')) like 'P0002:%' or tmem.error_of(format('select public.end_membership(%L)', :'m_ed')) like '42501:%', 'the crew can''t end one');
select tmem.as_user(:'oli');
select tmem.check(public.end_membership(:'m_ed') = :'j_ed'::uuid, 'the office ends one now');
commit;
select tmem.check((select status = 'cancelled' and not renews and ended_on = private.company_today(:'co') and end_reason = 'office' and ended_by = :'oli'::uuid from public.client_memberships where id = :'m_ed')
    and (select ends_on = private.company_today(:'co') from public.jobs where id = :'j_ed'),
  'ended now: cancelled today, its job ends today');
begin;
set local role authenticated;
select tmem.as_user(:'oli');
select tmem.check(tmem.error_of(format('select public.set_membership_renews(%L, true)', :'m_ed')) like '22023:%ended%', 'an ended one isn''t renewed');
select tmem.check(tmem.error_of(format('select public.enroll_membership(%L, %L, null, %L)', :'plan', :'c_ed', :'start')) = 'none', 'a client who left can join again');
commit;

-- ===== Reminders and renewals ======================================================================

-- Ten days before the term ends.
select public.membership_upkeep(tmem.at10(:'term_end'::date - 10)) ->> 'reminded' as reminded \gset
select tmem.check(:'reminded'::integer >= 4, 'the reminder goes out within the plan''s days before the end');
select tmem.check((select reminded_for = :'term_end' from public.client_memberships where id = :'m_pia')
    and (select count(*) = 1 from public.activity where verb = 'membership.renewing' and subject_id = :'c_pia')
    and (select count(*) = 1 from public.activity where verb = 'membership.ending' and subject_id = :'c_lou')
    and (select count(*) = 1 from public.notifications where user_id = :'oli' and kind = 'membership' and title like 'Pia Plan''s 6-Step Fertilizer Program renews on %'),
  'renewing: the office''s bell and membership.renewing; not renewing: membership.ending');
select tmem.check((select (public.membership_upkeep(tmem.at10(:'term_end'::date - 9)) ->> 'reminded')::integer = 0), 'once a term');
select tmem.check((select (public.membership_upkeep(tmem.at10(:'term_end'::date)) ->> 'renewed')::integer = 0), 'nothing renews before the term is over');

-- The day after.
select public.membership_upkeep(tmem.at10(:'term_end'::date + 1)) as upkeep \gset
select (:'term_end'::date + interval '12 months')::date as next_end \gset
select tmem.check((select term_starts_on = :'term_end'::date + 1 and term_ends_on = :'next_end' and status = 'active' from public.client_memberships where id = :'m_pia')
    and (select ends_on = :'next_end' from public.jobs where id = :'j_pia'),
  'one that renews starts its next term, and its job runs a term on');
select tmem.check((select count(*) = 2 and count(*) filter (where status = 'draft' and total = 300) = 2 from public.invoices where job_id = :'j_tess')
    and (select count(*) = 1 from public.notifications where user_id = :'oli' and kind = 'membership' and title = 'Tess Term''s Lawn Care Club renewed' and body like 'Invoice #% for the new term is ready to send or charge.'),
  'a plan paid by the term gets the new term''s invoice, and the office is told');
select tmem.check((select status = 'lapsed' and ended_on = :'term_end' and end_reason = 'client' from public.client_memberships where id = :'m_lou')
    and (select status = 'lapsed' and end_reason = 'lapsed' from public.client_memberships where id = :'m_ned'),
  'one that doesn''t renew lapses (a client''s cancel says so)');
select tmem.check((select (public.membership_upkeep(tmem.at10(:'term_end'::date + 2)) ->> 'renewed')::integer = 0), 'a term renews once');

-- Lapsed: no member prices.
begin;
set local role authenticated;
select tmem.as_user(:'oli');
insert into public.quotes (company_id, client_id, title) values (:'co', :'c_lou', 'After') returning id as q_lou \gset
insert into public.quote_line_items (company_id, quote_id, service_id, name, quantity, unit_price) values (:'co', :'q_lou', :'s_mow', 'Weekly mow', 1, 45);
commit;
select tmem.check((select unit_price = 45 and not member_priced from public.quote_line_items where quote_id = :'q_lou'), 'a client whose plan lapsed pays the regular price');

reset role;
\o
\echo 'All membership tests passed.'
