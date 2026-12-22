# Acceptance tests (Phase 1)

Results from the build environment on 2026-10-27: Node 22, PostgreSQL 16.15 with
PostGIS, Chromium 147 (Playwright 1.63). Re-run everything with:

```bash
npm run typecheck && npm test && npm run test:e2e && npm run test:db-down && npm run test:lighthouse
```

| Suite | Result |
| --- | --- |
| Type check (`tsc --noEmit`, app + tests) | clean |
| Unit tests (Vitest, `tests/unit`) | 147 passed |
| Database integration tests (Vitest, `tests/db`, real Postgres) | 73 passed |
| End-to-end tests (Playwright, `tests/e2e`, production build) | 83 passed (81 desktop, 2 mobile) |
| Database-down check (`scripts/test-db-down.ts`) | 9 of 9 pages served |
| Lighthouse, mobile (`scripts/lighthouse.ts`) | see item 6 |

External services could not be reached from the build environment (the
Internet Archive, Cloudflare Turnstile, the news sources and the Anthropic API),
so tests use a local stand-in for Save Page Now, Turnstile's test mode, sample
feeds and a stand-in model. Check those by hand after the first deploy; for the
morning news scan, read the scan log after the first mornings (`docs/DEPLOY.md`,
step 8.5).

## The list from the specification

