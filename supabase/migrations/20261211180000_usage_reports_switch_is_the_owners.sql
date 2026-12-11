-- The switch for anonymous usage and error reports (companies.settings.usage_reports, Settings →
-- Your data) is the owner's. Only the API held to that (POST /api/usage-reports): an admin may change
-- the company, so could write the key themselves, straight to the table or with
-- merge_company_settings, and turn reports back on after the owner turned them off.
--
-- Now the database keeps it. A change to usage_reports by someone signed in who isn't an owner of
-- the business is left out of what they save, and the rest of their save goes through, as the other
-- settings guards do it (a page that saves all the settings it read mustn't fail, nor undo the
-- owner's choice). The server's own key still writes it: the daily task gives a business its report
-- id and notes when its owners were told (apps/api/src/services/usageReports.ts).

create function private.usage_reports_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null
     or new.settings -> 'usage_reports' is not distinct from old.settings -> 'usage_reports'
     or private.has_role(new.id, '{owner}') then
    return new;
  end if;
  new.settings := case when old.settings -> 'usage_reports' is null then coalesce(new.settings, '{}') - 'usage_reports'
    else jsonb_set(coalesce(new.settings, '{}'), '{usage_reports}', old.settings -> 'usage_reports') end;
  return new;
end $$;
revoke all on function private.usage_reports_guard() from public;

create trigger usage_reports_guard before update of settings on public.companies
  for each row execute function private.usage_reports_guard();

-- That task now saves only what it adds, merged into the settings as they are then, so it can't undo
-- a setting someone saved meanwhile. The server calls the function with its own key.
grant execute on function public.merge_company_settings(uuid, jsonb) to service_role;
