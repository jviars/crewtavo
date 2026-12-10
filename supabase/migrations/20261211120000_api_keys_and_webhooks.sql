-- API keys and webhooks (Settings → API and webhooks, for owners and admins): a business's own keys
-- for its own tools (Zapier, Make, n8n, a script) to read and add records through /api/v1
-- (apps/api/src/routes/apiV1.ts), and the addresses it wants told when something happens there.
-- Crewtavo holds no sign-in of anyone else's: the business makes each key and each address itself.
--
-- Everything here goes through the server (apps/api/src/routes/apiSettings.ts), which checks the
-- person is an owner or admin, keeps the key's hash and the endpoint's sealed secret to itself, and
-- acts for a key with the server's own key, scoped to the key's company: no one signed in reads these
-- tables, and only the server's key runs the functions.

-- Who may change what through a key: read only, chosen areas (the AI assistant areas the API has),
-- or everything the API offers. packages/core/src/api.ts has the same lists.
create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  -- The start of the key, to tell keys apart (ctk_ and 6 more): never enough to use it.
  prefix text not null check (char_length(prefix) between 4 and 16),
  -- SHA-256 of the whole key, as hex. The key itself is shown once and kept nowhere.
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  level text not null default 'read' check (level in ('read', 'areas', 'full')),
  areas text[] not null default '{}' check (areas <@ array['clients', 'records', 'quotes', 'jobs', 'schedule', 'invoices']::text[]),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users (id) on delete set null
);
create index api_keys_company_idx on public.api_keys (company_id, created_at desc);
alter table public.api_keys enable row level security;
revoke all on public.api_keys from anon, authenticated;

-- An address the business wants told about chosen events, signed with its own secret.
create table public.webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  url text not null check (char_length(url) between 10 and 2000 and url ~* '^https?://[^\s]+$'),
  description text check (char_length(description) <= 200),
  events text[] not null check (
    cardinality(events) between 1 and 20
    and events <@ array['client.created', 'request.created', 'quote.sent', 'quote.approved', 'job.created', 'visit.completed',
                        'invoice.sent', 'invoice.paid', 'payment.received', 'payment.refunded']::text[]
  ),
  -- Sealed with the server's key (apps/api/src/lib/crypto.ts encryptJson): the server signs each delivery with it.
  secret text not null check (secret like 'v1.%'),
  enabled boolean not null default true,
  disabled_at timestamptz,
  -- Why it went off by itself: 'failing' (every try failed for a day) or 'gone' (it answered 410).
  -- Null when someone turned it off, or it's on.
  disabled_reason text check (disabled_reason in ('failing', 'gone')),
  failing_since timestamptz,
  consecutive_failures integer not null default 0,
  last_success_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index webhook_endpoints_company_idx on public.webhook_endpoints (company_id) where enabled;
alter table public.webhook_endpoints enable row level security;
revoke all on public.webhook_endpoints from anon, authenticated;

-- Something that happened, once for all the endpoints that want it. `data` is the record as the API
-- shows it, made at the first try (the server's job, apps/api/src/services/webhooks.ts) and then sent
-- the same with every try and resend.
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  type text not null check (char_length(type) <= 40),
  object_type text not null check (object_type in ('client', 'request', 'quote', 'job', 'visit', 'invoice', 'payment', 'test')),
  object_id uuid,
  data jsonb,
  created_at timestamptz not null default now()
);
create index webhook_events_company_idx on public.webhook_events (company_id, created_at);
alter table public.webhook_events enable row level security;
revoke all on public.webhook_events from anon, authenticated;

