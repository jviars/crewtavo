-- Website versions, publishes and sites: a snapshot freezes the publishable files without freezing
-- live records; a project can have only one publish going and one live; versions and publishes are
-- append-only to the team; and a change to the records behind a live slot debounces a refresh.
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

\set owner '8a000000-0000-0000-0000-000000000001'
\set office '8a000000-0000-0000-0000-000000000002'
\set crew '8a000000-0000-0000-0000-000000000003'
\set outsider '8a000000-0000-0000-0000-000000000004'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'owner', 'owner@websites.test', '{"full_name": "Ora Owner"}'),
  (:'office', 'office@websites.test', '{"full_name": "Paz Office"}'),
  (:'crew', 'crew@websites.test', '{"full_name": "Cy Crew"}'),
  (:'outsider', 'outside@websites.test', '{"full_name": "Eve Outside"}');

begin;
set local role authenticated;
select tw.as_user(:'owner');
select public.create_company('Website Landscaping', 'landscaping') as co \gset
commit;

insert into public.companies (id, name, slug) values
  ('8a000000-0000-0000-0000-0000000000c2', 'Other Landscaping', 'other-landscaping');
insert into public.memberships (company_id, user_id, role) values
  (:'co', :'office', 'office'),
  (:'co', :'crew', 'field_crew');

-- A shared website, an owner's private one, a scratch project and another company's website.
begin;
set local role authenticated;
select tw.as_user(:'owner');
insert into public.assistant_projects (id, company_id, user_id, kind, personal, title) values
  ('8a000000-0000-0000-0000-000000000010', :'co', :'owner', 'website', false, 'Company website'),
  ('8a000000-0000-0000-0000-000000000011', :'co', :'owner', 'website', true, 'Ora''s draft website'),
  ('8a000000-0000-0000-0000-000000000012', :'co', :'owner', 'scratch', false, 'Notes'),
  ('8a000000-0000-0000-0000-000000000013', :'co', :'owner', 'website', false, 'Empty website');
commit;

-- Another company's website, written past RLS only so foreign keys can be tried against it.
insert into public.assistant_projects (id, company_id, user_id, kind, personal, title) values
  ('8a000000-0000-0000-0000-0000000000d0', '8a000000-0000-0000-0000-0000000000c2', :'owner', 'website', false, 'Other website');
\set project '8a000000-0000-0000-0000-000000000010'
\set own_project '8a000000-0000-0000-0000-000000000011'
\set scratch '8a000000-0000-0000-0000-000000000012'
\set empty_project '8a000000-0000-0000-0000-000000000013'
\set other_project '8a000000-0000-0000-0000-0000000000d0'

-- Current project files and the frames that say which HTML is a website page. Written directly, as
-- the server does after the board/file functions have checked them.
insert into public.assistant_project_files (id, project_id, company_id, path, kind, content, storage_path, version, size_bytes) values
  ('8a000000-0000-0000-0000-000000000101', :'project', :'co', 'index.html', 'text', '<html><body><h1>Home</h1></body></html>', null, 3, 45),
  ('8a000000-0000-0000-0000-000000000102', :'project', :'co', 'site.css', 'text', 'body { color: #222; }', null, 2, 23),
  ('8a000000-0000-0000-0000-000000000103', :'project', :'co', 'about.html', 'text', '<html><body><h1>About</h1></body></html>', null, 1, 46),
  ('8a000000-0000-0000-0000-000000000104', :'project', :'co', 'draft.html', 'text', '<html><body><h1>Draft</h1></body></html>', null, 1, 46),
  ('8a000000-0000-0000-0000-000000000105', :'project', :'co', 'directions/one.html', 'text', '<html><body><h1>Direction</h1></body></html>', null, 1, 50),
  ('8a000000-0000-0000-0000-000000000106', :'project', :'co', 'deleted.html', 'text', '<html><body><h1>Gone</h1></body></html>', null, 1, 44),
  ('8a000000-0000-0000-0000-000000000107', :'project', :'co', 'pictures/hero.jpg', 'picture', null, :'co' || '/assistant-projects/' || :'project' || '/pictures/hero.jpg', 1, 1000);
