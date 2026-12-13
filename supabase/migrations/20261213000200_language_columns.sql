-- A client can have a language of their own, and a business can have its usual language in
-- settings.locale. Null for a client means the business's; both are limited to the languages
-- Crewtavo's translation layer knows. An AI assistant may change the business's language with the
-- other company settings it may already change.

alter table public.clients add column locale text;
alter table public.clients add constraint clients_locale_check check (locale in ('en', 'es'));
comment on column public.clients.locale is 'The client''s preferred language. Null: the business''s language.';

alter table public.companies add constraint companies_locale_check
  check (settings ->> 'locale' is null or settings ->> 'locale' in ('en', 'es'));

CREATE OR REPLACE FUNCTION private.assistant_company_guard() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  details constant text[] := array['name', 'phone', 'email', 'website', 'address', 'timezone', 'settings', 'updated_at'];
  settings constant text[] := array['payment_terms_days', 'default_tax_rate', 'quote_valid_days', 'working_hours', 'branding', 'hub_tips', 'depot',
                                    'minimum_charge', 'late_fee', 'weather_rules', 'locale'];
  -- What decides what clients pay, of those: money, which goes with invoices.
  v_money constant text[] := array['payment_terms_days', 'default_tax_rate', 'hub_tips', 'minimum_charge', 'late_fee'];
begin
  if not private.ai_acting() then return new; end if;
  if to_jsonb(new) - details is distinct from to_jsonb(old) - details
    or coalesce(new.settings, '{}') - settings is distinct from coalesce(old.settings, '{}') - settings
    or coalesce(new.settings -> 'branding', '{}') - 'color' is distinct from coalesce(old.settings -> 'branding', '{}') - 'color' then
    raise exception 'An AI assistant can change the company''s details and the settings on Settings → Company, nothing else.' using errcode = '42501';
  end if;
  if exists (select 1 from unnest(v_money) k where coalesce(new.settings, '{}') -> k is distinct from coalesce(old.settings, '{}') -> k)
    and not private.assistant_may_change('invoices', false) then
    raise exception 'This assistant can''t change payment terms, sales tax, the minimum charge, late fees or tips: they go with invoices. To let it, choose Invoices and payments for it, or give it Full access, in Crewtavo, under Settings → AI assistants.'
      using errcode = '42501';
  end if;
  return new;
end $$;


notify pgrst, 'reload schema';
