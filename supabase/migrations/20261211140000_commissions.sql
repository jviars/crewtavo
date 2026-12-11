-- Commissions: a percent of sold work, of paid work, or both, paid with the pay period next to
-- hourly and piece pay (Timesheets → Pay; packages/core/src/commissions.ts has the words and the
-- rules the screens show, docs/commissions.md says it for the business).
--
--   * Sold work: a quote won (approved, or converted to a job) is credited to the salesperson on it,
--     else whoever made it. The business chooses when that's earned (commission_settings): when the
--     quote is won, on its value before tax; or as the client pays for it, on each payment before
--     tax and tips, on the invoices of the job made from it (and its deposit invoice).
--   * Paid work: each payment on an invoice, before tax and tips, is split among the people on its
--     visits (the finished visits the invoice bills, else the job's finished visits not billed on an
--     invoice of their own): each person's share is the visits they were on over all the people-visits.
--
-- A rate is set for one person or for everyone with an access level (commission_rules), for every
-- service category or one. The most particular rate wins: the person's for the category, the
-- person's, the level's for the category, the level's. An invoice's or quote's money goes to each
-- category by its lines (their price list services' categories). Subs are paid by the job, never
-- commission.
--
-- What's earned is written down as it happens (commission_entries), at the rates of the day, and is
-- never changed after: what takes it back is an entry of its own, for minus. A refund takes back
-- the commission on what it returns; a write-off takes back the sale's commission on what's written
-- off, and the invoice being paid after all (or the write-off undone) gives it back; a payment
-- changed or removed is taken back and, changed, earned again; a won quote going back to draft,
-- sent or lost takes back all its sale's commission. Earned on a day the person is already marked
-- paid for, it's put on the next day they aren't, so a closed period never changes.
--
-- Marking someone paid for a period pays their commission in it (pay_period_lines.commission_amount,
-- checked against what the database counts, as piece pay is), and taking the mark back puts it back.
-- Who sees and sets it: the office with Job costs and profit, as pay periods and pay rates. Only an
-- owner sets a rate that covers themselves.
--
-- supabase/tests/commissions_test.sql covers it.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

create table public.commission_settings (
  company_id uuid primary key references public.companies (id) on delete cascade,
  sold_earned text not null default 'sold' check (sold_earned in ('sold', 'paid')),
  updated_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on column public.commission_settings.sold_earned is 'When commission on sold work is earned: sold (the quote is won) or paid (as the client pays for it).';

create table public.commission_rules (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  basis text not null check (basis in ('sold', 'paid')),
  user_id uuid references auth.users (id) on delete cascade,
  role public.member_role check (role is null or role <> 'subcontractor'),
  category text check (category is null or length(btrim(category)) between 1 and 120),
  percent numeric(6, 3) not null check (percent >= 0 and percent <= 100),
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((user_id is null) <> (role is null)),
  unique (company_id, id)
);
-- One rate for each person, or level, kind and category.
create unique index commission_rules_person on public.commission_rules (company_id, basis, user_id, lower(btrim(coalesce(category, '')))) where user_id is not null;
create unique index commission_rules_level on public.commission_rules (company_id, basis, role, lower(btrim(coalesce(category, '')))) where role is not null;

-- Who a won quote's commission is credited to, and when it's earned: decided as it's won.
create table public.commission_sales (
  quote_id uuid primary key references public.quotes (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  earned text not null check (earned in ('sold', 'paid')),
  -- Its value before tax, and what it earned as it was won (nothing yet when earned as it's paid).
  base numeric(12, 2) not null,
  amount numeric(12, 2) not null default 0,
  won_on date not null,
  created_at timestamptz not null default now()
);
create index commission_sales_company_idx on public.commission_sales (company_id, user_id);

create table public.commission_entries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  basis text not null check (basis in ('sold', 'paid')),
  event text not null check (event in ('sold', 'unsold', 'paid', 'refund', 'payment_removed', 'written_off', 'write_off_undone')),
  -- What earned it. Not foreign keys: the ledger stays when they go.
  quote_id uuid,
  invoice_id uuid,
  payment_id uuid,
  label text not null default '' check (length(label) <= 300),
  category text,
  -- The money it's a percent of (minus to take back), the person's share of it, and the rate.
  base numeric(12, 2) not null,
  share numeric(9, 6) not null default 1 check (share > 0 and share <= 1),
  percent numeric(7, 3) not null,
  amount numeric(12, 2) not null,
  earned_on date not null,
  pay_period_id uuid,
  created_at timestamptz not null default now(),
  foreign key (company_id, pay_period_id) references public.pay_periods (company_id, id) on delete set null (pay_period_id)
);
create index commission_entries_owed_idx on public.commission_entries (company_id, user_id, earned_on) where pay_period_id is null;
create index commission_entries_period_idx on public.commission_entries (pay_period_id) where pay_period_id is not null;
create index commission_entries_payment_idx on public.commission_entries (payment_id) where payment_id is not null;
create index commission_entries_quote_idx on public.commission_entries (quote_id) where quote_id is not null;
create index commission_entries_invoice_idx on public.commission_entries (invoice_id) where invoice_id is not null;

alter table public.pay_period_lines add column commission_amount numeric(12, 2) not null default 0;
comment on column public.pay_period_lines.commission_amount is 'Their commission earned in the period (minus when more was taken back than earned). amount is hourly, piece pay and this together.';

select private.add_touch_triggers(array['commission_settings', 'commission_rules']);

-- ---------------------------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------------------------

alter table public.commission_settings enable row level security;
alter table public.commission_rules enable row level security;
alter table public.commission_sales enable row level security;
alter table public.commission_entries enable row level security;

create policy commission_settings_office on public.commission_settings for all to authenticated
  using (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'job_costs'))
  with check (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'job_costs'));
create policy commission_rules_office on public.commission_rules for all to authenticated
  using (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'job_costs'))
  with check (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'job_costs'));
