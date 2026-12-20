-- Sharing the schedule with another business, and asking for theirs (Settings → Calendars → Shared
-- with other businesses). Each row is one business: a private calendar link of our schedule cut down
-- to what we chose (routes/calendarShares.ts sends it; never a client, an address, notes or prices),
-- and an invite page where they can send their own calendar's link back, which then shows on our
-- schedule as busy times only.
--
-- Both links are keys: only their SHA-256 is looked up, and the link itself is kept sealed
-- (lib/crypto.ts) so the office can copy it again. The browser never reads this table; the API does,
-- for owners and admins.
create table public.calendar_shares (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  -- Who it's for, as the office named them ("Birch Lawn Care").
  name text not null check (length(btrim(name)) between 1 and 80),
  -- Where the invite was emailed, if it was.
  email text check (length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  -- What our link shows them: nothing (we only asked for theirs), when we're busy, or that with each visit's title and town.
  shows text not null default 'busy' check (shows in ('none', 'busy', 'work')),
  -- One crew's schedule, or the whole schedule (null). A crew that's deleted takes its shares with it,
  -- so a share never widens to the whole schedule by itself.
  crew_id uuid,
  -- Whether the invite asks for their calendar too.
  ask_theirs boolean not null default true,
  feed_token_hash text not null unique,
  feed_token_sealed text not null,
  invite_token_hash text not null unique,
  invite_token_sealed text not null,
  -- Until when the invite page takes their calendar.
  invite_until timestamptz not null,
  -- Their calendar, once they sent it (on our schedule as busy times).
  source_id uuid,
  emailed_at timestamptz,
  -- When a calendar app last read our link (at most once an hour is noted).
  last_used_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (company_id, id),
  check (shows <> 'none' or ask_theirs),
  foreign key (company_id, crew_id) references public.crews(company_id, id) on delete cascade,
  foreign key (company_id, source_id) references public.calendar_sources(company_id, id) on delete set null (source_id)
);

create index calendar_shares_company_idx on public.calendar_shares (company_id, created_at);
create unique index calendar_shares_source_idx on public.calendar_shares (source_id) where source_id is not null;

alter table public.calendar_shares enable row level security;
-- No policies, and nothing granted: only the API reads or writes it.
revoke all on public.calendar_shares from anon, authenticated;
