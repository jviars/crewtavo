-- Tavo boards (the beta Assistant): artboards on a canvas, comments and sticky notes pinned to them,
-- and pictures as project files. A board project can be private to its maker or shared with the team
-- members whose roles reach Marketing (the area the website and campaigns already belong to). Frame
-- HTML itself stays a project file with versions; these rows are where it sits on the board.

-- Who may write a project: personal work is its owner's; shared scratch and file work stays with
-- owners and admins as before; shared boards, websites and campaigns belong to the Marketing area.
create or replace function private.assistant_project_writeable(p_company_id uuid, p_user_id uuid, p_personal boolean, p_kind text) returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select
    private.is_member(p_company_id)
    and (
      (p_personal and p_user_id = (select auth.uid()))
      or (
        not p_personal
        and (
          p_company_id = any (private.role_companies('{owner,admin}'::public.member_role[]))
          or (p_kind in ('board', 'website', 'campaign') and p_company_id = any (private.perm_companies('marketing')))
        )
      )
    )
$$;
revoke all on function private.assistant_project_writeable(uuid, uuid, boolean, text) from public;
grant execute on function private.assistant_project_writeable(uuid, uuid, boolean, text) to authenticated, service_role;

-- Who may read a project: personal work only its owner; shared scratch/file work the team as before;
-- shared boards, websites and campaigns the roles that reach Marketing.
create or replace function private.assistant_project_visible(p_company_id uuid, p_user_id uuid, p_personal boolean, p_kind text) returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select
    private.is_member(p_company_id)
    and (
      (p_personal and p_user_id = (select auth.uid()))
      or (
        not p_personal
        and (
          p_kind not in ('board', 'website', 'campaign')
          or p_company_id = any (private.role_companies('{owner,admin}'::public.member_role[]))
          or p_company_id = any (private.perm_companies('marketing'))
        )
      )
    )
$$;
revoke all on function private.assistant_project_visible(uuid, uuid, boolean, text) from public;
grant execute on function private.assistant_project_visible(uuid, uuid, boolean, text) to authenticated, service_role;

-- A chat keeps one project of each kind: its scratch files can be beside the board the same
-- conversation made, without two boards racing for the one embedded conversation link.
drop index public.assistant_projects_chat_idx;
create unique index assistant_projects_chat_kind_idx on public.assistant_projects (chat_id, kind) where chat_id is not null;

