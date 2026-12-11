-- Database tests for Inventory (20261210100000_inventory.sql): stock on trucks and in the shop as a
-- ledger of moves, parts swapped between vans, parts used on jobs, counts, restock levels, and parts
-- ordered from suppliers and received into stock. Run with scripts/test-db.sh.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_inv;
grant usage on schema t_inv to authenticated, service_role;
create function t_inv.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function t_inv.expect_error(p_sql text, p_what text, p_like text default null) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if p_like is not null and sqlerrm not like p_like then raise exception 'FAIL: % (wrong error: %)', p_what, sqlerrm; end if;
    raise notice 'ok - % (%)', p_what, sqlerrm; return;
  end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
create function t_inv.on_hand(p_location uuid, p_part uuid) returns numeric language sql security definer set search_path = '' as $$
  select coalesce((select quantity from public.stock_on_hand where location_id = p_location and service_id = p_part), 0)
$$;
create function t_inv.settings(p_company uuid) returns jsonb language sql security definer set search_path = '' as $$
  select settings from public.companies where id = p_company
$$;
grant execute on all functions in schema t_inv to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('d1e00000-0000-0000-0000-000000000001', 'owner@inv.test', '{"full_name": "Ivy Owner"}'),
  ('d1e00000-0000-0000-0000-000000000002', 'office@inv.test', '{"full_name": "Otto Office"}'),
  ('d1e00000-0000-0000-0000-000000000003', 'lead@inv.test', '{"full_name": "Lena Lead"}'),
  ('d1e00000-0000-0000-0000-000000000004', 'tech1@inv.test', '{"full_name": "Tomas Tech"}'),
  ('d1e00000-0000-0000-0000-000000000005', 'tech2@inv.test', '{"full_name": "Tess Tech"}');

-- A plumbing shop: two vans, each with its crew, and the shop's shelves.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('India Plumbing', 'plumbing') as co \gset
insert into public.memberships (company_id, user_id, role) values
  (:'co', 'd1e00000-0000-0000-0000-000000000002', 'office'),
  (:'co', 'd1e00000-0000-0000-0000-000000000003', 'crew_lead'),
  (:'co', 'd1e00000-0000-0000-0000-000000000004', 'field_crew'),
  (:'co', 'd1e00000-0000-0000-0000-000000000005', 'field_crew');
insert into public.crews (company_id, name, lead_user_id) values (:'co', 'Crew one', 'd1e00000-0000-0000-0000-000000000003') returning id as crew1 \gset
insert into public.crews (company_id, name) values (:'co', 'Crew two') returning id as crew2 \gset
insert into public.crew_members (company_id, crew_id, user_id) values
  (:'co', :'crew1', 'd1e00000-0000-0000-0000-000000000004'), (:'co', :'crew2', 'd1e00000-0000-0000-0000-000000000005');
insert into public.equipment (company_id, name, kind, crew_id) values (:'co', 'Van 1', 'truck', :'crew1') returning id as truck1 \gset
insert into public.equipment (company_id, name, kind, crew_id) values (:'co', 'Van 2', 'truck', :'crew2') returning id as truck2 \gset
insert into public.stock_locations (company_id, name) values (:'co', 'Shop') returning id as shop \gset
insert into public.stock_locations (company_id, name, equipment_id) values (:'co', 'typed over', :'truck1') returning id as van1 \gset
insert into public.stock_locations (company_id, name, equipment_id) values (:'co', 'Van 2', :'truck2') returning id as van2 \gset
insert into public.services (company_id, name, unit, unit_price, unit_cost) values (:'co', 'Capacitor 45/5', 'ea', 95, 12.50) returning id as cap \gset
insert into public.services (company_id, name, unit, unit_price, unit_cost) values (:'co', 'Ball valve 3/4"', 'ea', 40, 9) returning id as valve \gset
insert into public.clients (company_id, display_name) values (:'co', 'Wren Home') returning id as client \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'client', 'No cooling') returning id as quote \gset
insert into public.quote_line_items (company_id, quote_id, name, quantity, unit, unit_price, service_id) values (:'co', :'quote', 'Capacitor 45/5', 1, 'ea', 95, :'cap');
select public.convert_quote_to_job(:'quote') as job \gset
insert into public.visits (company_id, job_id, title, scheduled_on) values (:'co', :'job', 'Repair', current_date) returning id as visit \gset
insert into public.visit_assignees (company_id, visit_id, user_id) values
  (:'co', :'visit', 'd1e00000-0000-0000-0000-000000000004'), (:'co', :'visit', 'd1e00000-0000-0000-0000-000000000005');
