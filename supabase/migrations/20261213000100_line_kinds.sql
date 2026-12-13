-- System lines are known by a kind, not by the English words they happen to print: a price set
-- on site is site_adjustment on quote lines, and a change order's discount is change_order_discount
-- on job lines. Rows already here are filled once from the labels they had before. The quote-line
-- trigger adopts rows an older release still writes by name while this migration is being deployed.

alter table public.quote_line_items add column kind text;
alter table public.quote_line_items add constraint quote_line_items_kind_check check (kind is null or kind = 'site_adjustment');
comment on column public.quote_line_items.kind is 'site_adjustment: the line a price set on site put here. Null for ordinary lines; the printed name can change without changing what the line is.';

alter table public.job_line_items add column kind text;
alter table public.job_line_items add constraint job_line_items_kind_check check (kind is null or kind = 'change_order_discount');
comment on column public.job_line_items.kind is 'change_order_discount: the discount a change order carried onto the job. Null for ordinary lines; the printed name can change without changing what the line is.';
comment on column public.quotes.range_lines is 'The lines the range was made from: [{id, service_id, kind, name, quantity, unit, unit_price, unit_cost, taxable, formula, total}].';

create function private.fill_line_kinds() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_quote integer; v_job integer; v_snapshot integer;
begin
  update public.quote_line_items
  set kind = 'site_adjustment'
  where kind is null and name = 'Price adjustment' and service_id is null and coalesce(formula, '') = '';
  get diagnostics v_quote = row_count;
  update public.job_line_items
  set kind = 'change_order_discount'
  where kind is null and name = 'Change order discount' and service_id is null and quantity = 1 and unit_price < 0;
  get diagnostics v_job = row_count;
  -- A range already out keeps the lines it was made from as jsonb, so the same mark goes in there.
  with snap as (
    select q.id, e.n, e.r,
           case when jsonb_typeof(e.r) = 'object' and not e.r ? 'kind'
                  and e.r ->> 'name' = 'Price adjustment' and e.r ->> 'service_id' is null and coalesce(e.r ->> 'formula', '') = ''
                then e.r || '{"kind": "site_adjustment"}'::jsonb else e.r end as out
    from public.quotes q
    cross join lateral jsonb_array_elements(q.range_lines) with ordinality as e(r, n)
    where q.range_lines is not null and jsonb_typeof(q.range_lines) = 'array'
  ), changed as (
    select id, jsonb_agg(out order by n) as lines, bool_or(out is distinct from r) as any_change
    from snap group by id
  )
  update public.quotes q set range_lines = c.lines
  from changed c where q.id = c.id and c.any_change;
  get diagnostics v_snapshot = row_count;
  return v_quote + v_job + v_snapshot;
end $$;

select private.fill_line_kinds();

create function private.quote_line_kind() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind is null and new.name = 'Price adjustment' and new.service_id is null and coalesce(new.formula, '') = '' then
    new.kind := 'site_adjustment';
  end if;
  return new;
end $$;

create trigger line_kind before insert on public.quote_line_items
for each row execute function private.quote_line_kind();

revoke all on function private.fill_line_kinds(), private.quote_line_kind() from public;



drop function private.carry_quote_discount(uuid, uuid, text);

