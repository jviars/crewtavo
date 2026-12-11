-- Mileage: a trip logged for a day the person had already been marked paid for was never paid back
-- (20261211150000_mileage.sql). A period pays back the trips on its days, the person's line for those
-- days was already marked, and no later period looked at them.
--
-- As commission earned on a day already paid for goes on the next day that isn't (commission_day),
-- so does the trip's pay-back: trips.pay_on is that day, kept by the database when a business trip
-- in someone's own car is logged, moved to another day or person, or becomes one (was personal, or
-- in a truck), for a day they're marked paid for. A period pays a trip back by that day when it has
-- one, else by the trip's own. The trip keeps its own day: that's when it was driven.
--
-- Trips already there keep no such day, so turning on paying mileage back doesn't reach back into
-- periods long paid.
--
-- supabase/tests/mileage_test.sql covers it.

alter table public.trips add column pay_on date;
comment on column public.trips.pay_on is 'The day its pay-back counts on when that isn''t its own: the first day after it the person wasn''t marked paid for, when it was logged (or became a business trip in their own car) for a day already paid. Kept by the database. Null: its own day.';

-- An odometer trip's distance is the readings' difference; a trip's person is on the team (not a
-- sub); and its pay-back counts on a day they haven't been paid for.
create or replace function private.trip_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.end_odometer <= new.start_odometer then
    raise exception 'The end reading has to be more than the start.' using errcode = '22023';
  end if;
  if new.method = 'odometer' then
    new.distance := new.end_odometer - new.start_odometer;
    if new.distance > 2000 then
      raise exception 'That''s % between the readings. Check the start and end.', to_char(new.distance, 'FM9,999,990.0') using errcode = '22023';
    end if;
  elsif new.method = 'visits' then
    new.start_odometer := null;
    new.end_odometer := null;
  end if;
  if new.method <> 'visits' then
    new.stops := null;
  end if;
  if tg_op = 'INSERT' or new.user_id is distinct from old.user_id then
    if not exists (select 1 from public.memberships m where m.company_id = new.company_id and m.user_id = new.user_id and m.active and m.role <> 'subcontractor') then
      raise exception 'Trips are for people on the team. Subs are paid by the job.' using errcode = '22023';
    end if;
  end if;
  -- Only the database keeps pay_on. It's worked out as the trip becomes one that's paid back, or
  -- moves: any other change (its distance, a note, being marked paid back) leaves it as it was.
  if tg_op = 'INSERT' or new.trip_on is distinct from old.trip_on or new.user_id is distinct from old.user_id
     or new.purpose is distinct from old.purpose or (new.equipment_id is null) is distinct from (old.equipment_id is null) then
    new.pay_on := case when new.purpose = 'business' and new.equipment_id is null
      then nullif(private.commission_day(new.company_id, new.user_id, new.trip_on), new.trip_on) end;
  else
    new.pay_on := old.pay_on;
  end if;
  return new;
end $$;

-- The person's trips a period pays back: business trips in their own car whose day (pay_on when
-- they were logged for a day already paid, else their own) is in it, not paid back with another
-- period, while the business pays mileage back. Or already paid back with it.
create or replace function private.period_trips(p_period uuid, p_user uuid) returns table (id uuid, distance numeric)
language sql stable security definer set search_path = '' as $$
  select tr.id, tr.distance
  from public.pay_periods pp
  join public.companies c on c.id = pp.company_id
  join public.trips tr on tr.company_id = pp.company_id and tr.user_id = p_user
  where pp.id = p_period
    and (tr.pay_period_id = p_period
      or (tr.pay_period_id is null and tr.purpose = 'business' and tr.equipment_id is null
          and coalesce(tr.pay_on, tr.trip_on) between pp.starts_on and pp.ends_on
          and coalesce(c.settings -> 'mileage' ->> 'reimburse', 'false') = 'true'))
$$;

notify pgrst, 'reload schema';
