-- Database tests for Tavo's projects, commands and skills (20261221100000). Project files are the
-- owning person's private scratch work; every change writes its current row and restore-point version
-- together, an edit made from a stale version is refused, and company commands and skills are written
-- by owners and admins but read by the team. Run with scripts/test-db.sh.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tproject;
grant usage on schema tproject to authenticated, service_role;
create function tproject.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tproject.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function tproject.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
grant execute on all functions in schema tproject to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('d5110000-0000-0000-0000-000000000001', 'owner@project.test', '{"full_name": "Pat Owner"}'),
  ('d5110000-0000-0000-0000-000000000002', 'office@project.test', '{"full_name": "Ora Office"}');

begin;
set local role authenticated;
select tproject.as_user('d5110000-0000-0000-0000-000000000001');
select public.create_company('Project Plumbing', 'plumbing') as co \gset
reset role;
insert into public.memberships (company_id, user_id, role) values (:'co', 'd5110000-0000-0000-0000-000000000002', 'office');

insert into public.assistant_chats (id, company_id, user_id, title) values
  ('d5111000-0000-0000-0000-000000000001', :'co', 'd5110000-0000-0000-0000-000000000001', 'Project chat'),
  ('d5111000-0000-0000-0000-000000000002', :'co', 'd5110000-0000-0000-0000-000000000002', 'Office chat');
insert into public.assistant_messages (id, chat_id, role, text) values
  ('d5112000-0000-0000-0000-000000000001', 'd5111000-0000-0000-0000-000000000001', 'user', 'Make a page');
insert into public.assistant_messages (id, chat_id, role, reply_to, state) values
  ('d5113000-0000-0000-0000-000000000001', 'd5111000-0000-0000-0000-000000000001', 'assistant', 'd5112000-0000-0000-0000-000000000001', 'working');

set local role authenticated;
select tproject.as_user('d5110000-0000-0000-0000-000000000001');
insert into public.assistant_projects (id, company_id, user_id, chat_id, title) values
  ('d5114000-0000-0000-0000-000000000001', :'co', 'd5110000-0000-0000-0000-000000000001', 'd5111000-0000-0000-0000-000000000001', 'Scratch');

-- One write makes the current row and version 1 in the same call.
select public.assistant_project_file_change(
  p_project_id => 'd5114000-0000-0000-0000-000000000001',
  p_path => 'index.html',
  p_action => 'write',
  p_content => E'<h1>Hello</h1>\n',
  p_added => 1,
  p_answer_id => 'd5113000-0000-0000-0000-000000000001',
  p_call_id => 'call-write'
);
select tproject.check((select content from public.assistant_project_files where project_id = 'd5114000-0000-0000-0000-000000000001' and path = 'index.html') = E'<h1>Hello</h1>\n', 'a write saves the file');
select tproject.check((select count(*) from public.assistant_project_file_versions where path = 'index.html' and version = 1 and change = 'create' and answer_id = 'd5113000-0000-0000-0000-000000000001' and call_id = 'call-write') = 1, 'and its first restore point');

-- An edit carries the version read; one behind the file is refused.
select tproject.expect_error($q$select public.assistant_project_file_change(
  p_project_id => 'd5114000-0000-0000-0000-000000000001', p_path => 'index.html', p_action => 'edit',
  p_content => 'stale', p_expected_version => 99)$q$, 'a stale edit is refused');
select public.assistant_project_file_change(
  p_project_id => 'd5114000-0000-0000-0000-000000000001',
  p_path => 'index.html',
  p_action => 'edit',
  p_content => E'<h1>Hello there</h1>\n',
  p_expected_version => 1,
  p_added => 0,
  p_removed => 0,
  p_call_id => 'call-edit'
);
select tproject.check((select version from public.assistant_project_files where path = 'index.html') = 2, 'an exact edit advances the file');
select tproject.check((select count(*) from public.assistant_project_file_versions where path = 'index.html') = 2, 'and writes another restore point');
select tproject.check((select actor_kind from public.assistant_project_file_versions where path = 'index.html' and version = 2) = 'assistant', 'a Tavo edit says Tavo made it');

