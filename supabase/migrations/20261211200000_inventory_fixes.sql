-- Inventory, put right in five places (20261210100000_inventory.sql, 20261211152000_part_codes.sql):
--
--   1. A count is the truth as of when it was made. Taking away or changing something that happened
--      before it (an old job deleted with its materials, a material removed or fixed, a move taken
--      back) changed what the truck shows now, as if the count had never looked. Now the count's own
--      difference takes it up, and what's on the truck stays what the count found plus what's
--      happened since.
--   2. A part hidden on the price list that still has stock couldn't be named, moved, counted or
--      scanned: material_choices left it out. Inventory now asks for those too.
--   3. An order's status follows its lines: removing or changing a line of a partly received order
--      left it at "Partly received" with nothing more to come.
--   4. A UPC-A and the EAN-13 it also is (a 0 in front) were two codes to the database, so two parts
--      could carry the same barcode. They're one, as the scanner already reads them (scan.ts codeKey).
--   5. Two people ordering what's low on the same truck at the same moment each got a draft.
--
-- supabase/tests/inventory_test.sql and part_codes_test.sql cover them.

-- ---------------------------------------------------------------------------------------------
-- 1. A count stands
-- ---------------------------------------------------------------------------------------------

-- The parts a count looked at, the ones that matched included (those have no move to say so).
alter table public.stock_counts add column service_ids uuid[] not null default '{}';
comment on column public.stock_counts.service_ids is
  'The parts this count covered, matched or off, so changing something from before it leaves what it found standing.';
-- Counts made before this: only the parts that were off are known.
update public.stock_counts c
   set service_ids = coalesce((select array_agg(distinct m.service_id) from public.stock_moves m where m.count_id = c.id), '{}');

-- As 20261210100000_inventory.sql, keeping which parts were counted.
create or replace function public.count_stock(p_location uuid, p_items jsonb, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  l public.stock_locations;
  v_count uuid;
  v_parts integer;
  v_off integer;
  v_ids uuid[];
begin
  select * into l from public.stock_locations where id = p_location for update;
  if not found or not private.is_member(l.company_id) then
    raise exception 'Location not found' using errcode = 'P0002';
  end if;
  insert into public.stock_counts (company_id, location_id, note)
  values (l.company_id, l.id, nullif(trim(p_note), '')) returning id into v_count;
  with counted as (
    select i.service_id, sum(i.quantity) as quantity from private.stock_items(l.company_id, p_items, true) i group by i.service_id
  ), off as (
    select c.service_id, c.quantity - coalesce(h.quantity, 0) as diff
    from counted c left join public.stock_on_hand h on h.location_id = l.id and h.service_id = c.service_id
  ), made as (
    insert into public.stock_moves (company_id, kind, service_id, quantity, from_location_id, to_location_id, count_id)
    select l.company_id, 'counted', o.service_id, abs(o.diff), case when o.diff < 0 then l.id end, case when o.diff > 0 then l.id end, v_count
    from off o where o.diff <> 0
    returning 1
  )
  select (select count(*) from counted), (select count(*) from made), (select coalesce(array_agg(c.service_id), '{}') from counted c)
    into v_parts, v_off, v_ids;
  update public.stock_counts set parts = v_parts, parts_off = v_off, service_ids = v_ids where id = v_count;
  return v_count;
end $$;

-- Something dated p_at changed what the moves say was at a place by p_delta's opposite (a move onto
-- it taken away: p_delta is how many; one off it taken away: minus how many). If the place was
-- counted after that, with this part in the count, the count found what it found: its difference
-- changes by p_delta instead, so what's there now doesn't. Only the first count after it needs to:
-- every later one started from what that one found.
create function private.stock_count_keep(p_location uuid, p_service uuid, p_at timestamptz, p_delta numeric) returns void
language plpgsql security definer set search_path = '' as $$
declare
  c public.stock_counts;
  v_move uuid;
  v_diff numeric;
begin
  if p_location is null or p_delta = 0 then
    return;
  end if;
  select * into c from public.stock_counts
   where location_id = p_location and counted_at > p_at and p_service = any (service_ids)
   order by counted_at, id limit 1;
  if not found then
    return;
  end if;
  select m.id, case when m.to_location_id = p_location then m.quantity else -m.quantity end into v_move, v_diff
    from public.stock_moves m where m.count_id = c.id and m.service_id = p_service;
  v_diff := coalesce(v_diff, 0) + p_delta;
  -- The count's own move, which stock_move_keeps_count leaves alone.
  perform set_config('crewtavo.count_keeping', 'on', true);
  if v_diff = 0 then
    delete from public.stock_moves where id = v_move;
  elsif v_move is null then
    insert into public.stock_moves (company_id, kind, service_id, quantity, from_location_id, to_location_id, count_id, moved_by, moved_at)
    values (c.company_id, 'counted', p_service, abs(v_diff), case when v_diff < 0 then p_location end, case when v_diff > 0 then p_location end,
            c.id, c.counted_by, c.counted_at);
  else
    update public.stock_moves
       set quantity = abs(v_diff), from_location_id = case when v_diff < 0 then p_location end, to_location_id = case when v_diff > 0 then p_location end
     where id = v_move;
  end if;
  perform set_config('crewtavo.count_keeping', '', true);
  update public.stock_counts set parts_off = (select count(*) from public.stock_moves m where m.count_id = c.id) where id = c.id;
