-- The next migration (language_columns) limits a business's settings.locale to 'en' or 'es'. Until
-- then nothing in Crewtavo wrote that key, but an owner can write anything into their own company's
-- settings through the Data API, and one row holding, say, 'fr' would make that constraint fail to
-- add and stop every migration after it (on the public demo, any visitor could do that for everyone).
-- So the key is taken off wherever it holds something the constraint would refuse, which leaves
-- that business in English, as every business was before. This file is dated just before the
-- migration it clears the way for, so the runner applies it first on a database that has had
-- neither; on one that already took language_columns, the constraint holds and this finds nothing.
--
-- Each migration is its own transaction and the app is in use between them, so cleaning alone would
-- leave a moment for the value to be written again before language_columns runs. The same limit is
-- therefore held here under a name of its own, from before the cleaning (not valid: only what's
-- written from now on) and checked over every row after it; drop_company_language_guard takes it
-- off again once language_columns has put on the one that stays.
--
-- No trigger on companies stands in the way: the settings guards each act only when their own key
-- changes, or only for a signed-in person or an AI assistant, and this runs as neither.

alter table public.companies add constraint companies_locale_clean
  check (settings ->> 'locale' is null or settings ->> 'locale' in ('en', 'es')) not valid;

update public.companies
set settings = settings - 'locale'
where settings ->> 'locale' is not null
  and settings ->> 'locale' not in ('en', 'es');

alter table public.companies validate constraint companies_locale_clean;
