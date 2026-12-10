-- Memberships (service plans), docs/memberships.md. A plan the office defines (membership_plans)
-- with what it includes and its member prices (membership_plan_services); a client on a plan
-- (client_memberships) has one recurring job, made at enrolment, that is both how the plan is billed
-- (a fixed price, monthly, autopay on: the monthly plans of 20261104000900_monthly_plan_autopay.sql;
-- or as needed, with the term's invoice made up front) and how its included visits get done. The
-- job ends with the term (ends_on), so a plan that lapses stops making visits and invoices; renewing
-- moves it a term on. public.memberships is the team's, so these are named for plans and clients.

-- ---------------------------------------------------------------------------------------------
-- Plans
-- ---------------------------------------------------------------------------------------------

create table public.membership_plans (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  description text check (length(description) <= 2000),
  -- Per month when billed monthly; per term when the term is paid up front.
  price numeric(12, 2) not null check (price > 0),
  billing text not null default 'monthly' check (billing in ('monthly', 'term')),
  term_months smallint not null default 12 check (term_months between 1 and 36),
  renewal text not null default 'auto' check (renewal in ('auto', 'lapse')),
  remind_days smallint not null default 30 check (remind_days between 0 and 90),
  -- Off every price-list item for members; an item's own member price wins over it.
  discount_percent numeric(5, 2) check (discount_percent > 0 and discount_percent < 100),
  client_can_cancel boolean not null default false,
  taxable boolean not null default false,
  archived_at timestamptz,
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id)
);
comment on table public.membership_plans is 'Membership (service plan) templates: price, billing, term, renewal and the member discount. docs/memberships.md.';
comment on column public.membership_plans.price is 'Per month when billing is monthly; per term when billing is term (invoiced up front each term).';
create index membership_plans_company_idx on public.membership_plans (company_id, sort);

-- What a plan includes (visits or applications a term) and the member price of an item.
create table public.membership_plan_services (
  company_id uuid not null,
  plan_id uuid not null,
  service_id uuid not null,
  included smallint not null default 0 check (included between 0 and 365),
  member_price numeric(12, 2) check (member_price >= 0),
  sort integer not null default 0,
  primary key (plan_id, service_id),
  foreign key (company_id, plan_id) references public.membership_plans (company_id, id) on delete cascade,
  foreign key (company_id, service_id) references public.services (company_id, id) on delete cascade,
  check (included > 0 or member_price is not null)
);
comment on table public.membership_plan_services is 'A plan''s price-list items: how many a term includes, and a member price for the item.';
create index membership_plan_services_service_idx on public.membership_plan_services (service_id);

-- Read by the office and estimators (they quote members), as the price list is; written by the
-- office with the Business setup area. Crews learn only a plan's name, for a visit (visit_membership).
select private.apply_policies('membership_plans', '{owner,admin,office}', '{owner,admin,office,estimator}');
select private.apply_policies('membership_plan_services', '{owner,admin,office}', '{owner,admin,office,estimator}');
select private.restrict_area('membership_plans', 'settings', false);
select private.restrict_area('membership_plan_services', 'settings', false);
revoke all on public.membership_plans, public.membership_plan_services from anon;
select private.add_touch_triggers(array['membership_plans']);

-- ---------------------------------------------------------------------------------------------
-- Clients on a plan
-- ---------------------------------------------------------------------------------------------

