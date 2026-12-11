-- Cash or a check a crew takes on site (apps/api/src/routes/fieldPay.ts) is written by the server,
-- with its own key, because crews can't write payments themselves. The rule that a payment recorded
-- by hand stays within what its invoice owes (20261112000450_payments_within_balance.sql) only
-- looked at who was signed in to the database, so it let the server's write through: the route
-- checked the balance itself, and two phones recording the same visit's cash at the same moment
-- both passed that check and paid the invoice twice.
--
-- A payment is recorded by hand when a person is signed in, or when the server adds it for the
-- person it names (payments.recorded_by). Both are now held to the balance, one at a time for an
-- invoice. What Stripe records (always with recorded_by null: money that has already moved) goes in
-- as before.

create or replace function private.payment_balance_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_balance numeric;
  v_more numeric;
begin
  if new.invoice_id is null or new.amount <= 0 then
    return new;
  end if;
  -- Not by hand: the server, recording money that has already moved.
  if (select auth.uid()) is null and not (tg_op = 'INSERT' and new.recorded_by is not null) then
    return new;
  end if;
  -- A change that doesn't add to what its invoice has been paid.
  if tg_op = 'UPDATE' and new.invoice_id is not distinct from old.invoice_id and new.amount <= old.amount then
    return new;
  end if;
  -- One at a time for an invoice: a payment recorded a moment before this one, and still being
  -- saved, is waited for here and counted in the balance. Stripe's own payments don't wait on this.
  select balance_due into v_balance from public.invoices
   where id = new.invoice_id and company_id = new.company_id
     for no key update;
  if not found then
    return new;
  end if;
  -- Sent twice with the id the form made: the primary key turns it down.
  if tg_op = 'INSERT' and exists (select 1 from public.payments where id = new.id) then
    return new;
  end if;
  v_more := new.amount - case when tg_op = 'UPDATE' and new.invoice_id is not distinct from old.invoice_id then greatest(old.amount, 0) else 0 end;
  if v_balance <= 0 then
    raise exception 'Nothing is left to pay on this invoice. Check its payments: this one may already be recorded' using errcode = '22023';
  elsif v_more > v_balance then
    raise exception 'That''s more than the % still owed on this invoice. Check its payments: one may have just been recorded',
      to_char(v_balance, 'FM999,999,990.00') using errcode = '22023';
  end if;
  return new;
end $$;
