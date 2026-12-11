-- Database tests for text campaigns (20261211130000_text_campaigns.sql): the office's record of who
-- agreed in writing to marketing texts, who a campaign's text reaches, one text for each number,
-- claiming one channel at a time, and what a text brought back (delivered, replies, opt-outs,
-- clicks, bookings).
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_txc;
grant usage on schema t_txc to authenticated, service_role;
create function t_txc.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_txc.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function t_txc.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on all functions in schema t_txc to authenticated, service_role;

-- Tess owns Tidewater Mowing, Odile is in its office, Enzo estimates. Nico owns another business.
insert into auth.users (id, email, raw_user_meta_data) values
  ('07ec0000-0000-0000-0000-000000000001', 'tess@tidewater-mowing.test', '{"full_name": "Tess Tidewater"}'),
  ('07ec0000-0000-0000-0000-000000000002', 'odile@tidewater-mowing.test', '{"full_name": "Odile Office"}'),
  ('07ec0000-0000-0000-0000-000000000003', 'enzo@tidewater-mowing.test', '{"full_name": "Enzo Estimator"}'),
  ('07ec0000-0000-0000-0000-000000000009', 'nico@north-texts.test', '{"full_name": "Nico North"}');
\set tess '07ec0000-0000-0000-0000-000000000001'
\set odile '07ec0000-0000-0000-0000-000000000002'
\set enzo '07ec0000-0000-0000-0000-000000000003'
\set nico '07ec0000-0000-0000-0000-000000000009'

begin;
set local role authenticated;
select t_txc.as_user(:'nico');
select public.create_company('North Texts Co', 'general') as other \gset
select t_txc.as_user(:'tess');
select public.create_company('Tidewater Mowing', 'landscaping') as co \gset
commit;
begin;
set local role service_role;
insert into public.memberships (company_id, user_id, role) values (:'co', :'odile', 'office'), (:'co', :'enzo', 'estimator');
commit;

\o
\echo 'Written agreement to marketing texts'
\o /dev/null

insert into public.clients (company_id, display_name, phone, email) values (:'co', 'Ada Agreed', '(540) 555-0101', 'ada@example.test') returning id as ada \gset
begin;
set local role authenticated;
select t_txc.as_user(:'odile');
update public.clients set marketing_texts_how = 'signed', marketing_texts_note = 'Spring service agreement', marketing_texts_at = '2020-01-01', marketing_texts_by = :'tess' where id = :'ada';
select t_txc.check((select marketing_texts_at > now() - interval '1 minute' and marketing_texts_by = :'odile'::uuid and marketing_texts_how = 'signed' from public.clients where id = :'ada'),
  'the office records it as itself, now: it can''t backdate it or say someone else did');
commit;
update public.clients set marketing_texts_at = '2026-03-01 12:00+00' where id = :'ada';
begin;
set local role authenticated;
select t_txc.as_user(:'odile');
update public.clients set marketing_texts_note = 'Kept in the office binder' where id = :'ada';
select t_txc.check((select marketing_texts_at = '2026-03-01 12:00+00' and marketing_texts_note = 'Kept in the office binder' from public.clients where id = :'ada'),
  'changing the note keeps when they agreed');
update public.clients set phone = '540.555.0101' where id = :'ada';
select t_txc.check((select marketing_texts_how = 'signed' from public.clients where id = :'ada'), 'the same number written another way keeps it');
commit;
begin;
set local role authenticated;
select t_txc.as_user(:'enzo');
select t_txc.expect_error($$update public.clients set marketing_texts_how = 'email' where display_name = 'Ada Agreed'$$, 'an estimator can''t record it');
commit;

insert into public.clients (company_id, display_name, phone) values (:'co', 'Nate Newnumber', '540-555-0102') returning id as nate \gset
begin;
set local role authenticated;
select t_txc.as_user(:'odile');
update public.clients set marketing_texts_how = 'email' where id = :'nate';
update public.clients set phone = '540-555-0199' where id = :'nate';
select t_txc.check((select marketing_texts_at is null and marketing_texts_how is null and marketing_texts_by is null from public.clients where id = :'nate'),
  'a new number loses it: the agreement was the old number''s');