create table public.client_memberships (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  client_id uuid not null,
  property_id uuid,
  plan_id uuid not null,
  job_id uuid,
  quote_id uuid,
  status text not null default 'active' check (status in ('active', 'lapsed', 'cancelled')),
  starts_on date not null,
  term_starts_on date not null,
  term_ends_on date not null,
  -- Whether it starts another term when this one ends (the plan's renewal, until someone changes it).
  renews boolean not null,
  -- As enrolled: the job's line has it, and a plan changed since doesn't change it.
  price numeric(12, 2) not null check (price > 0),
  billing text not null check (billing in ('monthly', 'term')),
  -- The term end the renewal reminder went out for, so it goes once a term.
  reminded_for date,
  -- The client chose not to renew from the Client Hub.
  client_cancelled_at timestamptz,
  ended_on date,
  end_reason text check (end_reason in ('lapsed', 'office', 'client')),
  ended_by uuid references auth.users (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, client_id) references public.clients (company_id, id) on delete cascade,
  foreign key (company_id, property_id) references public.properties (company_id, id) on delete set null (property_id),
  -- A plan with members is archived, not deleted.
  foreign key (company_id, plan_id) references public.membership_plans (company_id, id) on delete restrict,
  foreign key (company_id, job_id) references public.jobs (company_id, id) on delete set null (job_id),
  foreign key (company_id, quote_id) references public.quotes (company_id, id) on delete set null (quote_id),
  check (term_starts_on <= term_ends_on and starts_on <= term_starts_on),
  check ((status = 'active') = (ended_on is null))
);
comment on table public.client_memberships is 'A client on a membership plan: its term, renewal and the recurring job that bills it and does its included visits. docs/memberships.md.';
create unique index client_memberships_active_idx on public.client_memberships (client_id, plan_id) where status = 'active';
create unique index client_memberships_job_idx on public.client_memberships (job_id) where job_id is not null;
create index client_memberships_company_idx on public.client_memberships (company_id, status, term_ends_on);

-- Read like the plans; changed only through the functions below.
alter table public.client_memberships enable row level security;
create policy client_memberships_read on public.client_memberships for select to authenticated
  using (private.has_role(company_id, '{owner,admin,office,estimator}'));
revoke insert, update, delete, truncate on public.client_memberships from authenticated;
revoke all on public.client_memberships from anon;
select private.add_touch_triggers(array['client_memberships']);

-- A visit's day (scheduled, or finished in the company's zone) within the term, done: what's used.
create view public.client_membership_usage with (security_invoker = true) as
select m.id as membership_id, m.company_id, m.client_id,
  coalesce((select sum(ps.included) from public.membership_plan_services ps where ps.plan_id = m.plan_id), 0)::integer as included,
  (select count(*) from public.visits v join public.companies c on c.id = v.company_id
   where v.job_id = m.job_id and v.kind = 'job' and v.status = 'completed'
     and private.visit_day(v.scheduled_on, v.completed_at, c.timezone) between m.term_starts_on and m.term_ends_on)::integer as used,
  (select count(*) from public.visits v
   where v.job_id = m.job_id and v.kind = 'job' and v.status not in ('completed', 'cancelled')
     and v.scheduled_on between private.company_today(m.company_id) and m.term_ends_on)::integer as scheduled,
  (select min(v.scheduled_on) from public.visits v
   where v.job_id = m.job_id and v.kind = 'job' and v.status not in ('completed', 'cancelled')
     and v.scheduled_on >= private.company_today(m.company_id))::date as next_visit
from public.client_memberships m;
comment on view public.client_membership_usage is 'Each membership''s included visits this term, those done (used), those still scheduled, and its next visit.';
revoke all on public.client_membership_usage from anon, authenticated;
grant select on public.client_membership_usage to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Member prices on lines
-- ---------------------------------------------------------------------------------------------

alter table public.job_line_items add column list_price numeric(12, 2) check (list_price is null or list_price >= 0);
alter table public.invoice_line_items add column list_price numeric(12, 2) check (list_price is null or list_price >= 0);
alter table public.quote_line_items add column member_priced boolean not null default false;
alter table public.job_line_items add column member_priced boolean not null default false;
alter table public.invoice_line_items add column member_priced boolean not null default false;
comment on column public.job_line_items.list_price is 'A line sold for less (a member price): its regular price, shown struck through. Only shown; the amount is quantity × unit_price.';
comment on column public.invoice_line_items.list_price is 'A line sold for less (a member price): its regular price, shown struck through. Only shown; the amount is quantity × unit_price.';
comment on column public.quote_line_items.member_priced is 'Put on at a client''s member price (private.member_price_line); list_price is the regular price.';

-- The lowest member price a client's active plans give a price-list item at this price: the item's
-- member price on a plan, else the plan's percent off. Null when no plan prices it.
create function private.member_price_of(p_company uuid, p_client uuid, p_service uuid, p_price numeric) returns numeric
language sql stable security definer set search_path = '' as $$
  select min(coalesce(ps.member_price, case when p.discount_percent is not null then round(p_price * (100 - p.discount_percent) / 100, 2) end))
  from public.client_memberships m
  join public.membership_plans p on p.id = m.plan_id
  left join public.membership_plan_services ps on ps.plan_id = p.id and ps.service_id = p_service
  where m.company_id = p_company and m.client_id = p_client and m.status = 'active'
