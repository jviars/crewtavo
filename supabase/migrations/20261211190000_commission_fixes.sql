-- Commission, where it came out wrong (20261211140000_commissions.sql):
--
--   * A tip was taken off twice. payments.amount is what went to the invoice; the tip is beside it
--     (tip_amount), never in it. Commission was worked out on amount less the tip, so $300 paid with
--     a $30 tip earned on $270, and a payment that was only a tip earned a minus.
--   * A refund was worked out at today's rates, for today's people on the visits. It now takes back
--     the share of what each person holds from the invoice that the refund is of what's been paid
--     on it, at the rates it was earned at: also from someone whose rate has changed or gone, or
--     who's no longer on the visits.
--   * Sold work earned as the quote is won: a refund, then a write-off of what it left owed, took
--     the commission on that money back twice. What a write-off holds back is now worked out from
--     where the invoice stands (the commission on what's written off, less what refunds on it took),
--     each time its status or what's been paid on it changes. So an invoice paid after all gives it
--     back however its status came to change (the trigger fired only when status was in the UPDATE,
--     and a payment changes it from a trigger), one partly paid gives that part back, and a payment
--     after a refund gives back what the refund took, up to the commission on that payment.
--   * Paid work: money paid before anyone had finished a visit (a deposit, a month paid ahead)
--     found nobody to split it among and was never earned. It now waits (commission_waiting) and is
--     earned when the first visit it's for is finished, at the rates of that day, by the people on
--     the visits finished then; less the share of it refunded meanwhile.
--
-- supabase/tests/commissions_test.sql covers each.

-- ---------------------------------------------------------------------------------------------
-- Payments waiting for their work
-- ---------------------------------------------------------------------------------------------

create table public.commission_waiting (
  payment_id uuid primary key references public.payments (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  invoice_id uuid not null,
  created_at timestamptz not null default now(),
  foreign key (company_id, invoice_id) references public.invoices (company_id, id) on delete cascade
);
create index commission_waiting_invoice_idx on public.commission_waiting (invoice_id);
create index commission_waiting_company_idx on public.commission_waiting (company_id);
comment on table public.commission_waiting is 'Payments that came in before any visit they pay for was finished, while the business pays commission on paid work: earned when the first one is (private.commission_earn_waiting).';

alter table public.commission_waiting enable row level security;
create policy commission_waiting_office on public.commission_waiting for select to authenticated
  using (private.has_role(company_id, '{owner,admin,office}') and private.has_perm(company_id, 'job_costs'));
revoke all on public.commission_waiting from anon, authenticated;
-- Written only by the database, as payments come in and visits are finished.
grant select on public.commission_waiting to authenticated;
grant select, insert, update, delete on public.commission_waiting to service_role;

-- ---------------------------------------------------------------------------------------------
-- Taking back, share by share
-- ---------------------------------------------------------------------------------------------

/** Takes back what's left of entries (by person, kind, category, share and rate) as entries of `p_event`. */
create or replace function private.commission_take_back(p_rows public.commission_entries[], p_event text, p_day date) returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.commission_entries (company_id, user_id, basis, event, quote_id, invoice_id, payment_id, label, category, base, share, percent, amount, earned_on)
  select e.company_id, e.user_id, e.basis, p_event, e.quote_id, e.invoice_id, e.payment_id, e.label, e.category,
         -sum(e.base), e.share, e.percent, -sum(e.amount), private.commission_day(e.company_id, e.user_id, p_day)
  from unnest(p_rows) e
  group by e.company_id, e.user_id, e.basis, e.quote_id, e.invoice_id, e.payment_id, e.label, e.category, e.share, e.percent
  having sum(e.amount) <> 0;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Earning it
-- ---------------------------------------------------------------------------------------------

/**
 * Paid work: `p_base` of a payment (before tax) split among the people on its invoice's finished
 * visits, earned on `p_day`. False when nobody is on them yet.
 */
create function private.commission_earn_crew(p public.payments, p_inv public.invoices, p_base numeric, p_day date) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_label text := private.commission_label('Invoice', p_inv.number, p_inv.client_id);
  v_pct numeric;
  v_amount numeric;
  v_anyone boolean := false;
  c record;
  w record;
begin
  for w in select * from private.invoice_crew_shares(p_inv.id) loop
    v_anyone := true;
    for c in select * from private.invoice_categories(p_inv.id) loop
      v_pct := private.commission_rate(p.company_id, w.user_id, 'paid', c.category);
      continue when coalesce(v_pct, 0) = 0;
      v_amount := round(p_base * c.weight * w.share * v_pct / 100, 2);
      continue when v_amount = 0;
      insert into public.commission_entries (company_id, user_id, basis, event, invoice_id, payment_id, label, category, base, share, percent, amount, earned_on)
      values (p.company_id, w.user_id, 'paid', 'paid', p_inv.id, p.id, v_label, c.category, round(p_base * c.weight, 2), round(w.share, 6), v_pct, v_amount,
              private.commission_day(p.company_id, w.user_id, p_day));
    end loop;
  end loop;
  return v_anyone;
end $$;

/** A payment's commission: the crew's on paid work, and the sale's as it's paid for, or taken back on a refund. */
create or replace function private.commission_earn_payment(p public.payments) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.invoices;
  v_tz text;
  v_day date;
  v_base numeric;
  v_label text;
  v_sale public.commission_sales;
  v_pct numeric;
  v_amount numeric;
  v_part numeric;
  v_have numeric;
  v_others numeric;
  v_back numeric;
  c record;
  g record;
begin
  if p.invoice_id is null then return; end if;
  select * into v_inv from public.invoices where id = p.invoice_id;
  if not found then return; end if;
  select coalesce(timezone, 'UTC') into v_tz from public.companies where id = p.company_id;
  v_day := (p.received_at at time zone v_tz)::date;
  -- p.amount is what went to the invoice. A tip is beside it (tip_amount), never in it.
  v_base := round(p.amount * private.invoice_pretax(v_inv.id), 2);
  if v_base = 0 then return; end if;
  v_label := private.commission_label('Invoice', v_inv.number, v_inv.client_id);
  select s.* into v_sale from public.commission_sales s where s.quote_id = private.invoice_quote(v_inv.id);

  if p.amount < 0 then
    -- A refund gives back this share of what's been paid on the invoice (all of it, when it's more).
    select coalesce(sum(x.amount), 0) into v_others from public.payments x where x.invoice_id = v_inv.id and x.id <> p.id;
    v_back := case when v_others > 0 then least(-p.amount / v_others, 1) else 1 end;
    -- So it takes back that share of what each person still holds from the invoice, at the share
    -- and rate it was earned at: the crew's, and the sale's when it's earned as it's paid for.
    -- Nothing from work paid for before anyone had a rate: nothing is held from it.
    for g in
      select e.user_id, e.basis, e.quote_id, e.category, e.share, e.percent, sum(e.base) as base, sum(e.amount) as amount
      from public.commission_entries e
      where e.invoice_id = v_inv.id
        and (e.basis = 'paid' or (e.basis = 'sold' and v_sale.earned = 'paid' and e.quote_id = v_sale.quote_id))
      group by e.user_id, e.basis, e.quote_id, e.category, e.share, e.percent
      having sum(e.amount) > 0
    loop
      -- All of it to the cent when all is given back, and never more than they hold.
      v_amount := case when v_back >= 1 then g.amount else least(round(g.base * v_back * g.share * g.percent / 100, 2), g.amount) end;
      continue when v_amount <= 0;
      insert into public.commission_entries (company_id, user_id, basis, event, quote_id, invoice_id, payment_id, label, category, base, share, percent, amount, earned_on)
      values (p.company_id, g.user_id, g.basis, 'refund', g.quote_id, v_inv.id, p.id, v_label, g.category, -round(g.base * v_back, 2), g.share, g.percent, -v_amount,
              private.commission_day(p.company_id, g.user_id, v_day));
    end loop;
    -- Sold work earned as it was won: the refund takes back the sale's commission on what it returns.
    if v_sale.earned = 'sold' and v_sale.base > 0 and v_sale.amount <> 0 then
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
    return;
  end if;

  -- Paid work, split among the people on its visits. With no visit finished yet (a deposit, work
  -- paid for ahead), it waits for the first one, while the business pays commission on paid work.
  if not private.commission_earn_crew(p, v_inv, v_base, v_day)
     and exists (select 1 from public.commission_rules r where r.company_id = p.company_id and r.basis = 'paid') then
    insert into public.commission_waiting (payment_id, company_id, invoice_id) values (p.id, p.company_id, v_inv.id)
    on conflict (payment_id) do nothing;
  end if;

  -- Sold work: earned as it's paid for.
  if v_sale.earned = 'paid' then
    for c in select * from private.invoice_categories(v_inv.id) loop
      v_pct := private.commission_rate(p.company_id, v_sale.user_id, 'sold', c.category);
      continue when coalesce(v_pct, 0) = 0;
      v_part := round(v_base * c.weight, 2);
      v_amount := round(v_base * c.weight * v_pct / 100, 2);
      continue when v_amount = 0;
      insert into public.commission_entries (company_id, user_id, basis, event, quote_id, invoice_id, payment_id, label, category, base, percent, amount, earned_on)
      values (p.company_id, v_sale.user_id, 'sold', 'paid', v_sale.quote_id, v_inv.id, p.id, v_label, c.category, v_part, v_pct, v_amount,
              private.commission_day(p.company_id, v_sale.user_id, v_day));
    end loop;
  elsif v_sale.earned = 'sold' and v_sale.base > 0 and v_sale.amount <> 0 then
    -- Earned as it was won, so a payment earns nothing more: but one that comes after a refund
    -- gives back what refunds on this invoice took from the sale, up to its commission on this
    -- money. What's still out: what the refunds received by then took, less what payments gave back.
    select coalesce(-sum(e.amount), 0) into v_have
    from public.commission_entries e join public.payments x on x.id = e.payment_id
    where e.quote_id = v_sale.quote_id and e.invoice_id = v_inv.id and e.basis = 'sold'
      and (x.amount > 0 or x.received_at <= p.received_at);
    v_amount := least(round(v_base * v_sale.amount / v_sale.base, 2), greatest(v_have, 0));
    if v_amount > 0 then
      insert into public.commission_entries (company_id, user_id, basis, event, quote_id, invoice_id, payment_id, label, base, percent, amount, earned_on)
      values (p.company_id, v_sale.user_id, 'sold', 'paid', v_sale.quote_id, v_inv.id, p.id, v_label, round(v_amount * v_sale.base / v_sale.amount, 2),
              round(v_sale.amount / v_sale.base * 100, 3), v_amount, private.commission_day(p.company_id, v_sale.user_id, v_day));
    end if;
  end if;
end $$;

/**
 * A payment that waited for its work, now that a visit is finished: earned on `p_day` by the people
 * on the invoice's finished visits. Refunds on the invoice since fell on all that was paid on it
 * alike, so it earns on what's left of it. Still waits while nobody on the team is on those visits.
 */
create function private.commission_earn_waiting(p_payment uuid, p_day date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  p public.payments;
  v_inv public.invoices;
  v_paid numeric;
  v_kept numeric;
  v_base numeric;
begin
  select * into p from public.payments where id = p_payment;
  select * into v_inv from public.invoices where id = p.invoice_id;
  if v_inv.id is null or p.amount <= 0 then
    delete from public.commission_waiting where payment_id = p_payment;
    return;
  end if;
  if not exists (select 1 from private.invoice_crew_shares(v_inv.id)) then return; end if;
  delete from public.commission_waiting where payment_id = p_payment;
  select coalesce(sum(x.amount) filter (where x.amount > 0), 0), coalesce(sum(x.amount), 0) into v_paid, v_kept
  from public.payments x where x.invoice_id = v_inv.id;
  if v_paid <= 0 or v_kept <= 0 then return; end if;
  v_base := round(p.amount * least(v_kept / v_paid, 1) * private.invoice_pretax(v_inv.id), 2);
  if v_base <= 0 then return; end if;
  perform private.commission_earn_crew(p, v_inv, v_base, p_day);
end $$;

-- A visit finished (or a finished one put on a job or an invoice): the payments waiting for it are earned.
create function private.commission_visit_done() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_day date;
  w record;
begin
  if tg_op = 'UPDATE' and old.status = 'completed' and new.invoice_id is not distinct from old.invoice_id and new.job_id is not distinct from old.job_id then
    return null;
  end if;
  for w in
    select cw.payment_id
    from public.commission_waiting cw join public.invoices i on i.id = cw.invoice_id
    where cw.company_id = new.company_id and (i.id = new.invoice_id or (new.job_id is not null and i.job_id = new.job_id))
    order by cw.created_at, cw.payment_id
  loop
    if v_day is null then
      select (coalesce(new.completed_at, now()) at time zone coalesce(c.timezone, 'UTC'))::date into v_day from public.companies c where c.id = new.company_id;
    end if;
    perform private.commission_earn_waiting(w.payment_id, v_day);
  end loop;
  return null;
end $$;
create trigger commissions after insert or update on public.visits
  for each row when (new.status = 'completed') execute function private.commission_visit_done();

create or replace function private.commission_payments() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_rows public.commission_entries[];
begin
  -- A tip changed is no change to what commission is worked out on.
  if tg_op = 'UPDATE' and new.amount = old.amount and new.invoice_id is not distinct from old.invoice_id then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    delete from public.commission_waiting where payment_id = old.id;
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

-- ---------------------------------------------------------------------------------------------
-- Write-offs
-- ---------------------------------------------------------------------------------------------

/**
 * What a write-off holds back from a sale earned as it was won: its commission on what's written
 * off, less what refunds on the invoice already took for that money, and never more than the sale
 * still has. Worked out from where the invoice stands each time its status or what's paid on it
 * changes, and the difference written down: more held back (written off, or a refund's money paid
 * again and so no longer covering it), or given back (paid after all, in full or in part, or the
 * write-off undone).
 */
create or replace function private.commission_invoices() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_sale public.commission_sales;
  v_tz text;
  v_want numeric := 0;
  v_held numeric;
  v_refunds numeric;
  v_change numeric;
begin
  if new.status <> 'written_off' and old.status <> 'written_off' then return null; end if;
  select s.* into v_sale from public.commission_sales s where s.quote_id = private.invoice_quote(new.id);
  if not found or v_sale.earned <> 'sold' or v_sale.base <= 0 or v_sale.amount = 0 then return null; end if;
  -- What this invoice's write-off holds back so far, and what refunds on it took (and payments
  -- after them gave back): the sale's entries for it without a payment, and with one.
  select coalesce(-sum(e.amount) filter (where e.payment_id is null), 0), coalesce(-sum(e.amount) filter (where e.payment_id is not null), 0)
    into v_held, v_refunds
  from public.commission_entries e
  where e.quote_id = v_sale.quote_id and e.invoice_id = new.id and e.basis = 'sold';
  if new.status = 'written_off' then
    v_want := greatest(
      round(round(greatest(new.total - coalesce(new.amount_paid, 0), 0) * private.invoice_pretax(new.id), 2) * v_sale.amount / v_sale.base, 2) - greatest(v_refunds, 0),
      0);
  end if;
  v_change := v_want - v_held;
  if v_change > 0 then
    v_change := least(v_change, private.commission_sale_left(v_sale.quote_id));
  end if;
  if v_change = 0 then return null; end if;
  select coalesce(timezone, 'UTC') into v_tz from public.companies where id = new.company_id;
  insert into public.commission_entries (company_id, user_id, basis, event, quote_id, invoice_id, label, base, percent, amount, earned_on)
  values (new.company_id, v_sale.user_id, 'sold', case when v_change > 0 then 'written_off' else 'write_off_undone' end, v_sale.quote_id, new.id,
          private.commission_label('Invoice', new.number, new.client_id),
          -round(v_change * v_sale.base / v_sale.amount, 2), round(v_sale.amount / v_sale.base * 100, 3), -v_change,
          private.commission_day(new.company_id, v_sale.user_id,
            case when old.status <> 'written_off' then (coalesce(new.written_off_at, now()) at time zone v_tz)::date else private.company_today(new.company_id) end));
  return null;
end $$;

-- However the status came to change: a payment changes it from invoice_totals, which a trigger
-- "of status" never sees.
drop trigger commissions on public.invoices;
create trigger commissions after update on public.invoices
  for each row when (old.status is distinct from new.status or old.amount_paid is distinct from new.amount_paid or old.total is distinct from new.total)
  execute function private.commission_invoices();

revoke all on function private.commission_earn_crew(public.payments, public.invoices, numeric, date), private.commission_earn_waiting(uuid, date),
  private.commission_visit_done() from public;

-- The new policy looks the person's companies up once per query, as every other policy does.
select private.fold_member_checks('public.commission_waiting');

notify pgrst, 'reload schema';
