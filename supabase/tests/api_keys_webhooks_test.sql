-- Database tests for API keys and webhooks (20261211120000_api_keys_and_webhooks.sql): nobody signed
-- in reads the tables or runs the functions; the API's creates keep to the key's company and make the
-- app's own checks; events are queued only for endpoints that are on and want them; deliveries are
-- claimed five at a time for each endpoint, tried again with backoff, and an endpoint that keeps
-- failing (or answers 410) is turned off, with its owners and admins told.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tapi;
grant usage on schema tapi to anon, authenticated, service_role;
create function tapi.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
-- The error a statement stops with, as "SQLSTATE: message", or 'none'.
create function tapi.error_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'none';
exception when others then
  return sqlstate || ': ' || sqlerrm;
end $$;
-- How many of p_runs runs claim a delivery whose tries are never recorded: before each, its claim
-- has run out with nothing kept, and it's first in line again.
create function tapi.unrecorded_claims(p_company uuid, p_delivery uuid, p_runs integer) returns integer language plpgsql as $$
declare v_claims integer := 0;
begin
  for i in 1..p_runs loop
    update public.webhook_deliveries set locked_until = now() - interval '1 second', run_after = now() - interval '1 day' where id = p_delivery and status = 'pending';
    v_claims := v_claims + (select count(*) from public.claim_webhook_deliveries(50, p_company) c where c.id = p_delivery);
  end loop;
  return v_claims;
end $$;
grant execute on all functions in schema tapi to anon, authenticated, service_role;

insert into auth.users (id, email) values
  ('ba910000-0000-0000-0000-000000000001', 'owner@api.test'),
  ('ba910000-0000-0000-0000-000000000002', 'admin@api.test'),
  ('ba910000-0000-0000-0000-000000000003', 'office@api.test'),
  ('ba910000-0000-0000-0000-000000000004', 'other@api.test');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "ba910000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Api Gardens', 'general') as co \gset
-- Admin access is given through the server (the admin_grants migration).
reset role;
insert into public.memberships (company_id, user_id, role) values
  (:'co', 'ba910000-0000-0000-0000-000000000002', 'admin'),
  (:'co', 'ba910000-0000-0000-0000-000000000003', 'office');
