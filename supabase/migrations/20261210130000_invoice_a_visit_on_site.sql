-- Getting paid on site (apps/api/src/routes/fieldPay.ts): a crew lead or field crew the business lets
-- take payments (Settings → Company, settings.field_payments) taps Get paid on a finished visit, and
-- the visit's invoice is made then, as the office's Create invoice makes it. Crews can't make invoices
-- themselves (the invoices rules keep that to the office), and create_invoice_for_job runs as the
-- person asking, with helpers only signed-in people may call, so the server can't call it with its
-- own key either. This makes it for the server, once the server has checked who's asking (the
-- business lets their role take payments, they're on the visit, autopay doesn't bill it): the
-- invoice the visit is billed on, a per-visit job's for its finished visits ('visits') or a one-off
-- job's final one ('standard'), by create_invoice_for_job's own rules. Only the server may call it.
--
-- supabase/tests/invoice_a_visit_on_site_test.sql covers it.

create function public.invoice_visit_on_site(p_visit uuid, p_kind text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v public.visits;
begin
  if p_kind is null or p_kind not in ('standard', 'visits') then
    raise exception 'Unknown invoice type' using errcode = '22023';
  end if;
  select * into v from public.visits where id = p_visit;
  if not found or v.job_id is null then
    raise exception 'Visit not found.' using errcode = 'P0002';
  end if;
  if v.status <> 'completed' then
    raise exception 'Complete the visit first.' using errcode = '22023';
  end if;
  return public.create_invoice_for_job(v.job_id, p_kind);
end $$;

revoke all on function public.invoice_visit_on_site(uuid, text) from public, anon, authenticated;
grant execute on function public.invoice_visit_on_site(uuid, text) to service_role;
