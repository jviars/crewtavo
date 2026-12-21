-- A scheduled prompt runs with its person's access. Owners and admins can see and change everyone's
-- (to stop one left running), and the update policy had no check of the row as written, so an admin
-- could rewrite another member's prompt, or hand their own to another member, and have Tavo run
-- their words with that member's access. Now only the prompt's own person changes what it asks, when
-- it runs or its time zone; nobody changes whose it is or which business it's in; and an owner or
-- admin may only turn someone else's prompt off, or remove it. The server's own work (the scheduler
-- advancing a prompt, a run linking its chat) has no signed-in person and goes on as before.
create or replace function private.assistant_scheduled_prompts_who_changes() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
begin
  if v_me is null then
    return new;
  end if;
  if new.user_id is distinct from old.user_id or new.company_id is distinct from old.company_id then
    raise exception 'A scheduled prompt stays with the person who made it.' using errcode = '22023';
  end if;
  if old.user_id <> v_me and (
    (new.active and not old.active)
    or (new.prompt, new.timezone, new.fire_at, new.every_unit, new.time_of_day, new.last_fired_at, new.last_chat_id)
       is distinct from (old.prompt, old.timezone, old.fire_at, old.every_unit, old.time_of_day, old.last_fired_at, old.last_chat_id)
  ) then
    raise exception 'Only the person who made this scheduled prompt can change it. You can turn it off or remove it.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.assistant_scheduled_prompts_who_changes() from public;

-- Named to run before the time zone check, so an admin's change is refused for what it is.
create trigger assistant_scheduled_prompts_a_who_changes
before update on public.assistant_scheduled_prompts
for each row execute function private.assistant_scheduled_prompts_who_changes();

-- The row as written, too: one's own, or (an owner or admin) someone else's, turned off.
drop policy assistant_scheduled_prompts_update on public.assistant_scheduled_prompts;
create policy assistant_scheduled_prompts_update on public.assistant_scheduled_prompts for update to authenticated
using (
  coalesce(company_id = any (private.member_companies()::uuid[]), false)
  and (user_id = (select auth.uid()) or company_id = any (private.role_companies('{owner,admin}'::public.member_role[])))
)
with check (
  coalesce(company_id = any (private.member_companies()::uuid[]), false)
  and (user_id = (select auth.uid()) or (company_id = any (private.role_companies('{owner,admin}'::public.member_role[])) and not active))
);
