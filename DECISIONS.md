# Decisions

Choices made where the specification was silent, left room, or where building
it surfaced a trade-off. Each says what was decided and why. Items marked
**Ask** need a decision from the project before launch.

## Platform

1. **Next.js 16.4 (App Router, Turbopack)** — the current stable release. Request-time
   APIs are async (`params`, `searchParams`), and pages without them are statically
   generated with ISR.
2. **TypeScript 5.9, not 7.** TypeScript 7 (the native compiler) has no JavaScript API
   yet, which Next.js uses for its build-time type check.
3. **Drizzle over Prisma.** The spec allowed either. Drizzle keeps the schema in plain
   TypeScript next to hand-written SQL, generates migrations without a running database,
   and lets the public view be declared once and reused for queries, types and the data
   dictionary.
4. **Self-hosted fonts.** Instrument Sans and Noto Naskh Arabic are bundled from npm
   (`@fontsource`, with `next/font/local` loading the Latin file). No request goes to
   Google: fewer third parties see readers' IP addresses, and builds need no network.
   (The typefaces changed twice in the redesigns; see items 47 and 62.)

## Authentication

5. **A small built-in auth module instead of Supabase Auth or Auth.js.** The spec named
   either. Auth.js has since been folded into Better Auth, and neither option gives
   mandatory TOTP for credentials sign-in without custom code. The module is about 300
   lines: scrypt password hashing, RFC 6238 TOTP (tested against the RFC vectors),
   TOTP secrets encrypted with AES-256-GCM, replay protection, lockout after 5 failures,
   database sessions (only a SHA-256 of the token is stored) with an absolute 12-hour
   expiry, `HttpOnly`/`Secure`/`SameSite=Lax` cookies. Enrollment is forced at first
   sign-in, and a half-signed-in session reaches nothing but the code page.
6. **Passwords at first sign-in are temporary** and must be changed; admins never see
   a password again after creating it.

## Data model

7. **Working copy and published snapshot.** Editors change `record.incidents`; the public
   reads `record.published_incidents` through views. A live record therefore stays
   unchanged while a correction is drafted and reviewed, which the spec's "any change in
   legal status sends the record back through drafting and review" requires.
8. **Two runtime database roles.** `record_app` (admin) and `record_public` (public site).
   The public role can read only the `record_public` views, so editor notes, drafts, V0
   records and submitter data are out of reach by privilege, not by query discipline.
   Enum columns are exposed as text in the views so the public role needs no access to
   the internal schema at all.
9. **Two-person rule details.** The reviewer must not be the author (`created_by`, always
   the acting user, never a client value) and must not have edited the revision under
   review. If a reviewer fixes something themselves, a third editor approves. This is the
   strict reading of "a second editor who is not the author". (While the project has a
   single editor, item 86 applies instead.)
10. **Publish preconditions enforced in SQL** (`record.publish_blockers()`): at least one
    source; verification V1–V3; a legal status; the legal status backed by a dated legal
    event with a source ("Every status change is a dated Legal Event with a source");
    at least one bias indicator (inclusion criterion 2); names only once a person is
    charged; date on or after 2020-01-01 unless tagged `backfill`.
11. **Optional fields added** (no required field changed): `property_damage` and
    `agencies_involved` (the Incident page's key-facts table lists both, the data model
    did not); `map_lat`/`map_lng` (the jittered map position, stored once as the spec
    asks); `state_code` in the snapshot; `statement_type` (official / accused's counsel /
    community, to group statements as the Incident page describes). Case `stage` is free
    text.
12. **Record ids** are `US-YYYY-NNNN`, numbered per year of the incident date and never
    reused; changing the date later does not change the id. Old slugs redirect.
13. **Public change log** = one entry per publication (first entry always "Published."),
    each with a one-line note and the names of the fields that changed. Internal edits
    between publications are in the private change log (who, when, field, old, new,
    reason).
14. **Excluded records** are a workflow status with a required reason, kept internally.
15. **Unpublishing** takes one senior editor and is immediate (a victim's 48-hour removal
    request should not wait for two people); putting a record back requires review again.

## Intake

