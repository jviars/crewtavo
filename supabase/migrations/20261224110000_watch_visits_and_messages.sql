-- Two things a rule can start on that are about something not happening (part of Tavo's beta:
-- "tell me if a crew hasn't started", "tell me when a client texts and nobody answers in an hour"):
--
--   visit.not_started    a visit with a set time that nobody has started, clocked in on, or reported
--                        as one they couldn't do, the rule's wait after it was due: its time, or the
--                        end of the arrival window the business gives clients (as "on time" is
--                        worked out in Metrics).
--   message.unanswered   a client's text or email that nobody has answered, the rule's wait after
--                        they wrote. Whether a conversation waits is what Messages says
--                        (waiting_conversation_messages).
--
-- Everything else a rule starts on is written on the timeline as it happens, and private.queue_automations
-- queues the rules. Here nothing happens, so public.emit_watch_events looks, as the day-before
-- reminders do (public.emit_visit_reminders), and queues each rule's own runs once its own wait is
-- up, as the clients who haven't had a visit in a while are (public.emit_inactive_clients). Nothing
-- goes on the timeline, and no other rule is touched.
--
--   told once     for each rule: once a day for a visit (moved to another day and not started then,
--                 it's told again), and once for each wait of a conversation: from a client's first
--                 unanswered message until someone answers or marks it done. The rule's own run is
--                 the record of that. One that was cancelled before it ran told nobody.
--   not old news  only what came due lately, so a rule turned on, or a server back up, doesn't bring
--                 up everything before it: 2 hours for a visit, 12 for a message (a night, and a bit).
--   the hours     messages are told between 8 in the morning and 9 at night where the business is, as
--                 rules' texts are (core inTextQuietHours), so one that came due at night is told at
--                 8. A visit is told at any hour: its work is meant to be under way.
--
-- A rule on either tells the team, never the client (core automations.ts WATCHED says why, and the
-- engine holds every rule to it).
--
-- supabase/tests/watch_visits_and_messages_test.sql covers it.

-- Each conversation that waits on the office, as Messages counts them, and how long it has: `since`
-- is the client's first message that nobody has answered or marked done, and `messages` how many
-- there are. `written_since` is the first of them that's a text or an email, none when there isn't
-- one, or when someone has talked with them on the phone since.
create function public.conversations_waiting_since(p_company uuid)
returns table (client_id uuid, since timestamptz, written_since timestamptz, messages integer)
language sql stable security invoker set search_path = '' as $$
  select w.client_id, u.since, u.written_since, u.messages
  from public.waiting_conversation_messages(p_company) w
  left join public.conversations_done d on d.client_id = w.client_id
  cross join lateral (
    select max(m.created_at) filter (where m.direction <> 'in') as at,
           max(m.created_at) filter (where m.channel = 'call' and m.call ->> 'outcome' = 'answered') as talked_at
    from public.messages m
    where m.company_id = w.company_id and m.client_id = w.client_id and m.channel in ('sms', 'email', 'note', 'call')
  ) answered
  cross join lateral (
    select min(m.created_at) as since,
           min(m.created_at) filter (where m.channel in ('sms', 'email') and m.created_at > coalesce(answered.talked_at, '-infinity')) as written_since,
           count(*)::integer as messages
    from public.messages m
    where m.company_id = w.company_id and m.client_id = w.client_id and m.channel in ('sms', 'email', 'note', 'call')
      and m.direction = 'in' and m.created_at > coalesce(greatest(answered.at, d.done_at), '-infinity')
  ) u
$$;
revoke execute on function public.conversations_waiting_since(uuid) from public, anon;
grant execute on function public.conversations_waiting_since(uuid) to authenticated;

-- Looks for both, for every rule on them that's on, and says how many runs it queued. The server
-- asks each minute while Tavo's beta is on (apps/api/src/tasks.ts): with it off, these rules never run.
create function public.emit_watch_events(p_now timestamptz default now()) returns integer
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
     where r.enabled and r.trigger in ('visit.not_started', 'message.unanswered')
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
revoke execute on function public.emit_watch_events(timestamptz) from public, anon, authenticated;
grant execute on function public.emit_watch_events(timestamptz) to service_role;

notify pgrst, 'reload schema';
