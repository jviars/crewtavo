-- A website project's pictures can only be its own. Publishing copies every file a page refers to
-- with the server's key, so a project file row pointing at another folder of the files bucket (another
-- company's, or this company's invoices) would have been copied onto a public website. The only writer
-- of a stored picture, assistant_project_picture_change, already keeps to the project's own folder;
-- these rules make the rows themselves say so, and leave versions to the snapshot function alone.

-- No function ever wrote a path outside the project's own folder, so a row with one was written
-- around it, straight through the API. A text file loses the stray path (text has none of its own);
-- a picture can't be kept without one, so that row and its versions go.
update public.assistant_project_files
set storage_path = null
where kind = 'text'
  and storage_path is not null
  and not (
    starts_with(storage_path, company_id::text || '/assistant-projects/' || project_id::text || '/')
    and storage_path !~ '(^|/)\.\.?(/|$)'
    and position('\' in storage_path) = 0
    and position('//' in storage_path) = 0
  );
delete from public.assistant_project_files
where kind = 'picture'
  and not (
    starts_with(storage_path, company_id::text || '/assistant-projects/' || project_id::text || '/')
    and storage_path !~ '(^|/)\.\.?(/|$)'
    and position('\' in storage_path) = 0
    and position('//' in storage_path) = 0
  );

alter table public.assistant_project_files
  add constraint assistant_project_files_storage_path_check check (
    storage_path is null
    or (
      starts_with(storage_path, company_id::text || '/assistant-projects/' || project_id::text || '/')
      and length(storage_path) <= 600
      and storage_path !~ '(^|/)\.\.?(/|$)'
      and position('\' in storage_path) = 0
      and position('//' in storage_path) = 0
    )
  );

-- A version is made only by the snapshot below, from the project's own file rows, never written by
-- hand: its files object is what publishing copies, so a row written straight into it could name any
-- file at all. The snapshot now runs with the table owner's rights and checks the caller itself, the
-- same way the table's row-level security did: someone who can write the project, in its company.
drop policy assistant_website_versions_insert on public.assistant_website_versions;
revoke insert on public.assistant_website_versions from authenticated;

create or replace function public.assistant_website_snapshot(p_project_id uuid)
returns public.assistant_website_versions
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_project public.assistant_projects%rowtype;
  v_files jsonb;
  v_hash text;
  v_version integer;
  v_row public.assistant_website_versions%rowtype;
begin
  select * into v_project
  from public.assistant_projects
  where id = p_project_id
  for update;
  -- Someone who can't write the project is told it isn't there, as row-level security told them before.
  if not found
    or not coalesce(v_project.company_id = any (private.member_companies()::uuid[]), false)
    or not private.assistant_project_writeable(v_project.company_id, v_project.user_id, v_project.personal, v_project.kind) then
    raise exception 'That project is not there to publish.' using errcode = 'P0002';
  end if;
  if v_project.kind <> 'website' then
    raise exception 'That project is not a website.' using errcode = '22023';
  end if;

  select coalesce(jsonb_object_agg(path, file), '{}'::jsonb) into v_files
  from (
    select
      f.path,
      jsonb_build_object(
        'id', f.id,
        'kind', case
          when f.kind = 'text' and f.path ~* '\.html?$' then 'page'
          when f.kind = 'text' and f.path ~* '\.css$' then 'stylesheet'
          when f.kind = 'picture' then 'picture'
          when f.path ~* '\.(woff2?|ttf|otf)$' then 'font'
          else 'asset'
        end,
        'version', f.version,
        'content', f.content,
        'storage_path', f.storage_path,
        'size_bytes', f.size_bytes,
        'publish', case
          when f.kind = 'text' and f.path ~* '\.html?$' then coalesce(fr.kind = 'website', fr.path is null and f.path not like 'directions/%')
          else false
        end
      ) as file
    from public.assistant_project_files f
    left join public.assistant_board_frames fr on fr.project_id = f.project_id and fr.path = f.path
    where f.project_id = p_project_id
      and f.company_id = v_project.company_id
      and not f.deleted
    order by f.path
  ) files;

  if not exists (
    select 1
    from jsonb_each(v_files) file(path, value)
    where file.value ->> 'kind' = 'page'
      and (file.value ->> 'publish')::boolean
      and file.path ~* '\.html?$'
  ) then
    raise exception 'The website needs at least one page before it can be published.' using errcode = '22023';
  end if;
  if octet_length(v_files::text) > 8388608 then
    raise exception 'The website is too large to publish in one version. Make its files smaller first.' using errcode = '22023';
  end if;

  v_hash := encode(sha256(v_files::text::bytea), 'hex');
  select coalesce(max(version), 0) + 1 into v_version
  from public.assistant_website_versions
  where project_id = p_project_id;

  insert into public.assistant_website_versions (project_id, company_id, version, files, source_hash, created_by)
  values (p_project_id, v_project.company_id, v_version, v_files, v_hash, (select auth.uid()))
  returning * into v_row;
  return v_row;
end $$;
revoke all on function public.assistant_website_snapshot(uuid) from public;
revoke all on function public.assistant_website_snapshot(uuid) from anon;
grant execute on function public.assistant_website_snapshot(uuid) to authenticated, service_role;
