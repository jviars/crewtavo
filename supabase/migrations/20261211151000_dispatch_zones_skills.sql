-- Dispatch: where each crew works, what each person and crew can do, and how much a crew can take on
-- in a day, so the schedule can warn when a visit doesn't fit and suggest the crews that do
-- (Settings → Zones and Skills, Settings → Crews; the warnings are worked out by core dispatch.ts).
--
--   zones                  an area the business works in: drawn on the map (a GeoJSON polygon), a
--                          list of zip or postal codes, or both
--   crew_zones             the zones a crew works in
--   skills                 what the work can need: Irrigation, Tree climbing, CDL, Pesticide license
--   member_skills          who on the team has each
--   crew_skills            what a crew as a whole can do (its equipment, say), on top of its people's
--   service_skills         what a service on the price list needs
--   job_skills             what a job needs, on top of its services'
--   job_skill_needs        a job's needs: its own and its services' (a view, read as the person asking)
--   crews.capacity_hours / capacity_visits
--                          how much the crew takes on in a day, in hours or visits (either, both or none)
--
-- None of it stops anyone scheduling a visit: a dispatcher may know better. The schedule says what
-- doesn't fit, and the office decides.
--
-- Codes are kept as sales areas keep them (private.postal_key: 46201-1234 is 46201, k1a 0b6 is
-- K1A0B6), and a zone's code covers the codes that start with it, as a sales area's does.
--
-- Who does what: everyone on the team reads them (a crew lead scheduling their crew is warned too).
-- The office sets up zones, skills, crews' zones and skills, and who has which skill; whoever keeps
-- the price list says what a service needs, and whoever runs jobs what a job needs.
--
-- supabase/tests/dispatch_test.sql covers it.

-- ---------------------------------------------------------------------------------------------
-- Zones
-- ---------------------------------------------------------------------------------------------

create table public.zones (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  color text check (color ~ '^#[0-9a-fA-F]{6}$'),
  -- Zip or postal codes, or their first digits for a wider area: kept as private.postal_key keeps them.
  zips text[] not null default '{}' check (cardinality(zips) <= 1000),
  -- Drawn on the map: a GeoJSON Polygon or MultiPolygon, longitude then latitude.
  area jsonb check (
    area is null or (
      jsonb_typeof(area) = 'object'
      and area ->> 'type' in ('Polygon', 'MultiPolygon')
      and jsonb_typeof(area -> 'coordinates') = 'array'
      and jsonb_array_length(area -> 'coordinates') between 1 and 100
      and octet_length(area::text) <= 200000
    )
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id)
);
create unique index zones_name_idx on public.zones (company_id, lower(btrim(name)));

-- Codes as they're kept, each once, none empty; and a name without spaces around it.
create function private.zone_defaults() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_bad text;
begin
  new.name := btrim(new.name);
  select z into v_bad from unnest(new.zips) z where length(private.postal_key(z)) > 10 limit 1;
  if v_bad is not null then
    raise exception '"%" isn''t a zip or postal code.', v_bad using errcode = '22023';
  end if;
  new.zips := coalesce((
    select array_agg(k order by first)
    from (select private.postal_key(z) as k, min(n) as first from unnest(new.zips) with ordinality as u(z, n) group by 1) codes
    where k <> ''
  ), '{}');
  return new;
end $$;
create trigger zone_defaults before insert or update of name, zips on public.zones
  for each row execute function private.zone_defaults();

create table public.crew_zones (
  company_id uuid not null,
  crew_id uuid not null,
  zone_id uuid not null,
  primary key (crew_id, zone_id),
  foreign key (company_id, crew_id) references public.crews (company_id, id) on delete cascade,
  foreign key (company_id, zone_id) references public.zones (company_id, id) on delete cascade
);
create index crew_zones_zone_idx on public.crew_zones (zone_id);
create index crew_zones_company_idx on public.crew_zones (company_id);

-- ---------------------------------------------------------------------------------------------
-- Skills
-- ---------------------------------------------------------------------------------------------

create table public.skills (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (company_id, id)
);
create unique index skills_name_idx on public.skills (company_id, lower(btrim(name)));

