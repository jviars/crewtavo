-- Database tests for what marketing did each day (20261212010000_marketing_by_day), the weeks behind
-- Marketing → Campaigns: campaign emails and texts that went (how many emails were opened, how many an
-- automated campaign sent), review asks by when they were asked and how many were opened, referrals
-- that count for a reward and how many became work, money from campaigns on the day it was paid, and
-- what referred clients paid, before tax, on the day of the last payment. A day is the company's own,
-- and nobody gets more than they could read from the tables.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema mbd;
grant usage on schema mbd to authenticated, service_role;
create function mbd.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function mbd.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function mbd.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
-- Each day as "MM-DD emails opened automated texts asks ask-opens referrals won campaign$ referral$".
create function mbd.days(p_company uuid, p_from date, p_to date) returns text[] language sql as $$
  select coalesce(array_agg(format('%s %s %s %s %s %s %s %s %s %s %s', to_char(day, 'MM-DD'), emails, opened, automated, texts, review_asks, review_clicks,
                                   referrals, referrals_won, campaign_paid::numeric(12, 2), referral_paid::numeric(12, 2)) order by day), '{}')
  from public.marketing_by_day(p_company, p_from, p_to)
$$;
grant execute on all functions in schema mbd to authenticated, service_role;

\set tess 'c3090000-0000-0000-0000-000000000001'
\set mia 'c3090000-0000-0000-0000-000000000002'
\set otto 'c3090000-0000-0000-0000-000000000003'
\set pat 'c3090000-0000-0000-0000-000000000004'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'tess', 'tess@tidewater.test', '{"full_name": "Tess Tide"}'),
  (:'mia', 'mia@tidewater.test', '{"full_name": "Mia Mail"}'),
  (:'otto', 'otto@tidewater.test', '{"full_name": "Otto Ops"}'),
  (:'pat', 'pat@kauri.test', '{"full_name": "Pat Kauri"}');

-- Tess owns Tidewater Lawn in Los Angeles. Mia does its marketing, without the invoices area; Otto is
-- its operations manager, without the marketing area. Kauri Gardens is another business.
begin;
set local role authenticated;
select mbd.as_user(:'tess');
select public.create_company('Tidewater Lawn', 'lawn_exterior', 'America/Los_Angeles') as co \gset
select id as ops_role from public.company_roles where company_id = :'co' and name = 'Operations manager' \gset
commit;
insert into public.company_roles (company_id, name, base_role, permissions) values (:'co', 'Marketer', 'office', '{marketing}') returning id as mk_role \gset
insert into public.memberships (company_id, user_id, role, role_id) values (:'co', :'mia', 'office', :'mk_role'), (:'co', :'otto', 'office', :'ops_role');

begin;
set local role authenticated;
select mbd.as_user(:'tess');
insert into public.clients (company_id, display_name) values (:'co', 'Ana Reef') returning id as ana \gset
insert into public.clients (company_id, display_name) values (:'co', 'Ben Bay') returning id as ben \gset
insert into public.clients (company_id, display_name) values (:'co', 'Cy Cove') returning id as cy \gset
commit;

-- A one-off campaign: an email to Ana at 11:30pm on Nov 10 (Nov 11 in UTC) that she opened, and on
-- Nov 11 an email to Cy and a text to Ana. One still waiting to go and one that failed don't count.
insert into public.campaigns (company_id, name, subject, body, status) values (:'co', 'Fall', 'Fall', 'Book your fall cleanup', 'sent') returning id as fall \gset
insert into public.campaign_recipients (company_id, campaign_id, client_id, email, status, sent_at, opened_at) values
  (:'co', :'fall', :'ana', 'ana@example.test', 'sent', '2026-11-10 23:30 America/Los_Angeles', '2026-11-11 07:00 America/Los_Angeles'),
  (:'co', :'fall', :'cy', 'cy@example.test', 'sent', '2026-11-11 09:00 America/Los_Angeles', null),
  (:'co', :'fall', :'ben', 'ben@example.test', 'pending', null, null),
  (:'co', :'fall', :'ben', 'ben.bay@example.test', 'failed', '2026-11-11 09:00 America/Los_Angeles', null);