end $$;
revoke all on function private.stock_count_keep(uuid, uuid, timestamptz, numeric) from public;

-- A move taken away or changed (a material removed from a job or fixed, the job deleted, a move taken
-- back): each place it touched keeps what its next count found. Not when the whole business is
-- being deleted (its row is gone by then).
create function private.stock_move_keeps_count() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(current_setting('crewtavo.count_keeping', true), '') = 'on'
     or not exists (select 1 from public.companies where id = old.company_id) then
    return null;
  end if;
  if tg_op = 'UPDATE' and (new.service_id, new.quantity, new.from_location_id, new.to_location_id, new.moved_at)
       is not distinct from (old.service_id, old.quantity, old.from_location_id, old.to_location_id, old.moved_at) then
    return null;
  end if;
  perform private.stock_count_keep(old.to_location_id, old.service_id, old.moved_at, old.quantity);
  perform private.stock_count_keep(old.from_location_id, old.service_id, old.moved_at, -old.quantity);
  if tg_op = 'UPDATE' then
    perform private.stock_count_keep(new.to_location_id, new.service_id, new.moved_at, -new.quantity);
    perform private.stock_count_keep(new.from_location_id, new.service_id, new.moved_at, new.quantity);
  end if;
  return null;
end $$;
create trigger stock_move_keeps_count after delete or update of service_id, quantity, from_location_id, to_location_id, moved_at on public.stock_moves
  for each row execute function private.stock_move_keeps_count();

-- ---------------------------------------------------------------------------------------------
-- 2. Hidden parts that still have stock
-- ---------------------------------------------------------------------------------------------

-- As 20261211152000_part_codes.sql, with p_stocked for Inventory: parts hidden on the price list
-- that have stock history or a restock level come too, so what's left of them can be seen, moved,
-- counted and scanned until it's gone. `active` says which those are. Logging material and adding
-- work on a visit ask without it, and get the price list as it's offered.
drop function public.material_choices(uuid);
create function public.material_choices(p_company uuid, p_stocked boolean default false)
returns table (id uuid, name text, unit text, category text, barcode text, active boolean)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name, s.unit, s.category, s.barcode, s.active from public.services s
  where s.company_id = p_company and private.is_member(p_company)
    and (s.active or (coalesce(p_stocked, false) and (
      exists (select 1 from public.stock_moves m where m.service_id = s.id)
      or exists (select 1 from public.stock_targets t where t.service_id = s.id))))
  order by s.sort, s.name