select t_inv.check((select name from public.stock_locations where id = :'van1') = 'Van 1', 'a truck''s location has the truck''s name');
update public.equipment set name = 'Van 1 (Transit)' where id = :'truck1';
select t_inv.check((select name from public.stock_locations where id = :'van1') = 'Van 1 (Transit)', 'and keeps it when the truck is renamed');
select t_inv.check(public.trade_app_set_enabled(:'co', 'inventory', true), 'Inventory installs from Apps');
select t_inv.check(t_inv.settings(:'co') -> 'inventory_app' ->> 'enabled' = 'true', 'and it''s on in the settings');
-- Ten capacitors bought at the counter go on the shop's shelf, and four go onto Van 1.
select t_inv.check(public.change_stock(:'shop', 'received', jsonb_build_array(jsonb_build_object('service_id', :'cap', 'quantity', 10)), 'Counter') = 1, 'parts bought at the counter go into stock');
select t_inv.check(public.move_stock(:'shop', :'van1', jsonb_build_array(jsonb_build_object('service_id', :'cap', 'quantity', 4))) = 1, 'parts move from the shop to a van');
select t_inv.check(t_inv.on_hand(:'shop', :'cap') = 6 and t_inv.on_hand(:'van1', :'cap') = 4, 'one move takes them off the shop and puts them on the van');
commit;

select t_inv.check(private.field_settings(t_inv.settings(:'co')) -> 'inventory_app' ->> 'enabled' = 'true', 'the crew''s phone hears it''s on');

-- A tech on Van 1: sees stock but no costs, moves and uses parts, and can't write the ledger by hand.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
select t_inv.check(public.my_stock_location(:'co') = :'van1', 'a tech''s truck is the one their crew has');
select t_inv.check((select count(*) from public.stock_locations where company_id = :'co') = 3, 'the crew sees every truck and the shop');
select t_inv.check((select count(*) from public.stock_on_hand where company_id = :'co') = 2, 'and what''s on them');
select t_inv.expect_error(format('insert into public.stock_locations (company_id, name) values (%L, %L)', :'co', 'Garage'), 'but can''t add a location');
select t_inv.expect_error(format('insert into public.stock_moves (company_id, kind, service_id, quantity, to_location_id) values (%L, %L, %L, 5, %L)', :'co', 'received', :'cap', :'van1'),
  'or write a move by hand');
select t_inv.check((select count(*) from public.suppliers) = 0 and (select count(*) from public.purchase_orders) = 0, 'and sees no suppliers or orders (they carry costs)');
-- A part used on the job comes off the van, and follows the material as it's fixed or removed.
insert into public.job_materials (company_id, job_id, visit_id, service_id, name, quantity, unit, from_location_id)
values (:'co', :'job', :'visit', :'cap', 'Capacitor 45/5', 1, 'ea', :'van1') returning id as used \gset
select t_inv.check(t_inv.on_hand(:'van1', :'cap') = 3, 'a part logged on a job comes off the truck it came from');
update public.job_materials set quantity = 2 where id = :'used';
select t_inv.check(t_inv.on_hand(:'van1', :'cap') = 2, 'fixing how many fixes the stock');
select t_inv.expect_error(format('insert into public.job_materials (company_id, job_id, name, quantity, from_location_id) values (%L, %L, %L, 1, %L)', :'co', :'job', 'Mystery part', :'van1'),
  'a part off a truck has to be a price list item', 'Pick the part from the price list%');
