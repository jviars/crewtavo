-- Websites Tavo builds from a board: immutable snapshots of the project's files, each publish
-- Railway was asked for, and the one Website service a project publishes to. A snapshot is made
-- when someone presses Publish; a data-only refresh reuses it while its source hash is unchanged.
-- The rows are kept rather than written over, so a live site can go back to an earlier version.

-- Composite keys keep a version, publish or site from pointing across projects or companies.
create unique index assistant_projects_company_id_id_idx on public.assistant_projects (company_id, id);

create table public.assistant_website_versions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.assistant_projects (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  version integer not null check (version > 0 and version < 100000),
  files jsonb not null check (jsonb_typeof(files) = 'object' and octet_length(files::text) <= 8388608),
  source_hash text not null check (source_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (project_id, version),
  constraint assistant_website_versions_project_company_fkey foreign key (company_id, project_id) references public.assistant_projects (company_id, id) on delete cascade
);
create unique index assistant_website_versions_project_id_idx on public.assistant_website_versions (project_id, id);
create index assistant_website_versions_project_created_idx on public.assistant_website_versions (project_id, created_at desc);

create table public.assistant_website_publishes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.assistant_projects (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  version_id uuid not null references public.assistant_website_versions (id) on delete cascade,
  automatic boolean not null default false,
  state text not null default 'queued' check (state in ('queued', 'going', 'live', 'failed', 'superseded')),
  data_hash text check (data_hash is null or data_hash ~ '^[0-9a-f]{64}$'),
  -- The records and slot sources this publish was rendered with, kept for its exact zip and for a
  -- retry of the same publish. A rollback is a new publish: versions freeze files, never records.
  data jsonb check (data is null or (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 2097152)),
  slot_sources jsonb not null default '{}'::jsonb check (jsonb_typeof(slot_sources) = 'object' and octet_length(slot_sources::text) <= 65536),
  railway_deployment_id text check (railway_deployment_id is null or length(railway_deployment_id) <= 100),
  url text check (url is null or (url ~ '^https://' and length(url) <= 500)),
  logs_url text check (logs_url is null or (logs_url ~ '^https://' and length(logs_url) <= 1000)),
  error text check (error is null or length(error) <= 1000),
  queued_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  constraint assistant_website_publishes_project_company_fkey foreign key (company_id, project_id) references public.assistant_projects (company_id, id) on delete cascade,
  constraint assistant_website_publishes_project_version_fkey foreign key (project_id, version_id) references public.assistant_website_versions (project_id, id) on delete cascade,
  check (state not in ('live', 'failed', 'superseded') or finished_at is not null),
  check (state = 'queued' or started_at is not null)
);
create unique index assistant_website_publishes_project_id_idx on public.assistant_website_publishes (project_id, id);
create index assistant_website_publishes_project_created_idx on public.assistant_website_publishes (project_id, created_at desc);
create index assistant_website_publishes_state_idx on public.assistant_website_publishes (state, created_at) where state in ('queued', 'going');
create unique index assistant_website_publishes_active_idx on public.assistant_website_publishes (project_id) where state in ('queued', 'going');
create unique index assistant_website_publishes_live_idx on public.assistant_website_publishes (project_id) where state = 'live';

create table public.assistant_website_sites (
  project_id uuid primary key references public.assistant_projects (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  railway_service_id text unique check (railway_service_id is null or length(railway_service_id) between 8 and 100),
  railway_domain text check (railway_domain is null or railway_domain ~ '^[a-z0-9][a-z0-9.-]{1,250}[a-z0-9]$'),
  custom_domain text check (custom_domain is null or custom_domain ~ '^[a-z0-9][a-z0-9.-]{1,250}[a-z0-9]$'),
  custom_domain_id text check (custom_domain_id is null or length(custom_domain_id) <= 100),
  custom_domain_status text check (custom_domain_status is null or length(custom_domain_status) <= 80),
  domain_records jsonb not null default '[]'::jsonb check (jsonb_typeof(domain_records) = 'array'),
  live_publish_id uuid,
  republish_after timestamptz,
  last_error text check (last_error is null or length(last_error) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint assistant_website_sites_project_company_fkey foreign key (company_id, project_id) references public.assistant_projects (company_id, id) on delete cascade,
  constraint assistant_website_sites_project_publish_fkey foreign key (project_id, live_publish_id) references public.assistant_website_publishes (project_id, id) on delete set null
);

alter table public.assistant_website_versions enable row level security;
alter table public.assistant_website_publishes enable row level security;
alter table public.assistant_website_sites enable row level security;

-- The website rows are exactly as visible as their project; writing them is writing the project.
-- Versions and publish requests are append-only to the team: a rollback is a new publish, never a
-- rewritten one. Only the server's own key moves a publish through its states or writes the site row.
create policy assistant_website_versions_read on public.assistant_website_versions for select to authenticated
using (exists (
  select 1 from public.assistant_projects p
  where p.id = assistant_website_versions.project_id
    and p.company_id = assistant_website_versions.company_id
    and coalesce(p.company_id = any (private.member_companies()::uuid[]), false)
    and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
));
create policy assistant_website_versions_insert on public.assistant_website_versions for insert to authenticated
with check (exists (
  select 1 from public.assistant_projects p
  where p.id = assistant_website_versions.project_id
    and p.company_id = assistant_website_versions.company_id
    and coalesce(p.company_id = any (private.member_companies()::uuid[]), false)
    and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
));

create policy assistant_website_publishes_read on public.assistant_website_publishes for select to authenticated
using (exists (
  select 1 from public.assistant_projects p
  where p.id = assistant_website_publishes.project_id
    and p.company_id = assistant_website_publishes.company_id
    and coalesce(p.company_id = any (private.member_companies()::uuid[]), false)
    and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
));
create policy assistant_website_publishes_insert on public.assistant_website_publishes for insert to authenticated
with check (
  assistant_website_publishes.state = 'queued'
  and not assistant_website_publishes.automatic
  and assistant_website_publishes.data_hash is null
  and assistant_website_publishes.data is null
  and assistant_website_publishes.slot_sources = '{}'::jsonb
  and assistant_website_publishes.railway_deployment_id is null
  and assistant_website_publishes.url is null
  and assistant_website_publishes.logs_url is null
  and assistant_website_publishes.error is null
  and assistant_website_publishes.queued_by = (select auth.uid())
  and assistant_website_publishes.started_at is null
  and assistant_website_publishes.finished_at is null
  and exists (
    select 1 from public.assistant_projects p
    where p.id = assistant_website_publishes.project_id
      and p.company_id = assistant_website_publishes.company_id
      and coalesce(p.company_id = any (private.member_companies()::uuid[]), false)
      and private.assistant_project_writeable(p.company_id, p.user_id, p.personal, p.kind)
  )
);

create policy assistant_website_sites_read on public.assistant_website_sites for select to authenticated
using (exists (
  select 1 from public.assistant_projects p
  where p.id = assistant_website_sites.project_id
    and p.company_id = assistant_website_sites.company_id
    and coalesce(p.company_id = any (private.member_companies()::uuid[]), false)
    and private.assistant_project_visible(p.company_id, p.user_id, p.personal, p.kind)
));

revoke all on public.assistant_website_versions from anon;
revoke all on public.assistant_website_publishes from anon;
revoke all on public.assistant_website_sites from anon;
revoke update, delete on public.assistant_website_versions from authenticated;
revoke update, delete on public.assistant_website_publishes from authenticated;
revoke insert, update, delete on public.assistant_website_sites from authenticated;
grant select, insert on public.assistant_website_versions to authenticated;
grant select, insert on public.assistant_website_publishes to authenticated;
grant select on public.assistant_website_sites to authenticated;
grant all on public.assistant_website_versions to service_role;
grant all on public.assistant_website_publishes to service_role;
grant all on public.assistant_website_sites to service_role;

-- Snapshot every live project file. HTML design directions are not pages: only a frame Tavo marked
-- as a website page is published, or an HTML file that is no frame at all; files under directions/
-- stay design material either way. The files object is jsonb, so its key order and value shape are
-- deterministic, and its sha256 is the source hash a data-only republish compares.
create or replace function public.assistant_website_snapshot(p_project_id uuid)
returns public.assistant_website_versions
language plpgsql
security invoker
set search_path to ''
as $$
declare
  v_project public.assistant_projects%rowtype;
  v_files jsonb;
  v_hash text;
  v_version integer;
  v_row public.assistant_website_versions%rowtype;
begin
  select * into v_project
  from public.assistant_projects
  where id = p_project_id
  for update;
  if not found then
    raise exception 'That project is not there to publish.' using errcode = 'P0002';
  end if;
  if v_project.kind <> 'website' then
    raise exception 'That project is not a website.' using errcode = '22023';
  end if;

  select coalesce(jsonb_object_agg(path, file), '{}'::jsonb) into v_files
  from (
    select
      f.path,
      jsonb_build_object(
        'id', f.id,
        'kind', case
          when f.kind = 'text' and f.path ~* '\.html?$' then 'page'
          when f.kind = 'text' and f.path ~* '\.css$' then 'stylesheet'
          when f.kind = 'picture' then 'picture'
          when f.path ~* '\.(woff2?|ttf|otf)$' then 'font'
          else 'asset'
        end,
        'version', f.version,
        'content', f.content,
        'storage_path', f.storage_path,
        'size_bytes', f.size_bytes,
        'publish', case
          when f.kind = 'text' and f.path ~* '\.html?$' then coalesce(fr.kind = 'website', fr.path is null and f.path not like 'directions/%')
          else false
        end
      ) as file
    from public.assistant_project_files f
    left join public.assistant_board_frames fr on fr.project_id = f.project_id and fr.path = f.path
    where f.project_id = p_project_id
      and not f.deleted
    order by f.path
  ) files;

  if not exists (
    select 1
    from jsonb_each(v_files) file(path, value)
    where file.value ->> 'kind' = 'page'
      and (file.value ->> 'publish')::boolean
      and file.path ~* '\.html?$'
  ) then
    raise exception 'The website needs at least one page before it can be published.' using errcode = '22023';
  end if;
  if octet_length(v_files::text) > 8388608 then
    raise exception 'The website is too large to publish in one version. Make its files smaller first.' using errcode = '22023';
  end if;

  v_hash := encode(sha256(v_files::text::bytea), 'hex');
  select coalesce(max(version), 0) + 1 into v_version
  from public.assistant_website_versions
  where project_id = p_project_id;

  insert into public.assistant_website_versions (project_id, company_id, version, files, source_hash, created_by)
  values (p_project_id, v_project.company_id, v_version, v_files, v_hash, (select auth.uid()))
  returning * into v_row;
  return v_row;
end $$;
revoke all on function public.assistant_website_snapshot(uuid) from public;
revoke all on function public.assistant_website_snapshot(uuid) from anon;
grant execute on function public.assistant_website_snapshot(uuid) to authenticated, service_role;

-- A live slot's records changing queues a data-only republish a couple of minutes later. The queue
-- is debounced rather than immediate: a review sync writes many rows, and one price pass can touch
-- a whole list. It never snapshots files; runWebsiteRepublishes reuses the live version.
create or replace function private.assistant_websites_data_changed() returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_company uuid;
begin
  v_company := case when tg_op = 'DELETE' then old.company_id else new.company_id end;
  update public.assistant_website_sites
  set republish_after = now() + interval '2 minutes',
      updated_at = now()
  where company_id = v_company
    and live_publish_id is not null;
  return null;
end $$;
revoke all on function private.assistant_websites_data_changed() from public;
revoke all on function private.assistant_websites_data_changed() from anon;
revoke all on function private.assistant_websites_data_changed() from authenticated;

create or replace function private.assistant_websites_company_changed() returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  update public.assistant_website_sites
  set republish_after = now() + interval '2 minutes',
      updated_at = now()
  where company_id = old.id
    and live_publish_id is not null;
  return null;
end $$;
revoke all on function private.assistant_websites_company_changed() from public;
revoke all on function private.assistant_websites_company_changed() from anon;
revoke all on function private.assistant_websites_company_changed() from authenticated;

create trigger assistant_websites_services_changed after insert or update or delete on public.services
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_zones_changed after insert or update or delete on public.zones
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_showcases_changed after insert or update or delete on public.showcases
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_showcase_photos_changed after insert or update or delete on public.showcase_photos
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_reviews_changed after insert or update or delete on public.reviews
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_review_syncs_changed after insert or update or delete on public.review_syncs
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_website_forms_changed after insert or update or delete on public.website_forms
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_turnstile_changed after insert or update or delete on public.website_form_turnstile
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_intake_forms_changed after insert or update or delete on public.intake_forms
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_promo_codes_changed after insert or update or delete on public.promo_codes
for each row execute function private.assistant_websites_data_changed();
create trigger assistant_websites_company_changed after update of name, phone, email, website, currency, country, address, settings on public.companies
for each row execute function private.assistant_websites_company_changed();
