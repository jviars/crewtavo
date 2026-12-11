-- Database tests for Mileage (20261211150000_mileage.sql): trips each person logs, a truck's
-- odometer kept in step, who sees and changes whose, and paying business trips back with a pay
-- period; and a trip logged for a day already paid, paid back with the next pay
-- (20261211191000_late_trips.sql). Run with scripts/test-db.sh.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_mi;
grant usage on schema t_mi to authenticated, service_role;
create function t_mi.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_mi.expect_error(p_sql text, p_what text, p_like text default null) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if p_like is not null and sqlerrm not like p_like then raise exception 'FAIL: % (wrong error: %)', p_what, sqlerrm; end if;
    raise notice 'ok - % (%)', p_what, sqlerrm; return;
  end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
-- What the truck says, read past the rules.
create function t_mi.meter(p_equipment uuid) returns numeric language sql security definer set search_path = '' as $$
  select meter_reading from public.equipment where id = p_equipment
$$;
create function t_mi.logs(p_equipment uuid) returns bigint language sql security definer set search_path = '' as $$
  select count(*) from public.equipment_logs where equipment_id = p_equipment and kind = 'reading'
$$;
create function t_mi.trip(p_id uuid) returns public.trips language sql security definer set search_path = '' as $$
  select * from public.trips where id = p_id
$$;
grant execute on all functions in schema t_mi to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('d1f00000-0000-0000-0000-000000000001', 'owner@mi.test', '{"full_name": "Mia Owner"}'),
  ('d1f00000-0000-0000-0000-000000000002', 'office@mi.test', '{"full_name": "Omar Office"}'),
  ('d1f00000-0000-0000-0000-000000000003', 'lead@mi.test', '{"full_name": "Lou Lead"}'),
  ('d1f00000-0000-0000-0000-000000000004', 'tech1@mi.test', '{"full_name": "Tia Tech"}'),
  ('d1f00000-0000-0000-0000-000000000005', 'tech2@mi.test', '{"full_name": "Ted Tech"}'),
  ('d1f00000-0000-0000-0000-000000000006', 'sub@mi.test', '{"full_name": "Sal Sub"}');

-- A lawn care business: a crew with its truck, and someone on another crew.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Mile Lawns', 'lawn_care') as co \gset
insert into public.memberships (company_id, user_id, role) values
  (:'co', 'd1f00000-0000-0000-0000-000000000002', 'office'),
  (:'co', 'd1f00000-0000-0000-0000-000000000003', 'crew_lead'),
  (:'co', 'd1f00000-0000-0000-0000-000000000004', 'field_crew'),
  (:'co', 'd1f00000-0000-0000-0000-000000000005', 'field_crew');
insert into public.crews (company_id, name, lead_user_id) values (:'co', 'Crew one', 'd1f00000-0000-0000-0000-000000000003') returning id as crew1 \gset
insert into public.crews (company_id, name) values (:'co', 'Crew two') returning id as crew2 \gset
insert into public.crew_members (company_id, crew_id, user_id) values
  (:'co', :'crew1', 'd1f00000-0000-0000-0000-000000000004'), (:'co', :'crew2', 'd1f00000-0000-0000-0000-000000000005');
insert into public.equipment (company_id, name, kind, crew_id, meter, meter_reading, meter_read_on) values (:'co', 'F-250', 'truck', :'crew1', 'miles', 48000, '2026-12-01') returning id as truck \gset
insert into public.equipment (company_id, name, kind, meter, meter_reading) values (:'co', 'Mower', 'mower', 'hours', 300) returning id as mower \gset
commit;
-- A sub's sign-in is given by the server.
insert into public.subcontractors (id, company_id, name) values ('d1f00000-0000-0000-0000-0000000000c1', :'co', 'Sal''s Mowing');
insert into public.memberships (company_id, user_id, role, subcontractor_id) values (:'co', 'd1f00000-0000-0000-0000-000000000006', 'subcontractor', 'd1f00000-0000-0000-0000-0000000000c1');

