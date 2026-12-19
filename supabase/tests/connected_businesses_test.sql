-- Database tests for connected businesses (20261219000000_connected_businesses.sql and the three after
-- it): nobody signed in, and no sub, reads the tables or runs the functions, only the server; a
-- connection's address is only an origin; taking on a referral makes a request from only what was
-- sent, once, and only for the company it was sent to, never adding an address to a client we have; busy times are only when, for the company
-- asked, in a window of at most 190 days; a browser can't link a sub to a connection, nor link one to
-- another company's; an offer goes out as it changes, with the town before it's taken and the address
-- after; an answer from the sub's Crewtavo counts only for this company's offer, out now at that
-- round, to the sub linked to that very connection; and an offer's older state never replaces a newer.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tcon;
grant usage on schema tcon to anon, authenticated, service_role;
create function tcon.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
-- The error a statement stops with, as "SQLSTATE: message", or 'none'.
create function tcon.error_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate || ': ' || sqlerrm;
end $$;
grant execute on all functions in schema tcon to anon, authenticated, service_role;

\set owner 'c0c00000-0000-4000-8000-000000000001'
\set office 'c0c00000-0000-4000-8000-000000000002'
\set other 'c0c00000-0000-4000-8000-000000000004'
\set sub 'c0c00000-0000-4000-8000-0000000000a1'
\set sub2 'c0c00000-0000-4000-8000-0000000000a2'
\set conn 'c0c00000-0000-4000-8000-0000000000b1'
\set conn2 'c0c00000-0000-4000-8000-0000000000b2'
\set oconn 'c0c00000-0000-4000-8000-0000000000b3'
\set peer 'c0c00000-0000-4000-8000-0000000000e1'

insert into auth.users (id, email, raw_user_meta_data) values
  (:'owner', 'owner@acme.test', '{"full_name": "Ann Owner"}'),
  (:'office', 'office@acme.test', '{"full_name": "Oli Office"}'),
  (:'other', 'owner@other.test', '{"full_name": "Ola Other"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', :'owner', 'role', 'authenticated')::text, true);
select public.create_company('Acme Paving', 'paving', 'America/New_York') as co \gset
select set_config('request.jwt.claims', jsonb_build_object('sub', :'other', 'role', 'authenticated')::text, true);
select public.create_company('Other Co', 'general', 'America/Chicago') as oco \gset
commit;
insert into public.memberships (company_id, user_id, role) values (:'co', :'office', 'office');
insert into public.subcontractors (id, company_id, name) values (:'sub', :'co', 'Precision Striping'), (:'sub2', :'co', 'Second Sub');

-- Two connections of Acme's and one of Other Co's, as the server makes them.
insert into public.connections (id, company_id, status, peer_url, peer_id, peer_company, peer_name, secret_sealed, allow, peer_allows, active_at) values
  (:'conn', :'co', 'active', 'https://striping.example.com', :'peer', gen_random_uuid(), 'Precision Striping', 'v1.sealed', '{referrals,calendar,messages}', '{referrals,calendar,work,messages}', now()),
  (:'conn2', :'co', 'active', 'https://elsewhere.example.com', gen_random_uuid(), gen_random_uuid(), 'Elsewhere', 'v1.sealed', '{referrals}', '{work}', now()),
  (:'oconn', :'oco', 'active', 'https://striping.example.com', gen_random_uuid(), gen_random_uuid(), 'Precision Striping', 'v1.sealed', '{referrals}', '{work}', now());

insert into public.clients (company_id, display_name, email) values (:'co', 'Ann Smith', 'ann@smith.test') returning id as client \gset
insert into public.properties (company_id, client_id, line1, city, region, postal_code) values (:'co', :'client', '12 Oak St', 'Dover', 'DE', '19901') returning id as prop \gset
insert into public.jobs (company_id, client_id, property_id, title) values (:'co', :'client', :'prop', 'Lot striping') returning id as job \gset
insert into public.job_line_items (company_id, job_id, name, quantity, unit, unit_price, sort) values (:'co', :'job', 'Line striping', 1, 'ea', 900, 1);
select private.company_today(:'co') as today \gset
insert into public.visits (company_id, job_id, property_id, title, scheduled_on, starts_at, ends_at) values
  (:'co', :'job', :'prop', 'Stripe the lot', :'today'::date + 3, ((:'today'::date + 3) + time '08:00') at time zone 'America/New_York', ((:'today'::date + 3) + time '12:00') at time zone 'America/New_York')
  returning id as visit \gset