16. **Submissions land in the Leads inbox**, not directly as V0 drafts. Triage ("New
    incident") creates the V0 draft, pre-filled and linked. This matches workflow step 1
    and keeps spam and duplicates out of the records table. **Ask** if you prefer every
    submission to create a draft immediately.
17. **Upload limits: 5 files, 3.5 MB in total**, because Vercel caps request bodies at
    4.5 MB. Images (JPEG, PNG, WebP, GIF) are type-checked from their bytes, auto-rotated
    and re-encoded, which removes EXIF/GPS/XMP. PDFs are stored as sent and flagged in the
    admin area ("check for metadata before sharing"). Larger evidence would need direct
    browser-to-bucket uploads (Phase 2).
18. **Rate limits live in Postgres**, keyed by an HMAC of the IP address, so they work
    across serverless instances and never store an IP.
19. **Turnstile** uses Cloudflare's documented test keys in `.env.example`; tests disable it
    (`TURNSTILE_DISABLED=true`, refused when `APP_ENV=production`).
20. **Retention clock.** "12 months after the incident is resolved": a submission is resolved
    when its lead is triaged as duplicate or out of scope, its correction ticket closes, or
    the linked record reaches a final legal status (sentenced, acquitted, dismissed,
    suspect deceased, not prosecuted) or is excluded.

## Public site

21. **One URL per view.** Explore redirects loose or repeated parameters to one canonical
    query string (fixed key order, values in taxonomy order, defaults omitted). Stability
    contract, published on /methodology: no `v` means V2+V3, no `sort` means newest first.
22. **Filters are a plain GET form**, so Explore works without JavaScript. On small screens
    the rail is a bottom-sheet dialog; without JavaScript it shows inline.
23. **Search**: Postgres full-text (English) over title, summary, city, state and case names,
    plus trigram word similarity ≥ 0.5 for typos. Highlighting is done in the page with the
    same tolerance. Searches are not logged.
24. **Map**: superseded by item 53. (Phase 1 used MapLibre points on an OpenFreeMap basemap.)
25. **Home page** includes the four stat tiles, the state map, records per month and by type
    (item 55), and the latest verified incidents. The FBI/CAIR comparison figures are left
    for Phase 2: the comparison sentence links to Methodology, and **no external figures
    were invented**.
26. **"Today"** (stat tiles, as-of dates, release versions) is the US Eastern calendar date,
    and so is the date shown for a timestamp ("Updated Oct. 26, 2026", change logs).
27. **Badges** are status-colored text on the page or surface color, never on a tinted fill:
    the spec's light `--status-reported` on a 10% tint measures 4.30:1, below AA, while on
    the page and the surface it passes. Each badge also carries text and, for verification,
    a shape (solid, half, ring). See item 49 for their form.
28. **Demo records** are visible only where the database sets `record.allow_demo = on`
    (local and test databases). A production database never sets it, so even an accidental
    seed would not show.
29. **No favicon** until the project has its final name and mark.

## Jobs and hosting

30. **Nightly releases are stored in Postgres** (`record.dataset_releases`) and served at
    `/data/downloads/record-vYYYY.MM.DD.csv|json`: no separate file store to run, and the
    release is built from the same public view as the site.
31. **Scheduling without paid plans.** Vercel's free plan allows only daily cron jobs, so
    `vercel.json` has one nightly job (`/api/jobs/nightly`: release, retention, archive pass).
    Each new source is archived immediately after the save (`after()`), so archiving normally
    finishes within a minute. For a 5-minute retry, `.github/workflows/scheduled-jobs.yml` is
    included but **off until enabled** with a repository variable: it is free on public
    repositories (this one is public) but would exceed the free Actions minutes on a private
    one. On Vercel Pro the schedule can live in `vercel.json` instead.
32. **Archived links reach live pages without a new review**: `record.refresh_archived_urls()`
    only fills in the archived copy of a source that was already reviewed.
33. **Content Security Policy** allows inline scripts because statically generated pages
    cannot carry per-request nonces; everything else is restricted to the site, the map
    host and Turnstile, with `frame-ancestors 'none'`.
34. **Sentry is not included** in Phase 1, to avoid adding a third-party service without
    approval. Errors go to the platform logs; the code never logs submitter data.

## Deployment

35. **Supabase Free for the database, not Neon or Cloudflare D1.** Supabase keeps a small
    compute running all the time, so the public site never waits for a database to wake and
    there is no compute-hours cap to run out of mid-month (Neon's free plan stops at 100
    compute-hours a month, which steady crawler traffic alone can use up). Its one catch, a
    pause after 7 days without database activity, cannot happen while the nightly release job
    writes every night. D1 (SQLite) has no roles, row-level security or PL/pgSQL, so the
    two-person rule and the public/private split would have to move from the database into
    application code.
36. **Cloudflare R2 for evidence files and backups.** 10 GB free against Supabase Storage's 1 GB,
    no egress fees, and the evidence sits in a different account from the database. The
    Cloudflare account is needed anyway for the domain, DNS and Turnstile. The S3 driver works
    with either.
37. **Domain from Cloudflare Registrar, `.org`.** At-cost pricing with renewals at the same price
    and WHOIS privacy by default. `.us` is cheaper but forbids WHOIS privacy, which would
    publish the registrant's name and address on a project that may be targeted.
38. **Cloudflare proxied in front of Vercel**, as the specification asks (Vercel advises against
    reverse proxies, but supports them). Because Vercel overwrites `X-Forwarded-For`, the
    visitor's address arrives in `CF-Connecting-IP`; the app believes that header only when the
    connecting address is in Cloudflare's published ranges, so requests sent straight to the
    `.vercel.app` origin cannot pick their own rate-limit bucket.
39. **Pre-launch mode by default.** Until `SITE_INDEXING=on`, every response carries
    `X-Robots-Tag: noindex` and robots.txt leaves out the sitemap: a deployed site with a
    placeholder name and an unreviewed About page should not be indexed. Turning it on is the
    last launch step.
40. **First admin from the browser.** `/admin/setup` creates the first account while no account
    exists and `ADMIN_SETUP_TOKEN` (32+ characters) is set, under an advisory lock so two people
    cannot both succeed; it then forces two-factor enrollment. The terminal command remains.
41. **Runtime role passwords come from their connection strings.** `npm run db:migrate` checks
    that `DATABASE_URL` and `PUBLIC_DATABASE_URL` can sign in and, if not, sets those passwords
    as SCRAM verifiers (so statement logs never see them). It refuses a connection string for any
    other role, so a misconfigured URL can never change, say, the owner. It also reapplies the
    roles' search path and `extensions` grant, which a restored backup lacks.
42. **Production database connections always use verified TLS.** Without `DATABASE_CA_CERT` (or a
    publicly trusted certificate) the deploy fails instead of falling back to plain text.
43. **Previews are skipped by default** (`vercel.json` ignore step). A preview build runs
    migrations against the Preview database, and Vercel's import screen gives Preview the
    production values. `ENABLE_PREVIEW_DEPLOYMENTS=true` turns them on once Preview points at a
    separate database.
44. **Daily backups with GitHub Actions**: `pg_dump` of the app's schemas, encrypted with `age` to
    a public key (the private key stays offline, so neither GitHub nor Cloudflare can read the
    backups), uploaded to R2 with a 35-day lifecycle rule. Supabase's free plan expects you to keep
    your own copies. Restore was tested locally: row counts, the migration journal, triggers and
    policies all came back.
45. **Role addresses follow the domain** (`editors@` and so on at the host of
    `NEXT_PUBLIC_SITE_URL`); Cloudflare Email Routing forwards them for free.
46. **Node.js 22** is pinned in `package.json` (`engines`), the version the tests ran on.

## Design (redesign, October 27, 2026)

The first build followed Section 5 literally and looked like a template. At the project's
request the look was redone; the colors, tone rules and components of Section 5 stand.

47. **Typefaces replace Source Serif 4 and Inter** (the project's call; replaced again by item 62). Newsreader, drawn for
    news reading, sets headlines and reading text; its optical-size axis gives the finer
    display cut at headline sizes. Libre Franklin, a revival of the American newspaper gothic,
    sets the interface, labels and tables. IBM Plex Mono sets record ids, dates and other
    reference data, so they read like docket entries. All three are under the SIL Open Font
    License. Four pairings were compared on the same home-page mock-up before choosing. To keep
    Lighthouse above 90 on mobile, Newsreader is trimmed to the weights the site uses
    (400–600: 90 KB instead of 132 KB), the home headline's italic comes from a 14 KB cut that
    is preloaded, the full italic loads only where running text uses it, and record pages set
    quotations upright (`src/fonts/README.md`).
48. **Type scale extended** (reading size changed by item 62) beyond 14–40 px with fluid display steps (up to 60, 88 and 112 px)
    for page titles, the home headline and headline numbers. Reading text is the serif at
    19 px / 1.6, which reads like the specified 17 px because Newsreader's x-height is
    smaller than a UI sans.
49. **Badges** (shape changed by item 65) are a mark and a word (verification: solid, half or ring; severity: a square)
    or a square-cornered stamp (legal status, demo), instead of rounded pills. They are still
    text, never color alone, and each keeps its tooltip and link to the method.
50. **Layout as a register** (replaced by items 64–65): ruled lists with the reference data in the margin instead of card
    grids, numbered sections with ink rules, contents rails on long pages, square corners, and
    an ink band for the footer and tooltips (new `--band-*` tokens, contrast-tested in both
    themes like every other pair).
51. **The home page's year strip was removed** (October 27, 2026): one line per record, taller
    for severity, was hard to read. Item 55 replaces it.
52. **Date ranges in newsroom style**: "Aug. 1–2, 2026", "Aug. 30 – Sept. 2, 2026".

## Data presentation (October 27, 2026)

Modeled on how established trackers present this kind of data (SPLC's Hate Map, ADL's
H.E.A.T. Map): a state map, filters for type and date above it, a click-through into each
state, a table beside every chart, and downloads.

53. **State map** (`src/components/charts/StateMap.tsx`): a choropleth of records per state on
    the Albers USA projection, Alaska and Hawaii inset, from US Census Bureau boundaries via
    us-atlas (`scripts/build-geo.mjs`). Five classes on the Section 5 `--chart-seq` ramp, on a
    rough log scale with round bounds (1–3, 4–9, 10–39…) so a few large states do not wash out
    the rest; zero is drawn empty. Selecting a state zooms the map into it (an animated
    viewBox, off with reduced motion): county lines for orientation, and a circle per city,
    sized by area. Territories, outside the projection, are listed under the map. Totals, not
    per-capita rates: no reliable Muslim population figures exist by state (open question
    below). The map is an SVG drawn on the server, so it works without JavaScript, prints,
    and needs no tile service; shapes are SVG sprites in `public/geo/<content hash>/`,
    referenced with `<use>`, so pages carry 51 references instead of the path data and the
    files cache for good. MapLibre and OpenFreeMap were removed.
54. **Explore** puts the two filters people reach for first in one row above the map and the
    list: date presets (all dates, this year, last 12 months, last 30 days — the same ranges as
    the home tiles) with a custom range, and incident-type toggles that show how many records
    each would give. The rest stay in the rail. The map's state and city are ordinary filters
    (`state`, `city`), so a zoomed view has a URL, a CSV and a printout like any other. Every
    filter form is keyed by the filters, so it never shows values a link has since changed.
55. **Charts** are drawn on the server in plain HTML and SVG (bars with values printed at
    their ends, monthly columns with round ticks), with a tooltip on hover and focus, a table
    or list as the accessible version, and a link from every mark to Explore with the same
    count (tested). Built by hand rather than with Observable Plot (the specification's
    suggestion): no client-side chart code, and they print and theme like the rest of the
    page. A record counts in every month its dates touch, as Explore's date filter selects it,
    and under each of its types; both are stated under the charts. Big numbers are set in the
    interface sans with proportional figures.
56. **Print and download**: "Print or save as PDF" opens `/incidents/print`, the current filters
    as a report (the map, totals by state and by type, and every matching record up to 2,000,
    with a source line). It prints in the light theme's colors whatever the screen shows.
    Downloads: the matching records (CSV, as before) and totals by state (CSV).

## Morning news scan (October 27, 2026)

57. **What it does** (`src/server/jobs/news/`): each morning it reads new articles from Google
    News searches (also limited to Reuters and AP, and on Bing News when turned on: item 88),
    GDELT's news index (direct article links) and CAIR's press releases (extra feeds by
    setting), skipping any already seen, already a lead or already a record's source, and the
    same story under another address. Claude reads each article (its text, or the headline
    when the page cannot be read) against the inclusion criteria — the published text, word for
    word, from `src/lib/inclusion.ts` — and returns a structured reading: relevance,
    confidence, reason, and the date, place, types, target, legal status and a neutral summary
    as stated. Relevant or unclear articles become leads; clearly irrelevant ones are kept with
    the reason in the scan log, for editors to check its judgment.
58. **It never publishes** (except as item 84 allows, when turned on). It only adds leads (source "news monitor" or "organization feed");
    an editor triages each, a draft is written and reviewed, and publishing takes two people
    (one while the project has a single editor, item 86), as the database enforces. The
    reading pre-fills triage (state, type, date, city) and is
    copied into the draft's private notes, marked unverified. The methodology page says an AI
    model screens articles. Lead creation is in the audit log, with no human actor.
59. **Model and cost**: Claude Opus 5.5 by default (`NEWS_SCAN_MODEL` to change), at low effort,
    with the instructions cached across the run and a structured-output format so every reply
    parses; refusals fall back server-side to another model. About $0.02 an article; see
    `docs/DEPLOY.md`, step 8.5. Claude Haiku 5.5 is about a twentieth of the cost. Without an
    API key the scan still runs, with a keyword rule. At most 40 leads a day by default.
    The Batch API would halve the cost, but results can take hours; not used, so leads are
    in the inbox the same morning.
60. **Runs** as a 5-minute job from Vercel's daily cron, plus a follow-up pass from the GitHub
    workflow. Articles are claimed with `FOR UPDATE SKIP LOCKED`, so overlapping passes never
    read one twice; each article gets three tries over separate passes, then is marked failed.
    A pass that reaches no source at all answers 502, so the run shows as failed. Article pages
    are fetched only from public web addresses, each redirect checked, since feed items are
    third-party content. Articles are private (row-level security like every internal table);
    skipped and failed ones are deleted after a year by the retention job.
61. **Untested against the live sources from the build environment**, whose network blocks
    them: the feed formats are tested with samples, and the first live mornings should be
    checked in the scan log (`docs/DEPLOY.md`, step 8.5).

## Design, second pass (October 27, 2026)

At the project's request — cleaner, a modern look, icons that respond on hover, and glass
for parts of the page — the look was redone again and then reviewed in three rounds, each
by one design critic per page working from screenshots (desktop and phone, light and dark);
the findings that held up were applied after each round. Section 5's colors, tone rules
and components stand.

62. **One typeface, Instrument Sans** (SIL Open Font License), for headlines, reading text,
    the interface and tables, replacing Newsreader, Libre Franklin and IBM Plex Mono. A
    modern grotesque that is plain at 12 px in a table and still has character at headline
    sizes; Inter and Geist were rendered beside it and read as default app type. One
    variable file (30 KB, weights 400–700) serves the whole site, preloaded with a
    metric-matched fallback so nothing reflows; the italic loads only where a page uses it.
    Record ids and code use the reader's system monospace, so no second file is fetched.
    Reading text is 17.5 px / 1.65 (`src/fonts/README.md`).
63. **Icons from Lucide** (`lucide-react`, ISC license), rendered on the server as inline SVG,
    so they add no JavaScript. They mark navigation, section heads, actions and stat tiles,
    sit in tinted chips that lift and nudge on hover or focus (unless the reader asks for
    reduced motion), and never stand alone as a label.
64. **Glass for what floats above the page**: the header bar and menu sheet, the Explore
    toolbar and results bar, tooltips, side notes and the panels of the home page. A
    translucent fill with backdrop blur, a lit rim and a soft shadow, over a faint wash of
    the accent colors so there is something to frost. Running text, forms and tables sit
    on solid surfaces. The glass colors are tokens, and the contrast tests composite them
    over the backdrops they sit on in both themes. Printing drops the effect.
65. **Shapes**: rounded corners (8–26 px), pill badges and buttons, and cards with a shadow
    that lifts on hover, instead of square stamps and ink rules. Whole cards and table rows
    open their record; badges inside keep their own tooltips and links.
66. **Map ramp re-stepped**: the five classes keep Section 5's end points (`--accent`, and its
    dark-theme pair) with evenly spaced steps between, checked with a palette validator in
    both themes so neighboring classes stay apart for common color-vision deficiencies and
    the lightest class stays visible against an empty state.

67. **One type scale, in tokens**: 12, 13, 14, 16, 17.5 (reading), 18, 22 and 28 px, plus fluid
    sizes for page titles, section titles and headline figures (`--step-h1`, `--step-h2`,
    `--step-figure`). Components use only these; half-pixel sizes were removed after two
    critics found fifteen sizes on one page.
68. **Records table in two columns** (date and place; the incident with its status on a line
    under the title) at every width: the content column is never wider than about 850 px, too
    narrow for status columns of their own. Sorting by severity is in the sort control.
69. **A short list reads as a sentence**: under the Explore map, three rows or fewer, or rows
    of equal value, are written out ("One record each in California, Illinois, Tennessee and
    Texas.") instead of bars of equal length. The list sits under the map at every width.
70. **Downloads say what they hold**: "Verified records (CSV)" and "Verified totals by state
    (CSV)" cover verified records (V2 and V3), the site's counts, and "All records (CSV)" adds
    single-source (V1) reports; a note beside each gives its count and levels. The file names
    say the same (`record-verified-…`, `record-all-…`, `record-results-…` for a filtered view,
    and `…-totals-by-state-…` for the state totals).
71. **The report form keeps everything on any error**: it is sent by script rather than by
    the form's own action, so React does not reset it, and the link, email and length rules
    run in the browser too. A pasted `www.` address is accepted as a link. Without JavaScript
    the spam check cannot run, so the form says to email the editors instead. (Accepting
    posts without the check would open a path around it for bots; not done.)
72. **The form says it is not a police report**, on the form and on the confirmation, with
    where to report a crime (local police, the FBI at tips.fbi.gov).
73. **Status explained once**: on a record page the status panel prints each rule in words,
    so its badges carry no tooltip; in lists the badges keep theirs. The legal status and
    "Alleged" form one group with a gavel, so a reader never takes the verification next to
    it for a verdict. Before any charge the record says "No charges known", not "Unknown".

### Third critique round

74. **The legal lifecycle is drawn in stages**: investigation, charges and court, the outcome
    (one of five), and "Sentenced" only after a conviction or plea agreement. The earlier
    diagram ran every outcome into "Sentenced", which implied that acquittals and dismissals
    end in a sentence. Source precedence is a numbered ranking, not a chain of arrows.
75. **Contents on phones**: a pill under the header names the section being read; its list
    opens at that section, over a clear layer that takes a tap outside (so the tap presses
    nothing underneath), and closes on a choice, on Escape or when focus leaves it. After a
    jump to an anchor, the section holding it stays current until the reader scrolls on.
    Without JavaScript the list is a plain disclosure in the page and does not stick.
76. **A record on paper** is one full-width column with a first line naming the site and the
    record; buttons, the breadcrumb and the sidebar are left out. On a record page the
    status badges are plain text (the rule and its link are printed beside them), and only
    the contents card sticks, so it stays reachable on short screens.
77. **Report drafts survive leaving the page, in memory only**: an unsent report is kept in
    the tab's memory while the reader follows a link (the privacy policy, say) and comes
    back; it is never written to storage or cookies, closing or reloading the tab forgets it
    (the browser asks first), and sending clears it. Choosing files again adds to the list.
    Without JavaScript the form says at the top that the spam check needs it and offers the
    editors' email instead of a Send button that cannot work.
78. **Explore's results bar stays one line**: it names the search first and shortens long
    lists ("3 types · 4 states · dates"), with the full line in a tooltip; its measured height
    sets where the table's column heads stick. The filter sheet makes the page behind it inert
    while open and is a side drawer from 48rem. On phones each row puts the date and place
    above the title.
79. **Map labels never overlap**: each label tries eight positions and, for the largest
    cities, a short leader line; the largest and the selected city are always named, the rest
    are dropped rather than stacked. Labels stay 13 px on phones, where a zoomed state gets a
    frame of its own shape (the printable report keeps the usual frame). When zoomed, the
    neighboring states' tooltips count without the state filter, so they no longer say 0.
80. **The data dictionary is shorter**: a value's meaning is shown only when it says more than
    its code; JSON fields list their keys (and the coded keys their values); a jump-to-field
    index; cards up to tablet width.
81. **Header**: the phone menu is a disclosure that works without JavaScript (the theme switch
    appears once the page has loaded, since it needs script); the inline links start at 56rem;
    "Report an incident" is not marked current on the correction form. With reduced
    transparency or forced colors, the header bar and all glass are solid.
82. **One 404 page, rendered on the server**: unmatched addresses fall through to the root
    not-found page, which wraps the public layout, so it is prerendered and works without
    JavaScript (the earlier catch-all route rendered it only in the browser). A missing
    record still goes through `notFound()` in a dynamic page, which Next.js 16 renders in the
    browser; the status is 404 either way.
83. **Domain: antimuslimincidents.org**, registered at Cloudflare (October 2026) at the
    registry's price, with the owner's details withheld from public WHOIS. It matches the
    site's subtitle and reads one way only. The site takes its address from
    `NEXT_PUBLIC_SITE_URL`, and the role addresses (editors@, corrections@, privacy@, legal@)
    follow from it, so no code names the domain.

## Publishing from news reports (December 22, 2026)

84. **The news scan may publish likely incidents itself, off by default** (`NEWS_AUTOPUBLISH=on`;
    `docs/DEPLOY.md`, step 8.5.4). The owner decided this on December 22, 2026, after being told the
    risks, so that incidents reach the site without waiting for an editor; it overrides item 58 for
    those records only. The safeguards, all on by default:
    - **Only Claude's readings**, never the keyword rule, and only of a news article whose page was
      read: a new incident (never a case update) at high confidence, with the date, state, type,
      target, an anti-Muslim element and the severity stated, and any legal step dated.
    - **No duplicates**: nothing in the same state and city within a week, checked again under a lock
      so two passes cannot publish one incident twice. **At most `NEWS_AUTOPUBLISH_MAX_PER_DAY`**
      (default 10) in any 24 hours, counted from the publications themselves.
    - **No names**: the public title and summary come from fields the model writes to be published,
      not from the editors' summary; they are checked against every person the article names (the
      headline and address must name no one either), must say "allegedly" about anyone accused, and
      the record has no names, statements or cases. Every sentence cites the article as source [1].
    - **Labelled and kept apart**: the record is single-source (V1), so it stays out of the verified
      counts, the default Explore view and the "verified" downloads; it says "From news reports; not
      yet reviewed by an editor." on its page, in lists and in the print report, and is flagged in
      the data (`auto_published`); its page is noindex and left out of the sitemap. Its first
      change-log entry reads "Published automatically from a news report; not yet reviewed by an
      editor."
    - **One narrow path in the database**: `record.autopublish_incident()` publishes without a review
      only for the news scan's own account (inactive, no password, unchangeable, not listed under
      Users) and only a first publication of a draft that account wrote and no person edited. The
      snapshot's approved review may be empty only on such a record, which must be V1 (check
      constraints); every rule for records people publish is unchanged. The lead is created,
      marked as a new incident and linked both ways, and the audit log records the creation and
      the publication under the news scan's account.
    - **Editors stay in charge**: confirming a record takes the usual path, an editor edits and a
      second editor approves, which replaces the labelled snapshot; unpublishing and excluding work
      as for any record. An "approve as is" shortcut was left out: it would let one person confirm
      machine-written text alone, where every other reviewed record has two people behind it.
      (While the project has a single editor, item 86 lets that editor confirm such a record after
      editing it; the record then says it was reviewed and published by one editor.)
