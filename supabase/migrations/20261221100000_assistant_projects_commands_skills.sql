-- Tavo's projects, commands and skills (the beta Assistant). A scratch project belongs to the chat
-- it first made a file in; its text files are rows here, every change a version, so an answer can be
-- undone to any restore point. Company commands and skills are written by owners and admins and used
-- by everyone; personal ones stay private to the person who wrote them. What a skill or command leads
-- to still runs as the person using it, at their own level.

create table public.assistant_projects (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  chat_id uuid references public.assistant_chats (id) on delete set null,
  kind text not null default 'scratch' check (kind in ('scratch', 'board', 'website', 'campaign', 'file')),
  personal boolean not null default true,
  title text not null default 'Project' check (length(title) <= 160),
  notes text not null default '' check (length(notes) <= 20000),
  design_memory jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index assistant_projects_chat_idx on public.assistant_projects (chat_id) where chat_id is not null;
create index assistant_projects_owner_idx on public.assistant_projects (user_id, company_id, updated_at desc);

create table public.assistant_project_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.assistant_projects (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  path text not null check (length(path) <= 300 and path ~ '^[^/\\\\]+(/[^/\\\\]+)*$' and path not like '%..%'),
  kind text not null default 'text' check (kind in ('text', 'picture')),
  content text check (content is null or length(content) <= 200000),
  storage_path text,
  version integer not null default 0 check (version >= 0),
  size_bytes integer not null default 0 check (size_bytes >= 0),
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind = 'text' or storage_path is not null)
);
-- Only one live file at a path. Deleted rows keep their paths for their versions, so they can't
-- block a move back; the change function reuses a deleted row at the path it writes.
create unique index assistant_project_files_live_path_idx on public.assistant_project_files (project_id, path) where not deleted;
create index assistant_project_files_project_idx on public.assistant_project_files (project_id, path);

create table public.assistant_project_file_versions (
  id uuid primary key default gen_random_uuid(),
  file_id uuid not null references public.assistant_project_files (id) on delete cascade,
  project_id uuid not null references public.assistant_projects (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  version integer not null check (version > 0),
  path text not null check (length(path) <= 300),
  previous_path text,
  content text check (content is null or length(content) <= 200000),
  storage_path text,
  change text not null check (change in ('create', 'write', 'edit', 'move', 'delete', 'restore')),
  added integer not null default 0 check (added >= 0),
  removed integer not null default 0 check (removed >= 0),
  answer_id uuid references public.assistant_messages (id) on delete set null,
  run_id uuid references public.assistant_runs (id) on delete set null,
  call_id text,
  actor_user_id uuid references auth.users (id) on delete set null,
  actor_kind text not null default 'assistant' check (actor_kind in ('assistant', 'person')),
  created_at timestamptz not null default now(),
  unique (file_id, version)
);
create index assistant_project_file_versions_project_idx on public.assistant_project_file_versions (project_id, created_at);
create index assistant_project_file_versions_answer_idx on public.assistant_project_file_versions (answer_id, created_at) where answer_id is not null;


-- One project-file change as one transaction: the current row and its version never part company,
-- and an edit is refused when the version Tavo read is no longer current. What may be written is
-- still row-level security's: the function runs as the caller.
create or replace function public.assistant_project_file_change(
  p_project_id uuid,
  p_path text,
  p_action text,
  p_content text default null,
  p_new_path text default null,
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
      v_content, case when v_change = 'move' then v_file.storage_path else null end,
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

create table public.assistant_commands (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  personal boolean not null default true,
  name text not null check (name ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  description text not null default '' check (length(description) <= 240),
  template text not null check (length(template) between 1 and 8000),
  skill_id uuid,
  plan boolean not null default false,
  helper boolean not null default false,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index assistant_commands_company_name_idx on public.assistant_commands (company_id, lower(name)) where not personal;
create unique index assistant_commands_personal_name_idx on public.assistant_commands (company_id, user_id, lower(name)) where personal;
create index assistant_commands_company_idx on public.assistant_commands (company_id, personal, name);

create table public.assistant_skills (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  personal boolean not null default true,
  key text not null check (key ~ '^[a-z0-9][a-z0-9-]{0,59}$'),
  name text not null check (length(name) <= 120),
  description text not null default '' check (length(description) <= 500),
  body text not null check (length(body) between 1 and 100000),
  source jsonb not null default '{}'::jsonb,
  enabled boolean not null default true,
  only_when_asked boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index assistant_skills_company_key_idx on public.assistant_skills (company_id, lower(key)) where not personal;
create unique index assistant_skills_personal_key_idx on public.assistant_skills (company_id, user_id, lower(key)) where personal;
create index assistant_skills_company_idx on public.assistant_skills (company_id, personal, key);

alter table public.assistant_commands
  add constraint assistant_commands_skill_fk foreign key (skill_id) references public.assistant_skills (id) on delete set null;

-- A question's @ mentions: the records, files or boards the person picked, as { kind, id, label }.
alter table public.assistant_messages add column mentions jsonb not null default '[]'::jsonb;
-- Whether it was asked in plan mode (/plan or a planning command), so its answer can offer "Build this".
alter table public.assistant_messages add column plan boolean not null default false;

alter table public.assistant_projects enable row level security;
alter table public.assistant_project_files enable row level security;
alter table public.assistant_project_file_versions enable row level security;
alter table public.assistant_commands enable row level security;
alter table public.assistant_skills enable row level security;

-- Projects: personal ones are private; company ones are seen on the company and written by owners
-- and admins until boards and websites give them their own areas.
create policy assistant_projects_read on public.assistant_projects for select to authenticated
  using (private.is_member(company_id) and (not personal or user_id = (select auth.uid())));
create policy assistant_projects_insert on public.assistant_projects for insert to authenticated
  with check (
    private.is_member(company_id)
    and user_id = (select auth.uid())
    and (personal or company_id = any ((select private.role_companies('{owner,admin}'))::uuid[]))
  );
create policy assistant_projects_update on public.assistant_projects for update to authenticated
  using (private.is_member(company_id) and ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[]))))
  with check (private.is_member(company_id) and ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[]))));
