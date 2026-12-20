-- Database tests for Tavo's resumable runs (20261221000000_assistant_runs.sql): the person a run is
-- for reads it and its ledger while they're on the team, nobody else does, and nobody writes either
-- directly. Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema truns;
grant usage on schema truns to authenticated, service_role;
create function truns.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function truns.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function truns.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on all functions in schema truns to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('d4210000-0000-0000-0000-000000000001', 'owner@run.test', '{"full_name": "Rin Owner"}'),
  ('d4210000-0000-0000-0000-000000000002', 'office@run.test', '{"full_name": "Olin Office"}');

begin;
set local role authenticated;
select truns.as_user('d4210000-0000-0000-0000-000000000001');
select public.create_company('Run Roofing', 'roofing') as co \gset
reset role;
insert into public.memberships (company_id, user_id, role) values (:'co', 'd4210000-0000-0000-0000-000000000002', 'office');

-- The server writes a chat, a question and its answer, then a run and a journaled call.
insert into public.assistant_chats (id, company_id, user_id, title) values
  ('d4211000-0000-0000-0000-000000000001', :'co', 'd4210000-0000-0000-0000-000000000001', 'Owner run'),
  ('d4211000-0000-0000-0000-000000000002', :'co', 'd4210000-0000-0000-0000-000000000002', 'Office run');
insert into public.assistant_messages (id, chat_id, role, text) values
  ('d4212000-0000-0000-0000-000000000001', 'd4211000-0000-0000-0000-000000000001', 'user', 'Owner question'),
  ('d4212000-0000-0000-0000-000000000002', 'd4211000-0000-0000-0000-000000000002', 'user', 'Office question');
insert into public.assistant_messages (id, chat_id, role, reply_to, state) values
  ('d4213000-0000-0000-0000-000000000001', 'd4211000-0000-0000-0000-000000000001', 'assistant', 'd4212000-0000-0000-0000-000000000001', 'working'),
  ('d4213000-0000-0000-0000-000000000002', 'd4211000-0000-0000-0000-000000000002', 'assistant', 'd4212000-0000-0000-0000-000000000002', 'working');
insert into public.assistant_runs (id, company_id, user_id, chat_id, answer_id, kind, payload) values
  ('d4214000-0000-0000-0000-000000000001', :'co', 'd4210000-0000-0000-0000-000000000001', 'd4211000-0000-0000-0000-000000000001', 'd4213000-0000-0000-0000-000000000001', 'answer', '{"model":"claude"}'),
  ('d4214000-0000-0000-0000-000000000002', :'co', 'd4210000-0000-0000-0000-000000000002', 'd4211000-0000-0000-0000-000000000002', 'd4213000-0000-0000-0000-000000000002', 'answer', '{"model":"claude"}');
insert into public.assistant_call_ledger (run_id, company_id, user_id, chat_id, answer_id, call_id, tool, input_hash, state) values
  ('d4214000-0000-0000-0000-000000000001', :'co', 'd4210000-0000-0000-0000-000000000001', 'd4211000-0000-0000-0000-000000000001', 'd4213000-0000-0000-0000-000000000001', 'call-1', 'list_clients', 'hash', 'planned');

set local role authenticated;
select truns.as_user('d4210000-0000-0000-0000-000000000001');
select truns.check((select count(*) from public.assistant_runs) = 1, 'the person a run is for reads it');
select truns.check((select count(*) from public.assistant_call_ledger) = 1, 'and its journaled calls');
select truns.expect_error(format('insert into public.assistant_runs (company_id, user_id, chat_id, answer_id, kind) values (%L, %L, %L, %L, %L)', :'co', 'd4210000-0000-0000-0000-000000000001', 'd4211000-0000-0000-0000-000000000001', 'd4213000-0000-0000-0000-000000000001', 'answer'), 'but nobody starts one directly');
select truns.expect_error(format('update public.assistant_runs set stop_requested = true where id = %L', 'd4214000-0000-0000-0000-000000000001'), 'or marks one stopped directly');

select truns.as_user('d4210000-0000-0000-0000-000000000002');
select truns.check((select count(*) from public.assistant_runs) = 1, 'another member reads only their own run');
select truns.check((select answer_id from public.assistant_runs) = 'd4213000-0000-0000-0000-000000000002', 'and not the owner''s');
select truns.check((select count(*) from public.assistant_call_ledger) = 0, 'nor the owner''s ledger');
reset role;

-- Only one unfinished run in a chat: another running one, and then one once the first is paused, is refused.
select truns.expect_error(format('insert into public.assistant_runs (company_id, user_id, chat_id, answer_id, kind) values (%L, %L, %L, %L, %L)', :'co', 'd4210000-0000-0000-0000-000000000001', 'd4211000-0000-0000-0000-000000000001', 'd4213000-0000-0000-0000-000000000001', 'decide'), 'one running run in a chat');
update public.assistant_runs set status = 'paused' where id = 'd4214000-0000-0000-0000-000000000001';
select truns.expect_error(format('insert into public.assistant_runs (company_id, user_id, chat_id, answer_id, kind) values (%L, %L, %L, %L, %L)', :'co', 'd4210000-0000-0000-0000-000000000001', 'd4211000-0000-0000-0000-000000000001', 'd4213000-0000-0000-0000-000000000001', 'decide'), 'or beside a paused one');
update public.assistant_runs set status = 'stopped' where id = 'd4214000-0000-0000-0000-000000000001';
insert into public.assistant_runs (company_id, user_id, chat_id, answer_id, kind) values
  (:'co', 'd4210000-0000-0000-0000-000000000001', 'd4211000-0000-0000-0000-000000000001', 'd4213000-0000-0000-0000-000000000001', 'decide');
select truns.check((select count(*) from public.assistant_runs where chat_id = 'd4211000-0000-0000-0000-000000000001') = 2, 'a finished one doesn''t hold the chat');

-- Leaving the team takes the rows out of reach.
select truns.as_user('d4210000-0000-0000-0000-000000000001');
update public.memberships set active = false where user_id = 'd4210000-0000-0000-0000-000000000002';
set local role authenticated;
select truns.as_user('d4210000-0000-0000-0000-000000000002');
select truns.check((select count(*) from public.assistant_runs) = 0, 'someone who left reads no runs');
reset role;
commit;