85. **Single-source reports show by default** (owner's choice, December 22, 2026, so the record
    is not empty while editors verify): lists, the map, charts and exports include V1 by default,
    each record labelled, and visitors can switch V1 off. The home page's headline numbers stay
    verified-only (V2 and V3) and say so. A URL without `v` now means V1, V2 and V3; the change
    was made before any record was published, so no cited address changed meaning
    (`DEFAULT_EXPLORE_LEVELS` in `src/db/enums.ts`).

## One editor, for now (December 22, 2026)

86. **One-editor mode: while the project has a single editor, that editor may review and
    publish their own work.** Every record a person publishes needed a second editor's
    approval, and the owner was the only editor, so nothing could be published except the news
    scan's labelled records. The owner decided on December 22, 2026: "Allow it to be just me for now.
    We can add ambassadors later who can approve these things. Since I'm the only one now it's
    fine." It overrides item 9, and the two-person sentences of items 58 and 84, only while it
    lasts.
    - **When it applies** (`record.sole_editor()`, `drizzle/0007_single_editor_rules.sql`): exactly
      one active account, the news scan's aside, has a role that may review (editor, senior
      editor or admin), and that role may also publish (senior editor or admin). Contributors and
      deactivated accounts do not count.
    - **How it ends**: by itself, the moment a second such account is active, even an editor who
      cannot publish (two-person review is then possible), with no setting to switch. Every rule of
      item 9 then applies unchanged: the author and anyone who edited a revision cannot approve it.
      An approval the only editor gave their own work can no longer be published; withdrawing the
      record and submitting it again puts it before the second editor. If the project is ever back
      to one senior editor or admin, the mode starts again by itself.
    - **What the only editor may do**: approve or return a record they wrote, or a revision they
      edited (a record the news scan published included, once they have edited it), and publish it.
      Nothing else changes: the checklist, the publish preconditions, publishing by a senior editor
      or admin, and the news scan's own path (`record.autopublish_incident()`, item 84).
    - **Marked by the database, never the app**: every review the only editor gives with no
      second person behind it is marked `single_editor_review`: their own work, and also a
      revision the news scan wrote that no other person edited (an editor can approve one
      unedited by unpublishing it and submitting it again, a path the two-person rule allows with
      any number of editors). The published snapshot takes the mark from its review and the
      publish trigger checks the two agree; the public view (last column) and every download
      carry it; the record page says "Reviewed and published by one editor." beside the
      verification; the audit log entries for the review and the publication say so. An approval
      marked this way publishes only while its reviewer is still the only editor, and only by
      them. A record keeps the mark until a later revision is approved by a second editor and
      published.
    - **Public wording** that says two people review every record (home, methodology, report
      form, about) was left to the rewrite of those pages under way, so it holds in both states.
