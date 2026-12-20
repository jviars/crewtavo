-- Tavo's answers as runs that outlast the page and the server that started them (the beta Assistant).
-- A run is one answer being written, or one carrying on after the person's OK. The server holding its
-- lease renews it; another picks it up once the lease runs out. `payload` is what the run needs to
-- carry on without the request that started it (the model and access chosen then, never secrets).
--
-- Every tool call is written to assistant_call_ledger before it runs. One cut off as the server
-- stopped stays "started": a read-only call may be tried again, a change may or may not have happened
-- and is never run again by the resume itself. The whole result is kept, so a resume doesn't ask the
-- tool for it again.

create table public.assistant_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  chat_id uuid not null references public.assistant_chats (id) on delete cascade,
  answer_id uuid not null references public.assistant_messages (id) on delete cascade,
  kind text not null check (kind in ('answer', 'decide')),
  status text not null default 'running' check (status in ('running', 'paused', 'done', 'failed', 'stopped')),
  payload jsonb not null default '{}'::jsonb,
  -- Working state that is not the model's answer itself: its to-dos, and how many empty or cut-off rounds in a row.
  run_state jsonb not null default '{}'::jsonb,
  lease_owner text,
  lease_until timestamptz,
  stop_requested boolean not null default false,
  pause_reason text,
  rounds integer not null default 0 check (rounds >= 0),
  cost_usd numeric(12,6) not null default 0 check (cost_usd >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ended_at timestamptz
);
create index assistant_runs_owner_idx on public.assistant_runs (user_id, company_id, created_at desc);
create index assistant_runs_answer_idx on public.assistant_runs (answer_id, created_at desc);
create index assistant_runs_lease_idx on public.assistant_runs (lease_until) where status = 'running';
-- One unfinished run in a chat: a paused one still belongs to the answer it paused.
create unique index assistant_runs_one_open on public.assistant_runs (chat_id) where status in ('running', 'paused');

create table public.assistant_call_ledger (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.assistant_runs (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  chat_id uuid not null references public.assistant_chats (id) on delete cascade,
  answer_id uuid not null references public.assistant_messages (id) on delete cascade,
  call_id text not null,
  tool text not null,
  input jsonb not null default '{}'::jsonb,
  input_hash text not null,
  -- Which model round of its answer the call belongs to: how a resume finds the round cut off
  -- before the answer itself was saved.
  round integer not null default 0 check (round >= 0),
  position integer not null default 0 check (position >= 0),
  malformed boolean not null default false,
  retryable boolean not null default true,
  state text not null check (state in ('planned', 'started', 'done', 'failed', 'unknown', 'skipped')),
  ok boolean,
  result text,
  -- What the thread needs to draw the result again after a resume (a made file, a project-file edit,
  -- or a helper's steps), none of it sent to the model: that is in result.
  view jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (answer_id, call_id)
);
create index assistant_call_ledger_run_idx on public.assistant_call_ledger (run_id, created_at);
create index assistant_call_ledger_repeat_idx on public.assistant_call_ledger (answer_id, tool, input_hash);

-- Questions Tavo asks while it works are part of the answer waiting for the person, beside the
-- changes that wait for an OK.
alter table public.assistant_messages add column questions jsonb not null default '[]'::jsonb;

alter table public.assistant_runs enable row level security;
alter table public.assistant_call_ledger enable row level security;

-- The person a run is for sees it and its ledger, while they're on the team. The server alone writes
-- either: ending, pausing and answering are its endpoints' work.
create policy assistant_runs_own on public.assistant_runs for select to authenticated
  using (user_id = (select auth.uid()) and private.is_member(company_id));
create policy assistant_call_ledger_own on public.assistant_call_ledger for select to authenticated
  using (user_id = (select auth.uid()) and private.is_member(company_id));

revoke all on public.assistant_runs from anon;
revoke all on public.assistant_call_ledger from anon;
revoke insert, update, delete on public.assistant_runs from authenticated;
revoke insert, update, delete on public.assistant_call_ledger from authenticated;
grant select on public.assistant_runs to authenticated;
grant select on public.assistant_call_ledger to authenticated;

comment on table public.assistant_runs is 'Tavo answers as resumable runs: one row for each answer or approval being carried out, leased by the server writing it.';
comment on column public.assistant_runs.payload is 'What the run needs after the request that started it: model, access, web and locale. Never secrets.';
comment on column public.assistant_runs.lease_until is 'While past now, the server named in lease_owner is writing the run. Once expired, another server may pick it up.';
comment on table public.assistant_call_ledger is 'Every tool call in a Tavo run, written before it starts, with its whole result; how a resumed run knows what already ran.';
comment on column public.assistant_call_ledger.retryable is 'Whether the call has no lasting effect and may run again after a cut-off. A change is false: it is never rerun blindly.';
comment on column public.assistant_call_ledger.state is 'started means it may or may not have happened until the tool returns; unknown is how a resume treats a non-retryable one.';


-- A long chat's shortened beginning: the summary, which message it reaches through, and Claude's
-- signed compaction block where Claude wrote one. Only the server reads and writes it.
alter table public.assistant_chats add column compaction jsonb;
comment on column public.assistant_chats.compaction is 'The chat''s shortened beginning: summary text, the message it reaches through, and any service-native block needed to send it back.';

select private.fold_member_checks();
