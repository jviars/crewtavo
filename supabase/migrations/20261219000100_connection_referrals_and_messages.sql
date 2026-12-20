-- Clients passed between connected businesses, and the messages between them
-- (20261219000000_connected_businesses.sql; apps/api/src/services/connections.ts).
--
-- A referral leaves with only what the sender ticked, once they've said the client agreed to it. It
-- arrives as something to look at, never as a client: someone here takes it on (a client and a
-- request are made, or the client's found by email) or turns it down, and the sender is told which.
-- Messages are plain text, nothing else: no files, no links made into previews.

create table public.connection_referrals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  connection_id uuid not null,
  foreign key (company_id, connection_id) references public.connections (company_id, id) on delete cascade,
  -- sent: we passed the client on. received: they passed one to us.
  direction text not null check (direction in ('sent', 'received')),
  -- The other side's id for the same referral (received: theirs, to answer it by).
  remote_id uuid,
  -- {name, company_name, email, phone}, as it was sent: only what the sender chose.
  client jsonb not null check (jsonb_typeof(client) = 'object' and octet_length(client::text) <= 2000),
  -- {line1, line2, city, region, postal_code} or null.
  property jsonb check (property is null or (jsonb_typeof(property) = 'object' and octet_length(property::text) <= 1000)),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  details text check (char_length(details) <= 4000),
  note text check (char_length(note) <= 1000),
  -- Who sent it: a person here (sent), or the name the other side gave (received).
  sent_by uuid references auth.users (id) on delete set null,
  sent_by_name text check (char_length(sent_by_name) <= 120),
  -- What was ours: the client and request it came from (sent), or that taking it on made (received).
  client_id uuid,
  request_id uuid,
  status text not null default 'waiting' check (status in ('waiting', 'accepted', 'declined')),
  answered_at timestamptz,
  answered_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint connection_referrals_answer_check check ((status = 'waiting') = (answered_at is null)),
  constraint connection_referrals_remote_check check (direction = 'sent' or remote_id is not null)
);
create unique index connection_referrals_remote_idx on public.connection_referrals (connection_id, remote_id) where direction = 'received';
create index connection_referrals_company_idx on public.connection_referrals (company_id, direction, status, created_at desc);
create index connection_referrals_connection_idx on public.connection_referrals (connection_id, created_at desc);
alter table public.connection_referrals enable row level security;
revoke all on public.connection_referrals from anon, authenticated;

create table public.connection_messages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  connection_id uuid not null,
  foreign key (company_id, connection_id) references public.connections (company_id, id) on delete cascade,
  direction text not null check (direction in ('out', 'in')),
  -- The other side's id for the same message (in).
  remote_id uuid,
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  -- Who wrote it: a person here (out), or the name the other side gave (in).
  author_id uuid references auth.users (id) on delete set null,
  author_name text check (char_length(author_name) <= 120),
  created_at timestamptz not null default now(),
  constraint connection_messages_remote_check check (direction = 'out' or remote_id is not null)
);
create unique index connection_messages_remote_idx on public.connection_messages (connection_id, remote_id) where direction = 'in';
create index connection_messages_connection_idx on public.connection_messages (connection_id, created_at desc);
alter table public.connection_messages enable row level security;
revoke all on public.connection_messages from anon, authenticated;

-- A referral sent to us, taken on: its client (found by email, or added with its property) and a new
-- request from it, marked as a referral. Only a waiting referral this company received; whoever
-- takes it on is recorded. Returns the request's id, or null when it isn't waiting any more.
create function public.connection_take_referral(p_company uuid, p_referral uuid, p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r public.connection_referrals;
  v_peer text;
  v_email text;
  v_client uuid;
  v_property uuid;
  v_request uuid;
  v_line1 text;
  v_address text;
begin
  select * into r from public.connection_referrals
  where id = p_referral and company_id = p_company and direction = 'received' and status = 'waiting'
  for update;
  if not found then
    return null;
  end if;
  select c.peer_name into v_peer from public.connections c where c.id = r.connection_id and c.company_id = p_company;
  v_email := lower(private.api_text(r.client, 'email'));
  if v_email is not null then
    select c.id into v_client from public.clients c where c.company_id = p_company and lower(c.email) = v_email order by c.created_at limit 1;
  end if;
  v_line1 := private.api_text(r.property, 'line1');
  if v_client is null then
    -- Only the fields named here, never an id from the other side.
    v_client := (public.api_create_client(p_company, jsonb_strip_nulls(jsonb_build_object(
      'name', coalesce(private.api_text(r.client, 'name'), private.api_text(r.client, 'company_name'), 'Referral'),
      'company_name', private.api_text(r.client, 'company_name'),
      'email', v_email,
      'phone', private.api_text(r.client, 'phone'),
      'lead_source', left('Referral from ' || coalesce(v_peer, 'a connected business'), 120),
      'property', case when v_line1 is not null then jsonb_build_object(
        'line1', v_line1, 'line2', private.api_text(r.property, 'line2'), 'city', private.api_text(r.property, 'city'),
        'region', private.api_text(r.property, 'region'), 'postal_code', private.api_text(r.property, 'postal_code')) end
    ))) ->> 'id')::uuid;
    select p.id into v_property from public.properties p where p.client_id = v_client order by p.created_at limit 1;
  elsif v_line1 is not null then
    -- A client we already have (the screen said so before it was taken on): the request goes on an
    -- address of theirs we have, and the other side never adds one. An address we don't have stays in
    -- the request's words, for someone here to add if it's right.
    select p.id into v_property from public.properties p
    where p.company_id = p_company and p.client_id = v_client and lower(btrim(p.line1)) = lower(v_line1) limit 1;
    if v_property is null then
      v_address := concat_ws(', ', v_line1, private.api_text(r.property, 'line2'), private.api_text(r.property, 'city'),
        concat_ws(' ', private.api_text(r.property, 'region'), private.api_text(r.property, 'postal_code')));
    end if;
  end if;
  insert into public.requests (company_id, client_id, property_id, title, details, source, created_by)
  values (p_company, v_client, v_property, left(btrim(r.title), 200),
          nullif(concat_ws(E'\n\n', r.details, 'Address they sent: ' || v_address,
            'Sent by ' || coalesce(v_peer, 'a connected business') || coalesce(' (' || r.sent_by_name || ')', '') || coalesce(': ' || r.note, '.')), ''),
          'referral', p_user)
  returning id into v_request;
  update public.connection_referrals
  set status = 'accepted', answered_at = now(), answered_by = p_user, client_id = v_client, request_id = v_request
  where id = r.id;
  return jsonb_build_object('request_id', v_request, 'client_id', v_client, 'remote_id', r.remote_id, 'connection_id', r.connection_id);
end $$;
revoke all on function public.connection_take_referral(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.connection_take_referral(uuid, uuid, uuid) to service_role;

-- The clients we already have that waiting referrals would go on (by email, as
-- connection_take_referral matches them), so the screen says so before anyone takes one on.
create function public.connection_referral_matches(p_company uuid)
returns table (referral_id uuid, client_id uuid, client_name text)
language sql stable security definer set search_path = '' as $$
  select r.id, m.id, m.display_name
  from public.connection_referrals r
  cross join lateral (
    select c.id, c.display_name from public.clients c
    where c.company_id = p_company and lower(c.email) = lower(private.api_text(r.client, 'email'))
    order by c.created_at limit 1
  ) m
  where r.company_id = p_company and r.direction = 'received' and r.status = 'waiting'
$$;
revoke all on function public.connection_referral_matches(uuid) from public, anon, authenticated;
grant execute on function public.connection_referral_matches(uuid) to service_role;
