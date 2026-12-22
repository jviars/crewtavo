-- Database tests for 20261224103000_part_paid_draft_is_sent.sql: an invoice sent with part of it
-- paid already says it was sent, once, and one paid in full on the way out says only that it's paid.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tppd;
grant usage on schema tppd to authenticated;
create function tppd.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
-- What the timeline says happened to an invoice, as "sent paid".
create function tppd.said(p_invoice uuid) returns text language sql as $$
  select coalesce(string_agg(replace(verb, 'invoice.', ''), ' ' order by verb desc), '') from public.activity
  where subject_id = p_invoice and verb in ('invoice.sent', 'invoice.paid', 'invoice.overdue')
$$;
grant execute on all functions in schema tppd to authenticated;

\set hal 'ce560000-0000-0000-0000-000000000001'
insert into auth.users (id, email, raw_user_meta_data) values (:'hal', 'hal@hollis-paving.test', '{"full_name": "Hal Hollis"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'hal', 'role', 'authenticated')::text, true);
select public.create_company('Hollis Paving', 'lawn_exterior', 'America/Chicago') as co \gset
insert into public.clients (company_id, display_name) values (:'co', 'June Park') returning id as june \gset

insert into public.invoices (company_id, client_id, subject) values (:'co', :'june', 'Part paid') returning id as part \gset
insert into public.invoices (company_id, client_id, subject) values (:'co', :'june', 'Paid whole') returning id as whole \gset
insert into public.invoices (company_id, client_id, subject) values (:'co', :'june', 'Nothing paid') returning id as plain \gset
insert into public.invoice_line_items (company_id, invoice_id, name, quantity, unit_price)
  select :'co', id, 'Patch', 1, 1000 from public.invoices where id in (:'part', :'whole', :'plain');
insert into public.payments (company_id, invoice_id, client_id, amount, method) values (:'co', :'part', :'june', 400, 'check'), (:'co', :'whole', :'june', 1000, 'check');
select tppd.check((select bool_and(status = 'draft') from public.invoices where id in (:'part', :'whole')) and tppd.said(:'part') = '', 'a payment on a draft leaves it a draft, and says nothing was sent');

update public.invoices set status = 'sent' where id in (:'part', :'whole', :'plain');
select tppd.check((select status = 'partially_paid' from public.invoices where id = :'part') and tppd.said(:'part') = 'sent', 'sent with part of it paid, it says it was sent');
select tppd.check((select status = 'paid' from public.invoices where id = :'whole') and tppd.said(:'whole') = 'paid', 'sent with all of it paid, it says only that it''s paid');
select tppd.check((select status = 'sent' from public.invoices where id = :'plain') and tppd.said(:'plain') = 'sent', 'sent with nothing paid, it says it was sent, as before');

-- Part paid later, it was sent already.
insert into public.payments (company_id, invoice_id, client_id, amount, method) values (:'co', :'plain', :'june', 250, 'cash'), (:'co', :'part', :'june', 100, 'cash');
select tppd.check((select status = 'partially_paid' from public.invoices where id = :'plain') and tppd.said(:'plain') = 'sent' and tppd.said(:'part') = 'sent', 'a part payment on an invoice already sent doesn''t say it was sent again');
commit;

\echo 'All part-paid draft tests passed.'
