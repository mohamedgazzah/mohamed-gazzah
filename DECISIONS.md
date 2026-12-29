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
29. **No favicon** until the project has its final name and mark. (Superseded by item 91.)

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
    `NEXT_PUBLIC_SITE_URL`); Cloudflare Email Routing forwarded them for free until December 29, 2026, when they became one free Zoho Mail mailbox (`editors@`, with the others as aliases) so the editors can send mail too.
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
      counts (until two independent outlets report it: item 93), the default Explore view and the
      "verified" downloads; it says "From news reports; not
      yet reviewed by an editor." on its page, in lists and in the print report, and is flagged in
      the data (`auto_published`); its page is noindex and left out of the sitemap. Its first
      change-log entry reads "Published automatically from a news report; not yet reviewed by an
      editor."
    - **One narrow path in the database**: `record.autopublish_incident()` publishes without a review
      only for the news scan's own account (inactive, no password, unchangeable, not listed under
      Users) and only a first publication of a draft that account wrote and no person edited. The
      snapshot's approved review may be empty only on such a record, which must be V1 (check
      constraints; V2 too, with two independent outlets, since item 93); every rule for records
      people publish is unchanged. The lead is created,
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
    - **Updated the same day:** the home page's headline sentence now counts every published record
      too and says how many are verified (V2 or V3), because a verified-only count read "No verified
      incidents" while single-source records were published (the owner asked why).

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

## The owner's redesign (December 22, 2026)

