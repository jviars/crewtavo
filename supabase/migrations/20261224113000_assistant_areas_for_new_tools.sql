-- A connected assistant with the Parts and stock area can log what a job used (change_stock with kind
-- used): a line on the job (job_materials), and the parts off the truck (stock_moves, already its
-- area). The same list as before with job_materials added. What the person may write is as it was:
-- row level security still decides that.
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
    when 'job_materials' then 'stock'
    when 'suppliers' then 'orders'
    when 'purchase_orders' then 'orders'
    when 'purchase_order_lines' then 'orders'
  end
$$;

-- And one with the Invoices area can invoice a scheduled payment (invoice_job with installment). The
-- same list as before with invoice_installment added; the function checks the person's own role.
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
    when 'restock_order' then 'orders'
    when 'set_checklist_services' then 'checklists'
    when 'set_weather_rules' then 'schedule'
    when 'undo_price_change' then 'prices'
  end
$$;
