-- Shared boards stay the team's. A teammate with Marketing works on a shared board, but can't take
-- it over: who made a project, and so whether it's private or which chat it belongs to, is the
-- maker's alone, and only the maker or an owner or admin deletes it (which removes every version of
-- its files). A note on a board keeps the person who wrote it, and only they change its words or
-- where it's pinned; anyone who works on the board still marks it done or sends it to Tavo.
--
-- The server's own writes (no signed-in person) and a person's account being removed (the database
-- clears their name from what they wrote) pass, as before.

create or replace function private.assistant_projects_keep_maker() returns trigger
language plpgsql
set search_path to ''
as $$
declare
  v_me uuid := (select auth.uid());
begin
  if v_me is null then
    return new;
  end if;
  if new.user_id is distinct from old.user_id or new.company_id is distinct from old.company_id then
    raise exception 'A project keeps the person and company that made it.' using errcode = '42501';
  end if;
  -- Clearing the chat is the database's own work when that chat is deleted, whoever deletes it.
  if old.user_id is distinct from v_me
    and (new.personal is distinct from old.personal or (new.chat_id is distinct from old.chat_id and new.chat_id is not null)) then
    raise exception 'Only the person who made this project can change who sees it or which chat it belongs to.' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function private.assistant_projects_keep_maker() from public;

create trigger assistant_projects_keep_maker before update on public.assistant_projects
  for each row execute function private.assistant_projects_keep_maker();

create or replace function private.assistant_board_comments_keep_author() returns trigger
language plpgsql
set search_path to ''
as $$
declare
  v_me uuid := (select auth.uid());
begin
  if v_me is null then
    return new;
  end if;
  if new.author_user_id is distinct from old.author_user_id then
    raise exception 'A note keeps the person who wrote it.' using errcode = '42501';
  end if;
  if old.author_user_id is distinct from v_me
    and (new.body, new.kind, new.selector, new.frame_id, new.file_path, new.x, new.y, new.project_id, new.company_id)
      is distinct from (old.body, old.kind, old.selector, old.frame_id, old.file_path, old.x, old.y, old.project_id, old.company_id) then
    raise exception 'Only the person who wrote this note can change it.' using errcode = '42501';
  end if;
  return new;
end
$$;
revoke all on function private.assistant_board_comments_keep_author() from public;

create trigger assistant_board_comments_keep_author before update on public.assistant_board_comments
  for each row execute function private.assistant_board_comments_keep_author();

drop policy assistant_projects_delete on public.assistant_projects;
create policy assistant_projects_delete on public.assistant_projects for delete to authenticated
  using (
    private.assistant_project_writeable(company_id, user_id, personal, kind)
    and (user_id = (select auth.uid()) or company_id = any ((select private.role_companies('{owner,admin}'::public.member_role[]))::uuid[]))
  );

drop policy assistant_board_comments_delete on public.assistant_board_comments;
create policy assistant_board_comments_delete on public.assistant_board_comments for delete to authenticated
  using (
    (author_user_id = (select auth.uid()) or company_id = any ((select private.role_companies('{owner,admin}'::public.member_role[]))::uuid[]))
    and exists (
      select 1 from public.assistant_projects p
      where p.id = assistant_board_comments.project_id and p.company_id = assistant_board_comments.company_id and private.is_member(p.company_id)
        and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
    )
  );

select private.fold_member_checks();
notify pgrst, 'reload schema';
