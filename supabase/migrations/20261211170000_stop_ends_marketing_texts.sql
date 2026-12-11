-- A STOP ends a client's agreement to marketing texts.
--
-- 20261211130000_text_campaigns.sql kept the agreement (clients.marketing_texts_*) through a STOP:
-- the client still read as "Agreed", and once they texted START (which turns texts about their
-- visits back on) a campaign could text them again on the strength of an agreement they had taken
-- back. Asking for texts to stop withdraws it, however they asked: the keyword, words that plainly
-- ask, Twilio saying they had, or the office turning texts off for them. From then the client
-- hasn't agreed, and a campaign texts them only after the office records that they agreed again.
--
-- Two places hold a stop (services/textsOff.ts), so each ends the agreement:
--   public.sms_stops          the number, for every client record whose phone it is
--   clients.sms_opt_out_at    the client's own, when it goes from on to off
--
-- An agreement recorded while texts are off is kept: it was given after the stop. The number still
-- isn't texted until texts are back on (public.campaign_text_audience).
--
-- supabase/tests/text_campaigns_test.sql covers it.

-- The number was stopped for the company: nobody whose phone it is has agreed any more.
create function private.stop_ends_marketing_texts() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.clients c
     set marketing_texts_at = null, marketing_texts_how = null, marketing_texts_note = null, marketing_texts_by = null
   where c.company_id = new.company_id
     and c.marketing_texts_how is not null
     and private.phone_match_key(c.phone) = new.phone_key;
  return null;
end $$;
revoke all on function private.stop_ends_marketing_texts() from public;
create trigger stop_ends_marketing_texts after insert on public.sms_stops
  for each row execute function private.stop_ends_marketing_texts();

-- The client's texts went off. Named to run after client_marketing_texts and client_sms_opt_out_guard
-- (triggers run in name order), so it reads whether texts really went off, and has the last word.
create function private.texts_off_ends_marketing_texts() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.sms_opt_out_at is not null and (tg_op = 'INSERT' or old.sms_opt_out_at is null) then
    new.marketing_texts_at := null;
    new.marketing_texts_how := null;
    new.marketing_texts_note := null;
    new.marketing_texts_by := null;
  end if;
  return new;
end $$;
revoke all on function private.texts_off_ends_marketing_texts() from public;
create trigger client_texts_off_ends_marketing_texts before insert or update of sms_opt_out_at on public.clients
  for each row execute function private.texts_off_ends_marketing_texts();

comment on column public.clients.marketing_texts_at is 'When the office recorded that the client agreed in writing to marketing texts (text campaigns); null when they haven''t, or have asked for texts to stop since';

-- Agreements already kept through a stop: the client's texts went off after they agreed, or their
-- number was stopped after (it may have texted START since: sms_stop_changes remembers).
update public.clients c
   set marketing_texts_at = null, marketing_texts_how = null, marketing_texts_note = null, marketing_texts_by = null
 where c.marketing_texts_at is not null
   and (c.sms_opt_out_at >= c.marketing_texts_at
        or exists (select 1 from public.sms_stops s
                    where s.company_id = c.company_id and s.phone_key = private.phone_match_key(c.phone)
                      and s.stopped_at >= c.marketing_texts_at)
        or exists (select 1 from public.sms_stop_changes h
                    where h.company_id = c.company_id and h.phone_key = private.phone_match_key(c.phone)
                      and not h.texts_on and h.created_at >= c.marketing_texts_at));
