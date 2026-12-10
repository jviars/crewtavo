-- Text campaigns: a one-off campaign can go by text, alone or alongside its email, to the same
-- audience (docs/text-campaigns.md).
--
-- Who can be texted a campaign. A text that promotes something needs the person's agreement in
-- writing (Twilio's messaging policy: promotional messages need "prior express written consent
-- from the recipient"). Nothing recorded that: a booking form's number agrees to texts "about
-- this request and your visits", which isn't a promotion. So the office now records it on the
-- client, saying how they agreed (a signed agreement, an email, a text, a form) and when:
--
--   clients.marketing_texts_at     when the office recorded it (the database's clock)
--   clients.marketing_texts_how    signed | email | text | form | other
--   clients.marketing_texts_note   what they agreed to, or where it's kept
--   clients.marketing_texts_by     who recorded it
--
-- The agreement is the number's: a new number loses it. Only owners, admins and the office record
-- it, and nobody signed in can say someone else did, or when.
--
-- A campaign's texts go to clients in its audience who agreed in writing, have a number that can
-- take texts (10 to 15 digits), haven't unsubscribed from marketing, and whose number hasn't
-- texted STOP or been turned off by the office: public.campaign_text_audience. One text for each
-- number, however many client records share it.
--
--   campaigns.channels    {email}, {sms} or {email,sms}
--   campaigns.sms_body    the text, with the same merge fields as the email
--   campaigns.sms_limit   the most texts it may send; Send refuses a bigger audience
--
--   campaign_recipients.channel     'email' or 'sms': each client gets a row for each way it goes
--   campaign_recipients.phone       the number texted (email is null on a text's row)
--   campaign_recipients.link_token  the text's short tracked link (/api/public/t/<token>), when it
--                                   has {{link}}; it goes to links[1], the client's Client Hub
--   campaign_recipients.message_id  the text on the client's timeline, which Twilio's and Quo's
--                                   reports mark delivered or failed
--
-- A text's results read from those: delivered and not delivered (its message's status), replies
-- (a text back from the client within 30 days, STOP and START left out), opt-outs (their number
-- stopped texts after it went, and hasn't started them again) and clicks on its link. Bookings
-- count a text that was replied to as they count an email that was clicked.
--
-- supabase/tests/text_campaigns_test.sql covers it.

-- ---------------------------------------------------------------------------------------------
-- Written agreement to marketing texts
-- ---------------------------------------------------------------------------------------------

alter table public.clients
  add column marketing_texts_at timestamptz,
  add column marketing_texts_how text check (marketing_texts_how in ('signed', 'email', 'text', 'form', 'other')),
  add column marketing_texts_note text check (char_length(marketing_texts_note) <= 500),
  add column marketing_texts_by uuid references auth.users (id) on delete set null,
  add constraint clients_marketing_texts_check check ((marketing_texts_at is null) = (marketing_texts_how is null));
comment on column public.clients.marketing_texts_at is 'When the office recorded that the client agreed in writing to marketing texts (text campaigns); null when they haven''t';
comment on column public.clients.marketing_texts_how is 'How they agreed in writing to marketing texts: signed, email, text, form or other';

-- Stamped here: someone signed in recording it is recording it now, as themselves; a new number
-- loses it; and it can't be kept without a number.
create function private.client_marketing_texts() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_said boolean := tg_op = 'INSERT' and new.marketing_texts_how is not null
    or tg_op = 'UPDATE' and (new.marketing_texts_how is distinct from old.marketing_texts_how
                             or new.marketing_texts_note is distinct from old.marketing_texts_note
                             or new.marketing_texts_at is distinct from old.marketing_texts_at
                             or new.marketing_texts_by is distinct from old.marketing_texts_by);
  v_new_number boolean := tg_op = 'UPDATE' and private.phone_match_key(new.phone) is distinct from private.phone_match_key(old.phone);
begin
  if v_said and (select auth.role()) = 'authenticated' then
    if not private.has_role(new.company_id, '{owner,admin,office}') then
      raise exception 'Only owners, admins and the office record who agreed to marketing texts' using errcode = '42501';
    end if;
    if new.marketing_texts_how is null then
      new.marketing_texts_at := null;
      new.marketing_texts_note := null;
      new.marketing_texts_by := null;
    else
      new.marketing_texts_at := case when tg_op = 'UPDATE' and old.marketing_texts_how is not null and not v_new_number then old.marketing_texts_at else now() end;
      new.marketing_texts_by := (select auth.uid());
    end if;
  elsif v_new_number and not v_said then
    new.marketing_texts_at := null;
    new.marketing_texts_how := null;
    new.marketing_texts_note := null;
    new.marketing_texts_by := null;
  end if;
  if new.phone is null or btrim(new.phone) = '' or new.marketing_texts_how is null then
    new.marketing_texts_at := null;
    new.marketing_texts_how := null;
    new.marketing_texts_note := null;
    new.marketing_texts_by := null;
  else
    new.marketing_texts_at := coalesce(new.marketing_texts_at, now());
  end if;
  return new;
end $$;
revoke all on function private.client_marketing_texts() from public;
create trigger client_marketing_texts before insert or update of phone, marketing_texts_at, marketing_texts_how, marketing_texts_note, marketing_texts_by on public.clients
  for each row execute function private.client_marketing_texts();

-- ---------------------------------------------------------------------------------------------
-- Campaigns and their recipients
-- ---------------------------------------------------------------------------------------------

alter table public.campaigns
  add column channels text[] not null default '{email}'
    check (cardinality(channels) between 1 and 2 and channels <@ array['email', 'sms']::text[]),
  add column sms_body text not null default '' check (char_length(sms_body) <= 1600),
  add column sms_limit integer not null default 500 check (sms_limit between 1 and 5000);

alter table public.campaign_recipients
  alter column email drop not null,
  add column channel text not null default 'email' check (channel in ('email', 'sms')),
  add column phone text check (char_length(phone) <= 40),
  add column link_token text check (link_token ~ '^[0-9A-Za-z]{12}$'),
  add column message_id uuid references public.messages (id) on delete set null,
  -- When the text was handed to Twilio or Quo. A run that stopped before recording how it went
  -- leaves it set, so the row picked up again once its claim runs out isn't texted a second time.
  add column text_attempted_at timestamptz,
  add constraint campaign_recipients_address_check
    check (case channel when 'email' then email is not null and phone is null else phone is not null and email is null end);

-- One text for each number in a campaign (and each send, as an email's), so nobody is texted twice.
create unique index campaign_recipients_text_unique on public.campaign_recipients (campaign_id, private.phone_match_key(phone), send_key) where channel = 'sms';
create unique index campaign_recipients_link_token_idx on public.campaign_recipients (link_token) where link_token is not null;
create index campaign_recipients_message_idx on public.campaign_recipients (message_id) where message_id is not null;
create index campaign_recipients_texted_client_idx on public.campaign_recipients (company_id, client_id, sent_at desc) where channel = 'sms' and status = 'sent';

-- As in 20261019001020_send_claims.sql, and p_channel claims only that channel's recipients:
-- texts wait through quiet hours while emails go, and each goes at its own pace.
drop function public.claim_campaign_recipients(uuid, integer);
create function public.claim_campaign_recipients(p_campaign uuid, p_limit integer default 25, p_channel text default null)
returns setof public.campaign_recipients language plpgsql security definer set search_path = '' as $$
declare v_token uuid := gen_random_uuid();
begin
  return query
  update public.campaign_recipients r
     set status = 'sending', claimed_at = now(), locked_until = now() + interval '5 minutes', claim_token = v_token
   where r.id in (
     select x.id from public.campaign_recipients x
      where x.campaign_id = p_campaign
        and (p_channel is null or x.channel = p_channel)
        and (x.status = 'pending' or (x.status = 'sending' and x.locked_until < now()))
      order by x.id
      limit least(greatest(p_limit, 1), 100)
      for update skip locked)
  returning r.*;
end $$;
revoke execute on function public.claim_campaign_recipients(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.claim_campaign_recipients(uuid, integer, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Audiences
-- ---------------------------------------------------------------------------------------------

-- Whether a client is in an audience, by its filters alone (status, tags, visits, city, services,
-- recurring work): campaign_audience adds an email's checks, campaign_text_audience a text's. As
-- campaign_audience read them in 20261113001765_unsubscribe_by_address.sql.
create function private.campaign_audience_match(c public.clients, p_audience jsonb) returns boolean
language sql stable set search_path = '' as $$
  select (coalesce(jsonb_array_length(p_audience -> 'statuses'), 0) = 0
          or c.status in (select jsonb_array_elements_text(p_audience -> 'statuses')))
    and (coalesce(jsonb_array_length(p_audience -> 'tags_any'), 0) = 0
         or c.tags && array(select jsonb_array_elements_text(p_audience -> 'tags_any')))
    and not (c.tags && array(select jsonb_array_elements_text(coalesce(p_audience -> 'tags_none', '[]'))))
    and (coalesce((p_audience ->> 'no_visit_days')::integer, 0) <= 0 or not exists (
         select 1 from public.visits v join public.jobs j on j.id = v.job_id
         where j.client_id = c.id and v.status = 'completed'
           and v.completed_at > now() - make_interval(days => (p_audience ->> 'no_visit_days')::integer)))
    and (coalesce(jsonb_array_length(p_audience -> 'cities'), 0) = 0
         or exists (select 1 from public.properties p
                     where p.client_id = c.id
                       and lower(trim(p.city)) in (select lower(trim(x)) from jsonb_array_elements_text(p_audience -> 'cities') x))
         or lower(trim(c.billing_address ->> 'city')) in (select lower(trim(x)) from jsonb_array_elements_text(p_audience -> 'cities') x))
    and (coalesce(jsonb_array_length(p_audience -> 'services'), 0) = 0 or exists (
         select 1 from public.job_line_items l
           join public.jobs j on j.id = l.job_id
           left join public.services s on s.id = l.service_id
          where j.client_id = c.id
            and (j.status in ('requires_invoicing', 'completed')
                 or exists (select 1 from public.visits v where v.job_id = j.id and v.status = 'completed'))
            and lower(trim(coalesce(s.name, l.name))) in (select lower(trim(x)) from jsonb_array_elements_text(p_audience -> 'services') x)))
    and (coalesce(p_audience ->> 'recurring', '') not in ('yes', 'no')
         or (p_audience ->> 'recurring' = 'yes') = exists (
              select 1 from public.jobs j where j.client_id = c.id and j.kind = 'recurring' and j.status = 'active'))
    and (p_audience -> 'recurring_ending' is distinct from 'true'::jsonb or exists (
         select 1 from public.jobs j
          where j.client_id = c.id and j.kind = 'recurring' and j.status = 'active'
            and j.ends_on between private.company_today(c.company_id) and private.company_today(c.company_id) + 30))
$$;
revoke all on function private.campaign_audience_match(public.clients, jsonb) from public;
grant execute on function private.campaign_audience_match(public.clients, jsonb) to authenticated, service_role;
-- The audiences read a number's key as the caller (security invoker), the browser too.
grant execute on function private.phone_match_key(text) to authenticated, service_role;

-- As in 20261113001765_unsubscribe_by_address.sql, its filters read from campaign_audience_match.
create or replace function public.campaign_audience(p_company_id uuid, p_audience jsonb)
returns table (client_id uuid, display_name text, email text)
language sql stable security invoker set search_path = '' as $$
  select distinct on (lower(trim(c.email))) c.id, c.display_name, lower(trim(c.email))
  from public.clients c
  where c.company_id = p_company_id
    and c.email is not null
    and trim(c.email) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    and not c.marketing_opt_out
    and not exists (select 1 from public.clients o
                     where o.company_id = c.company_id and o.marketing_opt_out and o.email is not null
                       and private.email_key(o.email) = private.email_key(c.email))
    and private.campaign_audience_match(c, p_audience)
  order by lower(trim(c.email)), c.created_at
$$;

-- Who a campaign's text reaches: clients in the audience who agreed in writing to marketing texts,
-- with a number that can take texts, not unsubscribed from marketing, and whose number isn't
-- stopped (they texted STOP, or the office turned texts off). One for each number: the record
-- whose agreement is newest.
create function public.campaign_text_audience(p_company_id uuid, p_audience jsonb)
returns table (client_id uuid, display_name text, phone text)
language sql stable security invoker set search_path = '' as $$
  select distinct on (private.phone_match_key(c.phone)) c.id, c.display_name, btrim(c.phone)
  from public.clients c
  where c.company_id = p_company_id
    and c.marketing_texts_at is not null
    and c.phone is not null
    and length(regexp_replace(c.phone, '\D', '', 'g')) between 10 and 15
    and not c.marketing_opt_out
    and c.sms_opt_out_at is null
    and not exists (select 1 from public.sms_stops s where s.company_id = c.company_id and s.phone_key = private.phone_match_key(c.phone))
    and private.campaign_audience_match(c, p_audience)
  order by private.phone_match_key(c.phone), c.marketing_texts_at desc, c.created_at
$$;
revoke execute on function public.campaign_text_audience(uuid, jsonb) from public, anon;
grant execute on function public.campaign_text_audience(uuid, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- What a text brought back
-- ---------------------------------------------------------------------------------------------

-- When the client first texted back after a campaign's text, within 30 days of it (STOP and START
-- aren't replies), or null.
create function private.campaign_text_reply(r public.campaign_recipients) returns timestamptz
language sql stable set search_path = '' as $$
  select min(m.created_at)
    from public.messages m
   where r.channel = 'sms' and r.status = 'sent' and r.client_id is not null
     and m.company_id = r.company_id and m.client_id = r.client_id
     and m.channel = 'sms' and m.direction = 'in'
     and m.created_at > r.sent_at and m.created_at <= r.sent_at + interval '30 days'
     and private.sms_keyword(m.body) is null
$$;

-- When the number texted stopped texts after the campaign's text went (and still is), or null.
create function private.campaign_text_stop(r public.campaign_recipients) returns timestamptz
language sql stable set search_path = '' as $$
  select s.stopped_at
    from public.sms_stops s
   where r.channel = 'sms' and r.status = 'sent'
     and s.company_id = r.company_id and s.phone_key = private.phone_match_key(r.phone)
     and s.stopped_at >= r.sent_at
$$;
revoke all on function private.campaign_text_reply(public.campaign_recipients), private.campaign_text_stop(public.campaign_recipients) from public;

-- A text's tracked link (GET /api/public/t/:token): as track_campaign_click for an email's, its
-- one link (the client's Client Hub), counted when p_count, the text went and it's been 30 seconds.
create function public.track_campaign_text_click(p_token text, p_count boolean default true) returns text
language plpgsql security definer set search_path = '' as $$
declare v_row public.campaign_recipients;
begin
  select * into v_row from public.campaign_recipients where link_token = p_token;
  if not found or cardinality(v_row.links) = 0 then
    return null;
  end if;
  if coalesce(p_count, false) and (v_row.status = 'sent' or private.went_unrecorded(v_row))
     and now() - coalesce(v_row.sent_at, v_row.claimed_at) >= interval '30 seconds' then
    update public.campaign_recipients
       set click_count = click_count + 1, clicked_at = coalesce(clicked_at, now()), last_clicked_at = now(),
           status = 'sent', sent_at = coalesce(sent_at, claimed_at)
     where id = v_row.id;
  end if;
  return v_row.links[1];
end $$;
revoke execute on function public.track_campaign_text_click(text, boolean) from public, anon, authenticated;
grant execute on function public.track_campaign_text_click(text, boolean) to service_role;

-- As in 20261031000220_campaign_results.sql, and a campaign text the client replied to counts as a
-- click does: work they book within 30 days of replying is the campaign's, the reply's time
-- standing for the click's.
create or replace function private.record_campaign_booking(p_company uuid, p_client uuid, p_kind text, p_record uuid, p_chain uuid,
  p_amount numeric default null, p_started timestamptz default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_recipient bigint;
  v_campaign uuid;
begin
  if coalesce(current_setting('crewtavo.quiet', true), '') = 'on' or p_client is null then
    return;
  end if;
  select b.recipient_id, b.campaign_id into v_recipient, v_campaign
    from public.campaign_bookings b
   where b.company_id = p_company and b.chain_id = p_chain and b.kind in ('request', 'quote')
   order by b.booked_at, b.id limit 1;
  if v_recipient is null then
    select x.id, x.campaign_id into v_recipient, v_campaign
      from (
        select r.id, r.campaign_id, r.last_clicked_at as latest, r.clicked_at as first
          from public.campaign_recipients r
         where r.company_id = p_company and r.client_id = p_client
           and r.last_clicked_at > now() - interval '30 days' and r.last_clicked_at <= now()
        union all
        select r.id, r.campaign_id, t.at, t.at
          from public.campaign_recipients r
          cross join lateral (select private.campaign_text_reply(r) as at) t
         where r.company_id = p_company and r.client_id = p_client and r.channel = 'sms' and r.status = 'sent'
           and r.sent_at > now() - interval '60 days'
           and t.at > now() - interval '30 days' and t.at <= now()
      ) x
     where p_started is null or x.first <= p_started
     order by x.latest desc, x.id desc limit 1;
  end if;
  if v_recipient is null then
    return;
  end if;
  insert into public.campaign_bookings (company_id, campaign_id, recipient_id, client_id, kind, record_id, chain_id, amount)
  values (p_company, v_campaign, v_recipient, p_client, p_kind, p_record, p_chain, p_amount)
  on conflict (company_id, kind, record_id) do nothing;
end $$;

-- As in 20261031000220_campaign_results.sql: the email's numbers count emails only, and a text's
-- are beside them (texts sent, delivered, not delivered or failed, replies, opt-outs, link clicks).
create or replace function public.campaign_results(p_company uuid, p_campaign uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_money boolean;
begin
  if not (private.has_role(p_company, '{owner,admin,office}') and private.has_perm(p_company, 'marketing')) then
    raise exception 'Campaign results are part of Marketing' using errcode = '42501';
  end if;
  v_money := private.has_perm(p_company, 'invoices');
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'campaign_id', c.id, 'kind', c.kind, 'template_key', c.template_key, 'channels', c.channels,
             'sent', coalesce(r.sent, 0), 'opened', coalesce(r.opened, 0), 'clicked', coalesce(r.clicked, 0),
             'texted', coalesce(t.texted, 0), 'delivered', coalesce(t.delivered, 0), 'text_failed', coalesce(t.failed, 0),
             'replies', coalesce(t.replies, 0), 'opt_outs', coalesce(t.opt_outs, 0), 'text_clicked', coalesce(t.clicked, 0),
             'bookings', coalesce(b.bookings, 0), 'revenue', case when v_money then coalesce(b.revenue, 0) end)
           order by c.created_at desc)
      from public.campaigns c
      left join lateral (
        select count(*) filter (where x.status = 'sent') as sent,
               count(*) filter (where x.status = 'sent' and x.opened_at is not null) as opened,
               count(*) filter (where x.status = 'sent' and x.clicked_at is not null) as clicked
          from public.campaign_recipients x where x.campaign_id = c.id and x.channel = 'email') r on true
      left join lateral (
        select count(*) filter (where x.status = 'sent') as texted,
               count(*) filter (where x.status = 'sent' and m.status = 'delivered') as delivered,
               count(*) filter (where x.status = 'failed' or (x.status = 'sent' and m.status = 'failed')) as failed,
               count(*) filter (where x.status = 'sent' and private.campaign_text_reply(x) is not null) as replies,
               count(*) filter (where x.status = 'sent' and private.campaign_text_stop(x) is not null) as opt_outs,
               count(*) filter (where x.status = 'sent' and x.clicked_at is not null) as clicked
          from public.campaign_recipients x
          left join public.messages m on m.id = x.message_id
         where x.campaign_id = c.id and x.channel = 'sms') t on true
      left join lateral (
        select count(distinct y.chain_id) filter (where y.kind in ('request', 'quote')) as bookings,
               sum(y.amount) filter (where y.kind = 'invoice') as revenue
          from public.campaign_bookings y where y.campaign_id = c.id) b on true
     where c.company_id = p_company and c.status <> 'draft' and (p_campaign is null or c.id = p_campaign)), '[]'::jsonb);
end $$;

-- As in 20261031000230_automated_campaign_fixes.sql, with each row's channel and number, and a
-- text's delivery ('delivered', 'failed', or null while its report hasn't come), first reply and
-- opt-out; p_filter 'replied' narrows it to those who texted back.
create or replace function public.campaign_recipient_results(p_campaign uuid, p_limit integer default 100, p_offset integer default 0, p_filter text default 'all') returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_company uuid;
  v_money boolean;
begin
  select company_id into v_company from public.campaigns where id = p_campaign;
  if v_company is null or not (private.has_role(v_company, '{owner,admin,office}') and private.has_perm(v_company, 'marketing')) then
    raise exception 'Campaign results are part of Marketing' using errcode = '42501';
  end if;
  v_money := private.has_perm(v_company, 'invoices');
  return (
    with picked as (
      select x.* from public.campaign_recipients x
       where x.campaign_id = p_campaign
         and case coalesce(p_filter, 'all')
               when 'opened' then x.status = 'sent' and x.opened_at is not null
               when 'clicked' then x.status = 'sent' and x.clicked_at is not null
               when 'booked' then exists (select 1 from public.campaign_bookings b where b.recipient_id = x.id)
               when 'replied' then x.channel = 'sms' and private.campaign_text_reply(x) is not null
               else true
             end
    )
    select jsonb_build_object(
      'total', (select count(*) from picked),
      'recipients', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', r.id, 'client_id', r.client_id, 'name', r.name, 'channel', r.channel, 'email', r.email, 'phone', r.phone,
                 'status', r.status, 'error', r.error,
                 'sent_at', r.sent_at, 'opened_at', r.opened_at, 'clicked_at', r.clicked_at,
                 'open_count', r.open_count, 'click_count', r.click_count,
                 'delivery', case when r.channel = 'sms' and m.status in ('delivered', 'failed') then m.status end,
                 'delivery_error', case when r.channel = 'sms' and m.status = 'failed' then
                                     (select p ->> 'reason' from jsonb_array_elements(case when jsonb_typeof(m.recipients) = 'array' then m.recipients else '[]'::jsonb end) p
                                       where p ->> 'reason' is not null limit 1) end,
                 'replied_at', private.campaign_text_reply(r),
                 'opted_out_at', private.campaign_text_stop(r),
                 'quote_number', (select q.number from public.quotes q where q.id = r.subject_id),
                 'bookings', (select count(distinct b.chain_id) from public.campaign_bookings b where b.recipient_id = r.id and b.kind in ('request', 'quote')),
                 'revenue', case when v_money then (select coalesce(sum(b.amount), 0) from public.campaign_bookings b where b.recipient_id = r.id and b.kind = 'invoice') end)
               order by r.id desc)
          from (select * from picked order by id desc
                 limit least(greatest(coalesce(p_limit, 100), 1), 500) offset greatest(coalesce(p_offset, 0), 0)) r
          left join public.messages m on m.id = r.message_id), '[]'::jsonb)));
end $$;

-- As in 20261031000500_review_ask_fixes.sql: emails_sent_30d counts emails, and texts_sent_30d
-- campaign texts.
create or replace function public.marketing_summary(p_company_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'campaigns_sent', (select count(*) from public.campaigns where company_id = p_company_id and status = 'sent'),
    'emails_sent_30d', (select count(*) filter (where r.status = 'sent') from public.campaign_recipients r
                         where r.company_id = p_company_id and r.channel = 'email' and r.sent_at > now() - interval '30 days'),
    'texts_sent_30d', (select count(*) filter (where r.status = 'sent') from public.campaign_recipients r
                        where r.company_id = p_company_id and r.channel = 'sms' and r.sent_at > now() - interval '30 days'),
    'automated_sent_30d', (select count(*) from public.campaign_recipients r join public.campaigns c on c.id = r.campaign_id
                            where r.company_id = p_company_id and c.kind = 'automated' and r.status = 'sent' and r.sent_at > now() - interval '30 days'),
    'reviews_requested_30d', (select count(*) from public.review_requests r
                               where r.company_id = p_company_id
                                 and private.review_asked_at(r.status, r.channel, r.sent_at, r.clicked_at) > now() - interval '30 days'),
    'reviews_clicked_30d', (select count(*) from public.review_requests r
                             where r.company_id = p_company_id and r.clicked_at is not null
                               and private.review_asked_at(r.status, r.channel, r.sent_at, r.clicked_at) > now() - interval '30 days'),
    'referrals_total', (select count(*) from public.referrals where company_id = p_company_id
                         and coalesce(no_reward_reason, '') not in ('self', 'already_client')),
    'referrals_won', (select count(*) from public.referrals where company_id = p_company_id and status = 'won'
                       and coalesce(no_reward_reason, '') not in ('self', 'already_client')),
    'credits_owed', (select coalesce(sum(r.reward_amount - r.given_amount - coalesce((select sum(c.amount) from public.referral_credits c where c.referral_id = r.id), 0)), 0)
                       from public.referrals r where r.company_id = p_company_id and r.reward_status = 'earned'),
    'referral_revenue', private.referral_revenue(p_company_id),
    'campaign_revenue', case when private.has_role(p_company_id, '{owner,admin,office}') and private.has_perm(p_company_id, 'invoices') then
                          (select coalesce(sum(b.amount), 0) from public.campaign_bookings b where b.company_id = p_company_id and b.kind = 'invoice') end,
    'opted_out', (select count(*) from public.clients where company_id = p_company_id and marketing_opt_out)
  )
$$;

notify pgrst, 'reload schema';