create table public.assistant_board_frames (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.assistant_projects (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  path text not null check (length(path) <= 300 and path ~ '^[^/\\]+(/[^/\\]+)*$' and path not like '%..%'),
  title text not null check (length(trim(title)) between 1 and 160),
  kind text not null default 'design' check (kind in ('design', 'piece', 'website', 'email', 'post', 'postcard', 'flyer', 'phone', 'other')),
  x double precision not null default 0 check (x between -100000 and 100000),
  y double precision not null default 0 check (y between -100000 and 100000),
  width integer not null check (width between 40 and 5000),
  height integer not null check (height between 40 and 5000),
  page text not null default 'Main' check (length(trim(page)) between 1 and 80),
  picked boolean not null default false,
  meta jsonb not null default '{}'::jsonb check (jsonb_typeof(meta) = 'object'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index assistant_board_frames_path_idx on public.assistant_board_frames (project_id, path);
-- The pair lets a comment's (project, frame) reference never cross into another project.
create unique index assistant_board_frames_project_id_idx on public.assistant_board_frames (project_id, id);
create unique index assistant_board_frames_picked_idx on public.assistant_board_frames (project_id) where picked;
create index assistant_board_frames_project_idx on public.assistant_board_frames (project_id, page, y, x);

create table public.assistant_board_comments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.assistant_projects (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  frame_id uuid,
  file_path text check (file_path is null or (length(file_path) <= 300 and file_path ~ '^[^/\\]+(/[^/\\]+)*$' and file_path not like '%..%')),
  selector text check (selector is null or length(selector) <= 200),
  x double precision check (x is null or x between -100000 and 100000),
  y double precision check (y is null or y between -100000 and 100000),
  kind text not null default 'comment' check (kind in ('comment', 'sticky')),
  body text not null check (length(trim(body)) between 1 and 2000),
  state text not null default 'open' check (state in ('open', 'done')),
  sent_to_tavo boolean not null default false,
  author_user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind = 'sticky' or frame_id is not null or selector is not null or (x is not null and y is not null)),
  constraint assistant_board_comments_frame_fkey foreign key (project_id, frame_id) references public.assistant_board_frames (project_id, id) on delete cascade
);
create index assistant_board_comments_project_idx on public.assistant_board_comments (project_id, created_at);
create index assistant_board_comments_frame_idx on public.assistant_board_comments (frame_id, created_at) where frame_id is not null;

alter table public.assistant_board_frames enable row level security;
alter table public.assistant_board_comments enable row level security;

-- A picture written as a project file: the current row and its restore-point version in one call,
-- as assistant_project_file_change does for text. Storage itself is written first by the API; the
-- path must be this project's own folder so no other company's or project's file can be pointed at.
create or replace function public.assistant_project_picture_change(
  p_project_id uuid,
  p_path text,
  p_storage_path text,
  p_size_bytes integer,
  p_expected_version integer default null,
  p_answer_id uuid default null,
  p_run_id uuid default null,
  p_call_id text default null,
  p_actor_kind text default 'person'
) returns jsonb
language plpgsql
security invoker
set search_path to ''
as $$
declare
  v_project public.assistant_projects%rowtype;
  v_file public.assistant_project_files%rowtype;
  v_file_id uuid;
  v_version integer;
  v_change text;
begin
  if p_actor_kind not in ('assistant', 'person') then
    raise exception 'Unknown project file actor.' using errcode = '22023';
  end if;
  select * into v_project from public.assistant_projects where id = p_project_id;
  if not found then
    raise exception 'That project is not there to change.' using errcode = 'P0002';
  end if;
  if p_storage_path is null or not starts_with(p_storage_path, v_project.company_id::text || '/assistant-projects/' || p_project_id::text || '/') then
    raise exception 'That picture is not stored in this project.' using errcode = '22023';
  end if;
  if p_size_bytes is null or p_size_bytes < 1 or p_size_bytes > 15728640 then
    raise exception 'That picture size is not valid.' using errcode = '22023';
  end if;

  select * into v_file
  from public.assistant_project_files
  where project_id = p_project_id and path = p_path
  order by deleted asc, updated_at desc
  limit 1
  for update;

  if not found then
    insert into public.assistant_project_files (project_id, company_id, path, kind, content, storage_path, version, size_bytes, deleted, updated_at)
    values (p_project_id, v_project.company_id, p_path, 'picture', null, p_storage_path, 1, p_size_bytes, false, now())
    returning id into v_file_id;
    v_version := 1;
    v_change := 'create';
  else
    if v_file.kind <> 'picture' then
      raise exception 'A text file already has that path.' using errcode = '23505';
    end if;
    if p_expected_version is not null and v_file.version <> p_expected_version then
      raise exception 'The file changed since it was read. Read it again before editing it.' using errcode = '40001';
    end if;
    v_file_id := v_file.id;
    v_version := v_file.version + 1;
    v_change := case when v_file.deleted then 'create' else 'write' end;
    update public.assistant_project_files
    set storage_path = p_storage_path, version = v_version, size_bytes = p_size_bytes, deleted = false, updated_at = now()
    where id = v_file_id;
  end if;

  insert into public.assistant_project_file_versions (
    file_id, project_id, company_id, version, path, content, storage_path, change,
    added, removed, answer_id, run_id, call_id, actor_user_id, actor_kind
  ) values (
    v_file_id, p_project_id, v_project.company_id, v_version, p_path, null, p_storage_path, v_change,
    0, 0, p_answer_id, p_run_id, p_call_id, (select auth.uid()), p_actor_kind
  );

  return jsonb_build_object('file_id', v_file_id, 'path', p_path, 'version', v_version, 'change', v_change, 'added', 0, 'removed', 0);
end $$;
revoke all on function public.assistant_project_picture_change(uuid, text, text, integer, integer, uuid, uuid, text, text) from public;
revoke all on function public.assistant_project_picture_change(uuid, text, text, integer, integer, uuid, uuid, text, text) from anon;
grant execute on function public.assistant_project_picture_change(uuid, text, text, integer, integer, uuid, uuid, text, text) to authenticated;

-- A frame and its HTML in one statement: the versioned project file write and the canvas row that
-- points at it cannot be left half-written. The file function still owns versions and concurrency;
-- this adds only the frame upsert around it.
create or replace function public.assistant_board_frame_change(
  p_project_id uuid,
  p_path text,
  p_title text,
  p_kind text,
  p_page text,
  p_x double precision,
  p_y double precision,
  p_width integer,
  p_height integer,
  p_html text,
  p_expected_version integer default null,
  p_added integer default 0,
  p_removed integer default 0,
  p_answer_id uuid default null,
  p_run_id uuid default null,
  p_call_id text default null,
  p_actor_kind text default 'assistant'
) returns jsonb
language plpgsql
security invoker
set search_path to ''
as $$
declare
  v_file jsonb;
  v_frame public.assistant_board_frames%rowtype;
begin
  v_file := public.assistant_project_file_change(
    p_project_id,
    p_path,
    'write',
    p_html,
    null,
    p_expected_version,
    p_added,
    p_removed,
    p_answer_id,
    p_run_id,
    p_call_id,
    p_actor_kind
  );

  insert into public.assistant_board_frames (project_id, company_id, path, title, kind, x, y, width, height, page, meta, created_by)
  select p_project_id, p.company_id, p_path, p_title, p_kind, p_x, p_y, p_width, p_height, p_page, '{}'::jsonb, (select auth.uid())
  from public.assistant_projects p
  where p.id = p_project_id
  on conflict (project_id, path) do update set
    title = excluded.title,
    kind = excluded.kind,
    x = excluded.x,
    y = excluded.y,
    width = excluded.width,
    height = excluded.height,
    page = excluded.page
  returning * into v_frame;

  if v_frame.id is null then
    raise exception 'That project is not there to change.' using errcode = 'P0002';
  end if;
  return jsonb_build_object('frame', to_jsonb(v_frame), 'file', v_file);
end $$;
revoke all on function public.assistant_board_frame_change(uuid, text, text, text, text, double precision, double precision, integer, integer, text, integer, integer, integer, uuid, uuid, text, text) from public;
revoke all on function public.assistant_board_frame_change(uuid, text, text, text, text, double precision, double precision, integer, integer, text, integer, integer, integer, uuid, uuid, text, text) from anon;
grant execute on function public.assistant_board_frame_change(uuid, text, text, text, text, double precision, double precision, integer, integer, text, integer, integer, integer, uuid, uuid, text, text) to authenticated;

comment on function public.assistant_board_frame_change(uuid, text, text, text, text, double precision, double precision, integer, integer, text, integer, integer, integer, uuid, uuid, text, text) is 'Write a board frame''s versioned HTML and its canvas row together.';

-- Shared boards are Marketing-area work; personal boards stay private. Replace the project and file
-- policies from 20261221100000 with the same personal rules plus that area.
drop policy assistant_projects_insert on public.assistant_projects;
drop policy assistant_projects_update on public.assistant_projects;
drop policy assistant_projects_delete on public.assistant_projects;
drop policy assistant_projects_read on public.assistant_projects;

create policy assistant_projects_insert on public.assistant_projects for insert to authenticated
  with check (
    private.is_member(company_id)
    and user_id = (select auth.uid())
    and private.assistant_project_writeable(company_id, user_id, personal, kind)
  );
create policy assistant_projects_read on public.assistant_projects for select to authenticated
  using (private.assistant_project_visible(company_id, user_id, personal, kind));
create policy assistant_projects_update on public.assistant_projects for update to authenticated
  using (private.is_member(company_id) and private.assistant_project_writeable(company_id, user_id, personal, kind))
  with check (private.is_member(company_id) and private.assistant_project_writeable(company_id, user_id, personal, kind));
create policy assistant_projects_delete on public.assistant_projects for delete to authenticated
  using (private.assistant_project_writeable(company_id, user_id, personal, kind));

-- Files and their versions follow the project's rules exactly: a teammate with Marketing can open
-- and work on a shared board, but not on someone else's private scratch files.
drop policy assistant_project_files_read on public.assistant_project_files;
create policy assistant_project_files_read on public.assistant_project_files for select to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_project_files.project_id and p.company_id = assistant_project_files.company_id and private.is_member(p.company_id)
      and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
  ));