set local role authenticated;
insert into public.clients (company_id, display_name) values (:'co', 'Made in the app') returning id as app_client \gset
select set_config('request.jwt.claims', '{"sub": "ba910000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
select public.create_company('Other Co', 'general') as other \gset
insert into public.clients (company_id, display_name) values (:'other', 'Not yours') returning id as other_client \gset
insert into public.properties (company_id, client_id, line1) values (:'other', :'other_client', '9 Elsewhere') returning id as other_property \gset

-- Nobody signed in reads the tables, or runs what the server runs.
select set_config('request.jwt.claims', '{"sub": "ba910000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select tapi.check(tapi.error_of('select * from public.api_keys') like '42501:%', 'an owner can''t read API keys in the database (the server shows them)');
select tapi.check(tapi.error_of('select * from public.webhook_endpoints') like '42501:%', 'nor webhook endpoints, whose secrets are there');
select tapi.check(tapi.error_of('select * from public.webhook_deliveries') like '42501:%', 'nor the delivery log');
select tapi.check(tapi.error_of('select * from public.webhook_events') like '42501:%', 'nor the events');
select tapi.check(tapi.error_of(format('select public.api_create_client(%L, %L)', :'co', '{"name": "X"}')) like '42501:%', 'an owner can''t run the API''s creates');
select tapi.check(tapi.error_of('select public.claim_webhook_deliveries(10)') like '42501:%', 'nor claim deliveries');
select tapi.check(tapi.error_of(format('select public.webhook_delivery_result(%L, true, 200, null, null, 1)', gen_random_uuid())) like '42501:%', 'nor record what one got back');
reset role;

set local role service_role;
select set_config('request.jwt.claims', '{"role": "service_role"}', true);

-- Keys: their access is one of the levels, over the API's areas only.
select tapi.check(tapi.error_of(format($$insert into public.api_keys (company_id, name, prefix, key_hash, level) values (%L, 'Zapier', 'ctk_ab12cd', repeat('a', 64), 'owner')$$, :'co')) like '23514:%', 'a key''s level is read, areas or full');
select tapi.check(tapi.error_of(format($$insert into public.api_keys (company_id, name, prefix, key_hash, level, areas) values (%L, 'Zapier', 'ctk_ab12cd', repeat('a', 64), 'areas', '{pay}')$$, :'co')) like '23514:%', 'and its areas are the API''s (not pay)');
select tapi.check(tapi.error_of(format($$insert into public.api_keys (company_id, name, prefix, key_hash) values (%L, 'Zapier', 'ctk_ab12cd', 'not-a-hash')$$, :'co')) like '23514:%', 'only a SHA-256 is kept, never the key');
select tapi.check(tapi.error_of(format($$insert into public.api_keys (company_id, name, prefix, key_hash, level, areas) values (%L, 'Zapier', 'ctk_ab12cd', repeat('b', 64), 'areas', '{clients,records}')$$, :'co')) = 'none', 'a key for chosen areas is kept');
select tapi.check(tapi.error_of(format($$insert into public.api_keys (company_id, name, prefix, key_hash) values (%L, 'Twice', 'ctk_ab12cd', repeat('b', 64))$$, :'co')) like '23505:%', 'no two keys share a hash');

-- Endpoints: only the events there are.
select tapi.check(tapi.error_of(format($$insert into public.webhook_endpoints (company_id, url, events, secret) values (%L, 'https://hooks.example.com/a', '{client.deleted}', 'v1.x')$$, :'co')) like '23514:%', 'an endpoint takes only the events there are');
select tapi.check(tapi.error_of(format($$insert into public.webhook_endpoints (company_id, url, events, secret) values (%L, 'ftp://hooks.example.com/a', '{client.created}', 'v1.x')$$, :'co')) like '23514:%', 'and an http or https address');

-- No endpoint, no events.
select (public.api_create_client(:'co', '{"name": "Quiet Client"}') ->> 'id') as quiet \gset
select tapi.check((select count(*) = 0 from public.webhook_events where company_id = :'co'), 'a business without endpoints queues no events');

insert into public.webhook_endpoints (company_id, url, events, secret)
values (:'co', 'https://hooks.example.com/all', '{client.created,request.created,quote.sent,quote.approved,job.created,visit.completed,invoice.sent,invoice.paid,payment.received,payment.refunded}', 'v1.x')
returning id as everything \gset
insert into public.webhook_endpoints (company_id, url, events, secret)
values (:'co', 'https://hooks.example.com/clients', '{client.created}', 'v1.x')
returning id as clients_only \gset
insert into public.webhook_endpoints (company_id, url, events, secret, enabled)
values (:'co', 'https://hooks.example.com/off', '{client.created,job.created}', 'v1.x', false)
returning id as off \gset

-- Clients.
select public.api_create_client(:'co', '{"name": " Ann Api ", "email": "ANN@Example.test", "tags": ["vip", " "], "property": {"line1": "1 Main St", "city": "Town"}}') as made \gset
select (:'made'::jsonb ->> 'id') as ann \gset
select tapi.check((:'made'::jsonb ->> 'created')::boolean, 'a client is added');
select tapi.check((select display_name = 'Ann Api' and email = 'ann@example.test' and tags = '{vip}' and status = 'lead' from public.clients where id = :'ann'), 'trimmed, email in lowercase, blank tags left out, a lead until there''s work');
select tapi.check((select count(*) = 1 from public.properties where client_id = :'ann' and line1 = '1 Main St' and company_id = :'co'), 'with the property it came with');
select tapi.check((select count(*) = 2 from public.webhook_deliveries d join public.webhook_events ev on ev.id = d.event_id where ev.object_id = :'ann' and ev.type = 'client.created'), 'client.created goes to the two endpoints that are on and want it');
select tapi.check((select count(*) = 0 from public.webhook_deliveries where endpoint_id = :'off'), 'never to one that''s off');
select tapi.check((select count(*) = 0 from public.webhook_events where company_id = :'co' and object_id = :'app_client'), 'a client added before the endpoints made no event');

-- The same id again is the same client (a retry), and another company's id is refused.
select public.api_create_client(:'co', jsonb_build_object('id', 'ca000000-0000-0000-0000-000000000001', 'name', 'Retry')) as first \gset
select public.api_create_client(:'co', jsonb_build_object('id', 'ca000000-0000-0000-0000-000000000001', 'name', 'Retry again')) as second \gset
select tapi.check((:'first'::jsonb ->> 'created')::boolean and not (:'second'::jsonb ->> 'created')::boolean, 'sent twice with the caller''s id, it''s added once');
select tapi.check((select display_name = 'Retry' from public.clients where id = 'ca000000-0000-0000-0000-000000000001'), 'and the second leaves the first as it was');
select tapi.check(tapi.error_of(format('select public.api_create_client(%L, %L)', :'co', jsonb_build_object('id', :'other_client', 'name', 'Taken'))) like '23505:%', 'an id another business has is refused, without saying whose');

-- Requests.
select (public.api_create_request(:'co', jsonb_build_object('client_id', :'ann', 'title', 'Mow please', 'details', 'Front and back')) ->> 'id') as req \gset
select tapi.check((select source = 'api' and status = 'new' and number is not null from public.requests where id = :'req'), 'a request from the API says so, and gets its number');
select tapi.check((select r.property_id = p.id from public.requests r join public.properties p on p.client_id = r.client_id where r.id = :'req'), 'at the client''s only property when none is named');
insert into public.clients (company_id, display_name) values (:'co', 'Two Places') returning id as two_places \gset
insert into public.properties (company_id, client_id, line1) values (:'co', :'two_places', '3 First St'), (:'co', :'two_places', '4 Second St');
select (public.api_create_request(:'co', jsonb_build_object('client_id', :'two_places', 'title', 'Which one?')) ->> 'id') as two_req \gset
select tapi.check((select property_id is null from public.requests where id = :'two_req'), 'but at none for a client with several, rather than a guess');
select (public.api_create_request(:'co', '{"client": {"name": "Walk In", "property": {"line1": "2 Oak Ave"}}, "title": "Hedge trim"}') ->> 'id') as walkin_req \gset
select tapi.check((select c.display_name = 'Walk In' and r.property_id is not null from public.requests r join public.clients c on c.id = r.client_id where r.id = :'walkin_req'), 'a request can add its client, and it''s at their property');
select tapi.check(tapi.error_of(format('select public.api_create_request(%L, %L)', :'co', jsonb_build_object('client_id', :'other_client', 'title', 'Nope'))) like 'P0002:%', 'another business''s client is not found');
select tapi.check(tapi.error_of(format('select public.api_create_request(%L, %L)', :'co', jsonb_build_object('client_id', :'ann', 'property_id', :'other_property', 'title', 'Nope'))) like 'P0002:%', 'nor another client''s property');
select tapi.check(tapi.error_of(format('select public.api_create_request(%L, %L)', :'co', '{"title": "Nobody"}')) like '22023:%', 'a request needs a client');

-- Quotes: a draft with the company's tax and validity, totals from its lines (an optional line isn't counted).
update public.companies set settings = settings || '{"default_tax_rate": 0.05, "quote_valid_days": 14}' where id = :'co';
select (public.api_create_quote(:'co', jsonb_build_object('client_id', :'ann', 'request_id', :'req', 'title', 'Mowing',
  'line_items', '[{"name": "Mow", "unit_price": 40, "quantity": 2}, {"name": "Edge", "unit_price": 10, "optional": true, "taxable": false}]'::jsonb)) ->> 'id') as quote \gset
select tapi.check((select status = 'draft' and subtotal = 80 and tax_rate = 0.05 and total = 84 and valid_until = private.company_today(:'co') + 14 from public.quotes where id = :'quote'),
  'a quote is a draft, with the business''s sales tax and valid-for days, and totals from its lines');
select tapi.check((select array_agg(name order by sort) = '{Mow,Edge}' and bool_and(selected = not optional) from public.quote_line_items where quote_id = :'quote'), 'its lines in order, an optional one not chosen');
select tapi.check((select q.property_id = r.property_id from public.quotes q join public.requests r on r.id = q.request_id where q.id = :'quote'), 'at its request''s property');
update public.requests set property_id = (select id from public.properties where client_id = :'two_places' and line1 = '4 Second St') where id = :'two_req';
select (public.api_create_quote(:'co', jsonb_build_object('client_id', :'two_places', 'request_id', :'two_req', 'title', 'Second place', 'line_items', '[{"name": "Look", "unit_price": 0}]'::jsonb)) ->> 'id') as two_quote \gset
select tapi.check((select p.line1 = '4 Second St' from public.quotes q join public.properties p on p.id = q.property_id where q.id = :'two_quote'), 'the request''s property, of a client with several');
select tapi.check(tapi.error_of(format('select public.api_create_quote(%L, %L)', :'co', jsonb_build_object('client_id', :'ann', 'request_id', :'walkin_req', 'title', 'Wrong'))) like 'P0002:%', 'a request of another client isn''t this quote''s');
select tapi.check((select count(*) = 0 from public.webhook_events where object_id = :'quote'), 'a draft quote is no event');
update public.quotes set status = 'sent', sent_at = now() where id = :'quote';
update public.quotes set status = 'changes_requested' where id = :'quote';
update public.quotes set status = 'sent' where id = :'quote';
select tapi.check((select count(*) = 2 from public.webhook_events where object_id = :'quote' and type = 'quote.sent'), 'quote.sent each time it''s sent');
update public.quotes set status = 'approved', approved_at = now() where id = :'quote';
update public.quotes set status = 'converted', converted_at = now() where id = :'quote';
select tapi.check((select count(*) = 1 from public.webhook_events where object_id = :'quote' and type = 'quote.approved'), 'quote.approved once, not again when it becomes a job');
insert into public.quotes (company_id, title, is_template) values (:'co', 'A template', true) returning id as template \gset
select tapi.check((select count(*) = 0 from public.webhook_events where object_id = :'template'), 'a template is never an event');

-- Jobs: at the client's only property, and a lead becomes active.
select (public.api_create_job(:'co', jsonb_build_object('client_id', :'ann', 'title', 'Mowing job', 'line_items', '[{"name": "Mow", "unit_price": 40}]'::jsonb)) ->> 'id') as job \gset
select tapi.check((select j.kind = 'one_off' and j.status = 'active' and j.property_id is not null and j.number is not null from public.jobs j where j.id = :'job'), 'a one-off job, at the client''s only property');
select tapi.check((select status = 'active' from public.clients where id = :'ann'), 'and its client is active now');
select tapi.check((select count(*) = 1 from public.job_line_items where job_id = :'job' and unit_price = 40), 'with its lines');
select tapi.check((select count(*) = 1 from public.webhook_events where object_id = :'job' and type = 'job.created'), 'job.created');

-- Visits: at a time where the business is, or a day, or the waiting list.
update public.companies set timezone = 'America/Chicago' where id = :'co';
select (public.api_create_visit(:'co', jsonb_build_object('job_id', :'job', 'date', '2026-12-20', 'start_time', '09:30', 'duration_min', 45)) ->> 'id') as visit \gset
select tapi.check((select status = 'scheduled' and scheduled_on = '2026-12-20' and starts_at = '2026-12-20 15:30:00+00' and ends_at = '2026-12-20 16:15:00+00' and title = 'Mowing job' from public.visits where id = :'visit'),
  'a visit at 9:30 in the business''s time zone, for 45 minutes, named for its job');
select (public.api_create_visit(:'co', jsonb_build_object('job_id', :'job')) ->> 'id') as waiting \gset
select tapi.check((select status = 'unscheduled' and scheduled_on is null from public.visits where id = :'waiting'), 'without a day it waits to be scheduled');
select tapi.check(tapi.error_of(format('select public.api_create_visit(%L, %L)', :'co', jsonb_build_object('job_id', :'job', 'start_time', '09:00'))) like '22023:%', 'a time needs a day');
select tapi.check(tapi.error_of(format('select public.api_create_visit(%L, %L)', :'other', jsonb_build_object('job_id', :'job', 'date', '2026-12-21'))) like 'P0002:%', 'another business''s key can''t add to this job');
update public.visits set status = 'completed' where id = :'visit';
select tapi.check((select count(*) = 1 from public.webhook_events where object_id = :'visit' and type = 'visit.completed'), 'visit.completed');

-- Invoices: a draft, due by the client's terms, then the company's.
update public.clients set payment_terms_days = 15 where id = :'ann';
select (public.api_create_invoice(:'co', jsonb_build_object('client_id', :'ann', 'job_id', :'job', 'subject', 'December', 'line_items', '[{"name": "Mow", "unit_price": 40, "taxable": false}]'::jsonb)) ->> 'id') as inv \gset
select tapi.check((select status = 'draft' and total = 40 and balance_due = 40 and due_on = issued_on + 15 and issued_on = private.company_today(:'co') from public.invoices where id = :'inv'),
  'an invoice is a draft, due by the client''s own terms');
select tapi.check(tapi.error_of(format('select public.api_create_invoice(%L, %L)', :'co', jsonb_build_object('client_id', :'quiet', 'job_id', :'job'))) like 'P0002:%', 'a job of another client isn''t this invoice''s');
select tapi.check((select count(*) = 0 from public.webhook_events where object_id = :'inv'), 'a draft invoice is no event');

-- Payments: within the balance, one way in, and a draft is sent first.
select tapi.check(tapi.error_of(format('select public.api_create_payment(%L, %L)', :'co', jsonb_build_object('invoice_id', :'inv', 'amount', 50, 'method', 'cash'))) like '22023:%That''s more than the 40.00%', 'no more than the balance');
select tapi.check(tapi.error_of(format('select public.api_create_payment(%L, %L)', :'co', jsonb_build_object('invoice_id', :'inv', 'amount', 0, 'method', 'cash'))) like '22023:%', 'and more than zero');
select public.api_create_payment(:'co', jsonb_build_object('id', 'ca000000-0000-0000-0000-000000000002', 'invoice_id', :'inv', 'amount', 15, 'method', 'check', 'notes', 'Check 1001')) as paid \gset
select public.api_create_payment(:'co', jsonb_build_object('id', 'ca000000-0000-0000-0000-000000000002', 'invoice_id', :'inv', 'amount', 15, 'method', 'check')) as again \gset
select tapi.check(not (:'again'::jsonb ->> 'created')::boolean, 'a payment sent twice with its id is recorded once');
select tapi.check((select status = 'partially_paid' and balance_due = 25 from public.invoices where id = :'inv'), 'a draft invoice is sent, then partly paid');
select tapi.check((select count(*) = 1 from public.webhook_events where object_id = :'inv' and type = 'invoice.sent'), 'invoice.sent as it leaves draft');
select public.api_create_payment(:'co', jsonb_build_object('invoice_id', :'inv', 'amount', 25, 'method', 'ach'));
select tapi.check((select status = 'paid' and balance_due = 0 from public.invoices where id = :'inv'), 'paid in full');
select tapi.check((select count(*) = 1 from public.webhook_events where object_id = :'inv' and type = 'invoice.paid'), 'invoice.paid, though only a trigger set the status');
select tapi.check((select count(*) = 2 from public.webhook_events where company_id = :'co' and type = 'payment.received'), 'payment.received for each payment');
select tapi.check(tapi.error_of(format('select public.api_create_payment(%L, %L)', :'co', jsonb_build_object('invoice_id', :'inv', 'amount', 1, 'method', 'cash'))) like '22023:%Nothing is left%', 'nothing more on a paid invoice');
insert into public.payments (company_id, invoice_id, client_id, amount, method) values (:'co', :'inv', :'ann', -5, 'cash') returning id as refund \gset
select tapi.check((select count(*) = 1 from public.webhook_events where object_id = :'refund' and type = 'payment.refunded'), 'a refund is payment.refunded');
select tapi.check((select count(*) = 0 from public.webhook_deliveries d join public.webhook_events ev on ev.id = d.event_id where d.endpoint_id = :'clients_only' and ev.type <> 'client.created'), 'an endpoint gets only the events it chose');

-- Claiming: five at a time for each endpoint, each claim a try, nothing claimed twice.
create temp table claimed on commit drop as select * from public.claim_webhook_deliveries(50, :'co');
select tapi.check((select max(n) <= 5 from (select count(*) as n from claimed group by endpoint_id) x), 'at most five for each endpoint at once');
select tapi.check((select count(*) >= 2 and bool_and(attempts = 1 and locked_until > now()) from claimed), 'each claimed is locked, and counted as a try');
select tapi.check((select count(*) = 0 from public.claim_webhook_deliveries(50, :'co') c where c.id in (select id from claimed)), 'a claimed delivery isn''t claimed again while it''s being sent');
select tapi.check((select count(*) = 0 from public.claim_webhook_deliveries(50, :'other')), 'another business''s run claims none of these');

-- Results.
select id as ok_delivery, endpoint_id as ok_endpoint from claimed where endpoint_id = :'clients_only' limit 1 \gset
update public.webhook_endpoints set consecutive_failures = 3, failing_since = now() - interval '2 hours' where id = :'clients_only';
select public.webhook_delivery_result(:'ok_delivery', true, 200, 'ok', null, 120);
select tapi.check((select status = 'delivered' and delivered_at is not null and response_status = 200 and response_body = 'ok' and locked_until is null from public.webhook_deliveries where id = :'ok_delivery'), 'a 2xx is delivered, with what came back');
select tapi.check((select consecutive_failures = 0 and failing_since is null and last_success_at is not null from public.webhook_endpoints where id = :'clients_only'), 'and clears the endpoint''s failures');

select id as bad from claimed where endpoint_id = :'everything' limit 1 \gset
select public.webhook_delivery_result(:'bad', false, 500, repeat('x', 1500), 'The server answered 500', 50) as r1 \gset
select tapi.check((select status = 'pending' and response_status = 500 and char_length(response_body) = 1000 and run_after between now() + interval '59 seconds' and now() + interval '61 seconds' from public.webhook_deliveries where id = :'bad'),
  'a failed first try is tried again in a minute, keeping at most 1,000 characters of the answer');
select tapi.check((select consecutive_failures = 1 and failing_since is not null and enabled from public.webhook_endpoints where id = :'everything'), 'the endpoint counts the failure, and stays on');
select tapi.check(private.webhook_backoff(1) = interval '1 minute' and private.webhook_backoff(2) = interval '4 minutes' and private.webhook_backoff(3) = interval '16 minutes'
  and private.webhook_backoff(4) = interval '64 minutes' and private.webhook_backoff(5) = interval '256 minutes' and private.webhook_backoff(6) = interval '12 hours' and private.webhook_backoff(7) = interval '12 hours',
  'tries wait 1, 4, 16 and 64 minutes, about 4 hours, then 12 hours');
update public.webhook_deliveries set attempts = 8 where id = :'bad';
select public.webhook_delivery_result(:'bad', false, null, null, 'Timed out', 10000);
select tapi.check((select status = 'failed' and error = 'Timed out' from public.webhook_deliveries where id = :'bad'), 'after the eighth try it has failed');

-- A day of failures turns the endpoint off, drops what was waiting, and tells the owners and admins.
select id as next_bad from claimed where endpoint_id = :'everything' and id <> :'bad' limit 1 \gset
update public.webhook_endpoints set consecutive_failures = 6, failing_since = now() - interval '25 hours' where id = :'everything';
select public.webhook_delivery_result(:'next_bad', false, 503, null, 'The server answered 503', 30) as off_result \gset
select tapi.check((:'off_result'::jsonb ->> 'turned_off')::boolean and :'off_result'::jsonb ->> 'reason' = 'failing', 'a day of failed tries turns it off');
select tapi.check((select not enabled and disabled_reason = 'failing' and disabled_at is not null from public.webhook_endpoints where id = :'everything'), 'it''s off, and says why');
select tapi.check((select count(*) = 0 from public.webhook_deliveries where endpoint_id = :'everything' and status = 'pending'), 'what was waiting for it is dropped');
select tapi.check((select array_agg(m.role::text order by m.role::text) = '{admin,owner}' from public.notifications n join public.memberships m on m.user_id = n.user_id and m.company_id = n.company_id
  where n.company_id = :'co' and n.kind = 'webhook' and n.body like 'Crewtavo couldn''t deliver to hooks.example.com for a day%'), 'the owner and admin are told, not the office');
select tapi.check((select count(*) = 0 from public.claim_webhook_deliveries(50, :'co') c where c.endpoint_id = :'everything'), 'an endpoint that''s off is claimed no more');

-- 410 Gone turns it off at once.
select (public.api_create_client(:'co', '{"name": "Gone Soon"}') ->> 'id') as gone_client \gset
select d.id as gone_delivery from public.webhook_deliveries d join public.webhook_events ev on ev.id = d.event_id where ev.object_id = :'gone_client' and d.endpoint_id = :'clients_only' \gset
update public.webhook_deliveries set attempts = 1 where id = :'gone_delivery';
select public.webhook_delivery_result(:'gone_delivery', false, 410, 'Gone', 'The server answered 410', 20) as gone_result \gset
select tapi.check(:'gone_result'::jsonb ->> 'reason' = 'gone' and (select not enabled and disabled_reason = 'gone' from public.webhook_endpoints where id = :'clients_only'), '410 Gone turns it off at once');

-- A test or a resend is tried once, and counts toward nothing.
update public.webhook_endpoints set enabled = true, disabled_at = null, disabled_reason = null, consecutive_failures = 0, failing_since = null where id = :'clients_only';
insert into public.webhook_events (company_id, type, object_type, data) values (:'co', 'webhook.test', 'test', '{}') returning id as test_event \gset
insert into public.webhook_deliveries (company_id, endpoint_id, event_id, manual, attempts) values (:'co', :'clients_only', :'test_event', true, 1) returning id as manual \gset
select tapi.check((select count(*) = 0 from public.claim_webhook_deliveries(50, :'co') c where c.id = :'manual'), 'a manual delivery isn''t the task''s to send');
select public.webhook_delivery_result(:'manual', false, 404, 'Not found', 'The server answered 404', 15);
select tapi.check((select status = 'failed' from public.webhook_deliveries where id = :'manual'), 'a test that fails has failed, with no retries');
select tapi.check((select consecutive_failures = 0 and failing_since is null from public.webhook_endpoints where id = :'clients_only'), 'and doesn''t count against the endpoint');

-- A delivery whose tries are never recorded (the result couldn't be saved, or the server stopped
-- mid-send) isn't sent without end: eight tries, then it has failed.
select (public.api_create_client(:'co', '{"name": "Never Recorded"}') ->> 'id') as stuck_client \gset
select d.id as stuck from public.webhook_deliveries d join public.webhook_events ev on ev.id = d.event_id where ev.object_id = :'stuck_client' and d.endpoint_id = :'clients_only' \gset
select tapi.check(tapi.unrecorded_claims(:'co', :'stuck', 12) = 8, 'a delivery whose results are never recorded is tried eight times, not for ever');
select tapi.check((select status = 'failed' and attempts = 8 and locked_until is null and error like 'Given up after 8 tries%' from public.webhook_deliveries where id = :'stuck'),
  'then it has failed, and says why');
select (public.api_create_client(:'co', '{"name": "Eighth Try"}') ->> 'id') as eighth_client \gset
select d.id as eighth from public.webhook_deliveries d join public.webhook_events ev on ev.id = d.event_id where ev.object_id = :'eighth_client' and d.endpoint_id = :'clients_only' \gset
update public.webhook_deliveries set attempts = 7, run_after = now() - interval '1 day' where id = :'eighth';
select tapi.check((select count(*) = 1 and bool_and(attempts = 8) from public.claim_webhook_deliveries(50, :'co') c where c.id = :'eighth'), 'the eighth try is still made');
select tapi.check((select count(*) = 0 from public.claim_webhook_deliveries(50, :'co') c where c.id = :'eighth')
  and (select status = 'pending' from public.webhook_deliveries where id = :'eighth'), 'and while it''s being sent it''s left alone');
select public.webhook_delivery_result(:'eighth', true, 200, 'ok', null, 80);
select tapi.check((select status = 'delivered' from public.webhook_deliveries where id = :'eighth'), 'an eighth try that gets through is delivered');

-- The log keeps 30 days.
insert into public.webhook_events (company_id, type, object_type, created_at) values (:'co', 'client.created', 'client', now() - interval '31 days') returning id as old_event \gset
insert into public.webhook_deliveries (company_id, endpoint_id, event_id, status) values (:'co', :'clients_only', :'old_event', 'delivered');
select tapi.check(public.tidy_webhook_log() = 1, 'events over 30 days old go');
select tapi.check(not exists (select 1 from public.webhook_deliveries d where d.event_id = :'old_event'), 'with their deliveries');
select tapi.check(exists (select 1 from public.webhook_events where id = :'test_event'), 'newer ones stay');
rollback;

\o
\echo 'All API key and webhook tests passed.'
