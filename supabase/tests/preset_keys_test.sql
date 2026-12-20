-- Database tests for preset keys on price list items: the key, not the English name, is what a
-- trade preset recognizes its starter services by. Rows made before the key existed are filled from
-- the preset names once; a row made the old way while a migration is being deployed is filled as it
-- is inserted, and a business can rename its own service without losing the key.
-- Run with scripts/test-db.sh (plain Postgres + prelude.sql). Any failed check stops with an error.
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema t_pk;
grant usage on schema t_pk to authenticated, service_role;
create function t_pk.check(p_ok boolean, p_what text) returns void language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_what; end if;
  raise notice 'ok - %', p_what;
end $$;
grant execute on all functions in schema t_pk to authenticated, service_role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('e8a10000-0000-0000-0000-000000000001', 'petra@preset-keys.test', '{"full_name": "Petra Keys"}');

begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "e8a10000-0000-0000-0000-000000000001", "role": "authenticated"}', true);
select public.create_company('Preset Keys Roofing', 'general') as co \gset

insert into public.services (company_id, name) values (:'co', 'Architectural shingle roof') returning id as roof, preset_key as roof_key \gset
select t_pk.check(:'roof_key' = 'architectural-shingle-roof', 'a starter service inserted by name gets its preset key');
update public.services set name = 'Techo principal' where id = :'roof' returning preset_key as renamed_key \gset
select t_pk.check(:'renamed_key' = 'architectural-shingle-roof', 'renaming it keeps the key, so the preset does not add it again');

insert into public.services (company_id, name) values (:'co', 'Petra''s own punch list') returning id as custom \gset
select t_pk.check((select preset_key is null from public.services where id = :'custom'), 'a service that is no preset''s has no preset key');
update public.services set name = 'Tear-off and disposal' where id = :'custom' returning preset_key as adopted_key \gset
select t_pk.check(:'adopted_key' = 'tear-off-and-disposal', 'one named as a preset service the old way is adopted by key, as a business already had it');
commit;

-- The fill itself is private, so the tests run it as the migration does.
insert into public.services (company_id, name) values (:'co', 'Pipe boot') returning id as boot1 \gset
insert into public.services (company_id, name) values (:'co', ' pipe boot ') returning id as boot2 \gset
update public.services set preset_key = null where id in (:'boot1', :'boot2');
select private.fill_service_preset_keys() as filled \gset
select t_pk.check((select count(*) from public.services where id in (:'boot1', :'boot2') and preset_key = 'pipe-boot') = 2,
  'the one-time fill marks alike rows too: either can be the preset service''s key when the other is gone');
select t_pk.check(:'filled' >= 1, 'and says rows were filled');

\echo 'All preset key tests passed.'