insert into public.visits (company_id, job_id, property_id, title, scheduled_on) values (:'co', :'job', :'prop', 'Touch up', :'today'::date + 4);
insert into public.clients (company_id, display_name) values (:'oco', 'Not Acme''s') returning id as oclient \gset
insert into public.jobs (company_id, client_id, title) values (:'oco', :'oclient', 'Other job') returning id as ojob \gset
insert into public.visits (company_id, job_id, title, scheduled_on) values (:'oco', :'ojob', 'Other visit', :'today'::date + 3);

-- ---------------------------------------------------------------------------------------------
-- Only the server
-- ---------------------------------------------------------------------------------------------

do $$
declare
  r text; t text; f text; e text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    foreach t in array array['connections', 'connection_outbox', 'connection_received', 'connection_referrals', 'connection_messages', 'connection_offers'] loop
      perform tcon.check(not has_table_privilege(r, 'public.' || t, 'select') and not has_table_privilege(r, 'public.' || t, 'insert')
        and not has_table_privilege(r, 'public.' || t, 'update') and not has_table_privilege(r, 'public.' || t, 'delete'),
        format('%s can''t read or change %s', r, t));
    end loop;
    foreach f in array array['public.claim_connection_outbox(integer)', 'public.tell_connection_people(uuid, text, text, text, text)',
      'public.connection_take_referral(uuid, uuid, uuid)', 'public.connection_referral_matches(uuid)', 'public.connection_busy_times(uuid, date, date)',
      'public.connection_offer_state(uuid, uuid, uuid)', 'public.connection_answer_offer(uuid, uuid, uuid, integer, boolean, text)',
      'public.connection_offer_done(uuid, uuid, uuid)', 'public.connection_offer_keep(uuid, uuid, uuid, timestamptz, text, jsonb)',
      'private.connection_people(uuid, text)', 'private.sub_offer_answer(uuid, boolean, text, uuid)', 'private.connection_offer_queue(uuid)'] loop
      perform tcon.check(not has_function_privilege(r, f, 'execute'), format('%s can''t run %s', r, f));
    end loop;
  end loop;
  foreach f in array array['public.claim_connection_outbox(integer)', 'public.connection_take_referral(uuid, uuid, uuid)',
    'public.connection_answer_offer(uuid, uuid, uuid, integer, boolean, text)', 'public.connection_offer_keep(uuid, uuid, uuid, timestamptz, text, jsonb)'] loop
    perform tcon.check(has_function_privilege('service_role', f, 'execute'), format('the server runs %s', f));
  end loop;
  -- Every function the feature added runs with an empty search_path.
  for f, e in
    select p.oid::regprocedure::text, coalesce(array_to_string(p.proconfig, ','), '')
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prosecdef
      and (p.proname like 'connection%' or p.proname like '%connection%' or p.proname = 'sub_offer_answer')
  loop
    perform tcon.check(e like '%search_path=""%', format('%s runs with an empty search_path', f));
  end loop;
end $$;

-- Signed in through the browser, even an owner sees nothing and runs nothing.
begin;
set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', :'owner', 'role', 'authenticated')::text, true);
select tcon.check(tcon.error_of('select count(*) from public.connections') like '42501:%', 'an owner can''t read connections from the browser');
select tcon.check(tcon.error_of(format('select public.connection_take_referral(%L, gen_random_uuid(), %L)', :'co', :'owner')) like '42501:%', 'nor take a referral from the browser');
select tcon.check(tcon.error_of(format('select * from public.connection_busy_times(%L, current_date, current_date + 1)', :'oco')) like '42501:%', 'nor read a company''s busy times');
rollback;

-- ---------------------------------------------------------------------------------------------
-- A connection's address and permissions
-- ---------------------------------------------------------------------------------------------

select tcon.check(tcon.error_of(format($q$insert into public.connections (company_id, status, peer_url, secret_sealed) values (%L, 'pairing', %L, 'v1.x')$q$, :'co', u)) like '23514:%',
  'a connection''s address is only an origin: ' || u)
from unnest(array['https://a.example.com/path', 'https://user@a.example.com', 'https://a.example.com?x=1', 'javascript:alert(1)', 'ftp://a.example.com', 'https://a.example.com#x']) u;
select tcon.check(tcon.error_of(format($q$update public.connections set allow = '{referrals,admin}' where id = %L$q$, :'conn')) like '23514:%', 'only the four permissions can be given');
select tcon.check(tcon.error_of(format($q$update public.connections set status = 'ended' where id = %L$q$, :'conn')) like '23514:%', 'an ended connection says when');
select tcon.check(tcon.error_of(format($q$insert into public.connections (company_id, status, peer_url, peer_id, peer_company, peer_name, secret_sealed)
  select company_id, 'active', peer_url, gen_random_uuid(), peer_company, 'Again', 'v1.x' from public.connections where id = %L$q$, :'conn')) like '23505:%',
  'one live connection at a time between the same two businesses');