delete from public.job_materials where id = :'used';
select t_inv.check(t_inv.on_hand(:'van1', :'cap') = 4, 'removing it puts it back');
select t_inv.expect_error(format('select public.move_stock(%L, %L, %L)', :'van1', :'van1', jsonb_build_array(jsonb_build_object('service_id', :'cap', 'quantity', 1))), 'a move needs two places');
select t_inv.expect_error(format('select public.move_stock(%L, %L, %L)', :'van1', :'van2', '[{"service_id": "nope", "quantity": 1}]'), 'and real parts');
select t_inv.expect_error(format('select public.move_stock(%L, %L, %L)', :'van1', :'van2', jsonb_build_array(jsonb_build_object('service_id', :'cap', 'quantity', 0))), 'more than none of them');
commit;

-- The other van's tech takes a capacitor off Van 1 in the field: it comes off Van 1, not theirs.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
insert into public.job_materials (company_id, job_id, visit_id, service_id, name, quantity, unit, from_location_id)
values (:'co', :'job', :'visit', :'cap', 'Capacitor 45/5', 1, 'ea', :'van1');
select t_inv.check(t_inv.on_hand(:'van1', :'cap') = 3 and t_inv.on_hand(:'van2', :'cap') = 0, 'a part swapped from another van comes off that van');
-- One logged from their own van, which shows none: it goes below zero, and isn't refused.
insert into public.job_materials (company_id, job_id, visit_id, service_id, name, quantity, unit, from_location_id)
values (:'co', :'job', :'visit', :'valve', 'Ball valve 3/4"', 2, 'ea', :'van2');
select t_inv.check(t_inv.on_hand(:'van2', :'valve') = -2, 'stock can go below zero rather than stop the job');
-- They count their van: no valves at all, and one capacitor that was never logged.
select public.count_stock(:'van2', jsonb_build_array(jsonb_build_object('service_id', :'valve', 'quantity', 0), jsonb_build_object('service_id', :'cap', 'quantity', 1)), 'Friday count') as count1 \gset
select t_inv.check(t_inv.on_hand(:'van2', :'valve') = 0 and t_inv.on_hand(:'van2', :'cap') = 1, 'a count makes each part what was found');
select t_inv.check((select parts = 2 and parts_off = 2 from public.stock_counts where id = :'count1'), 'and says how many parts were off');
select t_inv.check((select count(*) from public.stock_moves where count_id = :'count1') = 2, 'with a move for each difference, kept in the history');
delete from public.stock_moves where count_id = :'count1';
select t_inv.check((select count(*) from public.stock_moves where count_id = :'count1') = 2, 'a tech can''t take a move back');
commit;

-- The crew lead (Equipment area): restock levels, and taking back a move made by mistake.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000003", "role": "authenticated"}', true);
insert into public.stock_targets (company_id, location_id, service_id, min_quantity, max_quantity) values (:'co', :'van1', :'cap', 5, 8);
select t_inv.check((select count(*) from public.stock_targets where location_id = :'van1') = 1, 'a crew lead sets a van''s restock levels');
select public.change_stock(:'van1', 'removed', jsonb_build_array(jsonb_build_object('service_id', :'cap', 'quantity', 1)), 'Dented') \gset
select t_inv.check(t_inv.on_hand(:'van1', :'cap') = 2, 'a damaged part comes off');
delete from public.stock_moves where kind = 'removed' and from_location_id = :'van1';
select t_inv.check(t_inv.on_hand(:'van1', :'cap') = 3, 'and a crew lead can take that back');
delete from public.stock_moves where kind = 'used';
select t_inv.check((select count(*) from public.stock_moves where kind = 'used') = 2, 'but not a part used on a job (that goes with its material)');
commit;

