-- Clients book a priced service online, and pay a deposit for it.
--
-- Until now a booking form booked an assessment or a visit with no price, and took no payment.
-- Now:
--
--   services.book_online        The office marks price list items clients can book online, at their
--                               price (a fixed price: an item priced by a formula isn't offered).
--   services.book_every_weeks   An item that repeats (weekly mowing: 1; every other week: 2). Null
--                               is one visit.
--   intake_forms.offers_services  A "Book a service" form that lets clients pick from those items
--                               (intake_forms.service_ids narrows it to some of them; empty is all).
--                               It needs "Let clients pick a time" too: the booking is a time.
--   intake_forms.deposit_kind, deposit_value
--                               A deposit to book: none, a fixed amount, or a percent of the first
--                               visit's total, tax included. Paid on Stripe's own page with the
--                               business's own Stripe (the API offers it only while Stripe is
--                               connected); card numbers never reach Crewtavo.
--
-- A booking is a public.form_bookings row. With a deposit it's first held (status 'held') while the
-- client pays: its time is busy for everyone else until hold_until (booking_busy_times and
-- booking_day_counts count it), so nobody else is offered it, and an abandoned payment gives it back
-- by itself once the hold runs out. Paid (the Stripe webhook, or the page the client comes back to,
-- whichever is first), or with no deposit to take, it's booked (confirm_form_booking), all at once:
--
--   * the client (found by email or phone, else a new lead) and the property, as any form does;
--   * a request from the form, with the answers, the files, and what was booked, as every booking
--     form makes;
--   * with "Needs our OK" off, a job with the items as its lines and its first visit at the time
--     picked. An item that repeats makes it a recurring job billed per visit, at the same time every
--     week or few, its later visits made by the API as a recurring job's are; one-time items booked
--     with it are extra work on that first visit (visit_extras). The request is marked converted;
--   * with "Needs our OK" on, the request keeps the time asked for (held, as before), and the
--     office's one press to book it makes that same job (book_form_booking_request);
--   * the deposit as a deposit invoice on the job (or the client, until the office books it), with
--     the payment on it, as an approved quote's deposit is: a one-off job's final invoice takes it
--     off, and a recurring job's first invoice for its visits does (private.form_booking_credit).
--
-- The office sees a booking as booked online and prepaid from its job and request (form_bookings is
-- readable by the people who see jobs and requests). A hold nobody paid is forgotten a day after it
-- ran out (forget_lapsed_form_bookings, hourly), name and all.
--
-- supabase/tests/book_and_pay_online_test.sql covers it.

-- ---------------------------------------------------------------------------------------------
-- What can be booked, and on which forms
-- ---------------------------------------------------------------------------------------------

alter table public.services
  add column book_online boolean not null default false,
  add column book_every_weeks smallint constraint services_book_every_weeks_check check (book_every_weeks between 1 and 8);
comment on column public.services.book_online is 'Clients can book it online from a booking form that offers services, at its price.';
comment on column public.services.book_every_weeks is 'Booked online, it repeats every this many weeks (1 is weekly). Null: one visit.';

alter table public.intake_forms
  add column offers_services boolean not null default false,
  add column deposit_kind text not null default 'none' constraint intake_forms_deposit_kind_check check (deposit_kind in ('none', 'fixed', 'percent')),
  add column deposit_value numeric(12, 2) not null default 0,
  add constraint intake_forms_deposit_value_check check (deposit_value >= 0 and (deposit_kind <> 'percent' or deposit_value <= 100));
comment on column public.intake_forms.offers_services is 'Clients pick price list items marked book_online (only those in service_ids, when it has any) and see the price.';
comment on column public.intake_forms.deposit_kind is 'none, fixed (deposit_value in money) or percent (deposit_value of the first visit''s total). Taken only while Stripe is connected.';
comment on column public.intake_forms.service_ids is 'The book_online items a form that offers services offers. Empty: all of them.';

-- ---------------------------------------------------------------------------------------------
-- Bookings
-- ---------------------------------------------------------------------------------------------