drop policy assistant_project_file_versions_read on public.assistant_project_file_versions;
create policy assistant_project_file_versions_read on public.assistant_project_file_versions for select to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_project_file_versions.project_id and p.company_id = assistant_project_file_versions.company_id and private.is_member(p.company_id)
      and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
  ));
drop policy assistant_project_files_insert on public.assistant_project_files;
drop policy assistant_project_files_update on public.assistant_project_files;
drop policy assistant_project_files_delete on public.assistant_project_files;
create policy assistant_project_files_insert on public.assistant_project_files for insert to authenticated
  with check (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_project_files.project_id and p.company_id = assistant_project_files.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ));
create policy assistant_project_files_update on public.assistant_project_files for update to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_project_files.project_id and p.company_id = assistant_project_files.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ))
  with check (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_project_files.project_id and p.company_id = assistant_project_files.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ));
create policy assistant_project_files_delete on public.assistant_project_files for delete to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_project_files.project_id and p.company_id = assistant_project_files.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ));
drop policy assistant_project_file_versions_insert on public.assistant_project_file_versions;
create policy assistant_project_file_versions_insert on public.assistant_project_file_versions for insert to authenticated
  with check (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_project_file_versions.project_id and p.company_id = assistant_project_file_versions.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ));

-- Frames and comments have the same visibility and write reach as their project.
create policy assistant_board_frames_read on public.assistant_board_frames for select to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_board_frames.project_id and p.company_id = assistant_board_frames.company_id and private.is_member(p.company_id)
      and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
  ));
