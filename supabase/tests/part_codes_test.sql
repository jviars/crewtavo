-- Database tests for part codes (20261211152000_part_codes.sql): a part's barcode, read by crews
-- through material_choices, put on by anyone on the team when it has none, changed only by those who
-- keep the price list, and one part's in a business. Run with scripts/test-db.sh.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_pc;
grant usage on schema t_pc to authenticated, service_role;
create function t_pc.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_pc.expect_error(p_sql text, p_what text, p_like text default null) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if p_like is not null and sqlerrm not like p_like then raise exception 'FAIL: % (wrong error: %)', p_what, sqlerrm; end if;
    raise notice 'ok - % (%)', p_what, sqlerrm; return;
  end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function t_pc.code(p_part uuid) returns text language sql security definer set search_path = '' as $$
  select barcode from public.services where id = p_part
$$;
grant execute on all functions in schema t_pc to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('d3f00000-0000-0000-0000-000000000001', 'owner@pc.test', '{"full_name": "Pam Owner"}'),
  ('d3f00000-0000-0000-0000-000000000002', 'office@pc.test', '{"full_name": "Otto Office"}'),
  ('d3f00000-0000-0000-0000-000000000004', 'tech@pc.test', '{"full_name": "Tess Tech"}'),
  ('d3f00000-0000-0000-0000-000000000006', 'sub@pc.test', '{"full_name": "Sid Sub"}'),
  ('d3f00000-0000-0000-0000-000000000009', 'other@pc.test', '{"full_name": "Olly Other"}');

-- An irrigation business's parts, and another business.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d3f00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Code Sprinklers', 'irrigation') as co \gset
insert into public.memberships (company_id, user_id, role) values
  (:'co', 'd3f00000-0000-0000-0000-000000000002', 'office'),
  (:'co', 'd3f00000-0000-0000-0000-000000000004', 'field_crew');
insert into public.services (company_id, name, unit, unit_price) values (:'co', 'Rotor head', 'ea', 18) returning id as rotor \gset
insert into public.services (company_id, name, unit, unit_price) values (:'co', 'Spray nozzle', 'ea', 4) returning id as nozzle \gset
insert into public.services (company_id, name, unit, unit_price, barcode) values (:'co', 'Valve', 'ea', 40, '0123456789012') returning id as valve \gset
commit;
insert into public.subcontractors (id, company_id, name) values ('d3f00000-0000-0000-0000-0000000000c1', :'co', 'Sid''s Trenching');
insert into public.memberships (company_id, user_id, role, subcontractor_id) values (:'co', 'd3f00000-0000-0000-0000-000000000006', 'subcontractor', 'd3f00000-0000-0000-0000-0000000000c1');
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d3f00000-0000-0000-0000-000000000009", "role": "authenticated"}', true);
select public.create_company('Other Sprinklers', 'irrigation') as other \gset
insert into public.services (company_id, name, unit, unit_price, barcode) values (:'other', 'Their valve', 'ea', 40, '0123456789012') returning id as their_valve \gset
commit;
select t_pc.check(t_pc.code(:'their_valve') = '0123456789012', 'another business can use the same code');

-- The tech scans a rotor's barcode on the truck and puts it on the part.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d3f00000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
select t_pc.check((select barcode from public.material_choices(:'co') where id = :'valve') = '0123456789012', 'crews read each part''s code with its name');
select t_pc.check(not exists (select 1 from public.services), 'but still not the price list');
select public.set_part_code(:'rotor', '  0712345678911 ');
select t_pc.check(t_pc.code(:'rotor') = '0712345678911', 'a part with no code gets the one scanned, without spaces around it');
select public.set_part_code(:'rotor', '0712345678911');
select t_pc.check(true, 'putting on the code it has already is fine');
select t_pc.expect_error(format('select public.set_part_code(%L, ''999'')', :'rotor'), 'but not a different one on a part that has one', '%Rotor head has a code already%');
select t_pc.expect_error(format('select public.set_part_code(%L, null)', :'valve'), 'nor taking a code off', '%Valve has a code already%');
select t_pc.expect_error(format('select public.set_part_code(%L, ''0123456789012'')', :'nozzle'), 'a code on another part is refused, naming it', '%That code is on Valve already%');
-- A UPC-A (12 digits) and the EAN-13 it also is (a 0 in front) are one code, whichever a phone reads.
select t_pc.expect_error(format('select public.set_part_code(%L, ''123456789012'')', :'nozzle'), 'the same barcode read without its leading 0 is the same code', '%That code is on Valve already%');
select public.set_part_code(:'rotor', '712345678911');
select t_pc.check(t_pc.code(:'rotor') = '0712345678911', 'and a part''s own code read the other way is the code it has');
select public.set_part_code(:'nozzle', '0BV-100');
select t_pc.check(t_pc.code(:'nozzle') = '0BV-100', 'a code that isn''t a product number is kept as written');
select t_pc.expect_error(format('select public.set_part_code(%L, %L)', :'nozzle', repeat('x', 201)), 'a code too long is refused', '%too long%');
select t_pc.expect_error(format('select public.set_part_code(%L, ''1'')', :'their_valve'), 'another business''s part can''t be found', '%That part wasn''t found.%');
commit;

-- A sub can't put codes on parts.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d3f00000-0000-0000-0000-000000000006", "role": "authenticated"}', true);
select t_pc.expect_error(format('select public.set_part_code(%L, ''555'')', :'nozzle'), 'a sub can''t put a code on a part');
commit;

-- The office changes and takes off codes, on the price list or through the same call.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d3f00000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
select public.set_part_code(:'rotor', '0712345678928');
select t_pc.check(t_pc.code(:'rotor') = '0712345678928', 'the office changes a part''s code');
select public.set_part_code(:'valve', '');
select t_pc.check(t_pc.code(:'valve') is null, 'and takes one off');
select t_pc.expect_error(format('update public.services set barcode = ''0712345678928'' where id = %L', :'nozzle'), 'the price list can''t give two parts one code either', '%services_barcode_idx%');
select t_pc.expect_error(format('update public.services set barcode = ''712345678928'' where id = %L', :'nozzle'), 'in either reading', '%services_barcode_idx%');
select t_pc.expect_error(format('update public.services set barcode = '' 12 '' where id = %L', :'nozzle'), 'nor keep spaces around one', '%services_barcode_check%');
commit;

drop schema t_pc cascade;