update public.assistant_project_files set deleted = true, content = null where id = '8a000000-0000-0000-0000-000000000106';
insert into public.assistant_board_frames (project_id, company_id, path, kind, title, x, y, width, height, created_by) values
  (:'project', :'co', 'about.html', 'website', 'About page', 0, 0, 1440, 900, :'owner'),
  (:'project', :'co', 'draft.html', 'design', 'Draft direction', 1500, 0, 1440, 900, :'owner');

-- Marketing staff can snapshot the shared website. The snapshot keeps every live file, but only a
-- website frame (or an HTML file that is no frame and not a direction) is marked for publishing.
begin;
set local role authenticated;
select tw.as_user(:'office');
select (public.assistant_website_snapshot(:'project')).id as snap1 \gset
select tw.check((select version from public.assistant_website_versions where id = :'snap1') = 1, 'the first snapshot is version one');
select tw.check((select created_by from public.assistant_website_versions where id = :'snap1') = :'office', 'and says who asked for it');
select tw.check((select source_hash from public.assistant_website_versions where id = :'snap1') ~ '^[0-9a-f]{64}$', 'with a source hash');
select tw.check((select files -> 'index.html' ->> 'kind' from public.assistant_website_versions where id = :'snap1') = 'page'
  and (select (files -> 'index.html' ->> 'publish')::boolean from public.assistant_website_versions where id = :'snap1'),
  'an unframed HTML page publishes');
select tw.check((select (files -> 'about.html' ->> 'publish')::boolean from public.assistant_website_versions where id = :'snap1'),
  'a website frame publishes too');
select tw.check(not (select (files -> 'draft.html' ->> 'publish')::boolean from public.assistant_website_versions where id = :'snap1'),
  'a design frame does not');
select tw.check(not (select (files -> 'directions/one.html' ->> 'publish')::boolean from public.assistant_website_versions where id = :'snap1'),
  'nor does a design direction');
select tw.check((select files -> 'site.css' ->> 'kind' from public.assistant_website_versions where id = :'snap1') = 'stylesheet', 'the stylesheet is kept as a stylesheet');
select tw.check((select files -> 'pictures/hero.jpg' ->> 'storage_path' from public.assistant_website_versions where id = :'snap1') like '%/pictures/hero.jpg', 'and the picture keeps its storage path');
select tw.check(not (select files ? 'deleted.html' from public.assistant_website_versions where id = :'snap1'), 'a deleted file is not in the snapshot');
select (public.assistant_website_snapshot(:'project')).id as snap_same \gset
select tw.check((select source_hash from public.assistant_website_versions where id = :'snap_same') = (select source_hash from public.assistant_website_versions where id = :'snap1'),
  'the same files hash the same');
update public.assistant_project_files set content = '<html><body><h1>Home again</h1></body></html>', version = 4 where id = '8a000000-0000-0000-0000-000000000101';
select (public.assistant_website_snapshot(:'project')).id as snap2 \gset
select tw.check((select version from public.assistant_website_versions where id = :'snap2') = 3, 'the next snapshot is the next version');
select tw.check((select source_hash from public.assistant_website_versions where id = :'snap2') <> (select source_hash from public.assistant_website_versions where id = :'snap1'),
  'changed files hash differently');
select tw.check((select files -> 'index.html' ->> 'content' from public.assistant_website_versions where id = :'snap1') = '<html><body><h1>Home</h1></body></html>',
  'but the first version keeps the exact earlier text');
select tw.expect_error(format('select public.assistant_website_snapshot(%L)', :'scratch'), 'a scratch project can''t be a website version');
select tw.expect_error(format('select public.assistant_website_snapshot(%L)', :'empty_project'), 'a website with no publishable page can''t be published');
commit;

-- Field crew and people outside the company can't make a version at all, now the snapshot runs
-- with the table owner's rights and checks the caller itself.
begin;
set local role authenticated;
select tw.as_user(:'crew');
select tw.expect_error(format('select public.assistant_website_snapshot(%L)', :'project'), 'field crew can''t snapshot the website');
select tw.as_user(:'outsider');
select tw.expect_error(format('select public.assistant_website_snapshot(%L)', :'project'), 'nor can someone outside the company');
rollback;

