# The Record: Anti-Muslim Incidents in the United States

A public, searchable record of anti-Muslim incidents in the United States. Each
incident is linked to its sources and tracked through its legal outcome. The
name is a placeholder: change it in `src/lib/site.ts`.

This repository is **Phase 1 (Foundation)** of the build specification: the
schema, the admin record editor with two-person review, the public Explore and
Incident pages, Methodology, the Report form, and the nightly CSV/JSON export.
See [What is built](#what-is-built-phase-1) and [What remains](#what-remains).

- Decisions made where the specification was silent: [`DECISIONS.md`](DECISIONS.md)
- Going live (Cloudflare, Supabase, Vercel, all on free plans): [`docs/DEPLOY.md`](docs/DEPLOY.md)
- Acceptance tests and their results: [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md)
- Data dictionary (generated from the schema): [`docs/DATA_DICTIONARY.md`](docs/DATA_DICTIONARY.md)

> The seed data is **five clearly fictional DEMO records** for development.
> Real records must be drafted and verified by people. Demo records are hidden
> by the database itself unless it is configured for development, the seed
> refuses to run in production, and `npm run check:no-demo` fails a deploy if
> any demo data exists.

## Stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16 (App Router, Turbopack) + TypeScript |
| Database | PostgreSQL 16 + PostGIS + pg_trgm (Supabase in production) |
| Schema, migrations, types | Drizzle ORM + drizzle-kit, from one file: `src/db/schema.ts` |
| Rules that must always hold | SQL triggers and functions: `drizzle/0002_rules.sql` |
| Styling | Tailwind CSS 4 over the design tokens in `src/styles/tokens.css` |
| Type and icons | DM Sans, one variable family with an optical-size axis for headlines, reading, interface and tables (`@fontsource-variable/dm-sans`, self-hosted); the few icons from `lucide-react`, drawn on the server |
| Map and charts | Server-drawn SVG: the United States drawn in diamonds, shaded by state (`src/geo/us-diamonds.json`, from US Census shapes via us-atlas, Albers USA), and a state map with its cities when zoomed in; no tile service |
| Morning news scan | Google News, GDELT and CAIR feeds, read by Claude (Anthropic API, optional and paid per use) or a keyword rule |
| Admin sign-in | Email + password, then mandatory TOTP two-factor authentication |
| Spam protection | Cloudflare Turnstile (invisible), honeypot, Postgres rate limits |
| Evidence storage | Private S3-compatible bucket; files encrypted before upload |
| Source archiving | Internet Archive Save Page Now |
| Tests | Vitest (unit + database integration), Playwright + axe-core, Lighthouse |

## Quick start (local)

Requirements: Node.js 22 and PostgreSQL 16 with PostGIS.

```bash
# macOS: brew install postgresql@16 postgis
# Ubuntu: apt install postgresql-16 postgresql-16-postgis-3
npm install
cp .env.example .env
# Fill the four secrets in .env with: openssl rand -base64 32
# Set POSTGRES_SUPERUSER_URL if your local superuser is not postgres:postgres.

npm run db:setup        # creates roles, the database, extensions; runs migrations
npm run db:seed         # demo users and 5 fictional DEMO records (development only)
npm run dev             # http://localhost:3000
```

`db:seed` prints the demo accounts. Sign in at `/admin/login` with, for example,
`author@demo.invalid` / `demo-author-password`; add the printed TOTP secret to
an authenticator app (or compute codes from it) for the second step.

To create a real first admin instead: `npm run admin:create -- --email you@example.org --name "Your Name"`.
It prints a temporary password; at first sign-in the person must enroll two-factor
authentication and choose a new password. A new deployment can also create its
first admin in the browser at `/admin/setup` (see `docs/DEPLOY.md`, step 7).

Reset the local database at any time with `npm run db:setup -- --reset`.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` / `build` / `start` | Next.js |
| `npm run typecheck` | Route types + `tsc --noEmit` |
| `npm run db:generate` | Diff `src/db/schema.ts` into a new SQL migration |
| `npm run db:setup [-- --reset]` | Local database: roles, extensions, migrations (development only) |
| `npm run db:migrate` | Apply migrations as the schema owner, then give the runtime roles their passwords from their URLs (every deploy) |
| `npm run build:vercel` | What Vercel runs: `check:runtime`, `db:migrate`, `check:no-demo`, `build` |
| `npm run check:runtime` | Fail if a package the server loads with `require()` (jsdom, Readability) would not load on Vercel's runtime |
| `npm run db:seed` | Demo data (refuses in production) |
| `npm run admin:create` | Create a user from the command line |
| `npm run check:no-demo` | Fail if demo data exists (use before production deploys) |
| `npm run dictionary` | Regenerate `docs/DATA_DICTIONARY.md` from the schema |
| `npm run news:scan` | Run the morning news scan once, to completion, against the database in `.env` |
| `npm run geo:build` | Rebuild the map shapes from us-atlas (only after upgrading it) |
| `npm test` | Unit and database integration tests (Vitest) |
| `npm run test:e2e` | End-to-end tests (Playwright): builds the app against a fresh `record_e2e` database |
| `npm run test:db-down` | After `test:e2e`: incident pages load with the database unreachable |
| `npm run test:lighthouse` | After `test:e2e`: mobile Lighthouse scores for Home, Explore, Incident |
| `scripts/backup.sh` | Encrypted database backup to R2 (run daily by `.github/workflows/backup.yml`) |

### Preparing an update of a record

An editor starts one from the record's page ("Prepare an update"). The job does the same as the
news scan's account, for a record published at least once (DECISIONS.md, item 100). Call it until
it answers `"next": "done"`, then read and vote on it at the `page` it gives (the loop also stops
on an answer without `next`, an error, and prints it):

```
url="https://your-domain.org/api/jobs/prepare-update?id=US-2026-0006&urls=https://example.org/a,https://example.org/b"
while true; do
  out=$(curl -s --max-time 100 -H "Authorization: Bearer $CRON_SECRET" "$url")
  echo "$out"
  case "$out" in
    *'"next":"wait"'*) sleep 15 ;;
    *'"next":"continue"'*) sleep 2 ;;
    *) break ;;
  esac
