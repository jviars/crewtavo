-- One chat can make several boards (a shirt, then a business card), and websites and campaigns from
-- them, and each keeps that chat beside it. A chat could be tied to only one of each, so a second
-- board was left without its chat: opened from there it had an empty chat beside it, and "Open the
-- board to carry on" went to the first board, which could have nothing on it. Only a chat's own
-- scratch files stay one project a chat, since two steps of an answer can both try to make it.
drop index public.assistant_projects_chat_kind_idx;
create unique index assistant_projects_chat_scratch_idx on public.assistant_projects (chat_id) where chat_id is not null and kind = 'scratch';
create index assistant_projects_chat_idx on public.assistant_projects (chat_id, updated_at desc) where chat_id is not null;

-- The boards and websites already left that way go back to the chat that made them: the one whose
-- answer drew on it first, when that answer says it made one and was asked before it was there. When
-- each was last worked on stays as it was, since a chat goes on with its newest.
alter table public.assistant_projects disable trigger assistant_projects_touch;
update public.assistant_projects p
set chat_id = made.chat_id
from (
  select distinct on (v.project_id) v.project_id, m.chat_id, m.steps, m.created_at, c.user_id, c.company_id
  from public.assistant_project_file_versions v
  join public.assistant_messages m on m.id = v.answer_id
  join public.assistant_chats c on c.id = m.chat_id
  order by v.project_id, v.created_at, v.id
) made
where p.id = made.project_id
  and p.chat_id is null
  and p.kind in ('board', 'campaign', 'website')
  and p.user_id = made.user_id
  and p.company_id = made.company_id
  and made.created_at <= p.created_at
  and made.steps @> jsonb_build_array(jsonb_build_object('tool', case p.kind when 'website' then 'start_website' else 'create_board' end, 'ok', true));
alter table public.assistant_projects enable trigger assistant_projects_touch;
