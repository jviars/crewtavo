-- Campaign renditions, designed email bodies and scheduled prompts: renditions follow their
-- project's rules, the scheduled prompts are the person's own plus the owner and admin's to read,
-- and the scheduler's claim fires each due prompt once — a repeating one moving to its next clock
-- time in its own timezone, a one-time one turning itself off.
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
create function tw.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
declare v text;
begin
  v := tw.error_of(p_sql);
  if v = 'none' then raise exception 'FAIL (expected an error): %', p_what; end if;
  raise notice 'ok - % (%)', p_what, v;
end $$;
create function tw.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
$$;
create function tw.changed(p_sql text) returns integer language plpgsql as $$
declare n integer;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on all functions in schema tw to authenticated, service_role;

\set owner '7b000000-0000-0000-0000-000000000001'
\set office '7b000000-0000-0000-0000-000000000002'
\set crew '7b000000-0000-0000-0000-000000000003'
\set outsider '7b000000-0000-0000-0000-000000000004'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'owner', 'owner@campaigns.test', '{"full_name": "Ora Owner"}'),
  (:'office', 'office@campaigns.test', '{"full_name": "Paz Office"}'),
  (:'crew', 'crew@campaigns.test', '{"full_name": "Cy Crew"}'),
  (:'outsider', 'outside@campaigns.test', '{"full_name": "Eve Outside"}');

begin;
set local role authenticated;
select tw.as_user(:'owner');
select public.create_company('Campaign Landscaping', 'landscaping') as co \gset
commit;

insert into public.memberships (company_id, user_id, role) values
  (:'co', :'office', 'office'),
  (:'co', :'crew', 'field_crew');

begin;
set local role authenticated;
select tw.as_user(:'owner');
insert into public.assistant_projects (company_id, user_id, kind, title, personal)
values (:'co', :'owner', 'campaign', 'Spring push', false) returning id as project \gset
commit;

-- Renditions: only the upload route writes them (it checks the picture is the piece's, at the
-- version it names, and saves it in the piece's own place); whoever may read the project reads them.
begin;
set local role authenticated;
select tw.as_user(:'office');
select tw.check(tw.error_of(format(
  'insert into public.assistant_campaign_renditions (project_id, company_id, path, file_version, storage_path, width, height, bytes) values (%L, %L, ''pieces/post.html'', 2, %L, 1080, 1080, 40000)',
  :'project', :'co', :'co' || '/assistant-projects/' || :'project' || '/renditions/post-2.jpg')) like '42501:%',
  'a marketing member doesn''t write a rendition row directly');
commit;
insert into public.assistant_campaign_renditions (project_id, company_id, path, file_version, storage_path, width, height, bytes)
values (:'project', :'co', 'pieces/post.html', 2, :'co' || '/assistant-projects/' || :'project' || '/renditions/pieces-post.html-v2.jpg', 1080, 1080, 40000);
begin;
set local role authenticated;
select tw.as_user(:'office');
select tw.check((select count(*) from public.assistant_campaign_renditions where project_id = :'project') = 1, 'a marketing member reads the rendition');
select tw.check(tw.error_of(format(
  'update public.assistant_campaign_renditions set storage_path = %L where project_id = %L', :'co' || '/clients/someone/license.jpg', :'project')) like '42501:%',
  'nor points one at another file');
commit;

begin;
set local role authenticated;
select tw.as_user(:'crew');
select tw.expect_error(format(
  'insert into public.assistant_campaign_renditions (project_id, company_id, path, file_version, storage_path, width, height, bytes) values (%L, %L, ''pieces/crew.html'', 1, %L, 1080, 1080, 40000)',
  :'project', :'co', :'co' || '/x.jpg'),
  'a crew member without marketing writes nothing');
select tw.check((select count(*) from public.assistant_campaign_renditions where project_id = :'project') = 0, 'a crew member without marketing reads nothing');
commit;

begin;
set local role authenticated;
select tw.as_user(:'outsider');
select tw.check((select count(*) from public.assistant_campaign_renditions where project_id = :'project') = 0, 'an outsider reads nothing');
commit;

-- A rendition row is checked: sensible size, and only ever a picture in its own project's folder.
begin;
select tw.expect_error(format(
  'insert into public.assistant_campaign_renditions (project_id, company_id, path, file_version, storage_path, width, height, bytes) values (%L, %L, ''pieces/other.html'', 1, %L, 1080, 1080, 40000)',
  :'project', :'co', :'co' || '/clients/someone/license.jpg'), 'a rendition is never another of the business''s files');
select tw.expect_error(format(
  'insert into public.assistant_campaign_renditions (project_id, company_id, path, file_version, storage_path, width, height, bytes) values (%L, %L, ''pieces/bad.html'', 1, ''../escape.jpg'', 1080, 1080, 40000)',
  :'project', :'co'), 'a rendition path cannot escape');
select tw.expect_error(format(
  'insert into public.assistant_campaign_renditions (project_id, company_id, path, file_version, storage_path, width, height, bytes) values (%L, %L, ''pieces/bad.html'', 1, %L, 1080, 1080, 20)',
  :'project', :'co', :'co' || '/assistant-projects/' || :'project' || '/renditions/pieces-bad.html-v1.jpg'), 'a rendition is never a few bytes');
commit;

-- The designed email body is bounded.
begin;
select tw.expect_error(format(
  'insert into public.campaigns (company_id, name, subject, html_body) values (%L, ''x'', ''x'', repeat(''x'', 100001))',
  :'co'), 'the designed body is bounded');
commit;

-- Scheduled prompts: the owner inserts their own; office reads only what they're allowed.
begin;
set local role authenticated;
select tw.as_user(:'owner');
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit, time_of_day)
values (:'co', :'owner', 'write the weekly push', 'America/New_York', now() + interval '1 hour', 'week', '08:00')
returning id as weekly \gset
select tw.check(tw.error_of(format(
  'insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at) values (%L, %L, ''someone elses'', ''America/New_York'', now())',
  :'co', :'office')) <> 'none', 'nobody schedules a prompt as someone else');
