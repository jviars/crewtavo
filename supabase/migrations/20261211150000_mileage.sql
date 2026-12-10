-- Mileage: the trips each person on the team drives for work (Timesheets → Mileage, and My day's
-- Log a trip on the phone).
--
--   trips                  one drive: its day, how far (from the odometer's start and end, from the
--                          day's visits in order, or typed), business or personal, and the truck from
--                          Equipment it was driven in, if any
--   pay_period_lines.mileage_*
--                          a person's paid-back miles in a pay period, at the business's rate
--
-- Distances are in the business's unit: miles where it's in the US or the UK, kilometres elsewhere
-- (core mileage.ts distanceUnit).
--
-- A trip in a truck from Equipment keeps the truck's mileage in step: its end reading is the truck's
-- odometer reading for that day (an equipment log, kind 'reading', which moves the truck's meter as
-- any reading does). Changing the trip changes that reading; deleting it takes it away.
--
-- Paying mileage back (settings.mileage.reimburse, rate a mile or kilometre, Timesheets → Pay): a
-- business trip in the person's own car is paid back at the rate with their pay for the period it's
-- in. One in a company truck isn't: the business already pays for that truck. Marking someone paid
-- for a period marks their trips in it paid back with it, only if they're what the office was
-- shown (the line carries the distance the database counts, or it's refused with "look again"), and
-- a trip paid back is locked until the mark is taken back. Each trip is paid back once: periods can
-- overlap, and a trip paid back with one is never counted by another.
--
-- Who does what: everyone on the team (not subs, who are paid by the job) logs their own trips and
-- changes them until they're paid back. Crew leads see and fix their crew's, as their time. The
-- office sees and fixes everyone's.
--
-- supabase/tests/mileage_test.sql covers it.

create table public.trips (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  -- Whose trip it is.
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  trip_on date not null,
  purpose text not null default 'business' check (purpose in ('business', 'personal')),
  -- odometer: start and end readings (distance is the difference). visits: worked out from the day's
  -- visits in order, from the shop and back when the business's routes go back. typed: by hand.
  method text not null default 'odometer' check (method in ('odometer', 'visits', 'typed')),
  start_odometer numeric(12, 1) check (start_odometer >= 0 and start_odometer < 10000000),
  end_odometer numeric(12, 1) check (end_odometer >= 0 and end_odometer < 10000000),
  -- In the business's unit (miles or kilometres).
  distance numeric(8, 1) not null check (distance > 0 and distance <= 2000),
  -- The truck or van from Equipment it was driven in. None: the person's own car.
  equipment_id uuid,
  -- method visits: the stops, in order, as they were then: [{"visit_id", "title"}].
  stops jsonb check (stops is null or (jsonb_typeof(stops) = 'array' and jsonb_array_length(stops) <= 100)),
  note text check (length(note) <= 500),
  -- The truck's odometer reading this trip logged (kept by the database). No foreign key: the
  -- trip changes its log as it changes, and a log deleted from the truck's history is made again.
  equipment_log_id uuid,
  -- Paid back with this pay period (kept by the database, as the period's line is marked paid).
  pay_period_id uuid,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  check (method <> 'odometer' or (start_odometer is not null and end_odometer is not null)),
  check (end_odometer is null or start_odometer is null or end_odometer > start_odometer),
  foreign key (company_id, equipment_id) references public.equipment (company_id, id) on delete set null (equipment_id),
  foreign key (company_id, pay_period_id) references public.pay_periods (company_id, id) on delete set null (pay_period_id)
);
create index trips_company_day_idx on public.trips (company_id, trip_on desc);
create index trips_user_idx on public.trips (company_id, user_id, trip_on desc);
create index trips_equipment_idx on public.trips (equipment_id) where equipment_id is not null;
create index trips_pay_period_idx on public.trips (pay_period_id) where pay_period_id is not null;
comment on table public.trips is 'Drives for work, each person''s own (Timesheets → Mileage). Business trips in their own car are paid back with their pay (settings.mileage).';

select private.add_touch_triggers(array['trips']);

alter table public.pay_period_lines
  add column mileage_distance numeric(10, 1) not null default 0 check (mileage_distance >= 0),
  add column mileage_rate numeric(8, 4) check (mileage_rate >= 0 and mileage_rate <= 100),
  add column mileage_amount numeric(12, 2) not null default 0 check (mileage_amount >= 0);
comment on column public.pay_period_lines.mileage_distance is 'Their business trips in their own car in the period, paid back at mileage_rate: mileage_amount, on top of amount.';

-- ---------------------------------------------------------------------------------------------
-- Keeping a trip whole
-- ---------------------------------------------------------------------------------------------

-- An odometer trip's distance is the readings' difference; a trip's person is on the team (not a
-- sub); its truck is the business's.
create function private.trip_defaults() returns trigger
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
  return new;
end $$;
create trigger defaults before insert or update on public.trips for each row execute function private.trip_defaults();

-- A trip paid back is locked with its pay period, as paid time is: take back the paid mark to
-- change it. Only marking and taking back (private.pay_line_trips) move pay_period_id.
create function private.trip_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_paying boolean := coalesce(current_setting('crewtavo.trips_paying', true), '') = 'on';
begin
  if v_paying then
    return coalesce(new, old);
  end if;
  -- Its period, its business or its person going: the trip goes with them, or is no longer paid back.
  if old.pay_period_id is not null and (not exists (select 1 from public.pay_periods where id = old.pay_period_id)
       or not exists (select 1 from public.companies where id = old.company_id)
       or not exists (select 1 from auth.users where id = old.user_id)) then
    return coalesce(new, old);
  end if;
  if tg_op = 'UPDATE' and new.pay_period_id is distinct from old.pay_period_id then
    raise exception 'A trip is paid back by marking its pay period paid.' using errcode = '42501';
  end if;
  if old.pay_period_id is not null then
    raise exception 'This trip was paid back with % to %. Take back that paid mark first to change it.',
      (select to_char(p.starts_on, 'FMMon FMDD') from public.pay_periods p where p.id = old.pay_period_id),
      (select to_char(p.ends_on, 'FMMon FMDD') from public.pay_periods p where p.id = old.pay_period_id)
      using errcode = '22023';
  end if;
  return coalesce(new, old);
end $$;
create trigger guard before update or delete on public.trips for each row execute function private.trip_guard();

-- The truck's odometer follows the trip: its end reading is the truck's reading for that day, as an
-- equipment log made by the trip's person. Only for a truck whose meter counts miles.
create function private.trip_truck_reading() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_reads boolean := new.equipment_id is not null and new.end_odometer is not null
    and exists (select 1 from public.equipment e where e.id = new.equipment_id and e.company_id = new.company_id and e.meter = 'miles');
  v_note text := left(concat_ws(' · ', 'Trip', nullif(trim(new.note), '')), 4000);
begin
  if tg_op = 'UPDATE' and old.equipment_log_id is not null and (not v_reads or new.equipment_id is distinct from old.equipment_id) then
    delete from public.equipment_logs where id = old.equipment_log_id;
    new.equipment_log_id := null;
  end if;
  if not v_reads then
    new.equipment_log_id := null;
    return new;
  end if;
  if new.equipment_log_id is not null and exists (select 1 from public.equipment_logs where id = new.equipment_log_id) then
    update public.equipment_logs
       set meter_reading = new.end_odometer, done_on = new.trip_on, user_id = new.user_id, notes = v_note
     where id = new.equipment_log_id
       and (meter_reading, done_on, user_id, notes) is distinct from (new.end_odometer, new.trip_on, new.user_id, v_note);
  else
    insert into public.equipment_logs (company_id, equipment_id, kind, done_on, meter_reading, notes, user_id)
    values (new.company_id, new.equipment_id, 'reading', new.trip_on, new.end_odometer, v_note, new.user_id)
    returning id into new.equipment_log_id;
  end if;
  return new;
end $$;
create trigger truck_reading before insert or update on public.trips
  for each row execute function private.trip_truck_reading();

create function private.trip_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.equipment_logs where id = old.equipment_log_id;
  return null;
end $$;
create trigger removed after delete on public.trips for each row execute function private.trip_removed();

-- ---------------------------------------------------------------------------------------------
-- Who reads and changes what (as time entries: 20261017002100_crew_leads.sql)
-- ---------------------------------------------------------------------------------------------

alter table public.trips enable row level security;
create policy trips_read on public.trips for select to authenticated using (
  (user_id = (select auth.uid()) and private.has_role(company_id, '{owner,admin,office,estimator,crew_lead,field_crew}'))
  or private.has_role(company_id, '{owner,admin,office}')
  or (private.has_role(company_id, '{crew_lead}') and private.on_my_crew(company_id, user_id))
);
create policy trips_insert on public.trips for insert to authenticated with check (
  (user_id = (select auth.uid()) and private.has_role(company_id, '{owner,admin,office,estimator,crew_lead,field_crew}'))
  or private.has_role(company_id, '{owner,admin,office}')
  or (private.has_role(company_id, '{crew_lead}') and private.on_my_crew(company_id, user_id))
);
create policy trips_update on public.trips for update to authenticated
  using (
    (user_id = (select auth.uid()) and private.has_role(company_id, '{owner,admin,office,estimator,crew_lead,field_crew}'))
    or private.has_role(company_id, '{owner,admin,office}')
    or (private.has_role(company_id, '{crew_lead}') and private.on_my_crew(company_id, user_id))
  )
  with check (
    (user_id = (select auth.uid()) and private.has_role(company_id, '{owner,admin,office,estimator,crew_lead,field_crew}'))
    or private.has_role(company_id, '{owner,admin,office}')
    or (private.has_role(company_id, '{crew_lead}') and private.on_my_crew(company_id, user_id))
  );
create policy trips_delete on public.trips for delete to authenticated using (
  (user_id = (select auth.uid()) and private.has_role(company_id, '{owner,admin,office,estimator,crew_lead,field_crew}'))
  or private.has_role(company_id, '{owner,admin,office}')
  or (private.has_role(company_id, '{crew_lead}') and private.on_my_crew(company_id, user_id))
);
-- The truck's reading and the paid-back mark are the database's (the column grants below; the
-- policies hold to them too, as they run after the triggers that set them).
revoke insert, update on public.trips from authenticated;
grant insert (company_id, user_id, trip_on, purpose, method, start_odometer, end_odometer, distance, equipment_id, stops, note)
  on public.trips to authenticated;
grant update (user_id, trip_on, purpose, method, start_odometer, end_odometer, distance, equipment_id, stops, note)
  on public.trips to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Paying mileage back with a pay period (as piece pay: 20261025003003_piece_pay_periods.sql)
-- ---------------------------------------------------------------------------------------------

-- The person's trips a period pays back: business trips in their own car on a day in it, not paid
-- back with another period, while the business pays mileage back. Or already paid back with it.
create function private.period_trips(p_period uuid, p_user uuid) returns table (id uuid, distance numeric)
language sql stable security definer set search_path = '' as $$
  select tr.id, tr.distance
  from public.pay_periods pp
  join public.companies c on c.id = pp.company_id
  join public.trips tr on tr.company_id = pp.company_id and tr.user_id = p_user
  where pp.id = p_period
    and (tr.pay_period_id = p_period
      or (tr.pay_period_id is null and tr.purpose = 'business' and tr.equipment_id is null
          and tr.trip_on between pp.starts_on and pp.ends_on
          and coalesce(c.settings -> 'mileage' ->> 'reimburse', 'false') = 'true'))
$$;
revoke all on function private.period_trips(uuid, uuid) from public;

-- A line being marked paid carries the distance the database counts for it, and its amount is that
-- distance at its rate.
create function private.pay_line_mileage() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_distance numeric;
begin
  if new.paid_at is null or (tg_op = 'UPDATE' and old.paid_at is not null) then
    return new;
  end if;
  select coalesce(sum(x.distance), 0) into v_distance from private.period_trips(new.period_id, new.user_id) x;
  if abs(v_distance - new.mileage_distance) > 0.05 then
    raise exception 'Their trips to pay back for this period have changed since you looked (% now). Look again, then mark them paid.', to_char(v_distance, 'FM999,990.0')
      using errcode = '22023';
  end if;
  if new.mileage_distance > 0 and (new.mileage_rate is null or abs(round(new.mileage_distance * new.mileage_rate, 2) - new.mileage_amount) > 0.01) then
    raise exception 'The mileage paid back has to be the distance at the rate.' using errcode = '22023';
  end if;
  if new.mileage_distance = 0 and new.mileage_amount <> 0 then
    raise exception 'There''s no mileage to pay back for them in this period.' using errcode = '22023';
  end if;
  return new;
end $$;
create trigger mileage before insert or update on public.pay_period_lines for each row execute function private.pay_line_mileage();

-- Marked paid: their trips in the period are paid back with it. Taken back or gone: not paid back.
create function private.pay_line_trips() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform set_config('crewtavo.trips_paying', 'on', true);
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.paid_at is not null and new.paid_at is null) then
    update public.trips set pay_period_id = null where pay_period_id = old.period_id and user_id = old.user_id;
  end if;
  if tg_op <> 'DELETE' and new.paid_at is not null and new.mileage_distance > 0 then
    update public.trips set pay_period_id = new.period_id
     where id in (select x.id from private.period_trips(new.period_id, new.user_id) x) and pay_period_id is null;
  end if;
  perform set_config('crewtavo.trips_paying', '', true);
  return null;
end $$;
create trigger trips after insert or update or delete on public.pay_period_lines for each row execute function private.pay_line_trips();

-- The policies above check membership once per query (20261018000990_policy_lookups).
select private.fold_member_checks('public.trips');

notify pgrst, 'reload schema';