create policy assistant_board_frames_insert on public.assistant_board_frames for insert to authenticated
  with check (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_board_frames.project_id and p.company_id = assistant_board_frames.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ));
create policy assistant_board_frames_update on public.assistant_board_frames for update to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_board_frames.project_id and p.company_id = assistant_board_frames.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ))
  with check (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_board_frames.project_id and p.company_id = assistant_board_frames.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ));
create policy assistant_board_frames_delete on public.assistant_board_frames for delete to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_board_frames.project_id and p.company_id = assistant_board_frames.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ));

create policy assistant_board_comments_read on public.assistant_board_comments for select to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_board_comments.project_id and p.company_id = assistant_board_comments.company_id and private.is_member(p.company_id)
      and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
  ));
create policy assistant_board_comments_insert on public.assistant_board_comments for insert to authenticated
  with check (
    author_user_id = (select auth.uid())
    and exists (
      select 1 from public.assistant_projects p
      where p.id = assistant_board_comments.project_id and p.company_id = assistant_board_comments.company_id and private.is_member(p.company_id)
        and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
    )
  );
create policy assistant_board_comments_update on public.assistant_board_comments for update to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_board_comments.project_id and p.company_id = assistant_board_comments.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ))
  with check (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_board_comments.project_id and p.company_id = assistant_board_comments.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ));
create policy assistant_board_comments_delete on public.assistant_board_comments for delete to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_board_comments.project_id and p.company_id = assistant_board_comments.company_id and private.is_member(p.company_id)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  ));

create trigger assistant_projects_touch before update on public.assistant_projects for each row execute function private.touch_updated_at();
create trigger assistant_board_frames_touch before update on public.assistant_board_frames for each row execute function private.touch_updated_at();
create trigger assistant_board_comments_touch before update on public.assistant_board_comments for each row execute function private.touch_updated_at();

revoke all on public.assistant_board_frames from anon;
revoke all on public.assistant_board_comments from anon;
grant select, insert, update, delete on public.assistant_board_frames to authenticated;
grant select, insert, update, delete on public.assistant_board_comments to authenticated;
grant all on public.assistant_board_frames to service_role;
grant all on public.assistant_board_comments to service_role;

comment on table public.assistant_board_frames is 'Artboards on a Tavo board: the project file, title, page, size and position of each frame.';
comment on table public.assistant_board_comments is 'Comments and sticky notes pinned to a Tavo board or one of its frames.';
comment on column public.assistant_board_frames.picked is 'The design direction whose typed design memory the project uses; one per project.';
comment on function public.assistant_project_picture_change(uuid, text, text, integer, integer, uuid, uuid, text, text) is 'Write a picture project file and its restore-point version together.';