update public.clients set phone = null, marketing_texts_how = 'text' where id = :'nate';
select t_txc.check((select marketing_texts_how is null from public.clients where id = :'nate'), 'nothing is kept without a number');
update public.clients set phone = '540-555-0102', marketing_texts_how = 'form' where id = :'nate';
select t_txc.check((select marketing_texts_how = 'form' from public.clients where id = :'nate'), 'a number and its agreement can be recorded together');
update public.clients set marketing_texts_how = null where id = :'nate';
select t_txc.check((select marketing_texts_at is null and marketing_texts_note is null from public.clients where id = :'nate'), 'turned off, it''s gone');
commit;
insert into public.clients (company_id, display_name, phone, marketing_texts_at) values (:'co', 'Half Way', '540-555-0103', now()) returning id as half \gset
select t_txc.check((select marketing_texts_at is null from public.clients where id = :'half'), 'a time without how they agreed isn''t kept');

\o
\echo 'Who a campaign''s text reaches'
\o /dev/null

-- A helper: a client of Tidewater's with a number, who agreed (or not).
create function t_txc.client(p_name text, p_phone text, p_agreed boolean default true, p_tags text[] default '{}') returns uuid language sql as $$
  insert into public.clients (company_id, display_name, phone, tags, marketing_texts_how, email)
  select id, p_name, p_phone, p_tags, case when p_agreed then 'signed' end, lower(replace(p_name, ' ', '.')) || '@example.test'
    from public.companies where name = 'Tidewater Mowing'
  returning id
$$;
select t_txc.client('Bo Bermuda', '+1 540 555 0111', true, '{lawn}') as bo \gset
select t_txc.client('Cy Clover', '540-555-0112', false, '{lawn}') as cy \gset
select t_txc.client('Di Dandelion', '540-555-0113', true, '{lawn}') as di \gset
select t_txc.client('Ed Edging', '555-0114', true, '{lawn}') as ed \gset
select t_txc.client('Flo Fescue', '540-555-0115', true, '{lawn}') as flo \gset
select t_txc.client('Gus Gone', '540-555-0116', true, '{lawn}') as gus \gset
select t_txc.client('Hal Hedge', '540-555-0117', true, '{hedges}') as hal \gset
select t_txc.client('Bo Twice', '(540) 555-0111', true, '{lawn}') as bo2 \gset
update public.clients set marketing_opt_out = true where id = :'di';
insert into public.sms_stops (company_id, phone_key, phone) values (:'co', '5405550115', '540-555-0115');
update public.clients set sms_opt_out_at = now() where id = :'gus';
update public.clients set marketing_texts_at = now() - interval '1 day' where id = :'bo2';

begin;
set local role authenticated;
select t_txc.as_user(:'odile');
select t_txc.check((select array_agg(display_name order by display_name) = '{"Bo Bermuda"}' from public.campaign_text_audience(:'co', '{"tags_any": ["lawn"]}')),
  'only those who agreed in writing, with a whole number, still subscribed and not stopped: Cy didn''t agree, Di unsubscribed, Ed''s number is short, Flo texted STOP, Gus''s texts are off');
select t_txc.check((select count(*) = 1 from public.campaign_text_audience(:'co', '{"tags_any": ["lawn"]}') where phone = '+1 540 555 0111'),
  'one text for a number two records share: the newest agreement''s');
select t_txc.check((select array_agg(display_name) = '{"Hal Hedge"}' from public.campaign_text_audience(:'co', '{"tags_any": ["hedges"]}')), 'the audience''s filters still pick who');
select t_txc.check((select count(*) = 8 from public.campaign_audience(:'co', '{}')) and (select count(*) = 6 from public.campaign_audience(:'co', '{"tags_any": ["lawn"]}')),
  'the email audience reads the same filters as before: everyone with an email who hasn''t unsubscribed');
commit;
begin;
set local role authenticated;
select t_txc.as_user(:'nico');
select t_txc.check((select count(*) = 0 from public.campaign_text_audience(:'co', '{}')), 'another business''s owner sees nobody');
commit;
begin;
set local role service_role;
select t_txc.check((select count(*) >= 0 from public.campaign_text_audience(:'co', '{"recurring_ending": true, "cities": ["Leesburg"], "no_visit_days": 90}')),
  'the server''s key can read the text audience with every filter');
commit;

\o
\echo 'One text for each number, one channel claimed at a time'
\o /dev/null

insert into public.campaigns (company_id, name, subject, body, channels, sms_body, status) values (:'co', 'Spring spots', 'Spring', 'Spring spots are open', '{email,sms}', 'Spring mowing spots are open', 'sending') returning id as spring \gset
insert into public.campaign_recipients (company_id, campaign_id, client_id, channel, phone, name) values (:'co', :'spring', :'bo', 'sms', '+1 540 555 0111', 'Bo Bermuda') returning id as bo_text \gset
select t_txc.expect_error(format($$insert into public.campaign_recipients (company_id, campaign_id, client_id, channel, phone, name) values (%L, %L, %L, 'sms', '540.555.0111', 'Bo Twice')$$, :'co', :'spring', :'bo2'),
  'the same number can''t be texted twice by one campaign, however it''s written');