create table public.form_bookings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  intake_form_id uuid,
  -- held: its time kept while the deposit is paid, until hold_until; booked; released: let go.
  status text not null default 'held' constraint form_bookings_status_check check (status in ('held', 'booked', 'released')),
  hold_until timestamptz,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- What booking it makes: a job and its visit, or a request the office books.
  makes text not null constraint form_bookings_makes_check check (makes in ('job', 'request')),
  title text not null check (length(btrim(title)) between 1 and 200),
  -- Who and where, as typed on the form.
  name text not null,
  email text,
  phone text,
  address jsonb not null default '{}',
  answers jsonb not null default '{}',
  -- For the job's instructions: the form's questions and their answers, in words.
  notes text,
  promo_code text,
  web_visit jsonb,
  -- Files the form's questions took, uploaded before the client went to pay: they go on the request
  -- when it's made ([{path, title, file_name, content_type, size_bytes}], recorded by the API).
  files jsonb not null default '[]',
  -- What was booked, priced as the client saw it: [{service_id, name, description, unit, unit_price,
  -- taxable, every_weeks, every_job}]. every_job: the price list's "Add to every job" items.
  lines jsonb not null default '[]',
  every_weeks smallint check (every_weeks between 1 and 8),
  subtotal numeric(12, 2) not null default 0,
  tax_rate numeric not null default 0 check (tax_rate >= 0),
  tax numeric(12, 2) not null default 0,
  total numeric(12, 2) not null default 0,
  -- A repeating booking: what each visit after the first comes to, tax included.
  per_visit numeric(12, 2),
  deposit numeric(12, 2) not null default 0,
  currency text,
  -- The Stripe Checkout page the deposit is paid on.
  checkout_id text unique,
  paid_at timestamptz,
  client_id uuid,
  property_id uuid,
  request_id uuid,
  job_id uuid,
  visit_id uuid,
  deposit_invoice_id uuid,
  -- A recurring job's invoice that took the deposit off (private.form_booking_credit).
  credited_invoice_id uuid,
  booked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (company_id, id),
  constraint form_bookings_time_check check (ends_at > starts_at),
  constraint form_bookings_deposit_check check (deposit >= 0 and deposit <= total),
  constraint form_bookings_held_check check (status <> 'held' or hold_until is not null),
  foreign key (company_id, intake_form_id) references public.intake_forms (company_id, id) on delete set null (intake_form_id),
  foreign key (company_id, client_id) references public.clients (company_id, id) on delete set null (client_id),
  foreign key (company_id, property_id) references public.properties (company_id, id) on delete set null (property_id),
  foreign key (company_id, request_id) references public.requests (company_id, id) on delete set null (request_id),
  foreign key (company_id, job_id) references public.jobs (company_id, id) on delete set null (job_id),
  foreign key (company_id, visit_id) references public.visits (company_id, id) on delete set null (visit_id),
  foreign key (company_id, deposit_invoice_id) references public.invoices (company_id, id) on delete set null (deposit_invoice_id),
  foreign key (company_id, credited_invoice_id) references public.invoices (company_id, id) on delete set null (credited_invoice_id)
);
comment on table public.form_bookings is 'A priced booking from a booking form: held while its deposit is paid, then booked (20261211110000_book_and_pay_online.sql).';
create index form_bookings_held_idx on public.form_bookings (company_id, starts_at) where status = 'held';
create index form_bookings_form_idx on public.form_bookings (intake_form_id, starts_at);
create index form_bookings_job_idx on public.form_bookings (job_id) where job_id is not null;
create index form_bookings_request_idx on public.form_bookings (request_id) where request_id is not null;

-- Read by the people who see jobs and requests; written by the server alone.
alter table public.form_bookings enable row level security;
create policy form_bookings_read on public.form_bookings for select to authenticated
  using (private.has_role(company_id, '{owner,admin,office,estimator}'));
revoke insert, update, delete, truncate on public.form_bookings from anon, authenticated;
revoke select on public.form_bookings from anon;

-- ---------------------------------------------------------------------------------------------
-- A held time is busy
-- ---------------------------------------------------------------------------------------------

