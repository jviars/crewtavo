-- One more thing a rule can start on that's about something not happening (part of Tavo's beta: "warn
-- me when a job runs long"), beside the two in 20261224110000_watch_visits_and_messages.sql:
--
--   visit.running_long   a visit that was started and isn't marked done, the rule's wait after the
--                        length booked for it was up. Crews forget to tap Complete visit, so it says
--                        "still open past its booked time", never that they're slow.
--
--   started       when someone last tapped Start visit, or the clock already running on it by then: a
--                 crew lead can clock the crew in before the tap, and a tap with no signal arrives
--                 late. The clock at the property never taps Start at all, so without a tap it's the
--                 first clock on it. One put back (couldn't be done, or tapped by mistake) and started
--                 again counts from the second start, and one left open that they came back to on
--                 another day, 12 hours or more after, from that day. With neither a tap nor a clock,
--                 nobody knows when it started, and it's never long.
--   the length    from its start to its end on the schedule, or for one at any time that day, its
--                 recurring job's minutes per visit. That's how long the crew is there, not each
--                 person's hours added up (core dispatch.ts visitHours), so the crew's size changes
--                 nothing. A one-off job's visit at any time has no length anyone gave it (its job only
--                 holds the 60 minutes every job begins with), so it's never long.
--   early, late   it's the length that counts: started an hour late, it's long an hour later. Breaks
--                 and clocking out don't stop the count: the crew's next visit waits all the same.
--   still open    marked under way, or with someone's clock on it now though nobody tapped Start. One
--                 moved to a later day while it was open is only told while someone's clock is on it.
--   told once     for each rule, once a visit: one left open overnight, or worked on again the next
--                 day, isn't told again. One moved to another day and long then too is, as
--                 visit.not_started is. Only what came due in the last 2 hours, and at any hour.
--
-- It tells the team, never the client (core automations.ts WATCHED). Which visit the crew does next,
-- and whether it will be late, isn't in it: a run carries only the visit, and Tavo looks up the rest.
--
-- supabase/tests/watch_visit_running_long_test.sql covers it.

-- The few visits under way, looked for each minute.
create index visits_under_way_idx on public.visits (company_id) where status = 'in_progress';

-- As in 20261224110000_watch_visits_and_messages.sql, with visit.running_long.
create or replace function public.emit_watch_events(p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_rule record;
  v_n integer;
  v_count integer := 0;
begin
  for v_rule in
    select r.id, r.company_id, r.trigger, make_interval(mins => r.delay_minutes) as wait,
           coalesce(c.timezone, 'UTC') as tz, private.arrival_window(c.settings) as arrival
      from public.automation_rules r join public.companies c on c.id = r.company_id
     where r.enabled and r.trigger in ('visit.not_started', 'visit.running_long', 'message.unanswered')
     order by r.id
  loop
    -- Two servers at once queue it once.
    perform pg_advisory_xact_lock(hashtext('watch:' || v_rule.id::text));
    if v_rule.trigger = 'visit.not_started' then
      insert into public.automation_runs (company_id, rule_id, subject_type, subject_id, run_after, created_at)
      select v.company_id, v_rule.id, 'visit', v.id, p_now, p_now
        from public.visits v
       where v.company_id = v_rule.company_id
         and v.kind in ('job', 'assessment')
         and v.status in ('scheduled', 'en_route')
         and v.starts_at <= p_now - v_rule.arrival - v_rule.wait
         and v.starts_at > p_now - v_rule.arrival - v_rule.wait - interval '2 hours'
         -- A clock started at the property, without Start being tapped: they're there.
         and not exists (select 1 from public.time_entries t where t.visit_id = v.id)
         -- Reported as one they couldn't do (visit_misses): the office was told, and why.
         and not exists (select 1 from public.visit_misses m where m.visit_id = v.id and m.handled_at is null)
         and not exists (select 1 from public.automation_runs x
                          where x.rule_id = v_rule.id and x.subject_id = v.id and x.status <> 'cancelled'
                            and x.created_at >= (v.starts_at at time zone v_rule.tz)::date::timestamp at time zone v_rule.tz);
    elsif v_rule.trigger = 'visit.running_long' then
      insert into public.automation_runs (company_id, rule_id, subject_type, subject_id, run_after, created_at)
      select v.company_id, v_rule.id, 'visit', v.id, p_now, p_now
        from (
          select u.id from public.visits u where u.company_id = v_rule.company_id and u.status = 'in_progress'
          union
          select t.visit_id from public.time_entries t
           where t.company_id = v_rule.company_id and t.ended_at is null and t.category in ('visit', 'assessment')
        ) under_way
        join public.visits v on v.id = under_way.id
        left join public.jobs j on j.id = v.job_id and j.kind = 'recurring'
       cross join lateral (
          select max(a.created_at) as at from public.activity a
           where a.subject_type = 'visit' and a.subject_id = v.id and a.verb = 'visit.started' and v.status = 'in_progress'
        ) tap
       cross join lateral (
          select min(s.at) as at, bool_or(s.running) as on_it
            from (
              select g.at, g.running, max(g.at) over () as latest
                from (
                  select tap.at, false as running where tap.at is not null
                  union all
                  -- Not a clock that was over by the last Start: that was before it was put back, and begun again.
                  select t.started_at, t.ended_at is null from public.time_entries t
                   where t.visit_id = v.id and t.category in ('visit', 'assessment')
                     and (tap.at is null or t.ended_at is null or t.ended_at > tap.at)
                ) g
            ) s
           where s.at > s.latest - interval '12 hours'
        ) began
       cross join lateral (select began.at + coalesce(v.ends_at - v.starts_at, make_interval(mins => j.visit_duration_min)) as at) up
       where v.kind in ('job', 'assessment')
         and v.status in ('scheduled', 'en_route', 'in_progress')
         and (began.on_it or v.scheduled_on <= (p_now at time zone v_rule.tz)::date)
         and up.at <= p_now - v_rule.wait
         and up.at > p_now - v_rule.wait - interval '2 hours'
         -- Reported as one they couldn't do, and not started since: the office was told, and why.
         and not exists (select 1 from public.visit_misses m where m.visit_id = v.id and m.handled_at is null)
         and not exists (select 1 from public.automation_runs x
                          where x.rule_id = v_rule.id and x.subject_id = v.id and x.status <> 'cancelled'
                            and x.created_at >= least(began.at, v.scheduled_on::timestamp at time zone v_rule.tz));
    elsif extract(hour from p_now at time zone v_rule.tz) between 8 and 20 then
      insert into public.automation_runs (company_id, rule_id, subject_type, subject_id, run_after, created_at)
      select v_rule.company_id, v_rule.id, 'client', w.client_id, p_now, p_now
        from public.conversations_waiting_since(v_rule.company_id) w
       where w.written_since <= p_now - v_rule.wait
         and w.written_since > p_now - v_rule.wait - interval '12 hours'
         and not exists (select 1 from public.automation_runs x
                          where x.rule_id = v_rule.id and x.subject_id = w.client_id and x.status <> 'cancelled'
                            and x.created_at >= w.written_since);
    else
      continue;
    end if;
    get diagnostics v_n = row_count;
    v_count := v_count + v_n;
  end loop;
  return v_count;
end $$;
