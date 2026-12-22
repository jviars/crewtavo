-- Board projects and their comments: the person who owns a private board keeps it to themselves; a
-- shared board is the team's to read, while only marketing people shape it. Scratch projects keep the
-- narrower owner-or-admin writing rule they had before. Pictures keep their storage paths inside the
-- project's own folder, and every replacement is a restore point. A frame's HTML and canvas row are written together.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tb;
grant usage on schema tb to authenticated, service_role;
create function tb.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tb.error_of(p_sql text) returns text language plpgsql as $$
begin
  begin execute p_sql; exception when others then return sqlstate || ': ' || sqlerrm; end;
  return 'none';
end $$;
create function tb.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
declare v text;
begin
  v := tb.error_of(p_sql);
  if v = 'none' then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - % (%)', p_what, v;
end $$;
create function tb.as_user(p_user uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
create function tb.changed(p_sql text) returns integer language plpgsql as $$
declare n integer;
begin
  execute p_sql;
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on all functions in schema tb to authenticated, service_role;

\set owner '7b0a0000-0000-0000-0000-000000000001'
\set office '7b0a0000-0000-0000-0000-000000000002'
\set crew '7b0a0000-0000-0000-0000-000000000003'
\set outsider '7b0a0000-0000-0000-0000-000000000004'
insert into auth.users (id, email, raw_user_meta_data) values
  (:'owner', 'owner@boards.test', '{"full_name": "Ora Owner"}'),
  (:'office', 'office@boards.test', '{"full_name": "Paz Office"}'),
  (:'crew', 'crew@boards.test', '{"full_name": "Cy Crew"}'),
  (:'outsider', 'outside@boards.test', '{"full_name": "Eve Outside"}');

begin;
set local role authenticated;
select tb.as_user(:'owner');
select public.create_company('Board Roofing', 'roofing') as co \gset
commit;

insert into public.companies (id, name, slug) values
  ('7b0a0000-0000-0000-0000-0000000000c2', 'Other Roofing', 'other-roofing');
insert into public.memberships (company_id, user_id, role) values
  (:'co', :'office', 'office'),
  (:'co', :'crew', 'field_crew');
insert into public.assistant_chats (id, company_id, user_id, title) values
  ('7b0a1000-0000-0000-0000-000000000001', :'co', :'owner', 'Design chat');

-- Ora starts one shared board, one board of her own, and an ordinary shared scratch project.
begin;
set local role authenticated;
select tb.as_user(:'owner');
insert into public.assistant_projects (company_id, user_id, chat_id, kind, personal, title) values
  (:'co', :'owner', '7b0a1000-0000-0000-0000-000000000001', 'scratch', true, 'Chat files'),
  (:'co', :'owner', '7b0a1000-0000-0000-0000-000000000001', 'board', true, 'Chat board');
select tb.check((select count(*) from public.assistant_projects where chat_id = '7b0a1000-0000-0000-0000-000000000001') = 2,
  'a chat keeps its scratch project beside its board');
savepoint more_boards;
insert into public.assistant_projects (company_id, user_id, chat_id, kind, personal, title) values
  (:'co', :'owner', '7b0a1000-0000-0000-0000-000000000001', 'board', true, 'Another board'),
  (:'co', :'owner', '7b0a1000-0000-0000-0000-000000000001', 'campaign', true, 'A campaign'),
  (:'co', :'owner', '7b0a1000-0000-0000-0000-000000000001', 'campaign', true, 'Another campaign'),
  (:'co', :'owner', '7b0a1000-0000-0000-0000-000000000001', 'website', true, 'A website'),
  (:'co', :'owner', '7b0a1000-0000-0000-0000-000000000001', 'website', true, 'Another website');
select tb.check((select count(*) from public.assistant_projects where chat_id = '7b0a1000-0000-0000-0000-000000000001') = 7,
  'and every board, campaign and website the conversation makes stays tied to it');
rollback to savepoint more_boards;
select tb.expect_error(format('insert into public.assistant_projects (company_id, user_id, chat_id, kind, personal, title) values (%L, %L, %L, %L, true, %L)', :'co', :'owner', '7b0a1000-0000-0000-0000-000000000001', 'scratch', 'More files'),
  'but its scratch files are one project');
insert into public.assistant_projects (company_id, user_id, kind, personal, title) values
  (:'co', :'owner', 'board', false, 'Spring postcard') returning id as board \gset
insert into public.assistant_projects (company_id, user_id, kind, personal, title) values
  (:'co', :'owner', 'board', true, 'Ora''s own board') returning id as own_board \gset
insert into public.assistant_projects (company_id, user_id, kind, personal, title) values
  (:'co', :'owner', 'scratch', false, 'Shared notes') returning id as scratch \gset
select (public.assistant_board_frame_change(:'board', 'index.html', 'Direction one', 'design', 'Main', 0, 0, 1440, 900, '<html><body><h1 id="headline">Spring tune-up</h1><img id="hero" src="crewtavo:file/7b0a0000-0000-0000-0000-0000000000aa"></body></html>', null, 10, 0) -> 'frame' ->> 'id')::uuid as frame1 \gset
update public.assistant_board_frames set picked = true where id = :'frame1';
select tb.expect_error(format('insert into public.assistant_board_frames (project_id, company_id, path, kind, title, x, y, width, height, picked, created_by) values (%L, %L, %L, %L, %L, 200, 0, 1440, 900, true, %L)', :'board', :'co', 'second.html', 'design', 'Direction two', :'owner'),
  'a board has one picked design, not two');
insert into public.assistant_board_frames (project_id, company_id, path, kind, title, x, y, width, height, created_by) values
  (:'board', :'co', 'mobile.html', 'design', 'Phone size', 1600, 0, 390, 844, :'owner') returning id as frame2 \gset
insert into public.assistant_board_comments (project_id, company_id, frame_id, file_path, selector, kind, body, author_user_id) values
  (:'board', :'co', :'frame1', 'index.html', '#headline', 'comment', 'Make this warmer', :'owner') returning id as comment1 \gset
insert into public.assistant_board_comments (project_id, company_id, x, y, kind, body, author_user_id) values
  (:'board', :'co', 120, 180, 'sticky', 'Use the blue from the van', :'owner') returning id as sticky1 \gset
commit;

-- The files the frames point at. They are stored by the server, so these rows are written past RLS.
insert into storage.objects (bucket_id, name, owner, metadata) values
  ('files', :'co' || '/assistant-projects/' || :'board' || '/pictures/hero.jpg', null, '{"size": 1000, "mimetype": "image/jpeg"}'),
  ('files', :'co' || '/assistant-projects/' || :'own_board' || '/pictures/private.jpg', null, '{"size": 1000, "mimetype": "image/jpeg"}'),
  ('files', :'co' || '/assistant-projects/not-a-project/pictures/planted.jpg', null, '{"size": 1000, "mimetype": "image/jpeg"}');

-- Reading and writing by level.
begin;
set local role authenticated;
select tb.as_user(:'office');
select tb.check((select array_agg(title order by title) from public.assistant_projects) = '{"Shared notes","Spring postcard"}',
  'the office reads a shared board and shared scratch project, not Ora''s own board');
select tb.check((select count(*) from public.assistant_board_frames) = 2 and (select count(*) from public.assistant_board_comments) = 2,
  'and reads the shared board''s frames and notes');
select tb.check(tb.changed(format('insert into public.assistant_board_frames (project_id, company_id, path, kind, title, x, y, width, height, created_by) values (%L, %L, %L, %L, %L, 3200, 0, 1080, 1080, %L)', :'board', :'co', 'square.html', 'piece', 'Postcard front', :'office')) = 1,
  'the office, which has Marketing, adds a frame');
select tb.check(tb.changed(format('update public.assistant_board_comments set state = %L, sent_to_tavo = true where id = %L', 'done', :'comment1')) = 1,
  'and can mark a note on it done, or send it to Tavo');
select tb.expect_error(format('insert into public.assistant_board_comments (project_id, company_id, frame_id, file_path, kind, body, author_user_id) values (%L, %L, %L, %L, %L, %L, %L)', :'board', :'co', :'frame1', 'index.html', 'comment', 'Signed by the owner', :'owner'),
  'but not sign it as someone else');
select tb.expect_error(format('update public.assistant_board_frames set company_id = %L where id = %L', '7b0a0000-0000-0000-0000-0000000000c2', :'frame1'),
  'a frame can''t be moved under another company');
select tb.expect_error(format('update public.assistant_board_comments set company_id = %L where id = %L', '7b0a0000-0000-0000-0000-0000000000c2', :'comment1'),
  'nor can a note');
select tb.expect_error(format('update public.assistant_project_files set company_id = %L where project_id = %L and path = %L', '7b0a0000-0000-0000-0000-0000000000c2', :'board', 'index.html'),
  'nor can a file');
select tb.check(tb.changed(format('update public.assistant_projects set title = %L where id = %L', 'Moved notes', :'scratch')) = 0,
  'a shared scratch project still isn''t theirs to change');
select tb.expect_error(format('insert into public.assistant_projects (company_id, user_id, kind, personal, title) values (%L, %L, %L, false, %L)', :'co', :'office', 'scratch', 'Office notes'),
  'or start one for everyone');
select tb.check((select count(*) from storage.objects where name like '%/assistant-projects/%' and name not like '%not-a-project%') = 1,
  'and opens pictures on the shared board, not the private one');
select tb.expect_error(format('insert into storage.objects (bucket_id, name, owner) values (%L, %L, %L)', 'files', :'co' || '/assistant-projects/' || :'board' || '/pictures/direct.jpg', :'office'),
  'while storing one directly stays the server''s work');
rollback;

begin;
set local role authenticated;
select tb.as_user(:'crew');
select tb.check((select count(*) from public.assistant_projects where kind = 'board') = 0 and (select count(*) from public.assistant_board_frames) = 0,
  'field crew don''t read a shared board: it is Marketing work');
select tb.expect_error(format('insert into public.assistant_board_frames (project_id, company_id, path, kind, title, x, y, width, height, created_by) values (%L, %L, %L, %L, %L, 0, 1000, 1080, 1080, %L)', :'board', :'co', 'crew.html', 'piece', 'Crew idea', :'crew'),
  'and can''t draw on it');
select tb.check(tb.changed(format('update public.assistant_board_comments set state = %L where id = %L', 'done', :'comment1')) = 0,
  'or mark its notes done');
select tb.check((select count(*) from storage.objects where name like '%/assistant-projects/%') = 0,
  'or open its pictures');
rollback;

begin;
set local role authenticated;
select tb.as_user(:'outsider');
select tb.check((select count(*) from public.assistant_projects) = 0 and (select count(*) from public.assistant_board_frames) = 0,
  'someone outside the company sees none of it');
rollback;

-- Picture replacement: validation, versions and attribution.
begin;
set local role authenticated;
select tb.as_user(:'owner');
select tb.check((select (public.assistant_project_picture_change(:'board', 'pictures/hero.jpg', :'co' || '/assistant-projects/' || :'board' || '/pictures/hero.jpg', 1000, null) ->> 'version')::integer) = 1,
  'the first picture in the project folder is version one');
select tb.check((select count(*) from public.assistant_project_files where project_id = :'board' and path = 'pictures/hero.jpg' and kind = 'picture' and version = 1) = 1,
  'as a picture row');
select tb.expect_error(format('select public.assistant_project_picture_change(%L, %L, %L, 1000, 0)', :'board', 'pictures/hero.jpg', :'co' || '/assistant-projects/' || :'board' || '/pictures/hero-v2.jpg'),
  'a stale version is refused');
select tb.check((select (public.assistant_project_picture_change(:'board', 'pictures/hero.jpg', :'co' || '/assistant-projects/' || :'board' || '/pictures/hero-v2.jpg', 1200, 1, null, null, null, 'person') ->> 'version')::integer) = 2,
  'the next one, sent by the person, is version two');
select tb.check((select count(*) from public.assistant_project_file_versions where project_id = :'board' and path = 'pictures/hero.jpg' and version = 2 and actor_kind = 'person' and actor_user_id = :'owner') = 1,
  'and its restore point says the person made it');
select tb.expect_error(format('select public.assistant_project_picture_change(%L, %L, %L, 1000, 2)', :'board', 'pictures/hero.jpg', :'co' || '/uploads/elsewhere.jpg'),
  'a picture outside the project folder is refused');
select tb.expect_error(format('select public.assistant_project_picture_change(%L, %L, %L, 1000, 2)', :'board', '../hero.jpg', :'co' || '/assistant-projects/' || :'board' || '/pictures/hero-v3.jpg'),
  'as is a path that climbs out of the project');
select tb.expect_error(format('select public.assistant_project_picture_change(%L, %L, %L, 1000, 2)', :'board', 'index.html', :'co' || '/assistant-projects/' || :'board' || '/pictures/index.jpg'),
  'and an HTML frame can''t become a picture');
select tb.expect_error(format('select public.assistant_project_file_change(%L, %L, %L, %L)', :'board', 'pictures/hero.jpg', 'write', 'not a picture'),
  'a text write can''t overwrite the picture either');
select tb.check((select (public.assistant_project_file_change(:'board', 'pictures/hero.jpg', 'move', null, 'pictures/hero-final.jpg') ->> 'version')::integer) = 3,
  'a picture can move as a file');
select tb.check((select count(*) from public.assistant_project_file_versions where project_id = :'board' and path = 'pictures/hero-final.jpg' and version = 3 and storage_path is not null) = 1,
  'and the move keeps the picture its version points at');
select tb.check((select (public.assistant_project_file_change(:'board', 'pictures/hero-final.jpg', 'delete') ->> 'version')::integer) = 4,
  'or be deleted');
select tb.check((select count(*) from public.assistant_project_file_versions where project_id = :'board' and path = 'pictures/hero-final.jpg' and version = 4 and change = 'delete' and storage_path is not null) = 1,
  'with its delete restore point keeping the picture too');
select tb.expect_error(format('select public.assistant_board_frame_change(%L, %L, %L, %L, %L, 0, 0, 1, 900, %L)', :'board', 'bad.html', 'Bad', 'design', 'Main', '<html><body>bad</body></html>'),
  'a frame outside the board''s size rules is refused');
select tb.check((select count(*) from public.assistant_project_files where project_id = :'board' and path = 'bad.html') = 0,
  'and doesn''t leave its HTML written behind');
update public.assistant_board_frames set meta = '{"note": "keep me"}'::jsonb where id = :'frame1';
select public.assistant_board_frame_change(:'board', 'index.html', 'Direction one', 'design', 'Main', 0, 0, 1440, 900, '<html><body><h1 id="headline">Warmer still</h1></body></html>', null, 9, 1) as rewritten \gset
select tb.check((select meta ->> 'note' from public.assistant_board_frames where id = :'frame1') = 'keep me',
  'rewriting a frame keeps the board metadata already on it');
rollback;

-- Rewriting a frame keeps it where the team put it; a new one with no place goes beside its page's frames.
begin;
set local role authenticated;
select tb.as_user(:'owner');
update public.assistant_board_frames set x = 500, y = 300, page = 'Print', kind = 'postcard' where id = :'frame1';
select public.assistant_board_frame_change(:'board', 'index.html', 'Direction one', null, null, null, null, 1440, 900, '<html><body><h1 id="headline">Warmer</h1></body></html>', 1, 1, 1) as kept \gset
select tb.check((select x = 500 and y = 300 and page = 'Print' and kind = 'postcard' from public.assistant_board_frames where id = :'frame1'),
  'a revised frame keeps its place, page and kind when the writer leaves them out');
select tb.check((select content like '%Warmer%' and version = 2 from public.assistant_project_files where project_id = :'board' and path = 'index.html'),
  'while its HTML is replaced');
select public.assistant_board_frame_change(:'board', 'third.html', 'Direction three', null, null, null, null, 800, 600, '<html><body><h1 id="headline">Three</h1></body></html>') as placed \gset
select tb.check((select x = 1600 + 390 + 80 and y = 0 and page = 'Main' and kind = 'design' from public.assistant_board_frames where project_id = :'board' and path = 'third.html'),
  'a new frame with no place goes to the right of its page''s frames');
select public.assistant_board_frame_change(:'board', 'index.html', 'Direction one', 'design', 'Main', 10, 20, 1440, 900, '<html><body><h1 id="headline">Moved</h1></body></html>', 2) as moved \gset
select tb.check((select x = 10 and y = 20 and page = 'Main' and kind = 'design' from public.assistant_board_frames where id = :'frame1'),
  'and a writer that says where moves it');
rollback;

-- Rows: each thing on a board (a shirt, a card) has a line of its own by name, and a frame keeps what it's for.
begin;
set local role authenticated;
select tb.as_user(:'owner');
select public.assistant_board_frame_change(:'board', 'shirt/one.html', 'Road crew', null, null, null, null, 1200, 1600, '<html><body><h1 id="name">Acme</h1></body></html>', p_row => 'Crew shirt', p_meta => '{"web": false, "inches": [12, 16], "clear": true}') as shirt1 \gset
select tb.check((select x = 0 and y = 900 + 480 and meta ->> 'row' = 'Crew shirt' and meta -> 'inches' = '[12, 16]' from public.assistant_board_frames where project_id = :'board' and path = 'shirt/one.html'),
  'a new row starts under everything on its page, and its frame keeps its inches');
select public.assistant_board_frame_change(:'board', 'shirt/two.html', 'Varsity', null, null, null, null, 1200, 1600, '<html><body><h1 id="name">Acme</h1></body></html>', p_row => 'Crew shirt') as shirt2 \gset
select tb.check((select x = 1280 and y = 1380 from public.assistant_board_frames where project_id = :'board' and path = 'shirt/two.html'),
  'the next of the same row stands beside it');
select public.assistant_board_frame_change(:'board', 'card/one.html', 'Card front', null, null, null, null, 350, 200, '<html><body><h1 id="name">Acme</h1></body></html>', p_row => 'Business card') as card1 \gset
select tb.check((select x = 0 and y = 1380 + 1600 + 480 from public.assistant_board_frames where project_id = :'board' and path = 'card/one.html'),
  'and another thing gets a row below');
select public.assistant_board_frame_change(:'board', 'shirt/one.html', 'Road crew', null, null, null, null, 1200, 1400, '<html><body><h1 id="name">Acme Paving</h1></body></html>', 1, p_meta => '{"web": false, "inches": null, "clear": null}') as shirt3 \gset
select tb.check((select x = 0 and y = 1380 and meta = '{"row": "Crew shirt", "web": false}'::jsonb from public.assistant_board_frames where project_id = :'board' and path = 'shirt/one.html'),
  'drawn again as something else it keeps its row and place, and loses the inches it no longer has');
rollback;

-- A design that comes out bigger makes room: what's below and beside it is never covered.
begin;
set local role authenticated;
select tb.as_user(:'owner');
select string_agg(concat_ws(' ', path, x, y), ',' order by path) as elsewhere from public.assistant_board_frames where project_id = :'board' \gset
select public.assistant_board_frame_change(:'board', 'big/one.html', 'Home page', null, 'Room', null, null, 1440, 1000, '<html><body><h1 id="name">Acme</h1></body></html>', p_row => 'Home page') as r1 \gset
select public.assistant_board_frame_change(:'board', 'big/two.html', 'Home page, bold', null, 'Room', null, null, 1440, 1000, '<html><body><h1 id="name">Acme</h1></body></html>', p_row => 'Home page') as r2 \gset
select public.assistant_board_frame_change(:'board', 'big/shirt.html', 'Road crew', null, 'Room', null, null, 1200, 1400, '<html><body><h1 id="name">Acme</h1></body></html>', p_row => 'Crew shirt') as r3 \gset
select public.assistant_board_frame_change(:'board', 'big/card.html', 'Card', null, 'Room', null, null, 350, 200, '<html><body><h1 id="name">Acme</h1></body></html>', p_row => 'Business card') as r4 \gset
insert into public.assistant_board_comments (project_id, company_id, frame_id, x, y, kind, body, author_user_id)
  select :'board', :'co', id, 1224, 1480, 'sticky', 'In navy', :'owner' from public.assistant_board_frames where project_id = :'board' and path = 'big/shirt.html';
select public.assistant_board_frame_change(:'board', 'big/one.html', 'Home page', null, null, null, null, 1440, 3200, '<html><body><h1 id="name">Longer</h1></body></html>', 1) as r5 \gset
select tb.check((select array_agg(y order by y) = array[0, 0, 3680, 5560]::double precision[] from public.assistant_board_frames where project_id = :'board' and page = 'Room'),
  'a page drawn longer moves the rows below down, each as far apart as it was');
select tb.check((select y = 3680 from public.assistant_board_comments where project_id = :'board' and body = 'In navy'),
  'and the person''s sticky note goes with its design');
select public.assistant_board_frame_change(:'board', 'big/three.html', 'Home page, long', null, 'Room', null, null, 1440, 4000, '<html><body><h1 id="name">Acme</h1></body></html>', p_row => 'Home page') as r6 \gset
select tb.check((select y = 4480 from public.assistant_board_frames where project_id = :'board' and path = 'big/shirt.html'),
  'as does a taller one joining the row');
select public.assistant_board_frame_change(:'board', 'big/one.html', 'Home page', null, null, null, null, 1600, 900, '<html><body><h1 id="name">Wider</h1></body></html>', 2) as r7 \gset
select tb.check((select array_agg(x order by x) = array[0, 1680, 3200]::double precision[] from public.assistant_board_frames where project_id = :'board' and path in ('big/one.html', 'big/two.html', 'big/three.html')),
  'one drawn wider moves its neighbors along');
select tb.check((select x = 0 and y = 4480 from public.assistant_board_frames where project_id = :'board' and path = 'big/shirt.html'),
  'and leaves the rows below where they are');
select public.assistant_board_frame_change(:'board', 'big/one.html', 'Home page', null, null, 0, 0, 1600, 5000, '<html><body><h1 id="name">Placed</h1></body></html>', 3) as r8 \gset
select tb.check((select y = 4480 from public.assistant_board_frames where project_id = :'board' and path = 'big/shirt.html'),
  'a writer that says where it goes moves nothing else');
select tb.check((select string_agg(concat_ws(' ', path, x, y), ',' order by path) = :'elsewhere' from public.assistant_board_frames where project_id = :'board' and page <> 'Room'),
  'and nothing on another page ever moved');
rollback;

-- Shared work can't be taken over or wiped by a teammate: a project keeps its maker, and only the
-- maker decides who sees it; a note keeps its writer, and only the writer changes its words.
begin;
set local role authenticated;
select tb.as_user(:'office');
insert into public.assistant_projects (company_id, user_id, kind, personal, title) values
  (:'co', :'office', 'board', false, 'Office flyer') returning id as office_board \gset
insert into public.assistant_board_comments (project_id, company_id, x, y, kind, body, author_user_id) values
  (:'board', :'co', 40, 40, 'sticky', 'Try the green', :'office') returning id as office_note \gset
select tb.expect_error(format('update public.assistant_projects set personal = true, user_id = %L where id = %L', :'office', :'board'),
  'a teammate can''t take a shared board as their own private one');
select tb.expect_error(format('update public.assistant_projects set personal = true where id = %L', :'board'),
  'nor hide it from the owners and admins');
select tb.expect_error(format('update public.assistant_projects set user_id = %L where id = %L', :'office', :'board'),
  'nor put their name on it');
select tb.expect_error(format('update public.assistant_projects set chat_id = %L where id = %L', '7b0a1000-0000-0000-0000-000000000001', :'board'),
  'nor tie it to a chat');
select tb.check(tb.changed(format('update public.assistant_projects set title = %L where id = %L', 'Spring postcard, warmer', :'board')) = 1,
  'while still working on it');
select tb.check(tb.changed(format('delete from public.assistant_projects where id = %L', :'board')) = 0,
  'a teammate can''t delete a board someone else made');
select tb.check((select count(*) from public.assistant_project_files where project_id = :'board') > 0,
  'so its files and their history stay');
select tb.expect_error(format('update public.assistant_board_comments set body = %L where id = %L', 'Make it colder', :'comment1'),
  'a teammate can''t rewrite someone else''s note');
select tb.expect_error(format('update public.assistant_board_comments set author_user_id = %L where id = %L', :'office', :'comment1'),
  'nor sign it as theirs');
select tb.expect_error(format('update public.assistant_board_comments set x = 1, y = 1 where id = %L', :'sticky1'),
  'nor move it');
select tb.check(tb.changed(format('delete from public.assistant_board_comments where id = %L', :'sticky1')) = 0,
  'nor delete it');
select tb.check(tb.changed(format('update public.assistant_board_comments set body = %L, x = 60 where id = %L', 'Try the darker green', :'office_note')) = 1,
  'a teammate changes their own note');
select tb.check(tb.changed(format('update public.assistant_projects set personal = true where id = %L', :'office_board')) = 1
  and tb.changed(format('update public.assistant_projects set personal = false where id = %L', :'office_board')) = 1,
  'and the board they made is theirs to make private or share again');
select tb.as_user(:'owner');
select tb.expect_error(format('update public.assistant_projects set personal = true where id = %L', :'office_board'),
  'an owner doesn''t make a teammate''s board private for them');
select tb.check(tb.changed(format('delete from public.assistant_board_comments where id = %L', :'office_note')) = 1,
  'but an owner deletes any note on a shared board');
select tb.check(tb.changed(format('delete from public.assistant_projects where id = %L', :'office_board')) = 1,
  'and any shared board');
select tb.check(tb.changed(format('update public.assistant_projects set personal = true where id = %L', :'board')) = 1,
  'the maker still decides who sees their own board');
rollback;

-- A removed account's name is cleared from what they wrote, past these rules.
begin;
insert into public.assistant_board_comments (project_id, company_id, x, y, kind, body, author_user_id) values
  (:'board', :'co', 10, 10, 'sticky', 'Leaving soon', :'office') returning id as leaving_note \gset
delete from auth.users where id = :'office';
select tb.check((select author_user_id is null from public.assistant_board_comments where id = :'leaving_note'),
  'removing an account clears its name from its notes');
rollback;

drop schema tb cascade;
\echo 'All assistant board tests passed.'