$$;

-- A line added from the price list at the item's own price, for a client on a plan that prices the
-- item, goes on at the member price with the regular price beside it. Never twice: a line at any
-- other price (a price typed, a member price carried on) or with a regular price already is left at
-- its price. A member's price carried from the quote to its job, or from the job to its invoice (by
-- functions that copy the price alone), keeps its regular price and its mark.
create function private.member_price_line() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_client uuid;
  v_regular numeric;
  v_price numeric;
  v_carried numeric;
begin
  if new.service_id is null or new.list_price is not null or coalesce(new.unit_price, 0) <= 0 then
    return new;
  end if;
  select s.unit_price into v_regular from public.services s where s.id = new.service_id and s.company_id = new.company_id;
  if v_regular is null then
    return new;
  end if;
  if new.unit_price <> v_regular then
    if tg_table_name = 'job_line_items' then
      select l.list_price into v_carried
      from public.jobs j
      join public.quote_line_items l on l.quote_id = coalesce(new.source_quote_id, j.quote_id)
      where j.id = new.job_id and l.service_id = new.service_id and l.unit_price = new.unit_price and l.member_priced
      limit 1;
    elsif tg_table_name = 'invoice_line_items' then
      select l.list_price into v_carried
      from public.invoices i
      join public.job_line_items l on l.job_id = i.job_id
      where i.id = new.invoice_id and l.service_id = new.service_id and l.unit_price = new.unit_price and l.member_priced
      limit 1;
    end if;
    if v_carried is not null then
      new.list_price := v_carried;
      new.member_priced := true;
    end if;
    return new;
  end if;
  -- Each table's own parent (a branch reads only the column its table has).
  if tg_table_name = 'quote_line_items' then
    select q.client_id into v_client from public.quotes q where q.id = new.quote_id;
  elsif tg_table_name = 'job_line_items' then
    select j.client_id into v_client from public.jobs j where j.id = new.job_id;
  else
    select i.client_id into v_client from public.invoices i where i.id = new.invoice_id;
  end if;
  if v_client is null then
    return new;
  end if;
  v_price := private.member_price_of(new.company_id, v_client, new.service_id, new.unit_price);
  if v_price is null or v_price >= new.unit_price then
    return new;
  end if;
  new.list_price := new.unit_price;
  new.unit_price := v_price;
  new.member_priced := true;
  return new;
end $$;
create trigger member_price before insert on public.quote_line_items for each row execute function private.member_price_line();
create trigger member_price before insert on public.job_line_items for each row execute function private.member_price_line();
create trigger member_price before insert on public.invoice_line_items for each row execute function private.member_price_line();

-- ---------------------------------------------------------------------------------------------
-- Enrolling, renewing and ending
-- ---------------------------------------------------------------------------------------------

-- The last day of a term that starts on p_start.
create function private.term_end(p_start date, p_months integer) returns date
language sql immutable set search_path = '' as $$
  select ((p_start::timestamp + make_interval(months => p_months))::date - 1)
$$;