**1. A record cannot be published without at least one source, a verification
level, a legal status, and approval by a second editor who is not the author.**
**Pass.** Enforced by the database (`drizzle/0002_rules.sql`) and checked again in
the app. `tests/db/rules.test.ts` proves each refusal at the database layer,
including attempts that bypass the app's own role checks: approval without a
source, at V0, or without a legal status; a review by the author, by an editor
of the revision, by a contributor, or recorded under someone else's name; an
incomplete checklist; publishing without approval or by a non-senior editor; a
change after approval (approval voided); and the schema owner inserting an
unreviewed snapshot directly. `tests/e2e/admin.spec.ts` walks the same rule
through the UI: author drafts, cannot review, second editor approves with the
full checklist, senior editor publishes, the record appears publicly. Since
December 22, 2026 there is one opt-in exception (`NEWS_AUTOPUBLISH=on`,
DECISIONS.md item 84): the news scan's own account may publish a single-source
record it drafted, labelled as not yet reviewed. `tests/db/news-autopublish.test.ts`
proves the database allows nothing else: not for a person, not for a record a
person drafted or edited, not twice, not above V1, not written directly. It also
proves that confirming such a record takes two people, except in one-editor mode
(next): no one may approve the scan's text until a person other than the reviewer
has edited it, so a senior editor alone can no longer unpublish, submit, approve
and republish it, and an approval of the unedited text given before that rule
cannot publish it. Also
since December 22, 2026, one-editor mode (DECISIONS.md item 86): while exactly
one active account can review, and it may publish, its holder may approve and
publish their own work, marked `single_editor_review`. `tests/db/single-editor.test.ts`
proves both states. With one editor: self-approval and publishing work, and the
review, the snapshot, the public view, the downloads and the audit log carry the
mark (also for a news-scan record the editor confirmed, edited or not, while the
news scan's own path is unchanged); a contributor's record the editor only reviewed is ordinary
two-person review. With a second account that can review: the author's and an
editor of the revision's approvals are refused as before, the second editor's
approval publishes with the mark false, and an approval given alone can no longer
be published, not even by the schema owner writing the snapshot.

**2. V0 records and editor notes never appear in any public page, API response,
sitemap, or download.** **Pass** for every public surface that exists in Phase 1.
`tests/db/public-access.test.ts`: the public database role cannot read any of the
internal tables or call workflow functions; the public view's columns match the
schema declaration and include no private field; canary strings in editor notes
and a canary V0 draft never appear in the view or the query layer.
`tests/e2e/privacy.spec.ts` crawls every public page, the sitemap, robots.txt,
the data dictionary JSON, the Explore CSV and tonight's CSV/JSON release, raw
and rendered, for the canaries; the V0 record's URL returns 404. The public API
(`/api/v1`) is Phase 2; it will read the same view.

**3. Every filter combination produces a shareable URL. Reloading that URL gives
identical results.** **Pass.** `tests/e2e/explore.spec.ts` loads 12 filter
combinations, reloads each, opens it in a fresh browser context, and compares the
ordered record list; non-canonical URLs redirect to one canonical form.
`tests/unit/filters.test.ts` covers parsing, canonical order and round trips.

**4. Clicking any chart element or map region opens Explore with matching
filters, and the counts match.** **Pass.** `explore.spec.ts`: the home stat
tiles, a state bar, a type bar and a month column each open Explore showing the
same number ("home charts", "home stat tiles"); a state on the home map opens
Explore zoomed into it; on Explore, a state opens its view with as many records
as its bar shows, a city narrows to that city, and a click on the map navigates
without reloading the page. The State and Trends pages are still Phase 2.

**5. Stat tiles, charts, API /stats, and the CSV all give the same totals for the
same filters.** **Pass** for what exists (stat counts, charts, the map, Explore,
both CSVs, the printable report): `tests/db/exports.test.ts` checks 9 filter
sets, including that the state, city, type and month totals each equal Explore's
count for the same narrowed filters; `explore.spec.ts` checks that the printout
and the state-totals CSV cover exactly the listed records. Everything comes from
one SQL WHERE clause (`src/server/public/incidents.ts`). `/stats` is Phase 2 and
should reuse `whereClause()`.

**6. Lighthouse scores of at least 90 for performance and accessibility on Home,
Explore, and an Incident page, on mobile.** **Pass** (Lighthouse 13, default
mobile emulation, production build on localhost):

| Page | Performance | Accessibility | Best practices | SEO |
| --- | --- | --- | --- | --- |
| Home `/` (map and charts) | 96 | 100 | 100 | 100 |
| Explore `/incidents` (map and list) | 96 | 100 | 100 | 100 |
| Incident `/incidents/DEMO-2026-0002…` | 96 | 100 | 100 | 66* |

\* Demo records are deliberately `noindex`; real records are indexable.

Measured on the final build of the third design-critique round (`npm run test:lighthouse`,
which serves the e2e build on port 3400; nothing else may listen there, or Lighthouse
measures that server instead). Each page is measured in a fresh browser, as the
Lighthouse CLI does: when one browser measured all three in turn, a one-second task
left over from the previous page sometimes landed in the incident page's trace and cost
it up to 20 points. Performance still moves by a few points from run to run.

The site is set in one variable family, Instrument Sans (30 KB for the Latin file, weights
400–700, preloaded with a metric-matched fallback so text does not jump); the italic is
fetched only by pages that show italics. Icons are lucide-react SVGs drawn on the server,
so they add no client JavaScript, and arrows are drawn rather than typed, since the Latin
file lacks ↑ and ↓ (see `src/fonts/README.md`).

**7. axe-core reports zero serious accessibility violations. Full keyboard
navigation works on Explore and the Report form.** **Pass.**
`tests/e2e/a11y.spec.ts` runs axe (WCAG 2.0/2.1/2.2 A and AA plus best practices)
on 15 pages in light and dark themes, the map views and the printable report
included: zero serious or critical violations. It also checks reflow at 200% zoom
and reduced motion. Keyboard: filters set and
applied with Tab/Space/Enter, arrow-key row navigation, skip link
(`explore.spec.ts`); a full report sent with the keyboard alone, with focus moved
to the confirmation (`report.spec.ts`).

**8. Every new source gets an archived URL within 10 minutes of saving.**
**Pass for the mechanism; the live archive was not reachable here.** Each save
archives its new sources right away (normally within a minute), and the archive
job retries pending ones: nightly on Vercel's free plan, every 5 minutes once the
included GitHub Actions schedule is switched on (free here, since the repository is
public; see `docs/DEPLOY.md`, step 8.2), so a failed first attempt is retried within
10 minutes. `tests/db/archive.test.ts` runs
the job against a local stand-in for Save Page Now: archived URL stored, the live
page updated without a new review, failures retried and marked failed after six
attempts. Confirm against web.archive.org after deploying.

**9. Uploaded images have EXIF data removed. Submitter details are encrypted and
never leave the admin area.** **Pass.** `tests/db/submissions.test.ts`: a JPEG
with GPS and camera EXIF is stored encrypted at rest and, decrypted, has no
metadata; contact details and the exact address are ciphertext in a separate
table; the public role cannot read any submission table; retention deletes them
after 12 months unless the submitter agreed otherwise. `tests/unit/uploads.test.ts`
covers JPEG and PNG stripping and type sniffing. Evidence downloads require a
signed-in editor and are audited.

**10. Both themes (light and dark) pass contrast checks. No hard-coded colors
outside the token file.** **Pass.** `tests/unit/design-tokens.test.ts` checks every
text/background pair, derived tints (zebra rows, hover, search highlight), button
text and control borders in both themes, confirms the exact Section 5 values, and
scans the source for any color literal outside `src/styles/tokens.css`. axe's
color-contrast rule passes in both themes. Note: the spec's light
`--status-reported` on a 10% tint is 4.30:1, so badges are colored text on the page or
surface color, never on a tint. The ink band used by the footer and tooltips is checked the
same way. See `DECISIONS.md` items 27 and 50.

**11. Incident pages are statically generated and still load if the database is
down.** **Pass.** The build prerenders every published record. `npm run test:db-down`
starts the production build with both database URLs pointing at a closed port:
all 5 incident pages and the static pages return 200 with their content. Explore
search needs the database and shows the error page (expected).

## Deployment safeguards (added for going live)

Not on the specification's list, but they protect the production setup in
`docs/DEPLOY.md`:

- **First admin from the browser.** `tests/db/setup.test.ts`, on its own empty
  database: `/admin/setup` stays closed without a setup token of 32+ characters,
  rejects a wrong token, lets exactly one of two simultaneous attempts create an
  admin (who must still enroll two-factor authentication), and then closes for
  good. `tests/e2e/privacy.spec.ts`: it is a 404 on a site that has accounts.
- **Runtime role passwords.** `tests/db/logins.test.ts`: the sign-in step of
  `db:migrate` sets a role's password from its connection string as a SCRAM
  verifier that Postgres accepts, leaves a working password alone, follows a
  changed one, and refuses a connection string for another role or a short
  password.
- **Client IP for rate limits.** `tests/unit/security.test.ts`:
  `CF-Connecting-IP` counts only when the connection came from a Cloudflare range.
- **Pre-launch mode.** `tests/unit/indexing.test.ts`: `X-Robots-Tag: noindex` on
  every page and no sitemap in robots.txt until `SITE_INDEXING=on`.
- **Backups.** Checked by hand: `scripts/backup.sh` against the development
  database, decrypted with the age key and restored into an empty database.
  Incident, audit-log and migration-journal counts matched, all 23 triggers and
  23 row-level security policies came back, and the audit log still refused
  deletes. The GitHub Actions run and the upload to R2 could not be tried from
  the build environment.
