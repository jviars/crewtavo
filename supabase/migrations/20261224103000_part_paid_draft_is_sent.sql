-- A draft invoice sent with part of it paid already goes straight from draft to partially_paid
-- (private.invoice_totals), so nothing said it was sent: no line on its timeline, and no rule that
-- starts on "An invoice is sent". Tavo's record_payment does this on purpose, recording a payment
-- before it marks the draft sent, so a payment that's refused leaves the draft as it was; an invoice
-- with a payment on it sent from its own page did too.
--
-- Only part paid. One paid in full on the way out has its "paid" event, which is what matters then,
-- and is how autopay's own drafts go out.
--
-- supabase/tests/part_paid_draft_is_sent_test.sql covers it.

-- As in 20261125100120_office_words_in_the_business_country.sql otherwise.
create or replace function private.activity_invoices() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_client text := private.client_name(new.client_id);
  v_data jsonb := jsonb_build_object('number', new.number, 'total', new.total, 'balance_due', new.balance_due,
    'autopay', exists (select 1 from public.autopay_charges a where a.invoice_id = new.id and a.status <> 'called_off'));
  v_credit boolean := coalesce(new.amount_paid, 0) = 0 and coalesce(new.credit_amount, 0) > 0;
begin
  if (tg_op = 'INSERT' and new.status <> 'draft') or (tg_op = 'UPDATE' and new.status is distinct from old.status) then
    case new.status
      when 'sent', 'partially_paid' then
        if (tg_op = 'INSERT' and new.status = 'sent') or (tg_op = 'UPDATE' and old.status = 'draft') then
          perform private.emit(new.company_id, 'invoice.sent', 'invoice', new.id, format('Invoice #%s sent to %s (%s)', new.number, v_client, private.money_in(new.total, private.company_currency(new.company_id))), v_data);
        end if;
      when 'paid' then
        perform private.emit(new.company_id, 'invoice.paid', 'invoice', new.id,
          case
            when v_credit then format('Invoice #%s for %s covered by a referral credit', new.number, v_client)
            when coalesce(new.amount_paid, 0) = 0 then format('Invoice #%s for %s had nothing to pay', new.number, v_client)
            else format('Invoice #%s paid by %s (%s)', new.number, v_client, private.money_in(new.total, private.company_currency(new.company_id))) end,
          v_data || jsonb_build_object('amount_paid', coalesce(new.amount_paid, 0), 'covered_by_credit', v_credit));
      when 'overdue' then
        -- Not for one owed again after being paid: the hourly run raises it the next day.
        if (tg_op = 'INSERT' or old.status <> 'written_off') and not new.past_due_notice_pending then
          perform private.emit(new.company_id, 'invoice.overdue', 'invoice', new.id, format('Invoice #%s for %s is past due (%s owing)', new.number, v_client, private.money_in(new.balance_due, private.company_currency(new.company_id))), v_data);
        end if;
      when 'written_off' then
        perform private.emit(new.company_id, 'invoice.written_off', 'invoice', new.id, format('Invoice #%s for %s written off (%s)', new.number, v_client, private.money_in(new.balance_due, private.company_currency(new.company_id))), v_data);
      else null;
    end case;
  end if;
  return null;
end $$;
