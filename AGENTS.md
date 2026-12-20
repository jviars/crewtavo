# Working on Crewtavo

For people and coding agents changing this repository. The [README](README.md) says what Crewtavo is
and how an instance is deployed; this file is how the code is put together and the rules that aren't
visible from any one file. Keep it short and true: when a rule here changes, change it here.

## Where things live

| Path | What's there |
| --- | --- |
| `apps/web` | The React app (Vite, React Query, react-router). `src/features/<area>/` per screen, `src/components/ui/` the shared kit, `src/lib/` the plumbing |
| `apps/api` | The Hono server: `src/routes/` (HTTP), `src/services/` (the work), `src/integrations/` (outside services), `src/assistant-tools/` (Tavo's tools), `src/lib/` (auth, database clients, helpers), `src/tasks.ts` (scheduled work), `src/server.ts` (the process) |
| `packages/core` | Logic both sides share, free of any platform: money, estimates, recurrence, time zones, roles, the translations, and the generated database types |
| `supabase/migrations` | The database: tables, row-level security, and about a thousand SQL functions that hold most business rules |
| `supabase/schema` | Generated: the current definition of every table and function, one file each (see Database) |
| `supabase/tests` | SQL tests for the rules and row-level security |
| `e2e` | Playwright browser tests |
| `scripts` | Builds, migrations, the local stacks, seeding, checks |

**Where a rule goes.** Most reading and simple editing goes from the browser straight to the database
(PostgREST), under row-level security. Rules that must hold however a row is written (totals, status
changes, who may see what) belong in the database: a constraint, a trigger or a function, with a test in
`supabase/tests`. The API is for what the database can't do: payments, sending email and texts,
outside services, signed public links, files and scheduled work. Pure calculations both sides need go in
`packages/core`. Don't build the same rule twice in the page and in the API or Tavo's tools: call one.

## Commands

```bash
npm ci                    # after every pull or branch switch: scripts refuse to run on stale packages
npm run typecheck         # every package, with TypeScript 7 (`-- web api` for some; ~6 s)
npm run lint              # oxlint: React hooks rules and unawaited promises
npm test                  # core, API and web unit tests
npm run test:db           # every migration into a throwaway Postgres, then the SQL tests (Docker)
npm run db:types          # after changing migrations: packages/core/src/database.types.ts
npm run db:schema         # after changing migrations: supabase/schema/
```

Type check with `npm run typecheck`, not `npx tsc`: the package named `typescript` is TypeScript 5,
kept for the scripts and tests that read code with its JavaScript API (TypeScript 7 has none), and
`typescript-native` is TypeScript 7, the checker. The web app's tests are checked too
(`apps/web/tsconfig.test.json`).

CI runs all of these on pushes to `staging` and `main` and on pull requests, and fails when the two
generated outputs weren't remade and committed.

**A stack of your own.** Several checkouts (git worktrees) can be worked on at once. `npm run dev:own`
starts a database, Auth, PostgREST and Storage for this checkout only, applies this checkout's
migrations, and runs the API and the web app on ports of its own (`npm run dev:own -- stop` to stop it).
Use it to try a migration. Don't apply a branch's migrations to a shared local Supabase that other
checkouts use, and don't take another checkout's ports.

## Database

- **Migrations only go forward.** Add a file named `YYYYMMDDHHMMSS_what_it_does.sql`; never edit one
  that has been pushed. Every instance applies new migrations as it starts (`scripts/migrate.mjs`),
  while the previous release is still serving, so a migration must leave the database usable by the
  release before it. `npm run test:upgrade` applies them to a database the previous release left.
- **Changing a function.** Copy its current definition from `supabase/schema/<schema>/functions/<name>.sql`
  into the new migration and change it there. Don't copy from an older migration: functions are
  redefined many times and only the newest counts.
- **After any migration:** `npm run db:types` and `npm run db:schema`, and commit what they write.
- **Row-level security** is how people are kept to their own company and role. A new table gets RLS
  and policies in the same migration, and a test in `supabase/tests`.

## API

- **A route:** `requireUser, requireCompany(roles, permission)` as middleware; then `c.var.db` (the
  person's own client, under RLS), `c.var.companyId`, `c.var.role`, `c.var.permissions`. Validate the
  body with `readJson(c, zodSchema)`. Throw `HttpError(status, message)`; `dbError(error)` turns a
  database error into one; `must(result)` unwraps a read. Errors reach the browser as `{ error }`.
- **Public routes** (no sign-in) are listed in `apps/api/test/subAccess.test.ts`; add yours there.
- **The server's own key.** `adminClient(env)` bypasses row-level security. Prefer `c.var.db`
  whenever RLS allows the work. Where it doesn't, every query must be limited to `c.var.companyId` (or
  to rows already read under that limit). The doc comment on `adminClient` in `src/lib/supabase.ts`
  is the rule.
- **Writes say what happens when they fail.** supabase-js returns `{ error }` rather than throwing,
  so `await db.from("x").update(...)` on its own line fails silently. Use `mustWrite(...)` when the
  work depends on it or `noteFailedWrite(..., "what wasn't saved")` for bookkeeping
  (`src/lib/dbWrite.ts`), or read `{ error }`. `test/uncheckedWrites.test.ts` enforces it.
- **Outside calls have a timeout** (`AbortSignal.timeout`), and work that outlives a request goes
  through `runInBackground` (`src/lib/background.ts`) so shutdown waits for it.
- **API tests** run against an in-memory stand-in for the database (`test/fixtures/memoryDb.ts`); the
  real SQL is tested in `supabase/tests`.

## Web

- **Server data goes through React Query.** Read with `supabase()` and `unwrap(...)`, or `api.get/post`
  for the API (`src/lib/api.ts`). Errors and toasts are handled once in `src/lib/queryClient.ts`.
  Query keys are also how data is kept offline (`src/lib/offline.ts`): renaming a key drops it there.
- **Pages load when opened:** add a screen to `src/routes.tsx` with its lazy loader, written
  `spanishLoad("key", () => import("…"))` so its area's Spanish downloads with it (`src/lib/spanish.ts`;
  the build reads which lines each area shows from the code, `scripts/spanishParts.mjs`). Keep big
  libraries (maps, PDF, editors, ONNX) behind a dynamic `import()` where they're used.