87. **Planned, not built: reviewers who sign up and vote.** The owner described the next step on
    December 22, 2026: "We will then have a system where people sign up to review these inputs
    and vote to pass it or not. It needs two votes of yes minimum to pass. If it gets 3 Nos then
    it gets put aside but not deleted. I still wanna store it as "weak" or not highly
    "reliable"". That is:
    - people sign up as reviewers, and each votes to pass a record or not;
    - at least two yes votes pass it;
    - three no votes set it aside: it is kept, never deleted, and stored as weak, of low
      reliability.

    Nothing of it exists yet; it needs answers first (also under Open questions):
    - **Who may sign up, and how reviewers are vetted**: identity, conflicts of interest, training
      in the standards, two-factor sign-in, and how a reviewer is removed.
    - **Whether set-aside records are public**: labelled as weak (as single-source reports are), or
      kept internal; and whether "weak" is a verification level, a flag or a workflow status.
    - **Whether votes apply to leads, to drafted records, or both**: before an editor drafts a
      record, or in place of (or before) an editor's review of one.
    - **How editors and votes interact**: whether two yes votes publish by themselves or let an
      editor publish; what wins when a record has two yes and three no votes; whether a change to
      the record voids its votes, as it voids an approval now; whether an editor can overrule a
      set-aside; and whether a signed-up reviewer ends one-editor mode (item 86).