create policy commission_sales_office on public.commission_sales for select to authenticated
  using (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'job_costs'));
create policy commission_entries_office on public.commission_entries for select to authenticated
  using (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'job_costs'));

revoke all on public.commission_settings, public.commission_rules, public.commission_sales, public.commission_entries from anon, authenticated;
grant select, insert, update on public.commission_settings to authenticated;
grant select, insert, update, delete on public.commission_rules to authenticated;
-- Written only by the database, as the work is won and paid.
grant select on public.commission_sales, public.commission_entries to authenticated;
grant select, insert, update, delete on public.commission_settings, public.commission_rules, public.commission_sales, public.commission_entries to service_role;

-- Only an owner sets a rate that covers themselves: their own, or their access level's.
create function private.commission_rule_guard() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_company uuid := coalesce(new.company_id, old.company_id);
  v_role public.member_role;
begin
  -- The server's own work (its key) and the database's are left alone, as own_pay_guard does.
  if current_user <> 'authenticated' or private.has_role(v_company, '{owner}') then return coalesce(new, old); end if;
  select m.role into v_role from public.memberships m where m.company_id = v_company and m.user_id = (select auth.uid());
  if (tg_op <> 'INSERT' and (old.user_id = (select auth.uid()) or old.role = v_role))
     or (tg_op <> 'DELETE' and (new.user_id = (select auth.uid()) or new.role = v_role)) then
    raise exception 'Ask an owner to set your own pay' using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
revoke all on function private.commission_rule_guard() from public;
create trigger own_pay_guard before insert or update or delete on public.commission_rules
  for each row execute function private.commission_rule_guard();

-- ---------------------------------------------------------------------------------------------
-- Rates, money and people
-- ---------------------------------------------------------------------------------------------