-- One event for one endpoint: the queue the "webhooks" task drains every minute (apps/api/src/tasks.ts),
-- claimed as the outbox is, and the delivery log Settings shows.
create table public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  endpoint_id uuid not null references public.webhook_endpoints (id) on delete cascade,
  event_id uuid not null references public.webhook_events (id) on delete cascade,
  -- Sent once, now, by a person (Send test event, Resend): never tried again, and never counted
  -- toward turning the endpoint off.
  manual boolean not null default false,
  status text not null default 'pending' check (status in ('pending', 'delivered', 'failed')),
  attempts integer not null default 0,
  run_after timestamptz not null default now(),
  locked_until timestamptz,
  last_attempt_at timestamptz,
  delivered_at timestamptz,
  response_status integer,
  response_body text check (char_length(response_body) <= 1000),
  error text check (char_length(error) <= 500),
  duration_ms integer,
  created_at timestamptz not null default now()
);
create index webhook_deliveries_due_idx on public.webhook_deliveries (run_after) where status = 'pending';
create index webhook_deliveries_endpoint_idx on public.webhook_deliveries (endpoint_id, created_at desc);
create index webhook_deliveries_event_idx on public.webhook_deliveries (event_id);
alter table public.webhook_deliveries enable row level security;
revoke all on public.webhook_deliveries from anon, authenticated;

-- A request can come in through the API too.
alter table public.requests drop constraint requests_source_check;
alter table public.requests add constraint requests_source_check
  check (source = any (array['manual', 'phone', 'web_form', 'hub', 'email', 'assistant', 'referral', 'api']::text[]));

-- ---------------------------------------------------------------------------------------------
-- Events
-- ---------------------------------------------------------------------------------------------

