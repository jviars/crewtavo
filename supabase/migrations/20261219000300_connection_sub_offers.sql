-- Offering work to a sub who runs their own Crewtavo (20261219000000_connected_businesses.sql;
-- apps/api/src/services/connectionOffers.ts).
--
-- The hiring business links its sub to the connection with that sub's business. From then on the
-- offers it makes that sub (send_sub_offer, change_sub_offer, withdraw_sub_offer, running out) go to
-- the sub's own Crewtavo too, as they stand each time they change, with no more than a signed-in sub
-- sees: the job's town before they take it, its address once they have, never the client's phone or
-- email. The sub answers from their own Crewtavo; the answer comes back over the connection and is
-- taken exactly as a signed-in sub's would be (private.sub_offer_answer), but only for an offer of
-- this company to the sub linked to that very connection, at the round it was made. The hiring
-- business's records stay the only ones that count: done and paid only go from it to the sub.

-- ---------------------------------------------------------------------------------------------
-- The hiring business's side
-- ---------------------------------------------------------------------------------------------

alter table public.subcontractors add column connection_id uuid;
alter table public.subcontractors add constraint subcontractors_connection_fkey
  foreign key (company_id, connection_id) references public.connections (company_id, id) on delete set null (connection_id);
create unique index subcontractors_connection_idx on public.subcontractors (connection_id) where connection_id is not null;
comment on column public.subcontractors.connection_id is 'The connection with this sub''s own Crewtavo: their offers go there too, and their answers come from there. Set by the server only.';

-- Only the server links a sub (POST /api/subs/:id/connection), after checking the connection is
-- active and the sub's business lets us offer it work.
create function private.subcontractor_connection_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.role()) = 'authenticated'
    and ((tg_op = 'INSERT' and new.connection_id is not null) or (tg_op = 'UPDATE' and new.connection_id is distinct from old.connection_id)) then
    raise exception 'Link a sub to their own Crewtavo from their page.' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function private.subcontractor_connection_guard() from public, anon, authenticated;
create trigger connection_guard before insert or update of connection_id on public.subcontractors
  for each row execute function private.subcontractor_connection_guard();

-- A waiting update stays one row; a change made while it's on its way marks it to go again
-- (services/connections.ts sends it again rather than calling it sent).
alter table public.connection_outbox add column again boolean not null default false;