## News sources (December 22, 2026)

88. **Searches that give the article's own address, read first; Bing News built but off.** Two
    production passes found 71 articles, all through Google News, and could publish none: a
    Google News link is a redirect through Google that the scan cannot follow, so Claude saw only
    headlines, and nothing is published from a headline (item 84). GDELT, the only search giving
    the article's address, failed both times from Vercel (HTTP 429, then a timeout).
    - **GDELT** may take 30 s a request (other sources 12 s) and is asked again after a timeout as
      well as after a 429, after 6, 12 and 20 s, but only while a whole further try would end
      within 90 s of its first request, so the feed stage leaves at least three minutes of a
      270-second pass for reading.
    - **Reuters and the Associated Press** (owner's request, December 22, 2026), with no paid API:
      a second GDELT query with the same terms limited to reuters.com and apnews.com (not limited
      to US outlets, so Reuters counts however GDELT files it), asked 6 s after the first, since
      GDELT allows one request every 5 seconds, within the same 90 s; and the eight Google News
      searches again with `site:reuters.com OR site:apnews.com`, so their reports are not crowded
      out of a busy day's results. A Reuters or AP page that refuses automated reading leaves its
      item headline-only, like any other.
    - **Read order**: waiting articles with their own address (GDELT, organization feeds, and Bing
      when on) are read before Google News links, oldest first within each, so a busy morning's
      time and daily lead limit go first to the articles that could be published. Google News
      headlines still become leads, later.
    - **Bing News RSS** (`bing.com/news/search?q=…&format=rss&setlang=en-US&cc=US`) is built but
      **off** (owner's decision, December 22, 2026), pending a legal review of Bing's terms for its
      feeds (see the open questions): only `NEWS_SCAN_BING=on` turns it on, and otherwise no
      request goes to Bing. It runs the same eight searches as Google News, free, with no account.
      Each item links to Bing's click-through page, whose `url` parameter holds the article's
      address; the scan decodes it from the link and never asks Bing for an article, leaves out an
      item whose address is not a public web address or leads back to Bing, and leaves out items
      older than 36 hours (GDELT's window), since the search address carries no date. Bing items
      are treated like GDELT's: "news monitor" leads, kept over a Google News redirect for the same
      story, read at the publisher, and eligible for publishing under item 84.
    - A reply that is not a feed, or Bing items whose links hold no article address, count as that
      source failing (in the job's `feedErrors` and in Vercel's logs), so a change on a source's
      side shows on the first morning it happens. As with the other sources (item 61), GDELT and
      Bing could not be reached from the build environment; their formats are tested with samples.
89. **A refused API key stops the pass, and leads it sent on unread are read again** (December
    22, 2026). With an invalid key in production, every model call failed with HTTP 401, which the
    scan took for a fault of each article: 77 articles went to the inbox as leads whose only note
    was the error, with no reading, and would never have been read. Now a 401 (key), 403
    (permission) or 404 (unknown model) means the setup is wrong, not the article: the pass starts
    no more model calls, puts back each article it had taken, unread and without using up a try,
    makes no lead, and the job answers 502 with `ok: false` and `aiError` (the API's own words, for
    example "authentication_error: Invalid bearer token"), also in Vercel's logs; the job's route
    (`src/app/api/jobs/news-scan/route.ts`) answers 502 whenever the scan reports `ok: false`.
    Every pass with a model first puts back the articles sent on unread that way (no reading, and
    a note starting "401" or "403" or naming authentication_error or permission_error), if no
    editor has triaged their lead, and those given up on for that reason. Once read, the lead an
    article already has gets the reading, whatever it says, or is published from it through the
    usual checks (item 84), instead of a second lead; it does not count against the daily lead
    limit again, which now counts leads by when they were made. A lead an editor has triaged is
    left as it is.

## Read and vote in the leads inbox (December 22, 2026)

90. **A lead the scan has read is voted on, not filled in.** The owner's rule, December 22, 2026:
    "simply put, everything must be filled in, and the reviewers job at most is to read through it
    and vote on it". Before, such a lead opened on a triage form (decision, record id, state, type,
    reason) whose decision defaulted to "New incident" whatever Claude had judged.
    - **What the page shows** (`src/app/admin/(app)/leads/[id]/page.tsx`,
      `src/server/admin/lead-proposal.ts`): Claude's suggestion and the complete record built from
      the reading, as the public page will show it; what that page does not show (verification,
      location precision, map position, county, editor notes); what was filled in automatically,
      and from where; and what was left empty. The record is built by `buildAutoRecord()`, the
      function the scan publishes its own records with, so both read the same.
    - **Gaps are filled, not asked for.** An undated incident takes the article's date, and an
      undated legal step the article's date, each said on the page; no severity, the least the
      incident type involves (homicide 5; mass-casualty attack 4; assault and plot 3; vandalism,
      arson and desecration 2; the rest 1); no target, Other; a mosque or Islamic center as the
      target, the "target selection" indicator; no text written for publishing (readings older than
      item 84), or text naming someone the article names, a title and summary written from the
      fields, naming no one, each sentence citing the article. The map position and county come
      from the project's own records of the same city (the commonest position among those placed at
      the city, and the commonest county); with none, the record is mapped by state. Still not
      filled automatically: the state when the article gives none and the incident type (no record
      can be made), and an anti-Muslim element when the target is not a mosque (it cannot be
      approved); the page says so and suggests Reject.
    - **Three proposals.** A new record. Or the article added, as a further source, to the record it
      reports on: another report of a recorded incident (same city and type within three days, or
      nearly the same wording in the same state within a week; a record that cites the article
      already is a duplicate and nothing changes), or, for what the scan read as a case update, the
      best-matching record; with the dated legal step and any hate-crime charge the article reports,
      and independently reported (V2) once two outlets report it, as the owner decided for the
      scan's own additions. Or closing it, with the scan's reason.
    - **Two votes, Approve and Reject.** While the project has one editor (item 86), Approve saves
      the record, submits it, records the review with every checklist item confirmed (the page lists
      them and says the vote confirms them) and publishes it, in one step; it then says "Reviewed
      and published by one editor." With two or more editors it stops at the review queue. An
      article added to a live record is published as an update, with a change-log note such as
      "Added a report from …"; one added to a record not yet public goes into its working copy. A
      refused step stops there, and the record page says where and why. Reject closes the lead as
      out of scope with the editor's one-line note, or else the scan's reason. A vote applies only
      to what was read: the page carries a fingerprint of the proposal, and the vote is refused if
      it has changed since (a record nearby added or edited, the reading changed).
    - **Corrections**: "Edit before approving" saves the record as a draft, or adds the article to
      the record's working copy, and opens it in the editor without submitting anything; "Add the
      article to US-… instead" and "Make it a new record" correct a wrong match. The triage form
      remains only for leads with no reading (public submissions, the keyword rule, readings that
      failed), with plain-language help for each decision and the closest record filled in.
    - **This is the "approve as is" path item 84 left out**, allowed by the owner while one-editor
      mode lasts: one person confirms machine-built text, having read it whole. The database rules
      are unchanged: the editor who votes is the record's author, and the two-person rule applies
      again by itself once a second editor exists.
    - **Leads the scan closed by itself** (out of scope, triaged by the news scan's account, with a
      reason starting "Closed automatically by the news scan: ") are listed only under "Closed
      automatically", with their reason, and not under "Out of scope" or "All".

## Open questions (**Ask**)

- Organizational home, media lawyer, and the contents of About (team, board, funding).
- Final project name; then the favicon in `src/lib/site.ts`. (The domain is settled: item 83.)
- Whether submissions should create drafts directly (item 16).
- A US Muslim population source for per-capita rates (Phase 2 choropleth).
- Whether records the news scan publishes should stay single-source (V1), outside the verified
  counts and the default views, until an editor reviews them (item 84, the current rule), or count
  as V2 at once. Making them V2 needs a migration (the database allows only V1) and would put
  records no editor has read into the counts the site calls verified.
- The reviewer voting system (item 87): who may sign up and how reviewers are vetted; whether
  set-aside records are public; whether votes apply to leads or to drafted records; how editors
  and votes interact.
- Bing's terms for its news RSS, before `NEWS_SCAN_BING` is turned on (item 88): its feeds have
  carried a copyright notice allowing the results only to be shown in an RSS reader for personal,
  non-commercial use (not checked from the build environment, which cannot reach Bing). The scan
  would use them only to find articles, which it reads and cites at the publisher; Bing's pages
  and snippets are never published. Whether that is within the notice, and the same question for
  Google News's feeds, is for the media lawyer.