select t_txc.expect_error(format($$insert into public.campaign_recipients (company_id, campaign_id, client_id, channel, phone, email) values (%L, %L, %L, 'sms', '540-555-0117', 'hal@example.test')$$, :'co', :'spring', :'hal'),
  'a text''s row has a number and no email');
select t_txc.expect_error(format($$insert into public.campaign_recipients (company_id, campaign_id, client_id, channel) values (%L, %L, %L, 'email')$$, :'co', :'spring', :'hal'),
  'an email''s row has an email');
insert into public.campaign_recipients (company_id, campaign_id, client_id, email, name) values (:'co', :'spring', :'bo', 'bo.bermuda@example.test', 'Bo Bermuda');
insert into public.campaign_recipients (company_id, campaign_id, client_id, channel, phone, name) values (:'co', :'spring', :'hal', 'sms', '540-555-0117', 'Hal Hedge') returning id as hal_text \gset
begin;
set local role service_role;
select t_txc.check((select array_agg(channel) = '{email}' from public.claim_campaign_recipients(:'spring', 10, 'email')), 'claiming emails takes the email alone');
select t_txc.check((select array_agg(id order by id) = array[:'bo_text'::bigint, :'hal_text'::bigint] from public.claim_campaign_recipients(:'spring', 10, 'sms')), 'claiming texts takes the texts');
select t_txc.check((select count(*) = 0 from public.claim_campaign_recipients(:'spring', 10)), 'and nothing is claimed twice');
commit;
begin;
set local role authenticated;
select t_txc.as_user(:'odile');
select t_txc.expect_error(format($$select public.claim_campaign_recipients(%L, 10, 'sms')$$, :'spring'), 'the browser can''t claim recipients');
commit;

\o
\echo 'What a text brought back'
\o /dev/null

-- Bo's text went three days ago and was delivered; he texted back, then booked. Hal's wasn't
-- delivered. Ivy's went; she texted STOP and nothing else. Jo's failed to send.
select t_txc.client('Ivy Ivy', '540-555-0118') as ivy \gset
select t_txc.client('Jo Jonquil', '540-555-0119') as jo \gset
insert into public.messages (company_id, client_id, channel, direction, body, status, external_id, created_at)
values (:'co', :'bo', 'sms', 'out', 'Tidewater Mowing: Spring mowing spots are open', 'delivered', 'SM-bo', now() - interval '3 days') returning id as bo_msg \gset
insert into public.messages (company_id, client_id, channel, direction, body, status, external_id, recipients, created_at)
values (:'co', :'hal', 'sms', 'out', 'Tidewater Mowing: Spring mowing spots are open', 'failed', 'SM-hal', '[{"to": "540-555-0117", "name": "Hal Hedge", "failed": true, "reason": "That number is a landline, or its carrier can''t be reached (Twilio error 30006)."}]', now() - interval '3 days') returning id as hal_msg \gset
update public.campaign_recipients set status = 'sent', sent_at = now() - interval '3 days', claim_token = null, locked_until = null, message_id = :'bo_msg', links = '{https://ops.example.test/hub/x}', link_token = 'BoLinkToken1' where id = :'bo_text';
update public.campaign_recipients set status = 'sent', sent_at = now() - interval '3 days', claim_token = null, locked_until = null, message_id = :'hal_msg' where id = :'hal_text';
insert into public.campaign_recipients (company_id, campaign_id, client_id, channel, phone, name, status, sent_at) values (:'co', :'spring', :'ivy', 'sms', '540-555-0118', 'Ivy Ivy', 'sent', now() - interval '3 days') returning id as ivy_text \gset
insert into public.campaign_recipients (company_id, campaign_id, client_id, channel, phone, name, status, error) values (:'co', :'spring', :'jo', 'sms', '540-555-0119', 'Jo Jonquil', 'failed', 'Texting isn''t set up.');
insert into public.messages (company_id, client_id, channel, direction, body, status, created_at) values
  (:'co', :'ivy', 'sms', 'in', 'STOP', 'received', now() - interval '2 days'),
  (:'co', :'bo', 'sms', 'in', 'Yes please put me down for Tuesdays', 'received', now() - interval '2 days'),
  (:'co', :'hal', 'sms', 'in', 'An old text from before', 'received', now() - interval '4 days');
