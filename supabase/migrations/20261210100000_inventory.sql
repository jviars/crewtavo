-- Crewtavo - Inventory, a built-in app like Paving, Roofing and Snow (Apps → Crewtavo - Inventory,
-- settings.inventory_app): parts kept on trucks and in the shop, moved between them, counted, used
-- on jobs, and ordered from suppliers.
--
-- What's on a truck is never a number someone types over. Every part that comes in, goes out or
-- changes place is one move, with who made it and when, and what's on a truck is the sum of its
-- moves. So a count that's off can always be traced, and a part a tech takes from another van is one
-- move that takes it off that van and puts it on theirs at once: it can't be half recorded.
--
--   stock_locations        where parts are kept: a truck from Equipment (its crew's truck), or a
--                          shop, warehouse or shelf
--   stock_moves            the ledger: received, used on a job, moved, counted, removed
--   stock_on_hand          view: each location's parts, the sum of their moves (it can go below
--                          zero, and the screens say so, rather than stop a tech logging a part)
--   stock_targets          restock levels: keep at least so many on a truck, and fill it up to so many
--   stock_counts           one count of a location: who counted, when, and how many parts were off
--   job_materials.from_location_id
--                          a part logged on a job from a truck or the shop comes off there (the
--                          "used" move follows the material: change it or remove it, and stock follows)
--   suppliers              who parts are ordered from
--   purchase_orders        an order to a supplier, delivered to a location, maybe for one job
--   purchase_order_lines   its parts, how many and what each costs; receiving them adds them to stock
--                          (stock_moves.po_line_id), so an order knows how much of it has come
--   expenses.purchase_order_id
--                          the supplier's bill for an order
--
-- Who does what:
--   * Everyone on the team sees stock (how many, never what it cost), moves parts between locations,
--     adds parts bought at the counter, counts a location and logs parts used on their jobs.
--   * Adding locations and restock levels, and taking back a move made by mistake, needs the
--     Equipment area, as trucks do (crew leads have it).
--   * Suppliers, orders and their bills carry what parts cost: they're the office's with Job costs
--     and profit, as other people's expenses are.
--
-- Parts are price list items (services), as materials logged on a job already are: what a truck
-- carries is priced on a quote, billed on an invoice and costed on a job as it always was. A part
-- with stock or orders can't be deleted from the price list, only hidden from quotes, so no history
-- goes with it. Locations with moves are turned off, not deleted.
--
-- supabase/tests/inventory_test.sql covers it.

-- ---------------------------------------------------------------------------------------------
-- Locations
-- ---------------------------------------------------------------------------------------------

create table public.stock_locations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  -- A truck's is its name in Equipment, kept in step (stock_location_name below).
  name text not null check (length(trim(name)) between 1 and 120),
  -- A truck or trailer from Equipment. Whose truck it is is its crew's (equipment.crew_id).
  equipment_id uuid,
  active boolean not null default true,
  notes text check (length(notes) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  unique (equipment_id),
  foreign key (company_id, equipment_id) references public.equipment (company_id, id) on delete set null (equipment_id)
);
create index stock_locations_company_idx on public.stock_locations (company_id, name);

-- A truck's location has the truck's name, now and whenever the truck is renamed.
create function private.stock_location_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.equipment_id is not null then
    new.name := coalesce((select e.name from public.equipment e where e.id = new.equipment_id and e.company_id = new.company_id), new.name);
  end if;
  return new;
end $$;
create trigger stock_location_name before insert or update of name, equipment_id on public.stock_locations
  for each row execute function private.stock_location_name();

create function private.stock_location_follows_equipment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.stock_locations set name = new.name where equipment_id = new.id and name is distinct from new.name;
  return null;
end $$;
create trigger stock_location_name after update of name on public.equipment
  for each row execute function private.stock_location_follows_equipment();

-- ---------------------------------------------------------------------------------------------
-- Suppliers and orders
-- ---------------------------------------------------------------------------------------------

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  -- Where orders are emailed.
  email text check (length(email) <= 200),
  phone text check (length(phone) <= 40),
  contact_name text check (length(contact_name) <= 120),
  -- The business's account number with them, printed on its orders.
  account_number text check (length(account_number) <= 60),
  notes text check (length(notes) <= 2000),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id)
);
create index suppliers_company_idx on public.suppliers (company_id, name);

create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  -- Filled in on insert (assign_number), as a quote's or an invoice's is.
  number bigint,
  supplier_id uuid,
  -- draft: being written. sent: with the supplier. partial: some of it has come. received: all of
  -- it has. cancelled: no more is coming (what came stays in stock). partial and received are set
  -- only by receiving (receive_purchase_order), so an order never says it came when stock didn't.
  status text not null default 'draft' check (status in ('draft', 'sent', 'partial', 'received', 'cancelled')),
  -- Where it's delivered, and where its parts go when they're received unless someone says otherwise.
  location_id uuid,
  -- Parts ordered for one job (a special-order part), shown on the job.
  job_id uuid,
  expected_on date,
  -- For the supplier, printed on the order.
  notes text check (length(notes) <= 2000),
  sent_at timestamptz,
  -- The address it was emailed to, when Crewtavo emailed it.
  sent_to text check (length(sent_to) <= 200),
  received_at timestamptz,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  unique (company_id, number),
  foreign key (company_id, supplier_id) references public.suppliers (company_id, id) on delete set null (supplier_id),
  foreign key (company_id, location_id) references public.stock_locations (company_id, id) on delete set null (location_id),
  foreign key (company_id, job_id) references public.jobs (company_id, id) on delete set null (job_id)
);
create index purchase_orders_company_idx on public.purchase_orders (company_id, status, created_at desc);
create index purchase_orders_job_idx on public.purchase_orders (job_id) where job_id is not null;
create index purchase_orders_supplier_idx on public.purchase_orders (supplier_id) where supplier_id is not null;
create trigger assign_number before insert on public.purchase_orders for each row execute function private.assign_number();

