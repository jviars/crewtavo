-- Database tests for Tavo's memory (20261224040000). A personal memory is its own person's, while
-- they're a member; a company memory is read by everyone at the business and written by owners and
-- admins. An update is checked on the row as it was and as it would be (USING and WITH CHECK), and a
-- memory never moves to another person, business or scope, even for an owner. Each person keeps at
-- most 100 personal memories and each business 100 company ones. Run with scripts/test-db.sh.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_amem;
grant usage on schema t_amem to authenticated, service_role;
create function t_amem.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_amem.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
-- Refused by row-level security itself, not by some other rule that happened to fire first.
create function t_amem.expect_refused(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm like '%row-level security%' then raise notice 'ok - % (%)', p_what, sqlerrm; return; end if;
    raise exception 'FAIL (refused, but not by row-level security: %): %', sqlerrm, p_what;
  end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
-- How many rows an update or delete reached: one refused by USING reaches none, without an error.
create function t_amem.reached(p_sql text) returns integer language plpgsql as $$
declare v_count integer;
begin
  execute p_sql;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
create function t_amem.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on all functions in schema t_amem to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('d7710000-0000-0000-0000-000000000001', 'owner@memory.test', '{"full_name": "Pat Owner"}'),
  ('d7710000-0000-0000-0000-000000000002', 'admin@memory.test', '{"full_name": "Ada Admin"}'),
  ('d7710000-0000-0000-0000-000000000003', 'office@memory.test', '{"full_name": "Ora Office"}'),
  ('d7710000-0000-0000-0000-000000000004', 'crew@memory.test', '{"full_name": "Cy Crew"}'),
  ('d7710000-0000-0000-0000-000000000005', 'other@memory.test', '{"full_name": "Otto Other"}');

begin;
set local role authenticated;
select t_amem.as_user('d7710000-0000-0000-0000-000000000001');
select public.create_company('Memory Mowing', 'landscaping') as co \gset
select t_amem.as_user('d7710000-0000-0000-0000-000000000005');
select public.create_company('Other Outfit', 'landscaping') as other \gset
reset role;
insert into public.memberships (company_id, user_id, role) values
  (:'co', 'd7710000-0000-0000-0000-000000000002', 'admin'),
  (:'co', 'd7710000-0000-0000-0000-000000000003', 'office'),
  (:'co', 'd7710000-0000-0000-0000-000000000004', 'field_crew'),
  -- The other business's owner is an admin here too: a company memory still can't move across.
  (:'co', 'd7710000-0000-0000-0000-000000000005', 'admin');
insert into public.assistant_chats (id, company_id, user_id, title) values
  ('d7711000-0000-0000-0000-000000000001', :'co', 'd7710000-0000-0000-0000-000000000003', 'Office chat');

set local role authenticated;

-- A personal memory: anyone on the team saves their own, trimmed.
select t_amem.as_user('d7710000-0000-0000-0000-000000000003');
insert into public.assistant_memories (id, company_id, user_id, personal, text, source_chat_id) values
  ('d7712000-0000-0000-0000-000000000001', :'co', 'd7710000-0000-0000-0000-000000000003', true, E'  Call the north crew Team A \n', 'd7711000-0000-0000-0000-000000000001');
select t_amem.check((select text from public.assistant_memories where id = 'd7712000-0000-0000-0000-000000000001') = 'Call the north crew Team A', 'a memory is saved trimmed');
select t_amem.expect_error(format($q$insert into public.assistant_memories (company_id, user_id, text) values (%L, 'd7710000-0000-0000-0000-000000000004', 'Cy likes mornings')$q$, :'co'), 'nobody saves a personal memory for someone else');
select t_amem.expect_error(format($q$insert into public.assistant_memories (company_id, user_id, personal, text) values (%L, 'd7710000-0000-0000-0000-000000000003', false, 'We never mow on Sundays')$q$, :'co'), 'the office can''t save a company memory');
select t_amem.expect_error(format($q$insert into public.assistant_memories (company_id, user_id, text) values (%L, 'd7710000-0000-0000-0000-000000000003', '   ')$q$, :'co'), 'an empty memory isn''t saved');
select t_amem.expect_error(format($q$insert into public.assistant_memories (company_id, user_id, text) values (%L, 'd7710000-0000-0000-0000-000000000003', repeat('x', 501))$q$, :'co'), 'nor one over 500 characters');
select t_amem.expect_error(format($q$insert into public.assistant_memories (company_id, user_id, text) values (%L, 'd7710000-0000-0000-0000-000000000003', 'Not my business')$q$, :'other'), 'nor one at a business they''re not in');

-- Company memories: owners and admins write them.
select t_amem.as_user('d7710000-0000-0000-0000-000000000001');
insert into public.assistant_memories (id, company_id, user_id, personal, text) values
  ('d7712000-0000-0000-0000-000000000002', :'co', 'd7710000-0000-0000-0000-000000000001', false, 'We never mow on Sundays');
insert into public.assistant_memories (id, company_id, user_id, personal, text) values
  ('d7712000-0000-0000-0000-000000000003', :'co', 'd7710000-0000-0000-0000-000000000001', true, 'Pat prefers metric');
select t_amem.as_user('d7710000-0000-0000-0000-000000000002');
insert into public.assistant_memories (id, company_id, user_id, personal, text) values
  ('d7712000-0000-0000-0000-000000000004', :'co', 'd7710000-0000-0000-0000-000000000002', false, 'Mulch jobs get a second visit');

-- Who reads what.
select t_amem.as_user('d7710000-0000-0000-0000-000000000004');
select t_amem.check((select count(*) from public.assistant_memories where not personal) = 2, 'field crew read the company''s memories');
select t_amem.check((select count(*) from public.assistant_memories where personal) = 0, 'but nobody''s personal ones');
select t_amem.as_user('d7710000-0000-0000-0000-000000000001');
select t_amem.check((select count(*) from public.assistant_memories where id = 'd7712000-0000-0000-0000-000000000001') = 0, 'not even the owner reads the office''s personal memory');
select t_amem.check((select count(*) from public.assistant_memories) = 3, 'the owner reads their own and the company''s');

-- Changing and deleting.
select t_amem.as_user('d7710000-0000-0000-0000-000000000004');
select t_amem.check(t_amem.reached($q$update public.assistant_memories set text = 'We mow any day' where id = 'd7712000-0000-0000-0000-000000000002'$q$) = 0, 'field crew can''t change a company memory');
select t_amem.check(t_amem.reached($q$delete from public.assistant_memories where id = 'd7712000-0000-0000-0000-000000000002'$q$) = 0, 'or delete one');
select t_amem.check(t_amem.reached($q$update public.assistant_memories set text = 'Team B' where id = 'd7712000-0000-0000-0000-000000000001'$q$) = 0, 'or touch someone else''s personal memory');
select t_amem.as_user('d7710000-0000-0000-0000-000000000003');
select t_amem.check(t_amem.reached($q$update public.assistant_memories set text = '  Call the north crew Team B ' where id = 'd7712000-0000-0000-0000-000000000001'$q$) = 1, 'a person changes their own memory');
select t_amem.check((select text from public.assistant_memories where id = 'd7712000-0000-0000-0000-000000000001') = 'Call the north crew Team B', 'trimmed again');
select t_amem.as_user('d7710000-0000-0000-0000-000000000002');
select t_amem.check(t_amem.reached($q$update public.assistant_memories set text = 'We never mow on Sundays or holidays' where id = 'd7712000-0000-0000-0000-000000000002'$q$) = 1, 'an admin changes a company memory an owner saved');

-- A memory never moves: to another person, another business, or the other scope.
select t_amem.as_user('d7710000-0000-0000-0000-000000000003');
select t_amem.expect_error($q$update public.assistant_memories set user_id = 'd7710000-0000-0000-0000-000000000004' where id = 'd7712000-0000-0000-0000-000000000001'$q$, 'a personal memory can''t be handed to someone else');
select t_amem.expect_error($q$update public.assistant_memories set personal = false where id = 'd7712000-0000-0000-0000-000000000001'$q$, 'the office can''t make their memory the company''s');
select t_amem.as_user('d7710000-0000-0000-0000-000000000001');
select t_amem.expect_error($q$update public.assistant_memories set personal = false where id = 'd7712000-0000-0000-0000-000000000003'$q$, 'nor can an owner make their own memory the company''s');
select t_amem.expect_error($q$update public.assistant_memories set personal = true where id = 'd7712000-0000-0000-0000-000000000002'$q$, 'or take a company memory as their own');
select t_amem.as_user('d7710000-0000-0000-0000-000000000005');
select t_amem.expect_error(format($q$update public.assistant_memories set company_id = %L where id = 'd7712000-0000-0000-0000-000000000004'$q$, :'other'), 'an admin of both businesses can''t move a company memory between them');

-- The policies themselves check the new row (WITH CHECK), not only the trigger: with it off for a
-- moment, each move above is still refused by row-level security alone.
reset role;
alter table public.assistant_memories disable trigger assistant_memories_rules;
set local role authenticated;
select t_amem.check((select polwithcheck is not null from pg_policy where polname = 'assistant_memories_update'), 'the update policy has a WITH CHECK');
select t_amem.as_user('d7710000-0000-0000-0000-000000000003');
select t_amem.expect_error($q$update public.assistant_memories set user_id = 'd7710000-0000-0000-0000-000000000004' where id = 'd7712000-0000-0000-0000-000000000001'$q$, 'WITH CHECK: not to another person');
select t_amem.expect_error($q$update public.assistant_memories set personal = false where id = 'd7712000-0000-0000-0000-000000000001'$q$, 'WITH CHECK: not into the company''s, below owner or admin');
select t_amem.expect_error(format($q$update public.assistant_memories set company_id = %L where id = 'd7712000-0000-0000-0000-000000000001'$q$, :'other'), 'WITH CHECK: not to a business they''re not in');
select t_amem.as_user('d7710000-0000-0000-0000-000000000002');
select t_amem.expect_error(format($q$update public.assistant_memories set company_id = %L where id = 'd7712000-0000-0000-0000-000000000004'$q$, :'other'), 'WITH CHECK: not to a business where they''re no admin');
reset role;
alter table public.assistant_memories enable trigger assistant_memories_rules;
set local role authenticated;

-- At most 100 personal memories each, and 100 company ones.
select t_amem.as_user('d7710000-0000-0000-0000-000000000003');
insert into public.assistant_memories (company_id, user_id, text)
  select :'co', 'd7710000-0000-0000-0000-000000000003', 'Office memory ' || g from generate_series(2, 100) g;
select t_amem.check((select count(*) from public.assistant_memories where personal) = 100, 'a person keeps 100 memories');
select t_amem.expect_error(format($q$insert into public.assistant_memories (company_id, user_id, text) values (%L, 'd7710000-0000-0000-0000-000000000003', 'One too many')$q$, :'co'), 'and no more');
select t_amem.as_user('d7710000-0000-0000-0000-000000000001');
insert into public.assistant_memories (company_id, user_id, text) values (:'co', 'd7710000-0000-0000-0000-000000000001', 'Another person has room');
insert into public.assistant_memories (company_id, user_id, personal, text)
  select :'co', 'd7710000-0000-0000-0000-000000000001', false, 'Company memory ' || g from generate_series(3, 100) g;
select t_amem.check((select count(*) from public.assistant_memories where not personal) = 100, 'a business keeps 100 company memories');
select t_amem.expect_error(format($q$insert into public.assistant_memories (company_id, user_id, personal, text) values (%L, 'd7710000-0000-0000-0000-000000000001', false, 'One too many')$q$, :'co'), 'and no more');
select t_amem.as_user('d7710000-0000-0000-0000-000000000001');
select t_amem.check(t_amem.reached($q$delete from public.assistant_memories where id = 'd7712000-0000-0000-0000-000000000004'$q$) = 1, 'an owner deletes a company memory');

-- Someone who leaves the business no longer reads, changes or deletes their own memories there.
-- One deleted first, so they're under the cap and it's the business's rules that refuse a new one.
select t_amem.as_user('d7710000-0000-0000-0000-000000000003');
select t_amem.check(t_amem.reached($q$delete from public.assistant_memories where text = 'Office memory 100'$q$) = 1, 'a person deletes one of their own');
-- The owner takes them off the team.
select t_amem.as_user('d7710000-0000-0000-0000-000000000001');
reset role;
update public.memberships set active = false where company_id = :'co' and user_id = 'd7710000-0000-0000-0000-000000000003';
set local role authenticated;
select t_amem.as_user('d7710000-0000-0000-0000-000000000003');
select t_amem.check((select count(*) from public.assistant_memories) = 0, 'someone who left reads none of them');
select t_amem.check(t_amem.reached($q$update public.assistant_memories set text = 'Still here' where id = 'd7712000-0000-0000-0000-000000000001'$q$) = 0, 'or changes one');
select t_amem.check(t_amem.reached($q$delete from public.assistant_memories where id = 'd7712000-0000-0000-0000-000000000001'$q$) = 0, 'or deletes one');
select t_amem.expect_refused(format($q$insert into public.assistant_memories (company_id, user_id, text) values (%L, 'd7710000-0000-0000-0000-000000000003', 'New one')$q$, :'co'), 'or saves a new one');

-- Another business's owner sees none of them.
select t_amem.as_user('d7710000-0000-0000-0000-000000000005');
reset role;
delete from public.memberships where company_id = :'co' and user_id = 'd7710000-0000-0000-0000-000000000005';
set local role authenticated;
select t_amem.check((select count(*) from public.assistant_memories) = 0, 'another business reads none of them');

-- A chat that goes away leaves its memories behind.
reset role;
delete from public.assistant_chats where id = 'd7711000-0000-0000-0000-000000000001';
select t_amem.check((select source_chat_id is null from public.assistant_memories where id = 'd7712000-0000-0000-0000-000000000001'), 'a memory outlives the chat it came from');
commit;
