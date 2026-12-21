-- A published website refreshes itself when something its pages show changes, and only then. Every
-- row change used to schedule a refresh, and each changed updated_at, which the refresh compared, so
-- a stranger's form post (its blocked count, its last check), a review sync's bookkeeping or a part's
-- cost and barcode all sent a real rebuild to Railway. Now each trigger is told the columns its pages
-- read and an update that leaves all of them as they were schedules nothing; the refresh itself
-- compares only what the pages show (services/assistantWebsiteData.ts). An added or removed row
-- always schedules one, since that can change what a slot lists.

create or replace function private.assistant_websites_data_changed() returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_company uuid;
  v_column text;
  v_shown boolean;
begin
  v_shown := tg_op <> 'UPDATE' or tg_nargs = 0;
  if not v_shown then
    foreach v_column in array tg_argv loop
      if (to_jsonb(old) -> v_column) is distinct from (to_jsonb(new) -> v_column) then
        v_shown := true;
        exit;
      end if;
    end loop;
  end if;
  if not v_shown then
    return null;
  end if;
  v_company := case when tg_op = 'DELETE' then old.company_id else new.company_id end;
  update public.assistant_website_sites
  set republish_after = now() + interval '2 minutes',
      updated_at = now()
  where company_id = v_company
    and live_publish_id is not null;
  return null;
end $$;
revoke all on function private.assistant_websites_data_changed() from public;
revoke all on function private.assistant_websites_data_changed() from anon;
revoke all on function private.assistant_websites_data_changed() from authenticated;

create or replace function private.assistant_websites_company_changed() returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_column text;
  v_shown boolean;
begin
  v_shown := tg_nargs = 0;
  if not v_shown then
    foreach v_column in array tg_argv loop
      if (to_jsonb(old) -> v_column) is distinct from (to_jsonb(new) -> v_column) then
        v_shown := true;
        exit;
      end if;
    end loop;
  end if;
  if not v_shown then
    return null;
  end if;
  update public.assistant_website_sites
  set republish_after = now() + interval '2 minutes',
      updated_at = now()
  where company_id = old.id
    and live_publish_id is not null;
  return null;
end $$;
revoke all on function private.assistant_websites_company_changed() from public;
revoke all on function private.assistant_websites_company_changed() from anon;
revoke all on function private.assistant_websites_company_changed() from authenticated;

-- What each live slot reads (loadWebsiteLiveData): the price list's shown items and their order; the
-- areas; published showcases and their copied photos; Google reviews and whether the sync is fresh;
-- the forms' addresses and checks; the first booking form; whether any promo code is on; and the
-- company details the pages and their search data carry.
drop trigger assistant_websites_services_changed on public.services;
create trigger assistant_websites_services_changed after insert or update or delete on public.services
for each row execute function private.assistant_websites_data_changed('company_id', 'name', 'description', 'unit_price', 'active', 'sort', 'picture', 'book_online', 'formula');
drop trigger assistant_websites_zones_changed on public.zones;
create trigger assistant_websites_zones_changed after insert or update or delete on public.zones
for each row execute function private.assistant_websites_data_changed('company_id', 'name', 'zips');
drop trigger assistant_websites_showcases_changed on public.showcases;
create trigger assistant_websites_showcases_changed after insert or update or delete on public.showcases
for each row execute function private.assistant_websites_data_changed('company_id', 'title', 'description', 'status', 'published_at');
drop trigger assistant_websites_showcase_photos_changed on public.showcase_photos;
create trigger assistant_websites_showcase_photos_changed after insert or update or delete on public.showcase_photos
for each row execute function private.assistant_websites_data_changed('company_id', 'showcase_id', 'role', 'sort', 'public_path');
-- A sync marks every review it sees; that alone is bookkeeping. The sync's own row moving its
-- last_synced_at says when the rating and count are fresh again, once per sync.
drop trigger assistant_websites_reviews_changed on public.reviews;
create trigger assistant_websites_reviews_changed after insert or update or delete on public.reviews
for each row execute function private.assistant_websites_data_changed('company_id', 'location_id', 'reviewer_name', 'reviewer_anonymous', 'rating', 'comment', 'posted_at', 'quote_pick', 'deleted_at');
drop trigger assistant_websites_review_syncs_changed on public.review_syncs;
create trigger assistant_websites_review_syncs_changed after insert or update or delete on public.review_syncs
for each row execute function private.assistant_websites_data_changed('company_id', 'location_id', 'average_rating', 'total_reviews', 'last_synced_at');
-- A form post counts blocked bots and notes checks on its form's row: none of that is on the site.
drop trigger assistant_websites_website_forms_changed on public.website_forms;
create trigger assistant_websites_website_forms_changed after insert or update or delete on public.website_forms
for each row execute function private.assistant_websites_data_changed('company_id', 'name', 'key', 'kind', 'bot_check');
drop trigger assistant_websites_turnstile_changed on public.website_form_turnstile;
create trigger assistant_websites_turnstile_changed after insert or update or delete on public.website_form_turnstile
for each row execute function private.assistant_websites_data_changed('company_id', 'site_key');
drop trigger assistant_websites_intake_forms_changed on public.intake_forms;
create trigger assistant_websites_intake_forms_changed after insert or update or delete on public.intake_forms
for each row execute function private.assistant_websites_data_changed('company_id', 'slug', 'name', 'active');
drop trigger assistant_websites_promo_codes_changed on public.promo_codes;
create trigger assistant_websites_promo_codes_changed after insert or update or delete on public.promo_codes
for each row execute function private.assistant_websites_data_changed('company_id', 'active');
drop trigger assistant_websites_company_changed on public.companies;
create trigger assistant_websites_company_changed after update on public.companies
for each row execute function private.assistant_websites_company_changed('name', 'slug', 'phone', 'email', 'address', 'country', 'currency', 'settings');
