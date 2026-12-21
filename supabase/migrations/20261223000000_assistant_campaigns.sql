-- Marketing pieces Tavo builds on a campaign board: the pictures the browser renders of the pieces
-- that go out as images (the post and the postcard front, since no server browser exists), the
-- designed (HTML) body a campaign email can carry, and prompts scheduled to run on their own.
--
-- A rendition is a cache, never history: one row per piece path, replaced when the piece changes.
-- The board's own files stay the truth; a rendition only says what the piece looked like at one
-- file version, so a send never guesses what the picture is.

create table public.assistant_campaign_renditions (
  project_id uuid not null references public.assistant_projects (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  path text not null check (length(path) between 1 and 300),
  file_version integer not null check (file_version >= 0),
  storage_path text not null check (length(storage_path) between 10 and 600 and storage_path !~ '(^|/)\.\.?(/|$)'),
  width integer not null check (width between 8 and 12000),
  height integer not null check (height between 8 and 12000),
  bytes integer not null check (bytes between 100 and 26000000),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, path),
  constraint assistant_campaign_renditions_project_company_fkey foreign key (company_id, project_id) references public.assistant_projects (company_id, id) on delete cascade
);

alter table public.assistant_campaign_renditions enable row level security;

-- A rendition is exactly as visible as its project, and written by whoever may write the project
-- (the upload route re-checks the piece is the project's own before it writes).
create policy assistant_campaign_renditions_read on public.assistant_campaign_renditions for select to authenticated
using (exists (
  select 1 from public.assistant_projects p
  where p.id = assistant_campaign_renditions.project_id
    and p.company_id = assistant_campaign_renditions.company_id
    and coalesce(p.company_id = any (private.member_companies()::uuid[]), false)
    and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
));
create policy assistant_campaign_renditions_write on public.assistant_campaign_renditions for insert to authenticated
with check (exists (
  select 1 from public.assistant_projects p
  where p.id = assistant_campaign_renditions.project_id
    and p.company_id = assistant_campaign_renditions.company_id
    and coalesce(p.company_id = any (private.member_companies()::uuid[]), false)
    and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
));
create policy assistant_campaign_renditions_change on public.assistant_campaign_renditions for update to authenticated
using (exists (
  select 1 from public.assistant_projects p
  where p.id = assistant_campaign_renditions.project_id
    and p.company_id = assistant_campaign_renditions.company_id
    and coalesce(p.company_id = any (private.member_companies()::uuid[]), false)
    and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
));
create policy assistant_campaign_renditions_remove on public.assistant_campaign_renditions for delete to authenticated
using (exists (
  select 1 from public.assistant_projects p
  where p.id = assistant_campaign_renditions.project_id
    and p.company_id = assistant_campaign_renditions.company_id
    and coalesce(p.company_id = any (private.member_companies()::uuid[]), false)
    and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
));

-- A designed campaign body: HTML with the same merge fields as the text body, its styles inlined
-- as it goes out. The plain body stays the multipart fallback and what the campaign list shows.
alter table public.campaigns add column html_body text;
alter table public.campaigns add constraint campaigns_html_body_check check (html_body is null or length(html_body) <= 100000);
comment on column public.campaigns.html_body is 'A designed (HTML) campaign body from a board piece: the same merge fields as the text body, styles inlined as it goes out. null for the usual plain-text campaign.';

-- Prompts scheduled to run on their own: the text, whose access they run with, when they next go
-- off and whether they repeat. Firing one starts a durable run in a chat of its own, unattended;
-- what it would change holds for an OK as always. One server (CREWTAVO_SCHEDULER) fires them.
create table public.assistant_scheduled_prompts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  prompt text not null check (length(prompt) between 1 and 4000),
  timezone text not null check (length(timezone) between 2 and 60),
  fire_at timestamptz not null,
  every_unit text check (every_unit is null or every_unit in ('day', 'week', 'month')),
  time_of_day time not null default '08:00:00',
  active boolean not null default true,
  last_fired_at timestamptz,
  last_chat_id uuid references public.assistant_chats (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (active = false or every_unit is not null or fire_at is not null)
);
create index assistant_scheduled_prompts_due_idx on public.assistant_scheduled_prompts (fire_at) where active;
create index assistant_scheduled_prompts_company_idx on public.assistant_scheduled_prompts (company_id, created_at desc);

alter table public.assistant_scheduled_prompts enable row level security;

-- The person whose prompt it is reads and writes their own; owners and admins read them all, since
-- one left running by someone who leaves is theirs to stop. Inserting is always for oneself.
create policy assistant_scheduled_prompts_read on public.assistant_scheduled_prompts for select to authenticated
using (
  coalesce(company_id = any (private.member_companies()::uuid[]), false)
  and (user_id = (select auth.uid()) or company_id = any (private.role_companies('{owner,admin}'::public.member_role[])))
);
create policy assistant_scheduled_prompts_insert on public.assistant_scheduled_prompts for insert to authenticated
with check (
  coalesce(company_id = any (private.member_companies()::uuid[]), false)
  and user_id = (select auth.uid())
);
create policy assistant_scheduled_prompts_update on public.assistant_scheduled_prompts for update to authenticated
using (
  coalesce(company_id = any (private.member_companies()::uuid[]), false)
  and (user_id = (select auth.uid()) or company_id = any (private.role_companies('{owner,admin}'::public.member_role[])))
);
create policy assistant_scheduled_prompts_delete on public.assistant_scheduled_prompts for delete to authenticated
using (
  coalesce(company_id = any (private.member_companies()::uuid[]), false)
  and (user_id = (select auth.uid()) or company_id = any (private.role_companies('{owner,admin}'::public.member_role[])))
);

-- The scheduler's claim: each due prompt is advanced (or, a one-time one, turned off) in the same
-- instant it's handed out, so a minute that overlaps itself never fires one twice. The next fire
-- is the same clock time the next day, week or month in the prompt's own timezone.
create or replace function public.assistant_prompts_claim(p_limit integer default 20)
returns setof public.assistant_scheduled_prompts
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select id
    from public.assistant_scheduled_prompts
    where active and fire_at <= now()
    order by fire_at
    limit greatest(p_limit, 1)
    for update skip locked
  ), advanced as (
    update public.assistant_scheduled_prompts p
    set fire_at = case
        when p.every_unit is null then p.fire_at
        else (
          ((((now() at time zone p.timezone)::date + (case p.every_unit when 'day' then interval '1 day' when 'week' then interval '1 week' else interval '1 month' end))::date)::text || ' ' || p.time_of_day::text)::timestamp at time zone p.timezone
        )
      end,
      active = p.every_unit is not null,
      last_fired_at = now(),
      updated_at = now()
    from due
    where p.id = due.id
    returning p.*
  )
  select * from advanced;