-- A project file's stored picture is always in that project's own folder of the files bucket, so
-- nothing written straight through the API can point a published website at another company's
-- files, or at this company's own invoices. The picture function itself still works.
begin;
set local role authenticated;
select tw.as_user(:'office');
select tw.expect_error(format($$insert into public.assistant_project_files (project_id, company_id, path, kind, storage_path, version, size_bytes) values (%L, %L, 'pictures/stolen.jpg', 'picture', %L, 1, 10)$$,
  :'project', :'co', '8a000000-0000-0000-0000-0000000000c2/assistant-projects/' || :'other_project' || '/hero.jpg'),
  'a picture row can''t point at another company''s files');
select tw.expect_error(format($$update public.assistant_project_files set storage_path = %L where id = '8a000000-0000-0000-0000-000000000107'$$, :'co' || '/invoices/inv-1.pdf'),
  'or be moved onto this company''s invoices');
select tw.expect_error(format($$update public.assistant_project_files set storage_path = %L where id = '8a000000-0000-0000-0000-000000000107'$$, :'co' || '/assistant-projects/' || :'project' || '/../../invoices/inv-1.pdf'),
  'or climb out of the project''s folder');
select tw.expect_error(format($$update public.assistant_project_files set storage_path = %L where id = '8a000000-0000-0000-0000-000000000107'$$, :'co' || '/assistant-projects/' || :'empty_project' || '/hero.jpg'),
  'or borrow another project''s pictures');
select tw.expect_error(format($$update public.assistant_project_files set storage_path = %L where id = '8a000000-0000-0000-0000-000000000101'$$, '8a000000-0000-0000-0000-0000000000c2/x.jpg'),
  'and a text file can''t carry a stray storage path either');
select tw.check((public.assistant_project_picture_change(:'project', 'pictures/second.jpg', :'co' || '/assistant-projects/' || :'project' || '/second.jpg', 2000) ->> 'version')::int = 1,
  'while a picture in the project''s own folder is still written');
rollback;

-- Composite keys stop a row quietly pointing across projects or companies.
select tw.expect_error(format($$insert into public.assistant_website_versions (project_id, company_id, version, files, source_hash) values (%L, %L, 9, '{}', '%s')$$, :'project', '8a000000-0000-0000-0000-0000000000c2', repeat('a', 64)),
  'a version can''t belong to one project and another company');
insert into public.assistant_website_versions (id, project_id, company_id, version, files, source_hash) values
  ('8a000000-0000-0000-0000-000000000201', :'other_project', '8a000000-0000-0000-0000-0000000000c2', 1, '{"index.html":{"kind":"page","publish":true}}', repeat('b', 64));
select tw.expect_error(format($$insert into public.assistant_website_publishes (project_id, company_id, version_id) values (%L, %L, %L)$$, :'project', :'co', '8a000000-0000-0000-0000-000000000201'),
  'a publish can''t use another project''s version');

-- One active publish and one live publish per project, and terminal/started states carry their times.
insert into public.assistant_website_publishes (id, project_id, company_id, version_id, state, started_at, finished_at) values
  ('8a000000-0000-0000-0000-000000000301', :'project', :'co', :'snap1', 'live', now() - interval '2 minutes', now() - interval '1 minute');
select tw.expect_error(format($$insert into public.assistant_website_publishes (project_id, company_id, version_id, state, started_at, finished_at) values (%L, %L, %L, 'live', now(), now())$$, :'project', :'co', :'snap2'),
  'a second live publish is refused');
begin;
insert into public.assistant_website_publishes (project_id, company_id, version_id, state, started_at) values
  (:'project', :'co', :'snap2', 'going', now());
select tw.expect_error(format($$insert into public.assistant_website_publishes (project_id, company_id, version_id, state, started_at) values (%L, %L, %L, 'going', now())$$, :'project', :'co', :'snap2'),
  'a publish already going leaves no room for another active one');
