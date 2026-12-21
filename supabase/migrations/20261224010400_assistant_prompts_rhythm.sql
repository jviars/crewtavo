-- A repeating scheduled prompt's next time was counted from the moment the scheduler claimed it,
-- so one claimed late (the server down when it came due) moved for good: "every Monday" became
-- every Wednesday after two days down. Now the next time is counted from when it was due, in steps
-- of its own (a day, a week, a month from that day), to the first one still ahead: it fires once
-- for what it missed and keeps its weekday and time.
create or replace function public.assistant_prompts_claim(p_limit integer default 20)
returns setof public.assistant_scheduled_prompts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_due public.assistant_scheduled_prompts;
  v_base date;
  v_step interval;
  v_steps integer;
  v_next timestamptz;
  v_claimed public.assistant_scheduled_prompts;
begin
  for v_due in
    select *
    from public.assistant_scheduled_prompts
    where active and fire_at <= now()
    order by fire_at
    limit greatest(p_limit, 1)
    for update skip locked
  loop
    if v_due.every_unit is null then
      v_next := v_due.fire_at;
    else
      begin
        v_base := (v_due.fire_at at time zone v_due.timezone)::date;
        v_step := case v_due.every_unit when 'day' then interval '1 day' when 'week' then interval '1 week' else interval '1 month' end;
        -- Each step counted from when it was due (base + n steps), not from the step before.
        v_steps := 1;
        loop
          v_next := ((v_base + v_steps * v_step)::date::text || ' ' || v_due.time_of_day::text)::timestamp at time zone v_due.timezone;
          exit when v_next > now() or v_steps >= 4000;
          v_steps := v_steps + 1;
        end loop;
      exception when others then
        -- A repeating prompt whose next time can't be worked out (a zone this server can't read)
        -- is turned off and not handed out; the others go on.
        update public.assistant_scheduled_prompts set active = false, updated_at = now() where id = v_due.id;
        continue;
      end;
    end if;
    update public.assistant_scheduled_prompts p
    set fire_at = v_next,
      active = v_due.every_unit is not null,
      last_fired_at = now(),
      updated_at = now()
    where p.id = v_due.id
    returning p.* into v_claimed;
    return next v_claimed;
  end loop;
end $$;
revoke all on function public.assistant_prompts_claim(integer) from public;
revoke all on function public.assistant_prompts_claim(integer) from anon;
revoke all on function public.assistant_prompts_claim(integer) from authenticated;
grant execute on function public.assistant_prompts_claim(integer) to service_role;