-- An offer's update queued for the sub's Crewtavo, when the sub is linked to an active connection.
-- The update itself is made as it's sent (connection_offer_state), so it's always the latest.
create function private.connection_offer_queue(p_pay uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.connection_outbox (company_id, connection_id, type, subject_id)
  select p.company_id, s.connection_id, 'offer.update', p.id
  from public.job_pay p
  join public.subcontractors s on s.company_id = p.company_id and s.id = p.subcontractor_id
  join public.connections c on c.company_id = s.company_id and c.id = s.connection_id
  where p.id = p_pay and c.status = 'active' and (p.status <> 'draft' or p.offer_round > 0)
  on conflict (connection_id, type, subject_id) where status = 'pending' and subject_id is not null
  do update set again = true, run_after = least(public.connection_outbox.run_after, now());
end $$;
revoke all on function private.connection_offer_queue(uuid) from public, anon, authenticated;

create function private.connection_offer_on_pay() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.subcontractor_id is not null then
    perform private.connection_offer_queue(new.id);
  end if;
  return null;
end $$;
revoke all on function private.connection_offer_on_pay() from public, anon, authenticated;
create trigger connection_offer after update on public.job_pay for each row
  when (new.subcontractor_id is not null and (old.status, old.total, old.respond_by, old.offer_round, old.notes, old.earned_on, old.paid_at, old.paid_amount)
    is distinct from (new.status, new.total, new.respond_by, new.offer_round, new.notes, new.earned_on, new.paid_at, new.paid_amount))
  execute function private.connection_offer_on_pay();

-- A visit an offer covers moved, or its status changed: the sub's copy shows the new times.
create function private.connection_offer_on_visit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_pay uuid;
begin
  for v_pay in
    select jv.job_pay_id from public.job_pay_visits jv
    join public.job_pay p on p.id = jv.job_pay_id
    join public.subcontractors s on s.company_id = p.company_id and s.id = p.subcontractor_id
    where jv.visit_id = coalesce(new.id, old.id) and s.connection_id is not null
  loop
    perform private.connection_offer_queue(v_pay);
  end loop;
  return null;
end $$;
revoke all on function private.connection_offer_on_visit() from public, anon, authenticated;
create trigger connection_offer after update of scheduled_on, starts_at, ends_at, status on public.visits for each row
  when ((old.scheduled_on, old.starts_at, old.ends_at, old.status) is distinct from (new.scheduled_on, new.starts_at, new.ends_at, new.status))
  execute function private.connection_offer_on_visit();

create function private.connection_offer_on_pay_visit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform private.connection_offer_queue(coalesce(new.job_pay_id, old.job_pay_id));
  return null;
end $$;
revoke all on function private.connection_offer_on_pay_visit() from public, anon, authenticated;
create trigger connection_offer after insert or delete on public.job_pay_visits for each row execute function private.connection_offer_on_pay_visit();

-- An offer as the sub's Crewtavo is shown it, now: what my_sub_offers shows a signed-in sub, plus
-- the property's address once they've agreed (as their visits show it to a signed-in sub). Only for
-- pay of this company to the sub linked to this connection; anything else, or pay gone back to
-- draft, deleted or cancelled, is {"status": "cancelled"} so their copy says it's no longer offered.
create function public.connection_offer_state(p_company uuid, p_connection uuid, p_pay uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  p public.job_pay;
  v_currency text;
  v_agreed boolean;
begin
  select jp.* into p from public.job_pay jp
  join public.subcontractors s on s.company_id = jp.company_id and s.id = jp.subcontractor_id
  where jp.id = p_pay and jp.company_id = p_company and s.connection_id = p_connection and s.active;
  -- Nothing for a draft, a cancelled pay or a sub who's been turned off: their Crewtavo drops it.
  if not found or p.status in ('draft', 'cancelled') then
    return jsonb_build_object('pay_id', p_pay, 'as_of', clock_timestamp(), 'status', 'cancelled');
  end if;
  select c.currency into v_currency from public.companies c where c.id = p.company_id;
  v_agreed := p.status in ('accepted', 'done', 'paid');
  return jsonb_strip_nulls(jsonb_build_object(
    'pay_id', p.id,
    'as_of', clock_timestamp(),
    'status', p.status,
    'currency', v_currency,
    'round', p.offer_round,
    'is_change', p.status = 'offered' and p.accepted_snapshot is not null,
    'can_answer', p.status = 'offered' and (p.respond_by is null or p.respond_by > now()),
    'total', p.total,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('description', l.description, 'basis', l.basis, 'unit', l.unit,
        'quantity', l.quantity, 'rate', l.rate, 'amount', l.amount) order by l.sort, l.created_at, l.id), '[]')
      from public.job_pay_lines l where l.job_pay_id = p.id),
    'agreed_total', case when p.status = 'offered' and p.accepted_snapshot is not null then (p.accepted_snapshot ->> 'total')::numeric end,
    'job_title', (select j.title from public.jobs j where j.id = p.job_id),
    'city', (select pr.city from public.jobs j join public.properties pr on pr.id = j.property_id where j.id = p.job_id),
    'region', (select pr.region from public.jobs j join public.properties pr on pr.id = j.property_id where j.id = p.job_id),
    'address', case when v_agreed then
      (select jsonb_strip_nulls(jsonb_build_object('line1', pr.line1, 'line2', pr.line2, 'city', pr.city, 'region', pr.region, 'postal_code', pr.postal_code))
       from public.jobs j join public.properties pr on pr.id = j.property_id where j.id = p.job_id) end,
    'visits', (select coalesce(jsonb_agg(jsonb_build_object('scheduled_on', v.scheduled_on, 'starts_at', v.starts_at, 'ends_at', v.ends_at,
        'status', v.status) order by v.scheduled_on nulls last, v.starts_at nulls last, v.id), '[]')
      from public.job_pay_visits jv join public.visits v on v.id = jv.visit_id
      where jv.job_pay_id = p.id and v.status <> 'cancelled'),
    -- The job's scope while it's theirs to take or theirs to do, as my_sub_offers shows it.
    'scope', case when p.status in ('offered', 'accepted', 'done', 'paid') then
      (select coalesce(jsonb_agg(jsonb_build_object('name', li.name, 'description', li.description, 'quantity', li.quantity, 'unit', li.unit)
        order by li.sort, li.name), '[]')
      from public.job_line_items li where li.job_id = p.job_id and li.unit_price >= 0) else '[]'::jsonb end,
    'notes', p.notes,
    'respond_by', p.respond_by,
    'offered_at', p.offered_at,
    'outcome', p.offer_outcome,
    'answered_at', p.answered_at,
    'decline_reason', p.decline_reason,
    'earned_on', p.earned_on,
    'paid_at', p.paid_at,
    'paid_amount', p.paid_amount
  ));