-- Queues one event for every endpoint of the company that's on and wants it. Nothing at all for a
-- company without one, which is nearly every company, nearly all the time.
create function private.webhook_event(p_company uuid, p_type text, p_object text, p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_event uuid;
begin
  if not exists (select 1 from public.webhook_endpoints e where e.company_id = p_company and e.enabled and p_type = any (e.events)) then
    return;
  end if;
  insert into public.webhook_events (company_id, type, object_type, object_id)
  values (p_company, p_type, p_object, p_id)
  returning id into v_event;
  insert into public.webhook_deliveries (company_id, endpoint_id, event_id)
  select p_company, e.id, v_event
  from public.webhook_endpoints e
  where e.company_id = p_company and e.enabled and p_type = any (e.events);
end $$;
revoke execute on function private.webhook_event(uuid, text, text, uuid) from public, anon, authenticated;

-- What happened to a row, as an event: a client, request, job or payment added; a quote sent or
-- approved (or made into a job without an approval first); a visit finished; an invoice that left
-- draft, or was paid in full. A status a trigger sets (an invoice paid by a payment) counts too.
create function private.webhook_on_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old text := case when tg_op = 'UPDATE' then to_jsonb(old) ->> 'status' end;
begin
  -- Nearly every company has no endpoint: out before anything else.
  if not exists (select 1 from public.webhook_endpoints e where e.company_id = new.company_id and e.enabled) then
    return null;
  end if;
  if tg_table_name = 'clients' then
    perform private.webhook_event(new.company_id, 'client.created', 'client', new.id);
  elsif tg_table_name = 'requests' then
    perform private.webhook_event(new.company_id, 'request.created', 'request', new.id);
  elsif tg_table_name = 'jobs' then
    perform private.webhook_event(new.company_id, 'job.created', 'job', new.id);
  elsif tg_table_name = 'payments' then
    if (to_jsonb(new) ->> 'amount')::numeric > 0 then
      perform private.webhook_event(new.company_id, 'payment.received', 'payment', new.id);
    elsif (to_jsonb(new) ->> 'amount')::numeric < 0 then
      perform private.webhook_event(new.company_id, 'payment.refunded', 'payment', new.id);
    end if;
  elsif tg_table_name = 'quotes' then
    if (to_jsonb(new) ->> 'is_template')::boolean then
      return null;
    end if;
    if new.status = 'sent' and v_old is distinct from 'sent' then
      perform private.webhook_event(new.company_id, 'quote.sent', 'quote', new.id);
    end if;
    if new.status in ('approved', 'converted') and (v_old is null or v_old not in ('approved', 'converted')) then
      perform private.webhook_event(new.company_id, 'quote.approved', 'quote', new.id);
    end if;
  elsif tg_table_name = 'visits' then
    if new.status = 'completed' and v_old is distinct from 'completed' then
      perform private.webhook_event(new.company_id, 'visit.completed', 'visit', new.id);
    end if;
  elsif tg_table_name = 'invoices' then
    if new.status not in ('draft', 'void') and (tg_op = 'INSERT' or v_old = 'draft') then
      perform private.webhook_event(new.company_id, 'invoice.sent', 'invoice', new.id);
    end if;
    if new.status = 'paid' and v_old is distinct from 'paid' then
      perform private.webhook_event(new.company_id, 'invoice.paid', 'invoice', new.id);
    end if;
  end if;
  return null;
end $$;
revoke execute on function private.webhook_on_change() from public, anon, authenticated;

create trigger webhook_events after insert on public.clients for each row execute function private.webhook_on_change();
create trigger webhook_events after insert on public.requests for each row execute function private.webhook_on_change();
create trigger webhook_events after insert on public.jobs for each row execute function private.webhook_on_change();
create trigger webhook_events after insert on public.payments for each row execute function private.webhook_on_change();
-- Every update, not just those that name status: a status a before trigger sets (an invoice paid by
-- a payment, which only touches it) isn't in the statement's own list of columns.
create trigger webhook_events after insert on public.quotes for each row execute function private.webhook_on_change();
create trigger webhook_events_status after update on public.quotes for each row
  when (old.status is distinct from new.status) execute function private.webhook_on_change();
create trigger webhook_events after insert on public.visits for each row execute function private.webhook_on_change();
create trigger webhook_events_status after update on public.visits for each row
  when (old.status is distinct from new.status) execute function private.webhook_on_change();
create trigger webhook_events after insert on public.invoices for each row execute function private.webhook_on_change();
create trigger webhook_events_status after update on public.invoices for each row
  when (old.status is distinct from new.status) execute function private.webhook_on_change();

-- ---------------------------------------------------------------------------------------------
-- Delivering (the server's key only)
-- ---------------------------------------------------------------------------------------------

-- How long after a failed try the next one is: 1 minute, then 4, 16, 64 minutes, about 4 hours, then
-- 12 hours, so the eight tries of one event span about 30 hours.
create function private.webhook_backoff(p_attempts integer) returns interval
language sql immutable set search_path = '' as $$
  select least(interval '1 minute' * power(4, greatest(p_attempts, 1) - 1), interval '12 hours')
$$;

-- A batch of deliveries whose time has come, for endpoints that are on: at most five for each
-- endpoint at a time, so one slow or broken address doesn't hold up the others. SKIP LOCKED lets two
-- runs overlap; each claim counts as a try. `p_company` narrows it to one business (just after the
-- API added something, so its events go now rather than at the next minute).
create function public.claim_webhook_deliveries(p_limit integer default 50, p_company uuid default null)
returns setof public.webhook_deliveries
language sql security definer set search_path = '' as $$
  with ranked as (
    select x.id, row_number() over (partition by x.endpoint_id order by x.run_after, x.created_at) as n
    from public.webhook_deliveries x
    join public.webhook_endpoints e on e.id = x.endpoint_id and e.enabled
    where x.status = 'pending' and not x.manual and x.run_after <= now()
      and (x.locked_until is null or x.locked_until < now())
      and (p_company is null or x.company_id = p_company)
  ), picked as (
    select d.id from public.webhook_deliveries d
    where d.id in (select id from ranked where n <= 5)
    order by d.run_after, d.created_at
    limit greatest(least(p_limit, 200), 1)
    for update of d skip locked
  )
  update public.webhook_deliveries d
  set locked_until = now() + interval '2 minutes', attempts = d.attempts + 1, last_attempt_at = now()
  from picked
  where d.id = picked.id
  returning d.*
$$;
revoke execute on function public.claim_webhook_deliveries(integer, uuid) from public, anon, authenticated;
grant execute on function public.claim_webhook_deliveries(integer, uuid) to service_role;

-- What one try got back: delivered (a 2xx), or tried again later with the backoff above, until the
-- eighth try, after which it's failed. An endpoint that has failed every try for a day (at least five
-- in a row) is turned off, and so is one that answers 410 Gone (it asked to be forgotten, as Zapier's
-- hooks do once their Zap is off); its waiting deliveries are dropped, and the owners and admins are
-- told. A delivery someone sent by hand (manual) is tried once and counts toward nothing, but
-- getting through still clears the endpoint's failures.
create function public.webhook_delivery_result(p_delivery uuid, p_ok boolean, p_status integer, p_body text, p_error text, p_ms integer)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d public.webhook_deliveries;
  e public.webhook_endpoints;
  v_reason text;
  v_host text;
begin
  select * into d from public.webhook_deliveries where id = p_delivery for update;
  if not found then
    return null;
  end if;
  if p_ok then
    update public.webhook_deliveries
       set status = 'delivered', delivered_at = now(), locked_until = null, response_status = p_status,
           response_body = left(p_body, 1000), error = null, duration_ms = p_ms
     where id = d.id;
    update public.webhook_endpoints
       set consecutive_failures = 0, failing_since = null, last_success_at = now()
     where id = d.endpoint_id;
    return jsonb_build_object('status', 'delivered', 'turned_off', false);
  end if;

  update public.webhook_deliveries
     set status = case when d.manual or d.attempts >= 8 then 'failed' else 'pending' end,
         run_after = now() + private.webhook_backoff(d.attempts),
         locked_until = null, response_status = p_status, response_body = left(p_body, 1000),
         error = left(p_error, 500), duration_ms = p_ms
   where id = d.id;
  if d.manual then
    return jsonb_build_object('status', 'failed', 'turned_off', false);
  end if;

  update public.webhook_endpoints
     set consecutive_failures = consecutive_failures + 1, failing_since = coalesce(failing_since, now())
   where id = d.endpoint_id
  returning * into e;
  v_reason := case
    when not e.enabled then null
    when p_status = 410 then 'gone'
    when e.consecutive_failures >= 5 and e.failing_since <= now() - interval '24 hours' then 'failing'
  end;
  if v_reason is null then
    return jsonb_build_object('status', case when d.attempts >= 8 then 'failed' else 'pending' end, 'turned_off', false);
  end if;

  update public.webhook_endpoints
     set enabled = false, disabled_at = now(), disabled_reason = v_reason, updated_at = now()
   where id = e.id;
  update public.webhook_deliveries
     set status = 'failed', locked_until = null,
         error = coalesce(error, 'Not sent: the endpoint was turned off.')
   where endpoint_id = e.id and status = 'pending';
  v_host := coalesce(substring(e.url from '^[a-zA-Z]+://([^/?#]+)'), e.url);
  insert into public.notifications (company_id, user_id, kind, title, body, link)
  select e.company_id, m.user_id, 'webhook', 'A webhook was turned off',
         case v_reason
           when 'gone' then format('%s said it no longer wants these events (410 Gone), so Crewtavo stopped sending to it. You can turn it back on in Settings → API and webhooks.', v_host)
           else format('Crewtavo couldn''t deliver to %s for a day, so it stopped sending to it. Check the address and what it answers, then turn it back on in Settings → API and webhooks.', v_host)
         end,
         '/settings?tab=api'
  from public.memberships m
  where m.company_id = e.company_id and m.active and m.role in ('owner', 'admin');
  return jsonb_build_object('status', 'failed', 'turned_off', true, 'reason', v_reason);
end $$;
revoke execute on function public.webhook_delivery_result(uuid, boolean, integer, text, text, integer) from public, anon, authenticated;
grant execute on function public.webhook_delivery_result(uuid, boolean, integer, text, text, integer) to service_role;

-- The log keeps 30 days.
create function public.tidy_webhook_log() returns integer
language sql security definer set search_path = '' as $$
  with gone as (
    delete from public.webhook_events ev
    where ev.created_at < now() - interval '30 days'
      and not exists (select 1 from public.webhook_deliveries d where d.event_id = ev.id and d.status = 'pending')
    returning 1
  )
  select count(*)::integer from gone
$$;
revoke execute on function public.tidy_webhook_log() from public, anon, authenticated;
grant execute on function public.tidy_webhook_log() to service_role;

-- ---------------------------------------------------------------------------------------------
-- Adding records through the API (the server's key only, for a key of p_company)
-- ---------------------------------------------------------------------------------------------
-- Each takes the request's JSON as the server checked its shape (apps/api/src/routes/apiV1.ts), checks
-- every id it names belongs to the company (and to the same client), and returns {id, created}. An
-- `id` the caller made (a UUID) makes a retry safe: one already there for the company is returned as
-- it is, with created false. These run without a person, so the database's checks that hold a person
-- to their role don't apply, and each makes the checks the app makes itself (a payment within the
-- balance, a sent invoice's lines left alone).

-- The id a caller gave, if a record of the company's has it already; an error when another company's does.
create function private.api_existing(p_table text, p_company uuid, p_body jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_company uuid;
begin
  if p_body ->> 'id' is null then
    return null;
  end if;
  v_id := (p_body ->> 'id')::uuid;
  execute format('select company_id from public.%I where id = $1', p_table) into v_company using v_id;
  if v_company is null then
    return null;
  end if;
  if v_company <> p_company then
    raise exception 'That id is taken. Send a new UUID, or none.' using errcode = '23505';
  end if;
  return v_id;
end $$;
revoke execute on function private.api_existing(text, uuid, jsonb) from public, anon, authenticated;

-- A client of the company, or an error naming what wasn't found.
create function private.api_client(p_company uuid, p_client uuid) returns public.clients
language plpgsql security definer set search_path = '' as $$
declare c public.clients;
begin
  select * into c from public.clients where id = p_client and company_id = p_company;
  if not found then
    raise exception 'No client with that client_id.' using errcode = 'P0002';
  end if;
  return c;
end $$;
revoke execute on function private.api_client(uuid, uuid) from public, anon, authenticated;

-- The property named, which must be that client's; when none is named, the client's only property,
-- or null when they have none or several.
create function private.api_property(p_company uuid, p_client uuid, p_property uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_only uuid;
begin
  if p_property is null then
    select case when count(*) = 1 then (array_agg(id))[1] end into v_only
    from public.properties where company_id = p_company and client_id = p_client;
    return v_only;
  end if;
  if not exists (select 1 from public.properties where id = p_property and company_id = p_company and client_id = p_client) then
    raise exception 'No property with that property_id for this client.' using errcode = 'P0002';
  end if;
  return p_property;
end $$;
revoke execute on function private.api_property(uuid, uuid, uuid) from public, anon, authenticated;

-- A line's text: trimmed, null when empty.
create function private.api_text(p jsonb, p_key text) returns text
language sql immutable set search_path = '' as $$
  select nullif(btrim(p ->> p_key), '')
$$;

create function public.api_create_client(p_company uuid, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := private.api_existing('clients', p_company, p_body);
  v_property jsonb := p_body -> 'property';
begin
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'created', false);
  end if;
  insert into public.clients (id, company_id, display_name, company_name, email, phone, notes, lead_source, tags, status)
  values (
    coalesce((p_body ->> 'id')::uuid, gen_random_uuid()), p_company, btrim(p_body ->> 'name'),
    private.api_text(p_body, 'company_name'), lower(private.api_text(p_body, 'email')), private.api_text(p_body, 'phone'),
    private.api_text(p_body, 'notes'), private.api_text(p_body, 'lead_source'),
    coalesce(array(select btrim(t) from jsonb_array_elements_text(coalesce(p_body -> 'tags', '[]')) t where btrim(t) <> ''), '{}'),
    coalesce(p_body ->> 'status', 'lead')
  )
  returning id into v_id;
  if jsonb_typeof(v_property) = 'object' and private.api_text(v_property, 'line1') is not null then
    insert into public.properties (company_id, client_id, line1, line2, city, region, postal_code)
    values (p_company, v_id, private.api_text(v_property, 'line1'), private.api_text(v_property, 'line2'),
            private.api_text(v_property, 'city'), private.api_text(v_property, 'region'), private.api_text(v_property, 'postal_code'));
  end if;
  return jsonb_build_object('id', v_id, 'created', true);
end $$;

-- A request for a client of the company (client_id), or for a client it adds first (client).
create function public.api_create_request(p_company uuid, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := private.api_existing('requests', p_company, p_body);
  v_client uuid := (p_body ->> 'client_id')::uuid;
  v_property uuid;
begin
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'created', false);
  end if;
  if v_client is null and jsonb_typeof(p_body -> 'client') = 'object' then
    v_client := (public.api_create_client(p_company, (p_body -> 'client') - 'id') ->> 'id')::uuid;
    -- Its property, if it came with one, is where the work is.
    select id into v_property from public.properties where client_id = v_client order by created_at limit 1;
  elsif v_client is null then
    raise exception 'Give a client_id, or a client to add.' using errcode = '22023';
  else
    perform private.api_client(p_company, v_client);
    v_property := private.api_property(p_company, v_client, (p_body ->> 'property_id')::uuid);
  end if;
  insert into public.requests (id, company_id, client_id, property_id, title, details, source)
  values (coalesce((p_body ->> 'id')::uuid, gen_random_uuid()), p_company, v_client, v_property,
          btrim(p_body ->> 'title'), private.api_text(p_body, 'details'), 'api')
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'created', true);
end $$;

-- A draft quote for a client, with the company's sales tax and valid-for days, and its lines.
create function public.api_create_quote(p_company uuid, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := private.api_existing('quotes', p_company, p_body);
  c public.clients;
  v_settings jsonb;
  v_request uuid := (p_body ->> 'request_id')::uuid;
  v_property uuid;
begin
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'created', false);
  end if;
  c := private.api_client(p_company, (p_body ->> 'client_id')::uuid);
  if v_request is not null and not exists (select 1 from public.requests where id = v_request and company_id = p_company and client_id = c.id) then
    raise exception 'No request with that request_id for this client.' using errcode = 'P0002';
  end if;
  -- Where the work is: the property named, else the request's, else the client's only one.
  if p_body ->> 'property_id' is null and v_request is not null then
    select property_id into v_property from public.requests where id = v_request;
  end if;
  v_property := coalesce(v_property, private.api_property(p_company, c.id, (p_body ->> 'property_id')::uuid));
  select settings into v_settings from public.companies where id = p_company;
  insert into public.quotes (id, company_id, client_id, property_id, request_id, title, message, tax_rate, valid_until)
  values (
    coalesce((p_body ->> 'id')::uuid, gen_random_uuid()), p_company, c.id, v_property, v_request,
    btrim(p_body ->> 'title'), private.api_text(p_body, 'message'),
    coalesce((v_settings ->> 'default_tax_rate')::numeric, 0),
    coalesce((p_body ->> 'valid_until')::date, private.company_today(p_company) + coalesce((v_settings ->> 'quote_valid_days')::integer, 30))
  )
  returning id into v_id;
  insert into public.quote_line_items (company_id, quote_id, name, description, quantity, unit, unit_price, taxable, optional, selected, sort)
  select p_company, v_id, btrim(l ->> 'name'), private.api_text(l, 'description'),
         coalesce((l ->> 'quantity')::numeric, 1), coalesce(private.api_text(l, 'unit'), 'each'), (l ->> 'unit_price')::numeric,
         coalesce((l ->> 'taxable')::boolean, true), coalesce((l ->> 'optional')::boolean, false),
         not coalesce((l ->> 'optional')::boolean, false), n::integer - 1
  from jsonb_array_elements(coalesce(p_body -> 'line_items', '[]')) with ordinality as x (l, n);
  return jsonb_build_object('id', v_id, 'created', true);
end $$;

-- A one-off job for a client, at their only property when none is named; a lead becomes active.
create function public.api_create_job(p_company uuid, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := private.api_existing('jobs', p_company, p_body);
  c public.clients;
  v_property uuid;
begin
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'created', false);
  end if;
  c := private.api_client(p_company, (p_body ->> 'client_id')::uuid);
  v_property := private.api_property(p_company, c.id, (p_body ->> 'property_id')::uuid);
  insert into public.jobs (id, company_id, client_id, property_id, title, instructions, starts_on, po_number)
  values (coalesce((p_body ->> 'id')::uuid, gen_random_uuid()), p_company, c.id, v_property, btrim(p_body ->> 'title'),
          private.api_text(p_body, 'instructions'), (p_body ->> 'starts_on')::date, private.api_text(p_body, 'po_number'))
  returning id into v_id;
  insert into public.job_line_items (company_id, job_id, name, description, quantity, unit, unit_price, taxable, sort)
  select p_company, v_id, btrim(l ->> 'name'), private.api_text(l, 'description'),
         coalesce((l ->> 'quantity')::numeric, 1), coalesce(private.api_text(l, 'unit'), 'each'), (l ->> 'unit_price')::numeric,
         coalesce((l ->> 'taxable')::boolean, true), n::integer - 1
  from jsonb_array_elements(coalesce(p_body -> 'line_items', '[]')) with ordinality as x (l, n);
  if c.status = 'lead' then
    update public.clients set status = 'active' where id = c.id;
  end if;
  return jsonb_build_object('id', v_id, 'created', true);
end $$;

-- A visit for a job: on a day (anytime), or at a time for so many minutes, where the business is;
-- unscheduled (the waiting list) without a day.
create function public.api_create_visit(p_company uuid, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := private.api_existing('visits', p_company, p_body);
  j public.jobs;
  v_tz text;
  v_day date := (p_body ->> 'date')::date;
  v_time time := (p_body ->> 'start_time')::time;
  v_start timestamptz;
  v_crew uuid := (p_body ->> 'crew_id')::uuid;
begin
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'created', false);
  end if;
  select * into j from public.jobs where id = (p_body ->> 'job_id')::uuid and company_id = p_company;
  if not found then
    raise exception 'No job with that job_id.' using errcode = 'P0002';
  end if;
  if j.status in ('completed', 'archived') then
    raise exception 'That job is closed. Reopen it in Crewtavo before adding visits.' using errcode = '22023';
  end if;
  if v_crew is not null and not exists (select 1 from public.crews where id = v_crew and company_id = p_company) then
    raise exception 'No crew with that crew_id.' using errcode = 'P0002';
  end if;
  if v_time is not null and v_day is null then
    raise exception 'A start_time needs a date.' using errcode = '22023';
  end if;
  select timezone into v_tz from public.companies where id = p_company;
  if v_time is not null then
    v_start := (v_day + v_time) at time zone coalesce(v_tz, 'UTC');
  end if;
  insert into public.visits (id, company_id, job_id, property_id, kind, title, status, scheduled_on, starts_at, ends_at, crew_id, notes)
  values (
    coalesce((p_body ->> 'id')::uuid, gen_random_uuid()), p_company, j.id, j.property_id, 'job',
    coalesce(private.api_text(p_body, 'title'), j.title),
    case when v_day is null then 'unscheduled' else 'scheduled' end,
    v_day, v_start,
    v_start + make_interval(mins => coalesce((p_body ->> 'duration_min')::integer, j.visit_duration_min, 60)),
    v_crew, private.api_text(p_body, 'notes')
  )
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'created', true);
end $$;

-- A draft invoice for a client (and one of their jobs, if named), with its lines, the company's sales
-- tax (none for a client who doesn't pay it), and due when the client's terms or the company's say.
create function public.api_create_invoice(p_company uuid, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := private.api_existing('invoices', p_company, p_body);
  c public.clients;
  v_settings jsonb;
  v_job uuid := (p_body ->> 'job_id')::uuid;
  v_today date := private.company_today(p_company);
begin
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'created', false);
  end if;
  c := private.api_client(p_company, (p_body ->> 'client_id')::uuid);
  if v_job is not null and not exists (select 1 from public.jobs where id = v_job and company_id = p_company and client_id = c.id) then
    raise exception 'No job with that job_id for this client.' using errcode = 'P0002';
  end if;
  select settings into v_settings from public.companies where id = p_company;
  insert into public.invoices (id, company_id, client_id, job_id, subject, notes, tax_rate, issued_on, due_on)
  values (
    coalesce((p_body ->> 'id')::uuid, gen_random_uuid()), p_company, c.id, v_job,
    private.api_text(p_body, 'subject'), private.api_text(p_body, 'notes'),
    coalesce((v_settings ->> 'default_tax_rate')::numeric, 0), v_today,
    coalesce((p_body ->> 'due_on')::date, v_today + coalesce(c.payment_terms_days, (v_settings ->> 'payment_terms_days')::integer, 30))
  )
  returning id into v_id;
  insert into public.invoice_line_items (company_id, invoice_id, name, description, quantity, unit, unit_price, taxable, sort)
  select p_company, v_id, btrim(l ->> 'name'), private.api_text(l, 'description'),
         coalesce((l ->> 'quantity')::numeric, 1), coalesce(private.api_text(l, 'unit'), 'each'), (l ->> 'unit_price')::numeric,
         coalesce((l ->> 'taxable')::boolean, true), n::integer - 1
  from jsonb_array_elements(coalesce(p_body -> 'line_items', '[]')) with ordinality as x (l, n);
  return jsonb_build_object('id', v_id, 'created', true);
end $$;

-- A payment the client made outside Crewtavo's pay page (cash, check, ACH or other), up to the balance
-- due, one at a time for the invoice. A draft invoice becomes sent first, as Record payment does.
create function public.api_create_payment(p_company uuid, p_body jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := private.api_existing('payments', p_company, p_body);
  i public.invoices;
  v_amount numeric := round((p_body ->> 'amount')::numeric, 2);
  v_tip numeric := round(coalesce((p_body ->> 'tip_amount')::numeric, 0), 2);
begin
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'created', false);
  end if;
  select * into i from public.invoices where id = (p_body ->> 'invoice_id')::uuid and company_id = p_company for no key update;
  if not found then
    raise exception 'No invoice with that invoice_id.' using errcode = 'P0002';
  end if;
  if i.status in ('void', 'written_off') then
    raise exception 'That invoice is %, so it takes no payments.', replace(i.status, '_', ' ') using errcode = '22023';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'The amount has to be more than zero.' using errcode = '22023';
  end if;
  if v_tip < 0 then
    raise exception 'A tip can''t be less than zero.' using errcode = '22023';
  end if;
  if i.balance_due <= 0 then
    raise exception 'Nothing is left to pay on that invoice.' using errcode = '22023';
  end if;
  if v_amount > i.balance_due then
    raise exception 'That''s more than the % still owed on that invoice.', to_char(i.balance_due, 'FM999,999,990.00') using errcode = '22023';
  end if;
  if i.status = 'draft' then
    update public.invoices set status = 'sent' where id = i.id;
  end if;
  insert into public.payments (id, company_id, invoice_id, client_id, amount, tip_amount, method, received_at, notes)
  values (coalesce((p_body ->> 'id')::uuid, gen_random_uuid()), p_company, i.id, i.client_id, v_amount, v_tip,
          p_body ->> 'method', coalesce((p_body ->> 'received_at')::timestamptz, now()), private.api_text(p_body, 'notes'))
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'created', true);
end $$;

do $$
declare f text;
begin
  foreach f in array array['api_create_client', 'api_create_request', 'api_create_quote', 'api_create_job', 'api_create_visit', 'api_create_invoice', 'api_create_payment'] loop
    execute format('revoke execute on function public.%I(uuid, jsonb) from public, anon, authenticated', f);
    execute format('grant execute on function public.%I(uuid, jsonb) to service_role', f);
  end loop;
end $$;
revoke execute on function private.api_text(jsonb, text) from public, anon, authenticated;