-- Tia logs a day in the crew's truck from its odometer, a business drive in her own car worked out
-- from her visits, and a personal errand.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
insert into public.trips (company_id, trip_on, method, start_odometer, end_odometer, distance, equipment_id, note)
values (:'co', '2026-12-07', 'odometer', 48000, 48062.5, 1, :'truck', 'Route day') returning id as truck_trip \gset
select t_mi.check((select distance from public.trips where id = :'truck_trip') = 62.5, 'an odometer trip''s distance is the readings'' difference');
select t_mi.check((select user_id from public.trips where id = :'truck_trip') = 'd1f00000-0000-0000-0000-000000000004', 'and it''s the person''s own');
select t_mi.check(t_mi.meter(:'truck') = 48062.5, 'the truck''s odometer moves to the trip''s end');
select t_mi.check((select user_id from public.equipment_logs where id = (t_mi.trip(:'truck_trip')).equipment_log_id) = 'd1f00000-0000-0000-0000-000000000004', 'as a reading in its history, by whoever drove');
update public.trips set end_odometer = 48070 where id = :'truck_trip';
select t_mi.check(t_mi.meter(:'truck') = 48070 and t_mi.logs(:'truck') = 1, 'changing the end reading changes that reading, not a second one');
select t_mi.check((select distance from public.trips where id = :'truck_trip') = 70, 'and the distance');
insert into public.trips (company_id, trip_on, method, distance, stops) values
  (:'co', '2026-12-08', 'visits', 23.4, '[{"visit_id": null, "title": "Shop"}, {"visit_id": null, "title": "12 Oak St"}]') returning id as own_trip \gset
insert into public.trips (company_id, trip_on, purpose, method, distance, note) values (:'co', '2026-12-08', 'personal', 'typed', 6, 'Lunch') returning id as personal \gset
select t_mi.check((select count(*) from public.trips) = 3, 'she sees her own trips');
select t_mi.expect_error(format('insert into public.trips (company_id, trip_on, method, start_odometer, end_odometer, distance) values (%L, ''2026-12-08'', ''odometer'', 100, 3000, 1)', :'co'), 'a reading off by thousands is caught', '%Check the start and end%');
select t_mi.expect_error(format('insert into public.trips (company_id, trip_on, method, start_odometer, end_odometer, distance) values (%L, ''2026-12-08'', ''odometer'', 100, 90, 1)', :'co'), 'an end below the start is refused', '%more than the start%');
select t_mi.expect_error(format('insert into public.trips (company_id, user_id, trip_on, distance) values (%L, ''d1f00000-0000-0000-0000-000000000005'', ''2026-12-08'', 4)', :'co'), 'she can''t log a trip for someone on another crew');
select t_mi.expect_error(format('update public.trips set pay_period_id = null where id = %L', :'own_trip'), 'nor mark one paid back herself');
commit;

-- The mower counts hours: a trip in it moves no meter.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000003", "role": "authenticated"}', true);
insert into public.trips (company_id, trip_on, method, start_odometer, end_odometer, distance, equipment_id) values (:'co', '2026-12-08', 'odometer', 10, 12, 1, :'mower') returning id as mower_trip \gset
select t_mi.check(t_mi.meter(:'mower') = 300 and (t_mi.trip(:'mower_trip')).equipment_log_id is null, 'an hour meter isn''t an odometer');
select t_mi.check((select count(*) from public.trips where user_id = 'd1f00000-0000-0000-0000-000000000004') = 3, 'a crew lead sees their crew''s trips');
insert into public.trips (company_id, user_id, trip_on, distance, method) values (:'co', 'd1f00000-0000-0000-0000-000000000004', '2026-12-09', 3, 'typed');
select t_mi.check((select count(*) from public.trips where user_id = 'd1f00000-0000-0000-0000-000000000004') = 4, 'and logs one for them');
delete from public.trips where user_id = 'd1f00000-0000-0000-0000-000000000004' and trip_on = '2026-12-09';
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
select t_mi.check((select count(*) from public.trips) = 0, 'someone on another crew sees none of them');
with changed as (update public.trips set distance = 1 where id = :'own_trip' returning 1)
select t_mi.check((select count(*) from changed) = 0, 'and changes none');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000006", "role": "authenticated"}', true);
select t_mi.expect_error(format('insert into public.trips (company_id, trip_on, distance, method) values (%L, ''2026-12-08'', 9, ''typed'')', :'co'), 'a sub logs no trips (they''re paid by the job)');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
select t_mi.check((select count(*) from public.trips) = 4, 'the office sees everyone''s trips');
select t_mi.expect_error(format('insert into public.trips (company_id, user_id, trip_on, distance, method) values (%L, ''d1f00000-0000-0000-0000-000000000006'', ''2026-12-08'', 9, ''typed'')', :'co'), 'nor can the office log one for a sub', '%paid by the job%');
commit;

-- Paying mileage back: the business turns it on, and marks Tia paid for the week.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
insert into public.pay_periods (company_id, starts_on, ends_on) values (:'co', '2026-12-07', '2026-12-13') returning id as period \gset
select t_mi.expect_error(format('insert into public.pay_period_lines (company_id, period_id, user_id, mileage_distance, mileage_rate, mileage_amount, paid_at, paid_amount, method) values (%L, %L, ''d1f00000-0000-0000-0000-000000000004'', 23.4, 0.76, 17.78, now(), 17.78, ''check'')', :'co', :'period'),
  'nothing is paid back while the business doesn''t pay mileage', '%changed since you looked (0.0 now)%');