rollback;
select tw.expect_error(format($$insert into public.assistant_website_publishes (project_id, company_id, version_id, state, started_at) values (%L, %L, %L, 'live', now())$$, :'project', :'co', :'snap2'),
  'a live publish needs when it finished');
select tw.expect_error(format($$insert into public.assistant_website_publishes (project_id, company_id, version_id, state) values (%L, %L, %L, 'going')$$, :'project', :'co', :'snap2'),
  'and a going publish needs when it started');

-- The site's one row points only at a publish of the same project. A second website can carry one too.
insert into public.assistant_website_sites (project_id, company_id, railway_service_id, railway_domain, live_publish_id) values
  (:'project', :'co', 'svc-website-one', 'site-one.up.railway.app', '8a000000-0000-0000-0000-000000000301');
insert into public.assistant_website_versions (id, project_id, company_id, version, files, source_hash) values
  ('8a000000-0000-0000-0000-000000000202', :'own_project', :'co', 1, '{"index.html":{"kind":"page","publish":true}}', repeat('c', 64));
insert into public.assistant_website_publishes (id, project_id, company_id, version_id, state, started_at, finished_at) values
  ('8a000000-0000-0000-0000-000000000302', :'own_project', :'co', '8a000000-0000-0000-0000-000000000202', 'live', now() - interval '2 minutes', now() - interval '1 minute');
insert into public.assistant_website_sites (project_id, company_id, live_publish_id) values
  (:'own_project', :'co', '8a000000-0000-0000-0000-000000000302');
select tw.expect_error(format($$insert into public.assistant_website_sites (project_id, company_id, live_publish_id) values (%L, %L, %L)$$, :'empty_project', :'co', '8a000000-0000-0000-0000-000000000301'),
  'a site can''t point at another project''s publish');
select tw.expect_error($$insert into public.assistant_website_sites (project_id, company_id, railway_service_id) values ('8a000000-0000-0000-0000-000000000013', '8a000000-0000-0000-0000-0000000000c2', 'svc-other')$$,
  'or belong to another company');

-- What the team can read and write. Versions and publishes are append-only: nobody using the app
-- rewrites history, and the server's key alone moves states or writes the publishing row.
begin;
set local role authenticated;
select tw.as_user(:'office');
select tw.check((select count(*) from public.assistant_website_versions where project_id = :'project') = 3, 'the office reads the shared website''s versions');
select tw.check((select count(*) from public.assistant_website_publishes where project_id = :'project') = 1, 'and its publishes');
select tw.check((select count(*) from public.assistant_website_sites where project_id = :'project') = 1, 'and its publishing row');
select tw.check((select count(*) from public.assistant_website_versions where project_id = :'own_project') = 0, 'but not Ora''s private website');
select tw.expect_error(format($$insert into public.assistant_website_versions (project_id, company_id, version, files, source_hash) values (%L, %L, 8, '{"pictures/x.jpg":{"kind":"picture","storage_path":"8a000000-0000-0000-0000-0000000000c2/invoices/one.pdf"}}', '%s')$$, :'project', :'co', repeat('d', 64)),
  'Marketing can''t write a version by hand: only the snapshot makes one, from the project''s own files');
select tw.expect_error(format($$insert into public.assistant_website_publishes (project_id, company_id, version_id, automatic, queued_by) values (%L, %L, %L, true, %L)$$, :'project', :'co', :'snap2', :'office'),
  'but not write an automatic refresh themselves');
select tw.expect_error(format($$insert into public.assistant_website_publishes (project_id, company_id, version_id, state, started_at, finished_at, queued_by) values (%L, %L, %L, 'live', now(), now(), %L)$$, :'project', :'co', :'snap2', :'office'),
  'or write a live publish without Railway');
select tw.check(tw.changed(format($$insert into public.assistant_website_publishes (project_id, company_id, version_id, queued_by) values (%L, %L, %L, %L)$$, :'project', :'co', :'snap2', :'office')) = 1,
  'and ask for a publish');