create table public.purchase_order_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  order_id uuid not null,
  -- The part, from the price list: receiving it adds it to stock.
  service_id uuid not null,
  -- As ordered: the price list's name when it was added, which the office may change for the supplier.
  name text not null check (length(trim(name)) between 1 and 200),
  -- The supplier's part number.
  part_number text check (length(part_number) <= 60),
  quantity numeric(14, 3) not null check (quantity > 0 and quantity <= 1000000),
  unit text not null default 'ea' check (length(unit) between 1 and 20),
  unit_cost numeric(12, 2) check (unit_cost >= 0),
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, id),
  foreign key (company_id, order_id) references public.purchase_orders (company_id, id) on delete cascade,
  -- Cascades only with the whole business: inventory_history_guard keeps a part with orders.
  foreign key (company_id, service_id) references public.services (company_id, id) on delete cascade
);
create index purchase_order_lines_order_idx on public.purchase_order_lines (order_id, sort);
create index purchase_order_lines_service_idx on public.purchase_order_lines (service_id);

-- The supplier's bill for an order (an expense, with the expense rules).
alter table public.expenses add column purchase_order_id uuid;
alter table public.expenses add constraint expenses_purchase_order_fkey foreign key (company_id, purchase_order_id)
  references public.purchase_orders (company_id, id) on delete set null (purchase_order_id);
create index expenses_purchase_order_idx on public.expenses (purchase_order_id) where purchase_order_id is not null;
comment on column public.expenses.purchase_order_id is 'The order this is the supplier''s bill for (Inventory).';

-- ---------------------------------------------------------------------------------------------
-- Counts, moves and what's on hand
-- ---------------------------------------------------------------------------------------------

create table public.stock_counts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  location_id uuid not null,
  counted_by uuid references auth.users (id) on delete set null default auth.uid(),
  counted_at timestamptz not null default now(),
  -- How many parts were counted, and how many of them weren't what the moves said.
  parts integer not null default 0,
  parts_off integer not null default 0,
  note text check (length(note) <= 1000),
  unique (company_id, id),
  foreign key (company_id, location_id) references public.stock_locations (company_id, id) on delete cascade
);
create index stock_counts_location_idx on public.stock_counts (location_id, counted_at desc);

create table public.stock_moves (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies (id) on delete cascade,
  -- received   onto a location: from an order, or bought at the counter
  -- used       off a location onto a job (job_material_id: the material logged)
  -- moved      from one location to another
  -- counted    a count found more (to) or fewer (from) than the moves said
  -- removed    off a location for good: returned to the supplier, damaged, lost
  kind text not null check (kind in ('received', 'used', 'moved', 'counted', 'removed')),
  service_id uuid not null,
  quantity numeric(14, 3) not null check (quantity > 0 and quantity <= 1000000),
  from_location_id uuid,
  to_location_id uuid,
  job_material_id uuid unique references public.job_materials (id) on delete cascade,
  job_id uuid,
  po_line_id uuid,
  count_id uuid,
  note text check (length(note) <= 500),
  moved_by uuid references auth.users (id) on delete set null default auth.uid(),
  moved_at timestamptz not null default now(),
  check (from_location_id is distinct from to_location_id),
  check (case kind
    when 'received' then from_location_id is null and to_location_id is not null
    when 'used' then from_location_id is not null and to_location_id is null and job_material_id is not null
    when 'moved' then from_location_id is not null and to_location_id is not null
    when 'counted' then count_id is not null and (from_location_id is null) <> (to_location_id is null)
    when 'removed' then from_location_id is not null and to_location_id is null
  end),
  check (job_material_id is null or kind = 'used'),
  check (po_line_id is null or kind = 'received'),
  -- These cascade only with the whole business: inventory_history_guard keeps a part or a location
  -- that has moves.
  foreign key (company_id, service_id) references public.services (company_id, id) on delete cascade,
  foreign key (company_id, from_location_id) references public.stock_locations (company_id, id) on delete cascade,
  foreign key (company_id, to_location_id) references public.stock_locations (company_id, id) on delete cascade,
  foreign key (company_id, job_id) references public.jobs (company_id, id) on delete set null (job_id),
  foreign key (company_id, po_line_id) references public.purchase_order_lines (company_id, id) on delete set null (po_line_id),
  foreign key (company_id, count_id) references public.stock_counts (company_id, id) on delete cascade
);
create index stock_moves_from_idx on public.stock_moves (from_location_id, service_id) where from_location_id is not null;
create index stock_moves_to_idx on public.stock_moves (to_location_id, service_id) where to_location_id is not null;
create index stock_moves_service_idx on public.stock_moves (service_id);
create index stock_moves_company_idx on public.stock_moves (company_id, moved_at desc);
create index stock_moves_po_line_idx on public.stock_moves (po_line_id) where po_line_id is not null;
create index stock_moves_job_idx on public.stock_moves (job_id) where job_id is not null;