end $$;
revoke all on function public.connection_offer_state(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.connection_offer_state(uuid, uuid, uuid) to service_role;

-- An offer answered: the one rule for it, whoever answers (a signed-in sub, or the sub's own
-- Crewtavo). The caller has found the offer and locked it; p_by is the sign-in that answered, or
-- null when it came from the sub's Crewtavo. Moved here from answer_sub_offer unchanged.
create function private.sub_offer_answer(p_pay uuid, p_accept boolean, p_reason text, p_by uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare p public.job_pay; v_change boolean; v_offered numeric; v_was numeric;
begin
  select * into p from public.job_pay where id = p_pay;
  v_change := p.accepted_snapshot is not null;
  v_offered := p.total;
  v_was := (p.accepted_snapshot ->> 'total')::numeric;
  if p_accept then
    -- Agreed: job_pay_status_change puts their sign-ins on the visits it covers.
    update public.job_pay
    set status = 'accepted', offer_outcome = 'accepted', answered_at = now(), answered_by = p_by, decline_reason = null,
      accepted_snapshot = private.job_pay_snapshot(id)
    where id = p.id;
  else
    update public.job_pay
    set status = case when v_change then 'accepted' else 'declined' end, offer_outcome = 'declined', answered_at = now(),
      answered_by = p_by, decline_reason = nullif(btrim(p_reason), '')
    where id = p.id;
  end if;
  select * into p from public.job_pay where id = p_pay;
  perform private.sub_offer_told(p, case when p_accept then 'accepted' else 'declined' end, v_change, v_offered, v_was);
end $$;
revoke all on function private.sub_offer_answer(uuid, boolean, text, uuid) from public, anon, authenticated;

create or replace function public.answer_sub_offer(p_pay uuid, p_accept boolean, p_reason text default null::text, p_round integer default null::integer, p_company uuid default null::uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare p public.job_pay;
begin
  if p_accept is null then
    raise exception 'Accept it or decline it.' using errcode = '22023';
  end if;
  if length(p_reason) > 500 then
    raise exception 'Keep the reason short: 500 characters at most.' using errcode = '22023';
  end if;
  select * into p from public.job_pay jp
  where jp.id = p_pay and jp.status = 'offered' and (jp.respond_by is null or jp.respond_by > now())
    and (p_round is null or jp.offer_round = p_round)
    and (p_company is null or jp.company_id = p_company)
    and (jp.company_id, jp.subcontractor_id) in (select s.company_id, s.subcontractor_id from private.my_subs() s)
  for update;
  if not found then
    return false;
  end if;
  perform private.sub_offer_answer(p.id, p_accept, p_reason, (select auth.uid()));
  return true;
end $$;

-- The answer from the sub's own Crewtavo: only to an offer of this company, out now at exactly this
-- round, to the active sub linked to this connection. False when it isn't (answered already, taken
-- back, run out, or not theirs), and nothing changes.
create function public.connection_answer_offer(p_company uuid, p_connection uuid, p_pay uuid, p_round integer, p_accept boolean, p_reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare p public.job_pay;
begin
  if p_accept is null or p_round is null then
    return false;
  end if;
  select jp.* into p from public.job_pay jp
  join public.subcontractors s on s.company_id = jp.company_id and s.id = jp.subcontractor_id
  join public.connections c on c.company_id = s.company_id and c.id = s.connection_id
  where jp.id = p_pay and jp.company_id = p_company and s.connection_id = p_connection and s.active and c.status = 'active'
    and jp.status = 'offered' and (jp.respond_by is null or jp.respond_by > now()) and jp.offer_round = p_round
  for update of jp;
  if not found then
    return false;
  end if;
  perform private.sub_offer_answer(p.id, p_accept, left(p_reason, 500), null);
  return true;
end $$;
revoke all on function public.connection_answer_offer(uuid, uuid, uuid, integer, boolean, text) from public, anon, authenticated;
grant execute on function public.connection_answer_offer(uuid, uuid, uuid, integer, boolean, text) to service_role;

-- The sub's Crewtavo says the work is done. Nothing in our records changes (the office finishes the
-- visits); the subs office hears it. Only for agreed pay of this company to the sub on this connection.
create function public.connection_offer_done(p_company uuid, p_connection uuid, p_pay uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_job uuid; v_title text; v_sub text;
begin
  select jp.job_id, j.title, s.name into v_job, v_title, v_sub
  from public.job_pay jp
  join public.subcontractors s on s.company_id = jp.company_id and s.id = jp.subcontractor_id
  join public.jobs j on j.id = jp.job_id
  where jp.id = p_pay and jp.company_id = p_company and s.connection_id = p_connection and jp.status = 'accepted';
  if not found then
    return false;
  end if;
  -- Told once a day at most: saying it again doesn't ring the office again.
  if not exists (select 1 from public.notifications n where n.company_id = p_company and n.link = '/jobs/' || v_job
      and n.title = format('%s says the work on %s is done', v_sub, v_title) and n.created_at > now() - interval '1 day') then
    perform private.tell_subs_office(p_company, format('%s says the work on %s is done', v_sub, v_title),
      'They marked it done in their own Crewtavo. Finish its visits here when you''ve checked.', '/jobs/' || v_job);
  end if;
  return true;
end $$;
revoke all on function public.connection_offer_done(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.connection_offer_done(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- The sub's side: offers from the businesses they sub for
-- ---------------------------------------------------------------------------------------------

create table public.connection_offers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  connection_id uuid not null,
  foreign key (company_id, connection_id) references public.connections (company_id, id) on delete cascade,
  -- The hiring business's id for the pay: what an answer names.
  remote_pay_id uuid not null,
  -- When they made the state we hold: an older one arriving late changes nothing.
  as_of timestamptz not null,
  status text not null check (status in ('offered', 'accepted', 'declined', 'withdrawn', 'expired', 'done', 'paid', 'cancelled')),
  -- The offer as they sent it (checked by services/connectionOffers.ts before it's kept).
  state jsonb not null check (jsonb_typeof(state) = 'object' and octet_length(state::text) <= 60000),
  -- Our answer, sent and waiting for their update: the round it was to, accepted or declined.
  answer text check (answer in ('accepted', 'declined')),
  answer_round integer,
  answered_at timestamptz,
  answered_by uuid references auth.users (id) on delete set null,
  done_at timestamptz,
  done_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, remote_pay_id)
);
create index connection_offers_company_idx on public.connection_offers (company_id, status, updated_at desc);
alter table public.connection_offers enable row level security;
revoke all on public.connection_offers from anon, authenticated;
create trigger touch_updated_at before update on public.connection_offers for each row execute function private.touch_updated_at();

-- Keep an offer's newer state; an older one is ignored. Returns the status we held before (null
-- when it's new) and whether this one was kept, so the server knows what to tell people.
create function public.connection_offer_keep(p_company uuid, p_connection uuid, p_pay uuid, p_as_of timestamptz, p_status text, p_state jsonb)
returns table (kept boolean, was_status text, was_round integer)
language plpgsql security definer set search_path = '' as $$
declare o public.connection_offers;
begin
  select * into o from public.connection_offers where connection_id = p_connection and remote_pay_id = p_pay and company_id = p_company for update;
  if not found then
    if p_status = 'cancelled' then
      return query select false, null::text, null::integer;
      return;
    end if;
    insert into public.connection_offers (company_id, connection_id, remote_pay_id, as_of, status, state)
    values (p_company, p_connection, p_pay, p_as_of, p_status, p_state);
    return query select true, null::text, null::integer;
    return;
  end if;
  if o.as_of >= p_as_of then
    return query select false, o.status, (o.state ->> 'round')::integer;
    return;
  end if;
  update public.connection_offers
  set as_of = p_as_of, status = p_status, state = p_state,
    -- A new round, or their answer arriving, ends ours waiting.
    answer = case when p_status = 'offered' and (p_state ->> 'round')::integer = o.answer_round then o.answer end,
    answer_round = case when p_status = 'offered' and (p_state ->> 'round')::integer = o.answer_round then o.answer_round end
  where id = o.id;
  return query select true, o.status, (o.state ->> 'round')::integer;
end $$;
revoke all on function public.connection_offer_keep(uuid, uuid, uuid, timestamptz, text, jsonb) from public, anon, authenticated;
grant execute on function public.connection_offer_keep(uuid, uuid, uuid, timestamptz, text, jsonb) to service_role;