select public.merge_company_settings(:'co', '{"mileage": {"reimburse": true, "rate": 0.76}}');
select t_mi.expect_error(format('insert into public.pay_period_lines (company_id, period_id, user_id, mileage_distance, mileage_rate, mileage_amount, paid_at, paid_amount, method) values (%L, %L, ''d1f00000-0000-0000-0000-000000000004'', 93.4, 0.76, 70.98, now(), 70.98, ''check'')', :'co', :'period'),
  'a company truck''s miles and a personal errand aren''t paid back', '%(23.4 now)%');
select t_mi.expect_error(format('insert into public.pay_period_lines (company_id, period_id, user_id, mileage_distance, mileage_rate, mileage_amount, paid_at, paid_amount, method) values (%L, %L, ''d1f00000-0000-0000-0000-000000000004'', 23.4, 0.76, 20, now(), 20, ''check'')', :'co', :'period'),
  'the amount is the distance at the rate', '%distance at the rate%');
insert into public.pay_period_lines (company_id, period_id, user_id, mileage_distance, mileage_rate, mileage_amount, paid_at, paid_amount, method)
values (:'co', :'period', 'd1f00000-0000-0000-0000-000000000004', 23.4, 0.76, 17.78, now(), 17.78, 'check') returning id as line \gset
select t_mi.check((t_mi.trip(:'own_trip')).pay_period_id = :'period'::uuid, 'marked paid, her business trip in her own car is paid back with the period');
select t_mi.check((t_mi.trip(:'truck_trip')).pay_period_id is null and (t_mi.trip(:'personal')).pay_period_id is null, 'the others aren''t');
insert into public.pay_periods (company_id, starts_on, ends_on) values (:'co', '2026-12-01', '2026-12-31') returning id as month \gset
select t_mi.expect_error(format('insert into public.pay_period_lines (company_id, period_id, user_id, mileage_distance, mileage_rate, mileage_amount, paid_at, paid_amount, method) values (%L, %L, ''d1f00000-0000-0000-0000-000000000004'', 23.4, 0.76, 17.78, now(), 17.78, ''check'')', :'co', :'month'),
  'a trip is paid back once, even by a period over the same days', '%(0.0 now)%');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
select t_mi.expect_error(format('update public.trips set distance = 30 where id = %L', :'own_trip'), 'a trip paid back is locked', '%paid back with Dec 7 to Dec 13%');
select t_mi.expect_error(format('delete from public.trips where id = %L', :'own_trip'), 'and stays');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.pay_period_lines set paid_at = null, paid_amount = null, method = null where id = :'line';
select t_mi.check((t_mi.trip(:'own_trip')).pay_period_id is null, 'taking the mark back takes the trip back');
commit;

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
update public.trips set distance = 24 where id = :'own_trip';
select t_mi.check((t_mi.trip(:'own_trip')).distance = 24, 'and she can fix it again');
-- The truck trip moved to her own car: the truck's reading goes with it.
update public.trips set equipment_id = null where id = :'truck_trip';
select t_mi.check(t_mi.logs(:'truck') = 0 and (t_mi.trip(:'truck_trip')).equipment_log_id is null, 'a trip moved off the truck takes its reading off the truck');
update public.trips set equipment_id = :'truck' where id = :'truck_trip';
select t_mi.check(t_mi.logs(:'truck') = 1, 'and put back on, it''s read again');
delete from public.trips where id = :'truck_trip';
select t_mi.check(t_mi.logs(:'truck') = 0, 'a trip deleted takes its reading with it');
commit;

-- A period with paid-back trips deleted: they're no longer paid back.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.pay_period_lines set paid_at = now(), paid_amount = 18.24, method = 'check', mileage_distance = 24, mileage_amount = 18.24 where id = :'line';
select t_mi.check((t_mi.trip(:'own_trip')).pay_period_id = :'period'::uuid, 'marked again, paid back again');
delete from public.pay_periods where id = :'period';
select t_mi.check((t_mi.trip(:'own_trip')).pay_period_id is null, 'the period deleted, the trip is free');
commit;

-- ---------------------------------------------------------------------------------------------
-- A trip logged for a day they've already been paid for
-- ---------------------------------------------------------------------------------------------