select tw.expect_error(format($$insert into public.assistant_website_publishes (project_id, company_id, version_id) values (%L, %L, %L)$$, :'empty_project', :'co', :'snap2'),
  'or queue a publish through the wrong project''s version');
select tw.expect_error(format('update public.assistant_website_versions set files = %L where id = %L', '{}', :'snap1'),
  'a written version can''t be rewritten');
select tw.expect_error(format('delete from public.assistant_website_publishes where id = %L', '8a000000-0000-0000-0000-000000000301'),
  'nor can a publish be erased');
select tw.expect_error(format('update public.assistant_website_publishes set state = %L where id = %L', 'failed', '8a000000-0000-0000-0000-000000000301'),
  'or its state be moved by the team');
select tw.check(not has_table_privilege('authenticated', 'public.assistant_website_versions', 'insert')
  and not has_table_privilege('authenticated', 'public.assistant_website_versions', 'update')
  and not has_table_privilege('authenticated', 'public.assistant_website_versions', 'delete')
  and not has_table_privilege('authenticated', 'public.assistant_website_publishes', 'update')
  and not has_table_privilege('authenticated', 'public.assistant_website_publishes', 'delete')
  and not has_table_privilege('authenticated', 'public.assistant_website_sites', 'insert')
  and not has_table_privilege('authenticated', 'public.assistant_website_sites', 'update')
  and not has_table_privilege('authenticated', 'public.assistant_website_sites', 'delete'),
  'and Postgres itself keeps those rows append-only');
select tw.expect_error(format($$insert into public.assistant_website_sites (project_id, company_id) values (%L, %L)$$, :'empty_project', :'co'),
  'and the site row stays the server''s to write');
select tw.as_user(:'crew');
select tw.check((select count(*) from public.assistant_website_versions) = 0 and (select count(*) from public.assistant_website_publishes) = 0 and (select count(*) from public.assistant_website_sites) = 0,
  'field crew don''t read website publishing: it is Marketing work');
select tw.as_user(:'outsider');
select tw.check((select count(*) from public.assistant_website_versions) = 0 and (select count(*) from public.assistant_website_sites) = 0,
  'someone outside the company sees none of it');
rollback;

-- The live-slot debounce. A service change puts the refresh two minutes out; an unrelated company
-- column doesn't, and a row with no live publish isn't scheduled. Every record family named in the
-- migration has the same trigger attached.
update public.assistant_website_sites set republish_after = null where project_id = :'project';
insert into public.services (company_id, name, unit_price) values (:'co', 'Weekly mowing', 95);
select tw.check((select republish_after between now() + interval '1 minute' and now() + interval '3 minutes' from public.assistant_website_sites where project_id = :'project'),
  'a service change schedules a refresh a couple of minutes out');
update public.assistant_website_sites set republish_after = null where project_id = :'project';
update public.companies set timezone = 'America/Chicago' where id = :'co';
select tw.check((select republish_after is null from public.assistant_website_sites where project_id = :'project'),
  'a company column the website doesn''t read doesn''t schedule one');
update public.companies set address = '{"line1": "10 Main Street", "city": "Riverbend"}', email = 'office@websites.test' where id = :'co';
select tw.check((select republish_after is null from public.assistant_website_sites where project_id = :'project'),
  'nor does the street address or email, which the website never carries');
update public.companies set phone = '555-0100' where id = :'co';
select tw.check((select republish_after between now() + interval '1 minute' and now() + interval '3 minutes' from public.assistant_website_sites where project_id = :'project'),
  'a company detail clients see does');
-- What isn't on the website doesn't schedule a refresh, however the row is touched: a stranger's
-- form post (the bots it turned away, how its check went), a part's cost or barcode, a price saved
-- unchanged, the company's name saved as it was, a review sync's bookkeeping. A price change does.
insert into public.website_forms (id, company_id, name, kind, bot_check, key) values
  ('8a000000-0000-0000-0000-000000000401', :'co', 'Contact us', 'contact', 'script', 'form0401key');
insert into public.services (id, company_id, name, unit_price, unit_cost) values
  ('8a000000-0000-0000-0000-000000000501', :'co', 'Mulch', 60, 20);
