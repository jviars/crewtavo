-- The chat's Web pill is saved from the page, like its title and pin: people could see it but not
-- change it, so turning it off came back on at the next load. The row's update policy already keeps
-- each person to their own chats.
grant update (web) on table public.assistant_chats to authenticated;
