# Spanish: the work left

A plan for an agent to carry out, one chunk at a time, in the order the milestones give. Measured on
2026-12-13 against staging at `f6d15517`, and the milestones on 2026-12-14 at `b7c493eb`. Milestones
1–3 were finished on 2026-12-14, and everything was measured again at the end of that day. The design
(what's decided and why) is [spanish-support-plan.md](spanish-support-plan.md); this file says what
order to do it in, what to touch, and when each piece is done. Tick its box in the checklist at the end
in the same commit that finishes a chunk, so the next session knows where to pick up.

## Rules that aren't in the code

1. **Spanish stays hidden.** `languageChoice()` in `packages/core/src/i18n/index.ts` is the one
   switch, and it stays off. Never call `setLanguageChoice(true)` outside tests, and never add another
   way to choose a language (a URL flag, an environment variable, a setting). Everything new goes
   behind that same switch: the client's language, the Hub's English / Español switch, the business's
   language, the language on an invite. With the switch off, nobody may see a difference. In commit
   messages, say the new Spanish "stays unseen until Spanish is turned on". Never say a screen "is in
   Spanish". Turning Spanish on is the owner's decision, and it isn't part of this plan.
2. **Branches.** Start from `origin/staging`, and bring your branch up to it before each package.
   When a package passes its checks, push it to staging itself (`git push origin HEAD:staging`), not
   to a branch of its own. Never push `main` or `live-demo`: they're live.
3. **Database.** Use `npm run dev:own` for a stack of your own. Never apply a branch's migrations to
   the shared local Supabase that other checkouts use. Migrations only go forward. To change a
   function, copy its newest definition from `supabase/schema/` (AGENTS.md, Database). After any
   migration, run `npm run db:types` and `npm run db:schema` and commit what they write.
4. **Before every push:** `npm ci` after pulling, then `npm run typecheck`, `npm run lint` and
   `npm test`. Also run `npm run test:db` when migrations changed.
5. **Commits.** Each commit message is one paragraph, in plain words, about what someone using
   Crewtavo notices (see `git log`). The owner is the author, with no co-author lines: CI rejects them.
6. **Read first:** AGENTS.md, then sections 2 and 5–9 of the design doc, then
   `packages/core/src/i18n/es/GLOSSARY.md`. Add a word to the glossary before using it in a new area.

## How translation works here

`t("English text")`: the English is the key. `t.plural(n, { one, other })`, `{placeholders}`,
`{ context: "verb" }` for the same English with different Spanish, `msg()` for a constant at module
level (translated where it's shown), and `<T text="Read the <link>terms</link>" link={…} />` for a
sentence around a link. All of it is in `packages/core/src/i18n/index.ts` and
`apps/web/src/lib/i18n.tsx`. On the server, use `translator(locale)` per request or per recipient,
never a global.

Spanish lines go in `packages/core/src/i18n/es/*.ts`, one file per area, installed by parts in
`es/index.ts`. Give each new area its own file (`hub.ts`, `sales.ts`, `settings.ts`, `trades.ts`…)
so merges with other work stay apart.

Text from elsewhere is translated by its shape, through `packages/core/src/i18n/patterns.ts`.
Notifications use `es/notices.ts`. Error messages, including the database's, use `es/errors.ts`.

`scripts/i18n.mjs`:

- `report <paths>` lists English typed outside `t()`.
- `wrap <files>` wraps the plain cases and lists the rest for you to rewrite.
- `missing` prints the catalog lines still to fill.
- `check` checks the catalog.

The ratchet is `COVERED` in `scripts/i18n.mjs`. A file or folder listed there must have no English
outside `t()`, enforced by `apps/web/test/i18n.test.ts`. `packages/core/test/i18n.test.ts` checks that
every `t()` line has its Spanish and that the placeholders match. Add each area to `COVERED` in the
commit that finishes it.

Which screens show Spanish is decided by `onSpanishScreen()` in `apps/web/src/lib/i18n.tsx`. It also
sets `<html lang>` and `es-US` dates. Add each finished area's routes there.

Client pages are forced to English today: `/hub`, `/book`, `/u`, `/refer`, `/s` and `/g`, by
`CLIENT_FACING` in `startLocale()` and `screenLang()`.

The coverage check doesn't see everything. Read "What the coverage check can't see" in the design doc,
and read the screen itself, not only the report.

**Whole sentences only.** Don't drop `label.toLowerCase()` into a sentence, don't join fragments, and
don't add an English "s". Spanish needs gender and number to agree.

Business content stays as typed: service names, line items, checklists, guides, notes, chat and
campaign text.

## Where things stand

| Part | State | English left (strings outside `t()`) |
| --- | --- | --- |
| The layer, catalog and checks | Built | none |
| Crew screens | Built, and the report finds 0 English | none |
| Staff notifications and errors a crew can meet | Built, translated by shape | none |
| Client pages: Hub, booking form, documents, iPad roof visit, public pages | Built (hidden: Spanish stays off until the owner turns language choice on). Starter terms, package cards and guide-share notes included; a native speaker should read the starter terms first | none |
| Client emails, texts, PDF, Stripe, automations and invoice lines | Built (hidden, as above). English is pinned word for word by `englishMessages`, `englishPrint`, `englishLines`, `englishAutomations` and `englishStarters` tests. Gaps are listed under package 3 | none in what a client is sent. Errors raised in `routes/public.ts` (about 110) and `services/sales.ts` are written in English and read in Spanish only where `es/errors.ts` has their shape; the rest are package 4's |
| Office screens | A solo owner's screens built (milestones 1–3, hidden like the rest): Home, requests, clients, messages, pipeline, quotes, invoices, jobs, schedule, setup, sign-in, documents and the main settings, with the cards they show from other folders (plans and files, photos, a quote's drawings). The rest not started | 12,563, all in the areas milestones 4–7 name |
| The rest of the API (errors, office emails) | What the beta screens can meet is read in Spanish by shape (`es/errors.ts`); the rest not started | about 3,000, and 633 in `assistant-tools`, whose descriptions to Tavo stay English |
| `packages/core` (outside the catalog) | The helpers the beta screens call return Spanish (chunk 2e); the rest not started | about 2,200 |
| Database errors | 157 of the 597 distinct `raise exception` texts in `supabase/schema` have Spanish, by shape in `es/errors.ts` | 440 |
| Docs site (`crewtavo-website`) | Spanish at `/es/` since 2026-12-13: all 104 docs pages, home, compare pages and blog. It says the app shows English for now | none |

In all, about 18,200 English strings are left in the app at the end of 2026-12-14, down from about
21,700 that morning. The office screens lost about 4,300; the API and core figures went up by
about 800 between them because they're now counted over whole folders, which finds more than the
first estimate did. Many are sentences built from pieces (around values, links or `${}`). Those have
to be rewritten as whole sentences rather than wrapped. Since the design doc was written, the web
app has grown from 202 screen files to 496.

## Assumptions the owner can change

- Clients before the office. Clients and crews are where Spanish speakers are.
- Tone: `tú` in the app, `usted` toward clients (design doc §2).
- Formats: `es-US` only, so US money and numbers with Spanish words. Spanish-speaking businesses
  outside the US (`es-MX`, `es-ES`) are out of scope.
- The office is in scope. What a solo owner uses comes right after crews and clients (milestones 2
  and 3), since a one-person business is its own office; the rest of the office comes after. Each
  chunk ships on its own, so stopping after any chunk leaves nothing half-done.
- Spanish launches as a beta (the owner, 2026-12-14): marked Beta, said to be mostly translated by
  AI, with a way to report a translation problem. A native speaker's read is welcome but doesn't hold
  up a launch.
- Package 8 (the docs site) waits for the owner's decision to release, because published Spanish docs
  would show Spanish as live.

## Milestones to full Spanish

Measured again at the end of 2026-12-14, after milestones 1–3, with `node scripts/i18n.mjs report
<folder>`. About 8,850 Spanish lines are done: 7,859 catalog lines and 991 patterns (errors, notices,
activity and invoice lines). About 18,200 English strings are left: 12,563 on the office screens,
about 3,000 in the API (and 633 in Tavo's tool folder, which stay English), about 2,200 in
`packages/core` and 440 database errors. The Spanish file the web app loads is 715 KB, 210 KB
compressed.

The milestones put the packages below in the order that serves the most Spanish speakers first:
crews, then clients, then solo owners who run their own office, then the tools larger businesses use.
Each milestone is split into chunks of about 1,000 strings or one area, and a chunk is one push to
staging. The packages say how to do each piece; the milestones say when.

| Milestone | Chunks | Strings | Done after it |
| --- | --- | --- | --- |
| 0. Crews and clients (packages 0–3) | done | | |
| 1. Ready for a beta | done, but for package 7's runs | | |
| 2. Solo owners: the day's work | done (5 chunks) | | |
| 3. Solo owners: setup and settings | done (2 chunks) | 8,850 lines done in 0–3 | 33% |
| Upkeep checks | 1 | none | |
| 4. Trade tools | 4 | 3,286 | 45% |
| 5. Money, people and stock | 3, the last one the split of the Spanish file | 2,132 | 53% |
| 6. Growing the business | 3 | 2,949 | 64% |
| 7. The rest of settings and apps | 5 | 4,196 | 79% |
| 8. Server, shared code and database | 5 | about 5,650 | 100% of the strings |
| 9. AI | 1 | few | |
| 10. Finish | 1 | few | |

The percentages count Spanish lines done against English strings left, so they're a guide, not a
measure: one Spanish line can cover several English strings, and a sentence built from pieces becomes
one.

Every screen chunk also takes:

- the server and database errors its screens can show (packages 4.1 and 4.4, for its routes and the
  functions they call), so a Spanish screen doesn't show an English error;
- the office notifications its records send (package 4.5);
- the shared helpers and the components from other folders its pages use (see "How a chunk is run":
  `report` doesn't see them);
- its folders into `COVERED` and its routes into `onSpanishScreen()`, its settings tabs out of
  `ENGLISH_SETTINGS`, and its paths out of the English lists in `apps/web/test/language.test.ts`;
- package 5's batch steps, including a look at its screens in Spanish on your own stack at 375px and
  desktop width, with the switch on locally and never committed.

Who builds: Sonnet rewires the screens (whole sentences, placeholders, plurals, tests). Haiku may
fill catalog lines for text already in `t()`, and take small, plain screens: it passed its trial on
Messages (96 strings, in 2a). A larger model reviews every chunk before it's pushed. English stays
pinned word for word by the `english…` tests, and no English expectation changes in a Spanish chunk.

Turning Spanish on is the owner's decision (rule 1). The milestones mark where a launch would make
sense.

### How a chunk is run

What worked on 2026-12-14, for milestones 1–3:

- **One helper per chunk, in its own worktree, in waves.** Chunks whose folders don't overlap run
  side by side (2a, 2b, 2c and 3a together; then 2d and 3b). A chunk that touches what another is
  changing waits for the next wave.
- **The brief** names the folders, a catalog file of the chunk's own (`es/<area>.ts`, registered in
  `parts`), its routes for `onSpanishScreen()`, the end-of-file block in `es/errors.ts` for its
  server errors, and the rules: the switch stays off, English output never changes (every place it
  did is listed as file:line old → new), no migrations (stop and report instead), tests only (no
  servers, no browser), one commit, no push.
- **Merging.** Cherry-pick each helper's commit onto the branch, oldest wave first. The shared
  files conflict only as lists: `COVERED`, `onSpanishScreen()`, `parts`, the glossary and the end
  of `es/errors.ts`; keep both sides. Then `node scripts/i18n.mjs check`: a key two helpers both
  wrote is kept once, by the glossary when they differ.
- **Review.** Read every diff line that touches English, and a sample of the Spanish against the
  glossary. Then the full checks, then one look at the merged screens in Spanish at 375px and
  desktop on your own stack with the switch on locally, reverted before committing.
- **Base each wave on the branch as merged so far.** Helpers that start from the same commit each
  add the shared words they need ("Textos", "Nombre del negocio", the weekdays), and the check then
  fails on a key written twice. Keep one, by the glossary. An error line written twice fails core's
  "reaches every error line" test: keep the first copy (it may be a client's `usted` line) and drop
  the later one. After each cherry-pick, check `es/index.ts` for a doubled import or `parts` line.
- **Short words that change with what they describe get a context.** "Active", "Invoiced",
  "Received", "None" and "Open" read differently by gender, number or part of speech (Activo or
  Activos, Facturada or Facturado, Abiertas or Abrir). Use `{ context: "…" }` (`autopay::Active`,
  `visit::Invoiced`, `list::Open`) instead of one shared line.
- **`report` only sees the files it's given.** Words a screen gets from elsewhere pass the coverage
  test and still show English: core helpers that return English, `msg()` labels shown without `t()`,
  and cards from other folders. On 2026-12-14, after every test passed, looking at the screens in
  Spanish found the quote and invoice filter tabs, the plans, photos and drawings cards, the default
  tax name and an invoice's due date worded like a guide's reminder. So each chunk greps the helpers
  and components its pages import, and the look in the browser is not optional.
- **Commit messages are the owner's.** No Co-Authored-By or other attribution line, from any helper
  or outside agent: CI's Authorship step rejects the push, and the release after it.
- **Who.** Sonnet for screens; Haiku did the 96-string Messages screen correctly with English
  untouched (a small chunk; its wording was a little looser), so it can take small, plain screens
  or fill catalog lines; a larger model reviews and merges.

### 1. Ready for a beta (1 chunk, about 300 strings) — built, but for package 7's runs

All of it behind the switch, so nothing shows while it's off.

- [x] A Beta tag beside Español wherever someone chooses Spanish for themselves, their business or
  their team (Profile, the sign-in page, My day's question, the setup question, Company, an invite,
  a client's language), and one line saying it's mostly translated by AI with a **Report a
  translation problem** link (`components/SpanishBeta.tsx`). Never on a client's own pages: there
  the business speaks, and a client tells the business.
- [x] Reports go to a Spanish translation form on GitHub (`.github/ISSUE_TEMPLATE/translation.yml`,
  label `spanish`, in both languages), opened by `translationReportUrl()` in
  `apps/web/src/lib/problemReport.ts` with the screen filled in. GitHub shows the form once it's on
  main. It needs a GitHub account, which a Spanish-speaking solo owner may not have: a form on
  crewtavo.com that keeps reports, as the interest list does, is the owner's call, and only that
  function changes.
- [x] The Spanish starter terms tell the office, under the terms box, that a Spanish client gets them
  translated by AI and should have them checked, and show them (`settings/SpanishTerms.tsx`).
- [x] Review reminders in the client's language while the business sends Crewtavo's own reminder
  (`reminderWordsFor`), with the Spanish subject, greeting, STOP line and footer; a reminder the
  business wrote goes as written.
- [x] Testing a rule from the Español tab shows its Spanish version with Spanish dates; the tab is
  one for the whole rule now.
- [x] Dates on a client's pages: a short date is written as es-US Intl writes it, "14 dic 2026", in
  the Hub and in the lines the database writes ("Visita del 14 dic 2026"); a long one is "14 de
  diciembre de 2026" on paper, as English is "December 14, 2026" there. The team's notifications
  keep "el 10 de nov", which reads better in a sentence.
- [x] Errors a client or crew member can still meet in English: routes/public.ts and what it calls,
  in usted (`es/clientErrors.ts` for the `client::` lines), and the crew's paths, in tú.
- [ ] Package 7 for crews and clients: the two Spanish Playwright runs with axe. Waiting for the
  owner to allow the test-only way to turn the switch on (package 7.2). The layout at 375px was
  looked at by hand with the switch on locally.
- [x] The standing rule is in AGENTS.md.

Launch point: **Beta 1, crews and clients.** Office screens stay English, as Jobber's admin screens do.

### 2. Solo owners: the day's work (5 chunks) — built 2026-12-14

- [x] 2a: home, requests, clients, messages (Haiku's trial), pipeline.
- [x] 2b: quotes, invoices.
- [x] 2c: jobs, schedule.
- [x] 2d: what the database writes about these records: the activity feed (`es/activity.ts`,
  `activityText`), dates the database spells out, search titles (`translateSearch`) and these
  records' office notifications.
- [x] 2e: the English `report` can't see on these screens. Core and shared helpers that return words
  (schedules and billing, autopay and price changes, promos, pay and extras, text consent, the
  rules' sentences, Finance's change lines); Home's needs-attention rows; the Company tab's
  countries, currencies, time zones and trades; the cards these pages show from other folders (plans
  and files, photos, a quote's drawings); the default tax name and the "Website form" lead source.
  Catalog `es/shared.ts`. Left for the chunks that own them: Marketing's discount words and repeat
  choices, the contract's late-fee term, and status names inside automation sentences.

Measure the Spanish file's size after each milestone: 715 KB, 210 KB compressed, after milestone 3.

### 3. Solo owners: setup and settings (2 chunks) — built 2026-12-14

- [x] 3a: setup, sign-in, documents; starter content in Spanish for a business whose language is
  `es` (`presetsEs.ts`); password reset, sign-in link and a sub's sign-in code emails in the
  person's language. The drawing of Railway's authorize page in setup stays English, because it
  shows Railway's own words.
- [x] 3b: the settings a solo owner opens. The tabs milestone 7 covers stay English
  (`ENGLISH_SETTINGS` in `apps/web/src/lib/i18n.tsx`). Client import accepts Spanish headers.

Left over, moved to 8e: the role names and chat channels a new business starts with are written by
the database in English. Giving them Spanish needs a migration, which milestones 1–3 didn't make.

Launch point: **Beta 2, solo owners.** Built and hidden. Before turning it on: package 7's Spanish
runs (waiting for the owner's OK on the test-only switch, 7.2), then the owner's decision.

### Upkeep checks (1 chunk) — next

The four checks under "Upkeep" (tone, glossary, style, length), built before milestone 4 so every
chunk after is held to them. Then milestone 4.

### 4. Trade tools (4 chunks, 3,286 strings)

In the order the owner picks, trades with the most Spanish-speaking crews first:

- 4a: measure (835; its drawings section on a quote is done), with the canvas words in
  `measure/takeoffSheet.ts`: lawn, landscaping and paving quotes from the map.
- 4b: roofing (1,277), the office side; the iPad visit is done.
- 4c: paving (779).
- 4d: snow (395).

### 5. Money, people and stock (3 chunks, 2,132 strings)

- 5a: finance (332), metrics (395), memberships (118), plans (36; the card on records is done).
- 5b: timesheets (161), dispatch (100), equipment (347), inventory (192), materials (50), files
  (76; the photos card is done), drive (325).
- 5c: split the Spanish file by area, loading each part with the screens that use it, and have the
  service worker's cache list follow (package 5). At 210 KB compressed after milestone 3 it passes
  the 500 KB limit around milestone 6.

### 6. Growing the business (3 chunks, 2,949 strings)

- 6a: marketing (1,632).
- 6b: automations (185), the booking form's admin (240), careers (149), website (21).
- 6c: subcontractors (722).

### 7. The rest of settings and apps (5 chunks, 4,196 strings)

- 7a and 7b: the rest of settings (1,457, the tabs in `ENGLISH_SETTINGS`): web address, hosting,
  storage and backups, team, roles and crew settings, API keys, maps, weather, custom fields,
  checklists, data export, the Jobber import (check `jobberExport.ts` first, 4.3), usage reports and
  license.
- 7c and 7d: apps (2,047).
- 7e: knowledge base (359), assistant (205), chat (94), legal (30) and anything left; chat slugs and
  Spanish search in the knowledge base (package 5).

### 8. Server, shared code and database (5 chunks, about 5,650 strings)

What the screen chunks didn't take:

- 8a and 8b: the rest of the API's errors and office emails (4.1), about 3,000.
- 8c and 8d: `packages/core`'s checks and labels (4.2), about 2,200.
- 8e: the 440 database errors without Spanish (4.4), with the test that fails when one has none, and
  every notification kind (4.5). Also the role names and chat channels a new business starts with,
  which need a migration (left over from 3a).

### 9. AI (1 chunk)

Package 6: Tavo, KB Ask, Rewrite and campaign drafts in the person's language, and the Translate button.

### 10. Finish (1 chunk)

- `COVERED` becomes all of `apps/web/src`, so a new screen can't slip back.
- Package 7's runs pass in CI on staging, and the layout holds at 375px across the app.
- A native speaker reads the most-used lines, from a review sheet like the one made 2026-12-14.
  Flagged in milestones 1–3 for that read: the roles "Dueños", "Jefes de cuadrilla" and
  "Cuadrilla de campo"; "cuadros" for roofing squares and "pies²"; "Impuesto" as the generic tax
  name; time zones as "America/New York (hora oriental)"; the text-consent lines ("Dieron este
  número en tu formulario…", "Lo desactivó {name}: lo pidieron por teléfono."); the automation
  sentences ("Cuando se envía una cotización, espera 2 días: …"); and the late-fee note a client
  reads, which avoids pronouns on purpose.
- The website's lines saying the app shows English for now change, and in-app help links go to
  `/es/` (package 8).

Launch point: **drop Beta.**

### The standing rule (into AGENTS.md in milestone 1)

Every change that adds words people read adds their Spanish in the same commit: usted toward
clients, tú toward the team, words from the glossary. A new screen goes into `COVERED` when it's
made, and an area joins `COVERED` when its chunk lands. English stays exactly as it was.

## Packages

Each package lands as one or more commits on staging, and each commit passes the checks in rule 4.
Every new piece of behaviour gets a test with `setLanguageChoice(true)` turned on in the test, and a
check that nothing changes with it off.

### 0. Small fixes and a refresh

- Inventory's `lang` and dates. Inventory's own screens are in `COVERED` (`InventoryPage`,
  `LocationPage`, `StockTab`…), but `onSpanishScreen()` doesn't list `/inventory`. Their text comes
  out in Spanish while `<html lang>` says English and dates are `en-US`. Fix: return true for
  `/inventory` and `/inventory/locations/:id`, but not `/inventory/orders/:id`, which is the office's.
  Add the cases to `apps/web/test/language.test.ts`.
- The design doc. Update section 1 of `spanish-support-plan.md`, which still says "There's no
  translation layer". Point it to this file's "Where things stand", and mark which phase-0 and
  phase-1 items are done.

Done when: the language test covers inventory, and the design doc no longer contradicts the code.

### 1. Groundwork the rest needs

1. **Stop matching by English name.** Spanish starter content and translated labels would break these
   lookups:
   - `addMissingServices` (`apps/api/src/services/presetServices.ts:13`) matches preset services by
     lower-cased name. Add `services.preset_key` in a migration, fill it in for existing rows from the
     current preset names, and match on the key.
   - Roof packages find services by name (`apps/api/src/services/roofPackages.ts:70`). Use the same key.
   - Weather rules: check whether `applies_to` is still a service name
     (`public/functions/set_weather_rules.sql`, `private/functions/fill_weather_rule_ids.sql`). Move it
     to ids if it is.
   - `SITE_ADJUSTMENT_NAME = "Price adjustment"` (`packages/core/src/estimates.ts:361`, used in
     `features/roofing/visit/price.ts` and `features/documents/build.ts`). Mark the line by a kind or
     flag.
   - `'Change order discount'` in `private.apply_change_order` and `private.backfill_job_discounts`.
     Mark it by a kind too.
   - Any data fix that finds the Foreman role by name (`private.install_default_roles` creates it).
     Go by role id.
2. **The language of a request.** `apps/web/src/lib/api.ts` sends an `X-Crewtavo-Locale` header with
   the person's language, and only while `languageChoice()` is on. Middleware turns it into
   `c.var.locale` and `c.var.t`. The error handler in `apps/api/src/app.ts` translates `HttpError`
   messages through it, and so do `friendlyIssue` and `FIELD_NAMES` in `apps/api/src/lib/http.ts`
   (zod). Mark the messages you throw with `msg()` so the catalog test sees them.
3. **Client and business language.** One migration does all of this:
   - Add `clients.locale` (`check (locale in ('en','es'))`, null meaning the business's default).
   - Allow `settings.locale` for the company. That includes the Tavo guard's allowed settings keys:
     find the newest definition in `supabase/schema`.
   - Add a test that keeps the check constraints in step with `LOCALES`.
   - Then run `db:types` and `db:schema`.
4. **Formatting on the server.** Add a formatter to core that takes a locale (money, day, date, time
   and duration, as `apps/web/src/lib/format.ts` does) for emails and PDFs. Replace the 20
   `toLocale*`/`Intl.DateTimeFormat` calls and the 31 `"en-US"` literals in `apps/api/src` with it.
   In the web app, sort the 106 `"en-US"` literals and the 53 calls that use the device's language
   into two kinds: the ones that should follow the screen's language (move them to `format.ts`), and
   the internal ones (keep them).
5. **Email `lang`.** `renderEmail` (`apps/api/src/lib/email.ts:94`) takes a locale and sets
   `<html lang>`. Its fixed words (buttons, footer, unsubscribe) go through `t`.
6. **Repeat descriptions.** Replace `RRule…toText()` (`packages/core/src/recurrence.ts:146`), which
   only speaks English, with our own description for the patterns `RecurrenceEditor` can make,
   through `t`.
7. Optional: a pseudo-locale for development only, as in design doc phase 0 step 6. It shows
   untranslated and over-long text without waiting for Spanish.

Done when:

- No lookup goes by an English name.
- An API error comes back in Spanish for a request with the header, while the switch is on in a test.
- The new columns exist with tests.
- The server's dates and money come from the core formatter.

### 2. Clients: pages

Whose language: `clients.locale`, then the business's `settings.locale`, then the browser's language
(on the booking form only, where there's no client yet), then English. All of it applies only while
`languageChoice()` is on.

1. **Let client pages follow the client.** Client pages stop being forced to English when the switch
   is on (`startLocale`, `screenLang` and `CLIENT_FACING` in `apps/web/src/lib/i18n.tsx`). The page
   takes its language from the data it loads, not from a staff profile.
2. An English / Español switch on the page saves `clients.locale` through the Hub's token. That's a
   new public route: list it in `apps/api/test/subAccess.test.ts`.
3. The screens (English strings left in brackets):
   - `features/hub`: `HubPage` (259), `ClientPortal` (164), `HubAutopay` (64), `document.ts` (42),
     `HubPlan`, `HubReviews`.
   - Booking, the client's side only: `BookingFormPage` (131), `PricedBooking`, `BookedOnline`,
     `embed.ts`. `BookingAdminPage` and `EmbedDialog` are the office's and belong to package 5.
   - `features/public`: `ReferralPage`, `UnsubscribePage`, `ShowcasePage`, `SharedGuidePage`,
     `ReportStopPage`, and `LicensePage` (explain in Spanish that the English text is the binding one).
   - `features/documents`: `build.ts` (83), `EstimateDocument.tsx` (47), `words.ts`, `letterhead.ts`.
     Spanish units and prices ("$95 por hoja", not a/an), "Page X of Y" through a CSS variable, and a
     Spanish `DEFAULT_TERMS` in `packages/core/src/documents.ts`. In a client's language, the office's
     preview gets a "Preview in English" switch.
   - `features/roofing/visit` (the iPad visit, sign and signed pages, in the homeowner's language
     with the switch): `VisitPage` (93), `SignPage` (80), `price.ts` (35), `SignedPage`, `VisitFrame`,
     `VisitPicks`, `LineEditor`.
   - Don't add an English "s" to units people typed (`MaterialPicker.tsx`, `RoofMaterials.tsx`).
     Show "3 × bundle".
4. The office side of the client's language:
   - A "Preferred language" field in `features/clients/ClientForm.tsx`.
   - Client import reads a Language / Idioma column (`packages/core/src/clientImport.ts`).
   - The business's language goes in Settings → Company.
   - All three are hidden while the switch is off.
5. Tests: add Spanish cases to `apps/web/test/hubDocument.test.ts`, `documents.test.ts`,
   `roofVisit.test.ts`, `roofingFlow.test.ts` and the `hub*` tests.
6. The ratchet: add the folders and files above to `COVERED`.

Done when:

- With the switch on in tests, a client whose language is `es` gets the Hub, the booking form, the
  documents and the iPad pages in Spanish (`usted`).
- With the switch off, they're unchanged.
- `node scripts/i18n.mjs report` on these paths finds 0.

### 3. Clients: emails, texts, PDFs, payments and text the database writes

1. Emails and texts to clients go in the client's language (rule above). The senders are
   `services/sales.ts` (quote and invoice sends, reminders), `signing.ts` (the signed copy),
   `reviews.ts`, `campaigns.ts` (footer and unsubscribe), `autopay.ts`, `postcards.ts` (fixed lines
   only), `routes/public.ts` (190 strings: the Hub's and booking's answers), `routes/websiteForms.ts`
   and `lib/ics.ts`.
2. PDFs: `apps/api/src/pdf/document.ts` and `document.typ`. Words fixed in the Typst template come in
   as parameters in the document's language. `apps/api/test/documentPdf.test.ts` gets a Spanish case.
3. Message templates in two languages (design doc §5): automation email and text actions,
   `settings.review_message` and the default send intros.
   - Each becomes `{ subject, body, es?: { subject, body } }`, so nothing old breaks. A send picks
     the client's language and falls back to the other.
   - The rule editor gets English / Español tabs on message actions.
   - New businesses get Spanish starter rules.
   - Existing businesses get an **Add Spanish versions** button, so their own wording is never
     overwritten.
4. Template variables (`{{date}}`, `{{time}}`, `{{total}}`, `{{status}}`, the "there" greeting,
   " at ", "to" in ranges) format in the client's language (`services/automations.ts`,
   `packages/core/src/automations.ts`).
5. Invoice lines the database writes:
   - The text: "Deposit for …", "Progress billing", "Visit on …", "Discount", "Promo code …" and
     "ea".
   - The functions: `create_invoice_for_job`, `confirm_form_booking`, `hub_deposit_invoice`,
     `convert_quote_to_job`, `apply_promo_code`, `backfill_job_discounts`.
   - The fix: a `private.phrases (key, locale, text)` table, picked by the client's language, with
     dates written without `to_char` month names. This needs package 1's name fixes first.
6. Stripe:
   - `preferred_locales: ['es']` on a Spanish client's Stripe customer (`integrations/stripe.ts`).
   - Line labels through `t` ("Discount", "Tax (x%)", "Already paid", "Tip for the crew", "Rounding"
     in `services/stripe.ts`).

Done when:

- With the switch on in tests, a Spanish client's quote email, invoice email, reminder, text, signed
  copy, PDF, invoice lines and Stripe checkout are in Spanish.
- An automation with a Spanish version sends it.
- `apps/api/test/sales.test.ts` and `hub.test.ts` have Spanish cases.

Built (2026-12-14), with one change from the plan:

- Item 5 needs no table and no migration. The invoice lines and titles the database writes are read by
  their shape when a client's page, PDF, Hub or Stripe invoice shows them (`es/lines.ts`,
  `translateLine`). The database keeps writing the same English, and older invoices read in Spanish
  too. `packages/core/test/lines.test.ts` holds each shape against the newest text of the function
  that writes it, so a change of wording there fails until the Spanish follows.
- The Spanish cases live in `spanishMessages`, `spanishStripe`, `spanishAutomations` and
  `spanishLines` tests, beside the `english…` pins, rather than in `sales.test.ts` and `hub.test.ts`.
- Postcards print only the business's own words, so they need nothing.

Left, all small:

- Review reminders go in English (their message, subject and STOP line), even to a Spanish client.
  There's no Spanish reminder message yet (`settings.reviews.reminder_message`), and the subject
  "A quick reminder from {company}" in `services/reviews.ts` isn't wrapped in `t()`.
- The rule editor's preview shows the English version only.
- A business whose starter message differs from Crewtavo's wording by even one character gets no
  Spanish from **Add Spanish versions**: it only adds to messages that are word for word a starter.
- Three ways of writing a date can sit on one client page: "14 dic 2026" (Hub), "14 de diciembre de
  2026" (the paper) and "14 de dic de 2026" (invoice lines). Each is correct; a native speaker's read
  should pick one or keep them.
- No native speaker has read any of it. Start with the starter terms, the automation starters and the
  review request.

### 4. Server and database text the office meets

1. Every `HttpError(…)` and `must(…, "… not found.")` in `apps/api/src/routes` and services goes
   through the request's translator from package 1. About 2,500 strings are left in the API, outside
   `assistant-tools/`. The largest files are `routes/public.ts` (done in package 3),
   `services/savedReports.ts`, `services/autopay.ts`, `services/storageBucket.ts`,
   `services/assistantChat.ts`, `routes/apps.ts` and `services/social.ts`.
2. Core validators and labels take a `t`, about 1,900 strings: `automations.ts` (200),
   `assistants.ts` (192), `marketing.ts`, `dns.ts`, `paving.ts`, `contracts.ts`, `roles.ts`
   (`ROLE_LABELS`), `money.ts`, `pay.ts`, `forms.ts` and others.
3. Check `jobberExport.ts` first. If its words are the column names Jobber's import expects, they
   stay English.
4. Database errors: there are 597 distinct `raise exception` texts in `supabase/schema`, and
   `es/errors.ts` covers about 120.
   - Extend the table to all of them.
   - Add a test, as the notification test already does, that reads the newest definition of every
     function and fails when a message has no entry.
   - Messages that put an English date in the text should take an ISO date instead.
5. Notifications: 39 functions insert into `public.notifications`. Add shapes to `es/notices.ts` for
   every kind an office person gets, not only the crew's, until a notice the tables don't know can't
   reach anyone. Moving to keys (design doc §6) can wait unless the shape tables get awkward.
6. Activity feed: draw it from `verb` + `data`, falling back to `summary` for old rows. Add the
   parameters the summary needs to `data` in the 54 `private.emit(` calls.
7. Dates the database spells out: `to_char` month and day names in `create_invoice_for_job`,
   `hub_cancel_membership`, `membership_upkeep`, `emit_invoice_reminders`, `schedule_date_problem`,
   `auto_post_when`, `visit_when` and `trip_guard`. Give the app an ISO date and let it format it.
8. Search results: `global_search` titles become a kind plus a number, and the app adds "Factura #".
9. Staff emails:
   - Invites carry a language: the inviter picks it, defaulting to the business's. It goes in the
     user's metadata, and `services/team.ts` sends the invite email in it.
   - `handle_new_user` reads the language from the user's metadata.
   - Password reset and sign-in emails (`routes/account.ts`, `routes/recovery.ts`, `lib/recovery.ts`)
     use `profiles.locale`.

Done when:

- Every API error and database error has its Spanish, and a test fails when a new one doesn't.
- The activity feed draws from `verb` + `data` with a fallback for old rows.

### 5. Office screens

This is the biggest package, about 17,000 strings, so do it in batches. Each batch is about the size
of the whole crew phase. For each batch:

1. Bring the branch up to staging.
2. Run `node scripts/i18n.mjs report <folders>` and `wrap <files>`.
3. Rewrite the sentences `wrap` lists as whole sentences, using `{placeholders}` and `<T>`.
4. Add the glossary terms first, then fill the catalog in a new area file (`missing`).
5. Add the folders to `COVERED` and their routes to `onSpanishScreen()`.
6. Look at the screens in Spanish on your own stack, with the switch turned on locally and never
   committed. Check at 375px and at desktop width.
7. Push.

Batches, in this order (English strings left in brackets):

1. The day's office work (about 3,000): home (115), requests (153), clients (545), jobs (707),
   quotes (581), invoices (500), the rest of schedule (157), dispatch (100), pipeline (60),
   messages (96).
2. Money, people and stock (about 2,100): finance (338), metrics (395), the rest of timesheets (161),
   materials (50), equipment (347), inventory order screens (192), memberships (118), plans (127),
   files (100), drive (325).
3. Settings and setup (about 3,300):
   - settings (2,244)
   - automations (185)
   - `BookingAdminPage` and `EmbedDialog` (240)
   - careers (149), website (21), legal (30)
   - setup (324) and auth (81). Sign-in, onboarding and setup use the language picked on the sign-in
     page.
4. Trades (about 3,500):
   - roofing, without visit (about 1,400)
   - paving (779)
   - snow (395)
   - measure (882), including the canvas text in `measure/takeoffSheet.ts`
5. Marketing and subs (about 2,400): marketing (1,633), subs (729).
6. Apps and the rest (about 2,700): apps (2,047), assistant (205), the rest of kb (359),
   `ChatSettingsPage` (94), lib (37).

In the same package, alongside the batches:

- Starter content in Spanish for a business whose language is `es`. That covers the 12
  `packages/core/src/presets/*.json` files (services, checklists, intake forms, guide categories, job
  types), the default roles, chat channels, equipment plans and roof packages. It needs package 1's
  `preset_key` first.
- Chat slugs: `chat_slug` turns "Peña" into `pena`, not `pe-a`.
- CSV: exports get translated headers while their values stay plain (ISO dates and plain numbers).
  Client import also accepts Spanish headers (Nombre, Teléfono, Correo, Dirección).
- The Spanish chunk's size. The web app loads `es` as one file for someone using Spanish, and it will
  grow several times over. Measure it after batch 1. If it passes about 500 KB compressed, split it
  by area and load each part with the screens that use it. The service worker's cache list has to
  follow.
- Search in the knowledge base (design doc §7):
  - Add `sop_pages.language regconfig` and an IMMUTABLE unaccent wrapper.
  - Search with the English and Spanish configs together.
  - Add Spanish cases to `supabase/tests/kb_ask_search_test.sql` and `search_everything_test.sql`.

Done when: every folder under `apps/web/src/features` is in `COVERED`, and `onSpanishScreen()` returns
true for every signed-in route. At that point `COVERED` can become all of `apps/web/src`, so new
screens can't slip back.

### 6. AI

1. Tavo answers in the person's language. Pass `profiles.locale` into the prompt
   (`services/assistantChat.ts`, `packages/core/src/assistants.ts`). Product questions still go to
   `crewtavo.com/docs`. Never write apps, prices or setup steps into the prompt. Tool descriptions
   stay English.
2. KB Ask (`routes/apps.ts`) answers in the person's language, and its no-match reply goes through
   `t`. With AI connected, a Spanish question about English guides is translated before searching.
3. Rewrite keeps the message's language. Campaign drafting (`routes/marketing.ts`) takes a target
   language.
4. A Translate button next to the Spanish version of a message template, with AI connected. It fills
   the text in for the business to review, and never saves it without them.

Done when: each of the above has a test with a fake model that checks the language instruction is sent.

### 7. Browser tests and layout

1. A Spanish Playwright project (`es-US`) with two runs: a crew member's day (the `field.spec.ts`
   flow) and a Spanish client approving and paying in the Hub. Run the axe check on both.
2. These need the switch on in the test build. Find a way that can't be reached in a production
   build, and ask the owner before adding it, since rule 1 forbids other ways to choose a language.
3. Run them on your own stack (`npm run dev:own -- run`, with `--no-deps`).
4. Layout: Spanish runs 20–30% longer. Check at 375px: the field screens, mobile tabs, status pills,
   buttons and dialogs. Print a Spanish estimate and invoice on an iPad-sized page, since one-page
   documents already spill over there.

Done when: both runs pass in CI on staging.

### 8. Outside the app (held for the owner)

Don't start this until the owner says Spanish is being released.

- `crewtavo-website` (a separate repo) already has Spanish at `/es/` (2026-12-13), saying the app
  shows English for now. At each launch those lines change, and in-app help links go to `/es/` pages
  where they exist.
- README and pictures: a line that the app speaks Spanish, and a `--locale es` option for
  `npm run screenshots`, which pins `en-US` today.
- Release notes follow the owner's release steps.

## Upkeep

Once an area is in `COVERED`, every change to it needs its Spanish in the same commit, from every
session that works there (AGENTS.md says so). Tell the owner when a chunk lands, so other work on
staging isn't surprised by a failing coverage test.

Keeping the Spanish complete costs little, because the checks fail a push that leaves a line out.
What the checks can't see is quality: a line that's there but reads wrong, a tone that slips, a word
that drifts from the glossary, a button that no longer fits. The upkeep is about those.

What already runs on every push:

- `node scripts/i18n.mjs check` and `missing`: every `t()` line has its Spanish, with the same
  placeholders, and no key is written twice.
- The coverage test: the files in `COVERED` have no English outside `t()`.
- Core's i18n test: a database function whose wording changes fails until `es/lines.ts`,
  `es/errors.ts` or `es/notices.ts` follows it.
- The `english…` tests, which pin what English says word for word.

To add, as one chunk after milestone 3, so the rest is built against them:

1. **Tone.** No tú in what a client reads (`hub`, `booking`, `documents`, `print`, `publicPages`,
   `clientErrors` and every `client::` line) and no usted toward the team: a test with a short list
   of tell-tale forms (tienes, puedes, tu, haz… against tiene, puede, su, haga…) and an allow list.
2. **Glossary.** For each glossary row, a catalog line whose English has the term uses the
   glossary's Spanish (cotización, never presupuesto; cuadrilla, never equipo for a crew).
3. **Style.** "10%" with no space, "n.º 12", dates as `patterns.ts` and es-US write them, a.m./p.m.
   with periods, "la 1:00" and "las 2:00".
4. **Length.** A Spanish line more than about 1.6 times its English on a button, tab, pill or
   column head is listed for a look at 375px.

And the habits:

- **Browser runs.** Package 7's two Spanish runs, at 375px and desktop, in CI on staging once the
  owner allows the test-only switch; a new screen in `COVERED` gets a line in one of them.
- **Reports.** The Spanish translation form (`.github/ISSUE_TEMPLATE/translation.yml`, label
  `spanish`) is read at each release. A fix changes the catalog, and adds a test where the same
  mistake could come back.
- **Every three months.** An agent reads the Spanish lines added since the last pass (`git log` on
  `packages/core/src/i18n/es/`) against the glossary, with a larger model reviewing; the review
  sheet is made again with the new lines first, for a native reader if the owner has one.
- **A business's own two languages.** A rule or review message with a Spanish version whose English
  is edited afterwards can say something the Spanish doesn't. The editor should say so when the
  English changes (to build in the upkeep chunk).
- **The website.** crewtavo.com keeps the docs twice, at `/` and `/es/`. A docs change lands in both,
  or the Spanish page says it's behind.

## Checklist

- [x] 0. Crews and clients (packages 0–3)
- [x] 1. Ready for a beta (package 7's Spanish runs wait for the owner's OK on the test-only switch)
- [x] 2a. Home, requests, clients, messages, pipeline
- [x] 2b. Quotes, invoices
- [x] 2c. Jobs, schedule
- [x] 2d. Activity feed, database dates, search titles, office notifications
- [x] 2e. Shared helpers and embedded cards on the beta screens
- [x] 3a. Setup, sign-in, documents, starter content, staff emails
- [x] 3b. A solo owner's settings, Spanish import headers
- [ ] Upkeep checks (tone, glossary, style, length)
- [ ] 4a. Measure
- [ ] 4b. Roofing
- [ ] 4c. Paving
- [ ] 4d. Snow
- [ ] 5a. Finance, metrics, memberships, plans
- [ ] 5b. Timesheets, dispatch, equipment, inventory, materials, files, drive
- [ ] 5c. Split the Spanish file by area
- [ ] 6a. Marketing
- [ ] 6b. Automations, booking admin, careers, website
- [ ] 6c. Subcontractors
- [ ] 7a. Settings, first half of the rest
- [ ] 7b. Settings, second half of the rest
- [ ] 7c. Apps, first half
- [ ] 7d. Apps, second half
- [ ] 7e. Knowledge base, assistant, chat, legal, the rest
- [ ] 8a. API errors and office emails, first half
- [ ] 8b. API errors and office emails, second half
- [ ] 8c. Shared code, first half
- [ ] 8d. Shared code, second half
- [ ] 8e. Every database error and notification kind, Spanish default roles and chat channels
- [ ] 9. AI
- [ ] 10. Finish
