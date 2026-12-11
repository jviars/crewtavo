-- A membership's price is its plan's price (20261211100000_memberships.sql). Three things billed
-- more than that:
--
--   1. The membership's job got the price list's "Add to every job" items (a $5 trip charge made a
--      $45 a month plan a $50 one, on autopay). A membership's job is the plan's one line, so it's
--      left as enrolment made it. Every other job gets them as before.
--   2. The company's minimum charge topped a plan's invoice up (a $45 month under a $100 minimum
--      was billed $100). An invoice for a membership's job takes no minimum. Every other invoice
--      takes it as before.
--   3. A membership the office ended before its start day kept a job that ended on the start day,
--      so its first month was still billed and its first-day visit stayed. It never began, so its
--      job now ends the day before it would have started: no month is billed and no visit is left.

-- 1. "Add to every job" items, on a job that isn't a membership's.
create or replace function private.every_job_items_job() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  begin
    -- A membership's job is billed at the plan's price, so nothing is added to it. The trigger runs
    -- as the transaction ends, by when enrolment (public.enroll_membership) has made the membership.
    if exists (select 1 from public.jobs where id = new.id and quote_id is null and status not in ('completed', 'archived'))
       and not exists (select 1 from public.client_memberships m where m.job_id = new.id) then
      perform private.add_every_job_items(null, new.id);
    end if;
  exception when others then
    raise warning 'The every-job items weren''t put on job %: %', new.id, sqlerrm;
  end;
  return null;
end $$;

-- 2. The minimum charge, on an invoice that isn't for a membership's job.
create or replace function private.invoice_minimum() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind in ('standard', 'visits') and new.minimum_charge is null and (new.job_id is not null or (select auth.uid()) is not null)
     -- A plan's month or term is billed at the plan's price, however small.
     and not exists (select 1 from public.client_memberships m where m.job_id = new.job_id) then
    select case when jsonb_typeof(c.settings -> 'minimum_charge') = 'number' and (c.settings ->> 'minimum_charge')::numeric > 0
                then round((c.settings ->> 'minimum_charge')::numeric, 2) end
      into new.minimum_charge
      from public.companies c where c.id = new.company_id;
  end if;
  return new;
end $$;

-- 3. The office ends a membership today: its job ends today (the API takes its waiting visits off),
-- and a month already started is still billed on its day. One that hasn't started yet never bills:
-- its job ends the day before its start day, which is before its first month and its first visit.
-- Returns the job, for the visits.
create or replace function public.end_membership(p_membership uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  m public.client_memberships;
  v_today date;
  v_last date;
begin
  select * into m from public.client_memberships where id = p_membership for update;
  if not found or not private.is_member(m.company_id) then
    raise exception 'Membership not found' using errcode = 'P0002';
  end if;
  if not private.membership_office(m.company_id) then
    raise exception 'Only the office with the invoices area can end a membership' using errcode = '42501';
  end if;
  if m.status <> 'active' then
    raise exception 'This membership has ended already' using errcode = '22023';
  end if;
  v_today := private.company_today(m.company_id);
  -- The job's last day: today, or the day before the start day when that's still to come.
  v_last := case when v_today < m.starts_on then m.starts_on - 1 else v_today end;
  update public.client_memberships set status = 'cancelled', renews = false, ended_on = greatest(v_today, starts_on),
    end_reason = 'office', ended_by = (select auth.uid())
  where id = m.id;
  update public.jobs set ends_on = v_last where id = m.job_id and (ends_on is null or ends_on > v_last);
  perform private.emit(m.company_id, 'membership.ended', 'client', m.client_id,
    format('%s''s %s was ended', private.client_name(m.client_id), (select name from public.membership_plans where id = m.plan_id)),
    jsonb_build_object('membership_id', m.id, 'reason', 'office'));
  return m.job_id;
end $$;