$$;
revoke execute on function public.material_choices(uuid, boolean) from public, anon;
grant execute on function public.material_choices(uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. An order's status follows its lines
-- ---------------------------------------------------------------------------------------------

-- A line added, removed or changed in how many: the order is partly received, received or neither
-- by what's on it now (purchase_order_refresh; a draft or a cancelled order keeps its status).
create function private.purchase_order_line_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op <> 'INSERT' then
    perform private.purchase_order_refresh(old.order_id);
  end if;
  if tg_op <> 'DELETE' and (tg_op = 'INSERT' or new.order_id is distinct from old.order_id or new.quantity is distinct from old.quantity) then
    perform private.purchase_order_refresh(new.order_id);
  end if;
  return null;
end $$;
create trigger purchase_order_line_changed after insert or delete or update of quantity, order_id on public.purchase_order_lines
  for each row execute function private.purchase_order_line_changed();

-- Orders left saying "partly received" with nothing more to come, from before this.
do $$
declare o record;
begin
  for o in select id from public.purchase_orders where status in ('partial', 'received') loop
    perform private.purchase_order_refresh(o.id);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4. One barcode, however a phone reads it
-- ---------------------------------------------------------------------------------------------

-- A code as it's compared. A product code of 8, 12, 13 or 14 digits is a GTIN, and the same product
-- reads as 12 digits (UPC-A) on one phone and 13 (EAN-13, a 0 in front) on another: padded to 14
-- they're the same. Anything else is compared as it's written. Mirrors codeKey in
-- apps/web/src/features/inventory/scan.ts.
create function private.part_code_key(p_code text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select case when btrim(p_code) ~ '^([0-9]{8}|[0-9]{12,14})$' then lpad(btrim(p_code), 14, '0') else btrim(p_code) end
$$;

-- Two parts that already carry one code in its two readings: the part that had it first keeps it.
update public.services s set barcode = null
 where s.barcode is not null and exists (
   select 1 from public.services o
    where o.company_id = s.company_id and o.id <> s.id and o.barcode is not null
      and private.part_code_key(o.barcode) = private.part_code_key(s.barcode)
      and (o.created_at, o.id) < (s.created_at, s.id));

drop index public.services_barcode_idx;
create unique index services_barcode_idx on public.services (company_id, private.part_code_key(barcode)) where barcode is not null;

-- As 20261211152000_part_codes.sql, comparing codes as the scanner does: a part's own code scanned
-- in its other reading is the code it has, and one on another part in either reading is refused.
create or replace function public.set_part_code(p_part uuid, p_code text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  s public.services;
  v_code text := nullif(btrim(coalesce(p_code, '')), '');
  v_other text;
begin
  select * into s from public.services where id = p_part;
  if not found or not private.is_member(s.company_id) then
    raise exception 'That part wasn''t found.' using errcode = 'P0002';
  end if;
  if not private.has_role(s.company_id, '{owner,admin,office,estimator,crew_lead,field_crew}') then
    raise exception 'Ask the office to put a code on a part.' using errcode = '42501';
  end if;
  if length(v_code) > 200 then
    raise exception 'That code is too long to be a part''s.' using errcode = '22023';
  end if;
  if private.part_code_key(s.barcode) is not distinct from private.part_code_key(v_code) then
    return;
  end if;
  if s.barcode is not null and not private.has_role(s.company_id, '{owner,admin,office,estimator}') then
    raise exception '% has a code already. Ask the office to change it.', s.name using errcode = '42501';
  end if;
  if v_code is not null then
    select x.name into v_other from public.services x
     where x.company_id = s.company_id and x.barcode is not null and private.part_code_key(x.barcode) = private.part_code_key(v_code) and x.id <> s.id;
    if found then
      raise exception 'That code is on % already.', v_other using errcode = '23505';
    end if;
  end if;
  update public.services set barcode = v_code where id = s.id;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 5. One draft for what's low
-- ---------------------------------------------------------------------------------------------

-- As 20261210100000_inventory.sql, holding the location while it works: a second request for the
-- same truck waits for the first, then sees its draft as on order and makes none. Held so that parts
-- can still be logged and moved meanwhile (no key update), though not counted.
create or replace function public.restock_order(p_location uuid, p_supplier uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  l public.stock_locations;
  v_need jsonb;
  v_order uuid;
begin
  select * into l from public.stock_locations where id = p_location for no key update;
  if not found or not (private.has_role(l.company_id, '{owner,admin,office}') and private.has_perm(l.company_id, 'job_costs')) then
    raise exception 'Location not found' using errcode = 'P0002';
  end if;
  if p_supplier is not null and not exists (select 1 from public.suppliers where id = p_supplier and company_id = l.company_id) then
    raise exception 'Supplier not found' using errcode = 'P0002';
  end if;
  select jsonb_agg(to_jsonb(n) order by n.name) into v_need
  from (
    select t.service_id, s.name, s.unit, s.unit_cost,
           coalesce(t.max_quantity, t.min_quantity) - coalesce(h.quantity, 0) - coalesce(oo.quantity, 0) as need
    from public.stock_targets t
    join public.services s on s.id = t.service_id
    left join public.stock_on_hand h on h.location_id = t.location_id and h.service_id = t.service_id
    -- What's on its way to this location on orders not fully received.
    left join lateral (
      select sum(greatest(pl.quantity - coalesce(r.received, 0), 0)) as quantity
      from public.purchase_order_lines pl
      join public.purchase_orders o on o.id = pl.order_id
      left join lateral (select sum(m.quantity) as received from public.stock_moves m where m.po_line_id = pl.id) r on true
      where o.location_id = l.id and o.status in ('draft', 'sent', 'partial') and pl.service_id = t.service_id
    ) oo on true
    where t.location_id = l.id and coalesce(h.quantity, 0) + coalesce(oo.quantity, 0) < t.min_quantity
  ) n
  where n.need > 0;
  if v_need is null then
    return null;
  end if;
  insert into public.purchase_orders (company_id, supplier_id, location_id)
  values (l.company_id, p_supplier, l.id) returning id into v_order;
  insert into public.purchase_order_lines (company_id, order_id, service_id, name, part_number, quantity, unit, unit_cost, sort)
  select l.company_id, v_order, n.service_id, n.name,
         (select pl.part_number from public.purchase_order_lines pl join public.purchase_orders o on o.id = pl.order_id
           where pl.service_id = n.service_id and o.supplier_id is not distinct from p_supplier and pl.part_number is not null
           order by pl.created_at desc limit 1),
         n.need, n.unit, n.unit_cost, row_number() over (order by n.name)
  from jsonb_to_recordset(v_need) as n(service_id uuid, name text, unit text, unit_cost numeric, need numeric);
  return v_order;
end $$;

notify pgrst, 'reload schema';
