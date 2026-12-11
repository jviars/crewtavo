-- Database tests for whose the usage and error reports switch is
-- (20261211180000_usage_reports_switch_is_the_owners): companies.settings.usage_reports changes only
-- for an owner of the business and for the server. An admin, who may change the company's other
-- settings, can't turn reports on or off, take the key away or add it, whether they write the table
-- or call merge_company_settings; the rest of what they save still goes through. The server merges
-- in a business's report id without undoing the owner's choice.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_urs;
grant usage on schema t_urs to authenticated, service_role;
create function t_urs.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_urs.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function t_urs.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on all functions in schema t_urs to authenticated, service_role;

-- Olive owns Olive Lawn, Adam is its admin and Otto is in its office. Nora owns Nora Snow.
insert into auth.users (id, email, raw_user_meta_data) values
  ('e9a50000-0000-0000-0000-000000000001', 'olive@olive-lawn.test', '{"full_name": "Olive Lawn"}'),
  ('e9a50000-0000-0000-0000-000000000002', 'adam@olive-lawn.test', '{"full_name": "Adam Admin"}'),
  ('e9a50000-0000-0000-0000-000000000003', 'otto@olive-lawn.test', '{"full_name": "Otto Office"}'),
  ('e9a50000-0000-0000-0000-000000000009', 'nora@nora-snow.test', '{"full_name": "Nora Snow"}');
\set olive 'e9a50000-0000-0000-0000-000000000001'
\set adam 'e9a50000-0000-0000-0000-000000000002'
\set otto 'e9a50000-0000-0000-0000-000000000003'
\set nora 'e9a50000-0000-0000-0000-000000000009'
\set report 'e9a5e000-0000-4000-8000-00000000000a'

begin;
set local role authenticated;
select t_urs.as_user(:'nora');
select public.create_company('Nora Snow', 'general') as other \gset
select t_urs.as_user(:'olive');
select public.create_company('Olive Lawn', 'general') as co \gset
commit;
-- An admin is made on Settings → People; the server stands in for it.
begin;
set local role service_role;
insert into public.memberships (company_id, user_id, role) values (:'co', :'adam', 'admin'), (:'co', :'otto', 'office');
commit;

\o
\echo 'Before the owner has chosen'
\o /dev/null

begin;
set local role authenticated;
select t_urs.as_user(:'adam');
-- A page that saves all the settings it read, with the key added.
update public.companies set settings = public.company_settings(id) || '{"usage_reports": {"enabled": false}, "quote_valid_days": 21}' where id = :'co';
select t_urs.check((select not public.company_settings(id) ? 'usage_reports' from public.companies where id = :'co'), 'an admin can''t add the switch by writing the settings');
select t_urs.check((select public.company_settings(id) ->> 'quote_valid_days' = '21' from public.companies where id = :'co'), 'the rest of what they saved is kept');
select public.merge_company_settings(:'co', '{"usage_reports": {"enabled": false}, "quote_valid_days": 28}');
select t_urs.check((select not public.company_settings(id) ? 'usage_reports' and public.company_settings(id) ->> 'quote_valid_days' = '28' from public.companies where id = :'co'),
  'nor by merging it in, and the rest of that is kept too');
commit;

\o
\echo 'The owner turns reports off'
\o /dev/null

begin;
set local role authenticated;
select t_urs.as_user(:'olive');
-- As setup asks (POST /api/companies), then Settings → Your data (POST /api/usage-reports).
select public.merge_company_settings(:'co', '{"usage_reports": {"enabled": true, "asked": true}}');
select public.merge_company_settings(:'co', '{"usage_reports": {"enabled": false}}');
select t_urs.check((select public.company_settings(id) -> 'usage_reports' = '{"enabled": false, "asked": true}' from public.companies where id = :'co'), 'the owner''s choice is saved');
commit;