-- ---------------------------------------------------------------------------------------------
-- Referrals
-- ---------------------------------------------------------------------------------------------

insert into public.connection_referrals (id, company_id, connection_id, direction, remote_id, client, property, title, note, sent_by_name)
values (gen_random_uuid(), :'co', :'conn', 'received', gen_random_uuid(),
  '{"name": "Cornerstone Church", "email": "Admin@Cornerstone.test", "id": "00000000-0000-4000-8000-000000000000", "company_id": "x"}',
  '{"line1": "301 Grove St", "city": "Rocky Mount", "region": "VA"}', 'Mowing for the church', 'Weekly', 'Dana')
returning id as ref \gset
select tcon.check(tcon.error_of(format($q$insert into public.connection_referrals (company_id, connection_id, direction, remote_id, client, title) values (%L, %L, 'received', gen_random_uuid(), '{}', 'x')$q$, :'co', :'oconn')) like '23503:%',
  'a referral can''t sit on another company''s connection');
select tcon.check(public.connection_take_referral(:'oco', :'ref', :'other') is null, 'another company can''t take on a referral sent to Acme');
select public.connection_take_referral(:'co', :'ref', :'office') as taken \gset
select tcon.check((:'taken'::jsonb ->> 'request_id') is not null, 'Acme takes the referral on');
select tcon.check(c.display_name = 'Cornerstone Church' and c.email = 'admin@cornerstone.test' and c.lead_source = 'Referral from Precision Striping'
    and c.id <> '00000000-0000-4000-8000-000000000000' and c.company_id = :'co',
  'as a new client of Acme''s, from only the fields named, never the id the other side sent')
from public.clients c where c.id = (:'taken'::jsonb ->> 'client_id')::uuid;
select tcon.check(r.source = 'referral' and r.title = 'Mowing for the church' and r.details like '%Sent by Precision Striping (Dana): Weekly%' and r.property_id is not null,
  'and a request saying who sent it, at the address sent')
from public.requests r where r.id = (:'taken'::jsonb ->> 'request_id')::uuid;
select tcon.check(public.connection_take_referral(:'co', :'ref', :'owner') is null, 'it''s taken on once');
select tcon.check(status = 'accepted' and answered_by = :'office', 'and says who took it on') from public.connection_referrals where id = :'ref';
insert into public.connection_referrals (company_id, connection_id, direction, client, title) values (:'co', :'conn', 'sent', '{"name": "Ours"}', 'Ours to send') returning id as sentref \gset
select tcon.check(public.connection_take_referral(:'co', :'sentref', :'owner') is null, 'a referral Acme sent can''t be taken on by Acme');

-- One for a client Acme already has (the same email, written differently), at an address Acme doesn't have for her.
insert into public.connection_referrals (company_id, connection_id, direction, remote_id, client, property, title)
values (:'co', :'conn', 'received', gen_random_uuid(), '{"name": "Someone else", "email": "ANN@Smith.test"}', '{"line1": "9 Made Up Ln", "city": "Nowhere", "region": "VA"}', 'Gutters')
returning id as ref2 \gset
select tcon.check(count(*) = 1 and bool_and(client_id = :'client' and client_name = 'Ann Smith'), 'the screen is told it''s the same email as Ann Smith before anyone takes it on')
from public.connection_referral_matches(:'co') where referral_id = :'ref2';
select tcon.check(count(*) = 0, 'and another company asking isn''t') from public.connection_referral_matches(:'oco');
select public.connection_take_referral(:'co', :'ref2', :'office') as taken2 \gset
select tcon.check((:'taken2'::jsonb ->> 'client_id')::uuid = :'client', 'taken on, the request goes to Ann');
select tcon.check(count(*) = 1, 'and the other side never adds an address to her') from public.properties where client_id = :'client';
select tcon.check(r.property_id is null and r.details like '%Address they sent: 9 Made Up Ln, Nowhere, VA%', 'the address they sent stays in the request''s words')
from public.requests r where r.id = (:'taken2'::jsonb ->> 'request_id')::uuid;
select tcon.check(count(*) = 0, 'a referral taken on isn''t matched any more') from public.connection_referral_matches(:'co') where referral_id = :'ref2';

