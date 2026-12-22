-- "Couldn't do it": a crew member on a visit says it couldn't be done, and why.
--
-- Until now a locked gate or a loose dog left two choices: finish the visit, which bills it (on a
-- repeating job with autopay it lines up the client's charge within seconds), or type a note that
-- told nobody. A report is the reason, a few words, the photos taken for it, and when it was tapped.
--
--   * The visit goes back to scheduled: not finished, so nothing bills, no payment for work starting
--     goes out, and the job stays open. Its clocks end, as when a visit is finished.
--   * The people who schedule are told (the office with the schedule area, and the lead of its crew),
--     except whoever reported it, with a link that opens the visit.
--   * A report is open until the visit moves on: started again, finished, moved, cancelled or given to
--     another crew, or until someone who schedules it marks it seen to.
--   * The client isn't told: what to say, and when to come back, is the office's to decide.
--
-- Sent by a phone that may have had no signal since the tap, so it's safe to send twice (the phone
-- makes the id), it's dated when it was tapped, and one the visit has moved on from changes nothing.
-- The previous release doesn't know about any of this: it reads and writes visits as before.

create table public.visit_misses (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  visit_id uuid not null,
  reason text not null check (reason in ('no_access', 'animal', 'nobody_there', 'weather', 'equipment', 'client_said_no', 'other')),
  note text check (length(note) between 1 and 1000),
  -- Photos taken for it, by the ids the phone gave them. They upload on their own, and may arrive after it.
  photo_ids uuid[] not null default '{}' check (cardinality(photo_ids) <= 20),
  reported_by uuid references auth.users (id) on delete set null,
  reported_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  handled_at timestamptz,
  handled_by uuid references auth.users (id) on delete set null,
  foreign key (company_id, visit_id) references public.visits (company_id, id) on delete cascade,
  check (reason <> 'other' or note is not null)
);
comment on table public.visit_misses is 'A visit the crew couldn''t do, and why (report_visit_miss). Open until handled_at: the visit was started again, finished, moved or cancelled, or the office saw to it.';
comment on column public.visit_misses.photo_ids is 'attachments.id of the photos taken for it. One missing there hasn''t uploaded yet, or was removed.';
create unique index visit_misses_open_idx on public.visit_misses (visit_id) where handled_at is null;
create index visit_misses_company_idx on public.visit_misses (company_id, reported_at desc) where handled_at is null;
create index visit_misses_visit_idx on public.visit_misses (visit_id);

alter table public.visit_misses enable row level security;
-- Whoever can read the visit reads what was reported on it. A sub reads their own reports only: the
-- team's words about a client aren't written for them.
create policy visit_misses_read on public.visit_misses for select to authenticated
  using (private.is_member(company_id) and exists (select 1 from public.visits v where v.id = visit_id));
create policy visit_misses_sub_read on public.visit_misses for select to authenticated
  using (reported_by = (select auth.uid()) and (company_id, visit_id) in (select s.company_id, s.visit_id from private.my_sub_visits() s));
-- Written only by the functions below.
revoke all on public.visit_misses from anon, authenticated;
grant select on public.visit_misses to authenticated;

-- What a reason says in the office's notification (packages/core/src/i18n/es/notices.ts has the Spanish).
create function private.visit_miss_words(p_reason text) returns text
language sql immutable set search_path = '' as $$
  select case p_reason
    when 'no_access' then 'Couldn''t get in.'
    when 'animal' then 'A dog or other animal was in the way.'
    when 'nobody_there' then 'Nobody was there.'
    when 'weather' then 'The weather stopped them.'
    when 'equipment' then 'An equipment problem.'
    when 'client_said_no' then 'The client said not today.'
  end
$$;

-- A visit that moves on is no longer one that couldn't be done.
create function private.visit_miss_settled() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.visit_misses set handled_at = now(), handled_by = (select auth.uid())
  where visit_id = new.id and handled_at is null;
  return null;
end $$;
create trigger settles_miss after update on public.visits
  for each row when (old.status is distinct from new.status or old.scheduled_on is distinct from new.scheduled_on
    or old.starts_at is distinct from new.starts_at or old.crew_id is distinct from new.crew_id)
  execute function private.visit_miss_settled();