/** A person's rate for this kind of commission and category, or null: the most particular rule wins. Never a sub's. */
create function private.commission_rate(p_company uuid, p_user uuid, p_basis text, p_category text) returns numeric
language sql stable security definer set search_path = '' as $$
  select r.percent
  from public.commission_rules r
  join public.memberships m on m.company_id = p_company and m.user_id = p_user and m.role <> 'subcontractor'
  where r.company_id = p_company and r.basis = p_basis
    and (r.user_id = p_user or (r.user_id is null and r.role = m.role))
    and (r.category is null or lower(btrim(r.category)) = lower(btrim(coalesce(p_category, ''))))
  order by (r.user_id is not null) desc, (r.category is not null) desc
  limit 1
$$;

/** How an invoice's money splits among service categories, by its lines (null: lines with no category). */
create function private.invoice_categories(p_invoice uuid) returns table (category text, weight numeric)
language sql stable security definer set search_path = '' as $$
  with lines as (
    select nullif(btrim(s.category), '') as category, round(l.quantity * l.unit_price, 2) as amount
    from public.invoice_line_items l left join public.services s on s.id = l.service_id
    where l.invoice_id = p_invoice and l.unit_price > 0 and l.quantity > 0
  ), total as (select coalesce(sum(amount), 0) as t from lines)
  select min(l.category), sum(l.amount) / t.t from lines l, total t where t.t > 0 group by lower(l.category), t.t
  union all
  select null, 1 from total where t <= 0
$$;

/** How a quote's value splits among service categories, by the lines it was won with. */
create function private.quote_categories(p_quote uuid) returns table (category text, weight numeric)
language sql stable security definer set search_path = '' as $$
  with lines as (
    select nullif(btrim(s.category), '') as category, round(l.quantity * l.unit_price, 2) as amount
    from public.quote_line_items l left join public.services s on s.id = l.service_id
    where l.quote_id = p_quote and l.unit_price > 0 and l.quantity > 0
      and (not coalesce(l.optional, false) or coalesce(l.selected, false))
  ), total as (select coalesce(sum(amount), 0) as t from lines)
  select min(l.category), sum(l.amount) / t.t from lines l, total t where t.t > 0 group by lower(l.category), t.t
  union all
  select null, 1 from total where t <= 0
$$;

/**
 * The people on an invoice's work and each one's share: the finished visits it bills, else its
 * job's finished visits not billed on an invoice of their own. A share is the visits a person was on
 * over all the people-visits. Subs aren't in it.
 */
create function private.invoice_crew_shares(p_invoice uuid) returns table (user_id uuid, share numeric)
language sql stable security definer set search_path = '' as $$
  with inv as (select i.id, i.company_id, i.job_id from public.invoices i where i.id = p_invoice),
  billed as (select v.id from public.visits v, inv where v.invoice_id = inv.id and v.status = 'completed'),
  work as (
    select id from billed
    union all
    select v.id from public.visits v, inv
    where not exists (select 1 from billed) and inv.job_id is not null and v.job_id = inv.job_id and v.status = 'completed' and v.invoice_id is null
  ),
  people as (
    select p.person
    from work cross join inv cross join lateral private.visit_people(work.id) as p(person)
    join public.memberships m on m.user_id = p.person and m.company_id = inv.company_id and m.role <> 'subcontractor'
  )
  select person, count(*)::numeric / sum(count(*)) over () from people group by person
$$;

/** The share of an invoice's money that isn't tax. */
create function private.invoice_pretax(p_invoice uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when i.total > 0 then greatest(i.total - coalesce(i.tax_amount, 0), 0) / i.total else 1 end
  from public.invoices i where i.id = p_invoice
$$;

/** The won quote an invoice is part of: its job's, or the one it's the deposit invoice of. */
create function private.invoice_quote(p_invoice uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select j.quote_id from public.invoices i join public.jobs j on j.id = i.job_id where i.id = p_invoice),
    (select q.id from public.quotes q where q.deposit_invoice_id = p_invoice limit 1)
  )