insert into public.campaign_recipients (company_id, campaign_id, client_id, phone, channel, status, sent_at) values
  (:'co', :'fall', :'ana', '+13105550100', 'sms', 'sent', '2026-11-11 09:05 America/Los_Angeles');

-- An automated campaign's email on Nov 12, and work booked after a click, paid Nov 12: $300 before tax.
insert into public.campaigns (company_id, name, subject, body, kind, status, template_key) values (:'co', 'Close pending quotes', 'Your quote', 'Any questions?', 'automated', 'automated', 'quote_followup') returning id as auto \gset
insert into public.campaign_recipients (company_id, campaign_id, client_id, email, status, sent_at) values (:'co', :'auto', :'cy', 'cy@example.test', 'sent', '2026-11-12 08:00 America/Los_Angeles') returning id as cy_auto \gset
insert into public.campaign_bookings (company_id, campaign_id, recipient_id, client_id, kind, record_id, chain_id, amount, booked_at) values
  (:'co', :'auto', :'cy_auto', :'cy', 'invoice', gen_random_uuid(), gen_random_uuid(), 300, '2026-11-12 15:00 America/Los_Angeles'),
  (:'co', :'auto', :'cy_auto', :'cy', 'request', gen_random_uuid(), gen_random_uuid(), null, '2026-11-12 10:00 America/Los_Angeles');

-- Review asks: an email Nov 11 that was opened, a link copied by hand and opened Nov 12 (asked when it
-- was opened), a copied link never opened (never asked) and an email that failed.
insert into public.review_requests (company_id, client_id, channel, sent_at, clicked_at, status) values
  (:'co', :'ana', 'email', '2026-11-11 10:00 America/Los_Angeles', '2026-11-11 12:00 America/Los_Angeles', 'clicked'),
  (:'co', :'cy', 'link', '2026-11-01 10:00 America/Los_Angeles', '2026-11-12 11:00 America/Los_Angeles', 'clicked'),
  (:'co', :'ben', 'link', '2026-11-11 10:00 America/Los_Angeles', null, 'sent'),
  (:'co', :'ben', 'email', '2026-11-11 10:00 America/Los_Angeles', null, 'failed');

-- Referrals: Ana sent Ben on Nov 11 and he became work; Cy on Nov 12; Ana "referring" herself doesn't count.
insert into public.referrals (company_id, referrer_client_id, referred_client_id, referred_name, status, created_at) values
  (:'co', :'ana', :'ben', 'Ben Bay', 'won', '2026-11-11 13:00 America/Los_Angeles'),
  (:'co', :'ana', null, 'Dee Dune', 'new', '2026-11-12 13:00 America/Los_Angeles');
insert into public.referrals (company_id, referrer_client_id, referred_client_id, referred_name, status, reward_status, no_reward_reason, created_at) values
  (:'co', :'ana', :'ana', 'Ana Reef', 'new', 'none', 'self', '2026-11-12 13:00 America/Los_Angeles');

begin;
set local role authenticated;
select mbd.as_user(:'tess');
-- Ben's $500 invoice with $40 tax, paid in two parts, the last at 10pm on Nov 12; another of his still owed.
insert into public.invoices (company_id, client_id, issued_on, due_on, tax_rate) values (:'co', :'ben', '2026-11-11', '2026-12-11', 0.08) returning id as bens \gset
insert into public.invoices (company_id, client_id, issued_on, due_on) values (:'co', :'ben', '2026-11-11', '2026-12-11') returning id as owed \gset
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price, taxable) values (:'co', :'bens', 'Cleanup', 1, 500, true), (:'co', :'owed', 'Mowing', 1, 80, false);
update public.invoices set status = 'sent' where id in (:'bens', :'owed');
insert into public.payments (company_id, client_id, invoice_id, amount, method, received_at) values
  (:'co', :'ben', :'bens', 240, 'check', '2026-11-11 12:00 America/Los_Angeles'),
  (:'co', :'ben', :'bens', 300, 'check', '2026-11-12 22:00 America/Los_Angeles');
