-- Database tests for dispatch zones, skills and capacity (20261211151000_dispatch_zones_skills.sql):
-- codes kept as sales areas keep them, what's drawn checked, who sets up what, a job's needs from
-- its own skills and its services', and what goes when a crew, a zone, a skill or a person goes.
-- Run with scripts/test-db.sh.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_dz;
grant usage on schema t_dz to authenticated, service_role;
create function t_dz.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_dz.expect_error(p_sql text, p_what text, p_like text default null) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if p_like is not null and sqlerrm not like p_like then raise exception 'FAIL: % (wrong error: %)', p_what, sqlerrm; end if;
    raise notice 'ok - % (%)', p_what, sqlerrm; return;
  end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
-- How many rows, past the rules.
create function t_dz.rows(p_table text) returns bigint language plpgsql security definer set search_path = '' as $$
declare n bigint;
begin
  execute format('select count(*) from public.%I', p_table) into n;
  return n;
end $$;
grant execute on all functions in schema t_dz to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('d2f00000-0000-0000-0000-000000000001', 'owner@dz.test', '{"full_name": "Dee Owner"}'),
  ('d2f00000-0000-0000-0000-000000000002', 'office@dz.test', '{"full_name": "Oz Office"}'),
  ('d2f00000-0000-0000-0000-000000000003', 'estimator@dz.test', '{"full_name": "Eve Estimator"}'),
  ('d2f00000-0000-0000-0000-000000000004', 'lead@dz.test', '{"full_name": "Lee Lead"}'),
  ('d2f00000-0000-0000-0000-000000000005', 'tech@dz.test', '{"full_name": "Tam Tech"}'),
  ('d2f00000-0000-0000-0000-000000000009', 'other@dz.test', '{"full_name": "Ott Other"}');

-- An irrigation and lawn business with two crews, and another business.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d2f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Zone Lawns', 'lawn_care') as co \gset
insert into public.memberships (company_id, user_id, role) values
  (:'co', 'd2f00000-0000-0000-0000-000000000002', 'office'),
  (:'co', 'd2f00000-0000-0000-0000-000000000003', 'estimator'),
  (:'co', 'd2f00000-0000-0000-0000-000000000004', 'crew_lead'),
  (:'co', 'd2f00000-0000-0000-0000-000000000005', 'field_crew');
insert into public.crews (company_id, name, lead_user_id) values (:'co', 'North crew', 'd2f00000-0000-0000-0000-000000000004') returning id as crew1 \gset
insert into public.crews (company_id, name) values (:'co', 'South crew') returning id as crew2 \gset
insert into public.crew_members (company_id, crew_id, user_id) values (:'co', :'crew1', 'd2f00000-0000-0000-0000-000000000005');
insert into public.services (company_id, name, unit_price) values (:'co', 'Sprinkler repair', 95) returning id as repair \gset
insert into public.services (company_id, name, unit_price) values (:'co', 'Mowing', 45) returning id as mowing \gset
insert into public.clients (company_id, display_name) values (:'co', 'Pat Client') returning id as client \gset
insert into public.jobs (company_id, client_id, title) values (:'co', :'client', 'Fix the sprinklers') returning id as job \gset
insert into public.job_line_items (company_id, job_id, service_id, name, unit_price) values
  (:'co', :'job', :'repair', 'Sprinkler repair', 95), (:'co', :'job', :'mowing', 'Mowing', 45), (:'co', :'job', null, 'Trip charge', 20);
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d2f00000-0000-0000-0000-000000000009", "role": "authenticated"}', true);
select public.create_company('Other Lawns', 'lawn_care') as other \gset
insert into public.crews (company_id, name) values (:'other', 'Their crew') returning id as their_crew \gset
commit;

-- The office draws the north side and lists the south's zips, and gives each crew its zone.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d2f00000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
insert into public.zones (company_id, name, color, area) values (:'co', '  North side ', '#3474d4',
  '{"type": "Polygon", "coordinates": [[[-86.2, 39.8], [-86.0, 39.8], [-86.0, 39.95], [-86.2, 39.95], [-86.2, 39.8]]]}') returning id as north \gset
insert into public.zones (company_id, name, zips) values (:'co', 'South side', array['46217-1234', '46227', ' 4610', '46227', '']) returning id as south \gset
select t_dz.check((select name from public.zones where id = :'north') = 'North side', 'a zone''s name is kept without spaces around it');
select t_dz.check((select zips from public.zones where id = :'south') = array['46217', '46227', '4610'], 'its codes are kept as sales areas keep them, each once, none empty');
select t_dz.expect_error(format('insert into public.zones (company_id, name) values (%L, ''north SIDE'')', :'co'), 'two zones can''t have the same name', '%zones_name_idx%');
select t_dz.expect_error(format('insert into public.zones (company_id, name, zips) values (%L, ''Bad'', array[''46217'', ''NOT A ZIP CODE AT ALL'']) ', :'co'), 'something that isn''t a code is refused', '%isn''t a zip or postal code%');
select t_dz.expect_error(format('insert into public.zones (company_id, name, area) values (%L, ''Line'', ''{"type": "LineString", "coordinates": [[0, 0], [1, 1]]}'')', :'co'), 'only an area can be drawn', '%zones_area_check%');
select t_dz.expect_error(format('insert into public.zones (company_id, name, color) values (%L, ''Red'', ''red'')', :'co'), 'a color is a hex color', '%zones_color_check%');
insert into public.crew_zones (company_id, crew_id, zone_id) values (:'co', :'crew1', :'north'), (:'co', :'crew2', :'south');
select t_dz.check(t_dz.rows('crew_zones') = 2, 'each crew has its zone');
select t_dz.expect_error(format('insert into public.crew_zones (company_id, crew_id, zone_id) values (%L, %L, %L)', :'co', :'their_crew', :'north'), 'another business''s crew can''t be given a zone');
update public.crews set capacity_hours = 8, capacity_visits = 12 where id = :'crew1';
select t_dz.check((select capacity_hours = 8 and capacity_visits = 12 from public.crews where id = :'crew1'), 'a crew''s day holds 8 hours or 12 visits');
select t_dz.expect_error(format('update public.crews set capacity_hours = 30 where id = %L', :'crew1'), 'a day has at most 24 hours', '%capacity_hours%');
select t_dz.expect_error(format('update public.crews set capacity_visits = 0 where id = %L', :'crew1'), 'and at least one visit', '%capacity_visits%');

