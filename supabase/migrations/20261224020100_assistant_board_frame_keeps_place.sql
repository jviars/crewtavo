-- Rewriting a frame keeps it where it is. A frame's position, page and kind are changed only when
-- the writer says so: left out (null), a revised direction stays where the team put it rather than
-- jumping to the top left of the Main page. A new frame with no position goes to the right of the
-- frames already on its page.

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
  v_page text := coalesce(p_page, 'Main');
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
  select
    p_project_id, p.company_id, p_path, p_title, coalesce(p_kind, 'design'),
    coalesce(p_x, (
      select least(coalesce(max(f.x + f.width) + 80, 0), 95000)
      from public.assistant_board_frames f
      where f.project_id = p_project_id and f.page = v_page and f.path <> p_path
    )),
    coalesce(p_y, 0), p_width, p_height, v_page, '{}'::jsonb, (select auth.uid())
  from public.assistant_projects p
  where p.id = p_project_id
  on conflict (project_id, path) do update set
    title = excluded.title,
    kind = coalesce(p_kind, assistant_board_frames.kind),
    x = coalesce(p_x, assistant_board_frames.x),
    y = coalesce(p_y, assistant_board_frames.y),
    width = excluded.width,
    height = excluded.height,
    page = coalesce(p_page, assistant_board_frames.page)
  returning * into v_frame;

  if v_frame.id is null then
    raise exception 'That project is not there to change.' using errcode = 'P0002';
  end if;
  return jsonb_build_object('frame', to_jsonb(v_frame), 'file', v_file);
end $$;

notify pgrst, 'reload schema';