-- Text project-file writes never overwrite a picture. Moves and deletes still cover every file;
-- their versions now carry the picture's storage path, which Undo needs to put it back. This is
-- 20261221100000's function with only those two rules changed.
CREATE OR REPLACE FUNCTION public.assistant_project_file_change(p_project_id uuid, p_path text, p_action text, p_content text DEFAULT NULL::text, p_new_path text DEFAULT NULL::text, p_expected_version integer DEFAULT NULL::integer, p_added integer DEFAULT 0, p_removed integer DEFAULT 0, p_answer_id uuid DEFAULT NULL::uuid, p_run_id uuid DEFAULT NULL::uuid, p_call_id text DEFAULT NULL::text, p_actor_kind text DEFAULT 'assistant'::text) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  v_file public.assistant_project_files%rowtype;
  v_file_id uuid;
  v_version integer;
  v_change text;
  v_path text := p_path;
  v_content text;
  v_size integer;
  v_unchanged boolean := false;
begin
  if p_action not in ('write', 'edit', 'move', 'delete') then
    raise exception 'Unknown project file action.' using errcode = '22023';
  end if;
  if p_actor_kind not in ('assistant', 'person') then
    raise exception 'Unknown project file actor.' using errcode = '22023';
  end if;

  select * into v_file
  from public.assistant_project_files
  where project_id = p_project_id and path = p_path
  order by deleted asc, updated_at desc
  limit 1
  for update;

  if not found then
    if p_action <> 'write' then
      raise exception 'That file is not in this project.' using errcode = 'P0002';
    end if;
    if p_content is null then
      raise exception 'A written file needs its text.' using errcode = '22023';
    end if;
    insert into public.assistant_project_files (project_id, company_id, path, kind, content, version, size_bytes, deleted, updated_at)
    select p.id, p.company_id, p_path, 'text', p_content, 1, length(p_content), false, now()
    from public.assistant_projects p
    where p.id = p_project_id
    returning id into v_file_id;
    if v_file_id is null then
      raise exception 'That project is not there to change.' using errcode = 'P0002';
    end if;
    v_version := 1;
    v_change := 'create';
    v_content := p_content;
    v_size := length(p_content);
  else
    v_file_id := v_file.id;
    -- Pictures are binary files. Text writes never overwrite one; moves and deletes still work,
    -- and their versions carry the storage path so Undo can put the same picture back.
    if v_file.kind <> 'text' and p_action in ('write', 'edit') then
      raise exception 'That file is a picture. Change it as a picture.' using errcode = '22023';
    end if;
    if p_expected_version is not null and v_file.version <> p_expected_version then
      raise exception 'The file changed since it was read. Read it again before editing it.' using errcode = '40001';
    end if;

    if p_action = 'write' then
      if p_content is null then
        raise exception 'A written file needs its text.' using errcode = '22023';
      end if;
      if coalesce(v_file.content, '') = p_content and not v_file.deleted then
        v_unchanged := true;
        v_version := v_file.version;
        v_change := 'write';
        v_content := p_content;
        v_size := length(p_content);
      else
        v_version := v_file.version + 1;
        v_change := case when v_file.deleted then 'create' else 'write' end;
        v_content := p_content;
        v_size := length(p_content);
        update public.assistant_project_files
        set content = p_content, version = v_version, size_bytes = v_size, deleted = false, updated_at = now()
        where id = v_file_id;
      end if;
    elsif p_action = 'edit' then
      if p_content is null then
        raise exception 'An edited file needs its text.' using errcode = '22023';
      end if;
      if v_file.deleted then
        raise exception 'That file is deleted. Write it again instead.' using errcode = '22023';
      end if;
      v_version := v_file.version + 1;
      v_change := 'edit';
      v_content := p_content;
      v_size := length(p_content);
      update public.assistant_project_files
      set content = p_content, version = v_version, size_bytes = v_size, updated_at = now()
      where id = v_file_id;
    elsif p_action = 'move' then
      if p_new_path is null or p_new_path = p_path then
        raise exception 'A move needs a new path.' using errcode = '22023';
      end if;
      if exists (select 1 from public.assistant_project_files other where other.project_id = p_project_id and other.path = p_new_path and other.id <> v_file_id and not other.deleted) then
        raise exception 'A file with that path is already in this project.' using errcode = '23505';
      end if;
      v_version := v_file.version + 1;
      v_change := 'move';
      v_path := p_new_path;
      v_content := v_file.content;
      v_size := v_file.size_bytes;
      update public.assistant_project_files
      set path = p_new_path, version = v_version, updated_at = now()
      where id = v_file_id;
    else
      if v_file.deleted then
        v_unchanged := true;
        v_version := v_file.version;
      else
        v_version := v_file.version + 1;
      end if;
      v_change := 'delete';
      v_content := v_file.content;
      v_size := 0;
      if not v_unchanged then
        update public.assistant_project_files
        set content = null, version = v_version, size_bytes = 0, deleted = true, updated_at = now()
        where id = v_file_id;
      end if;
    end if;
  end if;

  if not v_unchanged then
    insert into public.assistant_project_file_versions (
      file_id, project_id, company_id, version, path, previous_path, content, storage_path, change,
      added, removed, answer_id, run_id, call_id, actor_user_id, actor_kind
    )
    select
      v_file_id, p_project_id, p.company_id, v_version, v_path,
      case when v_change = 'move' then p_path else null end,
      v_content, case when v_file.kind = 'picture' then v_file.storage_path else null end,
      v_change, greatest(coalesce(p_added, 0), 0), greatest(coalesce(p_removed, 0), 0),
      p_answer_id, p_run_id, p_call_id, (select auth.uid()), p_actor_kind
    from public.assistant_projects p
    where p.id = p_project_id;
  end if;

  return jsonb_build_object(
    'file_id', v_file_id,
    'path', v_path,
    'previous_path', case when v_change = 'move' then p_path else null end,
    'version', v_version,
    'change', v_change,
    'added', case when v_unchanged then 0 else greatest(coalesce(p_added, 0), 0) end,
    'removed', case when v_unchanged then 0 else greatest(coalesce(p_removed, 0), 0) end,
    'unchanged', v_unchanged
  );