update public.assistant_website_sites set republish_after = null where project_id = :'project';
select public.website_form_blocked('8a000000-0000-0000-0000-000000000401');
select public.website_form_check_noted('8a000000-0000-0000-0000-000000000401', 'script', 'form0401key', true);
select public.website_form_check_noted('8a000000-0000-0000-0000-000000000401', 'script', 'form0401key', false);
select tw.check((select bots_blocked = 1 and bot_check_missed = 1 from public.website_forms where id = '8a000000-0000-0000-0000-000000000401'),
  'a form post is counted on its form');
select tw.check((select republish_after is null from public.assistant_website_sites where project_id = :'project'),
  'but a stranger''s form post doesn''t rebuild the website');
update public.services set unit_cost = 25 where id = '8a000000-0000-0000-0000-000000000501';
update public.services set barcode = 'MULCH-01' where id = '8a000000-0000-0000-0000-000000000501';
update public.services set unit_price = 60, name = 'Mulch' where id = '8a000000-0000-0000-0000-000000000501';
select tw.check((select republish_after is null from public.assistant_website_sites where project_id = :'project'),
  'nor does a part''s cost or barcode, or a price saved as it was');
update public.companies set name = name, timezone = 'America/Denver' where id = :'co';
select tw.check((select republish_after is null from public.assistant_website_sites where project_id = :'project'),
  'nor the company''s name saved unchanged beside a column the website doesn''t read');
update public.website_forms set name = 'Ask us anything' where id = '8a000000-0000-0000-0000-000000000401';
select tw.check((select republish_after is not null from public.assistant_website_sites where project_id = :'project'),
  'a form''s name, which the website carries, does');
update public.assistant_website_sites set republish_after = null where project_id = :'project';
update public.services set unit_price = 65 where id = '8a000000-0000-0000-0000-000000000501';
select tw.check((select republish_after between now() + interval '1 minute' and now() + interval '3 minutes' from public.assistant_website_sites where project_id = :'project'),
  'and a price change does');

select tw.check((select count(*)
  from pg_trigger
  where tgrelid in ('public.services'::regclass, 'public.zones'::regclass, 'public.showcases'::regclass, 'public.showcase_photos'::regclass, 'public.reviews'::regclass,
    'public.review_syncs'::regclass, 'public.website_forms'::regclass, 'public.website_form_turnstile'::regclass, 'public.intake_forms'::regclass, 'public.promo_codes'::regclass, 'public.companies'::regclass)
    and tgname like 'assistant_websites_%') = 11,
  'every live-slot record family debounces the same way');

-- A website remembers the board it was designed on: only one of its own business's, and deleting the
-- board leaves the website and its pages where they are.
begin;
set local role authenticated;
select tw.as_user(:'owner');
insert into public.assistant_projects (id, company_id, user_id, kind, personal, title) values
  ('8a000000-0000-0000-0000-000000000020', :'co', :'owner', 'board', false, 'Spring look');
insert into public.assistant_projects (id, company_id, user_id, kind, personal, title, design_project_id) values
  ('8a000000-0000-0000-0000-000000000021', :'co', :'owner', 'website', false, 'Spring look website', '8a000000-0000-0000-0000-000000000020');
select tw.expect_error(format('update public.assistant_projects set design_project_id = %L where id = %L', :'other_project', '8a000000-0000-0000-0000-000000000021'),
  'a website can''t be linked to another business''s board');
commit;
begin;
set local role authenticated;
select tw.as_user(:'office');
select tw.check((select design_project_id from public.assistant_projects where id = '8a000000-0000-0000-0000-000000000021') = '8a000000-0000-0000-0000-000000000020',
  'a teammate sees which board a shared website came from');
commit;
delete from public.assistant_projects where id = '8a000000-0000-0000-0000-000000000020';
select tw.check((select design_project_id is null and company_id = :'co' and title = 'Spring look website' from public.assistant_projects where id = '8a000000-0000-0000-0000-000000000021'),
  'deleting the board leaves its website, without the link');

drop schema tw cascade;
\echo 'All assistant website tests passed.'
