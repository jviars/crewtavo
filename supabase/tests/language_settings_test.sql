-- Database tests for the languages a client and a business can carry
-- (20261213000200_language_columns): clients.locale is null, en or es, and the business's
-- settings.locale is absent, en or es; nothing else passes the checks. An AI assistant that may
-- change company details can merge the business's language with the settings already its own.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_lang;
grant usage on schema t_lang to authenticated, service_role;
create function t_lang.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_lang.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function t_lang.as_user(p_user uuid, p_client text default null) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', 'authenticated', 'client_id', p_client))::text, true);
$$;
grant execute on all functions in schema t_lang to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('e9b70000-0000-0000-0000-000000000001', 'luis@luis-landscape.test', '{"full_name": "Luis Landscape"}');
\set luis 'e9b70000-0000-0000-0000-000000000001'
\set assistant 'e9b7c000-0000-4000-8000-00000000000a'

begin;
set local role authenticated;
select t_lang.as_user(:'luis');
select public.create_company('Luis Landscape', 'general') as co \gset
commit;

\o
\echo 'Client languages'
\o /dev/null

begin;
set local role authenticated;
select t_lang.as_user(:'luis');
insert into public.clients (company_id, display_name) values (:'co', 'No Preference');
insert into public.clients (company_id, display_name, locale) values (:'co', 'Ana English', 'en'), (:'co', 'Elena Spanish', 'es');
select t_lang.check((select count(*) = 3 from public.clients where company_id = :'co'), 'a client can have no language, English or Spanish');
select t_lang.check((select count(*) = 1 from public.clients where company_id = :'co' and locale is null), 'no language means the business''s');
select t_lang.expect_error(format($q$insert into public.clients (company_id, display_name, locale) values (%L, 'Bad French', 'fr')$q$, :'co'), 'another language doesn''t fit');
select t_lang.expect_error(format($q$insert into public.clients (company_id, display_name, locale) values (%L, 'Bad Empty', '')$q$, :'co'), 'nor does an empty one');
select t_lang.expect_error(format($q$insert into public.clients (company_id, display_name, locale) values (%L, 'Bad Region', 'es-MX')$q$, :'co'), 'nor one with a region');
commit;

\o
\echo 'The business''s language'
\o /dev/null

begin;
set local role authenticated;
select t_lang.as_user(:'luis');
select public.merge_company_settings(:'co', '{"locale": "en"}');
select t_lang.check((select public.company_settings(id) ->> 'locale' = 'en' from public.companies where id = :'co'), 'the business can use English');
select public.merge_company_settings(:'co', '{"locale": "es"}');
select t_lang.check((select public.company_settings(id) ->> 'locale' = 'es' from public.companies where id = :'co'), 'or Spanish');
select public.merge_company_settings(:'co', '{"locale": null}');
select t_lang.check((select public.company_settings(id) ->> 'locale' is null from public.companies where id = :'co'), 'or no language of its own');
select t_lang.expect_error(format($q$select public.merge_company_settings(%L, '{"locale": "fr"}')$q$, :'co'), 'another language doesn''t fit');
select t_lang.expect_error(format($q$select public.merge_company_settings(%L, '{"locale": true}')$q$, :'co'), 'nor does something that isn''t a language');
commit;

\o
\echo 'AI assistants'
\o /dev/null

begin;
set local role authenticated;
select t_lang.as_user(:'luis');
insert into public.assistant_connections (client_id, level, areas) values (:'assistant', 'areas', '{company}');
commit;

begin;
set local role authenticated;
select t_lang.as_user(:'luis', :'assistant');
select set_config('request.method', 'POST', true), set_config('request.path', '/rpc/merge_company_settings', true);
select hooks.before_request();
select t_lang.check(current_setting('transaction_read_only') = 'off', 'an assistant that may change company details can merge settings');
select public.merge_company_settings(:'co', '{"locale": "es"}');
select t_lang.check((select public.company_settings(id) ->> 'locale' = 'es' from public.companies where id = :'co'), 'the business''s language is one of them');
commit;

\echo 'All language settings tests passed.'