-- The office orders parts, sends the order and receives it.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
insert into public.suppliers (company_id, name, email, account_number) values (:'co', 'Coastal Supply', 'orders@coastal.test', 'A-1182') returning id as supplier \gset
insert into public.purchase_orders (company_id, supplier_id, location_id) values (:'co', :'supplier', :'shop') returning id as po, number as po_number \gset
select t_inv.check(:'po_number'::bigint = 1, 'orders are numbered');
insert into public.purchase_order_lines (company_id, order_id, service_id, name, part_number, quantity, unit_cost) values
  (:'co', :'po', :'cap', 'Capacitor 45/5', 'CAP-455', 12, 11.75) returning id as line_cap \gset
insert into public.purchase_order_lines (company_id, order_id, service_id, name, quantity, unit_cost) values
  (:'co', :'po', :'valve', 'Ball valve 3/4"', 6, 8.40) returning id as line_valve \gset
select t_inv.expect_error(format('update public.purchase_orders set status = %L where id = %L', 'received', :'po'), 'an order can''t just say it came', 'Parts are received with Receive%');
update public.purchase_orders set status = 'sent' where id = :'po';
select t_inv.check((select sent_at is not null from public.purchase_orders where id = :'po'), 'sending an order says when');
select t_inv.check(public.receive_purchase_order(:'po', jsonb_build_array(jsonb_build_object('line_id', :'line_cap', 'quantity', 8))) = 'partial', 'part of an order comes');
select t_inv.check(t_inv.on_hand(:'shop', :'cap') = 14, 'into the shop it was delivered to');
select t_inv.check(public.receive_purchase_order(:'po', jsonb_build_array(
  jsonb_build_object('line_id', :'line_cap', 'quantity', 4, 'location_id', :'van1'), jsonb_build_object('line_id', :'line_valve', 'quantity', 6))) = 'received',
  'the rest comes, some straight onto a van');
select t_inv.check(t_inv.on_hand(:'van1', :'cap') = 7 and t_inv.on_hand(:'shop', :'valve') = 6, 'each where it went');
select t_inv.check((select received_at is not null from public.purchase_orders where id = :'po'), 'and the order says when it all came');
select t_inv.expect_error(format('delete from public.purchase_orders where id = %L', :'po'), 'a received order stays', 'Parts on order #1 were received already%');
select t_inv.expect_error(format('delete from public.purchase_order_lines where id = %L', :'line_valve'), 'and so do its lines', 'Some of the%');
select t_inv.expect_error(format('delete from public.services where id = %L', :'cap'), 'a part with stock stays on the price list', '%Hide it from quotes instead.');
select t_inv.expect_error(format('delete from public.stock_locations where id = %L', :'van2'), 'a location with history stays', '%Turn it off instead.');
-- Restocking Van 1 (keep 5, fill to 8): it has 7, so nothing's low; with 3 it needs 5.
select t_inv.check(public.restock_order(:'van1', :'supplier') is null, 'nothing''s ordered when nothing''s low');
select public.move_stock(:'van1', :'shop', jsonb_build_array(jsonb_build_object('service_id', :'cap', 'quantity', 4))) \gset
select public.restock_order(:'van1', :'supplier') as restock \gset
select t_inv.check((select quantity = 5 and part_number = 'CAP-455' and unit_cost = 12.50 from public.purchase_order_lines where order_id = :'restock'),
  'what''s low is ordered up to its level, with the supplier''s part number and the price list''s cost');
select t_inv.check((select status = 'draft' and location_id = :'van1' from public.purchase_orders where id = :'restock'), 'as a draft, delivered to the van');
select t_inv.check(public.restock_order(:'van1', :'supplier') is null, 'and not again while it''s on order');
-- The supplier's bill, on the order.
insert into public.expenses (company_id, user_id, category, amount, incurred_on, vendor, purchase_order_id)
values (:'co', 'd1e00000-0000-0000-0000-000000000002', 'materials', 191.40, current_date, 'Coastal Supply', :'po');
select t_inv.check((select count(*) from public.expenses where purchase_order_id = :'po') = 1, 'the supplier''s bill goes with its order');
commit;

-- Taking back a receipt takes the order back to partly received.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000003", "role": "authenticated"}', true);
delete from public.stock_moves where po_line_id = :'line_valve';
commit;
select t_inv.check((select status = 'partial' and received_at is null from public.purchase_orders where id = :'po'), 'taking back a receipt takes the order back with it');

