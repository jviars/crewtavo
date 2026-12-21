-- "Ask Tavo" in Automations (part of Tavo's beta): when something happens, a new request say, Tavo is
-- asked what the rule says, in a chat of its own, and anything it would change waits for an OK.
--
--   who it works as   the action names a person (user_id), and Tavo reads and changes only what they
--                     may (services/assistantPrompts.ts). Rules are written straight from the browser,
--                     so the database holds the name to whoever writes the action: someone in the
--                     office can't have Tavo work as the owner. An action left exactly as it was
--                     keeps its person when somebody else changes the rest of the rule.
--   asked once        a rule's run can be tried again after a server stopped partway. The chat an
--                     action started is kept with the run and the action's place in it, so trying
--                     again finds it rather than asking twice.

create function private.ask_tavo_rule_actions() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_actions jsonb := case when jsonb_typeof(new.actions) = 'array' then new.actions else '[]'::jsonb end;
  v_before jsonb := '[]'::jsonb;
begin
  -- Crewtavo's own server (starter rules, a restored backup) isn't someone writing a rule.
  if v_me is null then return new; end if;
  if tg_op = 'UPDATE' and jsonb_typeof(old.actions) = 'array' then v_before := old.actions; end if;
  if exists (
    select 1 from jsonb_array_elements(v_actions) a
    where a ->> 'type' = 'ask_tavo'
      and a ->> 'user_id' is distinct from v_me::text
      and not exists (select 1 from jsonb_array_elements(v_before) b where b = a)
  ) then
    raise exception 'Tavo can only work as you in a rule you write.' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.ask_tavo_rule_actions() from public;

create trigger ask_tavo_actions before insert or update of actions on public.automation_rules
  for each row execute function private.ask_tavo_rule_actions();

alter table public.assistant_chats
  add column automation_run_id bigint references public.automation_runs (id) on delete set null,
  add column automation_action smallint;
comment on column public.assistant_chats.automation_run_id is 'The automation run that started this chat (its Ask Tavo action), so trying the run again never asks twice.';
create unique index assistant_chats_automation_idx on public.assistant_chats (automation_run_id, automation_action) where automation_run_id is not null;