-- Skills: who has which, and what a crew can do as a whole.
insert into public.skills (company_id, name) values (:'co', ' Irrigation ') returning id as irrigation \gset
insert into public.skills (company_id, name) values (:'co', 'Pesticide license') returning id as license \gset
insert into public.skills (company_id, name) values (:'co', 'CDL') returning id as cdl \gset
select t_dz.check((select name from public.skills where id = :'irrigation') = 'Irrigation', 'a skill''s name is trimmed');
select t_dz.expect_error(format('insert into public.skills (company_id, name) values (%L, ''irrigation'')', :'co'), 'and named once', '%skills_name_idx%');
insert into public.member_skills (company_id, user_id, skill_id) values (:'co', 'd2f00000-0000-0000-0000-000000000005', :'irrigation'), (:'co', 'd2f00000-0000-0000-0000-000000000004', :'license');
insert into public.crew_skills (company_id, crew_id, skill_id) values (:'co', :'crew2', :'cdl');
select t_dz.expect_error(format('insert into public.member_skills (company_id, user_id, skill_id) values (%L, ''d2f00000-0000-0000-0000-000000000009'', %L)', :'co', :'cdl'), 'someone not on the team can''t be given a skill');
commit;

-- What a job needs: its services' skills, and its own.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d2f00000-0000-0000-0000-000000000003", "role": "authenticated"}', true);
insert into public.service_skills (company_id, service_id, skill_id) values (:'co', :'repair', :'irrigation');
insert into public.job_skills (company_id, job_id, skill_id) values (:'co', :'job', :'license');
select t_dz.check((select array_agg(skill_id order by source, skill_id) from public.job_skill_needs where job_id = :'job') = array[:'license'::uuid, :'irrigation'::uuid], 'the job needs its own skill and its service''s');
insert into public.job_skills (company_id, job_id, skill_id) values (:'co', :'job', :'irrigation');
select t_dz.check((select count(*) from public.job_skill_needs where job_id = :'job' and skill_id = :'irrigation') = 1, 'a skill both need is listed once');
select t_dz.expect_error(format('insert into public.zones (company_id, name) values (%L, ''Estimates'')', :'co'), 'the estimator says what work needs, but doesn''t set up zones');
select t_dz.expect_error(format('insert into public.member_skills (company_id, user_id, skill_id) values (%L, ''d2f00000-0000-0000-0000-000000000003'', %L)', :'co', :'cdl'), 'nor give people skills');
commit;

-- The crew lead and the field crew read it all, to be warned when scheduling, and change none of it.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d2f00000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
select t_dz.check((select count(*) from public.zones) = 2 and (select count(*) from public.crew_zones) = 2, 'the crew lead sees the zones and whose they are');
select t_dz.check((select count(*) from public.skills) = 3 and (select count(*) from public.member_skills) = 2 and (select count(*) from public.crew_skills) = 1, 'and the skills and who has them');
select t_dz.expect_error(format('insert into public.crew_zones (company_id, crew_id, zone_id) values (%L, %L, %L)', :'co', :'crew1', :'south'), 'but can''t give their crew another zone');
select t_dz.expect_error(format('insert into public.member_skills (company_id, user_id, skill_id) values (%L, ''d2f00000-0000-0000-0000-000000000004'', %L)', :'co', :'cdl'), 'nor themselves a skill');
update public.zones set name = 'Mine' where id = :'north';
select t_dz.check((select name from public.zones where id = :'north') = 'North side', 'nor rename a zone');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d2f00000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
select t_dz.check((select count(*) from public.zones) = 2 and (select count(*) from public.skills) = 3, 'the field crew sees them too');
delete from public.member_skills;
select t_dz.check(t_dz.rows('member_skills') = 2, 'and can''t take their own skills off');
commit;

-- Another business sees none of it.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d2f00000-0000-0000-0000-000000000009", "role": "authenticated"}', true);
select t_dz.check((select count(*) from public.zones) = 0 and (select count(*) from public.skills) = 0 and (select count(*) from public.job_skill_needs) = 0, 'another business sees no zones, skills or needs');
commit;

-- What goes with what.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d2f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
delete from public.zones where id = :'south';
select t_dz.check(t_dz.rows('crew_zones') = 1, 'a zone deleted leaves its crews');
delete from public.crews where id = :'crew2';
select t_dz.check(t_dz.rows('crew_skills') = 0, 'a crew deleted takes its skills');
delete from public.memberships where company_id = :'co' and user_id = 'd2f00000-0000-0000-0000-000000000005';
select t_dz.check(t_dz.rows('member_skills') = 1, 'someone leaving the team takes their skills');
delete from public.skills where id = :'irrigation';
select t_dz.check(t_dz.rows('service_skills') = 0 and (select count(*) from public.job_skills) = 1, 'a skill deleted comes off the services and jobs that needed it');
delete from public.services where id = :'repair';
delete from public.jobs where id = :'job';
select t_dz.check(t_dz.rows('job_skills') = 0, 'a job deleted takes its needs');
commit;

drop schema t_dz cascade;