-- The crew can't receive an order or order parts.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
select t_inv.expect_error(format('select public.receive_purchase_order(%L, %L)', :'po', jsonb_build_array(jsonb_build_object('line_id', :'line_valve', 'quantity', 6))), 'the crew can''t receive an order');
select t_inv.expect_error(format('select public.restock_order(%L)', :'van1'), 'or order parts');
commit;

-- An order's status follows its lines (20261211200000_inventory_fixes.sql). The capacitors all came
-- and the valves' receipt was taken back, so it's partly received.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000002", "role": "authenticated"}', true);
delete from public.purchase_order_lines where id = :'line_valve';
select t_inv.check((select status = 'received' and received_at is not null from public.purchase_orders where id = :'po'), 'an order whose line still to come is removed has all come');
insert into public.purchase_order_lines (company_id, order_id, service_id, name, quantity, unit_cost) values
  (:'co', :'po', :'valve', 'Ball valve 3/4"', 2, 8.40) returning id as line_more \gset
select t_inv.check((select status = 'partial' and received_at is null from public.purchase_orders where id = :'po'), 'a part added to it is waited for');
select t_inv.check(public.receive_purchase_order(:'po', jsonb_build_array(jsonb_build_object('line_id', :'line_more', 'quantity', 1))) = 'partial', 'one of the two comes');
update public.purchase_order_lines set quantity = 1 where id = :'line_more';
select t_inv.check((select status = 'received' from public.purchase_orders where id = :'po'), 'ordering only as many as came is all of it');
-- Ordering what's low holds the truck until it's done, so two at once can't each make a draft: the
-- second waits, then sees the first's draft as on order.
select public.restock_order(:'van1', :'supplier') as again \gset
select t_inv.check((select xmax::text = pg_current_xact_id()::xid::text from public.stock_locations where id = :'van1'), 'ordering what''s low holds the truck while it works');
commit;

-- A count is the truth as of when it was made: taking away or fixing something from before it
-- doesn't change what's there now. Van 2 gets fittings and elbows; some are used on two jobs.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
insert into public.services (company_id, name, unit, unit_price) values (:'co', 'Fitting 1/2"', 'ea', 6) returning id as fitting \gset
insert into public.services (company_id, name, unit, unit_price) values (:'co', 'Elbow 1/2"', 'ea', 5) returning id as elbow \gset
select public.change_stock(:'van2', 'received', jsonb_build_array(jsonb_build_object('service_id', :'fitting', 'quantity', 10), jsonb_build_object('service_id', :'elbow', 'quantity', 5))) \gset
insert into public.quotes (company_id, client_id, title) values (:'co', :'client', 'Old leak') returning id as quote2 \gset
insert into public.quote_line_items (company_id, quote_id, name, quantity, unit, unit_price, service_id) values (:'co', :'quote2', 'Fitting 1/2"', 3, 'ea', 6, :'fitting');
select public.convert_quote_to_job(:'quote2') as job2 \gset
insert into public.job_materials (company_id, job_id, service_id, name, quantity, unit, from_location_id) values (:'co', :'job2', :'fitting', 'Fitting 1/2"', 3, 'ea', :'van2');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
insert into public.job_materials (company_id, job_id, visit_id, service_id, name, quantity, unit, from_location_id)
values (:'co', :'job', :'visit', :'fitting', 'Fitting 1/2"', 2, 'ea', :'van2') returning id as old_used \gset
insert into public.job_materials (company_id, job_id, visit_id, service_id, name, quantity, unit, from_location_id)
values (:'co', :'job', :'visit', :'fitting', 'Fitting 1/2"', 1, 'ea', :'van2') returning id as old_fixed \gset
insert into public.job_materials (company_id, job_id, visit_id, service_id, name, quantity, unit, from_location_id)
values (:'co', :'job', :'visit', :'elbow', 'Elbow 1/2"', 1, 'ea', :'van2') returning id as old_elbow \gset
select t_inv.check(t_inv.on_hand(:'van2', :'fitting') = 4 and t_inv.on_hand(:'van2', :'elbow') = 4, 'ten fittings less six used, five elbows less one');
commit;
-- Later, the fittings are counted (not the elbows): four, as the moves said.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
select public.count_stock(:'van2', jsonb_build_array(jsonb_build_object('service_id', :'fitting', 'quantity', 4))) as count2 \gset
select t_inv.check((select parts = 1 and parts_off = 0 from public.stock_counts where id = :'count2'), 'a count that matches is off by none');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000005", "role": "authenticated"}', true);
delete from public.job_materials where id = :'old_used';
select t_inv.check(t_inv.on_hand(:'van2', :'fitting') = 4, 'removing a material logged before the count leaves what the count found');
select t_inv.check((select count(*) = 1 and sum(quantity) = 2 and bool_and(from_location_id = :'van2') from public.stock_moves where count_id = :'count2'),
  'the count is what was off instead: two fewer than the moves now say');
