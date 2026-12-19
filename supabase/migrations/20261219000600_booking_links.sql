-- A person's own booking link (Settings → Your booking link): anyone with it picks an open time with
-- them, at /meet/<company>/<link>. No client is made and no address is asked for. The time becomes
-- an entry on their own row of the schedule (a visit of kind 'event' with them listed on it), so the
-- schedule, Find a time, booking forms, their own calendar feed and calendars shared with other
-- businesses all see it as busy without anything new reading it.
--
-- The browser never reads these tables: the API does, for the person whose link it is, and for the
-- public page, which gets back only open times and what the link says about itself.

create table public.booking_links (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  -- Whose time it books. Leaving the team takes the link with it.
  user_id uuid not null,
  -- The last part of its address: /meet/<company slug>/<slug>.
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  active boolean not null default true,
  title text not null default 'Meeting' check (length(btrim(title)) between 1 and 80),
  minutes smallint not null default 30 check (minutes between 15 and 240),
  -- The days of the week it offers, 0 (Sunday) to 6, and the hours on them, where the business is.
  days smallint[] not null default '{1,2,3,4,5}' check (cardinality(days) between 1 and 7 and days <@ '{0,1,2,3,4,5,6}'::smallint[]),
  day_start time not null default '09:00',
  day_end time not null default '17:00',
  -- How soon a time can be booked, and how far ahead.
  notice_minutes integer not null default 240 check (notice_minutes between 0 and 20160),
  horizon_days smallint not null default 30 check (horizon_days between 1 and 90),
  -- Free time kept before and after each booking, and the most bookings a day (null: no limit).
  buffer_minutes smallint not null default 0 check (buffer_minutes between 0 and 120),
  max_per_day smallint check (max_per_day between 1 and 24),
  -- Where it happens, and a note for whoever books, both as the person wrote them.
  place text check (length(place) <= 200),
  note text check (length(note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  unique (company_id, slug),
  unique (company_id, user_id),
  check (day_end > day_start),
  foreign key (company_id, user_id) references public.memberships(company_id, user_id) on delete cascade
);

-- A time booked from a link. The entry on the schedule is the visit; this keeps who booked it and
-- the key to their own page for it, where they can cancel: looked up by its SHA-256, and kept sealed
-- (lib/crypto.ts) so an email about a new time can carry it again.
create table public.meetings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  link_id uuid,
  host_id uuid references auth.users(id) on delete set null,
  visit_id uuid,
  title text not null check (length(btrim(title)) between 1 and 80),
  place text check (length(place) <= 200),
  guest_name text not null check (length(btrim(guest_name)) between 1 and 120),
  guest_email text not null check (length(guest_email) <= 254 and guest_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  guest_phone text check (length(guest_phone) <= 40),
  guest_note text check (length(guest_note) <= 1000),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'booked' check (status in ('booked', 'cancelled')),
  -- Who cancelled: the guest from their page, or the business on its schedule (the visit cancelled,
  -- deleted or moved is told to the guest by the server's meetings task).
  cancelled_by text check (cancelled_by in ('guest', 'business')),
  cancelled_at timestamptz,
  cancel_token_hash text not null unique,
  cancel_token_sealed text not null,
  created_at timestamptz not null default now(),
  unique (company_id, id),
  check (ends_at > starts_at),
  check ((status = 'cancelled') = (cancelled_at is not null)),
  foreign key (company_id, link_id) references public.booking_links(company_id, id) on delete set null (link_id),
  foreign key (company_id, visit_id) references public.visits(company_id, id) on delete set null (visit_id)
);

create index meetings_link_idx on public.meetings (link_id, starts_at) where status = 'booked';
create index meetings_booked_idx on public.meetings (starts_at) where status = 'booked';
create index meetings_visit_idx on public.meetings (visit_id) where visit_id is not null;
create index meetings_guest_idx on public.meetings (link_id, lower(guest_email), starts_at) where status = 'booked';

alter table public.booking_links enable row level security;
alter table public.meetings enable row level security;
-- No policies, and nothing granted: only the API reads or writes them.
revoke all on public.booking_links from anon, authenticated;
revoke all on public.meetings from anon, authenticated;

-- When one person is busy, as booking_busy_times reads a crew: the visits they're on (listed on
-- it, or on a crew of theirs with nobody listed), and busy events on calendars that block time and
-- are theirs, a crew of theirs, or the whole team's. Their booked meetings are visits, so they're in.
create function public.person_busy_times(p_company uuid, p_user uuid, p_from timestamptz, p_to timestamptz)
returns table(starts_at timestamptz, ends_at timestamptz)
language sql stable security definer
set search_path = ''
as $$
  -- Their crews: the ones they're on, and the ones they lead.
  with crews as (
    select m.crew_id from public.crew_members m where m.company_id = p_company and m.user_id = p_user
    union
    select c.id from public.crews c where c.company_id = p_company and c.lead_user_id = p_user
  ),
  tz as (select coalesce(timezone, 'UTC') as name from public.companies where id = p_company)
  select o.starts_at, coalesce(o.ends_at, o.starts_at)
  from public.visits o
  where o.company_id = p_company and o.status <> 'cancelled' and o.starts_at is not null
    and o.starts_at < p_to and coalesce(o.ends_at, o.starts_at) > p_from
    and (exists (select 1 from public.visit_assignees a where a.visit_id = o.id and a.user_id = p_user)
         or (o.crew_id in (select crew_id from crews) and not exists (select 1 from public.visit_assignees a where a.visit_id = o.id)))
  union all
  select b.starts_at, b.ends_at
  from public.calendar_events e
  join public.calendar_sources s on s.id = e.source_id
  cross join tz
  -- An all-day event takes its whole days, where the company is.
  cross join lateral (select case when e.all_day or e.starts_at is null then e.starts_on::timestamp at time zone tz.name else e.starts_at end as starts_at,
                             case when e.all_day or e.ends_at is null then (e.ends_on + 1)::timestamp at time zone tz.name else e.ends_at end as ends_at) b
  where e.company_id = p_company and e.busy and s.enabled and s.blocks_time
    and b.starts_at < p_to and b.ends_at > p_from
    and ((s.crew_id is null and s.user_id is null) or s.user_id = p_user or s.crew_id in (select crew_id from crews))
$$;

revoke all on function public.person_busy_times(uuid, uuid, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.person_busy_times(uuid, uuid, timestamptz, timestamptz) to service_role;

-- Books a time from a link, once the API has checked it's one the link offers: one booking at a time
-- for the company's day (the same lock booking forms take, so the two never both take a time), then
-- the time checked again against everything that makes them busy, with the link's free time around
-- it, and the link's most a day. Makes the entry on their schedule, listed for them, and the meeting.
create function public.book_meeting(
  p_link uuid, p_starts_at timestamptz, p_title text, p_notes text,
  p_name text, p_email text, p_phone text, p_note text, p_cancel_hash text, p_cancel_sealed text
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  l public.booking_links;
  v_tz text;
  v_day date;
  v_ends timestamptz;
  v_visit uuid;
  v_meeting uuid;
begin
  select k.* into l from public.booking_links k
  join public.memberships m on m.company_id = k.company_id and m.user_id = k.user_id and m.active
  where k.id = p_link and k.active;
  if not found then
    raise exception 'This booking link isn''t taking bookings.' using errcode = 'P0002';
  end if;
  select coalesce(timezone, 'UTC') into v_tz from public.companies where id = l.company_id;
  v_ends := p_starts_at + make_interval(mins => l.minutes);
  v_day := (p_starts_at at time zone v_tz)::date;
  if p_starts_at < now() + make_interval(mins => l.notice_minutes)
     or v_day >= (now() at time zone v_tz)::date + l.horizon_days
     or extract(dow from v_day)::smallint <> all (l.days)
     or (p_starts_at at time zone v_tz)::time < l.day_start
     or (v_ends at time zone v_tz)::time > l.day_end
     or (v_ends at time zone v_tz)::date <> v_day then
    raise exception 'That time isn''t offered anymore.' using errcode = 'CBTKN';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('online-booking-day:' || l.company_id::text || ':' || v_day::text, 0));

  if exists (
    select 1 from public.person_busy_times(l.company_id, l.user_id,
      p_starts_at - make_interval(mins => l.buffer_minutes), v_ends + make_interval(mins => l.buffer_minutes)) b
    where b.starts_at < v_ends + make_interval(mins => l.buffer_minutes)
      and b.ends_at > p_starts_at - make_interval(mins => l.buffer_minutes)
  ) then
    raise exception 'That time isn''t offered anymore.' using errcode = 'CBTKN';
  end if;
  if l.max_per_day is not null and (
    select count(*) from public.meetings g
    where g.link_id = l.id and g.status = 'booked' and (g.starts_at at time zone v_tz)::date = v_day
  ) >= l.max_per_day then
    raise exception 'That time isn''t offered anymore.' using errcode = 'CBTKN';
  end if;
  -- Two upcoming at most for one email from one link: a page can't fill someone's week.
  if (
    select count(*) from public.meetings g
    where g.link_id = l.id and g.status = 'booked' and g.ends_at > now() and lower(g.guest_email) = lower(btrim(p_email))
  ) >= 2 then
    raise exception 'You already have times booked from this link.' using errcode = 'CBONE';
  end if;

  -- Listing them on it sends them the schedule's own "You're on …" notice, with the time.
  insert into public.visits (company_id, kind, title, starts_at, ends_at, status, notes)
  values (l.company_id, 'event', btrim(p_title), p_starts_at, v_ends, 'scheduled', p_notes)
  returning id into v_visit;
  insert into public.visit_assignees (company_id, visit_id, user_id) values (l.company_id, v_visit, l.user_id);

  insert into public.meetings (company_id, link_id, host_id, visit_id, title, place, guest_name, guest_email, guest_phone, guest_note, starts_at, ends_at, cancel_token_hash, cancel_token_sealed)
  values (l.company_id, l.id, l.user_id, v_visit, l.title, l.place, btrim(p_name), btrim(p_email), nullif(btrim(p_phone), ''), nullif(btrim(p_note), ''), p_starts_at, v_ends, p_cancel_hash, p_cancel_sealed)
  returning id into v_meeting;

  return jsonb_build_object('meeting_id', v_meeting, 'visit_id', v_visit, 'starts_at', p_starts_at, 'ends_at', v_ends);
end $$;

revoke all on function public.book_meeting(uuid, timestamptz, text, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.book_meeting(uuid, timestamptz, text, text, text, text, text, text, text, text) to service_role;

-- Cancels a booked meeting and takes its entry off the schedule, once: whoever cancels second finds
-- it cancelled already (false). The person whose link it is cancelling it themselves isn't told
-- about their own change (p_quiet); whoever booked it cancelling is, by the schedule's own notice.
create function public.cancel_meeting(p_meeting uuid, p_by text, p_quiet boolean default false)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
declare
  v_visit uuid;
  v_quiet text := coalesce(current_setting('crewtavo.schedule_quiet', true), '');
begin
  if p_by not in ('guest', 'business') then
    raise exception 'Unknown canceller';
  end if;
  update public.meetings set status = 'cancelled', cancelled_by = p_by, cancelled_at = now()
  where id = p_meeting and status = 'booked'
  returning visit_id into v_visit;
  if not found then
    return false;
  end if;
  if v_visit is not null then
    if p_quiet then perform set_config('crewtavo.schedule_quiet', 'on', true); end if;
    update public.visits set status = 'cancelled' where id = v_visit and status <> 'cancelled';
    if p_quiet then perform set_config('crewtavo.schedule_quiet', v_quiet, true); end if;
  end if;
  return true;
end $$;

revoke all on function public.cancel_meeting(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.cancel_meeting(uuid, text, boolean) to service_role;
