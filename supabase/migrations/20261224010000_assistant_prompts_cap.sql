-- A person keeps at most 20 scheduled prompts in a business. Each one runs on its own and spends
-- the business's AI budget every time it fires, and the browser writes them straight to this table,
-- so the limit is held here rather than on the Settings screen alone. Taken under a lock for the
-- person, so two saves at once can't both be the 20th.
create or replace function private.assistant_scheduled_prompts_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('assistant-prompts:' || new.company_id::text || ':' || new.user_id::text, 0));
  if (select count(*) from public.assistant_scheduled_prompts p where p.company_id = new.company_id and p.user_id = new.user_id) >= 20 then
    raise exception 'You can keep up to 20 scheduled prompts. Remove one you no longer need first.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.assistant_scheduled_prompts_cap() from public;

create trigger assistant_scheduled_prompts_cap
before insert on public.assistant_scheduled_prompts
for each row execute function private.assistant_scheduled_prompts_cap();