- **Words go through `t()`** (or `msg()` for a constant at module level) so they can be translated.
  `COVERED` (`scripts/i18n.mjs`) is the whole web app: no English outside `t()` anywhere in it, and
  `node scripts/i18n.mjs missing` finds lines without their Spanish.
- **Anything people read gets its Spanish in the same commit.** A new or changed line in `t()`, a
  `msg()`, an email, a text, a notification (`es/notices.ts`), an error message (`es/errors.ts`) or
  a line the database writes on a client's document (`es/lines.ts`) has its Spanish written with it:
  usted toward clients, tú toward the team, the words in `es/GLOSSARY.md`. A line that must stay
  English (another company's own button name, text a model is told, a GitHub issue) says why with
  `i18n-ignore`. English stays exactly as it was: translating never changes the English,
  and an English test expectation is never edited to make Spanish fit. Spanish is in beta:
  `languageChoice()` in `packages/core/src/i18n` is on since 2026-12-19, by the owner's decision,
  and turning it off again is theirs too. Tests written for the choice off turn it off themselves.
- **Use the kit** in `src/components/ui` and the colour and spacing tokens (`var(--…)`) rather than new
  one-off buttons, dialogs or colours.
- **Company settings** are saved with the `merge_company_settings` database function, never by
  writing back the whole settings object read earlier: two people saving at once would undo each other.

## Tests

Test what the code does, not how it's written. Don't add tests that read a source file and look for a
string of code in it: they fail on every harmless refactor and pass when the behaviour is broken. Render
the component (`renderToStaticMarkup`, as many web tests do), call the function, or click through it
in `e2e`. Older tests of that kind are being replaced as the code they cover is touched.

## Writing

The people who use Crewtavo run service businesses. Words on screen, in emails and in errors are plain
and say what to do next. Comments say why, in full sentences. A commit message is one paragraph saying
what someone using Crewtavo notices, in the same plain words (see `git log`).

## Branches and releases

Work is merged into `staging` first, where CI runs, then into `main`. Releases are version tags on
`main` (`deploy/README.md`, Releasing); instances install a release on their own within hours, so
nothing reaches `main` without passing CI. Every commit is the owner's (CONTRIBUTING.md): CI rejects
other authors and co-author lines.

Whatever goes to `main` goes to the public demo too, in the same release: merge `main` into
`live-demo` (only `main`, never work that is only on `staging`), check that nothing new reaches
outside the demo (`docs/demo.md` and `apps/api/src/lib/demoMode.ts`, both only on `live-demo`), and
push it. Pushing `live-demo` redeploys demo.crewtavo.com.

## Things that have bitten before

- Two files in one folder whose names differ only in capitals (`Outbox.tsx` and `outbox.ts`) broke the
  type check and build on Macs, whose disks ignore case. Don't name files that way.
- Running on packages older than the lockfile gave "Cannot find package" and tests that failed here
  but passed in CI. `scripts/check-install.mjs` now stops that before it starts: run `npm ci`.