-- ---------------------------------------------------------------------------------------------
-- Busy times
-- ---------------------------------------------------------------------------------------------

select tcon.check(count(*) = 2 and count(*) filter (where day is not null) = 1 and count(*) filter (where starts_at is not null and ends_at > starts_at) = 1,
  'Acme''s busy times are its own two visits: one timed, one all day')
from public.connection_busy_times(:'co', :'today'::date, :'today'::date + 30);
select tcon.check(count(*) = 1, 'Other Co''s are only its own') from public.connection_busy_times(:'oco', :'today'::date, :'today'::date + 30);
select tcon.check(count(*) = 0, 'and nothing for a window of more than 190 days') from public.connection_busy_times(:'co', :'today'::date - 1, :'today'::date + 190);
select tcon.check(count(*) = 0, 'or one that ends before it starts') from public.connection_busy_times(:'co', :'today'::date + 30, :'today'::date);
select tcon.check(proargnames = array['p_company', 'p_from', 'p_to', 'starts_at', 'ends_at', 'day'], 'busy times say when, and nothing else')
from pg_proc where proname = 'connection_busy_times';

-- ---------------------------------------------------------------------------------------------
-- Offers to a sub on their own Crewtavo
-- ---------------------------------------------------------------------------------------------

begin;
set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', :'owner', 'role', 'authenticated')::text, true);
select tcon.check(tcon.error_of(format('update public.subcontractors set connection_id = %L where id = %L', :'conn', :'sub')) like '42501:%',
  'an owner can''t link a sub to a connection from the browser');
select tcon.check(tcon.error_of(format('insert into public.subcontractors (company_id, name, connection_id) values (%L, %L, %L)', :'co', 'Sneaky', :'conn')) like '42501:%',
  'nor add a sub already linked');
rollback;
select tcon.check(tcon.error_of(format('update public.subcontractors set connection_id = %L where id = %L', :'oconn', :'sub')) like '23503:%',
  'a sub can''t be linked to another company''s connection');
update public.subcontractors set connection_id = :'conn' where id = :'sub';
select tcon.check(tcon.error_of(format('update public.subcontractors set connection_id = %L where id = %L', :'conn', :'sub2')) like '23505:%',
  'one sub to a connection');

insert into public.job_pay (company_id, job_id, subcontractor_id, status, total) values (:'co', :'job', :'sub', 'draft', 900) returning id as pay \gset
insert into public.job_pay_lines (company_id, job_pay_id, description, basis, unit, quantity, rate, amount) values (:'co', :'pay', 'Line striping', 'per_job', 'job', 1, 900, 900);
insert into public.job_pay_visits (company_id, job_pay_id, visit_id) values (:'co', :'pay', :'visit');
select tcon.check(count(*) = 0, 'a draft doesn''t go to the sub''s Crewtavo') from public.connection_outbox where subject_id = :'pay';
update public.job_pay set status = 'offered', offer_round = 1, offered_at = now() where id = :'pay';
select tcon.check(count(*) = 1 and bool_and(connection_id = :'conn' and type = 'offer.update' and status = 'pending'), 'the offer goes to the linked connection once it''s made')
from public.connection_outbox where subject_id = :'pay';
update public.visits set starts_at = starts_at + interval '1 hour', ends_at = ends_at + interval '1 hour' where id = :'visit';
select tcon.check(count(*) = 1 and bool_and(again), 'its visit moving while the update waits makes the same update go again, not a second one')
from public.connection_outbox where subject_id = :'pay';

select public.connection_offer_state(:'co', :'conn', :'pay') as state \gset
select tcon.check(:'state'::jsonb ->> 'status' = 'offered' and :'state'::jsonb ->> 'city' = 'Dover' and not (:'state'::jsonb ? 'address')
    and jsonb_array_length(:'state'::jsonb -> 'scope') = 1,
  'before it''s taken the sub''s Crewtavo gets the town and the scope, not the address');
select tcon.check(not (:'state'::jsonb::text ~* ('ann@smith|Ann Smith|' || :'client')), 'nor the client');
select tcon.check(public.connection_offer_state(:'co', :'conn2', :'pay') ->> 'status' = 'cancelled', 'another connection gets nothing of it');
select tcon.check(public.connection_offer_state(:'oco', :'conn', :'pay') ->> 'status' = 'cancelled', 'nor does another company asking');

