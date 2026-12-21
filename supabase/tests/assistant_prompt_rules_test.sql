-- Scheduled prompts' rules: how many one person keeps.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tw;
grant usage on schema tw to authenticated, service_role;
create function tw.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tw.error_of(p_sql text) returns text language plpgsql as $$
begin
  begin execute p_sql; exception when others then return sqlstate || ': ' || sqlerrm; end;
  return 'none';
end $$;
create function tw.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on all functions in schema tw to authenticated, service_role;

\set owner '7d000000-0000-0000-0000-000000000001'
\set office '7d000000-0000-0000-0000-000000000002'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'owner', 'owner@prompts.test', '{"full_name": "Ora Owner"}'),
  (:'office', 'office@prompts.test', '{"full_name": "Paz Office"}');

begin;
set local role authenticated;
select tw.as_user(:'owner');
select public.create_company('Prompt Landscaping', 'landscaping') as co \gset
commit;
insert into public.memberships (company_id, user_id, role) values (:'co', :'office', 'office');

-- A person keeps at most 20: the 21st is refused in words they can act on, and someone else's
-- count is their own.
begin;
set local role authenticated;
select tw.as_user(:'office');
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit)
select :'co', :'office', 'prompt ' || n, 'America/New_York', now() + interval '1 day', 'day' from generate_series(1, 20) n;
select tw.check((select count(*) from public.assistant_scheduled_prompts where user_id = :'office') = 20, 'a person keeps up to 20 scheduled prompts');
select tw.check(tw.error_of(format(
  'insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit) values (%L, %L, ''one more'', ''America/New_York'', now() + interval ''1 day'', ''day'')',
  :'co', :'office')) = '22023: You can keep up to 20 scheduled prompts. Remove one you no longer need first.', 'the 21st is refused, saying why');
select tw.as_user(:'owner');
select tw.check(tw.error_of(format(
  'insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit) values (%L, %L, ''mine'', ''America/New_York'', now() + interval ''1 day'', ''day'')',
  :'co', :'owner')) = 'none', 'another person''s prompts don''t count against yours');
rollback;

drop schema tw cascade;
\echo 'assistant prompt rules tests passed'
