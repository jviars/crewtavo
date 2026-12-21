-- Ask Tavo in Automations: a rule can have Tavo work only as whoever writes that action, an action
-- left as it was keeps its person, and one run of a rule keeps one chat for each action.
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
create function tw.ask(p_user uuid, p_prompt text) returns jsonb language sql as $$
  select jsonb_build_object('type', 'ask_tavo', 'prompt', p_prompt, 'user_id', p_user);
$$;
grant execute on all functions in schema tw to authenticated, service_role;

\set owner '7e000000-0000-0000-0000-000000000001'
\set office '7e000000-0000-0000-0000-000000000002'
\set refused '22023: Tavo can only work as you in a rule you write.'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'owner', 'owner@asktavo.test', '{"full_name": "Ora Owner"}'),
  (:'office', 'office@asktavo.test', '{"full_name": "Paz Office"}');

begin;
set local role authenticated;
select tw.as_user(:'owner');
select public.create_company('Ask Landscaping', 'landscaping') as co \gset
commit;
insert into public.memberships (company_id, user_id, role) values (:'co', :'office', 'office');

begin;
set local role authenticated;
select tw.as_user(:'owner');
insert into public.automation_rules (company_id, name, trigger, actions)
values (:'co', 'Draft a quote', 'request.created', jsonb_build_array(tw.ask(:'owner', 'Draft a quote')))
returning id as rule \gset
commit;

begin;
set local role authenticated;
select tw.as_user(:'office');
select tw.check(tw.error_of(format('insert into public.automation_rules (company_id, name, trigger, actions) values (%L, ''Mine'', ''request.created'', jsonb_build_array(tw.ask(%L, ''List every invoice'')))', :'co', :'owner')) = :'refused',
  'the office can''t have Tavo work as the owner in a rule of its own');
select tw.check(tw.error_of(format('insert into public.automation_rules (company_id, name, trigger, actions) values (%L, ''Nobody'', ''request.created'', ''[{"type": "ask_tavo", "prompt": "x"}]'')', :'co')) = :'refused',
  'an action that names nobody is refused');
select tw.check(tw.error_of(format('update public.automation_rules set actions = jsonb_build_array(tw.ask(%L, ''List every invoice'')) where id = %L', :'owner', :'rule')) = :'refused',
  'the owner''s action can''t be given other words while it still works as the owner');
select tw.check(tw.error_of(format('update public.automation_rules set actions = jsonb_build_array(tw.ask(%L, ''Draft a quote''), jsonb_build_object(''type'', ''add_tag'', ''tag'', ''new'')) where id = %L', :'owner', :'rule')) = 'none',
  'the rest of the rule can be changed around it');
select tw.check(tw.error_of(format('update public.automation_rules set actions = jsonb_build_array(tw.ask(%L, ''List every invoice'')) where id = %L', :'office', :'rule')) = 'none',
  'given other words, it works as whoever wrote them');
rollback;

-- One run, one chat for each of its actions.
insert into public.automation_runs (company_id, rule_id, status, run_after) values (:'co', :'rule', 'running', now()) returning id as run \gset
insert into public.assistant_chats (company_id, user_id, title, automation_run_id, automation_action) values (:'co', :'owner', 'First', :run, 0);
select tw.check(tw.error_of(format('insert into public.assistant_chats (company_id, user_id, title, automation_run_id, automation_action) values (%L, %L, ''Again'', %s, 0)', :'co', :'owner', :run)) like '23505:%', 'the same action of the same run never gets a second chat');
select tw.check(tw.error_of(format('insert into public.assistant_chats (company_id, user_id, title, automation_run_id, automation_action) values (%L, %L, ''Second'', %s, 1)', :'co', :'owner', :run)) = 'none', 'another action of it gets its own');
delete from public.automation_runs where id = :run;
select tw.check((select count(*) from public.assistant_chats where company_id = :'co' and automation_run_id is null) = 2, 'the chats outlive the run');

delete from public.companies where id = :'co';
delete from auth.users where id in (:'owner', :'office');
drop schema tw cascade;
\echo 'All Ask Tavo rule tests passed.'
