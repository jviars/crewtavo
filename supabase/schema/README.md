# supabase/schema

The database as `supabase/migrations` leave it, one file per table, function, view or type, so the
current definition of anything can be read in one place. It is generated: don't edit it. The
migrations stay the source of truth, and nothing reads these files at runtime.

- The current `create_invoice_for_job` is in `public/functions/create_invoice_for_job.sql`. To change
  it, copy it into a new migration (functions are already written `CREATE OR REPLACE`), change it
  there, run `npm run db:schema` and commit both.
- A table's file holds all of it: columns, defaults, constraints, foreign keys, indexes, triggers,
  row-level security, policies, realtime, grants and comments (`public/tables/visits.sql`).
- A function's file holds every overload of that name, each with its comment and grants.

Layout: `<schema>/tables/`, `functions/`, `views/`, `types/` and `sequences/` (only sequences no
table owns; the rest are in their table's file). `<schema>/_schema.sql` is the schema itself, its
grants and default privileges; `_database.sql` the extensions; `<schema>/_other.sql` anything the
generator couldn't place. `auth/` and `storage/` hold only what the migrations add to Supabase's
own tables (triggers on `auth.users`, policies on `storage.objects`).

Regenerate with `npm run db:schema` (needs Docker, about a minute): it applies every migration to a
throwaway Postgres after `supabase/tests/prelude.sql`, runs `pg_dump --schema-only` and splits it
(`scripts/schema-snapshot.mjs`). `npm run db:schema -- --check` exits 1 when this folder is out of
date with the migrations, which CI checks.