begin;
set local role authenticated;
select t_urs.as_user(:'adam');
update public.companies set settings = public.company_settings(id) || '{"usage_reports": {"enabled": true, "asked": true}, "quote_valid_days": 30}' where id = :'co';
select t_urs.check((select public.company_settings(id) -> 'usage_reports' = '{"enabled": false, "asked": true}' from public.companies where id = :'co'), 'an admin can''t turn them back on by writing the settings');
select t_urs.check((select public.company_settings(id) ->> 'quote_valid_days' = '30' from public.companies where id = :'co'), 'the rest of what they saved is kept');
update public.companies set settings = jsonb_set(public.company_settings(id), '{usage_reports,enabled}', 'true') where id = :'co';
select t_urs.check((select public.company_settings(id) #>> '{usage_reports,enabled}' = 'false' from public.companies where id = :'co'), 'nor by changing only that');
select public.merge_company_settings(:'co', '{"usage_reports": {"enabled": true}, "quote_valid_days": 45}');
select t_urs.check((select public.company_settings(id) -> 'usage_reports' = '{"enabled": false, "asked": true}' and public.company_settings(id) ->> 'quote_valid_days' = '45' from public.companies where id = :'co'),
  'nor by merging it in');
select public.merge_company_settings(:'co', '{"usage_reports": null}');
update public.companies set settings = public.company_settings(id) - 'usage_reports' where id = :'co';
update public.companies set settings = '{"quote_valid_days": 45}' where id = :'co';
select t_urs.check((select public.company_settings(id) -> 'usage_reports' = '{"enabled": false, "asked": true}' from public.companies where id = :'co'), 'nor by taking the switch away');
commit;

begin;
set local role authenticated;
select t_urs.as_user(:'otto');
select t_urs.expect_error(format($q$select public.merge_company_settings(%L, '{"usage_reports": {"enabled": true}}')$q$, :'co'), 'the office can''t change it, as it can''t change the company');
select t_urs.as_user(:'nora');
select t_urs.expect_error(format($q$select public.merge_company_settings(%L, '{"usage_reports": {"enabled": true}}')$q$, :'co'), 'nor can another business''s owner');
update public.companies set settings = '{"usage_reports": {"enabled": true}}' where id = :'co';
commit;
select t_urs.check((select settings -> 'usage_reports' = '{"enabled": false, "asked": true}' from public.companies where id = :'co'), 'and it is as the owner left it');

\o
\echo 'The server and the owner'
\o /dev/null

select t_urs.check(has_function_privilege('service_role', 'public.merge_company_settings(uuid, jsonb)', 'execute'), 'the server can merge settings');
begin;
set local role service_role;
-- The daily task gives the business its report id (services/usageReports.ts), and nothing else.
select public.merge_company_settings(:'co', jsonb_build_object('usage_reports', jsonb_build_object('id', :'report', 'notice_at', '2026-12-11T05:00:00.000Z')));
commit;
select t_urs.check((select settings -> 'usage_reports' = jsonb_build_object('enabled', false, 'asked', true, 'id', :'report', 'notice_at', '2026-12-11T05:00:00.000Z') from public.companies where id = :'co'),
  'the server adds the report''s id, and the owner''s choice stays');
select t_urs.check((select settings ->> 'quote_valid_days' = '45' from public.companies where id = :'co'), 'as do the other settings');

begin;
set local role authenticated;
select t_urs.as_user(:'olive');
select public.merge_company_settings(:'co', '{"usage_reports": {"enabled": true}}');
select t_urs.check((select public.company_settings(id) #>> '{usage_reports,enabled}' = 'true' and public.company_settings(id) #>> '{usage_reports,id}' = :'report' from public.companies where id = :'co'),
  'the owner turns them on again, and the id stays');
update public.companies set settings = jsonb_set(public.company_settings(id), '{usage_reports,enabled}', 'false') where id = :'co';
select t_urs.check((select public.company_settings(id) #>> '{usage_reports,enabled}' = 'false' from public.companies where id = :'co'), 'and off by writing the settings, as an owner may');
commit;
select t_urs.check((select not settings ? 'usage_reports' from public.companies where id = :'other'), 'another business''s settings are untouched');

\echo 'All usage reports switch tests passed.'