create function private.skill_defaults() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.name := btrim(new.name);
  return new;
end $$;
create trigger skill_defaults before insert or update of name on public.skills
  for each row execute function private.skill_defaults();

-- Someone on the team (their membership: gone with it).
create table public.member_skills (
  company_id uuid not null,
  user_id uuid not null,
  skill_id uuid not null,
  primary key (company_id, user_id, skill_id),
  foreign key (company_id, user_id) references public.memberships (company_id, user_id) on delete cascade,
  foreign key (company_id, skill_id) references public.skills (company_id, id) on delete cascade
);
create index member_skills_skill_idx on public.member_skills (skill_id);

create table public.crew_skills (
  company_id uuid not null,
  crew_id uuid not null,
  skill_id uuid not null,
  primary key (crew_id, skill_id),
  foreign key (company_id, crew_id) references public.crews (company_id, id) on delete cascade,
  foreign key (company_id, skill_id) references public.skills (company_id, id) on delete cascade
);
create index crew_skills_skill_idx on public.crew_skills (skill_id);
create index crew_skills_company_idx on public.crew_skills (company_id);

create table public.service_skills (
  company_id uuid not null,
  service_id uuid not null,
  skill_id uuid not null,
  primary key (service_id, skill_id),
  foreign key (company_id, service_id) references public.services (company_id, id) on delete cascade,
  foreign key (company_id, skill_id) references public.skills (company_id, id) on delete cascade
);
create index service_skills_skill_idx on public.service_skills (skill_id);
create index service_skills_company_idx on public.service_skills (company_id);

create table public.job_skills (
  company_id uuid not null,
  job_id uuid not null,
  skill_id uuid not null,
  primary key (job_id, skill_id),
  foreign key (company_id, job_id) references public.jobs (company_id, id) on delete cascade,
  foreign key (company_id, skill_id) references public.skills (company_id, id) on delete cascade
);
create index job_skills_skill_idx on public.job_skills (skill_id);
create index job_skills_company_idx on public.job_skills (company_id);

-- What a job needs: its own skills and those of the services on its lines. Read as the person asking,
-- so it shows what their own reading of the job and its lines shows.
create view public.job_skill_needs with (security_invoker = true) as
  select js.company_id, js.job_id, js.skill_id, 'job'::text as source
  from public.job_skills js
  union
  select l.company_id, l.job_id, ss.skill_id, 'service'::text
  from public.job_line_items l
  join public.service_skills ss on ss.company_id = l.company_id and ss.service_id = l.service_id
  where not exists (select 1 from public.job_skills js where js.job_id = l.job_id and js.skill_id = ss.skill_id);
grant select on public.job_skill_needs to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- How much a crew takes on in a day
-- ---------------------------------------------------------------------------------------------

alter table public.crews
  add column capacity_hours numeric(4, 1) check (capacity_hours > 0 and capacity_hours <= 24),
  add column capacity_visits integer check (capacity_visits between 1 and 200);

-- ---------------------------------------------------------------------------------------------
-- Who reads and changes what
-- ---------------------------------------------------------------------------------------------

select private.apply_policies('zones', '{owner,admin,office}');
select private.apply_policies('crew_zones', '{owner,admin,office}');
select private.apply_policies('skills', '{owner,admin,office}');
select private.apply_policies('member_skills', '{owner,admin,office}');
select private.apply_policies('crew_skills', '{owner,admin,office}');
-- As the price list and jobs are kept (20261016000200_operations.sql).
select private.apply_policies('service_skills', '{owner,admin,office,estimator}');
select private.apply_policies('job_skills', '{owner,admin,office,estimator}');

select private.add_touch_triggers(array['zones']);

select private.fold_member_checks('public.zones');
select private.fold_member_checks('public.crew_zones');
select private.fold_member_checks('public.skills');
select private.fold_member_checks('public.member_skills');
select private.fold_member_checks('public.crew_skills');
select private.fold_member_checks('public.service_skills');
select private.fold_member_checks('public.job_skills');

notify pgrst, 'reload schema';
