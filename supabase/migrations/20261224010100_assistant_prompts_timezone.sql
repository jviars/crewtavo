-- A scheduled prompt's time zone was only checked for its length, and the scheduler's claim reads
-- every due prompt's zone in one statement: one prompt saved with a zone Postgres doesn't know
-- stopped every scheduled prompt on the server, every minute. Now a prompt's zone is a name from
-- the time zone database, as a company's is (20261018000400_timezone_checks.sql), and the claim
-- turns off a prompt it still can't read instead of failing for everyone.

-- Prompts already saved with a zone that isn't a name: turned off, not guessed at. Their person
-- sees them off in Settings and can add them again.
update public.assistant_scheduled_prompts p
set active = false, updated_at = now()
where p.active
  and not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p.timezone and z.name not in ('Factory', 'posixrules'));

create or replace function private.assistant_scheduled_prompts_timezone() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.timezone = old.timezone then
    return new;
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone and name not in ('Factory', 'posixrules')) then
    raise exception 'Unknown time zone "%". Pick one from the list, like America/New_York', new.timezone using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.assistant_scheduled_prompts_timezone() from public;

create trigger assistant_scheduled_prompts_timezone
before insert or update of timezone on public.assistant_scheduled_prompts
for each row execute function private.assistant_scheduled_prompts_timezone();

-- The claim, one prompt at a time: each due prompt is advanced (or, a one-time one, turned off) in
-- the same instant it's handed out, so a minute that overlaps itself never fires one twice. A
-- repeating prompt whose next time can't be worked out (a zone this server can't read) is turned
-- off and not handed out; the others go on.
create or replace function public.assistant_prompts_claim(p_limit integer default 20)
returns setof public.assistant_scheduled_prompts
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_due public.assistant_scheduled_prompts;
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
        v_next := ((((now() at time zone v_due.timezone)::date + (case v_due.every_unit when 'day' then interval '1 day' when 'week' then interval '1 week' else interval '1 month' end))::date)::text || ' ' || v_due.time_of_day::text)::timestamp at time zone v_due.timezone;
      exception when others then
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