$$;

/** The day commission is earned on: `p_day`, or the first day after it the person isn't marked paid for. */
create function private.commission_day(p_company uuid, p_user uuid, p_day date) returns date
language plpgsql stable security definer set search_path = '' as $$
declare v_day date := p_day;
begin
  for i in 1..400 loop
    exit when not private.paid_for(p_company, p_user, v_day);
    v_day := v_day + 1;
  end loop;
  return v_day;
end $$;

/** "Invoice #12 · Jane Smith". */
create function private.commission_label(p_kind text, p_number bigint, p_client uuid) returns text
language sql stable security definer set search_path = '' as $$
  select left(p_kind || coalesce(' #' || p_number, '') || coalesce(' · ' || (select c.display_name from public.clients c where c.id = p_client), ''), 300)
$$;

/** Takes back what's left of entries (by person, kind, category and rate) as entries of `p_event`. */
create function private.commission_take_back(p_rows public.commission_entries[], p_event text, p_day date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.commission_entries (company_id, user_id, basis, event, quote_id, invoice_id, payment_id, label, category, base, share, percent, amount, earned_on)
  select e.company_id, e.user_id, e.basis, p_event, e.quote_id, e.invoice_id, e.payment_id, e.label, e.category,
         -sum(e.base), min(e.share), e.percent, -sum(e.amount), private.commission_day(e.company_id, e.user_id, p_day)
  from unnest(p_rows) e
  group by e.company_id, e.user_id, e.basis, e.quote_id, e.invoice_id, e.payment_id, e.label, e.category, e.percent
  having sum(e.amount) <> 0;
end $$;

/** What a sale earned (as it was won) that hasn't been taken back: what a refund or write-off may still take. */
create function private.commission_sale_left(p_quote uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select greatest(coalesce(sum(e.amount), 0), 0) from public.commission_entries e where e.quote_id = p_quote and e.basis = 'sold'
$$;

-- ---------------------------------------------------------------------------------------------
-- Earning it
-- ---------------------------------------------------------------------------------------------

/** A payment's commission: the crew's on paid work, and the sale's as it's paid for, or taken back on a refund. */
create function private.commission_earn_payment(p public.payments) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.invoices;
  v_tz text;
  v_day date;
  v_base numeric;
  v_event text := case when p.amount < 0 then 'refund' else 'paid' end;
  v_label text;
  v_sale public.commission_sales;
  v_pct numeric;
  v_amount numeric;
  v_part numeric;
  v_have numeric;
  c record;
  w record;
begin
  if p.invoice_id is null then return; end if;
  select * into v_inv from public.invoices where id = p.invoice_id;
  if not found then return; end if;
  select coalesce(timezone, 'UTC') into v_tz from public.companies where id = p.company_id;
  v_day := (p.received_at at time zone v_tz)::date;
  v_base := round((p.amount - coalesce(p.tip_amount, 0)) * private.invoice_pretax(v_inv.id), 2);
  if v_base = 0 then return; end if;
  v_label := private.commission_label('Invoice', v_inv.number, v_inv.client_id);

  -- Paid work, split among the people on its visits.
  for w in select * from private.invoice_crew_shares(v_inv.id) loop
    for c in select * from private.invoice_categories(v_inv.id) loop
      v_pct := private.commission_rate(p.company_id, w.user_id, 'paid', c.category);
      continue when coalesce(v_pct, 0) = 0;
      v_part := round(v_base * c.weight, 2);
      v_amount := round(v_base * c.weight * w.share * v_pct / 100, 2);
      if v_amount < 0 then
        -- A refund takes back no more than they still have from this invoice (nothing, when it was paid before their rate).
        select coalesce(sum(e.amount), 0) into v_have from public.commission_entries e
        where e.invoice_id = v_inv.id and e.user_id = w.user_id and e.basis = 'paid' and e.category is not distinct from c.category;
        if v_amount < -greatest(v_have, 0) then
          v_amount := -greatest(v_have, 0);
          v_part := round(v_amount * 100 / v_pct / w.share, 2);
        end if;
      end if;
      continue when v_amount = 0;
      insert into public.commission_entries (company_id, user_id, basis, event, invoice_id, payment_id, label, category, base, share, percent, amount, earned_on)
      values (p.company_id, w.user_id, 'paid', v_event, v_inv.id, p.id, v_label, c.category, v_part, round(w.share, 6), v_pct, v_amount,
              private.commission_day(p.company_id, w.user_id, v_day));
    end loop;
  end loop;

  -- Sold work: earned as it's paid for, or (earned as it was won) taken back on a refund.
  select s.* into v_sale from public.commission_sales s where s.quote_id = private.invoice_quote(v_inv.id);
  if not found then return; end if;
  if v_sale.earned = 'paid' then
    for c in select * from private.invoice_categories(v_inv.id) loop
      v_pct := private.commission_rate(p.company_id, v_sale.user_id, 'sold', c.category);
      continue when coalesce(v_pct, 0) = 0;
      v_part := round(v_base * c.weight, 2);
      v_amount := round(v_base * c.weight * v_pct / 100, 2);
      if v_amount < 0 then
        select coalesce(sum(e.amount), 0) into v_have from public.commission_entries e
        where e.quote_id = v_sale.quote_id and e.invoice_id = v_inv.id and e.basis = 'sold' and e.category is not distinct from c.category;
        if v_amount < -greatest(v_have, 0) then
          v_amount := -greatest(v_have, 0);
          v_part := round(v_amount * 100 / v_pct, 2);
        end if;
      end if;
      continue when v_amount = 0;
      insert into public.commission_entries (company_id, user_id, basis, event, quote_id, invoice_id, payment_id, label, category, base, percent, amount, earned_on)
      values (p.company_id, v_sale.user_id, 'sold', v_event, v_sale.quote_id, v_inv.id, p.id, v_label, c.category, v_part, v_pct, v_amount,
              private.commission_day(p.company_id, v_sale.user_id, v_day));
    end loop;
  elsif p.amount < 0 and v_sale.base > 0 and v_sale.amount <> 0 then
    v_pct := round(v_sale.amount / v_sale.base * 100, 3);
    v_amount := round(v_base * v_sale.amount / v_sale.base, 2);
    v_have := private.commission_sale_left(v_sale.quote_id);
    if v_amount < -v_have then
      v_amount := -v_have;
      v_base := round(v_amount * v_sale.base / v_sale.amount, 2);
    end if;
    if v_amount <> 0 then
      insert into public.commission_entries (company_id, user_id, basis, event, quote_id, invoice_id, payment_id, label, base, percent, amount, earned_on)
      values (p.company_id, v_sale.user_id, 'sold', 'refund', v_sale.quote_id, v_inv.id, p.id, v_label, v_base, v_pct, v_amount,
              private.commission_day(p.company_id, v_sale.user_id, v_day));
    end if;
  end if;
end $$;

create function private.commission_payments() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_rows public.commission_entries[];
begin
  if tg_op = 'UPDATE' and new.amount = old.amount and new.tip_amount = old.tip_amount and new.invoice_id is not distinct from old.invoice_id then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    select array_agg(e) into v_rows from public.commission_entries e where e.payment_id = old.id;
    if v_rows is not null then
      perform private.commission_take_back(v_rows, 'payment_removed', private.company_today(old.company_id));
    end if;
  end if;
  if tg_op <> 'DELETE' then
    perform private.commission_earn_payment(new);
  end if;
  return null;
end $$;
create trigger commissions after insert or update of amount, tip_amount, invoice_id or delete on public.payments
  for each row execute function private.commission_payments();

/** A quote won: who it's credited to and when it's earned, and (earned as it's won) its commission. Going back: taken back. */
create function private.commission_quotes() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_won boolean := new.status in ('approved', 'converted');
  v_was boolean := tg_op = 'UPDATE' and old.status in ('approved', 'converted');
  v_user uuid;
  v_earned text;
  v_tz text;
  v_day date;
  v_base numeric;
  v_label text;
  v_pct numeric;
  v_amount numeric;
  v_total numeric := 0;
  v_rows public.commission_entries[];
  c record;
begin
  if coalesce(new.is_template, false) then return null; end if;
  if v_won and not v_was then
    if exists (select 1 from public.commission_sales where quote_id = new.id) then return null; end if;
    v_user := coalesce(new.salesperson_id, new.created_by);
    if v_user is null or not exists (select 1 from public.memberships m where m.company_id = new.company_id and m.user_id = v_user and m.role <> 'subcontractor') then
      return null;
    end if;
    select coalesce((select s.sold_earned from public.commission_settings s where s.company_id = new.company_id), 'sold') into v_earned;
    select coalesce(timezone, 'UTC') into v_tz from public.companies where id = new.company_id;
    v_day := (coalesce(new.approved_at, now()) at time zone v_tz)::date;
    v_base := greatest(coalesce(new.total, 0) - coalesce(new.tax_amount, 0), 0);
    v_label := private.commission_label('Quote', new.number, new.client_id);
    if v_earned = 'sold' and v_base > 0 then
      for c in select * from private.quote_categories(new.id) loop
        v_pct := private.commission_rate(new.company_id, v_user, 'sold', c.category);
        continue when coalesce(v_pct, 0) = 0;
        v_amount := round(v_base * c.weight * v_pct / 100, 2);
        continue when v_amount = 0;
        insert into public.commission_entries (company_id, user_id, basis, event, quote_id, label, category, base, percent, amount, earned_on)
        values (new.company_id, v_user, 'sold', 'sold', new.id, v_label, c.category, round(v_base * c.weight, 2), v_pct, v_amount,
                private.commission_day(new.company_id, v_user, v_day));
        v_total := v_total + v_amount;
      end loop;
    end if;
    insert into public.commission_sales (quote_id, company_id, user_id, earned, base, amount, won_on)
    values (new.id, new.company_id, v_user, v_earned, v_base, v_total, v_day);
  elsif v_was and not v_won and new.status <> 'archived' then
    -- Back to draft, sent or lost: what the sale earned (and anything taken back from it) nets to nothing.
    select array_agg(e) into v_rows from public.commission_entries e where e.quote_id = new.id and e.basis = 'sold';
    if v_rows is not null then
      perform private.commission_take_back(v_rows, 'unsold', private.company_today(new.company_id));
    end if;
    delete from public.commission_sales where quote_id = new.id;
  end if;
  return null;
end $$;
create trigger commissions after insert or update of status on public.quotes
  for each row execute function private.commission_quotes();

/** A write-off takes back the sale's commission on what's written off; paid after all, or undone, it's given back. */
create function private.commission_invoices() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_sale public.commission_sales;
  v_tz text;
  v_base numeric;
  v_amount numeric;
  v_rows public.commission_entries[];
begin
  if new.status = old.status then return null; end if;
  if new.status = 'written_off' then
    select s.* into v_sale from public.commission_sales s where s.quote_id = private.invoice_quote(new.id);
    if not found or v_sale.earned <> 'sold' or v_sale.base <= 0 or v_sale.amount = 0 then return null; end if;
    select coalesce(timezone, 'UTC') into v_tz from public.companies where id = new.company_id;
    v_base := -round(greatest(new.total - coalesce(new.amount_paid, 0), 0) * private.invoice_pretax(new.id), 2);
    v_amount := round(v_base * v_sale.amount / v_sale.base, 2);
    -- Never more than the sale still has (refunds may have taken some back already).
    if v_amount < -private.commission_sale_left(v_sale.quote_id) then
      v_amount := -private.commission_sale_left(v_sale.quote_id);
      v_base := round(v_amount * v_sale.base / v_sale.amount, 2);
    end if;
    if v_amount = 0 then return null; end if;
    insert into public.commission_entries (company_id, user_id, basis, event, quote_id, invoice_id, label, base, percent, amount, earned_on)
    values (new.company_id, v_sale.user_id, 'sold', 'written_off', v_sale.quote_id, new.id, private.commission_label('Invoice', new.number, new.client_id),
            v_base, round(v_sale.amount / v_sale.base * 100, 3), v_amount,
            private.commission_day(new.company_id, v_sale.user_id, (coalesce(new.written_off_at, now()) at time zone v_tz)::date));
  elsif old.status = 'written_off' then
    select array_agg(e) into v_rows from public.commission_entries e where e.invoice_id = new.id and e.event in ('written_off', 'write_off_undone');
    if v_rows is not null then
      perform private.commission_take_back(v_rows, 'write_off_undone', private.company_today(new.company_id));
    end if;
  end if;
  return null;
end $$;
create trigger commissions after update of status on public.invoices
  for each row execute function private.commission_invoices();

-- ---------------------------------------------------------------------------------------------
-- Paid with the pay period
-- ---------------------------------------------------------------------------------------------

/** The person's commission a period pays: earned on a day in it and not paid yet, or paid with it. */
create function private.period_commission(p_period uuid, p_user uuid) returns table (id uuid, amount numeric)
language sql stable security definer set search_path = '' as $$
  select e.id, e.amount
  from public.commission_entries e join public.pay_periods pp on pp.id = p_period
  where e.company_id = pp.company_id and e.user_id = p_user
    and ((e.pay_period_id is null and e.earned_on between pp.starts_on and pp.ends_on) or e.pay_period_id = p_period)
$$;

-- A line marked paid carries the commission the database counts for it.
create function private.pay_line_commission() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_total numeric;
begin
  if new.paid_at is null then return new; end if;
  select coalesce(sum(x.amount), 0) into v_total from private.period_commission(new.period_id, new.user_id) x;
  if v_total <> new.commission_amount then
    raise exception 'Their commission for this period has changed since you looked (it''s now %). Look again, then mark them paid.', '$' || to_char(v_total, 'FM999,999,990.00')
      using errcode = '22023';
  end if;
  return new;
end $$;
create trigger commission_pay before insert or update on public.pay_period_lines for each row execute function private.pay_line_commission();

-- Marked paid: their commission in the period is paid with it. Taken back or gone: owed again.
create function private.pay_line_commission_paid() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and old.paid_at is not null and new.paid_at is null) then
    update public.commission_entries set pay_period_id = null where pay_period_id = old.period_id and user_id = old.user_id;
  end if;
  if tg_op <> 'DELETE' and new.paid_at is not null then
    update public.commission_entries e set pay_period_id = new.period_id
    where e.id in (select x.id from private.period_commission(new.period_id, new.user_id) x) and e.pay_period_id is null;
  end if;
  return null;
end $$;
create trigger commission_paid after insert or update or delete on public.pay_period_lines for each row execute function private.pay_line_commission_paid();

revoke all on function private.commission_rate(uuid, uuid, text, text), private.invoice_categories(uuid), private.quote_categories(uuid),
  private.invoice_crew_shares(uuid), private.invoice_pretax(uuid), private.invoice_quote(uuid), private.commission_day(uuid, uuid, date),
  private.commission_label(text, bigint, uuid), private.commission_take_back(public.commission_entries[], text, date), private.commission_sale_left(uuid),
  private.commission_earn_payment(public.payments), private.commission_payments(), private.commission_quotes(), private.commission_invoices(),
  private.period_commission(uuid, uuid), private.pay_line_commission(), private.pay_line_commission_paid() from public;

-- The new policies look the person's companies up once per query, as every other policy does.
select private.fold_member_checks();

notify pgrst, 'reload schema';
