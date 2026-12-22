-- A connected assistant with the Schedule area can report a visit that couldn't be done, as the
-- person's own phone does (report_visit_miss, 20261224080000_visit_misses.sql). Without it here the
-- request couldn't write, and the report always failed. The same list as before with that one added;
-- who may report which visit is the function's own to say, as it was.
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
    when 'invoice_installment' then 'invoices'
    when 'merge_clients' then 'invoices'
    when 'merge_company_settings' then 'company'
    when 'move_stock' then 'stock'
    when 'quote_exact_sent' then 'quotes'
    when 'receive_purchase_order' then 'orders'
    when 'remove_late_fee' then 'invoices'
    when 'report_visit_miss' then 'schedule'
    when 'restock_order' then 'orders'
    when 'set_checklist_services' then 'checklists'
    when 'set_weather_rules' then 'schedule'
    when 'undo_price_change' then 'prices'
  end
$$;

notify pgrst, 'reload schema';