-- As in 20261113000700_online_booking_books.sql, plus a time held while its deposit is paid.
create or replace function public.booking_busy_times(
  p_company uuid, p_crew uuid, p_from timestamptz, p_to timestamptz, p_except_request uuid default null, p_except_visit uuid default null
) returns table (starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  with people as (select u as user_id from private.crew_people(p_crew) u),
  tz as (select coalesce(timezone, 'UTC') as name from public.companies where id = p_company)
  select o.starts_at, coalesce(o.ends_at, o.starts_at)
  from public.visits o
  where o.company_id = p_company and o.status <> 'cancelled' and o.starts_at is not null
    and o.id is distinct from p_except_visit
    and o.starts_at < p_to and coalesce(o.ends_at, o.starts_at) > p_from
    and (p_crew is null or o.crew_id = p_crew
         or exists (select 1 from public.visit_assignees a where a.visit_id = o.id and a.user_id in (select user_id from people)))
  union all
  select b.starts_at, b.ends_at
  from public.calendar_events e
  join public.calendar_sources s on s.id = e.source_id
  cross join tz
  -- An all-day event takes its whole days, where the company is.
  cross join lateral (select case when e.all_day or e.starts_at is null then e.starts_on::timestamp at time zone tz.name else e.starts_at end as starts_at,
                             case when e.all_day or e.ends_at is null then (e.ends_on + 1)::timestamp at time zone tz.name else e.ends_at end as ends_at) b
  where e.company_id = p_company and e.busy and s.enabled and s.blocks_time
    and b.starts_at < p_to and b.ends_at > p_from
    and (p_crew is null or (s.crew_id is null and s.user_id is null) or s.crew_id = p_crew or s.user_id in (select user_id from people))
  union all
  -- A time asked for online that the office hasn't answered: held, so nobody else is offered it.
  select r.asked_starts_at, r.asked_ends_at
  from public.requests r
  left join public.intake_forms f on f.id = r.intake_form_id
  where r.company_id = p_company and r.status = 'new' and r.asked_starts_at is not null
    and r.id is distinct from p_except_request
    and r.asked_starts_at < p_to and r.asked_ends_at > p_from
    and (p_crew is null or f.crew_id is null or f.crew_id = p_crew)
  union all
  -- A time held while its client pays the deposit, until the hold runs out.
  select h.starts_at, h.ends_at
  from public.form_bookings h
  left join public.intake_forms f on f.id = h.intake_form_id
  where h.company_id = p_company and h.status = 'held' and h.hold_until > now()
    and h.starts_at < p_to and h.ends_at > p_from
    and (p_crew is null or f.crew_id is null or f.crew_id = p_crew)
$$;

-- As in 20261113000700_online_booking_books.sql, plus the form's held bookings (on the day they
-- hold) and its booked jobs (on the day their first visit is now; a cancelled one gives its place back).
create or replace function public.booking_day_counts(p_company uuid, p_form uuid, p_from date, p_to date)
returns table (day date, booked integer)
language sql stable security definer set search_path = '' as $$
  with tz as (select coalesce(timezone, 'UTC') as name from public.companies where id = p_company)
  select d.day, count(distinct d.request_id)::integer
  from (
    select v.scheduled_on as day, r.id as request_id
    from public.requests r
    join public.visits v on v.request_id = r.id
    where r.company_id = p_company and r.intake_form_id = p_form and r.asked_starts_at is not null
      and v.kind = 'assessment' and v.status <> 'cancelled' and v.scheduled_on between p_from and p_to
    union all
    select (r.asked_starts_at at time zone tz.name)::date, r.id
    from public.requests r cross join tz
    where r.company_id = p_company and r.intake_form_id = p_form and r.status = 'new' and r.asked_starts_at is not null
      and not exists (select 1 from public.visits v where v.request_id = r.id and v.kind = 'assessment')
      and (r.asked_starts_at at time zone tz.name)::date between p_from and p_to
    union all
    select (h.starts_at at time zone tz.name)::date, h.id
    from public.form_bookings h cross join tz
    where h.company_id = p_company and h.intake_form_id = p_form and h.status = 'held' and h.hold_until > now()
      and (h.starts_at at time zone tz.name)::date between p_from and p_to
    union all
    select v.scheduled_on, h.id
    from public.form_bookings h
    join public.visits v on v.id = h.visit_id
    where h.company_id = p_company and h.intake_form_id = p_form and h.status = 'booked'
      and v.status <> 'cancelled' and v.scheduled_on between p_from and p_to
  ) d
  group by d.day
$$;

-- ---------------------------------------------------------------------------------------------
-- Holding a time
-- ---------------------------------------------------------------------------------------------