commit;

begin;
set local role authenticated;
select tw.as_user(:'office');
select tw.check((select count(*) from public.assistant_scheduled_prompts where id = :'weekly') = 0, 'an office member does not read another member''s prompt');
select tw.check(tw.changed(format('update public.assistant_scheduled_prompts set active = false where id = %L', :'weekly')) = 0, 'an office member does not change another member''s prompt');
commit;

begin;
set local role authenticated;
select tw.as_user(:'owner');
select tw.check((select count(*) from public.assistant_scheduled_prompts where id = :'weekly') = 1, 'the owner reads their own prompt');
select tw.check(tw.changed(format('update public.assistant_scheduled_prompts set active = false where id = %L', :'weekly')) = 1, 'the owner changes their own prompt');
update public.assistant_scheduled_prompts set active = true where id = :'weekly';
commit;

-- The claim: a due recurring prompt fires once, moving a week on in its own timezone; a one-time
-- one turns itself off; one not due yet is left alone.
begin;
update public.assistant_scheduled_prompts set fire_at = now() - interval '2 minutes' where id = :'weekly';
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at)
values (:'co', :'owner', 'just once', 'America/New_York', now() - interval '2 minutes')
returning id as once \gset
insert into public.assistant_scheduled_prompts (company_id, user_id, prompt, timezone, fire_at, every_unit)
values (:'co', :'owner', 'later', 'America/New_York', now() + interval '1 day', 'day')
returning id as later \gset
commit;

begin;
create temporary table claimed as select * from public.assistant_prompts_claim(20);
select tw.check((select count(*) from claimed) = 2, 'the two due prompts are claimed');
select tw.check((select active from public.assistant_scheduled_prompts where id = :'weekly'), 'the repeating prompt stays on');
select tw.check((select fire_at > now() + interval '6 days' from public.assistant_scheduled_prompts where id = :'weekly'), 'the repeating prompt moves a week on');
select tw.check((select not active from public.assistant_scheduled_prompts where id = :'once'), 'the one-time prompt turns itself off');
select tw.check((select last_fired_at is not null from public.assistant_scheduled_prompts where id = :'once'), 'the firing is written down');
select tw.check((select count(*) from public.assistant_prompts_claim(20)) = 0, 'nothing is due twice');
select tw.check((select fire_at > now() from public.assistant_scheduled_prompts where id = :'later'), 'a prompt not due is left alone');
rollback;

drop schema tw cascade;
\echo 'assistant campaigns tests passed'