insert into public.sms_stops (company_id, phone_key, phone, stopped_at) values (:'co', '5405550118', '540-555-0118', now() - interval '2 days');

begin;
set local role service_role;
select public.track_campaign_text_click('BoLinkToken1', true) as bo_link \gset
select t_txc.check(:'bo_link' = 'https://ops.example.test/hub/x' and (select click_count = 1 and clicked_at is not null from public.campaign_recipients where id = :'bo_text'),
  'a text''s short link goes to its Client Hub and counts the click');
select public.track_campaign_text_click('BoLinkToken1', false) as bo_link \gset
select t_txc.check(:'bo_link' = 'https://ops.example.test/hub/x' and (select click_count = 1 from public.campaign_recipients where id = :'bo_text'),
  'a link preview goes there too, and isn''t counted');
select t_txc.check(public.track_campaign_text_click('NoSuchToken1') is null, 'a token nobody has goes nowhere');
commit;

begin;
set local role authenticated;
select t_txc.as_user(:'odile');
select public.campaign_results(:'co', :'spring') -> 0 as results \gset
select t_txc.check((:'results'::jsonb ->> 'texted')::int = 3 and (:'results'::jsonb ->> 'delivered')::int = 1 and (:'results'::jsonb ->> 'text_failed')::int = 2
  and (:'results'::jsonb ->> 'replies')::int = 1 and (:'results'::jsonb ->> 'opt_outs')::int = 1 and (:'results'::jsonb ->> 'text_clicked')::int = 1,
  'a campaign''s texts: 3 went, 1 delivered, 2 failed (one not delivered, one not sent), 1 reply (STOP isn''t one, nor a text from before), 1 opt-out, 1 click');
select t_txc.check((:'results'::jsonb ->> 'sent')::int = 0 and :'results'::jsonb -> 'channels' = '["email", "sms"]'::jsonb, 'its email''s numbers count emails only');
select public.campaign_recipient_results(:'spring', 50, 0, 'all') as people \gset
select t_txc.check((select r ->> 'delivery' = 'delivered' and r ->> 'replied_at' is not null and r ->> 'phone' = '+1 540 555 0111'
                      from jsonb_array_elements(:'people'::jsonb -> 'recipients') r where (r ->> 'id')::bigint = :'bo_text'),
  'each text says whether it was delivered and when they replied');
select t_txc.check((select r ->> 'delivery' = 'failed' and r ->> 'delivery_error' like 'That number is a landline%'
                      from jsonb_array_elements(:'people'::jsonb -> 'recipients') r where (r ->> 'id')::bigint = :'hal_text'),
  'and why one wasn''t delivered');
select t_txc.check((select r ->> 'opted_out_at' is not null from jsonb_array_elements(:'people'::jsonb -> 'recipients') r where (r ->> 'id')::bigint = :'ivy_text'), 'and who stopped texts after it');
select t_txc.check((public.campaign_recipient_results(:'spring', 50, 0, 'replied') ->> 'total')::int = 1, 'Replied narrows it to those who texted back');
select t_txc.check((public.marketing_summary(:'co') ->> 'texts_sent_30d')::int = 3 and (public.marketing_summary(:'co') ->> 'emails_sent_30d')::int = 0,
  'Marketing''s overview counts texts and emails apart');
commit;

-- Bookings: Bo replied two days ago, so his request is the campaign's. Ivy only texted STOP, so hers isn't.
insert into public.requests (company_id, client_id, title) values (:'co', :'bo', 'Weekly mowing') returning id as bo_req \gset
insert into public.requests (company_id, client_id, title) values (:'co', :'ivy', 'Aeration') returning id as ivy_req \gset
select t_txc.check((select campaign_id = :'spring' and recipient_id = :'bo_text' from public.campaign_bookings where record_id = :'bo_req'),
  'a request from someone who replied to the text is booked to its campaign');
select t_txc.check((select count(*) = 0 from public.campaign_bookings where record_id = :'ivy_req'), 'texting STOP isn''t a reply that books');

\o
\echo 'Drafts'
\o /dev/null

