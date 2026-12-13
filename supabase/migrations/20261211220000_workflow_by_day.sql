-- Home's workflow figures each have a line of the last eight weeks behind them, and this month so far
-- against the same days of last month: what came into each stage, a row a day of the company's own
-- calendar. Requests that came in, what the quotes sent came to, jobs started, and what was invoiced
-- (an invoice by its issue date, as Home's "Invoiced this month" counts it; drafts and voided ones
-- never). It runs as the person calling, so nobody gets more than they could read from the tables:
-- someone without the quotes or invoices area gets zeros there, as with collected_by_day.
create or replace function public.workflow_by_day(p_company uuid, p_from date, p_to date)
returns table(day date, requests bigint, quoted numeric, jobs bigint, invoiced numeric)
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
      select (r.created_at at time zone s.tz)::date as on_day, 1 as req, 0::numeric as quote, 0 as job, 0::numeric as inv
      from public.requests r cross join span s
      where r.company_id = p_company and r.created_at >= s.since and r.created_at < s.until
      union all
      select (q.sent_at at time zone s.tz)::date, 0, q.total, 0, 0
      from public.quotes q cross join span s
      where q.company_id = p_company and not q.is_template and q.sent_at >= s.since and q.sent_at < s.until
      union all
      select (j.created_at at time zone s.tz)::date, 0, 0, 1, 0
      from public.jobs j cross join span s
      where j.company_id = p_company and j.created_at >= s.since and j.created_at < s.until
      union all
      select i.issued_on, 0, 0, 0, i.total
      from public.invoices i
      where i.company_id = p_company and i.status not in ('draft', 'void') and i.issued_on between p_from and p_to
    )
    select c.on_day, sum(c.req)::bigint, sum(c.quote), sum(c.job)::bigint, sum(c.inv)
    from came c
    where c.on_day between p_from and p_to
    group by c.on_day
    order by c.on_day;
end $$;

revoke all on function public.workflow_by_day(uuid, date, date) from public;
grant execute on function public.workflow_by_day(uuid, date, date) to authenticated;

-- Each stage's rows by when they came in, for the function above (requests and jobs had only
-- (company_id, status) or none on company and date; quotes by sent_at, invoices by issued_on).
create index if not exists requests_company_created_idx on public.requests (company_id, created_at);
create index if not exists jobs_company_created_idx on public.jobs (company_id, created_at);
create index if not exists quotes_company_sent_idx on public.quotes (company_id, sent_at) where sent_at is not null;
create index if not exists invoices_company_issued_idx on public.invoices (company_id, issued_on);