90. **The public site follows the owner's design exactly** ("The Record website redesign":
    artboards for every page at 1280 and 390 pixels). The owner's instruction: the changes are
    "precise, measured out, symmetric and simple", and later changes keep that style.
    - **One token set** (`src/styles/tokens.css`), reused by every page: white pages, one deep
      green (#265944) for text links, buttons and the home page's band, a soft green tint for the
      footer, hairline rules, and DM Sans (variable, with the optical-size axis; weights 400 and
      500) on one type scale. A 1200-pixel frame with 40-pixel margins (20 on phones) and a
      12-column grid with 32-pixel gutters. Text links are underlined; buttons are 46-pixel pills.
      The previous palette, Instrument Sans, the glass panels and the icon set are gone from the
      public pages; admin pages keep their layout and inherit the tokens.
    - **Contrast before the drawing where they disagree**: form field borders are #829A90 (3:1 on
      white, as WCAG asks of the marks that show a control; the drawing's #8AA398 is 2.7:1) and
      the focus ring is #62997D, 3:1 on white and on the tint. The dark theme is derived from the
      same tokens with the same contrast checks (`tests/unit/design-tokens.test.ts`).
    - **A map drawn in diamonds**: the United States as 1,840 diamonds on a staggered grid, each
      assigned to the state its centre falls in (`scripts/build-diamonds.mjs` writes
      `src/geo/us-diamonds.json`; D.C. takes the one diamond nearest it). States are shaded in five
      steps, none the dimmest and up to four classes on a rough log scale (`src/lib/diamonds.ts`).
      Territories are listed beside the map. A state's diamonds open its records; the list beside
      the map is the way in for keyboards and screen readers. Zoomed into a state, Explore keeps
      the drawn state map with its cities (`StateMap`).
    - **Explore**: one row of filters (search, when, where, type) that applies a choice at once,
      "More filters" in a sheet for the rest, and views as tabs: List, Map and Trends from the
      design, plus Summary and Chart, the research views the design does not show. Export, Columns,
      Cite this view and Copy link sit in one line of text controls above the results. Pages are
      numbered ("Next page") rather than "Show more", so a page can be cited.
    - **Record pages**: the title, how it is verified, the summary, a five-step case progress
      (reported, arrest, charged, in court, outcome, from the legal events), sources, then the
      legal timeline, statements, change log, citation and related records; the facts sit beside
      them with what the verification level means.
    - **Dates** are written in the newsroom style without periods ("Dec 18, 2026", "Sept 3"),
      everywhere the site writes a date.
    - **Copy is true before it is the drawing's**: where the drawn text said something the site
      does not do (every record checked by a second editor; the whole report encrypted;
      single-source reports shown only on request), the layout is kept and the words follow the
      method. Each case has a comment in the page's source.
91. **The tab icon is the "R." monogram** (owner's choice, December 22, 2026, the "Your green"
    row of the logo sheet): a DM Sans R in #265944 and the wordmark's diamond in #6BA688, its
    full stop, on a #CADDD2 rounded square. The R is an outline taken from the font
    (`scripts/build-icon.py`), since tab icons do not load web fonts; `scripts/build-icon.mjs`
    renders `favicon.ico` (16, 32 and 48 px) and `apple-icon.png` (180 px, square, which iOS
    rounds). The wordmark itself is drawn from DM Sans at weight 400 (its R matches that weight
    exactly); the icon's R is weight 500, which holds up better at 16 px.

## Read and vote in the leads inbox (December 22, 2026)

92. **A lead the scan has read is voted on, not filled in.** The owner's rule, December 22, 2026:
    "simply put, everything must be filled in, and the reviewers job at most is to read through it
    and vote on it". Before, such a lead opened on a triage form (decision, record id, state, type,
    reason) whose decision defaulted to "New incident" whatever Claude had judged.
    - **What the page shows** (`src/app/admin/(app)/leads/[id]/page.tsx`,
      `src/server/admin/lead-proposal.ts`): Claude's suggestion and the complete record built from
      the reading, as the public page will show it; what that page does not show (verification,
      location precision, map position, county, editor notes); what was filled in automatically,
      and from where; what was left empty or left out, and why; and, one click away, every field of
      the scan's reading (item 94) and its comparison with records already here. The record is built
      by `buildAutoRecord()`, the function the scan publishes its own records with, so both read
      the same.
    - **Gaps are filled, not asked for.** An undated incident takes the article's date (since
      item 110, the date of its earliest legal step the article dates, if that is earlier), and an
      undated legal step the date of its step in the reading, else the article's date, each said on
      the page; no severity, the least the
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
    - **Everything the reading holds goes in** (item 94): the end date, the attributes of the person
      targeted, deaths and injuries, property damage, who did it and how many, the agencies, every
      dated legal step (one without a date, or dated before the incident, is left out and said),
      and the statements of officials, of organizations, and of the defense once someone is
      charged; a private person's statement is left out, as the methodology names a private person
      only with their consent or a court record. The people the article names as charged are named
      only once the record's status is charged or later, as the methodology allows, and the page
      asks the editor to check it. An official finding of bias is the "official finding" indicator;
      what authorities say otherwise ("not a hate crime", "under review"), which no field of the
      record holds yet, and a county the article names without its code, go into the editor notes.
      The article is filed as what it is (a news report, an organization's release, a Bluesky
      post), with its byline, and, for a wire story another outlet carries, the news agency.
    - **Three proposals.** A new record. Or the article added, as a further source, to the record it
      reports on: the one the scan's comparison named (`leads.matched_incident_id`, item 95), with
      the model's reason and why it was not added by itself, cited on the summary's sentences the
      model found it reports; else another report of a recorded incident (same city and type
      within three days, or nearly the same wording in the same state within a week, unless the
      scan's comparison read that record against the article and judged it another incident; a
      record that cites the article already is a duplicate and nothing changes), or, for what the
      scan read as a case update, the best-matching record. It brings the dated legal steps, the
      hate-crime charge, an official finding of bias, the agencies, the statements and the people
      charged that the record lacks, and the facts it leaves unstated (nothing it states is
      changed); and the record is independently reported (V2) once two independent news outlets
      report it, counted as the scan counts them for its own additions (item 93: one per registered
      domain, a wire story once), so there is one rule. Or closing it, with the scan's reason: a
      reading judged not relevant, a roundup, or an incident outside the United States, as the scan
      closes them (item 95).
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
    - **Leads the scan closed by itself** (out of scope, or a duplicate of a record already here that
      it could add nothing to; triaged by the news scan's account, with a reason starting "Closed
      automatically by the news scan: ", `isAutoClosedLead()`) are listed only under "Closed
      automatically", with their reason, and not under "Out of scope", "Duplicate" or "All". A lead
      whose article the scan added to a record by itself says so on its page.

## More coverage for each incident (December 22, 2026)

93. **Further reports of an incident are added to it; two independent outlets make it V2; Bluesky;
    a backfill of 90 days.** The owner's decisions of December 22, 2026: "the more sources a single
    event has the better", so the scan attaches more coverage of an incident already on the site
    (the widely reported attack on a mosque in Washington, for example); once two or more
    independent outlets are attached to a record published from news, it moves from V1 to V2 by
    itself (chosen over waiting for an editor); a one-time scan of the past 90 days, with Claude
    reading each article at about $0.02 (roughly $20–40 accepted); and, for official statements by
    organizations and public figures, Bluesky only, which is free. It overrides item 84 and the
    open question on V2 for these records, and item 58 for added sources.
    - **Matching** (`src/server/jobs/news/coverage.ts`): an article whose reading lands in the same
      state, the same city (or a record without one) and within a week of a record (the
      possible-duplicate search of item 84) is compared with those records by a second model call
      (`compareWithRecords()` in `assess.ts`, fixed prompt, low effort): the record's public title,
      numbered summary sentences, date, place, type and target. Only a clear match counts: the same
      event (place, date, target and kind of act), at high confidence to be added by itself; a
      medium-confidence match only names the record on an update lead; low or "none" leaves the
      article as before. A wrong match would put an unrelated article on a public record, so the
      prompt says to answer "none" unless sure.
    - **Records the scan published and no person has touched** (edited, reviewed or published): the
      article becomes source n+1, after the existing ones, which keep their numbers, so every
      sentence's citation stays valid. Its number is added to the summary sentences the model says
      the article also reports (the words do not change; the summary check must still pass). It is
      added only when the article was read in full (or is a Bluesky post, whose whole text the API
      gives), reports the incident itself (a case update, such as an arrest, goes to an editor, since
      it would change the legal status), names no one in its headline, outlet or address (checked as
      for publishing, item 84), and the record has fewer than 20 sources. The source is complete:
      the outlet as the page names it (`og:site_name`), the article's headline, address and date
      (`article:published_time`), and, for a wire story another outlet carries, the agency as its
      claim attribution.
    - **One narrow path in the database** (`record.autopublish_update()`, migration 0009): the news
      scan's account may republish its own record without a review only while the live version is
      the one it published (`auto_published`), no person has ever edited, reviewed or published it,
      and the only changes are new sources appended after the existing ones, source markers in the
      summary (its words unchanged) and the verification level: title, date, place, types, target,
      severity, legal status and events, and every published source must stay as they are. Sources
      may be news reports, advocacy releases or social-media posts; still no names, statements or
      cases. The snapshot stays labelled "From news reports; not yet reviewed by an editor."; the
      public change log gets an "updated" entry ("Updated automatically: a further news report was
      added as a source; … now independently reported (V2). Not yet reviewed by an editor."), and the
      audit log `incident.source_added` and `incident.auto_updated`. Nothing changes for records
      people publish.
    - **Records a person has reviewed or edited** are never changed by the scan: the article becomes
      an update lead for the editors with the record named (`leads.matched_incident_id`, item 95).
      So does a report the scan could not add to its own record for a reason an editor can deal
      with (an unsure match, a case update, a name in the headline). One it could not add because
      only its headline could be read (a Google News link, a paywall) or the record already has 20
      sources is closed as a duplicate of that record instead: there is nothing in it to add.
    - **Independent outlets** (`src/lib/news-sources.ts`, mirrored by `record.source_publisher()`
      and `record.independent_outlets()` in migration 0008): a source's publisher is the registered
      domain of its address (washingtonpost.com for www.washingtonpost.com, bbc.co.uk for
      news.bbc.co.uk), except a wire story carried by another outlet, which counts as the agency's:
      the scan recognizes an Associated Press, Reuters or AFP story by its dateline ("(AP) —"), its
      credit line ("Copyright 2026 The Associated Press") or its byline, and records the agency as the
      source's claim attribution, shown on the record. Only news sources count; advocacy releases and
      social-media posts are sources but not outlets. With two or more, the record becomes V2 (never
      back to V1), and enters the verified counts, still labelled. The check on
      `published_incidents` now allows an auto-published snapshot to be V1, or V2 only when
      `record.independent_outlets(sources) >= 2` (`published_auto_news_levels`, replacing
      `published_auto_single_source`); the function checks it too. A syndicated copy the scan cannot
      recognize (no dateline, credit or byline) counts as its own outlet: a known limit.
    - **Bluesky** (`src/server/jobs/news/bluesky.ts`): the public posts of the accounts in
      `NEWS_SCAN_BLUESKY_ACCOUNTS` (comma-separated handles or DIDs; empty by default, so nothing is
      asked until it is set), read from Bluesky's public AppView without signing in
      (`public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed`, `filter=posts_no_replies`, 100 posts
      a page, the cursor for more). Only posts the keyword rule matches are kept, so most are never
      sent to the model. A post linking to an article gives the article, read at its publisher like a
      GDELT link (a link to an advocacy group's own site is a release, never published by itself); a
      post with no link is a statement, read from its own text: it can be added to a matching record
      as a social-media source, or become a lead, but never creates or publishes a record. Built from
      Bluesky's API reference; the build environment cannot reach Bluesky, so it is tested with
      stand-ins, and the first morning with accounts set should be checked in the scan log.
    - **Backfill** (`src/server/jobs/news/backfill.ts`, `/api/jobs/news-backfill`,
      `npm run news:backfill`, or the workflow's `news-backfill`): one run over the last 90 days (at
      most; GDELT's article lists cover about three months), in chunks that each answer within about
      85 s, since Cloudflare cuts a proxied request at 100 s and the `.vercel.app` address redirects
      through it. The run is kept in `record.news_backfills` with a cursor, so each call carries on
      where the last stopped, and a lease stops two chunks working at once. It collects the Bluesky
      accounts' posts over the range (up to ten pages of 100 each, carrying on in the next chunk if
      time runs out), then one UTC day at a time from the newest: GDELT with explicit start and end
      times (250 articles at most; a day that fills it is asked again in two halves) and the Google
      News searches with `after:`/`before:` dates (whole days, about 100 results a search); a day
      GDELT could not answer is asked once more before reading. Then it reads its own articles with
      the morning scan's steps, those with their own address first. It runs once: a call after it is
      done only reports it, and `?restart=1` starts another, which takes over the articles the old
      one had not read. It needs the model. Its cost cap is `NEWS_BACKFILL_MAX_ARTICLES` (default 1,500
      articles read; any left are kept unread in the scan log), and it may publish at most
      `NEWS_BACKFILL_MAX_PUBLISH` records (default 200) in all; its articles, leads and publications
      do not count toward the morning scan's daily limits, and the morning scan never reads them.
    - **Every call through Cloudflare answers within 100 seconds.** The workflow's calls reach the
      site through Cloudflare, which gives up on a request it has not answered within 100 s
      (HTTP 524); the follow-up passes of the morning scan asked for five minutes and failed so.
      A pass called with `?budget=85` now answers within 85 s with all its work done
      (`ScanOptions.budgetMs`): an article is started only if it can end in time, its page gets
      10 s, its reading is cut to leave 20 s for the comparison and the comparison to end by the
      answer, each without the SDK's own retry (an article that times out goes back to wait and
      is read by the next pass, three tries in all), and GDELT's queries end 15 s before. The
      workflow calls it again, up to 30 times, while `remaining` is above 0. Backfill chunks cut
      their articles' work the same way, and archiving answers by a deadline (50 s alone, the
      nightly job's 55 s in all), leaving sources it has no time for, untried, to the next run.
      Vercel's own 10:10 pass, called by its cron, is unchanged (up to five minutes).
94. **Every field filled in from the article** (the owner, December 22, 2026: "simply put,
    everything must be filled in, and the reviewers job at most is to read through it and vote on
    it"). The reading now asks for every field of a record an article can state, besides those of
    item 57: the end date, the county as named, the attributes of the person targeted, deaths and
    injuries, property damage, who did it and how many, the people charged (only once charged, as
    written; private, and never on a record the scan publishes), the agencies investigating or
    prosecuting, what authorities say about a bias motive (hate crime, not a hate crime, under
    review, no statement), every dated legal step, and up to three statements (quotes of 25 words
    at most). Leads and sources carry the outlet and date the article's page gives. The schema
    stays within the structured-output limits of Claude 5.5 models (13 nullable properties of the
    16 allowed, none optional; tested), but the API also limits a schema's compiled size, which
    could not be tried from the build environment. A request format the API refuses stops the
    pass like a refused key rather than sending every article on unread.
    - **Updated December 23, 2026:** the API did refuse it, once the investigating agency,
      official finding and known-incident fields were added ("The compiled grammar is too large"),
      and refused the compact reading meant for that case as well, so no article could be read.
      A schema the API will not compile is now asked for as plain JSON instead: the schema is
      stated in the (cached) system prompt, the answer is parsed and checked against it here, and
      an answer that does not fit is sent back once with what is wrong (`parseWith` in
      `src/server/jobs/news/assess.ts`). The whole reading is kept, so nothing is left for editors
      that the article gives, and every structured request (comparisons, combined text) falls back
      the same way. The compact reading is gone. Fields no article can
    give are left to editors: coordinates and the county code (the project has no gazetteer of
    places), tags, related records and court cases.
95. **The scan closes readings it judges not relevant, and names the record an update concerns.**
    The owner, December 22, 2026, on leads such as a prostitution charge in Beaver Dam or an
    incident in Serbia: "i don't want to waste space and time by having silly things like this! or
    things that are unrelated to the U.S". It overrides items 57 and 58 for these readings.
    - **Closed without an editor**: every reading judged not relevant, whatever its confidence (the
      prompt now says so, and asks for a low-confidence new incident or case update instead when an
      article may report one), every roundup or digest of headlines (`roundup`, whose incidents are
      read from their own articles), and every incident outside the United States (no state, and
      the model says it happened abroad, `outside_us`, so a US article that names no state stays
      open). A clearly irrelevant article (medium or high confidence) stays in the scan log as before,
      never a lead; the rest, which would have reached the inbox, become leads closed as out of scope,
      triaged by the news scan's account, with the reason "Closed automatically by the news scan: "
      followed by why and the model's own reason, kept and never deleted, out of the inbox's default
      view. Their articles show as "Closed automatically" in the scan log.
    - **Cleanup**: every pass closes, the same way, open leads the scan made (untriaged, no record)
      whose reading matches, readings stored before the scan asked about roundups and the US being
      read by their reason ("outside the United States"). The 63 such leads closed by hand in
      production on December 22 used the same marker, so they are left as they are; leads an editor
      has triaged are never touched. The first pass after this change does the work; later passes
      find nothing.
    - **What the leads inbox reads** (item 92): a closed lead is `status = 'out_of_scope'`, `triaged_by =
      record.news_scan_actor()` and `triage_reason LIKE 'Closed automatically by the news scan:%'`
      (`AUTO_CLOSED_REASON_PREFIX`, `isAutoClosedLead()` in `src/lib/news-assessment.ts`); a
      report closed as a duplicate of a record (item 93) has `status = 'duplicate'` with
      `incident_id` set, the same actor and the same prefix. An update
      lead names the record it concerns in `leads.matched_incident_id` (a suggestion; `incident_id`
      is set only at triage), and its article's reading holds the comparison in `assessment.match`
      (the record, confidence, reason, the sentences it supports, whether it adds information, and
      why it was not added by itself) and the page's details in `assessment.article`.

## Who runs it (December 22, 2026)

96. **The editors are anonymous, and anyone may apply to become one** (owner's decision): the About
    page says the editors who keep the record are anonymous, that anyone can apply to become an
    editor and review records before they are published, and that every application is reviewed.
    The application process is not built yet ("don't do it yet"), and the page says applications
    are not open. The About page has no funding section.

## Investigating agency and official finding (December 22, 2026)

97. **Every record names the investigating agency and the official bias finding, each change dated
    on its legal timeline** (the owner approved, December 22, 2026: "Add two fields to every record:
    Investigating agency (e.g. Plano Police Department, FBI) and Official bias finding (authorities
    say hate crime / say not a hate crime / reviewing / no statement), each change dated in the
    record's timeline, shown on the page and included in every export."). National counts come from
    separate tallies; nothing public records, incident by incident, how the official status changes
    (Plano and Gambrills need it). Both are optional, so every existing record stays valid; no rule
    was loosened and no publish blocker added.
    - **Data** (migrations 0010–0011). Three legal event types, `finding_under_review`,
      `finding_hate_crime` and `finding_not_hate_crime`, each dated and citing a source like every
      legal step (they establish no legal status), and an optional `agency` on every legal event
      (1–200 characters). Neither field is stored by itself: the finding is that of the latest event
      stating one (by date; on one date in the order of the event types, as the timeline shows
      them), and a hate-crime charge (`hate_crime_charge_filed`) counts as a finding of a hate crime,
      since prosecutors who charge one say it was. With none it is "no statement", unless the bias
      indicators include "official finding" or the record says a hate-crime charge was filed without
      a dated event (records published before findings were dated): then a hate-crime finding
      without a date, so the facts never disagree. On one date, the event types' order decides (under
      review, hate crime, not a hate crime, then a hate-crime charge), as the timeline shows them, so a
      charge filed the day authorities said it was not a hate crime is the finding. The investigating
      agencies are those the record lists (`agencies_involved`, relabelled "Investigating agency";
      the column keeps its name, as download columns stay stable, and the data dictionary says it
      includes the agencies the legal events name), then each other agency an event names, once.
      The public view derives `official_finding`, `official_finding_date` (its two new
      last columns) and `agencies_involved` this way, and every event in `legal_events` carries
      `agency`; `src/lib/official-finding.ts` and `record.latest_finding()` read the same, and the
      tests keep the three in step.
    - **What a finding is** (/methodology#findings): hate crime (authorities said it was a hate crime
      or bias-motivated, or charged a hate crime), not a hate crime (said it was not, or found no
      evidence it was), under review (looking into whether it was), no statement. Investigating it "as
      a hate crime", "as a possible hate crime" or "as bias-motivated" is under review, not a finding
      of a hate crime: authorities investigating a possibility have not found it (decided December 22,
      2026; the reading's instructions say so). An authority is
      the police and sheriffs, prosecutors (district attorneys, state attorneys general, U.S.
      Attorneys), the FBI and the Justice Department, and state civil-rights agencies
      (`FINDING_AUTHORITIES`); what victims, advocates or anyone else say is not a finding. A finding
      is reported as stated, not judged, and a record's inclusion still rests on its own bias
      indicators.
    - **Filled in by the scan.** Each legal step of a reading now carries the agency that took it,
      and the prompt asks for every dated statement of authorities as a finding step. A record the
      scan publishes carries the agencies (none naming a person) and each dated finding, citing the
      article, with the "official finding" indicator in step; the gate holds back a finding without
      a date, steps that disagree with the reading's finding, and an agency whose name names a
      person. A lead's draft dates a finding the article does not date by the day it was published,
      and says so; added to a record, a finding becomes an event only where it changes what the
      record says.
    - **Later reports.** When a later news report of a record the scan published, and no person has
      touched, dates an official finding, and that is all it adds, the scan adds the finding with the
      report. `record.autopublish_update()` allows exactly that: events of the three types only, dated
      between the incident and today, citing a news report added in the same update, with the
      standard words and no case; every published event unchanged; the agencies the record lists
      unchanged; the bias indicators changed only by adding "official finding" for a finding of a hate
      crime, and then agreeing with it, so the scan never reverses an official finding of bias by
      itself. The change log says "…, with the official bias finding it reports (hate crime)." An
      undated finding, one with another legal step or a hate-crime charge, a reversal, or one from a
      release or a post becomes an update lead, as does every report of a record a person has
      reviewed: the lead proposes the dated finding with its agency for the vote, never a silent
      change.
    - **Shown.** The facts box has "Investigating agency" (each agency with its source marker) and
      "Official bias finding" (the finding with its source marker, then the agency and date, or "Date
      not recorded"), in place of "Agencies"; the legal timeline names each event's agency. Explore
      filters by `finding=`, counts by it (`by=finding`), and the Columns chooser, the key columns and
      every download carry both columns. The record editor shows the finding, read-only, lists the
      finding events among the event types and takes an agency on each event, for corrections.
    - The methodology version stays 1.0: the site has not launched, and every change so far is part
      of the launch version.

## One incident, one lead (December 22, 2026)

98. **Reports of one incident share one lead, which cites them all; Google News headlines are read
    at their publisher; every reading is given the incidents already known.** The owner, December
    22, 2026, on the lead "Congressional Black Caucus honors two Black men killed while protecting
    muslim worshippers - AFRO News", which said "No record could be built: The article does not say
    where in the United States it happened": "if the agent actually read through it, it would see
    that this was talking about the terrorist attack against the islamic society of milwaukee […]
    this would be a link which could be cited for one major incident […] as opposed to many
    different sources that are disconnected", and "the more sources a single event has the better".
    It extends items 92–95 (`src/server/jobs/news/resolve.ts`, `groups.ts`,
    `src/server/admin/lead-group.ts`).
    - **A Google News item is looked up in GDELT** before it is read, since its link is a redirect
      the scan cannot follow and it never calls Google's internal endpoints: one DOC API query in
      artlist mode for the headline as an exact phrase (without the outlet Google News adds; the
      longest run of plain words, at most ten), three days either side of its date, sent in turn
      with the scan's other GDELT requests (one every 6 seconds; GDELT asks for one every 5). A
      result is taken only when its title matches closely (shared words 0.85 or more, a trailing
      site name ignored) and it is from the outlet Google News named (its domain, else the page's
      own site name; a news agency only at its own domain). That page is read in full, and the lead
      and record cite the publisher's address; the reading keeps the Google link
      (`article.found_via`) and whether the page was read (`article.from_page`). In an 85-second
      pass a lookup is sent only while its page, a reading and a comparison could still follow
      (about three a pass); an item whose turn would come too late waits for the next pass, its try
      not counted. Not verifiable from the build environment, which cannot reach GDELT: how GDELT
      tokenizes a quoted phrase with punctuation, and the words it answers a refused query with
      (the lookup then reads the headline, as before).
    - **Each reading is given the incidents already known**, after the article (the cached
      instructions stay the same for every article): up to eight, each with its id, title, place,
      date, status and a one-line summary. Records on the site dated within a year before the
      article and open leads made in the last 120 days, at most four of each, chosen by the
      trigram word similarity (pg_trgm, 0.25 or more) of the article's headline and text to their
      titles, headlines and summaries, plus up to two of the most serious recent ones (a death, or
      severity 4 or 5, within 60 days). The reading's `known_incident` gives the id of the one the
      article reports, follow-ups included ("" for none: a string, within the structured-output
      limits). An open lead's id is `LEAD-` and the first eight hexadecimal digits of its id.
    - **One lead per incident.** A lead the scan made that no one has triaged is an open incident;
      its reports are the articles linked to it (`news_candidates.lead_id`, status `lead`), ranked:
      relevant, with a state, read in full, dated, typed, by confidence, then by what it states.
      The comparison of item 93 (one call, at most one an article) now also lists the open leads in
      the same state (and city) within a week and the one the reading named. A clear match (not low
      confidence) adds the article to that lead instead of making a new one: the lead's headline
      and link become its best report's, and it counts once against the daily lead limit. A report
      of a record already on the site is added to it, or names it, as in item 93. No schema change:
      the grouping is in `lead_id`, `leads.matched_incident_id` and the reading's JSON
      (`match.lead_id` and `match.against`, `possible_groups`, `known`, `group_check`).
    - **The record cites every report.** The lead page lists them (outlet, headline and link, date,
      read in full or headline only, found through Google News). The record put to the vote is built
      from the best-informed report (item 92), and every other is added to it as a further source by
      the step that adds an article to a record (item 93), with what it adds: its legal steps from
      the incident on (a step older than the record's latest does not move its legal status back),
      each with the agency that took it; every agency it names, listed or on a step; each official
      finding that changes what the record says, dated, a finding it does not date dated the day it
      was published (item 97); its statements and the facts the first leaves unstated. They are
      added in the order they were published (on one day, those read only from their headline
      first), so the timeline follows the story and a report read in full has the last word on its
      day. Adding the lead to a record adds them all the same way, each with the record's own window
      for steps, as when one is added alone. A report read only from its headline is cited by
      outlet, headline, link and date, the editor notes say it was not read in full, and it does not
      count toward V2: for a lead's reports, V2 takes two independent news outlets read in full (a
      single article an editor adds to a record counts as before). The publishing gate of item 84 is
      unchanged, but a lead with other reports, or near another open lead, is not published by
      itself: it goes to the editors.
    - **Regrouping at the start of each pass** (with the model): open leads the scan made, and leads
      it closed as out of scope whose reading names no state (not roundups), are compared once with
      the known incidents they may report (in their state, or, with no state, by wording). A clear
      match makes the two leads one (the better-informed keeps the articles; the other is closed as
      a duplicate by the scan, "Closed automatically by the news scan: Another report of the
      incident of lead …"), or names the record it reports (an open lead's `matched_incident_id`; a
      closed one is reopened for the vote, or, when only its headline was read, of a record the scan
      published, and it adds nothing, not even an official finding, closed as that record's
      duplicate). The reading keeps what it was compared with (`group_check`), so a lead is compared
      again only with an incident new since; leads an editor has triaged are never touched. At most
      40 leads looked at and 8 comparisons (in 60 seconds) in the morning's pass, 12 and 2 in an
      85-second pass, started only while the pass's first articles could still start. Leads already
      in production are not changed by hand: the passes regroup them.
    - **Cost** (docs/DEPLOY.md, step 8.5.10): GDELT is free; the list of known incidents adds about
      500 tokens, about $0.002 a reading; a comparison is about $0.01; a Google News item read in
      full at its publisher about $0.005–0.01 more than its headline. About $0.02 an article, up to
      about $0.03.

## Combining two records of one incident (December 22, 2026)

99. **Two published records of one incident are combined into one, in one vote, by a senior editor,
    and nothing is lost** (the owner, December 22, 2026: "combine the two coachella records";
    US-2026-0002, from an advocacy group's roundup, and US-2026-0003, from a local news report, both
    described the threat against a mosque in the Coachella Valley; "the more sources a single event
    has the better"). The senior-editor role already included merging records.
    - **Who.** Only a senior editor or an admin; in one-editor mode, the only editor, who is one
      (`record.sole_editor()`). The database checks it itself: `record.combine_incidents()`
      (migration 0013) refuses anyone else, and only it can set `combined_into`, which a trigger
      guards whatever the app's own role does. A combined record can no longer change (a check: it
      stays unpublished).
    - **Found, not searched for.** A published record's admin page lists possible duplicates
      (`findDuplicates()`: within three days, and the same city, similar text, within 25 km, or in
      the same state with one giving no city and some similar text, as for the Coachella pair), and
      the leads inbox lists such pairs of published records in one state at the top, the 20 most
      recent, saying when there are more (`openDuplicatePairs()`).
    - **Which is kept.** The one published first, else the lower number; the page offers "Keep the
      other instead".
    - **The combined record** is the kept record's next revision, built by fixed rules
      (`mergeRecords()`, `src/server/admin/combine-proposal.ts`): every source of both, the kept
      record's keeping their numbers and the other's added after them, so every citation stays
      valid (archived copies carried over); the earlier date, unless the other's is only a month or
      year that contains it; the more precise place, taken whole; every incident type, target
      attribute, bias indicator, agency, tag, court case and related record of both; the higher
      severity, deaths and injuries; property damage and a hate-crime charge yes over no over
      unknown; the perpetrator the other gives when one says unknown; names only once the combined
      legal status is charged or later; the furthest legal status, with every dated legal step of
      both. A step both give (the same type, dated within three days, by the same agency or one
      naming none) is listed once, as the report naming the agency gives it, else the earlier one;
      each agency's official findings stay, so the official bias finding (item 97) is that of the
      latest, and the "official finding" indicator follows it as in the leads inbox, unless the kept
      record's editor had set it otherwise. Verification is the higher of the two, or V2 when two
      independent news outlets now report it (`independentOutlets()`). Statements of both, once;
      the editor notes of both, then "Combined from US-… on <date>…".
    - **The text.** Claude (the news scan's model and client) rewrites the title and summary from
      both records, under the rules for public text: only the records' facts, every sentence citing
      its sources, a title of at most 110 characters, no one named by name or title, no capitalised
      word the records do not use, "allegedly" while someone is accused, and a finding said only as
      the combined record states it. If Claude is not set up, fails, or writes anything that does
      not pass, the kept record's title and both records' own sentences are used (the other's
      markers renumbered, four sentences at most), and the page says so.
    - **The vote** (`/admin/incidents/<kept>/combine/<other>`): both records, the combined record as
      it will read, and every field side by side, the changes marked. **Approve** saves the combined
      revision, submits, approves (in one-editor mode the vote is the review, with the checklist) and
      publishes it with the note "Combined with US-…, which described the same incident.", then
      retires the other. With a second editor, Approve sends the combined revision to the review
      queue, and once they approve it, Approve again publishes it and retires the other (or only
      retires the other, if someone published it meanwhile). Approve applies only to what
      the page showed. **Not the same incident** (an optional note) records the pair, which is not
      proposed again.
    - **The database's rule for retiring** (`record.combine_incidents()`): both records published,
      different, and both real or both demonstration; the kept record's live version must already
      cite every source of the other's live version (addresses compared without scheme, "www.",
      fragment or trailing slash), so no record is retired while a source of it would be lost. It
      then unpublishes the other as `record.unpublish_incident()` does, points it at the kept record,
      and records the publication ("Combined into US-…, which describes the same incident.") and an
      `incident.combined` audit entry. Every step is in the audit log: `incident.combine_approved`,
      the save, submission, review and publication, `incident.combined`, and
      `incident.duplicate_dismissed`.
    - **Safe to repeat.** A combination that stopped halfway carries on from where it stopped: a
      saved combined revision is submitted, approved and published; a published one only retires
      the other; a finished pair does nothing.
    - **Public.** The retired record's address, with or without its slug, and its citation files
      redirect permanently (308) to the kept record, whose page says "US-… was combined into this
      record on <date>, because both described the same incident." and lists it under "Combined
      from"; its change log shows the update. Every export carries `combined_ids`, the public view's
      new last column, and the public role reads only `record_public.combined_records` (the retired
      id, the kept id and the date). The methodology's corrections section says how records are
      combined. A retired record is never matched to a lead or a news report: the kept one is.
    - **Not undone from the app.** Undoing a combination is a change by the schema owner (clear
      `combined_into`; the record can then be edited and published again, and the kept record's
      added sources removed by an editor).
100. **A published record is read again from its sources and the coverage since, and written again
     whole, for an editor to read and vote on** (the owner's rule of item 94: "simply put,
     everything must be filled in, and the reviewers job at most is to read through it and vote on
     it"; US-2026-0006, known from one press release, was unpublished with the note "Needs to be
     updated"). An update lead (items 93 and 98) only adds an article as a source, cites it on the
     sentences it reports, and adds its legal steps, agencies and verification; it never rewrites
     the title or summary. A prepared update does.
     - **Which records, and who.** Any record published at least once, live or unpublished; not one
       combined into another (item 99), not an excluded one, and not a demonstration record unless
       the database allows them (never in production). Any editor prepares one from the record's
       page ("Prepare an update", with up to five article addresses to read as well), or the job
       does, as the news scan's account: `GET /api/jobs/prepare-update?id=…&urls=…` (README,
       docs/DEPLOY.md). One at a time for a record: asking again finds it; a new one sets aside one
       out of date or discarded. It needs Claude; without it, nothing is prepared and it says so.
     - **In parts.** Each call answers within about 80 seconds, under Cloudflare's 100, and carries on
       from where the last stopped, as the backfill does (item 93): the record's sources read again
       (up to 8,000 characters each, public web addresses only); searches for more coverage; the
       articles found read; each compared with the record; the record written again. What is done is
       kept on the proposal (`record.update_proposals`). The update's page carries it on by itself
       while it is open (or with Continue), and the job answers with where it stands (`next`:
       continue, wait or done), so it can be called until it is ready. From the job, the rewrite, the
       one long call, runs after the answer (within the call's 300 seconds).
     - **More coverage.** Claude proposes up to three searches (else the record's own words are
       used), asked of Google News and GDELT from three days before the incident to now (GDELT keeps
       about three months), with the addresses given read first. None that is already one of the
       record's sources, none twice (a GDELT copy of a Google News story is read at its own
       address), at most 12; a Google News link is read at the publisher's page found through GDELT
       (item 98). Each is read as the scan reads an article and compared with this record alone, and
       only a clear match counts: Claude names this record, with high confidence. Claude then sorts
       the matches: the kind of source; whether it is a copy or reprint of another source (the same
       press release on another site, say), which is cited but does not count as independent
       reporting; and whether it is part of the harassment, such as a post or video by the people
       who confronted or threatened those targeted, or one spreading their claims. Those are listed
       with the reason and never added, and their text is never given to the writer. A report read
       only from its snippet is listed and supplies no fact; one Claude did not sort is left out.
     - **The rewrite.** One call, with the news scan's model and structured call (`parseWith`, as
       for every call of a prepared update, so that a schema the API will not compile is asked for
       as plain JSON and checked here, as in item 94): the record field by field and the full text of every source, numbered, the record's own keeping
       their numbers and the new ones after them, oldest first; none is dropped. The answer is the
       whole record: every field, under the rules for public text of the scan and of a combination
       (item 99): every sentence citing its sources, no one named, claims attributed, "allegedly"
       for the accused, neutral words, the official finding as the authorities state it, nothing
       from the harassment, and no allegation against those targeted repeated. Each legal step is
       dated as the source dates the step, not by the article; the county only as a source names
       it (the record keeps its code while the place is the same; otherwise the editor sets it). It
       also gives what changes and why, each line naming its sources; notes for the editor (where
       sources disagree, what no source says, what was left out and why); and a public change note
       of at most 300 characters. Verification is V2 once two independent news outlets report it,
       copies not counted, and is never lowered; the notes say when a copy kept it at V1.
     - **Checked as every proposal is.** The record's own validation, the public-text checks of a
       combination, the database's publishing preconditions, and the official finding against the
       dated steps. An answer that fails is sent back once with what failed; if the second fails
       too, the update adds the new sources alone, cited as an update lead adds them, rewriting
       nothing, and the page says why.
     - **The vote** (`/admin/incidents/<id>/update`; the record's page and the leads inbox, "Prepared
       updates: N ready", link to it): the record as its public page will show it, every field now
       and as updated with the changes marked, every source with its number, kind, outlet, date and
       whether it was read in full, the copies and the harassment with their reasons, what changed
       and why, the notes, and what Claude's calls cost. **Approve** applies only to what the page
       showed (a fingerprint). It saves the updated record as the editor's next revision ("Updated
       from a prepared update, read and approved"), claiming the proposal in the same transaction,
       then submits it, and with one editor approves it (the vote is the review, with the checklist)
       and publishes it with the public note, as a lead's vote does (`carryThrough()`). An
       unpublished record is published again; the vote says so before the click. With a second
       editor it goes to the review queue, and the record's publish form is filled in with the note.
       **Discard** (an optional note) keeps the proposal; another can be prepared. Nothing in the
       record changes before Approve.
     - **The database's rules** (migration 0015): a proposal starts by its preparer (an editor or the
       news scan's account) from the record's current revision; what it proposes is frozen once
       ready; Approve and Discard are recorded by whoever decides (Approve by an editor or above,
       while the record is still at that revision); when the record's revision moves on, or it is
       combined or excluded, a proposal being prepared or ready goes out of date, and the page offers
       to prepare it again. Decided proposals are kept. The audit log has `update.prepared`,
       `update.approved` and `update.discarded`, besides the save, review and publication.
     - **Public.** Nothing public changes in kind: an approved update is a revision like any other,
       reviewed and published under the same rules, its public note in the change log. The
       methodology and the data dictionary are unchanged.
     - **Updated December 23, 2026** (the first update prepared, of US-2026-0006, which the owner
       had not yet voted on). It said "county added" in its public note, though no county could be
       set: the only county named was in a quote, and the site records counties by code. It also kept
       the target "Mosque or Islamic center", though its source describes residents confronted on a
       community's land. The owner asked for both to be fixed before preparing it again. Now:
       - The county is no longer part of what Claude writes, so it cannot claim one. The record
         keeps its code while the place is the same, and an editor sets it. A county the new
         reports' readings name is passed to the editor in the notes.
       - Claude checks each field of the record against the sources, keeps what they support, and
         corrects what they contradict or do not support, saying so in the changes.
       - The target is what the sources say was targeted. People confronted or threatened at their
         homes, or on a community's residential land, are "Several people" (or "Home" for one
         residence). "Mosque or Islamic center" applies only when a source says such a building or
         its grounds was the target.
       - The public note says only what the update changes.

## Records combined by mistake (December 23, 2026)

101. **Records in different states are never combined, and records combined by mistake can be
     separated again** (the owner, December 23, 2026, after US-2026-0004, an attack on worshippers in
     Urbana, Illinois, and US-2026-0005, a police officer's slur in Dearborn Heights, Michigan, were
     combined into US-2026-0002, the threat against a mosque in Coachella, California: "Just fix it
     and I don't need to approve it"). A published record's admin page had listed them as possible
     duplicates, with a Combine button, because their text was similar and their dates close,
     although each was in another state.
     - **One incident, one place.** A record's possible duplicates are only published records in
       its own state. The combine page says two records in different states cannot be combined,
       and `record.combine_incidents()` (migration 0016) refuses them
       (`combine_requires_one_state`). The leads inbox already paired only records in one state.
     - **Separating.** `separateRecords()` (src/server/admin/separate.ts) undoes combinations that
       were the kept record's last changes. The kept record is saved again as it was before the
       first of them, from the change log: each field changed is put back, and each source, legal
       step or statement added is taken out. It is published with a public note that says which
       records were combined into it by mistake. Each of those records is then pointed at nothing
       again by `record.separate_incidents()` (migration 0016: senior editors and admins only, and
       only for a record combined into that one; an `incident.separated` audit entry). It is
       published again as it was, with a public note, and its own address works again. If the
       kept record changed after a combination in any other way, or a later combination is not
       being undone too, nothing is done and the editor edits it by hand. A run that stopped
       carries on where it stopped when run again.
     - **This time.** In one-editor mode the separation publishes at once, so it needs the only
       editor's account. Claude ran it once on the live site, through a one-off job (removed
       after it ran), as the owner's account at their request. Each reason, review comment and audit
       entry says so. US-2026-0002 is again as it was with the two Coachella records combined
       (revision 2), and US-2026-0004 and US-2026-0005 are separate public records again. The same
       job applied the prepared update of US-2026-0006, which the owner said they had approved on
       its page; the vote had not been recorded. It approved only that proposal, unchanged.

## One incident, many articles (December 23, 2026)

102. **The inbox is sorted into incidents: every open lead the scan made is looked at together,
     and the leads of one incident become one lead with all their articles** (the owner, December
     23, 2026: "we cannot have 5 different articles talking about the same thing assumed to be 5
     different incidents. They must be considered as a single incident with many different
     sources attached to it, which increases its reliability."). On that day the inbox had 100
     open leads. About 40 of them were articles about the shooting at the Milwaukee Islamic Dawah
     Center: reactions by members of Congress and the mayor of New York, the attacker's motive, the
     victims, vigils. Several more were second leads for the vandalism in Plano, the letter and pork
     sent to the Center City Mosque in Philadelphia, and the crescent stolen in Anne Arundel County.
     Item 98 already gave each incident one lead. But the scan reads most Google News items from
     their headline alone, and it compares each article with only a few incidents near it. An
     article joined a lead only when that comparison was medium or high confidence, which a
     headline alone rarely is. The look back joins nothing at all between its articles' leads.
     - **Sorting.** `sortInbox()` (src/server/jobs/news/sort.ts) gives the model, in one call, every
       open lead the scan made in the last 120 days (at most 250, the newest first) and the
       records on the site. Each lead comes with its title, date, place, type, its articles'
       headlines and outlets, and the scan's reading. The model answers with the leads that
       report one incident (follow-ups, reactions and statements included), any record that
       incident already is, and the leads that report no specific incident in the United States
       (abroad, about several incidents, or opinion, politics and policy with no incident). The
       answer is checked before anything changes (`planSort`):
       - the leads of one incident, at medium or high confidence, are merged: the best-informed
         lead keeps every article (item 98's `mergeLeads`), and names the record if the incident
         is already one on the site (an update lead);
       - leads in different states are never one incident;
       - a lead that names one record never joins another record's leads;
       - a lead is set aside only at high confidence, and never when an article read in full
         reports an incident with confidence, or when it names a record. It is then closed the
         way the scan closes such readings (item 95: out of scope, its reason beginning "Closed
         automatically by the news scan: "), and the regrouping does not reopen it;
       - leads an editor has triaged are never listed.
       The morning scan sorts at its start once a lead was made since the last sort. The
       news-sort job (`/api/jobs/news-sort`) sorts on demand, and `?dry=1` only works out the
       plan. Each sort, and each dry run's whole plan, is in the audit log (`inbox.sorted`).
     - **What follows an incident is part of it** (the owner, the same day, of a lead about the
       Milwaukee attack and another about Jake Lang's arrest after a protest near the mosque the
       next day: "These two are about the same exact terrorist attack."). What happened because
       of an incident in the days after it belongs to it: a rally, protest or counter-protest
       about it, a confrontation or arrests there, and praise of the attacker. So do the honors
       for the victims and for those who protected others. These are separate incidents:
       - another attack, threat or act of vandalism against the same target that is not part
         of the aftermath;
       - an incident elsewhere, even when this one inspired it.
       So that the model sees what a large lead covers, each lead is listed with up to six
       headlines (the three best-informed, then those that report something else) and the
       readings of two of its articles read in full.
     - **The plan checked is the plan applied.** `?apply=<id>` applies the answer that a dry
       run kept, with no new call to the model. The dry run must be at most a day old, and its
       answer is checked again against the inbox as it is then. Leads made since the dry run
       are left for the next sort. Applying a dry run twice changes nothing more.
     - **Headlines join the incident their reading names.** When the reading of an article names an
       open incident (its `known_incident`), and the comparison names the same one, the article
       joins it even at low confidence. The same holds when the regrouping compares a lead. This
       is never done for a record on the site: an article is added to a record only as before.
     - **What did not change.** The record is still built from all of a lead's articles: from the
       best-informed one, and each other report adds what it states (item 98). A lead with
       several reports is still not published by itself; an editor builds and votes on its
       record.

## Reading the inbox again in full (December 23, 2026)

103. **Articles of open leads that the scan read from their headline only are looked up again,
     at a pace GDELT allows, and read again in full** (the owner, December 23, 2026: "Yes, write
     the job and run it"). After the sort of item 102, the inbox had 66 open leads with 467
     articles, and 56 of those leads had no article read in full. During the look back, GDELT,
     through which the scan finds a Google News item's own article (item 98), did not answer most
     lookups in time. A headline alone rarely says which incident a follow-up story is about, or
     whether it reports one at all. A report read from its headline only does not count toward
     independent reporting (V2).
     - **Which articles.** `rereadLeads()` (src/server/jobs/news/reread.ts) looks at the reports
       of open leads (made by the scan, untriaged, of the last 120 days) that were read from their
       headline only. The leads with the fewest reports read in full go first, then those with
       the fewest reports. One article of each lead is taken in turn, until a lead has three
       read in full or eight of its articles were looked up. Within a lead, an outlet not yet
       read in full goes first, then the earliest published. A lead with three read in full is
       left as it is.
     - **How.** A Google News item is looked up in GDELT by its headline, as the scan does: one
       request at a time, at least 8 seconds apart (GDELT allows one every 5), and further apart,
       up to 30 seconds, while GDELT does not answer. Any other address is read again from its
       page. A page found is read by the model as a new article is, with the known incidents it
       may report. The article then has its publisher's address and headline, and this new
       reading. It stays a report of its lead, and the lead shows its best-informed article. What
       the new reading cost is added to what the first one cost.
     - **What is marked.** Each lookup is kept with the article (`reread`): read, not found, the
       same article as one the scan has already (not read again), GDELT did not answer, or the
       reading failed. An article not found is not looked up again. One that GDELT did not answer
       for, or whose reading failed, is tried again after 30 minutes, three times in all.
     - **What follows.** A lead whose every reading now says to close it (not relevant, a roundup,
       outside the United States) is closed the way the scan closes such leads (item 95). The job
       publishes nothing. It joins and splits no leads: the sort of the inbox (item 102) and the
       regrouping do that with the new readings. It changes no lead an editor has triaged.
     - **Running it.** `/api/jobs/news-reread` answers at once (202) and works for about four
       and a half minutes; called again, it goes on with the articles left. `?dry=1` lists what
       it would look up, by lead, and `?max=N` caps the readings of one run (40 by default). Each
       run is in the audit log (`inbox.reread`), with every article it looked up, and each
       reading before and after.

## Every article filed under its incident (December 23, 2026)

104. **Every article is filed under the incident it reports: each reading is given every incident
     known, the sort says for every lead which incident it reports, and the sort runs after every
     run that made a lead** (the owner, December 23, 2026: "We need to categorize articles based
     on what incident they address. Ensure we never have this problem again. Leads are not based
     off articles alone, because if two articles talk about the same thing, they are a single lead
     with two sources."). After the sort of item 102, the inbox still showed two leads for the
     attack on the Milwaukee mosque. Four things allowed it:
     - each reading was given only eight known incidents, chosen by their wording, and a
       follow-up story rarely shares its incident's wording (an honor for the victims, an arrest
       at a rally);
     - articles read in the same pass could not see each other's new leads, so two reports of a
       new incident each made one;
     - the sort ran once a day, at the start of the morning's first pass, so the leads made after
       it waited a day;
     - the sort listed only the incidents it was sure two leads shared, so a lead it said nothing
       about stayed as it was.
     - **Every reading is given every incident known.** `inboxRegister()`
       (src/server/jobs/news/groups.ts) lists the records on the site dated in the last fifteen
       months (at most 120) and every open lead the scan made (at most 200), the newest first.
       Each is one line: its id, title, place and date, whether it is on the site or in the inbox,
       a sentence, and up to two other headlines of its reports, those least like its title, so a
       vigil or a statement shows. A pass builds the list once and gives it, before the article,
       with every article it reads, so it is cached with the instructions. On the day it held
       about 70 incidents, some 7,000 tokens: about 3½ cents to cache once a pass, and a seventh of
       a cent for each further article. The leads the pass makes after that are listed in a second,
       short list, so the second report of a new incident joins the first one's lead. The reading
       must name the incident the article reports whenever it is listed (`known_incident`); when an
       article could report either of two, it names the likelier. The article keeps only that id
       and how many were listed (`known`, `known_listed`), not the list. The re-read (item 103)
       gives the same list. `knownIncidents()`, the short list chosen by wording, is now used only
       when the regrouping compares a lead.
     - **The sort says, for every lead, which incident it reports**: a record on the site, another
       lead, its own, or none in the United States (item 102's three reasons). Each lead is listed
       with the incidents its articles' readings named. The answers make chains: when C reports
       A's incident and A reports B's, all three are one lead, kept by the best-informed. Every
       tie is checked as before (never two states, never two records, never a record in another
       state), and the surest ties are made first, so a doubtful one never undoes them. Leads the
       scan tied to the same record (update leads for the editors) are one incident. A tie at
       medium or high confidence is made. A low one is kept with the lead's articles
       (`sort_check.maybe`) and shown to the editors as a suggestion; one that could not be made
       (another state, another record) is dropped. A lead the answer leaves out is sorted again
       the next time. The answer for 250 leads fits in its 20,000 tokens.
     - **The sort runs after every run that made a lead:**
       - a scan pass that made a lead, when nothing is left to read now (the last pass of the
         scheduled run) or when it was not cut into passes;
       - the scheduler, after its passes;
       - the backfill's last chunk, and the scheduler when the backfill is done.
       It sorts only when a lead was made since the last sort, and only one sort changes the inbox
       at a time. A sort started while another runs changes nothing and calls no model. The sort
       holds the inbox from `inbox.sort_started` until its own `inbox.sorted` entry, six minutes at
       most. A dry run holds nothing. A sort of 135 leads cost $0.28 (item 102's dry run), and a
       morning usually needs one or two.
     - **On the lead page.** Its id is shown at the top (LEAD-3F2A9C1E). "Same incident as" files
       the lead's articles under another open lead, as reports of its incident, and closes this
       lead as its duplicate, by the editor's account (`lead.duplicate`, `via: inbox_same_incident`).
       It offers, first, the lead the sort was unsure of, then those the readings of its articles
       named, then those in the same place within a week. Any other open lead can be given by its
       id or its page's address. Two leads tied to different records are refused. When the sort
       thought the lead may report a record on the site but was unsure, the page says so, with a
       link to the record.
     - **What did not change.** A lead's record is still built from all its articles (item 98).
       The scan never changes a lead an editor has triaged. A lead with several reports is still
       not published by itself.

## Finding the article behind a Google News headline (December 23, 2026)

105. **A web search finds a Google News item's own article: tried first on 20 articles of open
     leads, changing nothing** (the owner, December 23, 2026: "yes go ahead"). Of the 950 or so
     Google News items the scan assessed in the 30 days before, none was read in full. Google
     News links each item through Google, and the publisher's address is given only by Google's
     internal endpoints, which its robots rules close to automated programs (item 98). GDELT,
     asked instead, drops most requests from cloud servers: of the 111 lookups of item 103's
     first run, it found one article, and of the 17 it answered, 16 found nothing. Of the
     inbox's 467 articles, 445 were read from their headline only.
     - **How.** `searchForArticle()` (src/server/jobs/news/websearch.ts) asks the scan's model to
       search the web, twice at most, for the exact headline with the outlet's name (Claude's
       web search, plain searches localized to the United States, of the outlet's site only
       when its domain is known). The articles found are taken from the search results
       themselves, not from the model's answer. Each must pass the checks GDELT's results pass
       (`publisherFromSearch()`, src/server/jobs/news/resolve.ts): a title at least 0.85 close
       to the headline, at the outlet Google News named, by its domain or by the site name on
       its page.
     - **Read in full, measured.** `articleSignals()` and `readVerdict()`
       (src/server/jobs/news/parse.ts) measure how much of the article a page gave. It counts
       as read in full only when its words come from the page's paragraphs, not its
       description, and number at least 150. A page that says it is not free must give 80% of
       the length it states, or 300 words when it states none: less is its paywall's teaser.
       Any other page that states its length must give 80% of it. The scan does not decide by
       this measure yet.
     - **The trial.** `/api/jobs/news-reread?trial=1&ids=…` looks up those articles, five at
       most, all at once. It answers with what each search found, the page read and how much
       of it was the article, and what each lookup cost ($10 per 1,000 searches, and the
       results' tokens at list prices). It changes nothing. It is run on 20 articles, one from
       each of the 20 open leads with no article read in full and the fewest reports, for about
       a dollar. If it finds and reads 15 or more, and the owner agrees, the re-read job looks
       articles up with it instead of GDELT, and what is read in full is decided by this
       measure.
     - **The first run** (December 23, 2026), with the scan's model: lookups cost more than
       expected, so it stopped after 10 of the 20 articles, at $0.93. Of the 10, 8 were found at
       their outlet and read in full, each the right page. NJ.com's article came up only as
       Yahoo's copy, which the checks turned away, and the New York Times one was in no result. A
       lookup cost 9 cents on average, 7 with one search and 15 with two; 86% of it was the
       model reading the results.
     - **The low-cost model** (the owner, December 23, 2026: "test Haiku on the 20 articles
       first"). The model only writes the searches, and the code checks every page, so a
       cheaper model cannot let a wrong page in. `&model=` has the trial search with another
       model whose list prices are known (src/server/jobs/news/cost.ts): Claude Haiku 5.5, at
       $0.10 a million tokens in and $0.50 out, five times that for a call over 100,000
       tokens. It is run on the same 20 articles.
     - **The low-cost model's run** (December 23, 2026): 15 of the 20 found at their outlet and
       read in full, for $0.32 in all, 1.6 cents a lookup (1.1 with one search, 2.3 with two). Of
       the first 10 it found the same 8 pages as the scan's model. Missed: NJ.com (only Yahoo's
       copy), the New York Times and the BBC (only copies elsewhere, or nothing), Hoodline (only a
       NewsBreak rewrite), the Hartford Courant (only a scraper's copy).
     - **Checked by hand** (the owner, December 23, 2026: "i need things to be correct"). Each of
       the 15 pages carries the item's headline and its date (a day apart at most, as time zones
       go). 12 of them end on the same sentence as Mozilla Readability's text of the page loaded
       in a browser. MyNewsLA's page gave 487 of the 496 words it states. CAIR's site refuses this
       build environment, so its read (528 words, on the site) is unchecked. **Daily Kos's page is
       a teaser** for the author's Substack ("The complete article is here on my Substack"), most
       of its 335 words the site's own notices, and the measure took it for the whole article:
       besides its length, a page must be checked for a pointer to the article elsewhere, and the
       model that reads it asked whether the text is the whole article.
     - **Sites closed to Claude's search.** The New York Times, the BBC, Reuters, Hoodline, the
       Hartford Courant, the Telegraph, the Star (Sheffield), the New York Daily News and the
       Bolton News refuse Anthropic's crawler. A search of their site only is refused at no cost
       ("not accessible to our user agent"), and their pages are in no search result: Claude's
       web search cannot find their articles at all. NJ.com's site searched alone did not have
       the article either.
     - **Outlets' sitemaps** (tried without a model, at no cost). Google News gives each item's
       outlet with its website (`<source url>`), and most outlets list their new articles, with
       their headlines, in the sitemaps their robots.txt names, closed sites included (the New
       York Times' news sitemap, NJ.com's daily ones). Of 113 Google News items of the two days
       before, 59 were found by their headline in their outlet's sitemaps, each the outlet's own
       page carrying the headline. The rest were in sitemaps laid out otherwise (Reuters, NBC 5
       Dallas-Fort Worth), in none, or refused.
     - **Fresh items.** The 109 Google News items of the scans of December 22 and 23, searched for
       with the low-cost model: 71 found at their outlet (65%), for $1.69, 1.55 cents a lookup.
       The sitemaps found 38 of the 71 of them the sitemap test covered. Where both found the
       article, it was the same page, 30 times of 30. Either found 79 of the 109 (72%). A second
       search of only the outlet's site, for the 31 missed, found 4 more for $0.52, and none of
       the 4 could be read in full (one site refused the page, three pages are built by
       scripts): not worth its cost.
     - **Reading.** Of those 79 pages, 69 answered the scan's own fetch (8 refused it, 2 timed
       out). The site's reader (`articleText()`, src/server/jobs/news/parse.ts) read 35 of them
       in full; Mozilla Readability read 59. The site's reader takes the first `<article>` of a
       page, which on many sites is not the article (all of Muslim Network TV's pages, Yeni
       Safak, Truthout, the Islamic Human Rights Commission), and its "full" reads sometimes carry
       other stories' headlines (BNO News, PJ Media). Readability's 59 were then checked by
       hand: the 41 from other sites by reading their start and their end, Muslim Network TV's
       18 by the length each page states (93% to 104% of it). 55 are the whole article, some
       with captions, a byline or the site's notices. 3 are not: a CBS video page (a sentence and a list of programmes),
       a NewsBreak page (an excerpt, "Read full article", then other stories) and a Bushwick
       Daily page behind a sign-in ("Create your free account or log in to continue reading").
       A fourth, a Canberra Times car review, has a subscription notice in its middle. All four
       carry wording that marks a gate or a video page, which a check can catch; length alone
       does not. 11 of the 59 are longer than the 8,000 characters the scan's model is given (the
       longest 19,334).
     - **Headline-only verdicts.** Of the 438 Google News items the look-back took for an incident
       from their headline, 420 were rated low confidence. Of the 75 Google News items the morning
       scan closed as not relevant from their headline, 22 were rated low or medium confidence,
       and 7 of those said editors should check the full article. A closed item does not reach
       the inbox, so none was checked. 8 of them were read in full for this trial: 5 hold
       something the record should have. Three are the aftermath of incidents already in the
       inbox (FOX 4's North Texas mosque threats; lawmakers in Detroit after the Milwaukee
       shooting; a vigil at Wayne State University after it); FOX 4's also reports a brick thrown
       into a Plano mosque, which police said was not a hate crime (a record kept as excluded, by
       the methodology). Two name incidents to check: CAIR-Chicago's statement (a Quran burned in
       Wheaton, Illinois; bomb threats to mosques and Islamic schools) and the Minnesota Women's
       Press (a man in Olmsted County charged with threats to kill Somali people). The other 3
       are out of scope as read. The high-confidence closures, by their headlines, are out of
       scope (other countries, car reviews, foreign policy).
     - **In production.** On December 23, 21 of the 40 Google News items were read from their
       headline because GDELT did not answer (HTTP 429, a timeout or a failed request), and 16
       had not been read at all when the morning pass ended.
     - **Cost**, from the scan's recorded usage (the careful model's headline-only assessment of
       a Google News item is 1.2 cents; an article read in full adds 1,264 tokens on average,
       half a cent): the sitemaps first, the low-cost model's search for the rest, the careful
       model assessing every item from the article read in full, with the inbox sort and update
       proposals as they run now, come to about $2.00 a day ($61 a month) on the average of the
       two days measured, $2.40 ($74) on the busiest, and $4.05 ($123) if the volume doubled. A
       daily limit keeps a month under $100.

## Reading every article in full, within a daily limit (December 23, 2026)

106. **Every article the scan finds is read from its own page, in full, and nothing is decided
     from a headline alone; all model spending stops for the day at $3.20** (the owner, December
     23, 2026: "It's a good method. Go ahead and finalize it", after item 105's measurements).
     - **Finding a Google News item's own page** (`findPublisherArticle()`,
       src/server/jobs/news/resolve.ts). First the outlet's sitemaps, at the website Google News
       names for it (`<source url>`, kept as the item's `outlet_site`): the sitemaps its
       robots.txt lists, else the usual addresses (sitemap.xml, news-sitemap.xml, ...), news
       sitemaps first, an index's newest files, 12 files and 25 seconds a site at most, each
       site's read once in a run (src/server/jobs/news/sitemap.ts). An entry is taken when its
       news title, or else the words of its address and then the page's own headline, match the
       item's headline as closely as item 105 requires. Else one web search by Claude Haiku 5.5,
       checked as in item 105, on the first and third lookups only. GDELT is no longer asked for
       a headline; it remains one of the scan's sources.
     - **Reading.** Every page is read with Mozilla Readability (src/server/jobs/news/readable.ts),
       up to 50,000 characters, where the scan's model was given 8,000 before. A page is not the
       whole article when it is a video's page, when its text carries the wording of a gate
       ("continue reading", "read the full article", "subscribe to continue", "already a
       subscriber", ...), when it says it is not free and gives less than 80% of the length it
       states (300 words when it states none), or when it gives less than 80% of the length it
       states (its own length, before the cut at 50,000 characters). A note that the article was
       first published elsewhere ("originally appeared in") is no sign of it: a whole article
       republished carries one. Nor is a short page taken for part of an article by its length
       alone: a brief is often short. The careful model also says whether the text it was given
       is the whole article (`complete`); one it says is not is not read in full. A Bluesky post
       is the whole of what it says. A page a later lookup finds is read by the model, whatever
       was read before; only the same page, unchanged since the model found it partial, is not
       read again.
     - **jsdom is held at 26.1.0** (the page parser Readability reads with). Later versions load
       ES modules with `require()`, which Vercel's runtime refuses: the first deploy of this item
       took the admin and the jobs down for a few minutes, until it was rolled back. `npm run
       check:runtime` (scripts/check-runtime.cjs, first in `build:vercel`) loads jsdom and
       Readability as the runtime does and reads a page with them, so a version that would fail
       stops the build instead.
     - **Nothing from a headline.** An article that was not read in full makes no lead, joins
       none and closes none: it waits as **Not read in full** (`unread`), to be looked up again
       20 hours later, four lookups in all. The only exception is a reading of it that is out of
       scope with high confidence (another country, a car review), which closes it as before.
       After four lookups it stays in the scan log, not in the inbox.
     - **A lead's reports are the articles read in full** (the owner: "We need leads to be based
       off events and sources attached"). An article of a lead the scan made that is not read in
       full is no longer one of its reports, and has no lead while it waits: its place there was
       decided from its headline. Once read in full it is compared with the incidents known then,
       its old lead's among them, and joins the one it reports (or makes a lead, or is closed).
       A lead left with no report read in full is closed by the scan's account ("None of its
       articles has been read in full yet …"), unless an editor added it by hand (its creation
       is in the audit log under the editor's account): that one stays open as the editor made
       it. An article of a lead a person triaged keeps its place there, read in full or not.
     - **Opened again.** A lead the scan closed by itself, as out of scope (never triaged by a
       person), is opened again when its article, still listed with it, is read in full and is
       relevant (`lead.reopened`, by the scan's account). A person's triage is never undone.
     - **Order.** Each pass reads the new articles first, then the articles looked up again, in
       the order they fell due, so a backlog of lookups never holds back the day's news.
     - **The daily limit** (src/server/jobs/news/spend.ts). Every model call of every job (the
       scan, the look-back, the re-read, the inbox sort, combining, prepared updates, the
       lookups' searches) is recorded in `record.model_spend` with its cost at list prices.
       Before a call, the day's spending (UTC) and an estimate of the call (6 cents for the
       careful model, 3 for a search, 1 for Claude Haiku 5.5) must stay within $3.20
       (`MODEL_DAILY_LIMIT_USD`), $99.20 for a month of 31 days. Past it, no call is made: the
       pass stops (`stoppedAt: 'spend_limit'`, not a failure), and what it had not read waits,
       untried, for the next day. Nothing is closed or published because of the limit. A
       prepared update says that today's model spending reached the limit.
     - **The re-read job** (item 103) looks up the articles of open leads the same way, on the
       same schedule.
     - **The look-back** (the backfill, item 93) reads only its own articles, and only while it runs. Its
       articles still waiting to be read in full when it ends (or is set aside for a new one)
       are the morning scan's from then on, looked up under its limits (`handedOn` in the run's
       counts; `news_backfill.handed_on` in the audit log, with which they were). Its cost cap
       counts an article held to be read in full as read. A chunk stopped by the daily limit
       answers 200, as the morning scan does: the run goes on the next day. A prepared update
       whose lookup or rewrite meets the limit stops with "Prepare it again tomorrow", its
       articles not counted as read from their snippets.
     - **The inbox brought to this rule** (`/api/jobs/news-reread?hold=1`, with `&dry=1` to see
       it first; src/server/jobs/news/hold.ts). Every open lead the scan made and no one triaged
       loses the articles not read in full from its reports; they wait to be looked up, due at
       once, those of a lead with three or more reports read in full already three days later.
       A lead left with none is closed as above; one that keeps reports shows its best-informed
       one; one an editor added stays open. The look-back has ended, so its articles taken this
       way are the morning scan's from then on, as above. With `&again=1`, the articles the
       morning scan closed from their headline alone at low or medium confidence (their lead
       closed by the scan, or none) are looked up too, after the leads' articles. Each run is in
       the audit log (`inbox.held`) with where each article was, and which were the look-back's
       (`from_look_back`). The inbox sort (item 104) then joins the leads that report the same
       incident. Run in production on December 23: 450 articles held from 57 leads, 53 leads
       closed (none had an article read in full), 25 closures looked up again.
     - **A lead is called by its incident** (`leadTitle`, src/lib/news-assessment.ts). The inbox
       and the lead's page title it as the reading of its best-informed report titles the
       incident (its public title: factual, naming no one), not by that article's headline,
       which is listed with it as its report. A lead is an incident with its reports, not what
       one article said of it: the Milwaukee attack's lead is "Volunteer security guard killed
       in shooting at Milwaukee Islamic Dawah Center …", not "Officials react to …". A lead whose
       reading gives no such title (an update of a record, a submission, one added by hand)
       keeps its headline.
     - **Cost**, measured on December 23 (66 articles): about 1.9 cents an article read by the
       careful model, about $2.50 a day with the lookups, under the limit. The same day's
       cleanup of the inbox (the passes after the hold above) spent $3.19 before the limit
       stopped it: 72 readings at about 2.6 cents, 81 lookups at about 1.5 cents (105 searches),
       and three sorts of the inbox.
     - **Not built:** a copy on Yahoo News, MSN or AOL standing for an outlet's page that cannot
       be read (an open question below).

## Research of published sources, back to 2000 (December 23, 2026)

107. **Incidents from 2000 on are found by research of published sources and filed as leads,
     each source read in full, for an editor to read and vote on; one from before 2020 becomes a
     labelled backfill record** (the owner, December 23, 2026: "I wanna make sure I have info back
     to 2000 since that's all available online. I don't need this from news sources necessarily
     but some published works or FBI/cair sources", and to do it with Claude Code's own work, not
     the site's paid model calls). Inclusion criterion 1 already allowed an earlier record "only
     as a separate, labelled backfill"; this is that backfill.
     - **The research** is done by Claude Code agents, outside the site: federal prosecutions
       (the Justice Department's hate crime case examples and its press releases), reports and
       published works (the September 11 backlash reports of Human Rights Watch and others,
       Georgetown's Bridge Initiative, New America, the ADL), court records and news archives.
       It costs the site nothing and is not counted in the daily limit. Each agent writes its
       incidents in the import's format, each source with its own reading (the scan's fields and
       rules, src/lib/news-assessment.ts), the page read in full with the scan's own reader
       (Readability; PDFs as text), and up to four passages quoted from it word for word. A
       checker reads every page again and refuses an incident whose page cannot be read in full
       or whose quotes are not on it. A site that refuses an automated reader (403, a bot check,
       a paywall: CAIR's web pages, the FBI's, AP's, CourtListener among others) is never got
       around: the incident is found elsewhere or left out. (CAIR's report a year after September
       11, a PDF on its site, is served to the reader, and is cited.)
     - **The import** (`POST /api/jobs/research-import`, `?dry=1` to see it first;
       src/server/jobs/research/import.ts). Up to 50 incidents a call. Each becomes a lead with
       the new source **Research** (`research`), and each of its sources one of the lead's
       reports (`news_candidates`, feed `research`), with its reading, the kind of source, and
       the passages and when its page was read. An incident must have a source that reports it
       (relevance `new_incident`), every source read in full and in one state. A page about
       several incidents (a list of cases) is cited for each at its own passage (a text
       fragment, `#:~:text=`), so each is its own report. An incident one of whose sources is
       held already is not filed again: sending the same file twice adds nothing. Leads it
       makes are created by no account (`lead.create`, `via: research` in the audit log), as the
       scan's are; they are never published by themselves, and the morning scan does not sort
       them (their reports are not news).
     - **The lead's page** builds the record from the readings, as for the scan's leads, says
       each source was read in full, and lists each source's kind and the passages quoted.
     - **The kind of source is kept**: a prosecutor's release, a court record, a police
       statement, a government or advocacy report, a published study or news, where the scan's
       articles are all news.
     - **Confirmed by authorities (V3)**: a record built from a lead that has a prosecutor's
       release, a court record or a police statement read in full is proposed at V3 (src/server/
       admin/lead-group.ts), with the line saying which. An advocacy group's report does not
       confirm it. Independent reporting (V2) still counts news outlets only.
     - **Before 2020**: the record built from any lead an editor approves is tagged `backfill`
       when it happened before January 1, 2020, with a line saying so, in place of being refused
       as outside the window. The news scan's own publishing still refuses it (item 93). On the
       site, a backfill record says so on its page and in lists ("Backfill, before 2020: those
       years are not fully covered."), the methodology says what the backfill is, the home
       page's map counts records since 2020 only, and the explorer's dates reach back to 2000.
     - **The daily limit is $6 until the reading queue is cleared** (`MODEL_DAILY_LIMIT_USD=6`,
       set in Vercel on December 23 with the owner's yes; item 106's $3.20 applies again when the
       variable is deleted). It concerns the site's own model calls only.
     - **Which source a record is built from**: the best-informed, as for the scan's reports (item
       98), and of sources that inform it equally well, the more authoritative kind: a court
       record, a prosecutor's or the police's release, then a government report, the news, a
       study, and last an advocate's or a person's own account; then the one with the more exact
       date (src/server/jobs/news/groups.ts, informed). Research files an incident's sources at
       one moment, so the choice among equals had fallen to the sources' random ids: the graffiti
       in Sterling, Virginia, in 2001 was built from CAIR's account (dated September 17) or the
       Civil Rights Commission committees' report (September 12) by chance; it is now the
       report's. The kind and the date weigh only among equals, so a source with a fuller account
       is never set aside for a sparser one. The scan's own articles have no kind and count as
       news.
     - **A source with text to publish first**: of sources that are all relevant, place the
       incident, were read in full and date it, one with a title and summary to publish comes
       before one with none, however sure the other is or however many court steps or
       statements it lists. Only a report of the incident itself has text to publish (a case
       update has none), and the first source gives the record its title and summary; a record
       built from a source with none had its text written from its fields ("Arson or explosive
       at a mosque or Islamic center in Joplin, Missouri", "… was reported by KBIA"), as 8 of
       the 243 records of a trial build of the second research batch were. A reading's
       confidence is in the incident's relevance (a report of the sentence is surer the fire
       was anti-Muslim than the first report of it), not in its account of the incident, so it
       weighs after the text; the other sources' court steps and facts are added to the record
       either way (attachToRecord). For the scan's articles this means only that an article
       reporting the incident comes before a case update of it.
     - **A day from a later source**: when the record's source gives only the month or the year
       and another dates the incident within it, the record takes that day (or month), and the
       line beside that source says so (attachToRecord). A date in another month is another
       account, not a closer one, and changes nothing.
     - **A city from a later source**: when the best-informed source of an incident names only
       the state and another source places it in a city of that state, the record takes the city
       from that source, with what else the record leaves unstated (deaths, injuries, who was
       targeted), and the line beside that source says so (src/server/admin/lead-proposal.ts,
       attachToRecord). Its map position stays by state: the place is looked up for the first
       source's city. The same holds for an article added to a record already on the site.
     - **Open**: whether records from the FBI's yearly counts alone (no incident named) belong in
       the record; they are not imported.

## Research records published without an editor (December 24, 2026)

108. **A research lead whose record is independently reported (V2) or confirmed by authorities
     (V3), and that passes every check, is published by itself, labelled as not yet reviewed by
     an editor; a single-source (V1) research lead, and any lead held back, waits for the owner's
     vote** (the owner, December 23, 2026, "Yes", to: "Should research leads that reach V2 (two
     or more independent outlets) publish on their own, like news leads do? The alternative is
     that you vote on all 323.").
     - **Whose work it is**: research's own account (record.research_actor(), "Research
       (automated)"), fixed as the news scan's is: it cannot sign in, is not listed among the
       people, and cannot be changed or deleted (drizzle/0019_research_autopublish_rules.sql).
       It writes the record, publishes it, and triages its lead; no person's name is on any of
       it.
     - **The record** is the one the leads inbox puts to the vote (leadProposal()), published
       only when every part of it is borne out by its sources (researchGate(),
       src/server/jobs/research/publish.ts): every source read in full and about this incident,
       one of them read with high confidence and none with low; every date as a source states
       it (none filled in by default, none in the future, the legal steps between the incident
       and today, and no incident dated only to a year: a year is what a reading gives when its
       source does not say when, often the year it was reported); the title and summary
       written from the sources, a source cited for every sentence; no one named in the public
       text, a source's title or its address; "allegedly" about anyone accused; and no record
       here, or one published before it in the same run, nearby enough to be the same incident
       (in its state and within a week of its date, in its city or with none; or citing one of
       its sources). It is published without the people charged, the statements and the court
       cases, so that it names no one; its editor notes list them for the editor who confirms
       it.
     - **Independent outlets, as the pages show now**: before a V2 record is published, its news
       sources' pages are read again (the scan's reader, its own user agent; a site that
       refuses it is not worked around). A page that carries a news agency's story counts as
       the agency's (its dateline, its credit line, as CBS News's "/ CBS/AP" under the date, or
       an agency writer's byline: src/lib/news-sources.ts, wireServiceOf(), which the scan uses
       too); two pages that carry the same story (half or more of the shorter one's eight-word
       runs in the other) or the same reporter's count once; and a page that could not be read
       again, or whose byline is in capitals, as an agency's is on the stories other outlets
       carry, is not counted. Fewer than two outlets left, and the lead waits for the vote, with
       what was found. A wire story found this way is kept with the lead's reading, so the
       inbox counts it as the agency's too; one the research noted itself (an outlet named "The
       Vindicator (AP)" or "Reuters (via Yahoo News)", an agency's byline, a reading that says
       "(AP) reports") counts as the agency's from the start (wireNamed()). Of the first 40
       records a trial would have published, two were one AP story told twice: a knife threat
       in Chino Hills in 2015 (an AP story in the Las Vegas Sun and on CBS News) and the fire at
       the site of the Murfreesboro mosque in 2010 (CBS News's "CBS/AP" story and an AP
       writer's on NBC News).
     - **The database decides**: record.autopublish_research_incident() publishes only
       research's own first draft of a research lead, that no person edited, with every source
       of a kind research reads (news, police, prosecutor, court record, government, advocacy
       organization, academic), no people charged, statements or court cases, every legal step
       dated from the incident on, two
       independent news outlets for V2 and a police statement, a prosecutor's release or a
       court record for V3; it refuses anything else with its reason
       (autopublish_research_requires_corroboration, autopublish_requires_independent_outlets,
       autopublish_requires_official_source, autopublish_names_not_allowed and the rest). An
       automatically published snapshot is V1, V2 with two or more independent news outlets
       among its sources, or V3 with an official source among them (check
       published_auto_levels, record.official_sources()). The change log's first entry reads
       "Published automatically from research into published sources; not yet reviewed by an
       editor.", and the record pages and lists label it "From published sources; not yet
       reviewed by an editor." (a record whose sources are all news reports, "From news
       reports; …"). An editor confirms it as any other: one-editor mode treats a record either
       automated account published as one no person has reviewed.
     - **How it runs**: by hand, not on a schedule (`POST /api/jobs/research-publish`, with the
       job secret): `?dry=1` lists what it would publish and hold, and why, changing nothing;
       `?leads=` publishes only the leads listed, once an editor has read the records a dry run
       listed. No model is called: the readings were made when the research was done.
     - **Dates the builder now takes from the sources** (for research and the scan alike): a
       prosecutor's release, a police statement or a court record that states an official
       finding is the authorities saying it on its own date (the earliest a source gives);
       and a hate-crime charge a further report dates is added to a record already charged.
     - **Sentences**: a summary's sentences are split as a reader reads them: a period after an
       abbreviation ("Nov. 5", "the U.S. Attorney", "St. Louis") or punctuation inside a
       quotation does not end a sentence, so each sentence is counted, and cited, once
       (src/lib/summary.ts, splitSentences()).

## The FBI's yearly counts next to this record's (December 24, 2026)

109. **/methodology sets the FBI's yearly counts of anti-Muslim hate crime, 2000 to its latest
     year, next to this record's own, with the FBI's warnings about comparing them** (the owner,
     December 23, 2026, "Yes", to: "Do you want the FBI's yearly counts of anti-Muslim hate crimes
     shown next to ours, for context?"). Under "Other counts", one paragraph gives the latest
     year; the table is folded under it, as the page's other detail is (src/components/
     FbiComparison.tsx; the figures in src/lib/fbi-hate-crime.ts).
     - **What the FBI counts**: hate crime incidents whose one bias was "Anti-Islamic (Muslim)",
       the FBI's category, reported by the law enforcement agencies that took part that year.
       Incidents with more than one bias (anti-Islamic and anti-Arab, say) are in a separate
       multiple-bias count, left out of both columns and named in a note.
     - **Two FBI figures a year, as the FBI publishes two**: the annual report's (Hate Crime
       Statistics, Table 1, with the agencies from its participation table), and the FBI's
       database today (the Crime Data Explorer, as of its refresh of December 15, 2026). The FBI
       says they differ because of their methods: figures must pass its data quality reviews to
       appear in the report's tables. The report is the figure most often cited; the database is
       the only official figure the project could read for every year.
     - **Where each comes from**: 2020 and 2022 to 2025 from the FBI's own files (the yearly
       downloads on the Crime Data Explorer); 2021 from the FBI's Supplemental Hate Crime
       Statistics, 2021 (March 2023), which added the agencies its first, NIBRS-only, report had
       missed (152 incidents from 14,859 agencies, against 95 from 11,834: both shown); 2010 to
       2019 from the Bureau of Justice Statistics' Hate Crime Recorded by Law Enforcement,
       2010-2019 (NCJ 301554), which republished the FBI's figures. The FBI's own pages for the
       2000 to 2009 reports (ucr.fbi.gov) and the Justice Department's archive refuse automated
       readers; that is not worked around, so those years show only the database figure. A
       person reading those reports in a browser could add their figures.
     - **How they were read**: every figure from the files themselves (the tables in the FBI's
       downloads, the reports' text, the database's answer per year at
       https://cde.ucr.cjis.gov/LATEST/hate-crime/national/24?from=01-YYYY&to=12-YYYY&type=totals),
       on December 24, 2026; then all of them read again from fresh copies, independently, and
       compared: no difference. None is estimated or taken from anywhere else.
     - **This record's column** counts published records whose dates fall in the year, as
       Explore counts them (item 55: a record counts in every year its dates touch), so each
       number opens Explore at that year with the same count (countsByYear(),
       src/server/public/stats.ts). The page is read from the database once an hour. Before
       2020 the record holds only the labelled backfill (item 107), as the note under the table
       says.
     - **Each year**: when the FBI publishes a year, add its row from that report's Table 1 and
       participation table, read the database's figures again for every year, and change the
       dates the page gives (FBI_DATABASE_AS_OF, FBI_READ_ON); the tests pin a few figures from
       each source, so they change with them.

## A record's date when no source gives the incident's (December 24, 2026)

110. **An undated incident is dated by the earliest legal step its article dates, when that is
     before the article's own date; no longer by the article's date** (correcting item 92's fill-in,
     under the owner's rule "i need things to be correct!"). Item 92 gave an incident the day its
     article was published when the reading gave no date. An incident cannot have happened after
     it was reported, so that date was wrong whenever the article itself dated an earlier step:
     Horn Lake, Mississippi (US-2026-0007) is dated December 15, 2026, the day Magnolia State Live
     published, while that article says the incident was reported to police on December 8, and the
     report to police was left off the record as a step "before the incident".
     - **Now** (completeReading(), src/server/admin/lead-proposal.ts): the earliest dated legal
       step of the reading, the step behind its legal status included, when it is before the
       article's date. A step on the article's own date is most often dated by it, so then, and
       with no dated step, the article's date as before; with no article date, the day it was read.
       The lead page says which ("Date: Dec 8, 2026, the date of the earliest legal step the
       article gives (reported); it does not say when the incident happened."). The record still
       counts as undated by its sources: a research record dated so waits for the owner's vote
       (item 108), and the scan still publishes no record of its own without a stated date.
     - **Several reports of one incident**: the record starts from the best-informed report, and a
       report read in full that dates the incident ranks before one that does not (rankMembers(),
       src/server/jobs/news/groups.ts), so a record of several reports starts undated only when
       none read in full dates it.
     - **The records already published** with their article's date were checked against pages
       read in full (December 24): of ten, six had a wrong date. Their corrections are prepared
       updates for the owner's vote, never edits behind the app's rules: Horn Lake to December 8;
       Coachella (US-2026-0002) to December 2026, reported December 14, arrest December 16, not
       21; Dearborn Heights (US-2026-0005) to December 18, the day the screenshots were posted;
       Arizona (US-2026-0016) to September 2026, charged October 16, not 20. The others wait on
       the owner: Pennsylvania (US-2026-0008) holds a wrongly combined record (item 111), Plano
       (US-2026-0009) has a police finding that it was not a hate crime, and the one readable
       source that dates Altoona (US-2026-0015) names the accused in its address. Edwardsville,
       North Texas and Columbus (US-2026-0012, -0013, -0021) have no source that dates them to
       the day.

## Separating records from the record page (December 24, 2026)

111. **A record combined into another by mistake is separated from the kept record's admin page**
     (under the owner's rules that changes go through editor actions and that Claude never acts as
     the owner). Item 101's separation had no button: it ran once, as a one-off job under the
     owner's account, at their request. On December 23 the pork and note mailed to the Center City
     Mosque in Philadelphia (US-2026-0011, December 16) was combined into US-2026-0008, a
     Pennsylvania state representative's post: two incidents.
     - **Now**: on the kept record's admin page, the note "Combined from …" has a button for each
       record combined into it, "Separate US-…: not the same incident", for a senior editor in
       one-editor mode (separateRecords() publishes both records at once, so for now it needs that
       mode). It asks before it acts, runs separateRecords() with "separated on the record page" in
       its reasons and notes, and says what it did. If the kept record changed after the
       combination, or a later combination must be undone too, it says so and changes nothing
       (item 101), and the editor edits by hand.
     - **US-2026-0008** gets no prepared update for its date until it is separated: approving one
       would be a change after the combination, and separating would then refuse.

## A source's outlet and byline are names (December 24, 2026)

112. **A link is not an outlet's name or a byline.** Some pages give their address as their name
     (Gray Media's stations: og:site_name "https://www.wrdw.com"), and a profile page as the byline
     (article:author is a link by design: a reporter's page, or an outlet's Facebook page). Five of
     the 187 sources saved by December 24 had one, and so did two sources in the prepared update of
     US-2026-0016.
     - **Saving** (`sourceInput`, src/lib/validation.ts): an outlet given as an address is saved as
       its site's name ("wrdw.com", as the editor's metadata fetch already names a page that gives
       none), and a byline that is a link is not kept. Every save goes through it: an editor's, a
       vote on a lead or a prepared update, and the scan's and research's own publishing. The five
       are cleaned the next time their record is saved through the app.
     - **The editor's metadata fetch** takes the first value that is a name, such as the JSON-LD
       publisher or author when the meta tag is a link.
     - **The news reader** (`articleMeta()`) is unchanged: a profile page that names a news agency
       (".../people/associated-press") still marks a wire story.

## A prepared update adds no source that names someone (December 24, 2026)

113. **A prepared update leaves out a report whose source would name someone.** A source's
     address, title and outlet are published as they are. The news scan holds a record whose
     article address names a person, and the research publish one whose source's title or address
     does, but a prepared update checked only its public note and its legal steps. On December 24
     the one readable source that dates the Altoona incident (US-2026-0015) had the accused's name
     in its address, and for that reason it was given to no update.
     - **Now** (`namingSources()`, src/server/admin/update-proposal.ts): before the record is
       written, a report whose address, title or outlet names a person that the new reports'
       readings or the record name is left out. Its text is not given to the writer, so nothing in
       it is used, and the update's notes, which only editors see, say which report it was and whom
       it names.
     - **Titles are not checked here for someone named by title**: headlines are in title case
       ("Officer Suspended…"), so that check would leave out reports that name no one.

## The scan's daily lead limit counts only its own leads (December 24, 2026)

114. **The research import no longer uses up the scan's daily limit on new leads.** The scan makes
     at most 40 new leads a day (`NEWS_SCAN_MAX_LEADS_PER_DAY`), counted over the last 24 hours;
     past it, a pass reads only articles that already have their lead. It counted every lead with
     an article row except the look-back's, and the research import files each of its leads with
     rows of its own, so the 335 research leads filed on the evening of December 23 counted as the
     scan's. On December 24 the morning scan collected 65 articles and read none of them, nor the
     25 queued to be read again: no model call was made, and every pass would have stopped the same
     way until those leads were a day old.
     - **Now** (`leadsCreatedSince`, src/server/jobs/news/scan.ts): only leads the scan made count,
       those from the news searches and the organizations' feeds (`news_monitor`, `org_feed`), as
       for the open leads the sort groups (`OPEN_LEAD`, src/server/jobs/news/groups.ts).

## Further sources join the research lead they are for (December 24, 2026)

115. **Research can add further sources to an incident it filed already, and they join that
     incident's lead.** Of the 296 research leads waiting in the inbox on December 24, 181 were
     held back from publishing themselves (item 108) only for what a further source settles: one
     source only (V1), no source reporting the incident itself with high confidence, a legal step
     or an official finding no source dates, or a date given only to the year. The import made one
     new lead per incident and set aside any incident one of whose sources it already held, so a
     further source could reach the incident only as a second lead for the same incident, which
     the owner does not want (one incident, one lead, item 98).
     - **Now** (`add_to_lead`, src/server/jobs/research/import.ts): the research sends the whole
       incident again, its first sources as they were and the new ones after them, marked
       `add_to_lead`. The new sources join the research lead that holds the incident's key, as
       further reports with their own readings, and the lead is checked again by the publish job
       like any other. The import checks the whole incident as it always does (one state, no source
       twice, one that reports the incident itself), and adds nothing when no research lead holds
       the key or more than one does, when the lead is no longer open (its record is published, or
       it was closed: a further source then goes to the record through an editor), when a source
       it holds already is another lead's or the scan's, or when a new source gives another state
       than the lead's own reports. Sending the same line again adds nothing. The audit trail
       records it as research grouping reports into the lead (`lead.grouped`, `via: research`).

## The daily limit for December 24 (December 24, 2026)

116. **$12 for December 24 only.** The owner asked on December 24 for everything due to be read
     that day ("I have tons of credit left for this month"). By midday UTC the site's own model
     calls had spent the day's $6 (`MODEL_DAILY_LIMIT_USD`, item 106 and the $6 note there), $9.19
     in the month as `record.model_spend` counts it, with about 97 articles due to be read that day
     (about $4 at $0.043 an article). `MODEL_DAILY_LIMIT_USD` is $12 for December 24, and back to $6
     from December 25 until the reading queue is cleared, then deleted ($3.20, item 106). At $6 a
     day for the rest of December the month stays well under the $100 budget. The research itself
     (finding incidents, reading their sources) is done outside the site and calls no model of
     the site's.

## A research record publishes without a source that names someone (December 24, 2026)

117. **A research record held back only because a source names someone is built again without
     that source, and publishes if it passes every check without it.** A record published without
     an editor names no one (item 108), and a source's title and address are published as they are,
     so the publish job held every research lead one of whose sources has a title or address naming
     a person (often a prosecutor's release or a sentencing story headlined with the accused's name).
     On December 24, 57 of the 270 research leads held were held for that, 25 of them for that
     alone, though their other sources were enough on their own.
     - **Now** (`withoutNamingSources()`, src/server/jobs/research/publish.ts): the record is built
       again from the lead's other reports, as a prepared update leaves such a report out (item
       113), and checked again in full: its level is the one its remaining sources bear out (a record
       left without its prosecutor's release is V2 only with two independent news outlets among the
       rest), and its text and remaining sources are checked against the names every report gives,
       those of the left-out ones included. It is not rebuilt when every report names someone, or
       when a record nearby is like the record as first built (one may cite the left-out source).
     - **The left-out source stays with the lead**, and the editor notes list it, with its address,
       for the editor who confirms the record and may add it then.
     - **Nor when it would change the record's legal status** (added the same day): leaving out a
       source must not leave out the case's latest step. In the first run, two records would have
       said only "charged" and "under investigation" though the men had been sentenced, because
       the sentencing stories were headlined with their names (the 2023 fires at two Minneapolis
       mosques, and the 2014 killing of a teenager outside a Kansas City mosque). Such a record is
       held as it was, for an editor.

## Research reads a source again (December 24, 2026)

118. **A source a research lead holds, read again, takes the place of the reading held, while no
     person has acted on the lead.** The research checks its leads as the publish job does, and
     finds some of its readings wrong or short: a city given as the one a transit station is named
     for rather than the one it is in, a summary of a charge without "allegedly" (the publish job
     holds those, item 108), an undated step. Until now it could only add sources to a lead (item
     115), not correct one it had sent.
     - **Now** (src/server/jobs/research/import.ts): on a line marked `add_to_lead`, a source the
       lead holds already can be marked `revise`. Its new reading, title, outlet and date replace
       the ones held, and what other jobs found on the page since is kept (a wire story the publish
       job found on it). The audit trail records it as `lead.revised` (`via: research`), and the
       lead is checked again like any other.
     - **Only while the lead is the research's alone**: it is open, has no record, has not been
       triaged, and no person has written to its audit trail. Otherwise the line is refused, and a
       corrected reading goes to the lead through an editor ("Don't edit person-published records
       with SQL behind the app's rules": nor behind an editor's back). A marked source must be the
       lead's own, the new reading must give one of the lead's states, and a reading that is
       already the one held changes nothing.

## The home page, the record's pages and the data (December 24, 2026)

119. **The owner's changes of December 24.**
     - **Home page:** the line under the title says what the site is for: any part of the record
       can be downloaded free, in the format, columns and order chosen, and charted, with the
       charts exported too; "a tool that makes tracking anti-Muslim incidents easier". Its button
       reads "Search and download the record".
     - **Recent severe incidents:** a pale red box first under the hero lists up to four records
       from the past twelve months in which someone was killed (severity 5) or that were
       mass-casualty attacks (type MASS), newest first, each with its verification label like
       every list, and links to the record sorted most severe first
       (`severeIncidents`, src/server/public/incidents.ts). It says "killed" and
       "mass-casualty", the record's own terms, not "terrorist": that is for the authorities to
       find and charge, and the box says only what every record in it shows. The box is not
       shown when there are none. Its colors are tokens (`--severe-bg`, `--severe-rule`), tested
       for contrast in both themes.
     - **Explore is now "Incidents & data"** (the page's title "Incidents and data"): the owner
       found "Explore" unclear and "Data" misleading, since the data are looked at, filtered and
       charted on this page. Its head has a "Download entire data set" menu: every published
       record as CSV, Excel, JSON or GeoJSON, the verified records alone, and the totals by state.
     - **The Data page is gone.** Its downloads of the whole record, the versioned releases with
       their checksums, how to cite the data, what is left out, and the data dictionary are now
       "The data" under Methodology (`/methodology#data`, src/components/DataDocs.tsx). `/data`
       redirects there permanently; the files under `/data/` (releases, the dictionary as JSON,
       the citations) keep their addresses. The data set's citation now gives the Incidents &
       data page's address, and an export's provenance points to `/methodology#data-dictionary`.

## How can I help (December 24, 2026)

120. **A "How can I help" page (`/help`), in the menu and the footer.** The owner asked for links
     to places that support victims of anti-Muslim violence and to give to Gaza, Sudan and Yemen.
     It has five parts: where to report an incident (the FBI, the Justice Department's Civil
     Rights Division, CAIR, MPAC, this record; 911 first in an emergency), where to find legal
     help and counseling, and charities for Gaza, Sudan and Yemen (src/lib/help-links.ts).
     - **Every link was opened and read on December 24, 2026**, with the scan's reader, and
       described from the page itself. Where a site refused automated reading (tips.fbi.gov,
       cair.com, yemenfoundation.org), its address was confirmed on the organization's own
       domain instead. The page says the links go to other organizations, that this record has no
       tie to them and is not paid to list them, and when they were checked.
     - **Left out on purpose:** Islamic Relief USA (its site answers "gone" since it left the
       Islamic Relief federation); MedGlobal (its Gaza and Sudan donation forms said they were in
       test mode and took no live donations); UNRWA USA (reports that the US was weighing
       sanctions on the UN agency, though none was found; the owner may add it); a UK charity
       whose gifts are not tax-deductible in the US; and pages that refused the check where
       another listed group covers the same ground.

## The FBI's reports as a separate data set (December 25, 2026)

121. **The FBI's incident-level reports of anti-Muslim hate crime are their own data set, on
     their own page (`/incidents/fbi`).** The owner asked for every record the FBI and other
     agencies publish, and chose this over adding them to the record: "Separate FBI layer". A
     switch at the head of Incidents & data ("This record" / "FBI reports") moves between the two.
     - **What it holds:** every row of the FBI's incident-level hate crime file (Crime Data
       Explorer, hate_crime.csv, dated July 23, 2026, downloaded December 24, 2026) whose biases
       include Anti-Islamic (Muslim): 5,120 incidents, 1991–2025, 4,928 of them since 2000,
       including 200 with another bias as well. They are kept as published, all 28 columns, in
       src/data/fbi-anti-muslim.json, built by scripts/build-fbi.mjs, which records the file's
       date and checksums. It is a work of the U.S. government, in the public domain.
     - **Never added to this record's counts, charts or downloads**, and this record's
       incidents are not among them, though some are the same events. The page says so first:
       these are police reports to the FBI, not checked one by one by this record; agencies take
       part voluntarily, so the figures undercount; the FBI gives no names or accounts of what
       happened. The FBI's file codes some rows in ways this record has not checked (its
       2015-07-16 Chattanooga row is coded anti-Islamic).
     - **The page has what the record's page has, for the FBI's columns:** filters (years, state
       or federal agencies, offense, location, kind of reporting agency, anti-Muslim bias alone
       or with another), counts by year and by state with their tables, offenses, locations,
       victims and reporting agencies, every incident 50 to a page, and CSV, Excel and JSON of the
       incidents shown or the whole file, with counts by year and state, and the charts as PNG or
       SVG. The Excel and JSON files also say where they came from (the FBI's file, its date and
       checksum, and the page's address).
     - **The FBI's file and its online tables differ.** For 2017, 2020, 2023 and 2025 the file
       holds a few more or fewer rows than the FBI's database showed (see the year-by-year table
       on Methodology), and the FBI's annual tables count multi-bias incidents apart, so their
       yearly figures are lower than the page's "all" figures.
     - **Other agencies' own files** (California's OpenJustice, the NYPD, Montgomery County MD,
       San Francisco, the District of Columbia, Austin and Bloomington IN) are listed on the page
       with links and counts, as read on December 24, 2026, and not added: those agencies report
       to the FBI too, so most of their incidents are already in its file
       (src/lib/agency-hate-crime-files.ts).

## A headline's next word after a title is not always a name (December 26, 2026)

122. **The check for someone named by title no longer reads a title-case headline's next word as
     a name.** A research record is not published by itself while a source's title names someone,
     and "Mayor Smith" counts as a name whether or not a reading lists it (`TITLED_NAME`). But
     headlines are in title case, so the check read any title followed by a capitalised word as a
     name: "Off-Duty Police Officer Arraigned on Indictment…", "Man Threatened Imam With Pipe…",
     "Daviess County Sheriff Releases Photo…", "New Jersey Mayor Wants State Worker Fired…" and
     "Man Attacks Imam During Passaic Co. Mosque's Services…" name no one. On December 26 they
     held five research leads, four of them for no other reason.
     - **Now** (`NOT_A_NAME`, src/server/jobs/news/autopublish.ts): a word after a title that is
       never a name (a preposition such as "With" or "During", "The", "And", or a headline verb
       such as "Arraigned", "Releases" or "Wants") is not read as one. A word that is also a name
       ("Will", "Said", "An") is still read as one, as is any other capitalised word, so "Imam
       Said Shaker Speaks" and "Mayor Wants Officer Smith Fired" still name someone. The same
       check reads the public text, which is in sentence case, so nothing changes there.

123. **A research record cites a source without the passage research added to its address when
     that passage names someone.** For a page about several incidents, research stores the
     source's address with the first words of the passage about this one
     (`#:~:text=…`, `storedUrl()`, src/server/jobs/research/import.ts), so that the link opens the
     page there. When the passage begins with a name ("Alicia Choucair of Roseville was arraigned
     last Thursday…"), the address named the accused, and the publish job held the record as
     citing a source whose address names a person. On December 26 such passages held 18 research
     leads, two of them for no other reason.
     - **Now** (`citedUrl()`, src/server/jobs/research/publish.ts): the check reads such an
       address without its passage, and the record published by itself cites the page's own
       address, without the passage, so the link still opens the page and names no one. A
       passage that names someone by title ("Imam Said Shaker spoke…") is left out the same way. The
       page's own address is never changed: one that names someone still keeps the source out of
       a record published without an editor (item 113). The lead keeps the address with its
       passage, for the editors.

## Before the site went public (December 27, 2026)

124. **Research publishes single-source records, and records with an undated legal step, by
     themselves (owner, December 27, 2026).** Before launch the owner chose to publish every
     open research lead "but the risky ones" rather than leave them for the owner's vote. Item
     108 published only V2 and V3 research records by themselves.
     - **Now** (`researchGate()`, src/server/jobs/research/publish.ts;
       `record.autopublish_research_incident()`, drizzle/0020): a single-source report (V1) is
       published by itself too, labelled on the record as a single-source report and as not yet
       reviewed by an editor, as the news scan's V1 records are. A V2 record whose pages read
       again show fewer than two independent outlets is published as V1, with an editor note
       saying why. A legal step or official finding no source dates is published, its
       description saying so and how it was dated (`undatedSteps()`).
     - **Still held for the owner:** a record that may be one already here, a record whose
       public text or sources name someone, whose sources disagree on the date or give none,
       dated only to a year, read with low confidence or not in full, or whose reading says to
       close it. The leads the owner holds by hand (agency ruled bias out, accounts conflict,
       held for a vote) are left out of the run by id.
     - Every other rule of items 108, 113 and 117 holds: research's own account, its own
       drafts, naming no one.

125. **Search engines index every public record, including those published automatically
     (owner, December 27, 2026).** Until launch every page carried `noindex` (SITE_INDEXING), and
     records published automatically were also left out of the sitemap and marked `noindex`. The
     owner turned indexing on for everything at once. Demo records stay `noindex`. Records
     published automatically keep their label.

126. **The public pages promise only what the project does today (owner, December 27, 2026).**
     The owner asked that anything not true today be removed. Gone from the About, Methodology
     and Report pages: fixed response times (72 hours to reply, 7 days to fix, 48 hours to remove
     identifying details, 7 days after an acquittal, 30-day review reminders), legal notices
     "handled by counsel", the cookie-free analytics line (no analytics script is configured),
     and the "to be completed before launch" paragraph; the policy now carries its effective date. Kept, as the code does them:
     encryption of reporters' contact details and files, photo metadata stripped, two-factor
     sign-in for editors, the 12-month deletion of reporters' personal details, Turnstile. The
     editors' own screens keep the target times as working goals (SLA, src/db/enums.ts). The
     data page now says the versioned release is a copy built once a day, with its date, so its
     count can trail the live one.

## Open questions (**Ask**)

- Organizational home and media lawyer.
- Final project name. (The domain is settled: item 83; the tab icon, item 91.)
- Whether submissions should create drafts directly (item 16).
- A US Muslim population source for per-capita rates (Phase 2 choropleth).
- (Settled, item 93: a record the news scan publishes moves to V2 by itself once two or more
  independent news outlets report it, still labelled until an editor reviews it.)
- Whether the wording on the home page and the methodology about the "verified" counts should say
  that they include records from news reports that no editor has reviewed yet, once two outlets
  report them (item 93); the record pages and lists label each one.
- The reviewer voting system (item 87): who may sign up and how reviewers are vetted; whether
  set-aside records are public; whether votes apply to leads or to drafted records; how editors
  and votes interact.
- (Settled, item 108: a research lead whose record is V2 or V3 and passes every check is published by
  itself, labelled; a V1 one waits for the owner's vote.)
- Whether a copy of an article on Yahoo News, MSN or AOL that names its outlet and carries the
  same headline may stand for the outlet's own page when that page cannot be read (item 106). It
  would count as that outlet, never as a second source.
- Bing's terms for its news RSS, before `NEWS_SCAN_BING` is turned on (item 88): its feeds have
  carried a copyright notice allowing the results only to be shown in an RSS reader for personal,
  non-commercial use (not checked from the build environment, which cannot reach Bing). The scan
  would use them only to find articles, which it reads and cites at the publisher; Bing's pages
  and snippets are never published. Whether that is within the notice, and the same question for
  Google News's feeds, is for the media lawyer.