begin;
set local role authenticated;
select t_txc.as_user(:'odile');
insert into public.campaigns (company_id, name, channels, sms_body) values (:'co', 'Fall aeration', '{sms}', 'Fall aeration spots open, {{client.first_name}}') returning id as fall \gset
update public.campaigns set channels = '{email,sms}', sms_limit = 200 where id = :'fall';
select t_txc.check((select channels = '{email,sms}' and sms_limit = 200 from public.campaigns where id = :'fall'), 'the office writes a draft''s text, channels and limit');
select t_txc.expect_error(format($$update public.campaigns set channels = '{fax}' where id = %L$$, :'fall'), 'only email and text are channels');
select t_txc.expect_error(format($$update public.campaigns set channels = '{}' where id = %L$$, :'fall'), 'a campaign goes some way');
select t_txc.expect_error(format($$update public.campaigns set sms_limit = 9000 where id = %L$$, :'fall'), 'a campaign texts 5,000 at most');
select t_txc.expect_error(format($$update public.campaigns set sms_body = 'changed' where id = %L$$, :'spring'), 'a sending campaign''s text can''t be changed');
commit;

\o
\echo 'A STOP ends the agreement'
\o /dev/null

-- Kit and a second record with Kit's number, Lu and Mo all agreed. Then Kit texts STOP (the server
-- keeps the number as stopped and turns the client's texts off), and Lu's texts go off on the client
-- alone, as when Twilio says they had texted STOP.
select t_txc.client('Kit Kudzu', '540-555-0121', true, '{vines}') as kit \gset
select t_txc.client('Kit Twin', '(540) 555-0121', true, '{vines}') as kit2 \gset
select t_txc.client('Lu Laurel', '540-555-0122', true, '{vines}') as lu \gset
select t_txc.client('Mo Moss', '540-555-0123', true, '{vines}') as mo \gset
begin;
set local role service_role;
insert into public.sms_stops (company_id, phone_key, phone, source) values (:'co', '5405550121', '+15405550121', 'keyword');
update public.clients set sms_opt_out_at = now() where id = :'kit';
update public.clients set sms_opt_out_at = now() where id = :'lu';
commit;
select t_txc.check((select bool_and(marketing_texts_at is null and marketing_texts_how is null and marketing_texts_note is null and marketing_texts_by is null)
                      from public.clients where id in (:'kit', :'kit2', :'lu')),
  'a STOP ends the agreement to marketing texts, for every record with the number, and so do texts turned off on the client');
select t_txc.check((select marketing_texts_how = 'signed' from public.clients where id = :'mo'), 'someone else''s agreement is as it was');

-- They text START: texts about their visits are back on, and that's all.
begin;
set local role service_role;
delete from public.sms_stops where company_id = :'co' and phone_key = '5405550121';
update public.clients set sms_opt_out_at = null where id in (:'kit', :'lu');
commit;
begin;
set local role authenticated;
select t_txc.as_user(:'odile');
select t_txc.check((select bool_and(marketing_texts_at is null) from public.clients where id in (:'kit', :'kit2', :'lu')), 'START doesn''t bring the agreement back');
select t_txc.check((select array_agg(display_name order by display_name) = '{"Mo Moss"}' from public.campaign_text_audience(:'co', '{"tags_any": ["vines"]}')),
  'so a campaign doesn''t text them after START');
update public.clients set marketing_texts_how = 'text', marketing_texts_note = 'Texted YES to offers' where id = :'kit';
select t_txc.check((select marketing_texts_at > now() - interval '1 minute' and marketing_texts_by = :'odile'::uuid from public.clients where id = :'kit'), 'until the office records that they agreed again');
select t_txc.check((select array_agg(display_name order by display_name) = '{"Kit Kudzu","Mo Moss"}' from public.campaign_text_audience(:'co', '{"tags_any": ["vines"]}')),
  'then a campaign texts them');
commit;

-- An agreement recorded while texts are off was given after the stop: it's kept, and waits for texts to be on.
begin;
set local role service_role;
update public.clients set sms_opt_out_at = now() where id = :'mo';
commit;
begin;
set local role authenticated;
select t_txc.as_user(:'odile');
update public.clients set marketing_texts_how = 'email' where id = :'mo';
update public.clients set notes = 'Prefers mornings', sms_opt_out_at = now() where id = :'mo';
select t_txc.check((select marketing_texts_how = 'email' and sms_opt_out_at is not null from public.clients where id = :'mo'), 'an agreement recorded while texts are off is kept, through later edits');
select t_txc.check((select array_agg(display_name order by display_name) = '{"Kit Kudzu"}' from public.campaign_text_audience(:'co', '{"tags_any": ["vines"]}')),
  'and they aren''t texted while texts are off');
commit;

\o
\echo 'text_campaigns_test: all checks passed'
