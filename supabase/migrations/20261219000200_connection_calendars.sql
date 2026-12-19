-- A connected business's busy times on the schedule, as one more calendar
-- (20261219000000_connected_businesses.sql; apps/api/src/integrations/calendars.ts reads it).
--
-- What goes to them is only when we're busy: a start and an end, or a whole day. No client, no
-- address, no crew, no visit's name. The server rounds each visit out to the half hour and joins
-- the ones that overlap or meet, so visits close together come as one block (apps/api/src/services/
-- connectionWork.ts mergeBusy), and sends a week back at most. Only while we let them see it
-- ('calendar' in what they may do here).

alter table public.calendar_sources drop constraint calendar_sources_kind_check;
alter table public.calendar_sources add constraint calendar_sources_kind_check check (kind = any (array['ics', 'google', 'file', 'connection']::text[]));
alter table public.calendar_sources drop constraint calendar_sources_app_check;
alter table public.calendar_sources add constraint calendar_sources_app_check
  check (app = any (array['google_calendar', 'zoho_calendar', 'outlook_calendar', 'apple_calendar', 'ics_calendar', 'crewtavo']::text[]));
alter table public.calendar_sources add column connection_id uuid;
alter table public.calendar_sources add constraint calendar_sources_connection_fkey
  foreign key (company_id, connection_id) references public.connections (company_id, id) on delete cascade;
alter table public.calendar_sources add constraint calendar_sources_connection_check check ((kind = 'connection') = (connection_id is not null));
create unique index calendar_sources_connection_idx on public.calendar_sources (connection_id) where connection_id is not null;
comment on column public.calendar_sources.connection_id is 'A connected business''s busy times (kind connection), read from its Crewtavo with the connection''s secret.';

-- When this company is busy from p_from through p_to (days in its zone): visits that aren't
-- cancelled, as their times or, without times, their day. Only the server's key calls it, for a
-- connection that lets the other side see our calendar (services/connections.ts merges the blocks).
create function public.connection_busy_times(p_company uuid, p_from date, p_to date)
returns table (starts_at timestamptz, ends_at timestamptz, day date)
language sql stable security definer set search_path = '' as $$
  select
    v.starts_at,
    case when v.starts_at is not null then coalesce(v.ends_at, v.starts_at + interval '1 hour') end,
    case when v.starts_at is null then v.scheduled_on end
  from public.visits v
  join public.companies c on c.id = v.company_id
  where v.company_id = p_company
    and v.status not in ('cancelled', 'unscheduled')
    and p_to >= p_from and p_to - p_from <= 190
    and coalesce((v.starts_at at time zone coalesce(c.timezone, 'UTC'))::date, v.scheduled_on) between p_from and p_to
  order by 1 nulls last, 3
  limit 5000
$$;
revoke all on function public.connection_busy_times(uuid, date, date) from public, anon, authenticated;
grant execute on function public.connection_busy_times(uuid, date, date) to service_role;
