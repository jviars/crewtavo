-- Database tests for system line kinds: a price set on site is a kind of quote line, and a change
-- order's discount is a kind of job line, so translated or renamed text never decides what the line is.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_lk;
grant usage on schema t_lk to authenticated, service_role;
create function t_lk.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_lk.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
grant execute on all functions in schema t_lk to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('e8a20000-0000-0000-0000-000000000001', 'linnea@line-kinds.test', '{"full_name": "Linnea Kinds"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8a20000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Line Kinds Roofing', 'general') as co \gset
insert into public.clients (company_id, display_name) values (:'co', 'Robin Homeowner') returning id as client \gset

-- A row written the old way (no kind) is adopted as the adjustment it already acted as; once it has
-- the kind, translated or renamed text is only text.
insert into public.quotes (company_id, client_id, title, status) values (:'co', :'client', 'Roof', 'sent') returning id as quote \gset
insert into public.quote_line_items (company_id, quote_id, name, service_id, formula, quantity, unit_price)
values (:'co', :'quote', 'Price adjustment', null, null, 1, 150)
returning id as adjustment \gset
select t_lk.check((select kind = 'site_adjustment' from public.quote_line_items where id = :'adjustment'), 'a price adjustment written the old way gets its kind');
update public.quote_line_items set name = 'Ajuste de precio' where id = :'adjustment';
select t_lk.check((select kind = 'site_adjustment' from public.quote_line_items where id = :'adjustment'), 'and keeps it when the words change');
select t_lk.expect_error(format('update public.quote_line_items set kind = %L where id = %L', 'made_up', :'adjustment'), 'line kinds are only the system''s');
commit;

-- The fill itself is private, so the tests run it as the migration does. It cannot know a row whose
-- words were already changed, but fills one still written the old way.
update public.quote_line_items set kind = null where id = :'adjustment';
select private.fill_line_kinds() as filled_kinds \gset
select t_lk.check((select kind is null from public.quote_line_items where id = :'adjustment'), 'the one-time fill leaves a row whose words already changed alone');
update public.quote_line_items set name = 'Price adjustment' where id = :'adjustment';
select private.fill_line_kinds() as refilled_kinds \gset
select t_lk.check((select kind = 'site_adjustment' from public.quote_line_items where id = :'adjustment'), 'but fills one still written the old way');

-- A range already out keeps its lines as jsonb; the same rows there are marked too.
update public.quotes set range_lines = jsonb_build_array(
  jsonb_build_object('id', 'snap-adjustment', 'service_id', null, 'name', 'Price adjustment', 'formula', null),
  jsonb_build_object('id', 'snap-service', 'service_id', 'e8a20000-0000-0000-0000-0000000000aa', 'name', 'Price adjustment', 'formula', null),
  jsonb_build_object('id', 'snap-renamed', 'service_id', null, 'name', 'Ajuste de precio', 'formula', null)
) where id = :'quote';
select private.fill_line_kinds();
select t_lk.check((select range_lines -> 0 ->> 'kind' = 'site_adjustment' from public.quotes where id = :'quote')
  and (select not range_lines -> 1 ? 'kind' and not range_lines -> 2 ? 'kind' from public.quotes where id = :'quote'),
  'a range snapshot written the old way gets the kind, without guessing at lines whose words already changed');
update public.quote_line_items set name = 'Ajuste de precio' where id = :'adjustment';

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8a20000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.duplicate_quote(:'quote') as copied_quote \gset
select t_lk.check((select count(*) = 1 from public.quote_line_items where quote_id = :'copied_quote' and kind = 'site_adjustment'),
  'a copied quote keeps the adjustment''s kind, so its translated words are still only text');
commit;

-- A change order's discount knows the quote it came from as it is inserted, without finding it by
-- its English label afterwards.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8a20000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
insert into public.quotes (company_id, client_id, title) values (:'co', :'client', 'Roof') returning id as base_quote \gset
insert into public.quote_line_items (company_id, quote_id, name, quantity, unit_price) values (:'co', :'base_quote', 'Roof', 1, 1000);
update public.quotes set status = 'approved', approved_at = now() where id = :'base_quote';
select public.convert_quote_to_job(:'base_quote') as job \gset
insert into public.quotes (company_id, client_id, title, change_order_for, discount_amount) values (:'co', :'client', 'Add gutters', :'job', 10) returning id as change_quote \gset
insert into public.quote_line_items (company_id, quote_id, name, quantity, unit_price, taxable) values (:'co', :'change_quote', 'Gutters', 1, 100, true);
update public.quotes set status = 'approved', approved_at = now() where id = :'change_quote';
select t_lk.check((select count(*) = 1 from public.job_line_items where job_id = :'job' and source_quote_id = :'change_quote' and kind = 'change_order_discount' and unit_price < 0),
  'its discount is marked by kind and keyed to the change order as it lands');
update public.quotes set status = 'sent' where id = :'change_quote';
update public.quotes set status = 'approved', approved_at = now() where id = :'change_quote';
select t_lk.check((select count(*) = 1 from public.job_line_items where job_id = :'job' and source_quote_id = :'change_quote' and kind = 'change_order_discount' and unit_price < 0),
  'approved again, the same marked line is put back once');
commit;

\echo 'All line kind tests passed.'
