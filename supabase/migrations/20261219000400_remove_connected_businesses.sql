-- Connected businesses (20261219000000 to 20261219000300) is taken back out before it was released:
-- sharing a calendar with another business and a personal booking link do the same work without
-- two servers having to trust each other. Those four files stay, so a database that already ran them
-- (a test instance that follows staging) isn't taken for one a newer Crewtavo updated; this undoes
-- them, everything they added, in the order nothing still depends on what goes.

-- What fired on the work a connected sub was offered.
drop trigger connection_offer on public.visits;
drop trigger connection_offer on public.job_pay;
drop trigger connection_offer on public.job_pay_visits;
drop trigger connection_guard on public.subcontractors;

-- A sub's answer, as it was before it was shared with the answers that came from their own Crewtavo.
create or replace function public.answer_sub_offer(p_pay uuid, p_accept boolean, p_reason text default null, p_round integer default null, p_company uuid default null)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare p public.job_pay; v_change boolean; v_offered numeric; v_was numeric;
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
  v_change := p.accepted_snapshot is not null;
  v_offered := p.total;
  v_was := (p.accepted_snapshot ->> 'total')::numeric;
  if p_accept then
    -- Agreed: job_pay_status_change puts their sign-ins on the visits it covers.
    update public.job_pay
    set status = 'accepted', offer_outcome = 'accepted', answered_at = now(), answered_by = (select auth.uid()), decline_reason = null,
      accepted_snapshot = private.job_pay_snapshot(id)
    where id = p.id;
  else
    update public.job_pay
    set status = case when v_change then 'accepted' else 'declined' end, offer_outcome = 'declined', answered_at = now(),
      answered_by = (select auth.uid()), decline_reason = nullif(btrim(p_reason), '')
    where id = p.id;
  end if;
  select * into p from public.job_pay where id = p_pay;
  perform private.sub_offer_told(p, case when p_accept then 'accepted' else 'declined' end, v_change, v_offered, v_was);
  return true;
end $$;

drop function public.claim_connection_outbox(integer);
drop function public.connection_answer_offer(uuid, uuid, uuid, integer, boolean, text);
drop function public.connection_busy_times(uuid, date, date);
drop function public.connection_offer_done(uuid, uuid, uuid);
drop function public.connection_offer_keep(uuid, uuid, uuid, timestamptz, text, jsonb);
drop function public.connection_offer_state(uuid, uuid, uuid);
drop function public.connection_referral_matches(uuid);
drop function public.connection_take_referral(uuid, uuid, uuid);
drop function public.tell_connection_people(uuid, text, text, text, text);
drop function private.connection_offer_on_pay();
drop function private.connection_offer_on_pay_visit();
drop function private.connection_offer_on_visit();
drop function private.connection_offer_queue(uuid);
drop function private.connection_people(uuid, text);
drop function private.sub_offer_answer(uuid, boolean, text, uuid);
drop function private.subcontractor_connection_guard();

-- A connected business's busy times on the schedule go, and calendars are the three kinds they were.
delete from public.calendar_sources where kind = 'connection' or app = 'crewtavo';
alter table public.calendar_sources drop constraint calendar_sources_connection_check;
alter table public.calendar_sources drop constraint calendar_sources_connection_fkey;
alter table public.calendar_sources drop column connection_id;
alter table public.calendar_sources drop constraint calendar_sources_kind_check;
alter table public.calendar_sources add constraint calendar_sources_kind_check check (kind = any (array['ics', 'google', 'file']::text[]));
alter table public.calendar_sources drop constraint calendar_sources_app_check;
alter table public.calendar_sources add constraint calendar_sources_app_check
  check (app = any (array['google_calendar', 'zoho_calendar', 'outlook_calendar', 'apple_calendar', 'ics_calendar']::text[]));

alter table public.subcontractors drop constraint subcontractors_connection_fkey;
alter table public.subcontractors drop column connection_id;

drop table public.connection_received;
drop table public.connection_outbox;
drop table public.connection_offers;
drop table public.connection_messages;
drop table public.connection_referrals;
drop table public.connections;

-- The bell's notices about connections, which nothing can open now.
delete from public.notifications where kind = 'connection';