end $$;
revoke all on function public.assistant_project_file_change(uuid, text, text, text, text, integer, integer, integer, uuid, uuid, text, text) from public;
revoke all on function public.assistant_project_file_change(uuid, text, text, text, text, integer, integer, integer, uuid, uuid, text, text) from anon;
grant execute on function public.assistant_project_file_change(uuid, text, text, text, text, integer, integer, integer, uuid, uuid, text, text) to authenticated;


-- Project pictures live in <company>/assistant-projects/<project>/… They are as visible as the
-- project itself: a teammate's marketing role can open a shared board's pictures, and the office's
-- broad file reach never opens a personal board's.
create policy files_assistant_project_read on storage.objects for select to authenticated using (
  bucket_id = 'files'
  and split_part(name, '/', 2) = 'assistant-projects'
  and split_part(name, '/', 3) ~ '^[0-9a-f-]{36}$'
  and exists (
    select 1 from public.assistant_projects p
    where p.id::text = split_part(name, '/', 3)
      and p.company_id::text = split_part(name, '/', 1)
      and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
  )
);
create policy files_assistant_project_restrict on storage.objects as restrictive for select to authenticated using (
  bucket_id <> 'files'
  or split_part(name, '/', 2) <> 'assistant-projects'
  or (
    split_part(name, '/', 3) ~ '^[0-9a-f-]{36}$'
    and exists (
      select 1 from public.assistant_projects p
      where p.id::text = split_part(name, '/', 3)
        and p.company_id::text = split_part(name, '/', 1)
        and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
    )
  )
);
create policy files_assistant_project_write_restrict on storage.objects as restrictive for insert to authenticated with check (
  bucket_id <> 'files' or split_part(name, '/', 2) <> 'assistant-projects'
);
create policy files_assistant_project_change_restrict on storage.objects as restrictive for update to authenticated using (
  bucket_id <> 'files' or split_part(name, '/', 2) <> 'assistant-projects'
) with check (
  bucket_id <> 'files' or split_part(name, '/', 2) <> 'assistant-projects'
);
create policy files_assistant_project_delete_restrict on storage.objects as restrictive for delete to authenticated using (
  bucket_id <> 'files' or split_part(name, '/', 2) <> 'assistant-projects'
);

select private.fold_member_checks();
notify pgrst, 'reload schema';