end $$;
revoke all on function public.assistant_prompts_claim(integer) from public;
revoke all on function public.assistant_prompts_claim(integer) from anon;
revoke all on function public.assistant_prompts_claim(integer) from authenticated;
grant execute on function public.assistant_prompts_claim(integer) to service_role;

-- A post made of board artwork, not of a client's place. Photos a post carries must belong to a
-- client who hasn't said no, because they show the client's property; a piece Tavo drew on the
-- campaign board shows no one's, so the business's own artwork files under its project and nothing
-- blocks it. Every other owner type is exactly as before.
create or replace function private.photo_share_problem(p_company uuid, p_owner_type text, p_owner_id uuid, p_content_type text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare v_client uuid;
begin
  if lower(coalesce(p_content_type, '')) not in ('image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png') then return 'format'; end if;
  if p_owner_type = 'assistant_project' then
    if exists (select 1 from public.assistant_projects p where p.company_id = p_company and p.id = p_owner_id) then return null; end if;
    return 'no_client';
  end if;
  v_client := private.attachment_client(p_company, p_owner_type, p_owner_id);
  if v_client is null then return 'no_client'; end if;
  if exists (select 1 from public.clients c where c.id = v_client and c.social_photos_opt_out) then return 'client_opt_out'; end if;
  return null;
end $$;

-- Who a campaign email's audience leaves off, by why, so the send card can say it truthfully
-- ("6 who opted out of marketing are left off"). The same matching as public.campaign_audience;
-- a client counts once, unsubscribing first. Security invoker, as that one is: the caller's own
-- read of clients decides what they see.
create or replace function public.campaign_audience_left_out(p_company_id uuid, p_audience jsonb)
returns table (reason text, clients bigint)
language sql stable security invoker set search_path = '' as $$
  with matched as (
    select c.id, c.email, c.marketing_opt_out
    from public.clients c
    where c.company_id = p_company_id
      and private.campaign_audience_match(c, p_audience)
  ), flagged as (
    select m.*,
      case
        when m.marketing_opt_out then 'opted_out'
        when m.email is null or trim(m.email) !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then 'no_email'
        when exists (select 1 from public.clients o where o.company_id = p_company_id and o.marketing_opt_out and o.email is not null and private.email_key(o.email) = private.email_key(m.email)) then 'opted_out'
        else null
      end as why
    from matched m
  )
  select why as reason, count(*) as clients from flagged where why is not null group by why
$$;
revoke all on function public.campaign_audience_left_out(uuid, jsonb) from public, anon;
grant execute on function public.campaign_audience_left_out(uuid, jsonb) to authenticated, service_role;