-- Reports a visit that couldn't be done. Returns what came of it:
--   'told'       it's reported (or was already: the same report sent twice)
--   'moved'      the visit is on another day than the phone showed: the office has it in hand
--   'under_way'  someone else set off for it or started it after the tap
--   'completed', 'cancelled'  it had already ended that way
create function public.report_visit_miss(
  p_visit uuid, p_id uuid, p_reason text, p_note text default null, p_photos uuid[] default '{}',
  p_day date default null, p_at timestamptz default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v public.visits;
  v_me uuid := (select auth.uid());
  v_note text := nullif(btrim(p_note), '');
  -- When it was tapped, if that's believable: a phone with no signal sends it later.
  v_at timestamptz := case when p_at <= now() and p_at >= now() - interval '3 days' then p_at else now() end;
  v_was text := coalesce(current_setting('crewtavo.visit_miss', true), '');
  v_entry uuid;
  v_client uuid;
  v_name text;
  v_tz text;
  v_country text;
  v_when text;
  v_title text;
begin
  select * into v from public.visits where id = p_visit;
  if not found or v_me is null or not (
    (private.is_member(v.company_id) and (private.schedules_crew(v.company_id, v.crew_id) or private.works_visit(v.id)))
    or exists (select 1 from private.my_sub_visits() s where s.visit_id = v.id)
  ) then
    raise exception 'That visit wasn''t found.' using errcode = 'P0002';
  end if;
  if p_reason = 'other' and v_note is null then
    raise exception 'Say what happened, so the office knows.' using errcode = '22023';
  end if;
  select * into v from public.visits where id = p_visit for update;
  if exists (select 1 from public.visit_misses m where m.id = p_id) then
    return 'told';
  end if;
  if v.status in ('completed', 'cancelled') then
    return v.status;
  end if;
  if v.scheduled_on is distinct from p_day then
    return 'moved';
  end if;
  if exists (
    select 1 from public.activity a
    where a.subject_type = 'visit' and a.subject_id = v.id and a.verb in ('visit.en_route', 'visit.started')
      and a.created_at > v_at and a.actor_id is distinct from v_me
  ) then
    return 'under_way';
  end if;

  -- The phone stops its own person's clock first, with where they were. Whoever else is on it stops here.
  for v_entry in select t.id from public.time_entries t where t.company_id = v.company_id and t.visit_id = v.id and t.ended_at is null loop
    begin
      perform private.finished_visit_clock(v_entry, v_at);
    exception when others then
      raise warning 'ending a clock on a visit that couldn''t be done: %', sqlerrm;
    end;
  end loop;

  if v.status in ('en_route', 'in_progress') then
    perform set_config('crewtavo.visit_miss', v.id::text, true);
    update public.visits set status = 'scheduled', eta_at = null where id = v.id;
    perform set_config('crewtavo.visit_miss', v_was, true);
  end if;
  -- One open report on a visit: a newer one takes its place.
  update public.visit_misses set handled_at = now() where visit_id = v.id and handled_at is null;
  insert into public.visit_misses (id, company_id, visit_id, reason, note, photo_ids, reported_by, reported_at)
  values (coalesce(p_id, gen_random_uuid()), v.company_id, v.id, p_reason, v_note, coalesce(p_photos, '{}'), v_me, v_at);

  v_client := private.visit_client(v);
  select timezone, country into v_tz, v_country from public.companies where id = v.company_id;
  select coalesce(nullif(btrim(p.full_name), ''), 'A crew member') into v_name from public.profiles p where p.user_id = v_me;
  v_name := coalesce(v_name, 'A crew member');
  v_when := rtrim(private.visit_when(v.starts_at, v.scheduled_on, v_tz, v_country), '.');
  v_title := v.title || case when v_client is null then '' else ' (' || private.client_name(v_client) || ')' end;
  perform private.emit(v.company_id, 'visit.missed', 'visit', v.id, format('Couldn''t be done: %s', v_title),
    jsonb_build_object('kind', v.kind, 'client_id', v_client, 'reason', p_reason));
  insert into public.notifications (company_id, user_id, kind, title, body, link)
  select v.company_id, u, 'visit_miss', left(format('%s couldn''t do %s', v_name, v_title), 300),
    concat_ws(' ', case when v.scheduled_on is not null then 'Booked ' || v_when || '.' end, private.visit_miss_words(p_reason), v_note),
    '/schedule?date=' || coalesce(v.scheduled_on::text, '') || '&visit=' || v.id
  from (select o from private.schedule_office(v.company_id) o union select l from private.visit_crew_lead(v.company_id, v.id) l) told(u)
  where u <> v_me;
  return 'told';
end $$;

-- Seen to: whoever schedules the visit closes the report without moving it.
create function public.visit_miss_handled(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.visit_misses;
begin
  select * into m from public.visit_misses where id = p_id;
  if not found or not private.schedules_crew(m.company_id, private.visit_crew(m.visit_id)) then
    raise exception 'That report wasn''t found.' using errcode = 'P0002';
  end if;
  update public.visit_misses set handled_at = now(), handled_by = (select auth.uid()) where id = p_id and handled_at is null;
end $$;

revoke all on function private.visit_miss_words(text), private.visit_miss_settled() from public;
revoke all on function public.report_visit_miss(uuid, uuid, text, text, uuid[], date, timestamptz), public.visit_miss_handled(uuid) from public, anon;
grant execute on function public.report_visit_miss(uuid, uuid, text, text, uuid[], date, timestamptz), public.visit_miss_handled(uuid) to authenticated;

-- A sub never moves a visit back a step, except by saying it couldn't be done (report_visit_miss,
-- which checks it's theirs). The rest is as it was.
create or replace function private.visit_sub_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  free constant text[] := array['status', 'notes', 'completed_at', 'completed_by', 'updated_at', 'eta_at'];
  steps constant text[] := array['en_route', 'in_progress', 'completed'];
begin
  if (select auth.uid()) is null or not (old.company_id = any (private.sub_companies())) then return new; end if;
  if coalesce(current_setting('crewtavo.visit_miss', true), '') = old.id::text then return new; end if;
  if to_jsonb(new) - free is distinct from to_jsonb(old) - free then
    raise exception 'You can change a visit''s status and notes. Ask the office about anything else.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status
     and (old.status in ('completed', 'cancelled') or new.status <> all (steps)) then
    raise exception 'Ask the office to cancel, move or reopen this visit.' using errcode = '42501';
  end if;
  if array_position(steps, new.status) < coalesce(array_position(steps, old.status), 0) then
    raise exception 'Ask the office to move this visit back a step.' using errcode = '42501';
  end if;
  new.completed_at := case
    when new.status = 'completed' and old.completed_at is null
         and new.completed_at <= now() and new.completed_at >= now() - interval '3 days' then new.completed_at
    when new.status = 'completed' then coalesce(old.completed_at, now())
    else old.completed_at end;
  new.completed_by := case when new.status = 'completed' and old.completed_at is null then (select auth.uid()) else old.completed_by end;
  return new;
end $$;

select private.fold_member_checks();
