-- Saved and emailed reports (Metrics → Saved reports): a Metrics view with its dates and filters,
-- kept under a name, and, when it's scheduled, emailed weekly or monthly to the team members chosen,
-- as CSV and/or PDF (apps/api/src/services/savedReports.ts).
--
-- Everyone who opens Metrics (owners, admins and office staff with "Finance and metrics") sees the
-- company's saved reports and saves their own; the one who saved a report changes or deletes it, and
-- so do owners and admins. Who it's emailed to is checked again on every send, by what each person
-- may see then: the server builds each one's copy with their own role and areas.
--
-- A schedule sends at 7am where the business is (companies.timezone), on a weekday for a weekly report
-- and on a day of the month (1-28) for a monthly one. Each email covers the period just ended: the
-- 7 days before the day it's sent, or the month before. claim_saved_reports (the server's "reports"
-- task) queues each report that's due in the outbox ("report.send") and moves it to its next time, so
-- a server that was off sends what's due once, not every send it missed.
--
-- Anyone it's emailed to can stop it with the link in the email (saved_report_optouts), and it stays
-- stopped if they're taken off the list and put back; only they can start it again.

create table public.saved_reports (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  view text not null check (view in ('sales', 'work', 'team', 'scorecards', 'clients')),
  -- The dates as the page's picker has them: a preset (core REPORT_PRESETS), or custom with its dates.
  range_preset text not null default 'month'
    check (range_preset in ('month', 'last_month', '30d', '90d', 'quarter', 'last_quarter', 'year', 'last_year', 'custom')),
  range_from date,
  range_to date,
  -- The view's own choices: for scorecards, person (a user id) and callback_days.
  filters jsonb not null default '{}' check (jsonb_typeof(filters) = 'object'),
  schedule text not null default 'none' check (schedule in ('none', 'weekly', 'monthly')),
  -- Weekly: the ISO weekday (1 Monday ... 7 Sunday). Monthly: the day of the month, 1 to 28.
  send_day smallint not null default 1 check (send_day between 1 and 28),
  formats text[] not null default '{pdf,csv}' check (cardinality(formats) between 1 and 2 and formats <@ '{pdf,csv}'),
  next_send_at timestamptz,
  last_sent_at timestamptz,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (range_preset <> 'custom' or (range_from is not null and range_to is not null and range_from <= range_to)),
  check (schedule <> 'weekly' or send_day between 1 and 7),
  unique (company_id, id)
);
create index saved_reports_company on public.saved_reports (company_id, name);
create index saved_reports_due on public.saved_reports (next_send_at) where schedule <> 'none';

-- Who it's emailed to: team members of the company (a person who leaves is taken off with their membership).
create table public.saved_report_recipients (
  report_id uuid not null,
  company_id uuid not null,
  user_id uuid not null,
  -- The outbox job that last sent it to them, so a send that's tried again doesn't send it twice.
  last_sent_job bigint,
  created_at timestamptz not null default now(),
  primary key (report_id, user_id),
  foreign key (company_id, report_id) references public.saved_reports(company_id, id) on delete cascade,
  foreign key (company_id, user_id) references public.memberships(company_id, user_id) on delete cascade
);
create index saved_report_recipients_user on public.saved_report_recipients (company_id, user_id);

-- Who stopped it: with the email's link (the server) or in Metrics (themselves).
create table public.saved_report_optouts (
  report_id uuid not null,
  company_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (report_id, user_id),
  foreign key (company_id, report_id) references public.saved_reports(company_id, id) on delete cascade
);

/** The next time a report is sent after `p_after`: 7am where the business is, on its day. */
create or replace function private.report_next_send(p_schedule text, p_day integer, p_tz text, p_after timestamptz)
returns timestamptz language plpgsql stable set search_path = '' as $$
declare
  v_tz text := coalesce(nullif(p_tz, ''), 'UTC');
  v_local timestamp := p_after at time zone v_tz;
  v_day date := v_local::date;
  v_at timestamp;
begin
  if p_schedule = 'weekly' then
    v_at := (v_day + ((p_day - extract(isodow from v_day)::integer + 7) % 7)) + time '07:00';
    if v_at <= v_local then v_at := v_at + interval '7 days'; end if;
  elsif p_schedule = 'monthly' then
    v_at := (date_trunc('month', v_local)::date + (p_day - 1)) + time '07:00';
    if v_at <= v_local then v_at := ((date_trunc('month', v_local) + interval '1 month')::date + (p_day - 1)) + time '07:00'; end if;
  else
    return null;
  end if;
  return v_at at time zone v_tz;
end $$;

/** The dates a report sent on `p_day` (a date where the business is) covers: the 7 days before it, or the month before. */
create or replace function private.report_period(p_schedule text, p_day date, out from_date date, out to_date date)
language sql immutable set search_path = '' as $$
  select case when p_schedule = 'monthly' then (date_trunc('month', p_day) - interval '1 month')::date else p_day - 7 end,
         case when p_schedule = 'monthly' then date_trunc('month', p_day)::date - 1 else p_day - 1 end
$$;

/**
 * Keeps what a person can't set: the company and who saved it stay, and when it's next sent follows
 * its schedule (worked out again when the schedule changes). The server's own claim moves it on.
 */