create policy assistant_projects_delete on public.assistant_projects for delete to authenticated
  using ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])));

-- Files and versions follow their project, and the row's company must be the project's.
create policy assistant_project_files_read on public.assistant_project_files for select to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = project_id and p.company_id = company_id and private.is_member(p.company_id) and (not p.personal or p.user_id = (select auth.uid()))
  ));
create policy assistant_project_files_insert on public.assistant_project_files for insert to authenticated
  with check (exists (
    select 1 from public.assistant_projects p
    where p.id = project_id and p.company_id = company_id and private.is_member(p.company_id)
      and ((p.personal and p.user_id = (select auth.uid())) or (not p.personal and p.company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])))
  ));
create policy assistant_project_files_update on public.assistant_project_files for update to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = project_id and p.company_id = company_id and private.is_member(p.company_id)
      and ((p.personal and p.user_id = (select auth.uid())) or (not p.personal and p.company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])))
  ))
  with check (exists (
    select 1 from public.assistant_projects p
    where p.id = project_id and p.company_id = company_id and private.is_member(p.company_id)
      and ((p.personal and p.user_id = (select auth.uid())) or (not p.personal and p.company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])))
  ));
create policy assistant_project_files_delete on public.assistant_project_files for delete to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = project_id and p.company_id = company_id and private.is_member(p.company_id)
      and ((p.personal and p.user_id = (select auth.uid())) or (not p.personal and p.company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])))
  ));

create policy assistant_project_file_versions_read on public.assistant_project_file_versions for select to authenticated
  using (exists (
    select 1 from public.assistant_projects p
    where p.id = project_id and p.company_id = company_id and private.is_member(p.company_id) and (not p.personal or p.user_id = (select auth.uid()))
  ));
create policy assistant_project_file_versions_insert on public.assistant_project_file_versions for insert to authenticated
  with check (exists (
    select 1 from public.assistant_projects p
    where p.id = project_id and p.company_id = company_id and private.is_member(p.company_id)
      and ((p.personal and p.user_id = (select auth.uid())) or (not p.personal and p.company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])))
  ));
revoke update, delete on public.assistant_project_file_versions from authenticated;

-- Commands and skills: company ones are read by the team and written by owners and admins; personal
-- ones are the writer's own.
create policy assistant_commands_read on public.assistant_commands for select to authenticated
  using (private.is_member(company_id) and (not personal or user_id = (select auth.uid())));
create policy assistant_commands_insert on public.assistant_commands for insert to authenticated
  with check (
    private.is_member(company_id)
    and user_id = (select auth.uid())
    and (personal or company_id = any ((select private.role_companies('{owner,admin}'))::uuid[]))
  );
create policy assistant_commands_update on public.assistant_commands for update to authenticated
  using ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])))
  with check ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])));
create policy assistant_commands_delete on public.assistant_commands for delete to authenticated
  using ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])));

create policy assistant_skills_read on public.assistant_skills for select to authenticated
  using (private.is_member(company_id) and (not personal or user_id = (select auth.uid())));
create policy assistant_skills_insert on public.assistant_skills for insert to authenticated
  with check (
    private.is_member(company_id)
    and user_id = (select auth.uid())
    and (personal or company_id = any ((select private.role_companies('{owner,admin}'))::uuid[]))
  );
create policy assistant_skills_update on public.assistant_skills for update to authenticated
  using ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])))
  with check ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])));
create policy assistant_skills_delete on public.assistant_skills for delete to authenticated
  using ((personal and user_id = (select auth.uid())) or (not personal and company_id = any ((select private.role_companies('{owner,admin}'))::uuid[])));

revoke all on public.assistant_projects from anon;
revoke all on public.assistant_project_files from anon;
revoke all on public.assistant_project_file_versions from anon;
revoke all on public.assistant_commands from anon;
revoke all on public.assistant_skills from anon;
grant select, insert, update, delete on public.assistant_projects to authenticated;
grant select, insert, update, delete on public.assistant_project_files to authenticated;
grant select, insert on public.assistant_project_file_versions to authenticated;
grant select, insert, update, delete on public.assistant_commands to authenticated;
grant select, insert, update, delete on public.assistant_skills to authenticated;

comment on table public.assistant_projects is 'Tavo projects: files, notes and design memory for work in a chat. Scratch projects are personal to the person whose chat they belong to.';
comment on table public.assistant_project_files is 'The current state of Tavo project files. Text files live here as rows; pictures point at storage.';
comment on table public.assistant_project_file_versions is 'Every version of a Tavo project file, with the answer and tool call that wrote it: the restore points Undo to here uses.';
comment on table public.assistant_commands is 'Company and personal slash commands for Tavo: templates with $ARGUMENTS, never a way around the user''s own access.';
comment on table public.assistant_skills is 'Company, personal and imported Tavo skills in the open SKILL.md format. The model sees names and descriptions, then loads a body as material.';
comment on column public.assistant_messages.mentions is 'Records, files or boards the person picked with @ for this question.';
comment on column public.assistant_messages.plan is 'Whether this question was asked in plan mode: read and plan only until the person says to build it.';

select private.fold_member_checks();

notify pgrst, 'reload schema';
