-- clean_company_language held a business's language to 'en' or 'es' under a name of its own while
-- language_columns couldn't yet. companies_locale_check, which language_columns adds, is the same
-- limit and the one that stays, so the stand-in goes.

alter table public.companies drop constraint if exists companies_locale_clean;