commit;

select mbd.check((select status = 'paid' and total = 540 and tax_amount = 40 from public.invoices where id = :'bens'), 'Ben''s invoice is paid in full, $540 with $40 tax');

begin;
set local role authenticated;
select mbd.as_user(:'pat');
select public.create_company('Kauri Gardens', 'lawn_exterior', 'Pacific/Auckland') as other \gset
insert into public.clients (company_id, display_name) values (:'other', 'Kiri Fern') returning id as kiri \gset
commit;
insert into public.review_requests (company_id, client_id, channel, sent_at) values (:'other', :'kiri', 'email', '2026-11-11 12:00 Pacific/Auckland');

-- ===== The owner ================================================================================
begin;
set local role authenticated;
select mbd.as_user(:'tess');
select mbd.check(mbd.days(:'co', '2026-11-01', '2026-11-13') = '{"11-10 1 1 0 0 0 0 0 0 0.00 0.00","11-11 1 0 0 1 1 1 1 1 0.00 0.00","11-12 1 0 1 0 1 1 1 0 300.00 500.00"}',
  'each day''s emails, opens, automated emails, texts, review asks and opens, referrals and those won, and the money; a waiting or failed send, an ask never made or that failed, and a self-referral don''t count');
select mbd.check(mbd.days(:'co', '2026-11-10', '2026-11-10') = '{"11-10 1 1 0 0 0 0 0 0 0.00 0.00"}',
  'an email at 11:30pm is that day''s in the company''s zone, though UTC is already on the next');
select mbd.check(mbd.days(:'co', '2026-11-12', '2026-11-12') = '{"11-12 1 0 1 0 1 1 1 0 300.00 500.00"}',
  'a copied link is asked when it''s opened; a referred client''s invoice counts before tax on the day of its last payment, though that''s Nov 13 in UTC; a booked request is no money');
select mbd.check(mbd.days(:'co', '2026-11-13', '2026-11-30') = '{}', 'days with nothing aren''t listed');
select mbd.check(mbd.days(:'other', '2026-11-01', '2026-11-30') = '{}', 'and nothing of another business''s');
select mbd.expect_error(format('select * from public.marketing_by_day(%L, %L, %L)', :'co', '2024-01-01', '2026-11-12'),
  'more days than the API hands over in one request are refused, rather than cut short');
commit;

-- ===== Everyone else ============================================================================
begin;
set local role authenticated;
select mbd.as_user(:'mia');
select mbd.check(mbd.days(:'co', '2026-11-01', '2026-11-13') = '{"11-10 1 1 0 0 0 0 0 0 0.00 0.00","11-11 1 0 0 1 1 1 1 1 0.00 0.00","11-12 1 0 1 0 1 1 1 0 0.00 0.00"}',
  'someone with the marketing area but not invoices sees what was sent, asked and referred, and no money');
select mbd.as_user(:'otto');
select mbd.check(mbd.days(:'co', '2026-11-01', '2026-11-13') = '{}', 'an operations manager without the marketing area gets nothing');
select mbd.as_user(:'pat');
select mbd.check(mbd.days(:'co', '2026-11-01', '2026-11-13') = '{}', 'another business gets nothing of Tidewater''s');
select mbd.check(mbd.days(:'other', '2026-11-01', '2026-11-30') = '{"11-11 0 0 0 0 1 0 0 0 0.00 0.00"}', 'and its own, by its own calendar');
commit;

select mbd.check(not has_function_privilege('anon', 'public.marketing_by_day(uuid, date, date)', 'execute')
  and has_function_privilege('authenticated', 'public.marketing_by_day(uuid, date, date)', 'execute')
  and not (select prosecdef from pg_proc where oid = 'public.marketing_by_day(uuid, date, date)'::regprocedure),
  'it''s for signed-in people only, and runs with the caller''s own access');
