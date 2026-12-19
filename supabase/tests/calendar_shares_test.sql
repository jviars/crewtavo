-- Database tests for sharing the schedule with another business (20261219000500_calendar_shares):
-- nobody signed in can read or write a share (its links are keys), a share is one business's and
-- points only at its own crew and calendar, a deleted crew takes its shares with it rather than
-- widening them to the whole schedule, and removing the calendar they sent keeps the share.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema tcsh;
grant usage on schema tcsh to authenticated, anon, service_role;
create function tcsh.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
create function tcsh.expect_error(p_sql text, p_what text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then raise notice 'ok - % (%)', p_what, sqlerrm; return; end;
  raise exception 'FAIL (expected an error): %', p_what;
end $$;
grant execute on all functions in schema tcsh to authenticated, anon, service_role;

-- Ola owns Oak Gutters; Ed owns Elm Snow.
insert into auth.users (id, email, raw_user_meta_data) values
  ('c5a10000-0000-0000-0000-000000000001', 'ola@oak.test', '{"full_name": "Ola Oak"}'),
  ('c5a10000-0000-0000-0000-000000000009', 'ed@elm.test', '{"full_name": "Ed Elm"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "c5a10000-0000-0000-0000-000000000009", "role": "authenticated"}', true);
select public.create_company('Elm Snow', 'general') as other \gset
select set_config('request.jwt.claims', '{"sub": "c5a10000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Oak Gutters', 'gutters') as co \gset
commit;

insert into public.crews (company_id, name) values (:'co', 'Crew A') returning id as crew \gset
insert into public.crews (company_id, name) values (:'other', 'Elm crew') returning id as elm_crew \gset
insert into public.calendar_sources (company_id, kind, app, name, show_details, blocks_time) values (:'co', 'file', 'ics_calendar', 'Birch Lawn Care', false, false)
returning id as theirs \gset
insert into public.calendar_sources (company_id, kind, app, name) values (:'other', 'file', 'ics_calendar', 'Elm holidays') returning id as elm_source \gset

-- The server makes two shares for Oak: the whole schedule, and Crew A's.
insert into public.calendar_shares (company_id, name, feed_token_hash, feed_token_sealed, invite_token_hash, invite_token_sealed, invite_until, source_id)
values (:'co', 'Birch Lawn Care', 'feed-1', 'sealed', 'invite-1', 'sealed', now() + interval '30 days', :'theirs') returning id as whole \gset
insert into public.calendar_shares (company_id, name, crew_id, feed_token_hash, feed_token_sealed, invite_token_hash, invite_token_sealed, invite_until)
values (:'co', 'Maple Fence', :'crew', 'feed-2', 'sealed', 'invite-2', 'sealed', now() + interval '30 days') returning id as crews \gset

-- Nobody signed in, from any business, reads or writes a share: its links are keys.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "c5a10000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select tcsh.expect_error('select count(*) from public.calendar_shares', 'the owner can''t read the shares from the browser');
select tcsh.expect_error(format('update public.calendar_shares set shows = %L where id = %L', 'work', :'whole'), 'or change one');
select tcsh.expect_error(format($i$insert into public.calendar_shares (company_id, name, feed_token_hash, feed_token_sealed, invite_token_hash, invite_token_sealed, invite_until) values (%L, 'X', 'a', 'b', 'c', 'd', now())$i$, :'co'),
  'or make one');
commit;
begin;
set local role anon;
select tcsh.expect_error('select count(*) from public.calendar_shares', 'someone not signed in can''t read them either');
commit;

-- What a share can hold.
select tcsh.expect_error(format($i$insert into public.calendar_shares (company_id, name, crew_id, feed_token_hash, feed_token_sealed, invite_token_hash, invite_token_sealed, invite_until) values (%L, 'X', %L, 'a', 'b', 'c', 'd', now())$i$, :'co', :'elm_crew'),
  'a share can''t be of another business''s crew');
select tcsh.expect_error(format($i$insert into public.calendar_shares (company_id, name, source_id, feed_token_hash, feed_token_sealed, invite_token_hash, invite_token_sealed, invite_until) values (%L, 'X', %L, 'a', 'b', 'c', 'd', now())$i$, :'co', :'elm_source'),
  'or hold another business''s calendar');
select tcsh.expect_error(format($i$insert into public.calendar_shares (company_id, name, shows, ask_theirs, feed_token_hash, feed_token_sealed, invite_token_hash, invite_token_sealed, invite_until) values (%L, 'X', 'none', false, 'a', 'b', 'c', 'd', now())$i$, :'co'),
  'a share that shows nothing asks for theirs');
select tcsh.expect_error(format($i$insert into public.calendar_shares (company_id, name, feed_token_hash, feed_token_sealed, invite_token_hash, invite_token_sealed, invite_until) values (%L, 'X', 'feed-1', 'b', 'c', 'd', now())$i$, :'co'),
  'two shares never have the same calendar link');
select tcsh.expect_error(format($i$insert into public.calendar_shares (company_id, name, feed_token_hash, feed_token_sealed, invite_token_hash, invite_token_sealed, invite_until) values (%L, '  ', 'a', 'b', 'c', 'd', now())$i$, :'co'),
  'a share has a name');
select tcsh.expect_error(format('update public.calendar_shares set source_id = %L where id = %L', :'theirs', :'crews'), 'one calendar they sent is one share''s');

-- Their calendar removed: the share stays, waiting for theirs again.
delete from public.calendar_sources where id = :'theirs';
select tcsh.check((select source_id is null from public.calendar_shares where id = :'whole'), 'removing the calendar they sent keeps the share');

-- A crew deleted takes its share with it, never widening it to the whole schedule.
delete from public.crews where id = :'crew';
select tcsh.check(not exists (select 1 from public.calendar_shares where id = :'crews'), 'a deleted crew''s share is gone, not the whole schedule');

delete from public.companies where id in (:'co', :'other');
select tcsh.check(not exists (select 1 from public.calendar_shares), 'a business''s shares go with it');

\echo 'All calendar share tests passed.'