-- What each location has: what came onto it, less what went off it. Under the reader's own rules.
create view public.stock_on_hand with (security_invoker = true) as
select m.company_id, m.location_id, m.service_id, sum(m.quantity)::numeric(14, 3) as quantity, max(m.moved_at) as last_moved_at
from (
  select company_id, to_location_id as location_id, service_id, quantity, moved_at from public.stock_moves where to_location_id is not null
  union all
  select company_id, from_location_id, service_id, -quantity, moved_at from public.stock_moves where from_location_id is not null
) m
group by m.company_id, m.location_id, m.service_id;
grant select on public.stock_on_hand to authenticated, service_role;

create table public.stock_targets (
  company_id uuid not null,
  location_id uuid not null,
  service_id uuid not null,
  -- Low below this many.
  min_quantity numeric(14, 3) not null check (min_quantity >= 0 and min_quantity <= 1000000),
  -- Restocked up to this many (min_quantity when there's none).
  max_quantity numeric(14, 3) check (max_quantity > 0 and max_quantity <= 1000000),
  updated_at timestamptz not null default now(),
  primary key (location_id, service_id),
  check (max_quantity is null or max_quantity >= min_quantity),
  foreign key (company_id, location_id) references public.stock_locations (company_id, id) on delete cascade,
  foreign key (company_id, service_id) references public.services (company_id, id) on delete cascade
);

-- A part logged on a job from a location comes off there: the material's "used" move follows it.
alter table public.job_materials add column from_location_id uuid;
alter table public.job_materials add constraint job_materials_from_location_fkey foreign key (company_id, from_location_id)
  references public.stock_locations (company_id, id) on delete set null (from_location_id);
comment on column public.job_materials.from_location_id is 'The truck or shop it came from (Inventory): it comes off that location''s stock.';

create function private.job_material_stock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.from_location_id is null then
    delete from public.stock_moves where job_material_id = new.id;
    return null;
  end if;
  if new.service_id is null then
    raise exception 'Pick the part from the price list to take it off a truck or the shop.' using errcode = '22023';
  end if;
  insert into public.stock_moves (company_id, kind, service_id, quantity, from_location_id, job_material_id, job_id, moved_by, moved_at)
  values (new.company_id, 'used', new.service_id, new.quantity, new.from_location_id, new.id, new.job_id, new.logged_by, new.logged_at)
  on conflict (job_material_id) do update set
    service_id = excluded.service_id, quantity = excluded.quantity, from_location_id = excluded.from_location_id,
    job_id = excluded.job_id, moved_by = excluded.moved_by, moved_at = excluded.moved_at;
  return null;
end $$;
create trigger stock_used after insert or update of service_id, quantity, from_location_id, job_id, logged_by, logged_at on public.job_materials
  for each row execute function private.job_material_stock();

-- ---------------------------------------------------------------------------------------------
-- What history keeps
-- ---------------------------------------------------------------------------------------------

-- A part with stock or orders stays on the price list (hidden from quotes if it's done with), and a
-- location with moves is turned off, not deleted: either would take part of the history with it.
-- Not when the whole business is being deleted (its row is gone by then).
create function private.inventory_history_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.companies where id = old.company_id) then
    return old;
  end if;
  if tg_table_name = 'services' and (exists (select 1 from public.stock_moves where service_id = old.id)
       or exists (select 1 from public.purchase_order_lines where service_id = old.id)) then
    raise exception '% has stock or orders in Inventory, so it stays on the price list. Hide it from quotes instead.', old.name using errcode = '22023';
  elsif tg_table_name = 'stock_locations' and exists (
       select 1 from public.stock_moves where from_location_id = old.id or to_location_id = old.id) then
    raise exception '% has stock history, so it stays. Turn it off instead.', old.name using errcode = '22023';
  elsif tg_table_name = 'purchase_orders' and exists (
       select 1 from public.stock_moves m join public.purchase_order_lines l on l.id = m.po_line_id where l.order_id = old.id) then
    raise exception 'Parts on order #% were received already, so it stays. Cancel it instead.', old.number using errcode = '22023';
  elsif tg_table_name = 'purchase_order_lines' and exists (select 1 from public.stock_moves where po_line_id = old.id) then
    raise exception 'Some of the % on this order were received already, so the line stays.', old.name using errcode = '22023';
  end if;
  return old;
end $$;
create trigger inventory_history_guard before delete on public.services for each row execute function private.inventory_history_guard();
create trigger inventory_history_guard before delete on public.stock_locations for each row execute function private.inventory_history_guard();
create trigger inventory_history_guard before delete on public.purchase_orders for each row execute function private.inventory_history_guard();
create trigger inventory_history_guard before delete on public.purchase_order_lines for each row execute function private.inventory_history_guard();

-- A line some of which came can't become another part.
create function private.purchase_order_line_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.service_id is distinct from old.service_id and exists (select 1 from public.stock_moves where po_line_id = old.id) then
    raise exception 'Some of the % on this order were received already. Add the other part as a line of its own.', old.name using errcode = '22023';
  end if;
  return new;
end $$;
create trigger purchase_order_line_guard before update of service_id on public.purchase_order_lines
  for each row execute function private.purchase_order_line_guard();

-- An order says it came only when receiving put its parts in stock (purchase_order_refresh).
create function private.purchase_order_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_receiving boolean := coalesce(current_setting('crewtavo.receiving', true), '') = 'on';
begin
  if new.status is distinct from old.status and not v_receiving then
    if new.status in ('partial', 'received') then
      raise exception 'Parts are received with Receive, so they go into stock.' using errcode = '22023';
    end if;
    if old.status in ('partial', 'received') and new.status <> 'cancelled' then
      raise exception 'Parts on order #% were received already.', old.number using errcode = '22023';
    end if;
  end if;
  if new.status = 'sent' and old.status = 'draft' then
    new.sent_at := coalesce(new.sent_at, now());
  end if;
  return new;
end $$;
create trigger purchase_order_guard before update of status on public.purchase_orders
  for each row execute function private.purchase_order_guard();

-- How much of an order has come: partial while some has, received once all of it has. A draft or a
-- cancelled order keeps its status.
create function private.purchase_order_refresh(p_order uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v_any boolean; v_all boolean; v_status text;
begin
  select coalesce(bool_or(coalesce(r.received, 0) > 0), false), coalesce(bool_and(coalesce(r.received, 0) >= l.quantity), false)
    into v_any, v_all
    from public.purchase_order_lines l
    left join lateral (select sum(m.quantity) as received from public.stock_moves m where m.po_line_id = l.id) r on true
   where l.order_id = p_order;
  v_status := case when v_all then 'received' when v_any then 'partial' else 'sent' end;
  perform set_config('crewtavo.receiving', 'on', true);
  update public.purchase_orders
     set status = v_status,
         received_at = case when v_all then coalesce(received_at, now()) end
   where id = p_order and status in ('sent', 'partial', 'received') and status is distinct from v_status;
  perform set_config('crewtavo.receiving', '', true);
end $$;

-- Taking back a receipt made by mistake takes the order back with it.
create function private.stock_move_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.po_line_id is not null then
    perform private.purchase_order_refresh(l.order_id) from public.purchase_order_lines l where l.id = old.po_line_id;
  end if;
  return null;
end $$;
create trigger stock_move_removed after delete on public.stock_moves
  for each row execute function private.stock_move_removed();

-- ---------------------------------------------------------------------------------------------
-- Who reads and changes what
-- ---------------------------------------------------------------------------------------------

-- Locations and restock levels: the team reads them; the Equipment area changes them.
select private.apply_policies('stock_locations', '{owner,admin,office,estimator,crew_lead}');
select private.restrict_area('stock_locations', 'equipment', false);
select private.apply_policies('stock_targets', '{owner,admin,office,estimator,crew_lead}');
select private.restrict_area('stock_targets', 'equipment', false);

-- Moves and counts are made through the functions below, which hold each to its rules. The team
-- reads them; the Equipment area takes back a move made by mistake (not a part used on a job: that
-- one goes with its material).
alter table public.stock_moves enable row level security;
create policy stock_moves_read on public.stock_moves for select to authenticated using (private.is_member(company_id));
create policy stock_moves_delete on public.stock_moves for delete to authenticated using (
  kind <> 'used' and private.has_role(company_id, '{owner,admin,office,estimator,crew_lead}') and private.has_perm(company_id, 'equipment'));
alter table public.stock_counts enable row level security;
create policy stock_counts_read on public.stock_counts for select to authenticated using (private.is_member(company_id));

-- Suppliers, orders and their lines carry costs: the office with Job costs and profit.
select private.apply_policies('suppliers', '{owner,admin,office}', '{owner,admin,office}');
select private.restrict_area('suppliers', 'job_costs', true);
select private.apply_policies('purchase_orders', '{owner,admin,office}', '{owner,admin,office}');
select private.restrict_area('purchase_orders', 'job_costs', true);
select private.apply_policies('purchase_order_lines', '{owner,admin,office}', '{owner,admin,office}');
select private.restrict_area('purchase_order_lines', 'job_costs', true);

select private.add_touch_triggers(array['stock_locations', 'stock_targets', 'suppliers', 'purchase_orders', 'purchase_order_lines']);

-- ---------------------------------------------------------------------------------------------
-- Moving, adding, removing and counting
-- ---------------------------------------------------------------------------------------------

-- The parts in one call, [{"service_id": ..., "quantity": ...}]: each from the company's price list,
-- each more than none (or none, when p_zero: a count that found none).
create function private.stock_items(p_company uuid, p_items jsonb, p_zero boolean default false)
returns table (service_id uuid, name text, quantity numeric)
language plpgsql stable security definer set search_path = '' as $$
declare
  x jsonb;
  v_id uuid;
  v_qty numeric;
  v_name text;
begin
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Say which parts, and how many of each (up to 500 at once).' using errcode = '22023';
  end if;
  for x in select e from jsonb_array_elements(p_items) e loop
    begin
      v_id := (x ->> 'service_id')::uuid;
      v_qty := round((x ->> 'quantity')::numeric, 3);
    exception when others then
      raise exception 'Each part needs its price list item and how many.' using errcode = '22023';
    end;
    select s.name into v_name from public.services s where s.id = v_id and s.company_id = p_company;
    if not found then
      raise exception 'That part isn''t on the price list.' using errcode = '22023';
    end if;
    if v_qty is null or v_qty < 0 or (v_qty = 0 and not p_zero) or v_qty > 1000000 then
      raise exception 'Enter how many % (more than none).', v_name using errcode = '22023';
    end if;
    service_id := v_id;
    name := v_name;
    quantity := v_qty;
    return next;
  end loop;
end $$;
revoke all on function private.stock_items(uuid, jsonb, boolean) from public;

-- Parts from one location to another: a tech taking parts from another van, or restocking a truck
-- from the shop. Anyone on the team, as the parts move in their hands. Returns how many parts moved.
create function public.move_stock(p_from uuid, p_to uuid, p_items jsonb, p_note text default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  f public.stock_locations;
  t public.stock_locations;
  v_count integer;
begin
  select * into f from public.stock_locations where id = p_from;
  select * into t from public.stock_locations where id = p_to;
  if f.id is null or t.id is null or f.company_id <> t.company_id or not private.is_member(f.company_id) then
    raise exception 'Location not found' using errcode = 'P0002';
  end if;
  if f.id = t.id then
    raise exception 'Pick two different places to move parts between.' using errcode = '22023';
  end if;
  if not t.active then
    raise exception '% is turned off. Turn it back on to move parts onto it.', t.name using errcode = '22023';
  end if;
  insert into public.stock_moves (company_id, kind, service_id, quantity, from_location_id, to_location_id, note)
  select f.company_id, 'moved', i.service_id, i.quantity, f.id, t.id, nullif(trim(p_note), '')
  from private.stock_items(f.company_id, p_items) i;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- Parts onto a location that didn't come on an order (p_kind 'received': bought at the counter,
-- brought back from a job), or off it for good ('removed': returned to the supplier, damaged, lost).
-- Anyone on the team. Returns how many parts it changed.
create function public.change_stock(p_location uuid, p_kind text, p_items jsonb, p_note text default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  l public.stock_locations;
  v_count integer;
begin
  select * into l from public.stock_locations where id = p_location;
  if not found or not private.is_member(l.company_id) then
    raise exception 'Location not found' using errcode = 'P0002';
  end if;
  if p_kind is null or p_kind not in ('received', 'removed') then
    raise exception 'Say whether the parts came in or went out.' using errcode = '22023';
  end if;
  if p_kind = 'received' and not l.active then
    raise exception '% is turned off. Turn it back on to add parts to it.', l.name using errcode = '22023';
  end if;
  insert into public.stock_moves (company_id, kind, service_id, quantity, from_location_id, to_location_id, note)
  select l.company_id, p_kind, i.service_id, i.quantity,
         case when p_kind = 'removed' then l.id end, case when p_kind = 'received' then l.id end, nullif(trim(p_note), '')
  from private.stock_items(l.company_id, p_items) i;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- A count of a location: [{"service_id", "quantity"}] as found on the shelf or the truck. Each part
-- counted becomes what was found, with a "counted" move for the difference, so what was off stays in
-- the history. Parts not in the count are left as they were. Anyone on the team. One count of a
-- location at a time. Returns the count.
create function public.count_stock(p_location uuid, p_items jsonb, p_note text default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  l public.stock_locations;
  v_count uuid;
  v_parts integer;
  v_off integer;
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
  select (select count(*) from counted), (select count(*) from made) into v_parts, v_off;
  update public.stock_counts set parts = v_parts, parts_off = v_off where id = v_count;
  return v_count;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Orders: receiving, and ordering what's low
-- ---------------------------------------------------------------------------------------------

-- Parts of an order arrive: [{"line_id", "quantity", "location_id"?}], each into the order's
-- location unless another is named. More than was ordered is fine (the supplier sent extra); none
-- skips the line. A draft received is sent. Returns the order's status after.
create function public.receive_purchase_order(p_order uuid, p_items jsonb, p_note text default null) returns text
language plpgsql security definer set search_path = '' as $$
declare
  o public.purchase_orders;
  x jsonb;
  ln public.purchase_order_lines;
  v_qty numeric;
  v_loc uuid;
  v_status text;
begin
  select * into o from public.purchase_orders where id = p_order for update;
  if not found or not (private.has_role(o.company_id, '{owner,admin,office}') and private.has_perm(o.company_id, 'job_costs')) then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;
  if o.status = 'cancelled' then
    raise exception 'Order #% was cancelled. Make it a draft again to receive it.', o.number using errcode = '22023';
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 then
    raise exception 'Say how many of each part came.' using errcode = '22023';
  end if;
  for x in select e from jsonb_array_elements(p_items) e loop
    begin
      select * into ln from public.purchase_order_lines where id = (x ->> 'line_id')::uuid and order_id = o.id;
      v_qty := round(coalesce((x ->> 'quantity')::numeric, 0), 3);
      v_loc := coalesce((x ->> 'location_id')::uuid, o.location_id);
    exception when invalid_text_representation then
      raise exception 'Each part needs its line on the order and how many came.' using errcode = '22023';
    end;
    if ln.id is null then
      raise exception 'That part isn''t on order #%.', o.number using errcode = '22023';
    end if;
    continue when v_qty = 0;
    if v_qty < 0 or v_qty > 1000000 then
      raise exception 'Enter how many % came.', ln.name using errcode = '22023';
    end if;
    if v_loc is null or not exists (select 1 from public.stock_locations where id = v_loc and company_id = o.company_id) then
      raise exception 'Say where the % went: a truck or the shop.', ln.name using errcode = '22023';
    end if;
    insert into public.stock_moves (company_id, kind, service_id, quantity, to_location_id, po_line_id, job_id, note)
    values (o.company_id, 'received', ln.service_id, v_qty, v_loc, ln.id, o.job_id, nullif(trim(p_note), ''));
    ln := null;
  end loop;
  if o.status = 'draft' then
    update public.purchase_orders set status = 'sent' where id = o.id;
  end if;
  perform private.purchase_order_refresh(o.id);
  select status into v_status from public.purchase_orders where id = o.id;
  return v_status;
end $$;

-- A draft order for what's low at a location: each part below its restock level, enough to fill it
-- up to its level, less what's on it already and what's on its way there on other orders. At the
-- price list's cost, with the supplier's part number from the last time it was ordered from them.
-- Returns the order, or null when nothing's low.
create function public.restock_order(p_location uuid, p_supplier uuid default null) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  l public.stock_locations;
  v_need jsonb;
  v_order uuid;
begin
  select * into l from public.stock_locations where id = p_location;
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

-- The truck whose crew this person is on (or leads), for "My truck" and as where their parts come
-- from by default. Null when they have none.
create function public.my_stock_location(p_company uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select l.id
  from public.stock_locations l
  join public.equipment e on e.id = l.equipment_id
  join public.crews c on c.id = e.crew_id
  where l.company_id = p_company and l.active and private.is_member(p_company)
    and (c.lead_user_id = (select auth.uid()) or exists (
      select 1 from public.crew_members cm where cm.crew_id = c.id and cm.user_id = (select auth.uid())))
  order by (c.lead_user_id = (select auth.uid())) desc, l.name
  limit 1
$$;

revoke execute on function public.move_stock(uuid, uuid, jsonb, text), public.change_stock(uuid, text, jsonb, text),
  public.count_stock(uuid, jsonb, text), public.receive_purchase_order(uuid, jsonb, text), public.restock_order(uuid, uuid),
  public.my_stock_location(uuid) from public, anon;
grant execute on function public.move_stock(uuid, uuid, jsonb, text), public.change_stock(uuid, text, jsonb, text),
  public.count_stock(uuid, jsonb, text), public.receive_purchase_order(uuid, jsonb, text), public.restock_order(uuid, uuid),
  public.my_stock_location(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The app's switch
-- ---------------------------------------------------------------------------------------------

-- As 20261113000100_snow_app.sql, with Inventory.
create or replace function public.trade_app_set_enabled(p_company uuid, p_app text, p_enabled boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_key text := case p_app when 'paving' then 'paving_app' when 'roofing' then 'roofing_app' when 'snow' then 'snow_app'
  when 'inventory' then 'inventory_app' end;
begin
  if v_key is null then
    raise exception 'There''s no app called %', p_app using errcode = '22023';
  end if;
  if not (private.has_role(p_company, '{owner,admin}') and private.has_perm(p_company, 'apps')) then
    raise exception 'Only owners and admins who connect apps can install %', initcap(p_app) using errcode = '42501';
  end if;
  update public.companies
     set settings = jsonb_set(coalesce(settings, '{}'), array[v_key],
       (case when jsonb_typeof(settings -> v_key) = 'object' then settings -> v_key else '{}'::jsonb end)
         || jsonb_build_object('enabled', p_enabled, 'changed_at', now()))
   where id = p_company;
  if p_app = 'snow' and p_enabled then perform private.install_snow_automations(p_company); end if;
  return p_enabled;
end $$;

-- As 20261118000200_storage_cost_limits.sql, with inventory_app among the apps.
create or replace function private.company_settings_area_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_gate record;
  v_key text;
begin
  if (select auth.uid()) is null or new.settings is not distinct from old.settings then
    return new;
  end if;
  for v_gate in
    select * from (values
      ('apps', array['careers', 'drive', 'inventory_app', 'paving_app', 'roofing_app', 'snow_app', 'team_chat', 'website_analytics', 'website_forms']),
      ('settings', array['weather_rules', 'weather_source', 'files']),
      ('subs', array['subs'])) g(area, keys)
  loop
    continue when private.has_perm(new.id, v_gate.area);
    foreach v_key in array v_gate.keys loop
      if new.settings -> v_key is distinct from old.settings -> v_key then
        new.settings := case when old.settings -> v_key is null then coalesce(new.settings, '{}') - v_key
          else jsonb_set(coalesce(new.settings, '{}'), array[v_key], old.settings -> v_key) end;
      end if;
    end loop;
  end loop;
  return new;
end $$;

-- As 20261203100100_assistant_role_limits.sql, with whether Inventory is installed, so the crew's
-- phone shows their truck. Mirrors fieldSettings in packages/core/src/companySettings.ts.
create or replace function private.field_settings(p_settings jsonb) returns jsonb
language sql immutable parallel safe set search_path = '' as $$
  select coalesce(jsonb_object_agg(e.key,
           case when e.key = any (array['team_chat', 'drive', 'marketing', 'paving_app', 'roofing_app', 'snow_app', 'inventory_app', 'careers', 'website'])
                then jsonb_build_object('enabled', case when jsonb_typeof(e.value) = 'object' then e.value -> 'enabled' end)
                when e.key = 'assistants'
                then jsonb_build_object('roles', case when jsonb_typeof(e.value) = 'object' then e.value -> 'roles' end)
                else e.value end), '{}')
  from jsonb_each(case when jsonb_typeof(p_settings) = 'object' then p_settings else '{}' end) e
  where e.key = any (array['clock', 'branding', 'working_hours', 'schedule', 'depot', 'arrival_window_min', 'maps', 'files',
                           'contact_messages', 'receipt_reading', 'assistants',
                           'team_chat', 'drive', 'marketing', 'paving_app', 'roofing_app', 'snow_app', 'inventory_app', 'careers', 'website'])
$$;

-- ---------------------------------------------------------------------------------------------
-- AI assistants: two areas of their own (packages/core/src/assistants.ts)
-- ---------------------------------------------------------------------------------------------
--
--   stock    truck stock: locations, restock levels, moving, adding, removing and counting parts
--   orders   suppliers and parts orders: money, so "Full access, no money" leaves them out

alter table public.assistant_connections drop constraint assistant_connections_areas_check;
alter table public.assistant_connections add constraint assistant_connections_areas_check
  check (areas <@ array['clients', 'records', 'jobs', 'schedule', 'time', 'quotes', 'invoices', 'pay',
    'company', 'prices', 'crews', 'checklists', 'booking', 'guides', 'automations', 'team',
    'templates', 'marketing', 'promos', 'stock', 'orders']);

create or replace function private.assistant_money_area(p_area text) returns boolean
language sql immutable set search_path = '' as $$
  select p_area in ('prices', 'quotes', 'invoices', 'pay', 'promos', 'orders')
$$;

-- As 20261123100600_assistant_prices_are_money.sql, with Inventory's functions.
create or replace function private.assistant_rpc_area(p_function text) returns text
language sql immutable set search_path = '' as $$
  select case p_function
    when 'apply_price_change' then 'prices'
    when 'change_stock' then 'stock'
    when 'convert_quote_to_job' then 'quotes'
    when 'count_stock' then 'stock'
    when 'create_invoice_for_job' then 'invoices'
    when 'duplicate_quote' then 'quotes'
    when 'edit_invoice' then 'invoices'
    when 'merge_clients' then 'invoices'
    when 'merge_company_settings' then 'company'
    when 'move_stock' then 'stock'
    when 'quote_exact_sent' then 'quotes'
    when 'receive_purchase_order' then 'orders'
    when 'remove_late_fee' then 'invoices'
    when 'restock_order' then 'orders'
    when 'set_checklist_services' then 'checklists'
    when 'set_weather_rules' then 'schedule'
    when 'undo_price_change' then 'prices'
  end
$$;

-- As 20261123100600_assistant_prices_are_money.sql, with Inventory's tables.
create or replace function private.assistant_table_area(p_table text) returns text
language sql immutable set search_path = '' as $$
  select case p_table
    when 'clients' then 'clients'
    when 'client_contacts' then 'clients'
    when 'properties' then 'clients'
    when 'property_access' then 'clients'
    when 'property_assets' then 'clients'
    when 'requests' then 'records'
    when 'messages' then 'records'
    when 'jobs' then 'jobs'
    when 'job_line_items' then 'prices'
    when 'visit_extras' then 'prices'
    when 'visits' then 'schedule'
    when 'visit_assignees' then 'schedule'
    when 'visit_equipment' then 'schedule'
    when 'routes' then 'schedule'
    when 'time_entries' then 'time'
    when 'quotes' then 'quotes'
    when 'quote_line_items' then 'quotes'
    when 'quote_options' then 'quotes'
    when 'invoices' then 'invoices'
    when 'invoice_line_items' then 'invoices'
    when 'payments' then 'invoices'
    when 'pay_periods' then 'pay'
    when 'pay_period_lines' then 'pay'
    when 'companies' then 'company'
    when 'services' then 'prices'
    when 'crews' then 'crews'
    when 'crew_members' then 'crews'
    when 'checklist_templates' then 'checklists'
    when 'intake_forms' then 'booking'
    when 'sop_pages' then 'guides'
    when 'sop_categories' then 'guides'
    when 'automation_rules' then 'automations'
    when 'memberships' then 'team'
    when 'company_roles' then 'team'
    when 'document_templates' then 'templates'
    when 'contract_sections' then 'templates'
    when 'campaigns' then 'marketing'
    when 'promo_codes' then 'promos'
    when 'stock_locations' then 'stock'
    when 'stock_targets' then 'stock'
    when 'stock_moves' then 'stock'
    when 'suppliers' then 'orders'
    when 'purchase_orders' then 'orders'
    when 'purchase_order_lines' then 'orders'
  end
$$;

-- As 20261203100100_assistant_role_limits.sql, naming the new areas when they're refused, and parts
-- orders among money.
create or replace function hooks.before_request() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_method text := current_setting('request.method', true);
  v_path text := coalesce(current_setting('request.path', true), '');
  v_table text := ltrim(v_path, '/');
  v_area text;
  v_level text;
  v_areas text[];
  v_switch jsonb;
  -- Taking someone off a crew or a visit, or a machine off a visit, is a change, not deleting.
  v_delete boolean := v_method = 'DELETE' and ltrim(v_path, '/') not in ('crew_members', 'visit_assignees', 'visit_equipment');
begin
  if private.assistant_client() is null then return; end if;
  v_switch := private.assistant_switch();
  if v_path = '/rpc/assistant_switch' then
    perform set_config('transaction_read_only', 'on', true);
    return;
  end if;
  if v_switch ->> 'state' = 'off' then
    raise exception using errcode = 'PT403', message = case when v_switch ? 'role' then format(
      '%s hasn''t turned AI assistants on for your role. An owner or admin can, in Crewtavo, under Settings → AI assistants.', v_switch ->> 'company')
    else format(
      'AI assistants are turned off for %s. An owner or admin can turn them on in Crewtavo, under Settings → AI assistants.', v_switch ->> 'company') end;
  end if;
  if v_method in ('GET', 'HEAD') then
    perform set_config('transaction_read_only', 'on', true);
    return;
  end if;
  if v_path like '/rpc/%' then
    -- A function that writes for its area, or one that answers but can't write. One that removes
    -- something for good (merging two clients deletes one) needs what deleting a row needs.
    v_area := private.assistant_rpc_area(substr(v_path, 6));
    v_delete := v_area is not null and private.assistant_rpc_deletes(substr(v_path, 6));
    if v_delete and not private.assistant_may_change(v_area, true) and private.assistant_may_change(v_area, false) then
      raise exception using errcode = 'PT403',
        message = 'This assistant can''t delete things. Only an assistant with full access can, in Crewtavo, under Settings → AI assistants.';
    end if;
    if v_area is null or not private.assistant_may_change(v_area, v_delete) then
      perform set_config('transaction_read_only', 'on', true);
    end if;
    return;
  end if;
  v_area := private.assistant_table_area(v_table);
  if v_area is not null and private.assistant_may_change(v_area, v_delete) then return; end if;
  select a.level, a.areas into v_level, v_areas from public.assistant_connections a
  where a.user_id = (select auth.uid()) and a.client_id = private.assistant_client();
  raise exception using errcode = 'PT403', message = case
    when v_switch ->> 'state' = 'read_only' and v_switch ? 'role' then format(
      'For your role, %s lets assistants only look things up, not make changes. An owner or admin can change this in Crewtavo, under Settings → AI assistants.', v_switch ->> 'company')
    when v_switch ->> 'state' = 'read_only' then format(
      'Assistants can only look things up for %s, not make changes. An owner or admin can change this in Crewtavo, under Settings → AI assistants.', v_switch ->> 'company')
    when v_area is null then 'An AI assistant can''t change this. Do it in Crewtavo itself.'
    -- The person let it, and only the role's limit stands in the way.
    when v_switch ->> 'state' = 'changes' and (v_level = 'full'
      or (v_level = 'full_no_money' and not private.assistant_money_area(v_area))
      or (v_level = 'areas' and not v_delete and v_area = any (v_areas))) then format(
      'For your role, %s lets assistants make changes, but not to money (prices, quotes, invoices, payments, pay, promo codes or parts orders) and not delete things. An owner or admin can change this in Crewtavo, under Settings → AI assistants.', v_switch ->> 'company')
    when v_level = 'full_no_money' and private.assistant_money_area(v_area) then
      'This assistant can''t change money: prices, quotes, invoices, payments, pay, promo codes or parts orders. To let it, give it Full access in Crewtavo, under Settings → AI assistants.'
    when v_delete and v_level = 'areas' then
      'This assistant can''t delete things. Only an assistant with full access can, in Crewtavo, under Settings → AI assistants.'
    else format('This assistant can''t change %s. To let it, choose what it can change in Crewtavo, under Settings → AI assistants.', case v_area
      when 'clients' then 'clients and properties' when 'records' then 'requests and notes' when 'jobs' then 'jobs'
      when 'schedule' then 'the schedule' when 'time' then 'clocks and timesheets' when 'quotes' then 'quotes'
      when 'invoices' then 'invoices and payments' when 'pay' then 'pay' when 'company' then 'company details'
      when 'prices' then 'prices' when 'crews' then 'crews' when 'checklists' then 'checklists'
      when 'booking' then 'booking forms' when 'guides' then 'guides' when 'team' then 'people and roles'
      when 'templates' then 'document styles and contract terms' when 'marketing' then 'campaigns, reviews and social posts'
      when 'promos' then 'promo codes' when 'stock' then 'truck stock' when 'orders' then 'parts orders' else 'automations' end)
  end;
end $$;

-- Policies above that ask about membership check it once per query (20261018000990_policy_lookups).
select private.fold_member_checks('public.stock_locations');
select private.fold_member_checks('public.stock_targets');
select private.fold_member_checks('public.stock_moves');
select private.fold_member_checks('public.stock_counts');
select private.fold_member_checks('public.suppliers');
select private.fold_member_checks('public.purchase_orders');
select private.fold_member_checks('public.purchase_order_lines');

notify pgrst, 'reload schema';