select tcon.check(not public.connection_answer_offer(:'co', :'conn2', :'pay', 1, true, null), 'an answer over another connection doesn''t count');
select tcon.check(not public.connection_answer_offer(:'oco', :'conn', :'pay', 1, true, null), 'nor one for another company');
select tcon.check(not public.connection_answer_offer(:'co', :'conn', :'pay', 2, true, null), 'nor one to a round that wasn''t made');
select tcon.check(not public.connection_answer_offer(:'co', :'conn', :'pay', null, true, null), 'nor one with no round');
update public.subcontractors set active = false where id = :'sub';
select tcon.check(not public.connection_answer_offer(:'co', :'conn', :'pay', 1, true, null), 'nor one from a sub who''s been turned off');
select tcon.check(public.connection_offer_state(:'co', :'conn', :'pay') ->> 'status' = 'cancelled', 'and a turned-off sub''s Crewtavo is sent nothing of it');
update public.subcontractors set active = true where id = :'sub';
update public.connections set status = 'ended', ended_at = now(), ended_side = 'us' where id = :'conn';
select tcon.check(not public.connection_answer_offer(:'co', :'conn', :'pay', 1, true, null), 'nor one over an ended connection');
update public.connections set status = 'active', ended_at = null, ended_side = null where id = :'conn';
select tcon.check(status = 'offered', 'none of them changed the offer') from public.job_pay where id = :'pay';
select tcon.check(not public.connection_offer_done(:'co', :'conn', :'pay'), 'work not yet agreed can''t be marked done');

select tcon.check(public.connection_answer_offer(:'co', :'conn', :'pay', 1, true, repeat('x', 900)), 'the sub''s answer to this round over its own connection counts');
select tcon.check(status = 'accepted' and offer_outcome = 'accepted' and answered_by is null, 'the offer is taken, by no one signed in here')
from public.job_pay where id = :'pay';
select tcon.check(not public.connection_answer_offer(:'co', :'conn', :'pay', 1, false, null), 'it''s answered once');
select tcon.check(public.connection_offer_state(:'co', :'conn', :'pay') -> 'address' ->> 'line1' = '12 Oak St', 'once taken, the address goes too');
select tcon.check(public.connection_offer_done(:'co', :'conn', :'pay'), 'agreed work can be marked done');
select tcon.check(public.connection_offer_done(:'co', :'conn', :'pay'), 'twice');
select tcon.check(count(distinct created_at) = 1, 'and the office is told once')
from public.notifications where company_id = :'co' and title = 'Precision Striping says the work on Lot striping is done';
select tcon.check(not public.connection_offer_done(:'co', :'conn2', :'pay'), 'but not over another connection');
select tcon.check(status = 'accepted', 'marking it done changes nothing here') from public.job_pay where id = :'pay';

-- ---------------------------------------------------------------------------------------------
-- The sub's side: offers kept from the businesses they sub for
-- ---------------------------------------------------------------------------------------------

select gen_random_uuid() as rpay \gset
select tcon.check(kept and was_status is null, 'a new offer is kept')
from public.connection_offer_keep(:'co', :'conn', :'rpay', now(), 'offered', '{"round": 1, "city": "Dover"}');
select tcon.check(not kept and was_status = 'offered', 'an older state arriving late changes nothing')
from public.connection_offer_keep(:'co', :'conn', :'rpay', now() - interval '1 minute', 'withdrawn', '{"round": 1}');
select tcon.check(kept and was_status = 'offered', 'a newer one replaces it')
from public.connection_offer_keep(:'co', :'conn', :'rpay', now() + interval '1 second', 'accepted', '{"round": 1, "city": "Dover"}');
select tcon.check(not kept, 'a cancelled offer we never had isn''t kept')
from public.connection_offer_keep(:'co', :'conn', gen_random_uuid(), now(), 'cancelled', '{}');
select tcon.check(tcon.error_of(format($q$select * from public.connection_offer_keep(%L, %L, gen_random_uuid(), now(), 'offered', '{}')$q$, :'co', :'oconn')) like '23503:%',
  'an offer can''t be kept on another company''s connection');
select tcon.check(tcon.error_of(format($q$select * from public.connection_offer_keep(%L, %L, gen_random_uuid(), now(), 'offered', jsonb_build_object('x', repeat('y', 70000)))$q$, :'co', :'conn')) like '23514:%',
  'nor one too big to keep');

-- ---------------------------------------------------------------------------------------------
-- Ending a connection
-- ---------------------------------------------------------------------------------------------

delete from public.connections where id = :'conn2';
select tcon.check(count(*) = 0, 'deleting a company''s connection takes its referrals, messages and offers with it')
from public.connection_referrals where connection_id = :'conn2';
select tcon.check(connection_id = :'conn', 'and leaves other links alone') from public.subcontractors where id = :'sub';
