-- A campaign piece's picture row says which stored file a post or postcard sends. People could
-- write these rows themselves, so a row could name any file in storage, another business's
-- included, and a send would read it with the server's own access and post or mail it. Now only the
-- upload route writes them (it checks the picture is the piece's, at the version it names, and saves
-- it in the piece's own place), and a row can only ever name a picture in its own project's
-- renditions folder. People still read them, and may still remove one (the board simply draws it
-- again).

drop policy if exists assistant_campaign_renditions_write on public.assistant_campaign_renditions;
drop policy if exists assistant_campaign_renditions_change on public.assistant_campaign_renditions;
revoke insert, update on public.assistant_campaign_renditions from anon, authenticated;

-- A rendition is a cache the board redraws, so one naming any other place is dropped, not kept.
delete from public.assistant_campaign_renditions r
where not starts_with(r.storage_path, r.company_id::text || '/assistant-projects/' || r.project_id::text || '/renditions/');

alter table public.assistant_campaign_renditions
  add constraint assistant_campaign_renditions_own_folder
  check (starts_with(storage_path, company_id::text || '/assistant-projects/' || project_id::text || '/renditions/'));