-- Ted drives 10.0 on Dec 15 and is marked paid for Dec 14–20 with it: 10.0 at $0.76 is $7.60.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
insert into public.trips (company_id, trip_on, method, distance) values (:'co', '2026-12-15', 'typed', 10) returning id as in_time \gset
select t_mi.check((t_mi.trip(:'in_time')).pay_on is null, 'a trip logged in time is paid back by its own day');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
insert into public.pay_periods (company_id, starts_on, ends_on) values (:'co', '2026-12-14', '2026-12-20') returning id as week1 \gset
insert into public.pay_periods (company_id, starts_on, ends_on) values (:'co', '2026-12-21', '2026-12-27') returning id as week2 \gset
insert into public.pay_period_lines (company_id, period_id, user_id, mileage_distance, mileage_rate, mileage_amount, paid_at, paid_amount, method)
values (:'co', :'week1', 'd1f00000-0000-0000-0000-000000000005', 10, 0.76, 7.60, now(), 7.60, 'check');
select t_mi.check((t_mi.trip(:'in_time')).pay_period_id = :'week1'::uuid, 'and is paid back with its week');
commit;

-- After that he logs 12.5 he drove on Dec 16, and a personal errand on Dec 17: days he's already
-- been paid for. The business trip is paid back from the first day he isn't paid for, Dec 21 (Dec
-- 17 to 20 are in the paid week too). It keeps its own day: that's when he drove.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
insert into public.trips (company_id, trip_on, method, distance) values (:'co', '2026-12-16', 'typed', 12.5) returning id as late \gset
insert into public.trips (company_id, trip_on, purpose, method, distance) values (:'co', '2026-12-17', 'personal', 'typed', 3) returning id as errand \gset
insert into public.trips (company_id, trip_on, method, distance) values (:'co', '2026-12-22', 'typed', 4) returning id as next_week \gset
select t_mi.check((t_mi.trip(:'late')).pay_on = '2026-12-21' and (t_mi.trip(:'late')).trip_on = '2026-12-16', 'a trip logged for a day already paid is paid back from the next day that isn''t: ' || coalesce((t_mi.trip(:'late')).pay_on::text, 'none'));
select t_mi.check((t_mi.trip(:'errand')).pay_on is null and (t_mi.trip(:'next_week')).pay_on is null, 'a personal trip and one for a day not paid yet have no other day');
select t_mi.expect_error(format('update public.trips set pay_on = ''2026-12-28'' where id = %L', :'late'), 'he can''t choose the day himself');
update public.trips set note = 'Supplier run' where id = :'late';
select t_mi.check((t_mi.trip(:'late')).pay_on = '2026-12-21', 'a note added leaves it there');
commit;

-- The paid week doesn't change. The next one pays back its own 4.0 and the late 12.5: 16.5 at $0.76
-- is $12.54. Marked with only its own 4.0, it's refused: the late trip would be left out.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select t_mi.check((select mileage_distance = 10 and mileage_amount = 7.60 from public.pay_period_lines where period_id = :'week1'), 'the week already paid is left as it was');
select t_mi.expect_error(format('insert into public.pay_period_lines (company_id, period_id, user_id, mileage_distance, mileage_rate, mileage_amount, paid_at, paid_amount, method) values (%L, %L, ''d1f00000-0000-0000-0000-000000000005'', 4, 0.76, 3.04, now(), 3.04, ''check'')', :'co', :'week2'),
  'the next week can''t be marked paid without the late trip', '%(16.5 now)%');
insert into public.pay_period_lines (company_id, period_id, user_id, mileage_distance, mileage_rate, mileage_amount, paid_at, paid_amount, method)
values (:'co', :'week2', 'd1f00000-0000-0000-0000-000000000005', 16.5, 0.76, 12.54, now(), 12.54, 'check') returning id as line2 \gset
select t_mi.check((t_mi.trip(:'late')).pay_period_id = :'week2'::uuid and (t_mi.trip(:'next_week')).pay_period_id = :'week2'::uuid, 'marked paid, the late trip is paid back with the next week');
select t_mi.check((t_mi.trip(:'errand')).pay_period_id is null, 'the personal one isn''t');
update public.pay_period_lines set paid_at = null, paid_amount = null, method = null, mileage_distance = 0, mileage_rate = null, mileage_amount = 0 where id = :'line2';
select t_mi.check((t_mi.trip(:'late')).pay_period_id is null and (t_mi.trip(:'late')).pay_on = '2026-12-21', 'taking that mark back leaves it to be paid back with that week still');
commit;

-- The errand turns out to have been for work: a business trip now, for a day already paid, so it's
-- paid back from Dec 21 too. The week then pays back 4.0 + 12.5 + 3.0 = 19.5.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
update public.trips set purpose = 'business' where id = :'errand';
select t_mi.check((t_mi.trip(:'errand')).pay_on = '2026-12-21', 'a trip made a business one after its day was paid is paid back from the next day that isn''t');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.pay_period_lines set paid_at = now(), paid_amount = 14.82, method = 'check', mileage_distance = 19.5, mileage_rate = 0.76, mileage_amount = 14.82 where id = :'line2';
select t_mi.check((select count(*) = 3 from public.trips where pay_period_id = :'week2'), 'and all three are paid back with it');
commit;

drop schema t_mi cascade;
