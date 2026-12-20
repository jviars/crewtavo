-- Connected businesses: one Crewtavo talking to another's, each run by its own business on its own
-- server, with nothing in between (apps/api/src/services/connections.ts says how, and why it's safe).
-- One business makes an invite code and passes it on; the other pastes it into its own Crewtavo,
-- which proves its address to the first; someone there approves it. From then on the two servers
-- send each other signed messages with a secret only they hold, and each side decides for itself
-- what the other may do: send it clients, see when it's busy, offer it work as a sub, message it.
--
-- Everything here goes through the server, which checks who's asking, keeps the secret to itself and
-- scopes every query to the connection's company: no one signed in reads these tables, and only the
-- server's key runs the functions (as with API keys and webhooks).

create table public.connections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  -- invited:  a code is out and nobody has used it yet (we made it).
  -- pairing:  we're using their code: our side waits for their Crewtavo to prove itself to us.
  -- approval: a business used our code and proved its address; someone here approves it or not.
  -- waiting:  we used their code; they haven't approved it yet.
  -- active:   both sides can send what the other allows.
  -- ended:    either side ended it, or an approval was turned down. Nothing more is taken from it.
  status text not null check (status in ('invited', 'pairing', 'approval', 'waiting', 'active', 'ended')),
  -- The code's secret as a keyed hash (apps/api/src/lib/crypto.ts keyedHash): never the code.
  invite_hash text unique check (invite_hash ~ '^[0-9a-f]{64}$'),
  invite_expires_at timestamptz,
  -- Who the code was for, in the words of whoever made it ("Green Lawn Co."), to tell codes apart.
  invite_note text check (char_length(invite_note) <= 120),
  -- The other Crewtavo's web address (its origin), proved at the start: it answered there with the secret.
  peer_url text check (char_length(peer_url) <= 300 and peer_url ~* '^https?://[^/\s?#@]+$'),
  -- The other side's id for this connection, and for its business (one Crewtavo can run several).
  peer_id uuid,
  peer_company uuid,
  -- What they call themselves. Their own words: shown beside their address, never trusted alone.
  peer_name text check (char_length(peer_name) between 1 and 120),
  -- The secret both servers sign with, sealed with this server's key (encryptJson). Wiped once ended
  -- and the last word to them has gone (or couldn't).
  secret_sealed text check (secret_sealed like 'v1.%'),
  -- What THEY may do here, chosen by people here: send us clients (referrals), see when we're busy
  -- (calendar), offer us work as their sub (work), message us (messages). Checked on every message.
  allow text[] not null default '{}' check (allow <@ array['referrals', 'calendar', 'work', 'messages']::text[]),
  -- What they've told us they allow us. Only to show what's possible here; they check it themselves.
  peer_allows text[] not null default '{}' check (peer_allows <@ array['referrals', 'calendar', 'work', 'messages']::text[]),
  peer_protocol integer not null default 1 check (peer_protocol between 1 and 1000),
  last_contact_at timestamptz,
  last_error text check (char_length(last_error) <= 300),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  active_at timestamptz,
  approved_by uuid references auth.users (id) on delete set null,
  ended_at timestamptz,
  ended_by uuid references auth.users (id) on delete set null,
  -- Who ended it: someone here, or the other side (told us, or turned down our request).
  ended_side text check (ended_side in ('us', 'them')),
  unique (company_id, id),
  constraint connections_invite_check check (status <> 'invited' or (invite_hash is not null and invite_expires_at is not null and peer_url is null)),
  constraint connections_pairing_check check (status <> 'pairing' or (peer_url is not null and secret_sealed is not null)),
  constraint connections_peer_check check (status not in ('approval', 'waiting', 'active') or (peer_url is not null and peer_id is not null and peer_company is not null and peer_name is not null and secret_sealed is not null)),
  constraint connections_ended_check check ((status = 'ended') = (ended_at is not null))
);
-- One connection at a time between the same two businesses.
create unique index connections_peer_idx on public.connections (company_id, peer_url, peer_company) where status <> 'ended' and peer_url is not null;
create index connections_company_idx on public.connections (company_id, status);
alter table public.connections enable row level security;
revoke all on public.connections from anon, authenticated;
create trigger touch_updated_at before update on public.connections for each row execute function private.touch_updated_at();

-- What goes to the other side: drained every minute (and once at once) by the "connections" task
-- (apps/api/src/tasks.ts), tried again later when it doesn't get through. The row's id is the
-- message's: the other side keeps it, so a message that's sent twice is taken once.
create table public.connection_outbox (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  connection_id uuid not null,
  foreign key (company_id, connection_id) references public.connections (company_id, id) on delete cascade,
  type text not null check (char_length(type) <= 40 and type ~ '^[a-z_]+\.[a-z_]+$'),
  -- What it carries, as it was when queued. Null when it's made as it's sent (an offer's state).
  data jsonb check (data is null or octet_length(data::text) <= 60000),
  -- What it's about (an offer's pay), so one waiting update for it is enough.
  subject_id uuid,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts integer not null default 0,
  run_after timestamptz not null default now(),
  locked_until timestamptz,
  last_error text check (char_length(last_error) <= 300),
  sent_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index connection_outbox_due_idx on public.connection_outbox (run_after) where status = 'pending';
create index connection_outbox_connection_idx on public.connection_outbox (connection_id, created_at);
create unique index connection_outbox_subject_idx on public.connection_outbox (connection_id, type, subject_id) where status = 'pending' and subject_id is not null;
alter table public.connection_outbox enable row level security;
revoke all on public.connection_outbox from anon, authenticated;

-- Messages taken from the other side, by their id: the same one again (a resend, or someone
-- replaying it) is answered as before and changes nothing.
create table public.connection_received (
  connection_id uuid not null references public.connections (id) on delete cascade,
  message_id uuid not null,
  received_at timestamptz not null default now(),
  primary key (connection_id, message_id)
);
create index connection_received_at_idx on public.connection_received (received_at);
alter table public.connection_received enable row level security;
revoke all on public.connection_received from anon, authenticated;

-- A few waiting messages, claimed for ten minutes so two servers (or two runs) never send the same
-- one at once: longer than a round can take (services/connections.ts sends each business's in turn,
-- ten seconds at most each, and stops starting new ones after twenty seconds). Five at most for any
-- one business, so a business with a long queue, or a slow server, can't hold up the others.
-- Ended connections send only their last word ('connection.end').
create function public.claim_connection_outbox(p_limit integer default 20) returns setof public.connection_outbox
language sql security definer set search_path = '' as $$
  update public.connection_outbox o
  set locked_until = now() + interval '10 minutes', attempts = o.attempts + 1
  where o.id in (
    select x.id
    from public.connection_outbox x
    where x.id in (
      select y.id
      from (
        select z.id, z.run_after, z.created_at, row_number() over (partition by z.connection_id order by z.run_after, z.created_at) as n
        from public.connection_outbox z
        join public.connections c on c.id = z.connection_id
        where z.status = 'pending' and z.run_after <= now() and (z.locked_until is null or z.locked_until < now())
          and (c.status in ('active', 'approval', 'waiting') or (c.status = 'ended' and z.type = 'connection.end' and c.secret_sealed is not null))
      ) y
      where y.n <= 5
      order by y.run_after, y.created_at
      limit least(greatest(coalesce(p_limit, 20), 1), 100)
    )
      and x.status = 'pending' and (x.locked_until is null or x.locked_until < now())
    for update of x skip locked
  )
  returning o.*
$$;
revoke all on function public.claim_connection_outbox(integer) from public, anon, authenticated;
grant execute on function public.claim_connection_outbox(integer) to service_role;

-- The people a connection's news goes to: owners and admins always; the office too, with the area
-- the news is about (sales for clients sent to us, subs for work) or with none named. 'admins' is
-- owners and admins alone (a business asking to connect, or ending it).
create function private.connection_people(p_company uuid, p_area text default null) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select m.user_id
  from public.memberships m
  left join public.company_roles cr on cr.id = m.role_id
  where m.company_id = p_company and m.active
    and (m.role in ('owner', 'admin')
      or (m.role = 'office' and p_area is distinct from 'admins'
        and (p_area is null or p_area = any (coalesce(cr.permissions, private.level_permissions(m.role))))))
$$;
revoke all on function private.connection_people(uuid, text) from public, anon, authenticated;

create function public.tell_connection_people(p_company uuid, p_area text, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (company_id, user_id, kind, title, body, link)
  select p_company, u, 'connection', left(p_title, 300), left(p_body, 1000), p_link
  from private.connection_people(p_company, p_area) as u
$$;
revoke all on function public.tell_connection_people(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.tell_connection_people(uuid, text, text, text, text) to service_role;
