-- A published website carries the business's name and phone, never its street address or email,
-- as every other page anyone can open does (services/assistantWebsiteData.ts). Those two, and the
-- country that went with the address, no longer schedule a refresh; the slug and currency still do,
-- since the booking frame's address and the prices are written with them.
drop trigger assistant_websites_company_changed on public.companies;
create trigger assistant_websites_company_changed after update on public.companies
for each row execute function private.assistant_websites_company_changed('name', 'slug', 'phone', 'currency', 'settings');