done
```

`urls` is optional (up to five addresses, separated by commas); `&restart=1` sets an open one
aside and starts again. It needs the Anthropic key; nothing in the record changes until an editor
approves the update.

## How it fits together

```
src/
  app/(public)/        Public pages: /, /incidents, /incidents/[id]-[slug], /methodology,
                       /data, /report, /about. Read only through the public role.
  app/admin/           Admin area: sign-in + TOTP, records, review queue, leads,
                       corrections, cases, audit log, users. Server actions in _actions/.
  app/api/jobs/        Scheduled jobs (nightly, export, archive, retention), and jobs run by
                       hand (news backfill, prepare-update), behind CRON_SECRET.
  db/enums.ts          Every enumerated value with its label and definition.
  db/schema.ts         Tables, the published snapshot, the public views, field docs.
  db/admin.ts          record_app connection + withActor() for attributed writes.
  db/public.ts         record_public connection: can read only record_public views.
  server/admin/        Workflow (save, submit, review, publish), sessions, leads, ...
  server/public/       Explore queries, downloads, submissions.
  server/jobs/         Nightly release, archiving, retention.
  lib/                 Filters ⇄ URL, validation, citations, CSV, crypto, TOTP, ...
drizzle/               Migrations. 0002_rules.sql holds the database-enforced rules.
tests/unit, tests/db, tests/e2e
```

### Three database roles

| Role | Used by | Can |
| --- | --- | --- |
| schema owner | migrations, scripts | everything (but still cannot bypass the publish trigger or edit history) |
| `record_app` | admin area, jobs, report form | edit working tables; **cannot** write the public snapshot, edit or delete the audit log, reviews or change log |
| `record_public` | public pages, downloads, sitemap | read the `record_public` views only — nothing in the internal schema |

Editor notes, submitter contact details, exact addresses, uploaded files and
V0 drafts are simply not in anything the public role can read. Row-level
security is enabled on every internal table.

### The two-person rule, in the database

A record is edited as a working copy (`record.incidents`). What the public sees
is a snapshot (`record.published_incidents`) written only by
`record.publish_incident()`, and a trigger re-checks every precondition on each
write, whoever the caller is:

- at least one source, a verification level (V1–V3), a legal status backed by a
  dated and sourced legal event, and at least one bias indicator;
- an approved review of **that exact revision**, with every checklist item
  ticked, by an editor who is **not the author** and **did not edit that
  revision**;
- the publisher is a senior editor.

**One-editor mode** (DECISIONS.md, item 86; `drizzle/0007_single_editor_rules.sql`): while
exactly one active account can review (an editor, senior editor or admin, the news scan's
account aside) and that account may also publish, its holder may approve and publish their own
work. The database marks every review the only editor gives with no second person behind it,
and the snapshot published on it, `single_editor_review` (never the app); the record page says
"Reviewed and published by one editor.", and the audit log says so. A second account that can
review ends it at once, with no setting to switch: the rules above then apply unchanged, and an
approval given alone can no longer be published.

Any content change (including a source or legal event) creates a new revision,
voids pending approvals and leaves the live page unchanged until the new
revision is reviewed and published. Every field change is written to an
internal change log by trigger, attributed to the acting user with a reason;
the public change log lists each publication with its note and the fields that
changed. The audit log, reviews, change log and publications are append-only.

## What is built (Phase 1)

- **Schema** with migrations, inferred TypeScript types and a generated public data dictionary.
- **Admin**: TOTP-enforced sign-in with 12-hour sessions and lockout; roles
  (contributor, editor, senior editor, admin); record editor with field
  validation, sources with link auto-fill, legal events, statements, cases,
  live preview of the public page, summary checks and a side-by-side
  duplicate finder; review queue with the checklist; publish, unpublish,
  exclude; combining two published records of one incident in one vote, the
  other's address redirecting to the one kept (DECISIONS.md, item 99); prepared updates: a
  published record (live or unpublished) read again from its sources and the coverage found since,
  written again whole by Claude and put to the editor field by field, to approve or discard
  (DECISIONS.md, item 100; `/api/jobs/prepare-update`, below); leads inbox where each article the morning scan read is put to the
  editor as the complete record built from it (or the record it adds to), to
  approve or reject, with leads the scan closed by itself listed apart;
  the scan log (every article read, including skipped ones, with tokens and
  cost); corrections queue with SLA timers; cases; permanent audit log; user
  management.
- **Public**: Home (headline sentence, four stat tiles with as-of dates linking
  to Explore, the state map, records per month and by type, latest verified
  incidents; every chart element opens Explore with the same count); Explore
  with every filter in the URL, date presets and incident-type toggles above a
  state map that zooms into states and cities, table or cards, CSVs of the
  records and of totals by state, a printable report, 50-per-page pagination; statically generated Incident pages with key facts, legal
  timeline, statements, numbered sources with archived copies, change log,
  related records and citations (APA, Chicago, BibTeX); Methodology; Data with
  nightly versioned downloads, checksums, changelog and dictionary; Report form
  (incident or correction) with Turnstile, EXIF stripping and encryption; About
  with a plain-language privacy policy; sitemap and robots.
- **Jobs**: nightly CSV/JSON release with SHA-256 and changelog; source
  archiving right after each save, with scheduled retries; 12-month retention purge;
  the morning news scan, which sends possible incidents to the leads inbox and, only with
  `NEWS_AUTOPUBLISH=on`, publishes the high-confidence ones that pass every check, labelled as
  not yet reviewed by an editor (DECISIONS.md, items 57–61 and 84).
- **Design**: the owner's redesign, followed exactly (DECISIONS.md, item 90): one token set,
  one deep green on white, DM Sans on one type scale, ruled lists and pill buttons, a map
  drawn in diamonds; light and dark themes (system or manual), WCAG 2.2 AA, and phone layouts
  for every page. Earlier rounds of design critique are summarized in items 62–73 and 74 on.

## What remains

Phase 2 and 3 items from the specification, not built yet:

- Trends and State pages, Cases page.
- Public API v1 (`/api/v1/incidents`, `/cases`, `/stats`) with OpenAPI docs and API keys.
- The FBI/CAIR context figures (needs the first annual reconciliation).
- Docket monitors feeding the Leads inbox.
- Arabic and Spanish translations; partner logins; embeddable charts.
- Sentry error tracking (optional; not added to avoid a new third-party service without approval).

Before launch, people must: choose the organizational home and a media lawyer,
draft and verify the 50 seed records, review 10 with counsel, finalize the
name, the About page and the privacy policy. See `DECISIONS.md` for open
questions.

## Licenses

Code: MIT. Data: CC BY 4.0.
