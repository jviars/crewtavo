-- Marketing → Campaigns opens with what marketing brought in week by week, and a line behind each of
-- its figures: a row a day of the company's own calendar. Campaign emails and texts that went (and the
-- emails of them that were opened, and those an automated campaign sent), review asks (by when each
-- was asked, as marketing_summary counts them) and how many were opened, referrals (the ones that count
-- for a reward, as marketing_summary counts them) and how many became work, and the money: work booked
-- after a campaign click on the day it was paid (campaign_bookings, as campaign_revenue adds it up), and
-- what referred clients paid, an invoice on the day of its last payment, before tax (as referral_revenue
-- adds it up). It runs as the person calling, so nobody gets more than they could read from the tables:
-- someone without the invoices area gets no money, and without the marketing area nothing.
create or replace function public.marketing_by_day(p_company uuid, p_from date, p_to date)
returns table(day date, emails bigint, opened bigint, automated bigint, texts bigint, review_asks bigint, review_clicks bigint,
              referrals bigint, referrals_won bigint, campaign_paid numeric, referral_paid numeric)
language plpgsql stable
set search_path to ''
as $$
begin
  -- A row a day, and the API hands over 1,000 rows at most: a longer span would lose days quietly.
  if p_to - p_from >= 1000 then
    raise exception 'Ask for fewer than 1,000 days at a time' using errcode = '22023';
  end if;
  return query
    with co as (
      select coalesce(c.timezone, 'UTC') as tz from public.companies c where c.id = p_company
    ),
    -- A day's slack either side, so the indexes narrow the rows down; the day itself decides.
    span as (
      select co.tz, (p_from - 1)::timestamp at time zone co.tz as since, (p_to + 2)::timestamp at time zone co.tz as until from co
    ),
    came as (
      select (r.sent_at at time zone s.tz)::date as on_day,
             (r.channel = 'email')::int as email, (r.channel = 'email' and r.opened_at is not null)::int as open,
             (r.channel = 'email' and c.kind = 'automated')::int as auto, (r.channel = 'sms')::int as sms,
             0 as ask, 0 as ask_open, 0 as ref, 0 as ref_won, 0::numeric as camp, 0::numeric as refpaid
      from public.campaign_recipients r
      join public.campaigns c on c.id = r.campaign_id
      cross join span s
      where r.company_id = p_company and r.status = 'sent' and r.sent_at >= s.since and r.sent_at < s.until
      union all
      select (a.at at time zone s.tz)::date, 0, 0, 0, 0, 1, (q.clicked_at is not null)::int, 0, 0, 0, 0
      from public.review_requests q
      cross join span s
      cross join lateral (select private.review_asked_at(q.status, q.channel, q.sent_at, q.clicked_at) as at) a
      where q.company_id = p_company and (q.sent_at >= s.since or q.clicked_at >= s.since)
        and a.at >= s.since and a.at < s.until
      union all
      select (f.created_at at time zone s.tz)::date, 0, 0, 0, 0, 0, 0, 1, (f.status = 'won')::int, 0, 0
      from public.referrals f
      cross join span s
      where f.company_id = p_company and coalesce(f.no_reward_reason, '') not in ('self', 'already_client')
        and f.created_at >= s.since and f.created_at < s.until
      union all
      select (b.booked_at at time zone s.tz)::date, 0, 0, 0, 0, 0, 0, 0, 0, coalesce(b.amount, 0), 0
      from public.campaign_bookings b
      cross join span s
      where b.company_id = p_company and b.kind = 'invoice' and b.booked_at >= s.since and b.booked_at < s.until
      union all
      select (p.paid_at at time zone s.tz)::date, 0, 0, 0, 0, 0, 0, 0, 0, 0, i.total - i.tax_amount
      from public.invoices i
      cross join span s
      cross join lateral (select coalesce(max(m.received_at), i.updated_at) as paid_at from public.payments m where m.invoice_id = i.id) p
      where i.company_id = p_company and i.status = 'paid'
        and i.client_id in (select f.referred_client_id from public.referrals f
                             where f.company_id = p_company and f.referred_client_id is not null
                               and coalesce(f.no_reward_reason, '') not in ('self', 'already_client'))
        and p.paid_at >= s.since and p.paid_at < s.until
    )
    select c.on_day, sum(c.email)::bigint, sum(c.open)::bigint, sum(c.auto)::bigint, sum(c.sms)::bigint,
           sum(c.ask)::bigint, sum(c.ask_open)::bigint, sum(c.ref)::bigint, sum(c.ref_won)::bigint, sum(c.camp), sum(c.refpaid)
    from came c
    where c.on_day between p_from and p_to
    group by c.on_day
    order by c.on_day;
end $$;

revoke all on function public.marketing_by_day(uuid, date, date) from public;
grant execute on function public.marketing_by_day(uuid, date, date) to authenticated;

-- Campaign emails and texts by when they went, for the function above (the only company-wide index
-- on campaign_recipients was for texts).
create index if not exists campaign_recipients_company_sent_idx on public.campaign_recipients (company_id, sent_at) where status = 'sent';