create or replace function private.saved_report_guard() returns trigger language plpgsql set search_path = '' as $$
declare
  v_tz text;
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' then
    new.company_id := old.company_id;
    new.created_by := old.created_by;
  end if;
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' then new.created_by := auth.uid(); new.last_sent_at := null; else new.last_sent_at := old.last_sent_at; end if;
    if tg_op = 'INSERT' or new.schedule is distinct from old.schedule or new.send_day is distinct from old.send_day then
      select timezone into v_tz from public.companies where id = new.company_id;
      new.next_send_at := private.report_next_send(new.schedule, new.send_day, v_tz, now());
    else
      new.next_send_at := old.next_send_at;
    end if;
  elsif new.schedule = 'none' then
    new.next_send_at := null;
  end if;
  return new;
end $$;
create trigger saved_report_guard before insert or update on public.saved_reports
  for each row execute function private.saved_report_guard();

/**
 * The server's "reports" task: each scheduled report whose time has come is queued to be emailed
 * (outbox topic "report.send", with the dates it covers) and moved on to its next time. Safe to run
 * twice at once: a report another run holds is passed over. Returns how many were queued.
 */
create or replace function public.claim_saved_reports(p_limit integer default 50)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_period record;
  v_n integer := 0;
begin
  for r in
    select s.id, s.company_id, s.schedule, s.send_day, s.next_send_at, coalesce(c.timezone, 'UTC') as tz
    from public.saved_reports s
    join public.companies c on c.id = s.company_id
    where s.schedule <> 'none' and s.next_send_at <= now()
    order by s.next_send_at
    limit greatest(p_limit, 1)
    for update of s skip locked
  loop
    v_period := private.report_period(r.schedule, (r.next_send_at at time zone r.tz)::date);
    insert into public.outbox (company_id, topic, payload)
    values (r.company_id, 'report.send', jsonb_build_object('report_id', r.id, 'from', v_period.from_date, 'to', v_period.to_date));
    update public.saved_reports
    set next_send_at = private.report_next_send(r.schedule, r.send_day, r.tz, greatest(now(), r.next_send_at)), last_sent_at = now()
    where id = r.id;
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

alter table public.saved_reports enable row level security;
alter table public.saved_report_recipients enable row level security;
alter table public.saved_report_optouts enable row level security;

-- Metrics: owners, admins and office staff with "Finance and metrics".
create policy saved_reports_read on public.saved_reports for select to authenticated
  using (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'reports'));
create policy saved_reports_add on public.saved_reports for insert to authenticated
  with check (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'reports'));
create policy saved_reports_change on public.saved_reports for update to authenticated
  using (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'reports')
         and (created_by = (select auth.uid()) or private.has_role(company_id, '{owner,admin}')))
  with check (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'reports'));
create policy saved_reports_remove on public.saved_reports for delete to authenticated
  using (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'reports')
         and (created_by = (select auth.uid()) or private.has_role(company_id, '{owner,admin}')));

create policy saved_report_recipients_read on public.saved_report_recipients for select to authenticated
  using (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'reports'));
-- The list is changed by whoever may change the report.
create policy saved_report_recipients_change on public.saved_report_recipients for all to authenticated
  using (exists (select 1 from public.saved_reports s where s.id = report_id and s.company_id = saved_report_recipients.company_id
                 and private.has_role(s.company_id, '{owner,admin,office}') and private.has_perm(s.company_id, 'reports')
                 and (s.created_by = (select auth.uid()) or private.has_role(s.company_id, '{owner,admin}'))))
  with check (exists (select 1 from public.saved_reports s where s.id = report_id and s.company_id = saved_report_recipients.company_id
                      and private.has_role(s.company_id, '{owner,admin,office}') and private.has_perm(s.company_id, 'reports')
                      and (s.created_by = (select auth.uid()) or private.has_role(s.company_id, '{owner,admin}'))));

-- A person sees and changes only their own: nobody turns someone else's emails back on.
create policy saved_report_optouts_own on public.saved_report_optouts for all to authenticated
  using (user_id = (select auth.uid()) and company_id = any ((select private.member_companies())::uuid[]))
  with check (user_id = (select auth.uid()) and exists (select 1 from public.saved_reports s where s.id = report_id and s.company_id = saved_report_optouts.company_id));

revoke all on public.saved_reports, public.saved_report_recipients, public.saved_report_optouts from anon, authenticated;
grant select, insert, delete on public.saved_reports to authenticated;
grant update (name, view, range_preset, range_from, range_to, filters, schedule, send_day, formats) on public.saved_reports to authenticated;
grant select, insert, delete on public.saved_report_recipients, public.saved_report_optouts to authenticated;
grant select, insert, update, delete on public.saved_reports, public.saved_report_recipients, public.saved_report_optouts to service_role;

revoke all on function private.report_next_send(text, integer, text, timestamptz), private.report_period(text, date),
  private.saved_report_guard(), public.claim_saved_reports(integer) from public, anon, authenticated;
-- The guard runs as the person saving it, and works out the next send with this.
grant execute on function private.report_next_send(text, integer, text, timestamptz) to authenticated, service_role;
grant execute on function private.report_period(text, date) to service_role;
grant execute on function public.claim_saved_reports(integer) to service_role;

-- The new policies look the person's companies up once per query, as every other policy does.
select private.fold_member_checks();

notify pgrst, 'reload schema';
