-- A board can hold several different things (a shirt, a business card, a sign), each on a named row
-- of its own, and a frame keeps what it's for: a website's page, its real inches, artwork with a
-- clear background. Two inputs are added to the function that writes a frame. A design that comes out
-- bigger than it was makes room for itself: the rows below move down, and its neighbors to the right.
drop function public.assistant_board_frame_change(uuid, text, text, text, text, double precision, double precision, integer, integer, text, integer, integer, integer, uuid, uuid, text, text);
create function public.assistant_board_frame_change(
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
  p_actor_kind text default 'assistant',
  p_row text default null,
  p_meta jsonb default null
) returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_file jsonb;
  v_frame public.assistant_board_frames%rowtype;
  v_page text := coalesce(p_page, 'Main');
  v_row text := nullif(left(trim(p_row), 80), '');
  v_meta jsonb := coalesce(p_meta, '{}'::jsonb) || case when nullif(left(trim(p_row), 80), '') is null then '{}'::jsonb else jsonb_build_object('row', left(trim(p_row), 80)) end;
  v_x double precision;
  v_y double precision := 0;
  v_was public.assistant_board_frames%rowtype;
  v_bottom double precision;
  v_next double precision;
  v_down double precision;
  v_moved uuid[];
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

  -- Where a new frame goes: at the end of its row; a new row starts under everything on its page;
  -- without a row, right of its page's frames.
  if v_row is not null then
    select max(f.x + f.width) + 80, min(f.y) into v_x, v_y
    from public.assistant_board_frames f
    where f.project_id = p_project_id and f.page = v_page and f.path <> p_path and f.meta ->> 'row' = v_row;
    if v_x is null then
      select min(f.x), max(f.y + f.height) + 480 into v_x, v_y
      from public.assistant_board_frames f
      where f.project_id = p_project_id and f.page = v_page and f.path <> p_path;
    end if;
  else
    select max(f.x + f.width) + 80 into v_x
    from public.assistant_board_frames f
    where f.project_id = p_project_id and f.page = v_page and f.path <> p_path;
  end if;

  select * into v_was from public.assistant_board_frames f where f.project_id = p_project_id and f.path = p_path;

  insert into public.assistant_board_frames (project_id, company_id, path, title, kind, x, y, width, height, page, meta, created_by)
  select
    p_project_id, p.company_id, p_path, p_title, coalesce(p_kind, 'design'),
    coalesce(p_x, least(coalesce(v_x, 0), 95000)), coalesce(p_y, least(coalesce(v_y, 0), 95000)),
    p_width, p_height, v_page, jsonb_strip_nulls(v_meta), (select auth.uid())
  from public.assistant_projects p
  where p.id = p_project_id
  on conflict (project_id, path) do update set
    title = excluded.title,
    kind = coalesce(p_kind, assistant_board_frames.kind),
    x = coalesce(p_x, assistant_board_frames.x),
    y = coalesce(p_y, assistant_board_frames.y),
    width = excluded.width,
    height = excluded.height,
    page = coalesce(p_page, assistant_board_frames.page),
    meta = jsonb_strip_nulls(assistant_board_frames.meta || v_meta)
  returning * into v_frame;

  if v_frame.id is null then
    raise exception 'That project is not there to change.' using errcode = 'P0002';
  end if;

  -- Room for what grew, unless the writer said where it goes. The rows below keep the space they had
  -- above them, up to the usual 480; what stands beside it keeps its distance.
  if p_y is null then
    select greatest(max(f.y + f.height), case when v_was.page = v_frame.page then v_was.y + v_was.height end) into v_bottom
    from public.assistant_board_frames f
    where f.project_id = p_project_id and f.page = v_frame.page and f.id <> v_frame.id and f.meta ->> 'row' = v_frame.meta ->> 'row';
    select min(f.y) into v_next
    from public.assistant_board_frames f
    where f.project_id = p_project_id and f.page = v_frame.page and f.id <> v_frame.id and f.y >= v_bottom;
    v_down := v_frame.y + v_frame.height + least(480, v_next - v_bottom) - v_next;
    if v_down > 0 then
      with moved as (
        update public.assistant_board_frames f set y = least(f.y + v_down, 95000)
        where f.project_id = p_project_id and f.page = v_frame.page and f.id <> v_frame.id and f.y >= v_bottom
        returning f.id
      )
      select array_agg(m.id) into v_moved from moved m;
      -- A sticky note goes with its design. Only the person's own: nobody moves someone else's.
      update public.assistant_board_comments c set y = least(c.y + v_down, 100000)
      where c.project_id = p_project_id and c.kind = 'sticky' and c.frame_id = any (v_moved) and c.author_user_id = (select auth.uid());
    end if;
  end if;
  if p_x is null and v_was.page = v_frame.page and v_frame.width > v_was.width then
    update public.assistant_board_frames f set x = least(f.x + v_frame.width - v_was.width, 95000)
    where f.project_id = p_project_id and f.page = v_frame.page and f.id <> v_frame.id
      and f.x >= v_was.x + v_was.width and f.y < v_frame.y + v_frame.height and f.y + f.height > v_frame.y;
  end if;
  return jsonb_build_object('frame', to_jsonb(v_frame), 'file', v_file);
end $$;
comment on function public.assistant_board_frame_change(uuid, text, text, text, text, double precision, double precision, integer, integer, text, integer, integer, integer, uuid, uuid, text, text, text, jsonb) is 'Write a board frame''s versioned HTML and its canvas row together.';
revoke all on function public.assistant_board_frame_change(uuid, text, text, text, text, double precision, double precision, integer, integer, text, integer, integer, integer, uuid, uuid, text, text, text, jsonb) from public;
revoke all on function public.assistant_board_frame_change(uuid, text, text, text, text, double precision, double precision, integer, integer, text, integer, integer, integer, uuid, uuid, text, text, text, jsonb) from anon;
grant execute on function public.assistant_board_frame_change(uuid, text, text, text, text, double precision, double precision, integer, integer, text, integer, integer, integer, uuid, uuid, text, text, text, jsonb) to authenticated;