create function private.carry_quote_discount(p_quote uuid, p_job uuid, p_label text, p_kind text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare q public.quotes; v_base numeric; v_base_taxable numeric; v_discount numeric; v_taxable_part numeric; v_billing text;
begin
  select * into q from public.quotes where id = p_quote;
  if not found or q.discount_amount <= 0 then
    return;
  end if;
  -- Called from convert_quote_to_job as the user (the backfill in 20261031000600 runs as the owner).
  if auth.uid() is not null and not private.has_role(q.company_id, '{owner,admin,office,estimator}') then
    raise exception 'Quote not found' using errcode = 'P0002';
  end if;
  select coalesce(sum(round(quantity * unit_price, 2)) filter (where unit_price > 0), 0),
         coalesce(sum(round(quantity * unit_price, 2)) filter (where taxable and unit_price > 0), 0)
    into v_base, v_base_taxable
  from public.quote_line_items where quote_id = q.id and selected;
  v_discount := least(q.discount_amount, greatest(q.subtotal, 0));
  if v_discount <= 0 or v_base <= 0 then
    return;
  end if;
  -- A typed discount has no code and no rule, and comes off every visit as a plain line.
  v_billing := case
    when coalesce(q.promo_every_visit, (select p.every_visit from public.promo_codes p where p.id = q.promo_code_id)) then 'every_visit'
    when q.promo_every_visit is not null or q.promo_code_id is not null then 'once' end;
  v_taxable_part := round(v_discount * v_base_taxable / v_base, 2);
  if v_taxable_part > 0 then
    insert into public.job_line_items (company_id, job_id, name, quantity, unit, unit_price, taxable, sort, discount_billing, discount_key, kind, source_quote_id)
    values (q.company_id, p_job, p_label, 1, 'ea', -v_taxable_part, true, 100000, v_billing, case when v_billing is not null then q.id end,
            p_kind, case when p_kind = 'change_order_discount' then q.id end);
  end if;
  if v_discount - v_taxable_part > 0 then
    insert into public.job_line_items (company_id, job_id, name, quantity, unit, unit_price, taxable, sort, discount_billing, discount_key, kind, source_quote_id)
    values (q.company_id, p_job, p_label, 1, 'ea', -(v_discount - v_taxable_part), false, 100001, v_billing, case when v_billing is not null then q.id end,
            p_kind, case when p_kind = 'change_order_discount' then q.id end);
  end if;
end $$;

revoke all on function private.carry_quote_discount(p_quote uuid, p_job uuid, p_label text, p_kind text) from public;
grant all on function private.carry_quote_discount(p_quote uuid, p_job uuid, p_label text, p_kind text) to authenticated;


CREATE OR REPLACE FUNCTION private.apply_change_order(p_quote uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare q public.quotes; v_sort integer;
begin
  select * into q from public.quotes where id = p_quote for update;
  if not found or q.change_order_for is null or q.status = 'converted' then
    return q.change_order_for;
  end if;
  -- Already on the job (it was re-opened and approved again): take off what it added before.
  delete from public.job_line_items where source_quote_id = q.id;
  select coalesce(max(sort), 0) into v_sort from public.job_line_items where job_id = q.change_order_for;
  insert into public.job_line_items (company_id, job_id, service_id, name, description, quantity, unit, unit_price, unit_cost, taxable, sort, source_quote_id)
  select company_id, q.change_order_for, service_id, name, description, quantity, unit, unit_price, unit_cost, taxable, v_sort + sort + 1, q.id
  from public.quote_line_items where quote_id = q.id and selected;
  perform private.carry_quote_discount(q.id, q.change_order_for, 'Change order discount', 'change_order_discount');
  -- The job's total (job_financials) follows its line items.
  update public.jobs set updated_at = now() where id = q.change_order_for;
  update public.quotes set status = 'converted', converted_at = now() where id = q.id;
  return q.change_order_for;
end $$;

GRANT ALL ON FUNCTION private.apply_change_order(p_quote uuid) TO authenticated;
GRANT ALL ON FUNCTION private.apply_change_order(p_quote uuid) TO service_role;

CREATE OR REPLACE FUNCTION private.backfill_job_discounts() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_jobs uuid[]; v_more uuid[];
begin
  alter table public.job_line_items disable trigger touch_job;
  with marked as (
    update public.job_line_items l set discount_billing = 'once', discount_key = coalesce(j.quote_id, j.id)
      from public.jobs j
     where j.id = l.job_id and l.discount_billing is null and l.service_id is null and l.quantity = 1 and l.unit_price < 0
       and l.source_quote_id is null and l.name like 'Promo code %'
    returning l.job_id
  )
  select coalesce(array_agg(job_id), '{}') into v_jobs from marked;
  with marked as (
    update public.job_line_items l set discount_billing = 'once', discount_key = l.source_quote_id
      from public.quotes q
     where q.id = l.source_quote_id and q.promo_code_id is not null
       and l.discount_billing is null and l.service_id is null and l.quantity = 1 and l.unit_price < 0 and l.kind = 'change_order_discount'
    returning l.job_id
  )
  select coalesce(array_agg(job_id), '{}') into v_more from marked;
  alter table public.job_line_items enable trigger touch_job;

  alter table public.invoice_line_items disable trigger lines_guard;
  alter table public.invoice_line_items disable trigger touch_invoice;
  alter table public.invoice_line_items disable trigger promo_line_guard;
  alter table public.invoice_line_items disable trigger promo_line_fit;
  with lines as (
    select distinct on (l.job_id, l.discount_key, l.taxable) l.job_id, l.discount_key, l.name, l.taxable, l.unit_price, l.sort
      from public.job_line_items l
     where l.discount_billing = 'once'
     order by l.job_id, l.discount_key, l.taxable, l.sort
  ),
  named as (
    select x.job_id, x.discount_key, x.name, x.taxable, x.unit_price, x.sort from lines x
    union all
    select u.job_id, null, u.name, u.taxable, u.unit_price, u.sort
      from public.job_line_items u
     where u.discount_billing is null and u.unit_price < 0
       and exists (select 1 from lines m where m.job_id = u.job_id and m.name = u.name and m.taxable = u.taxable)
  ),
  marked as (
    select x.*, row_number() over (partition by x.job_id, x.name, x.taxable, x.unit_price order by x.sort, x.discount_key nulls last) as rn,
           count(*) over (partition by x.job_id, x.name, x.taxable, x.unit_price) as alike
      from named x
  ),
  candidates as (
    -- typed: the job has a typed discount this line could be a copy of, its price or its Taxable box
    -- changed since (one of the two still the same).
    select il.id, i.job_id, il.name, il.taxable, il.unit_price,
           row_number() over (partition by il.invoice_id, il.name, il.taxable, il.unit_price order by il.sort, il.id) as nth,
           exists (select 1 from public.job_line_items u
                    where u.job_id = i.job_id and u.name = il.name and u.discount_billing is null and u.unit_price < 0
                      and (u.taxable = il.taxable or u.unit_price = il.unit_price)) as typed
      from public.invoice_line_items il join public.invoices i on i.id = il.invoice_id
     where il.discount_quote_id is null and il.service_id is null and il.unit_price < 0
       and exists (select 1 from lines m where m.job_id = i.job_id and m.name = il.name)
  ),
  picked as (
    select c.id, coalesce(
             -- The discounts with this price, in turn: two change orders of the same amount each get
             -- theirs, and a typed one's copies stay plain (no key).
             (select m.discount_key from marked m
               where m.job_id = c.job_id and m.name = c.name and m.taxable = c.taxable and m.unit_price = c.unit_price
                 and m.rn = (c.nth - 1) % m.alike + 1),
             -- A price changed on the draft: the job's only discount with that name and part. Not
             -- when the line could be a typed one's copy, so those (their Taxable box changed too,
             -- maybe) are never taken for the code's.
             (select min(m.discount_key::text)::uuid from lines m
               where m.job_id = c.job_id and m.name = c.name and m.taxable = c.taxable and not c.typed
              having count(*) = 1),
             -- A Taxable box changed since, on the draft or on the job's line: the job's only
             -- discount with that name, on the same terms.
             (select min(m.discount_key::text)::uuid from lines m
               where m.job_id = c.job_id and m.name = c.name and not c.typed
              having count(distinct m.discount_key) = 1)) as discount_key
      from candidates c
  )
  update public.invoice_line_items il set discount_quote_id = p.discount_key
    from picked p
   where p.id = il.id and p.discount_key is not null;
  alter table public.invoice_line_items enable trigger lines_guard;
  alter table public.invoice_line_items enable trigger touch_invoice;
  alter table public.invoice_line_items enable trigger promo_line_guard;
  alter table public.invoice_line_items enable trigger promo_line_fit;

  -- The jobs marked now: their invoices that hold less of a discount than the job's lines take off.
  insert into public.job_discount_skips (company_id, invoice_id, discount_key, created_by, held, held_elsewhere)
  select i.company_id, i.id, k.discount_key, null, h.held, k.placed - h.held
    from (select l.job_id, l.discount_key, -sum(round(l.quantity * l.unit_price, 2)) as owed,
                 coalesce((select -sum(round(il.quantity * il.unit_price, 2))
                             from public.invoice_line_items il join public.invoices i2 on i2.id = il.invoice_id
                            where i2.job_id = l.job_id and i2.status <> 'void' and il.discount_quote_id = l.discount_key), 0) as placed
            from public.job_line_items l
           where l.discount_billing = 'once' and l.job_id = any(v_jobs || v_more)
           group by l.job_id, l.discount_key) k
    join public.invoices i on i.job_id = k.job_id and i.kind in ('standard', 'visits') and i.status <> 'void'
    cross join lateral (select coalesce(-sum(round(il.quantity * il.unit_price, 2)), 0) as held
                          from public.invoice_line_items il where il.invoice_id = i.id and il.discount_quote_id = k.discount_key) h
   where h.held < k.owed
  on conflict do nothing;
  return cardinality(v_jobs) + cardinality(v_more);
end $$;

REVOKE ALL ON FUNCTION private.backfill_job_discounts() FROM PUBLIC;

CREATE OR REPLACE FUNCTION private.quote_option_added() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  q public.quotes;
  v_base numeric;
  v_base_taxable numeric;
  v_discount numeric;
  v_taxed numeric;
  v_sort integer;
begin
  update public.quotes set option_id = new.id where id = new.quote_id and option_id is null returning * into q;
  if found and q.priced_on_site_at is not null and q.status in ('draft', 'sent', 'changes_requested') then
    update public.quote_line_items set option_id = new.id
     where quote_id = q.id and option_id is null and kind = 'site_adjustment';
    if q.promo_code_id is null and q.discount_amount > 0 then
      v_discount := least(q.discount_amount, greatest(q.subtotal, 0));
      select coalesce(sum(round(quantity * unit_price, 2)) filter (where unit_price > 0), 0),
             coalesce(sum(round(quantity * unit_price, 2)) filter (where taxable and unit_price > 0), 0),
             coalesce(max(sort) + 1, 0)
        into v_base, v_base_taxable, v_sort
        from public.quote_line_items where quote_id = q.id and selected;
      v_taxed := case when v_base > 0 then round(v_discount * v_base_taxable / v_base, 2) else v_discount end;
      insert into public.quote_line_items (company_id, quote_id, option_id, name, quantity, unit, unit_price, taxable, sort, kind)
      select q.company_id, q.id, new.id, 'Price adjustment', 1, 'ea', -a.amount, a.taxable, v_sort + a.n, 'site_adjustment'
        from (values (v_taxed, true, 0), (v_discount - v_taxed, false, 1)) a(amount, taxable, n)
       where a.amount > 0;
      update public.quotes set discount_amount = 0 where id = q.id;
    end if;
  end if;
  return null;
end $$;

CREATE OR REPLACE FUNCTION private.quote_option_switch() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if new.option_id is not null then
    update public.quote_line_items
       set selected = (option_id = new.option_id and not optional)
     where quote_id = new.id and option_id is not null
       and selected is distinct from (option_id = new.option_id and not optional);
  end if;
  if old.priced_on_site_at is not null and new.priced_on_site_at is null then
    delete from public.quote_line_items
     where quote_id = new.id and kind = 'site_adjustment';
  end if;
  return null;
end $$;

CREATE OR REPLACE FUNCTION public.apply_promo_code(p_kind text, p_id uuid, p_code text, p_option uuid DEFAULT NULL::uuid, p_selected uuid[] DEFAULT NULL::uuid[]) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  q public.quotes; i public.invoices; p public.promo_codes; v_base numeric; v_option uuid;
begin
  if p_kind = 'quote' then
    select * into q from public.quotes where id = p_id for update;
    if not found then raise exception 'Quote not found' using errcode = 'P0002'; end if;
    if q.status not in ('draft', 'sent', 'changes_requested') then
      raise exception 'Promo codes can''t be added once a quote is approved.' using errcode = '22023';
    end if;
    if p_option is not null and not exists (select 1 from public.quote_options where quote_id = q.id and id = p_option) then
      raise exception 'The options on this estimate changed. Please look it over again.' using errcode = '22023';
    end if;
    -- A price agreed on site already has its discount in it (core sitePriceSet, which the API and the
    -- screens check first): its "Price adjustment" line on what counts, or, without options, the
    -- discount it set. A visit that kept the estimate's price set neither.
    if q.priced_on_site_at is not null and (
         exists (select 1 from public.quote_line_items l
                  where l.quote_id = q.id and l.kind = 'site_adjustment'
                    and (l.option_id is null or l.option_id = q.option_id) and (not l.optional or l.selected))
         or (q.option_id is null and q.promo_code_id is null and q.discount_amount > 0)) then
      raise exception 'A price was set on site for this estimate, so a promo code can''t go on it too. Set the price back to the estimate''s first.'
        using errcode = '22023';
    end if;
    v_option := coalesce(p_option, q.option_id);
    -- The lines of an option that isn't shown are all unselected: its required ones count, and its
    -- add-ons only when they're picked.
    select coalesce(sum(round(quantity * unit_price, 2)) filter (where unit_price > 0 and case
             when p_selected is not null then not optional or id = any(p_selected)
             when option_id is not null and option_id is distinct from q.option_id then not optional
             else selected end), 0) into v_base
    from public.quote_line_items where quote_id = q.id and (option_id is null or option_id = v_option);
    -- One use of a code at a time, so its limits hold when two documents take it at once.
    perform pg_advisory_xact_lock(hashtextextended('promo:' || q.company_id::text || ':' || upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')), 0));
    p := private.find_promo(q.company_id, q.client_id, p_code, v_base, q.id);
    update public.quotes set promo_code_id = p.id where id = q.id returning * into q;
    return jsonb_build_object('code', p.code, 'description', p.description, 'discount_amount', q.discount_amount, 'total', q.total);
  elsif p_kind = 'invoice' then
    select * into i from public.invoices where id = p_id for update;
    if not found then raise exception 'Invoice not found' using errcode = 'P0002'; end if;
    if i.status not in ('draft', 'sent', 'overdue') or exists (select 1 from public.payments where invoice_id = i.id) then
      raise exception 'Promo codes can only be added before an invoice is paid.' using errcode = '22023';
    end if;
    if private.bank_payment_clearing(i.id) then
      raise exception 'A bank payment for this invoice is on its way, so its promo code can''t change until it clears.' using errcode = '22023';
    end if;
    if exists (select 1 from public.invoice_line_items l where l.invoice_id = i.id and l.discount_quote_id is not null) then
      raise exception 'This invoice already has a promo code''s discount, so another code can''t go on it.' using errcode = '22023';
    end if;
    -- These bill part of the job's contract, which has the job's promo discount in it already.
    if i.kind in ('deposit', 'progress', 'retainage') and private.invoice_job_has_promo(i.id) then
      raise exception 'This job already has a promo code''s discount, so another code can''t go on this invoice.' using errcode = '22023';
    end if;
    select coalesce(sum(round(quantity * unit_price, 2)) filter (where unit_price > 0), 0) into v_base
    from public.invoice_line_items where invoice_id = i.id;
    -- One use of a code at a time, so its limits hold when two documents take it at once.
    perform pg_advisory_xact_lock(hashtextextended('promo:' || i.company_id::text || ':' || upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')), 0));
    p := private.find_promo(i.company_id, i.client_id, p_code, v_base, i.id);
    update public.invoices set promo_code_id = p.id where id = i.id returning * into i;
    return jsonb_build_object('code', p.code, 'description', p.description, 'discount_amount', i.discount_amount, 'total', i.total);
  end if;
  raise exception 'Unknown document type' using errcode = '22023';
end $$;

REVOKE ALL ON FUNCTION public.apply_promo_code(p_kind text, p_id uuid, p_code text, p_option uuid, p_selected uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.apply_promo_code(p_kind text, p_id uuid, p_code text, p_option uuid, p_selected uuid[]) TO authenticated;
GRANT ALL ON FUNCTION public.apply_promo_code(p_kind text, p_id uuid, p_code text, p_option uuid, p_selected uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.remove_quote_option(p_quote uuid, p_option uuid) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  q public.quotes;
  v_count integer;
  v_left uuid;
  v_left_sections uuid[];
begin
  select * into q from public.quotes where id = p_quote for update;
  if not found then
    raise exception 'Quote not found' using errcode = 'P0002';
  end if;
  if q.status in ('approved', 'converted') then
    raise exception 'This quote was approved, so its options can''t change. Make a change order or a new quote instead' using errcode = '22023';
  elsif q.status not in ('draft', 'sent', 'changes_requested') then
    raise exception 'Reopen this quote as a draft to change its options.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.quote_options where quote_id = p_quote and id = p_option) then
    return private.quote_options_of(p_quote);
  end if;
  select count(*) into v_count from public.quote_options where quote_id = p_quote;

  -- Its lines go with it, and when it was shown the first of the others is shown instead.
  delete from public.quote_options where quote_id = p_quote and id = p_option;

  if v_count = 1 then
    -- It was the only one: no package and no price set on site are left either. The price's
    -- adjustment went with the option's lines; one left on every option goes too. A discount
    -- here is the office's own (or a promo code's), off whichever option, and stays.
    if q.priced_on_site_at is not null then
      delete from public.quote_line_items
       where quote_id = p_quote and option_id is null and kind = 'site_adjustment';
    end if;
    update public.quotes set roof_package_id = null, priced_on_site_at = null where id = p_quote;
  elsif v_count = 2 then
    -- Back to a single estimate: the one left (shown by now) hands its lines and its sections (after
    -- the ones added for the job) to the quote, then goes.
    select id, section_ids into v_left, v_left_sections from public.quote_options where quote_id = p_quote;
    update public.quote_line_items set option_id = null where quote_id = p_quote and option_id = v_left;
    update public.quotes set section_ids = private.section_list(section_ids || v_left_sections)
     where id = p_quote and not (section_ids @> v_left_sections);
    delete from public.quote_options where id = v_left;
  end if;
  return private.quote_options_of(p_quote);
end $$;

REVOKE ALL ON FUNCTION public.remove_quote_option(p_quote uuid, p_option uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.remove_quote_option(p_quote uuid, p_option uuid) TO authenticated;


CREATE OR REPLACE FUNCTION public.duplicate_quote(p_quote uuid, p_template_name text DEFAULT NULL::text, p_client uuid DEFAULT NULL::uuid, p_property uuid DEFAULT NULL::uuid, p_title text DEFAULT NULL::text, p_custom_fields jsonb DEFAULT NULL::jsonb) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  q public.quotes;
  o public.quote_options;
  v_template boolean;
  v_new uuid;
  v_id uuid;
  v_map jsonb := '{}';
begin
  select * into q from public.quotes where id = p_quote;
  if not found then
    raise exception 'Quote not found' using errcode = 'P0002';
  end if;
  if p_template_name is not null and p_client is not null then
    raise exception 'A quote template has no client.' using errcode = '22023';
  end if;
  if p_template_name is not null and btrim(p_template_name) = '' then
    raise exception 'Give the template a name.' using errcode = '22023';
  end if;
  v_template := p_template_name is not null or (q.is_template and p_client is null);

  insert into public.quotes (company_id, client_id, property_id, is_template, title, message, discount_amount, tax_rate, deposit_amount, deposit_percent,
                             valid_until, roof_package_id, section_ids, recurrence_rule, active_months, starts_on, ends_on, custom_fields,
                             every_job_items_left_off, payment_schedule)
  select q.company_id,
         case when not v_template then coalesce(p_client, q.client_id) end,
         case when v_template then null when p_client is not null then p_property else q.property_id end,
         v_template,
         left(coalesce(nullif(btrim(p_template_name), ''), nullif(btrim(p_title), ''),
                       case when q.is_template and not v_template then q.title else q.title || ' (copy)' end), 200),
         q.message, q.discount_amount, q.tax_rate, q.deposit_amount, q.deposit_percent,
         case when v_template then null
              when q.is_template then (now() at time zone coalesce(c.timezone, 'UTC'))::date
                                      + coalesce((private.saved_settings(c.id) ->> 'quote_valid_days')::numeric::integer, 30)
              when q.valid_until > (now() at time zone coalesce(c.timezone, 'UTC'))::date then q.valid_until end,
         q.roof_package_id, q.section_ids, q.recurrence_rule, q.active_months, q.starts_on, q.ends_on,
         case when p_client is not null and p_custom_fields is not null then p_custom_fields
              when v_template or q.is_template then q.custom_fields else '{}' end,
         case when q.is_template then q.every_job_items_left_off else '{}' end,
         private.schedule_for_copy(q.payment_schedule)
    from public.companies c where c.id = q.company_id
  returning id into v_new;

  for o in select * from public.quote_options where quote_id = p_quote order by sort, id loop
    insert into public.quote_options (company_id, quote_id, package_id, name, tier, picture, picture_width, picture_height,
                                      style, highlights, warranty, section_ids, sort)
    values (o.company_id, v_new, o.package_id, o.name, o.tier, o.picture, o.picture_width, o.picture_height,
            o.style, o.highlights, o.warranty, o.section_ids, o.sort)
    returning id into v_id;
    v_map := v_map || jsonb_build_object(o.id::text, v_id);
  end loop;
  if q.option_id is not null then
    update public.quotes set option_id = (v_map ->> q.option_id::text)::uuid
     where id = v_new and option_id is distinct from (v_map ->> q.option_id::text)::uuid;
  end if;

  insert into public.quote_line_items (company_id, quote_id, option_id, service_id, name, description, quantity, unit, unit_price, list_price,
                                       unit_cost, taxable, optional, selected, option_group, formula, formula_target, sort, materials, material_cost, kind)
  select l.company_id, v_new, (v_map ->> l.option_id::text)::uuid, l.service_id, l.name, l.description, l.quantity, l.unit, l.unit_price, l.list_price,
         l.unit_cost, l.taxable, l.optional, not l.optional, l.option_group, l.formula, l.formula_target, l.sort, l.materials, l.material_cost, l.kind
    from public.quote_line_items l where l.quote_id = p_quote
   order by l.sort;
  return v_new;
end $$;

REVOKE ALL ON FUNCTION public.duplicate_quote(p_quote uuid, p_template_name text, p_client uuid, p_property uuid, p_title text, p_custom_fields jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.duplicate_quote(p_quote uuid, p_template_name text, p_client uuid, p_property uuid, p_title text, p_custom_fields jsonb) TO authenticated;

notify pgrst, 'reload schema';