-- A client books a priced time on a form: the time checked again, one booking at a time for the
-- person and for the company's day (the same locks as public.book_form_time, so the two never
-- give one opening twice), and held for p_hold_minutes. The API prices it (p_booking: title,
-- notes, lines, every_weeks, subtotal, tax_rate, tax, total, per_visit, deposit, currency) from the
-- price list as it is now; here it's kept as the client saw it. With no deposit the API confirms it
-- at once; with one, it's held until the payment (or the hold running out).
--
--   CBONE  with nothing to pay, they already have a booking coming up from this form
--   CBTKN  the time has been taken, or is no longer one the form offers
--   CBFUL  the day has the form's most bookings now
create function public.hold_form_booking(
  p_company uuid, p_form uuid, p_name text, p_email text, p_phone text, p_address jsonb, p_answers jsonb,
  p_starts_at timestamptz, p_booking jsonb, p_hold_minutes integer, p_promo text default null, p_web_visit jsonb default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  f public.intake_forms;
  v_tz text;
  v_today date;
  v_day date;
  v_lead integer;
  v_ends timestamptz;
  v_email text := (select k from private.email_key(p_email) k where k ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(k) <= 254);
  v_phone text := private.phone_e164(p_phone);
  v_total numeric := round(coalesce((p_booking ->> 'total')::numeric, -1), 2);
  v_deposit numeric := round(coalesce((p_booking ->> 'deposit')::numeric, 0), 2);
  v_client uuid;
  v_count integer;
  v_id uuid;
  v_until timestamptz := now() + make_interval(mins => least(greatest(coalesce(p_hold_minutes, 0), 1), 120));
begin
  select * into f from public.intake_forms where company_id = p_company and id = p_form and active and pick_time and offers_services;
  if not found then
    raise exception 'This form doesn''t take bookings.' using errcode = 'P0002';
  end if;
  if p_starts_at is null then
    raise exception 'Pick a time.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_booking -> 'lines') is distinct from 'array' or jsonb_array_length(p_booking -> 'lines') = 0 or v_total < 0 or v_deposit < 0 or v_deposit > v_total then
    raise exception 'Pick what you''d like done.' using errcode = '22023';
  end if;
  select coalesce(timezone, 'UTC') into v_tz from public.companies where id = p_company;
  -- As core's bookingLength and bookingLeadDays read the form.
  v_ends := p_starts_at + make_interval(mins => case when f.slot_minutes > 0 then least(greatest(f.slot_minutes, 15), 480) else 60 end);
  v_lead := least(greatest(coalesce(f.lead_time_days, 0), 0), 30);
  v_day := (p_starts_at at time zone v_tz)::date;
  v_today := (now() at time zone v_tz)::date;
  if p_starts_at <= now() or v_day < v_today + v_lead or v_day > v_today + v_lead + 59 then
    raise exception 'That time isn''t offered anymore.' using errcode = 'CBTKN';
  end if;

  -- One at a time, as public.book_form_time: the person (by email, then phone), then the day.
  if v_email is not null then
    perform pg_advisory_xact_lock(hashtextextended('online-booking-email:' || p_company::text || ':' || v_email, 0));
  end if;
  if v_phone is not null then
    perform pg_advisory_xact_lock(hashtextextended('online-booking-phone:' || p_company::text || ':' || v_phone, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('online-booking-day:' || p_company::text || ':' || v_day::text, 0));

  -- Nothing to pay: one booking coming up at a time a person, so nobody can fill the schedule in
  -- someone else's name. Someone paying a deposit can book again.
  if v_deposit = 0 then
    select c.id into v_client from public.clients c
     where c.company_id = p_company
       and ((v_email is not null and private.email_key(c.email) = v_email) or (v_phone is not null and private.phone_e164(c.phone) = v_phone))
     order by (v_email is not null and private.email_key(c.email) = v_email) desc, c.status = 'archived', c.created_at
     limit 1;
    if (v_client is not null and exists (select 1 from private.upcoming_booking(p_company, p_form, v_client)))
       or exists (
         select 1 from public.form_bookings h
          where h.company_id = p_company and h.intake_form_id = p_form and h.starts_at > now()
            and (h.status = 'booked' or (h.status = 'held' and h.hold_until > now()))
            and ((v_email is not null and private.email_key(h.email) = v_email) or (v_phone is not null and private.phone_e164(h.phone) = v_phone))
       ) then
      raise exception 'You already have a booking from this form.' using errcode = 'CBONE';
    end if;
  end if;
  if exists (
    select 1 from public.booking_busy_times(p_company, f.crew_id, p_starts_at, v_ends) b
    where b.starts_at < v_ends and b.ends_at > p_starts_at
  ) then
    raise exception 'That time was just taken.' using errcode = 'CBTKN';
  end if;
  if f.max_per_day > 0 then
    select coalesce(sum(c.booked), 0) into v_count from public.booking_day_counts(p_company, p_form, v_day, v_day) c;
    if v_count >= f.max_per_day then
      raise exception 'That day is full now.' using errcode = 'CBFUL';
    end if;
  end if;

  insert into public.form_bookings (
    company_id, intake_form_id, status, hold_until, starts_at, ends_at, makes, title, name, email, phone, address, answers, notes, promo_code, web_visit,
    lines, every_weeks, subtotal, tax_rate, tax, total, per_visit, deposit, currency
  ) values (
    p_company, f.id, 'held', v_until, p_starts_at, v_ends, case when f.requires_approval then 'request' else 'job' end,
    left(coalesce(nullif(btrim(p_booking ->> 'title'), ''), f.name), 200),
    left(btrim(p_name), 200), nullif(left(btrim(p_email), 254), ''), nullif(left(btrim(p_phone), 30), ''),
    coalesce(p_address, '{}'), coalesce(p_answers, '{}'), nullif(left(p_booking ->> 'notes', 4000), ''), p_promo, p_web_visit,
    p_booking -> 'lines', nullif((p_booking ->> 'every_weeks')::smallint, 0),
    round(coalesce((p_booking ->> 'subtotal')::numeric, 0), 2), greatest(coalesce((p_booking ->> 'tax_rate')::numeric, 0), 0),
    round(coalesce((p_booking ->> 'tax')::numeric, 0), 2), v_total, round((p_booking ->> 'per_visit')::numeric, 2), v_deposit,
    nullif(upper(p_booking ->> 'currency'), '')
  )
  returning id into v_id;

  return jsonb_build_object('booking_id', v_id, 'starts_at', p_starts_at, 'ends_at', v_ends, 'hold_until', v_until,
    'makes', case when f.requires_approval then 'request' else 'job' end);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Booking it
-- ---------------------------------------------------------------------------------------------

-- The job a booking makes: its lines from what was booked, a recurring job billed per visit at the
-- same time every few weeks when an item repeats (its later visits are made by the API, as any
-- recurring job's are), and its first visit at the time picked, for the form's crew. One-time items
-- booked with a repeating one are extra work on the first visit. The deposit invoice (if any) is
-- the job's from now on. Returns the job and its first visit.
create function private.form_booking_job(p_booking uuid, out made_job uuid, out made_visit uuid)
language plpgsql security definer set search_path = '' as $$
declare
  b public.form_bookings;
  v_tz text;
  v_crew uuid;
  v_minutes integer;
  v_local timestamp;
  v_repeats boolean;
  v_rule text;
begin
  select * into b from public.form_bookings where id = p_booking;
  select coalesce(timezone, 'UTC') into v_tz from public.companies where id = b.company_id;
  select f.crew_id into v_crew from public.intake_forms f where f.id = b.intake_form_id;
  v_minutes := greatest(round(extract(epoch from b.ends_at - b.starts_at) / 60)::integer, 1);
  v_local := b.starts_at at time zone v_tz;
  v_repeats := b.every_weeks is not null;
  v_rule := case when v_repeats then format('FREQ=WEEKLY;INTERVAL=%s;BYDAY=%s', b.every_weeks, (array['SU','MO','TU','WE','TH','FR','SA'])[extract(dow from v_local)::integer + 1]) end;

  insert into public.jobs (company_id, client_id, property_id, title, kind, recurrence_rule, starts_on, visit_start_time, visit_duration_min,
                           visit_time_fixed, default_crew_id, pricing, invoice_schedule, instructions, created_by)
  values (b.company_id, b.client_id, b.property_id, b.title, case when v_repeats then 'recurring' else 'one_off' end, v_rule, v_local::date,
          case when v_repeats then v_local::time end, v_minutes, true, v_crew,
          case when v_repeats then 'per_visit' end, case when v_repeats then 'after_visit' end, b.notes, null)
  returning id into made_job;

  -- The job's price: everything booked, or for a repeating job what repeats (and what goes on every job).
  insert into public.job_line_items (company_id, job_id, service_id, name, description, quantity, unit, unit_price, unit_cost, taxable, sort)
  select b.company_id, made_job, s.id, left(l.value ->> 'name', 200), nullif(l.value ->> 'description', ''), 1, coalesce(nullif(l.value ->> 'unit', ''), 'ea'),
         round((l.value ->> 'unit_price')::numeric, 2), s.unit_cost, coalesce((l.value ->> 'taxable')::boolean, true), l.ordinality::integer
    from jsonb_array_elements(b.lines) with ordinality l
    left join public.services s on s.company_id = b.company_id and s.id = (l.value ->> 'service_id')::uuid
   where not v_repeats or (l.value ->> 'every_weeks') is not null or coalesce((l.value ->> 'every_job')::boolean, false);

  insert into public.visits (company_id, job_id, property_id, kind, title, starts_at, ends_at, status, crew_id, time_fixed, recurrence_key)
  values (b.company_id, made_job, b.property_id, 'job', b.title, b.starts_at, b.ends_at, 'scheduled', v_crew, true,
          case when v_repeats then v_local::date::text end)
  returning id into made_visit;

  if v_repeats then
    insert into public.visit_extras (company_id, job_id, visit_id, service_id, name, description, quantity, unit, unit_price, unit_cost, taxable)
    select b.company_id, made_job, made_visit, s.id, left(l.value ->> 'name', 200), nullif(l.value ->> 'description', ''), 1, coalesce(nullif(l.value ->> 'unit', ''), 'ea'),
           round((l.value ->> 'unit_price')::numeric, 2), s.unit_cost, coalesce((l.value ->> 'taxable')::boolean, true)
      from jsonb_array_elements(b.lines) l
      left join public.services s on s.company_id = b.company_id and s.id = (l.value ->> 'service_id')::uuid
     where (l.value ->> 'every_weeks') is null and not coalesce((l.value ->> 'every_job')::boolean, false);
  end if;

  if b.deposit_invoice_id is not null then
    update public.invoices set job_id = made_job where id = b.deposit_invoice_id and job_id is null;
  end if;
  update public.form_bookings set job_id = made_job, visit_id = made_visit where id = b.id;
end $$;

-- What was booked, in words for the office on its request.
create function private.form_booking_details(b public.form_bookings) returns text
language sql stable set search_path = '' as $$
  select concat_ws(E'\n',
    'Booked online: ' || coalesce(string_agg(l.value ->> 'name' || ' (' || private.money_in((l.value ->> 'unit_price')::numeric, b.currency)
      || case when l.value ->> 'every_weeks' = '1' then ' a visit, every week'
              when (l.value ->> 'every_weeks') is not null then ' a visit, every ' || (l.value ->> 'every_weeks') || ' weeks' else '' end || ')', ', '), b.title) || '.',
    'Total ' || private.money_in(b.total, b.currency) || case when b.per_visit is not null then ' for the first visit, then ' || private.money_in(b.per_visit, b.currency) || ' a visit' else '' end
      || case when b.tax > 0 then ', tax included' else '' end || '.',
    case when b.deposit > 0 then 'Deposit paid online: ' || private.money_in(b.deposit, b.currency) || '.' end)
  from jsonb_array_elements(b.lines) l
$$;

-- A booking held (or with nothing to pay) is booked: the client and property, the request, the job
-- and its first visit (or, with "Needs our OK", the request holding the time), and the deposit
-- invoice with the payment on it. p_payment: {amount, fee, method, ref, received_at}, what Stripe
-- took; null with nothing to pay. All of it or none, once: called again (the webhook and the page
-- the client comes back to both call it) it answers what it made. A payment that came in after its
-- hold ran out is booked all the same: the money has been taken.
--
--   CBGON   the hold ran out (or was let go) and nothing was paid
--   CBPAY   a deposit is owed and no payment came with it
create function public.confirm_form_booking(p_booking uuid, p_payment jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.form_bookings;
  v_found jsonb;
  v_request public.requests;
  v_job uuid;
  v_visit uuid;
  v_invoice uuid;
  v_today date;
  v_terms integer;
  v_new boolean := false;
begin
  select * into b from public.form_bookings where id = p_booking for update;
  if not found then
    raise exception 'Booking not found.' using errcode = 'P0002';
  end if;
  if b.status <> 'booked' then
    if b.deposit > 0 and p_payment is null then
      raise exception 'The deposit hasn''t been paid.' using errcode = 'CBPAY';
    end if;
    if p_payment is null and (b.status = 'released' or b.hold_until <= now()) then
      raise exception 'This booking ran out before it was confirmed.' using errcode = 'CBGON';
    end if;
    v_new := true;
    v_found := public.booking_form_client(b.company_id, b.name, b.email, b.phone, b.address);
    update public.form_bookings set client_id = (v_found ->> 'client_id')::uuid, property_id = (v_found ->> 'property_id')::uuid where id = b.id
      returning * into b;

    -- A client already here keeps their details; what was typed goes on the request for the office.
    insert into public.requests (company_id, client_id, property_id, intake_form_id, source, title, details, answers, promo_code, created_by, web_visit,
                                 asked_starts_at, asked_ends_at)
    values (
      b.company_id, b.client_id, b.property_id, b.intake_form_id, 'web_form', b.title, private.form_booking_details(b),
      case when (v_found ->> 'matched')::boolean
           then jsonb_strip_nulls(jsonb_build_object('name', b.name, 'email', b.email, 'phone', b.phone)) else '{}'::jsonb end || b.answers,
      b.promo_code, null, b.web_visit,
      case when b.makes = 'request' then b.starts_at end, case when b.makes = 'request' then b.ends_at end
    )
    returning * into v_request;
    update public.form_bookings set request_id = v_request.id where id = b.id;
    insert into public.plan_files (company_id, request_id, title, path, file_name, content_type, size_bytes, crew_visible, created_by)
    select b.company_id, v_request.id, left(f.value ->> 'title', 200), f.value ->> 'path', left(f.value ->> 'file_name', 255), left(f.value ->> 'content_type', 150),
           (f.value ->> 'size_bytes')::bigint, true, null
      from jsonb_array_elements(b.files) f
     where f.value ->> 'path' ~ ('^' || b.company_id::text || '/plans/[0-9a-f-]{36}\.[a-z0-9]{1,8}$')
    on conflict (path) do nothing;

    if b.deposit > 0 then
      select (now() at time zone coalesce(c.timezone, 'UTC'))::date,
             coalesce((select cl.payment_terms_days from public.clients cl where cl.id = b.client_id), (c.settings ->> 'payment_terms_days')::integer, 30)
        into v_today, v_terms
        from public.companies c where c.id = b.company_id;
      -- As an approved quote's deposit (public.hub_deposit_invoice): sent, untaxed, one line.
      insert into public.invoices (company_id, client_id, kind, subject, issued_on, due_on, tax_rate)
      values (b.company_id, b.client_id, 'deposit', left('Deposit: ' || b.title, 200), v_today, v_today + v_terms, 0)
      returning id into v_invoice;
      insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit, unit_price, taxable, sort)
      values (b.company_id, v_invoice, left('Deposit for ' || b.title, 200), 1, 'ea', b.deposit, false, 0);
      update public.invoices set status = 'sent' where id = v_invoice;
      update public.form_bookings set deposit_invoice_id = v_invoice where id = b.id;
      begin
        insert into public.payments (company_id, invoice_id, client_id, amount, fee_amount, method, processor, processor_ref, received_at, recorded_by, notes)
        values (b.company_id, v_invoice, b.client_id, round((p_payment ->> 'amount')::numeric, 2), round(coalesce((p_payment ->> 'fee')::numeric, 0), 2),
                case when p_payment ->> 'method' in ('card', 'ach') then p_payment ->> 'method' else 'card' end, 'stripe',
                p_payment ->> 'ref', coalesce((p_payment ->> 'received_at')::timestamptz, now()), null, 'Deposit paid when booking online');
      exception when unique_violation then
        null; -- Recorded already (Stripe's event came twice).
      end;
      -- Paid as it was made: an "invoice sent" message would ask for money already paid.
      update public.automation_runs r set status = 'cancelled', finished_at = now(), error = 'Paid online as it was booked.'
        from public.automation_rules ru
       where ru.id = r.rule_id and r.company_id = b.company_id and r.subject_type = 'invoice' and r.subject_id = v_invoice
         and r.status = 'pending' and ru.trigger = 'invoice.sent';
    end if;

    if b.makes = 'job' then
      select j.made_job, j.made_visit into v_job, v_visit from private.form_booking_job(b.id) j;
      update public.requests set status = 'converted' where id = v_request.id;
    end if;
    update public.form_bookings
       set status = 'booked', hold_until = null, booked_at = now(),
           paid_at = case when p_payment is not null then coalesce((p_payment ->> 'received_at')::timestamptz, now()) end
     where id = b.id;
  end if;

  select * into b from public.form_bookings where id = p_booking;
  return jsonb_build_object(
    'booking_id', b.id, 'new', v_new, 'makes', b.makes, 'client_id', b.client_id, 'property_id', b.property_id,
    'matched', coalesce((v_found ->> 'matched')::boolean, true), 'new_property', coalesce((v_found ->> 'new_property')::boolean, false),
    'request_id', b.request_id, 'number', (select r.number from public.requests r where r.id = b.request_id),
    'job_id', b.job_id, 'visit_id', b.visit_id, 'invoice_id', b.deposit_invoice_id,
    'starts_at', b.starts_at, 'ends_at', b.ends_at, 'booked', b.visit_id is not null, 'every_weeks', b.every_weeks, 'deposit', b.deposit
  );
end $$;

-- The office books a request a priced booking made ("Needs our OK" on): the job and its first visit
-- at the time asked for, the deposit invoice moved onto the job, and the request converted. The API
-- checks the person may first. Returns the job and the visit.
create function public.book_form_booking_request(p_booking uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  b public.form_bookings;
  v_job uuid;
  v_visit uuid;
begin
  select * into b from public.form_bookings where id = p_booking for update;
  if not found or b.status <> 'booked' or b.makes <> 'request' then
    raise exception 'Booking not found.' using errcode = 'P0002';
  end if;
  if b.job_id is not null then
    return jsonb_build_object('job_id', b.job_id, 'visit_id', b.visit_id, 'new', false);
  end if;
  if not exists (select 1 from public.requests r where r.id = b.request_id and r.status = 'new') then
    raise exception 'This request has been scheduled or closed since. Refresh the page.' using errcode = '55000';
  end if;
  select j.made_job, j.made_visit into v_job, v_visit from private.form_booking_job(b.id) j;
  update public.requests set status = 'converted' where id = b.request_id;
  return jsonb_build_object('job_id', v_job, 'visit_id', v_visit, 'new', true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- The deposit comes off a recurring job's first invoice
-- ---------------------------------------------------------------------------------------------

-- A one-off job's final invoice takes its deposits off (public.create_invoice_for_job). A recurring
-- job's visits are invoiced as they're done, and none of those invoices is its last, so a booking's
-- deposit is taken off the first invoice its visits go on: one untaxed line, as a final invoice's
-- is. Once, while an invoice that took it off stands (whichever took it off: a price invoice for the
-- whole job does too); voided, the next one its visits go on takes it off again.
create function private.form_booking_credit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  b public.form_bookings;
  d public.invoices;
begin
  if new.job_id is null or new.kind <> 'job' then
    return null;
  end if;
  select * into b from public.form_bookings h where h.job_id = new.job_id and h.deposit_invoice_id is not null for update;
  if not found or not exists (select 1 from public.jobs j where j.id = new.job_id and j.kind = 'recurring')
     or not exists (select 1 from public.invoices i where i.id = new.invoice_id and i.status = 'draft') then
    return null;
  end if;
  select * into d from public.invoices where id = b.deposit_invoice_id;
  if d.status = 'void' or d.subtotal <= 0 or exists (
    select 1 from public.invoice_line_items l join public.invoices i on i.id = l.invoice_id
     where i.job_id = new.job_id and i.status <> 'void' and i.id <> d.id and l.name = 'Less deposit (invoice #' || d.number || ')'
  ) then
    return null;
  end if;
  insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit, unit_price, taxable, sort)
  values (new.company_id, new.invoice_id, 'Less deposit (invoice #' || d.number || ')', 1, 'ea', -d.subtotal, false, 2000000000);
  update public.form_bookings set credited_invoice_id = new.invoice_id where id = b.id;
  update public.invoices set updated_at = now() where id = new.invoice_id;
  return null;
end $$;
create trigger form_booking_credit after update of invoice_id on public.visits
  for each row when (new.invoice_id is distinct from old.invoice_id and new.invoice_id is not null)
  execute function private.form_booking_credit();

-- ---------------------------------------------------------------------------------------------
-- Holds nobody paid
-- ---------------------------------------------------------------------------------------------

-- Hourly (tasks.ts): a hold that ran out (or was let go) a day ago without being paid is forgotten,
-- and what was typed on the form with it. Returns how many.
create function public.forget_lapsed_form_bookings() returns integer
language sql security definer set search_path = '' as $$
  with gone as (
    delete from public.form_bookings
     where status in ('held', 'released') and coalesce(hold_until, created_at) < now() - interval '1 day'
    returning 1
  )
  select count(*)::integer from gone
$$;

revoke all on function private.form_booking_job(uuid), private.form_booking_details(public.form_bookings), private.form_booking_credit() from public;
revoke execute on function public.hold_form_booking(uuid, uuid, text, text, text, jsonb, jsonb, timestamptz, jsonb, integer, text, jsonb),
  public.confirm_form_booking(uuid, jsonb), public.book_form_booking_request(uuid), public.forget_lapsed_form_bookings() from public, anon, authenticated;
grant execute on function public.hold_form_booking(uuid, uuid, text, text, text, jsonb, jsonb, timestamptz, jsonb, integer, text, jsonb),
  public.confirm_form_booking(uuid, jsonb), public.book_form_booking_request(uuid), public.forget_lapsed_form_bookings() to service_role;

-- The new policy looks the person's companies up once per query, as every other policy does.
select private.fold_member_checks();

notify pgrst, 'reload schema';
