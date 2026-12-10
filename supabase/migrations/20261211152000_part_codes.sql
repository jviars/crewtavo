-- Barcodes on parts (Inventory): a part's barcode or QR code, scanned with the phone's camera to find
-- it, add it or count it. A part is a price list item (services), which crews can't read, so they get
-- each part's code with its name and unit from material_choices, and put a code on a part through
-- set_part_code: anyone on the team (not a sub) on a part with none yet; changing or taking off a
-- code is for those who keep the price list. A code is one part's in a business.

alter table public.services add column barcode text
  constraint services_barcode_check check (barcode is null or (barcode = btrim(barcode) and length(barcode) between 1 and 200));
create unique index services_barcode_idx on public.services (company_id, barcode) where barcode is not null;
comment on column public.services.barcode is 'The part''s barcode or QR code, as scanned (Inventory). One part''s in a business.';

-- As 20261017002500_change_orders_and_materials.sql, with each part's code.
drop function public.material_choices(uuid);
create function public.material_choices(p_company uuid)
returns table (id uuid, name text, unit text, category text, barcode text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name, s.unit, s.category, s.barcode from public.services s
  where s.company_id = p_company and s.active and private.is_member(p_company)
  order by s.sort, s.name
$$;
revoke execute on function public.material_choices(uuid) from public, anon;
grant execute on function public.material_choices(uuid) to authenticated;

-- Puts a code on a part (null or empty takes it off). The code is kept as scanned, without spaces
-- around it.
create function public.set_part_code(p_part uuid, p_code text) returns void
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
  if s.barcode is not distinct from v_code then
    return;
  end if;
  if s.barcode is not null and not private.has_role(s.company_id, '{owner,admin,office,estimator}') then
    raise exception '% has a code already. Ask the office to change it.', s.name using errcode = '42501';
  end if;
  if v_code is not null then
    select x.name into v_other from public.services x where x.company_id = s.company_id and x.barcode = v_code and x.id <> s.id;
    if found then
      raise exception 'That code is on % already.', v_other using errcode = '23505';
    end if;
  end if;
  update public.services set barcode = v_code where id = s.id;
end $$;
revoke execute on function public.set_part_code(uuid, text) from public, anon;
grant execute on function public.set_part_code(uuid, text) to authenticated;

notify pgrst, 'reload schema';