-- Who may enrol a client or change a membership: the office with the invoices area (it bills).
create function private.membership_office(p_company uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.has_role(p_company, '{owner,admin,office}') and private.has_perm(p_company, 'invoices')
$$;

-- An office notification (kind 'membership') for those who look after money.
create function private.membership_notify(p_company uuid, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (company_id, user_id, kind, title, body, link)
  select p_company, u, 'membership', left(p_title, 300), p_body, p_link
  from private.money_office(p_company) u
$$;

-- Puts a client on a plan: the membership, and its job (billing, and the included visits on the
-- schedule given). A plan billed monthly bills on the day before the start day, for the month just
-- served (so it starts on the 1st to the 28th); a plan paid by the term gets the term's invoice now,
-- a draft for the office to send or charge. A schedule that ends after some visits, or on a date,
-- isn't one: the job ends with the term. No schedule (a plan with nothing to visit for): no visits,
-- only the billing. The API makes the job's visits once this returns.
create function public.enroll_membership(
  p_plan uuid, p_client uuid, p_property uuid, p_starts_on date,
  p_rule text default null, p_active_months smallint[] default null, p_visit_start_time time default null,
  p_visit_duration_min integer default null, p_crew uuid default null, p_quote uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  p public.membership_plans;
  v_client public.clients;
  v_end date;
  v_job uuid;
  v_id uuid;
  v_visits boolean := nullif(btrim(coalesce(p_rule, '')), '') is not null;
  q public.quotes;
begin
  select * into p from public.membership_plans where id = p_plan;
  if not found or not private.is_member(p.company_id) then
    raise exception 'Plan not found' using errcode = 'P0002';
  end if;
  if not private.membership_office(p.company_id) then
    raise exception 'Only the office with the invoices area can put a client on a plan' using errcode = '42501';
  end if;
  if p.archived_at is not null then
    raise exception 'That plan is archived. Bring it back in Settings → Memberships first' using errcode = '22023';
  end if;
  select * into v_client from public.clients where id = p_client and company_id = p.company_id;
  if not found then
    raise exception 'Client not found' using errcode = 'P0002';
  end if;
  if p_property is not null and not exists (select 1 from public.properties where id = p_property and company_id = p.company_id and client_id = p_client) then
    raise exception 'That property isn''t this client''s' using errcode = '22023';
  end if;
  if p_quote is not null then
    select * into q from public.quotes where id = p_quote and company_id = p.company_id and client_id = p_client for update;
    if not found then
      raise exception 'That quote isn''t this client''s' using errcode = '22023';
    end if;
    -- Sold on the quote: the plan's job is the job the quote becomes, so it's never converted twice.
    if q.status <> 'approved' then
      raise exception 'Only an approved quote can be sold as a plan, and this one is %', replace(q.status, '_', ' ') using errcode = '22023';
    end if;
  end if;
  if p_crew is not null and not exists (select 1 from public.crews where id = p_crew and company_id = p.company_id) then
    raise exception 'Crew not found' using errcode = 'P0002';
  end if;
  if p_starts_on is null then
    raise exception 'Choose when the plan starts' using errcode = '22023';
  end if;
  if p_starts_on < private.company_today(p.company_id) - 31 then
    raise exception 'A plan can start up to a month back' using errcode = '22023';
  end if;
  if p.billing = 'monthly' and extract(day from p_starts_on) > 28 then
    raise exception 'A plan billed monthly starts on the 1st to the 28th, so each month has its billing day' using errcode = '22023';
  end if;
  if v_visits and upper(p_rule) ~ '(^|;)(COUNT|UNTIL)=' then
    raise exception 'The plan''s visits end with its term, not after a number of visits or on a date' using errcode = '22023';
  end if;
  if exists (select 1 from public.client_memberships where client_id = p_client and plan_id = p_plan and status = 'active') then
    raise exception '% is already on this plan', v_client.display_name using errcode = '23505';
  end if;

  v_end := private.term_end(p_starts_on, p.term_months);
  insert into public.jobs (company_id, client_id, property_id, quote_id, title, kind, starts_on, ends_on, recurrence_rule, active_months,
    visit_start_time, visit_duration_min, default_crew_id, pricing, invoice_schedule, invoice_day, autopay)
  values (p.company_id, p_client, p_property, p_quote, p.name, 'recurring', p_starts_on, v_end,
    case when v_visits then btrim(p_rule) else 'FREQ=YEARLY;COUNT=0' end,
    case when v_visits then nullif(p_active_months, '{}') end,
    p_visit_start_time, coalesce(p_visit_duration_min, 60), p_crew, 'fixed',
    case p.billing when 'monthly' then 'monthly' else 'as_needed' end,
    case when p.billing = 'monthly' and extract(day from p_starts_on) > 1 then extract(day from p_starts_on)::smallint - 1 end,
    p.billing = 'monthly')
  returning id into v_job;
  insert into public.job_line_items (company_id, job_id, name, description, quantity, unit, unit_price, taxable, sort)
  values (p.company_id, v_job, p.name,
    case p.billing when 'monthly' then 'Membership, billed monthly' else format('Membership, %s months', p.term_months) end,
    1, 'ea', p.price, p.taxable, 0);
  insert into public.client_memberships (company_id, client_id, property_id, plan_id, job_id, quote_id, starts_on,
    term_starts_on, term_ends_on, renews, price, billing)
  values (p.company_id, p_client, p_property, p.id, v_job, p_quote, p_starts_on, p_starts_on, v_end,
    p.renewal = 'auto', p.price, p.billing)
  returning id into v_id;
  -- As Convert to job leaves it: the quote (and the request it answered) converted, the lead a client.
  if p_quote is not null then
    update public.quotes set status = 'converted', converted_at = now() where id = p_quote;
    if q.request_id is not null then
      update public.requests set status = 'converted' where id = q.request_id;
    end if;
    update public.clients set status = 'active' where id = p_client and status = 'lead';
  end if;
  if p.billing = 'term' then
    perform public.create_invoice_for_job(v_job, 'standard');
  end if;
  perform private.emit(p.company_id, 'membership.started', 'client', p_client,
    format('%s joined %s', v_client.display_name, p.name),
    jsonb_build_object('membership_id', v_id, 'plan', p.name, 'job_id', v_job, 'term_ends_on', v_end));
  return v_id;
end $$;
revoke execute on function public.enroll_membership(uuid, uuid, uuid, date, text, smallint[], time, integer, uuid, uuid) from public, anon;
grant execute on function public.enroll_membership(uuid, uuid, uuid, date, text, smallint[], time, integer, uuid, uuid) to authenticated;

-- The office: whether a membership renews when its term ends.
create function public.set_membership_renews(p_membership uuid, p_renews boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare m public.client_memberships;
begin
  select * into m from public.client_memberships where id = p_membership for update;
  if not found or not private.is_member(m.company_id) then
    raise exception 'Membership not found' using errcode = 'P0002';
  end if;
  if not private.membership_office(m.company_id) then
    raise exception 'Only the office with the invoices area can change a membership' using errcode = '42501';
  end if;
  if m.status <> 'active' then
    raise exception 'This membership has ended' using errcode = '22023';
  end if;
  update public.client_memberships set renews = coalesce(p_renews, renews),
    client_cancelled_at = case when p_renews then null else client_cancelled_at end
  where id = m.id;
end $$;
revoke execute on function public.set_membership_renews(uuid, boolean) from public, anon;
grant execute on function public.set_membership_renews(uuid, boolean) to authenticated;

-- The office ends a membership today: its job ends today (the API takes its waiting visits off), and
-- a month already started is still billed on its day. Returns the job, for that.
create function public.end_membership(p_membership uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  m public.client_memberships;
  v_today date;
begin
  select * into m from public.client_memberships where id = p_membership for update;
  if not found or not private.is_member(m.company_id) then
    raise exception 'Membership not found' using errcode = 'P0002';
  end if;
  if not private.membership_office(m.company_id) then
    raise exception 'Only the office with the invoices area can end a membership' using errcode = '42501';
  end if;
  if m.status <> 'active' then
    raise exception 'This membership has ended already' using errcode = '22023';
  end if;
  v_today := private.company_today(m.company_id);
  update public.client_memberships set status = 'cancelled', renews = false, ended_on = greatest(v_today, starts_on),
    end_reason = 'office', ended_by = (select auth.uid())
  where id = m.id;
  update public.jobs set ends_on = greatest(v_today, starts_on) where id = m.job_id and (ends_on is null or ends_on > v_today);
  perform private.emit(m.company_id, 'membership.ended', 'client', m.client_id,
    format('%s''s %s was ended', private.client_name(m.client_id), (select name from public.membership_plans where id = m.plan_id)),
    jsonb_build_object('membership_id', m.id, 'reason', 'office'));
  return m.job_id;
end $$;
revoke execute on function public.end_membership(uuid) from public, anon;
grant execute on function public.end_membership(uuid) to authenticated;

-- The client, from the Client Hub (the server, for their link): don't renew, when the plan lets
-- them. The term already started runs to its end. Returns the day it ends.
create function public.hub_cancel_membership(p_company uuid, p_client uuid, p_membership uuid) returns date
language plpgsql security definer set search_path = '' as $$
declare
  m public.client_memberships;
  p public.membership_plans;
begin
  select * into m from public.client_memberships where id = p_membership and company_id = p_company and client_id = p_client for update;
  if not found or m.status <> 'active' then
    raise exception 'This plan isn''t active' using errcode = 'P0002';
  end if;
  select * into p from public.membership_plans where id = m.plan_id;
  if not p.client_can_cancel then
    raise exception 'Call or message us to change your plan' using errcode = '42501';
  end if;
  if m.renews then
    update public.client_memberships set renews = false, client_cancelled_at = now() where id = m.id;
    perform private.membership_notify(m.company_id,
      format('%s won''t renew %s', private.client_name(m.client_id), p.name),
      format('They cancelled from the Client Hub. It ends on %s.', to_char(m.term_ends_on, 'FMMonth FMDD, YYYY')),
      '/clients/' || m.client_id);
    perform private.emit(m.company_id, 'membership.cancelled', 'client', m.client_id,
      format('%s cancelled %s from the Client Hub', private.client_name(m.client_id), p.name),
      jsonb_build_object('membership_id', m.id, 'plan', p.name, 'ends_on', m.term_ends_on));
  end if;
  return m.term_ends_on;
end $$;
revoke execute on function public.hub_cancel_membership(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.hub_cancel_membership(uuid, uuid, uuid) to service_role;

-- The hourly upkeep: the reminder before a term ends (once a term, from 8 in the morning where the
-- company is), then each term that has ended: renewed (the job a term on; a plan paid by the term
-- gets the new term's invoice, the office told) or lapsed. Returns what it did.
create function public.membership_upkeep(p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_reminded integer := 0;
  v_renewed integer := 0;
  v_lapsed integer := 0;
  v_start date;
  v_end date;
  v_invoice uuid;
  v_number bigint;
begin
  for r in
    select m.*, p.name as plan_name, p.remind_days, c.currency, (p_now at time zone coalesce(c.timezone, 'UTC')) as local_at
    from public.client_memberships m
    join public.membership_plans p on p.id = m.plan_id
    join public.companies c on c.id = m.company_id
    where m.status = 'active' and p.remind_days > 0
      and m.reminded_for is distinct from m.term_ends_on
      and (p_now at time zone coalesce(c.timezone, 'UTC'))::date between m.term_ends_on - p.remind_days and m.term_ends_on
      and extract(hour from p_now at time zone coalesce(c.timezone, 'UTC')) >= 8
    for update of m skip locked
  loop
    update public.client_memberships set reminded_for = r.term_ends_on where id = r.id;
    if r.renews then
      perform private.membership_notify(r.company_id,
        format('%s''s %s renews on %s', private.client_name(r.client_id), r.plan_name, to_char(r.term_ends_on + 1, 'FMMonth FMDD')),
        format('Its next term starts then. To stop it, open the client and choose Don''t renew.'),
        '/clients/' || r.client_id);
      perform private.emit(r.company_id, 'membership.renewing', 'client', r.client_id,
        format('%s''s %s renews on %s', private.client_name(r.client_id), r.plan_name, to_char(r.term_ends_on + 1, 'FMMonth FMDD, YYYY')),
        jsonb_build_object('membership_id', r.id, 'plan', r.plan_name, 'renews_on', r.term_ends_on + 1, 'ends_on', r.term_ends_on,
          'price', r.price, 'billing', r.billing));
    else
      perform private.membership_notify(r.company_id,
        format('%s''s %s ends on %s', private.client_name(r.client_id), r.plan_name, to_char(r.term_ends_on, 'FMMonth FMDD')),
        'It won''t renew. To keep it going, open the client and choose Renew.',
        '/clients/' || r.client_id);
      perform private.emit(r.company_id, 'membership.ending', 'client', r.client_id,
        format('%s''s %s ends on %s', private.client_name(r.client_id), r.plan_name, to_char(r.term_ends_on, 'FMMonth FMDD, YYYY')),
        jsonb_build_object('membership_id', r.id, 'plan', r.plan_name, 'ends_on', r.term_ends_on, 'price', r.price, 'billing', r.billing));
    end if;
    v_reminded := v_reminded + 1;
  end loop;

  for r in
    select m.*, p.name as plan_name, p.term_months, j.status as job_status
    from public.client_memberships m
    join public.membership_plans p on p.id = m.plan_id
    join public.companies c on c.id = m.company_id
    left join public.jobs j on j.id = m.job_id
    where m.status = 'active' and m.term_ends_on < (p_now at time zone coalesce(c.timezone, 'UTC'))::date
    for update of m skip locked
  loop
    -- A job someone closed or deleted can't carry another term.
    if r.renews and r.job_id is not null and r.job_status = 'active' then
      v_start := r.term_ends_on + 1;
      v_end := private.term_end(v_start, r.term_months);
      update public.client_memberships set term_starts_on = v_start, term_ends_on = v_end where id = r.id;
      update public.jobs set ends_on = v_end where id = r.job_id;
      v_invoice := null;
      if r.billing = 'term' then
        v_invoice := public.create_invoice_for_job(r.job_id, 'standard');
        select number into v_number from public.invoices where id = v_invoice;
      end if;
      perform private.membership_notify(r.company_id,
        format('%s''s %s renewed', private.client_name(r.client_id), r.plan_name),
        case when v_invoice is not null
          then format('Invoice #%s for the new term is ready to send or charge.', v_number)
          else format('Its new term runs to %s.', to_char(v_end, 'FMMonth FMDD, YYYY')) end,
        case when v_invoice is not null then '/invoices/' || v_invoice else '/clients/' || r.client_id end);
      perform private.emit(r.company_id, 'membership.renewed', 'client', r.client_id,
        format('%s''s %s renewed to %s', private.client_name(r.client_id), r.plan_name, to_char(v_end, 'FMMonth FMDD, YYYY')),
        jsonb_build_object('membership_id', r.id, 'plan', r.plan_name, 'term_starts_on', v_start, 'term_ends_on', v_end, 'invoice_id', v_invoice));
      v_renewed := v_renewed + 1;
    else
      update public.client_memberships set status = 'lapsed', renews = false, ended_on = r.term_ends_on,
        end_reason = case when r.client_cancelled_at is not null then 'client' else 'lapsed' end
      where id = r.id;
      perform private.membership_notify(r.company_id,
        format('%s''s %s ended', private.client_name(r.client_id), r.plan_name),
        format('Its term ended on %s and it didn''t renew.', to_char(r.term_ends_on, 'FMMonth FMDD, YYYY')),
        '/clients/' || r.client_id);
      perform private.emit(r.company_id, 'membership.ended', 'client', r.client_id,
        format('%s''s %s ended', private.client_name(r.client_id), r.plan_name),
        jsonb_build_object('membership_id', r.id, 'plan', r.plan_name, 'ended_on', r.term_ends_on, 'reason', 'lapsed'));
      v_lapsed := v_lapsed + 1;
    end if;
  end loop;
  return jsonb_build_object('reminded', v_reminded, 'renewed', v_renewed, 'lapsed', v_lapsed);
end $$;
revoke execute on function public.membership_upkeep(timestamptz) from public, anon, authenticated;
grant execute on function public.membership_upkeep(timestamptz) to service_role;

-- ---------------------------------------------------------------------------------------------
-- What the crew sees: a plan's name on a visit
-- ---------------------------------------------------------------------------------------------

-- The names of the plans a client is on, for someone on the team (never a sub, never a price).
create function private.client_plan_names(p_client uuid) returns text[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(p.name order by m.created_at), '{}')
  from public.client_memberships m
  join public.membership_plans p on p.id = m.plan_id
  where m.client_id = p_client and m.status = 'active' and private.is_member(m.company_id)
$$;
grant execute on function private.client_plan_names(uuid) to authenticated;

-- A visit's client's plans, as the person can see the visit (runs as them, so their visits only).
create function public.visit_membership(p_visit uuid) returns text[]
language sql stable security invoker set search_path = '' as $$
  select coalesce((
    select private.client_plan_names(coalesce(j.client_id, r.client_id))
    from public.visits v
    left join public.jobs j on j.id = v.job_id
    left join public.requests r on r.id = v.request_id
    where v.id = p_visit
  ), '{}')
$$;
revoke execute on function public.visit_membership(uuid) from public, anon;
grant execute on function public.visit_membership(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Monthly billing all term, whatever the season
-- ---------------------------------------------------------------------------------------------

-- As in 20261105000500_job_pause.sql, but a membership's job is billed every month of its term: its
-- season (a fertilizer program's March to October) limits its visits, not its payments.
create or replace function public.emit_invoice_reminders(p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  v_count integer := 0;
  v_told jsonb := '{}';
begin
  for r in
    with due as (
      select j.company_id, j.id as job_id, p.period_start, p.period_end, date_trunc('month', p.period_end::timestamp)::date as month
      from public.jobs j
      join public.companies c on c.id = j.company_id
      cross join lateral (select p_now at time zone coalesce(c.timezone, 'UTC') as at) l
      cross join lateral (select l.at::date as today) n
      -- This month's invoice day, or last month's while it's within the week.
      cross join lateral (values (n.today), ((n.today - interval '1 month')::date)) m (day)
      cross join lateral private.invoice_period(j.invoice_day, m.day) p
      where j.kind = 'recurring' and j.status = 'active' and j.invoice_schedule = 'monthly'
        and p.period_end between n.today - 7 and n.today
        and (p.period_end < n.today or extract(hour from l.at) >= 8)   -- in the morning, not at midnight
        -- A day gone by: only for a job that was monthly before it began.
        and (p.period_end = n.today or j.monthly_since < p.period_end::timestamp at time zone coalesce(c.timezone, 'UTC'))
        and (j.starts_on is null or j.starts_on <= p.period_end)
        and (j.ends_on is null or j.ends_on >= p.period_start)
        and (j.active_months is null or extract(month from p.period_start)::integer = any (j.active_months)
             or extract(month from p.period_end)::integer = any (j.active_months)
             or exists (select 1 from public.client_memberships cm where cm.job_id = j.id))
        -- Paused all month: paused before it began and not back by the invoice day. A day gone by
        -- after a resume: it was paused that day.
        and not coalesce(j.pricing = 'fixed' and (
              (j.paused_at < p.period_start::timestamp at time zone coalesce(c.timezone, 'UTC') and (j.resume_on is null or j.resume_on > p.period_end))
           or (p.period_end < n.today and j.resumed_at >= p.period_end::timestamp at time zone coalesce(c.timezone, 'UTC'))), false)
        and not exists (select 1 from public.invoices i where i.job_id = j.id and i.billing_month = date_trunc('month', p.period_end::timestamp)::date and i.status <> 'void')
        and case when j.pricing = 'fixed' then exists (select 1 from public.job_line_items li where li.job_id = j.id)
                 else exists (select 1 from public.visits v
                              where v.job_id = j.id and v.kind = 'job' and v.status = 'completed' and v.invoice_id is null
                                and private.visit_day(v.scheduled_on, v.completed_at, c.timezone) between p.period_start and p.period_end) end
    )
    insert into public.invoice_reminders (company_id, job_id, month, period_start, period_end)
    select company_id, job_id, month, period_start, period_end from due
    on conflict (job_id, month) do nothing
    returning company_id, job_id, month
  loop
    v_count := v_count + 1;
    continue when private.autopay_queue_month(r.job_id, r.month);
    v_told := jsonb_set(v_told, array[r.company_id::text], jsonb_build_object(
      'n', coalesce((v_told -> r.company_id::text ->> 'n')::integer, 0) + 1, 'job_id', r.job_id, 'month', r.month));
  end loop;

  -- One notification for each company's run: the job when it's one, Invoices when it's more.
  insert into public.notifications (company_id, user_id, kind, title, body, link)
  select t.key::uuid, u, 'invoice',
    left(case when (t.value ->> 'n')::integer = 1
           then format('%s needs its %s invoice', (select coalesce(nullif(private.client_name(j.client_id), '') || ': ', '') || j.title from public.jobs j where j.id = (t.value ->> 'job_id')::uuid),
                       to_char((t.value ->> 'month')::date, 'FMMonth'))
           else format('%s monthly jobs need their %s invoice', t.value ->> 'n', to_char((t.value ->> 'month')::date, 'FMMonth')) end, 300),
    'Review and send from Invoices. Nothing goes out by itself.',
    case when (t.value ->> 'n')::integer = 1 then '/jobs/' || (t.value ->> 'job_id') else '/invoices' end
  from jsonb_each(v_told) t
  cross join lateral private.money_office(t.key::uuid) u;
  return v_count;
end $$;

-- The policies above look the person's companies up once per query, as every other policy does.
select private.fold_member_checks();

notify pgrst, 'reload schema';