-- Moves and deletes are versions too, never the end of the file's history.
select public.assistant_project_file_change(
  p_project_id => 'd5114000-0000-0000-0000-000000000001', p_path => 'index.html', p_action => 'move', p_new_path => 'site/index.html', p_expected_version => 2);
select tproject.check((select previous_path from public.assistant_project_file_versions where version = 3 and path = 'site/index.html') = 'index.html', 'a move remembers where it was');
select public.assistant_project_file_change(
  p_project_id => 'd5114000-0000-0000-0000-000000000001', p_path => 'site/index.html', p_action => 'delete', p_removed => 1, p_expected_version => 3);
select tproject.check((select deleted from public.assistant_project_files where path = 'site/index.html'), 'a delete clears the current file');
select tproject.check((select content is not null from public.assistant_project_file_versions where path = 'site/index.html' and version = 4 and change = 'delete'), 'but its last text stays as a restore point');

-- Writing the same path again reuses the deleted row: only one row ever carries a path, and its
-- history carries on rather than starting a second file of the same name.
select public.assistant_project_file_change(
  p_project_id => 'd5114000-0000-0000-0000-000000000001', p_path => 'site/index.html', p_action => 'write', p_content => E'<h1>Back</h1>\n');
select tproject.check((select count(*) from public.assistant_project_files where project_id = 'd5114000-0000-0000-0000-000000000001' and path = 'site/index.html') = 1, 'a deleted path can be written again');
select tproject.check((select version from public.assistant_project_files where path = 'site/index.html' and not deleted) = 5, 'and its versions carry on');

-- Project paths are paths inside the project only.
select tproject.expect_error($q$insert into public.assistant_project_files (project_id, company_id, path, content) values
  ('d5114000-0000-0000-0000-000000000001', (select company_id from public.assistant_projects where id = 'd5114000-0000-0000-0000-000000000001'), '../secret.txt', 'no')$q$, 'a path can''t leave the project');

-- Another teammate doesn't see the owner's personal scratch project or its history.
select tproject.as_user('d5110000-0000-0000-0000-000000000002');
select tproject.check((select count(*) from public.assistant_projects where id = 'd5114000-0000-0000-0000-000000000001') = 0, 'a personal project is private');
select tproject.check((select count(*) from public.assistant_project_files) = 0, 'its files are private');
select tproject.check((select count(*) from public.assistant_project_file_versions) = 0, 'and its versions are private');

-- Company commands and skills are read by the team and written only by owners and admins; personal
-- ones are the writer's own.
select tproject.expect_error(format($q$insert into public.assistant_commands (company_id, user_id, personal, name, template) values (%L, %L, false, 'weekly', 'Write the update $ARGUMENTS')$q$, (select company_id from public.assistant_projects where id = 'd5114000-0000-0000-0000-000000000001'), 'd5110000-0000-0000-0000-000000000002'), 'office can''t write a company command');
select tproject.as_user('d5110000-0000-0000-0000-000000000001');
insert into public.assistant_commands (company_id, user_id, personal, name, template)
  select company_id, user_id, false, 'weekly', 'Write the update $ARGUMENTS' from public.assistant_projects where id = 'd5114000-0000-0000-0000-000000000001';
insert into public.assistant_commands (company_id, user_id, personal, name, template)
  select company_id, user_id, true, 'mine', 'My own $ARGUMENTS' from public.assistant_projects where id = 'd5114000-0000-0000-0000-000000000001';
insert into public.assistant_skills (company_id, user_id, personal, key, name, body)
  select company_id, user_id, false, 'impeccable', 'Impeccable', '---\nname: impeccable\n---\nDesign carefully.' from public.assistant_projects where id = 'd5114000-0000-0000-0000-000000000001';
select tproject.as_user('d5110000-0000-0000-0000-000000000002');
select tproject.check((select count(*) from public.assistant_commands where name = 'weekly' and not personal) = 1, 'the team reads a company command');
select tproject.check((select count(*) from public.assistant_commands where name = 'mine') = 0, 'but not a personal one');
select tproject.check((select count(*) from public.assistant_skills where key = 'impeccable') = 1, 'the team reads a company skill');
update public.assistant_skills set enabled = false where key = 'impeccable';
select tproject.check((select enabled from public.assistant_skills where key = 'impeccable'), 'and can''t change a company skill');
reset role;
commit;