select t_inv.check((select parts_off = 1 from public.stock_counts where id = :'count2'), 'and says a part was off');
update public.job_materials set quantity = 4 where id = :'old_fixed';
select t_inv.check(t_inv.on_hand(:'van2', :'fitting') = 4, 'fixing how many were used before the count leaves it too');
delete from public.job_materials where id = :'old_elbow';
select t_inv.check(t_inv.on_hand(:'van2', :'elbow') = 5, 'a part the count didn''t cover goes back as before');
insert into public.job_materials (company_id, job_id, visit_id, service_id, name, quantity, unit, from_location_id)
values (:'co', :'job', :'visit', :'fitting', 'Fitting 1/2"', 1, 'ea', :'van2') returning id as new_used \gset
select t_inv.check(t_inv.on_hand(:'van2', :'fitting') = 3, 'a part used since the count comes off');
delete from public.job_materials where id = :'new_used';
select t_inv.check(t_inv.on_hand(:'van2', :'fitting') = 4, 'and removing that one puts it back');
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
delete from public.jobs where id = :'job2';
select t_inv.check(not exists (select 1 from public.job_materials where job_id = :'job2'), 'an old job is deleted with its materials');
select t_inv.check(t_inv.on_hand(:'van2', :'fitting') = 4, 'and the truck still has what the count found');
commit;

-- A part hidden on the price list while some is still in stock: Inventory still names it, so
-- what's left can be moved, counted and scanned. Logging material still doesn't offer it.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
update public.services set active = false where id = :'valve';
insert into public.services (company_id, name, unit, unit_price, active) values (:'co', 'Discontinued gasket', 'ea', 2, false) returning id as gasket \gset
commit;
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "d1e00000-0000-0000-0000-000000000004", "role": "authenticated"}', true);
select t_inv.check(t_inv.on_hand(:'shop', :'valve') > 0, 'the hidden valves are still on the shop''s shelf');
select t_inv.check(not exists (select 1 from public.material_choices(:'co') where id = :'valve'), 'a hidden part isn''t offered when logging material');
select t_inv.check((select not active and name = 'Ball valve 3/4"' from public.material_choices(:'co', true) where id = :'valve'), 'but Inventory still gets it by name, marked hidden, while it has stock');
select t_inv.check(not exists (select 1 from public.material_choices(:'co', true) where id = :'gasket'), 'a hidden part that was never stocked stays out');
select t_inv.check((select active from public.material_choices(:'co', true) where id = :'cap'), 'and the rest of the price list comes as before');
select t_inv.check(public.move_stock(:'shop', :'van1', jsonb_build_array(jsonb_build_object('service_id', :'valve', 'quantity', 1))) = 1, 'so what''s left of it can be moved');
commit;

-- Deleting the whole business takes its inventory with it.
delete from public.companies where id = :'co';
select t_inv.check(not exists (select 1 from public.stock_moves where company_id = :'co') and not exists (select 1 from public.services where company_id = :'co'),
  'a business that''s deleted takes its inventory with it');

\echo 'All inventory tests passed.'
