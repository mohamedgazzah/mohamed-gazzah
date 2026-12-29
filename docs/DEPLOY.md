# Going live

This takes the app from this repository to a public site. Everything runs on
free plans; the only cost is the domain (about $11 a year for a `.org` at
Cloudflare's at-cost price). Allow about an hour. No terminal is needed except
to generate secrets (step 1) and, later, to make backup keys (step 8).

| Service | Used for | Plan |
| --- | --- | --- |
| Cloudflare | domain and DNS; CDN and DDoS protection in front of the site; Turnstile spam check; R2 storage for evidence files and backups | Free (domain about $11/year) |
| Supabase | PostgreSQL database | Free |
| Vercel | runs the app and the nightly job | Hobby (free) |
| Zoho Mail | the `editors@` mailbox; the other role addresses are its aliases | Forever Free |
| GitHub | the code; archive retries every 5 minutes; daily encrypted backups | Free (public repository) |
| Anthropic (optional) | the morning news scan reads each article with Claude (step 8.5); without it the scan uses a keyword rule | **Paid** per use, about $0.02 an article |

Free-plan limits worth knowing:

- **Supabase Free**: 500 MB of database, two projects. A project is paused after 7 days
  without database activity; the nightly job writes to the database every night, which
  keeps it active. Free projects have no backups you can download, so step 8 sets up your own.
- **Vercel Hobby** is for non-commercial use. If the project takes funding or moves under
  an organization, Vercel expects Pro (**paid**, $20 a month).
- **Cloudflare R2**: 10 GB free. Cloudflare asks for a payment method before turning R2
  on (you will have one on file from buying the domain); use within the free allowance is
  not charged.

Keep a password manager open: you will create about a dozen secrets. Never paste them
into chats, issues or commits.

## 1. Generate the secrets

In Terminal (macOS, Linux, or Git Bash on Windows):

| Values | Command |
| --- | --- |
| `APP_ENCRYPTION_KEY`, `SUBMISSIONS_ENCRYPTION_KEY`, `RATE_LIMIT_SECRET`, `CRON_SECRET` | `openssl rand -base64 32` (run it four times) |
| app database password, public database password, `ADMIN_SETUP_TOKEN` | `openssl rand -hex 24` (run it three times) |

`SUBMISSIONS_ENCRYPTION_KEY` encrypts every uploaded file and submitter detail. Lose it and
they cannot be read again; keep it in the password manager as well as in Vercel.

## 2. Domain (Cloudflare)

1. Create a Cloudflare account and turn on two-factor authentication for it.
2. **Domain Registration → Register Domains**: search for the name, choose `.org`, buy it.
   Cloudflare charges the registry's price with no markup, renewals included, and hides the
   owner's contact details in public WHOIS by default. Avoid `.us`: its rules forbid that
   privacy, so the registrant's name and address would be public.
3. The domain appears in the account with Cloudflare's DNS already in charge.

## 3. Database (Supabase)

1. At supabase.com, create a **New project**: name `the-record`, generate a strong database
   password (save it), region **East US (North Virginia)**, next to Vercel's default region.
2. **Database → Extensions**: enable `postgis` and `pg_trgm`, keeping the suggested
   `extensions` schema.
3. **Project Settings → Data API**: the app does not use it. Leave only `public` in the
   exposed schemas (the default); if the page offers to turn the Data API off, do.
4. **Connect** (top of the dashboard) → connection string → **Session pooler**. Copy the URI
   and put your database password in it. This is `MIGRATION_DATABASE_URL`:

   ```
   postgresql://postgres.<project-ref>:<database password>@aws-0-us-east-1.pooler.supabase.com:5432/postgres
   ```

   Copy the host exactly as shown (it may read `aws-1-…`).
5. Build the two runtime connection strings from the same host, with port **6543** (the
   transaction pooler) and the two passwords from step 1:

   ```
   DATABASE_URL=postgresql://record_app.<project-ref>:<app password>@<same host>:6543/postgres
   PUBLIC_DATABASE_URL=postgresql://record_public.<project-ref>:<public password>@<same host>:6543/postgres
   ```

   You do not create these roles. The first deploy creates them and gives them these
   passwords (`npm run db:migrate` does it, storing only a SCRAM verifier).
6. **Project Settings → Database → SSL Configuration**: download the certificate and turn on
   **Enforce SSL**. The certificate file's contents are `DATABASE_CA_CERT`. Production always
   connects with TLS and verifies the server; without this certificate the deploy stops with
   "self-signed certificate in certificate chain". Do not add `?sslmode=` to the URLs.

Never set `record.allow_demo` on this database: it is what lets demo records show, and only
local and test databases use it.

## 4. Files, spam check and email (Cloudflare)

**Evidence storage (R2).**

1. **R2 Object Storage**: add a payment method if asked, then create two buckets,
   `record-evidence` and `record-backups` (location Automatic, Standard storage). Leave both
   private: no public access, no custom domain.
2. **R2 → Manage API tokens → Create API token**: permission **Object Read & Write**,
   applied to `record-evidence` only. Copy the access key ID and secret. The account ID is on
   the R2 overview page.

   ```
   STORAGE_DRIVER=s3
   S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
   S3_REGION=auto
   S3_BUCKET=record-evidence
   S3_ACCESS_KEY_ID=...
   S3_SECRET_ACCESS_KEY=...
   ```

   Files are encrypted with `SUBMISSIONS_ENCRYPTION_KEY` before upload, so the bucket only ever
   holds ciphertext. (Supabase Storage works too: enable its S3 connection, create a private
   bucket and use `https://<project-ref>.supabase.co/storage/v1/s3` with the project's region.)

**Spam check (Turnstile).**

3. **Turnstile → Add widget**: hostname your domain, mode **Managed** (the report form shows it
   only when Cloudflare needs an interaction). Copy the site key and secret key into
   `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. Never set `TURNSTILE_DISABLED` in
   production; the app refuses it there.

**Role addresses (Zoho Mail).** The site lists `editors@`, `corrections@`, `privacy@` and
`legal@` at your domain (`src/lib/site.ts`), never personal addresses. The site itself sends no
email: the report form stores submissions in the database and only shows these addresses as links.

4. At zoho.com/mail, sign up for the free plan with your own domain and create the user `editors`.
   Set its sender name to the publisher's name (The Record), not a person's, since the editors are
   anonymous.
5. Add `corrections`, `privacy` and `legal` as aliases of `editors` before changing any mail record,
   so no mail to them is lost.
6. In Cloudflare DNS, add Zoho's verification TXT record and its DKIM record, replace the MX records
   with Zoho's (`mx.zoho.com` 10, `mx2.zoho.com` 20, `mx3.zoho.com` 50), and replace the SPF record with
   `v=spf1 include:zohomail.com ~all`. Keep a single SPF record: two make the check fail. Turn
   Cloudflare Email Routing off. A DMARC record is not set yet.
7. Send a test to each of the four addresses, and one from `editors@` to an outside inbox, and check
   that it passes SPF and DKIM.

Mail is read in Zoho, on the web or in its phone app; the free plan neither forwards nor works with
other mail apps.

## 5. The app (Vercel)

1. At vercel.com, sign up with GitHub (Hobby). **Add New → Project** and import
   `mohamedgazzah/mohamed-gazzah`, letting Vercel's GitHub app see that repository.
2. Framework: Next.js (detected). Leave the build settings alone: `vercel.json` runs
   `npm run build:vercel` (the runtime check, migrations, the no-demo check, then the build) and skips preview
   deployments (see [Preview deployments](#preview-deployments)). Node.js 22 comes from
   `package.json`.
3. **Environment variables**: paste this block into the first field (Vercel splits a pasted
   `.env` into variables), with your values:

   ```
   APP_ENV=production
   NEXT_PUBLIC_SITE_URL=https://your-domain.org
   MIGRATION_DATABASE_URL=
   DATABASE_URL=
   PUBLIC_DATABASE_URL=
   APP_ENCRYPTION_KEY=
   SUBMISSIONS_ENCRYPTION_KEY=
   RATE_LIMIT_SECRET=
   CRON_SECRET=
   ADMIN_SETUP_TOKEN=
   NEXT_PUBLIC_TURNSTILE_SITE_KEY=
   TURNSTILE_SECRET_KEY=
   STORAGE_DRIVER=s3
   S3_ENDPOINT=
   S3_REGION=auto
   S3_BUCKET=record-evidence
   S3_ACCESS_KEY_ID=
   S3_SECRET_ACCESS_KEY=
   ```

   Then add `DATABASE_CA_CERT` on its own: the whole certificate, `BEGIN` and `END` lines
   included. Leave `SITE_INDEXING` unset until launch (step 9). Optional:
   `WAYBACK_ACCESS_KEY`/`WAYBACK_SECRET_KEY` from archive.org/account/s3.php (higher archiving
   limits), and `NEXT_PUBLIC_ANALYTICS_SCRIPT`/`NEXT_PUBLIC_ANALYTICS_SITE_ID` for Plausible or Umami.
4. **Deploy.** The first build creates the schemas, the database rules and the two roles,
   checks there is no demo data, and builds the site. If it fails, the build log says why
   (see [Troubleshooting](#troubleshooting)). Open the project's `.vercel.app` address to look
   around before the domain is connected. It is public, but marked noindex until launch.

## 6. Connect the domain

1. Vercel → the project → **Settings → Domains**: add `your-domain.org` and
   `www.your-domain.org` (redirecting to the first). Vercel shows the DNS records to create.
2. Cloudflare → your domain → **DNS → Records**: create exactly those records with proxy
   status **DNS only** (grey cloud). Wait until Vercel shows the domain as valid with a
   certificate (minutes).
3. Cloudflare → **SSL/TLS**: set the mode to **Full (strict)**. Then switch both records to
   **Proxied** (orange cloud). Cloudflare now sits in front of Vercel as the specification asks
   (caching, DDoS protection, Under Attack mode). Vercel may show a notice that the domain is
   behind a proxy; that is expected. In the Vercel domain list, set the project's `.vercel.app`
   domain to redirect to your domain, so visitors always come through Cloudflare. (The app reads
   the visitor's address from `CF-Connecting-IP` only when a request really arrived from
   Cloudflare, and stores only an HMAC of it.)
4. Cloudflare → **Security → WAF → Rate limiting rules** (the free plan allows one): limit
   `POST` requests to `/report` and `/admin/login`. Know where **Under Attack mode** is (the
   domain's overview or security settings) for harassment campaigns. If you ever turn the
   proxy off, Vercel's Firewall has its own Attack Challenge Mode.

## 7. The first admin

Open `https://your-domain.org/admin/setup`, enter `ADMIN_SETUP_TOKEN`, your name, the email you
will sign in with (it is never shown publicly) and a password. You go straight to two-factor
setup: scan the code with an authenticator app. The setup page disappears for good once an
account exists; you can then delete `ADMIN_SETUP_TOKEN` from Vercel. Add the other editors under
**Users**; each enrolls two-factor authentication at first sign-in.

From a terminal instead: `npm run admin:create -- --email you@example.org --name "Your Name"`
with `DATABASE_URL` and `DATABASE_CA_CERT` set prints a one-time temporary password.

**While yours is the only account that can review** (no other active editor, senior editor or
admin), you can approve and publish your own records: one-editor mode (DECISIONS.md, item 86).
Each record published that way says "Reviewed and published by one editor." on its page and is
marked `single_editor_review` in the data; **Users** shows whether the mode is on. Adding a second
editor, senior editor or admin ends it at once, with nothing to switch: from then on every record
needs a second editor's approval again, and an approval you gave your own work before then no
longer publishes it (withdraw the record from review and submit it again for the second editor).

## 8. Scheduled jobs and backups (GitHub)

The repository is public, so GitHub Actions costs nothing. Vercel's cron already runs the
nightly job (dataset release, retention, an archiving pass); new sources are archived right
after each save.

1. GitHub → the repository → **Settings → Actions → General**: allow actions.
2. **Archive retries every 5 minutes.** Settings → **Secrets and variables → Actions**: secrets
   `SITE_URL` (`https://your-domain.org`) and `CRON_SECRET` (same value as in Vercel); variable
   `ENABLE_SCHEDULED_JOBS` = `true`. This runs `.github/workflows/scheduled-jobs.yml`. Its calls
   go through Cloudflare, which gives up on a request not answered within 100 seconds (HTTP 524),
   so each job answers sooner: archiving, the release and retention within 60 seconds, and the
   news scan in passes of 85 seconds (`?budget=85`), called again while articles wait.
3. **Daily encrypted backups** (`.github/workflows/backup.yml`, `scripts/backup.sh`):
   1. On your computer, install [age](https://age-encryption.org) (`brew install age`, or
      `winget install FiloSottile.age`) and run `age-keygen -o record-backup-key.txt`. It prints
      a public key starting `age1`. Keep the key file offline, in the password manager and on a
      USB stick: it is the only way to read the backups.
   2. Cloudflare R2: create an API token with **Object Read & Write** on `record-backups` only,
      and on that bucket add a lifecycle rule that deletes objects after 35 days.
   3. GitHub secrets: `BACKUP_DATABASE_URL` (the session pooler URL from step 3.4),
      `DATABASE_CA_CERT`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`. Variables:
      `BACKUP_AGE_RECIPIENT` (the `age1…` key), `BACKUP_S3_ENDPOINT`
      (`https://<account-id>.r2.cloudflarestorage.com`), `BACKUP_S3_BUCKET` (`record-backups`),
      `ENABLE_BACKUPS` = `true`.
   4. **Actions → Database backup → Run workflow** once. A `record-<date>.dump.age` file
      appears in the bucket; after that it runs daily.
4. **Restore** (and test it every quarter in a scratch Supabase project, noting the date):
   1. New project; enable `postgis` and `pg_trgm` as in step 3.2.
   2. SQL editor: `CREATE ROLE record_app NOLOGIN; CREATE ROLE record_public NOLOGIN;`
   3. Download a backup from R2, then
      `age --decrypt -i record-backup-key.txt record-<date>.dump.age > record.dump` and
      `pg_restore --no-owner --dbname "<the new project's session pooler URL>" record.dump`.
   4. Point the three Vercel URLs at the new project and redeploy (or run `npm run db:migrate`
      with them): it restores the roles' settings and passwords.

5. **Morning news scan** (`src/server/jobs/news/`). Every morning, about 6 a.m. Eastern,
   Vercel's cron calls `/api/jobs/news-scan` (a pass of up to five minutes); with step 8.2
   done, this workflow reads anything left at 10:45 UTC, in passes that each answer within 85
   seconds through Cloudflare (`?collect=0&budget=85`: an article's page gets 10 seconds, each
   Claude call is cut to end in time, and an article that times out is read by the next pass),
   repeated, up to 30 times, until nothing waits. The first pass collects new articles from eight Google
   News searches, the same eight limited to Reuters and the Associated Press, GDELT's news index
   (one query over US outlets, then one over Reuters and AP), and CAIR's press releases, all
   free with no account or key; each pass reads what is waiting and sends possible incidents to
   **Admin → Leads**. GDELT and CAIR link to the article itself, so Claude reads the whole
   article (unless the site refuses automated reading, as Reuters may), and those articles are
   read first. Google News links are redirects the scan cannot follow (it never calls Google to
   decode them), so it looks each headline up in GDELT first, and reads the publisher's own
   article when GDELT has it (step 8.5.10); otherwise Claude sees only the headline and a snippet:
   such an item can become a lead, or join one, but is never published (step 8.5.4), and on a busy
   morning these wait for a later pass. Bing News searches are built but **off**,
   pending a legal review of Bing's terms for its feeds (step 8.5.3). Readings judged not
   relevant, roundups and incidents outside the United States are closed without reaching the
   inbox (step 8.5.7), and an article about an incident already on the site is added to that
   record or becomes an update lead naming it (step 8.5.7). Articles that report the same incident
   share one lead, which cites them all (step 8.5.10). Unless you turn on publishing from news
   reports (step 8.5.4), it never drafts, edits or publishes a record.
   1. With no setup it uses a keyword rule (a Muslim target and an incident word in the
      headline). To have Claude read each article against the inclusion criteria instead,
      create an API key at [console.anthropic.com](https://console.anthropic.com) and set a
      monthly spend limit there. In Vercel → Settings → Environment Variables (Production), add
      `ANTHROPIC_API_KEY` and redeploy.
   2. Cost (**paid**, billed by Anthropic per use): about $0.02 an article with the default model,
      Claude Opus 5.5 at low effort with its instructions cached, and up to about $0.03 for an
      article that is also compared with a record or an open lead, or a Google News item read in
      full at its publisher (step 8.5.10 itemizes it). At 30 new articles a day that is roughly
      $15–25 a month. `NEWS_SCAN_MODEL=claude-haiku-5-5` costs about a twentieth as
      much, with less careful judgments; editors still read everything it passes on. The scan
      log shows the tokens used and their cost over the last 7 days.
   3. Options: `NEWS_SCAN_MAX_LEADS_PER_DAY` (default 40), `NEWS_SCAN_EXTRA_FEEDS`
      (comma-separated RSS or Atom addresses, for example a state civil rights office's press
      releases), `NEWS_SCAN_BLUESKY_ACCOUNTS` (Bluesky accounts to follow, step 8.5.8),
      `NEWS_SCAN_AI=off` (keyword rule even with a key). `NEWS_SCAN_BING=on` adds the
      same eight searches on Bing News, whose items link to the article itself; leave it unset
      until a lawyer has confirmed that Bing's terms for its feeds allow this use (DECISIONS.md,
      item 88). Unset, or any other value, and no request is made to Bing.
   4. **Publishing from news reports** (off by default; DECISIONS.md, item 84). Add
      `NEWS_AUTOPUBLISH=on` and redeploy, and the scan publishes a likely incident straight away
      instead of only making a lead. `NEWS_AUTOPUBLISH_MAX_PER_DAY` caps how many it publishes in
      any 24 hours (default 10; a value that is not a whole number publishes none). It needs the
      Anthropic key: the keyword rule never publishes. A reading is published only when all of
      these hold, and otherwise stays a lead exactly as before (a new incident that was not
      published says why in its note in the scan log):
      - the article came from a news search (not an organization feed) and its page was read,
        not just the feed's snippet (in practice, an article found through GDELT, a Google News
        headline whose publisher's own article GDELT gave included, step 8.5.10, or Bing when on);
      - Claude judged it a new incident (never an update to a known case) with high confidence;
      - the reading gives the incident date (2020 or later, not in the future), the state, at
        least one incident type, the target, at least one anti-Muslim element and the severity,
        and a date for any legal step it reports;
      - no record is already in the same state (and city) within a week of that date;
      - the public title and two-to-four-sentence summary, which the model writes separately to
        be published, name no one (checked against every person the article names; the headline
        and the address must name no one either) and say "allegedly" about anyone accused;
      - the daily cap is not reached.

      The record cites the article as its first source (archived like any other), names no one,
      and starts as a single-source (V1) report, outside the verified counts. Further reports of the
      same incident are added to it as sources (step 8.5.7); once two or more independent news
      outlets are among them it becomes V2 (independently reported) and joins the verified counts.
      Either way its page, every list and the printable report say **"From news reports; not yet
      reviewed by an editor."**, the downloads mark it `auto_published`, and its page is kept out
      of search engines. Editors find these records under **Records → Published from
      news, not reviewed** (also a tile on the dashboard). To confirm one, check it against the
      article, fix what needs fixing (at least the map position), save and submit it; once it is
      approved (by a second editor, or by you while you are the only editor, step 7) and
      published, the label goes away. A senior editor can
      unpublish it at once, then exclude it, like any record. Turning the setting off stops new
      publications; records already published keep their label until reviewed.
   5. After the first morning, open **Admin → Leads → Morning news scan**: what it found, the
      leads it made, and what it skipped, with the model's reason. If nothing was found and the
      job answered 502 (Vercel → Logs, or the workflow run), no source could be reached. A
      source that failed is listed in the job's answer under `feedErrors` and in Vercel's logs
      (`[news-scan] sources failed`), for example `gdelt` with `HTTP 429 (4 tries)` or a timeout
      (GDELT gets 30 s a request and is asked again, its two queries 6 s apart, for up to 90 s in
      all), or, with Bing on, a `bing-…` search with `Not an RSS or Atom feed` or `No article
      address in Bing’s links` if Bing stops serving its feed to the server or changes its links.
      The other sources carry on either way.

      If the job answers 502 with `aiError` (for example `authentication_error: invalid x-api-key`,
      also in Vercel's logs), the Anthropic API refused the key or its permissions, or the model in
      `NEWS_SCAN_MODEL` does not exist. The pass then stops reading at once: nothing is sent to the
      inbox unread and no article loses a try. Fix the key or the model and redeploy; the next
      pass reads everything that waited. Articles that an earlier version sent to the inbox unread
      in that case (a lead whose scan note is only a `401` or `403` error) are read again the same
      way, and their leads get the reading (or are published from it, step 8.5.4), unless an editor
      has already triaged them.
   6. To run a pass by hand: Actions → Scheduled jobs → Run workflow → `news-scan`, or
      `npm run news:scan` locally against the database in `.env`.
   7. **More coverage, fewer leads** (DECISIONS.md, items 93–95; needs the Anthropic key). Nothing
      to set up:
      - When an article lands in the same state and city as a record within a week, Claude is asked
        a second question: does it report that same incident? Only a clear answer counts. If the
        record is one the scan published and no person has edited, reviewed or published, the
        article is added to it as a further source, with its outlet, headline, address and date,
        cited on the summary sentences it also reports, and the record is republished (still
        labelled; its change log says "Updated automatically: …"). With two or more independent news
        outlets among its sources the record becomes **V2**. A wire story (AP, Reuters, AFP) carried
        by several outlets counts once, as the agency. Any other record is never changed: the
        article becomes an **update lead** in the inbox with the record already named on it. (A
        report of the scan's own record that could not be read in full, a Google News headline
        say, is closed as a duplicate of it instead.) Each comparison costs about $0.01 more for
        that article.
      - Readings judged **not relevant**, whatever the confidence, **roundups** of headlines, and
        incidents **outside the United States** are closed without reaching the inbox: as leads with
        status Out of scope, triaged by the news scan, their reason starting "Closed automatically
        by the news scan:", kept for checking. Clearly irrelevant articles stay in the scan log, as
        before. Each pass also closes, the same way, open scan leads left in the inbox whose reading
        says so; the first pass after this change does it, later ones find none.
      - The scan log lists articles added to a record ("Added to a record") and closed ones ("Closed
        automatically"); the job's answer counts them (`attached`, `closed`, `cleaned`).
      - Claude now fills in every field of a record the article states. If Vercel's logs say `the
        API would not compile the full reading`, the scan carries on with a shorter reading (no
        statements, legal steps, county, end date or counts); tell the developers.
      - **Investigating agency and official finding** (DECISIONS.md, item 97; migrations 0010–0011,
        applied by the deploy; nothing to set). Each record shows the agencies investigating it and
        what authorities say about a bias motive, each statement a dated event on its legal timeline.
        A later news report that dates a new official finding of a record the scan published is added
        to it with the finding (its change log says so); one the scan may not add by itself (undated,
        with another legal step, or reversing a finding of bias) becomes an update lead. Records
        published before keep what they say: "No statement", or a hate-crime finding without a date
        when they record a hate-crime charge or the "official finding" indicator. With the shorter
        reading above there are no dated steps, so a reading that states a finding is not published
        by itself: it becomes a lead, which dates the finding by the article.
   8. **Bluesky** (optional, free; DECISIONS.md, item 93). To follow the public posts of
      organizations and public figures, add `NEWS_SCAN_BLUESKY_ACCOUNTS` with their handles,
      comma-separated (for example `cair.com,cairny.bsky.social`), and redeploy. Each pass reads
      their posts of the last 36 hours from Bluesky's public API (no account or key). A post that
      links to an article gives the article, read like a GDELT link; a post with no link is a
      statement, which can be added to a matching record as a source or become a lead, but never
      publishes a record. Only posts that name a Muslim target and an incident are read by Claude.
      Check each handle on bsky.app first: an account that does not exist shows in `feedErrors` as
      `bluesky:@handle`.
   9. **Backfill of past news** (one time; **paid**, about $0.02–0.03 an article read, plus about
      $0.01 for each comparison with a record; at the default cap of 1,500 articles roughly
      $35–45). It searches the last 90 days, a day at a time (GDELT with start and end times, Google
      News with `after:`/`before:` dates, and the Bluesky accounts), then reads what it found, full
      articles before Google News headlines, the same way as the morning scan: closing, adding to
      records, leads, and, with `NEWS_AUTOPUBLISH=on`, publishing. It needs the Anthropic key. Its
      limits, apart from the morning scan's: `NEWS_BACKFILL_MAX_ARTICLES` (default 1500, the cost
      cap; unread articles are kept in the scan log) and `NEWS_BACKFILL_MAX_PUBLISH` (default 200
      records in all). To run it, either
      - Actions → Scheduled jobs → Run workflow → `news-backfill` (days: 90). It calls the job chunk
        after chunk until the run is done, which takes one to two hours; if it stops, run it again
        and it carries on where it stopped; or
      - call it yourself, again and again until it answers `"done": true`:

        ```
        while true; do
          out=$(curl -s --max-time 100 -H "Authorization: Bearer $CRON_SECRET" "https://your-domain.org/api/jobs/news-backfill?days=90")
          echo "$out"
          echo "$out" | grep -q '"done":true' && break
          sleep 2
        done
        ```

      Each call answers within about 85 seconds, under Cloudflare's 100-second limit, so it works
      through the proxied domain: articles are read only while one can still end in time, each
      page gets 10 seconds and each Claude call is cut to end by the answer. It answers 409 while another call is still working (wait a
      minute), 503 without the Anthropic key, and 502 if the key is refused. It is done once: a
      call after that only reports the finished run. `?restart=1` sets the last run aside and
      starts a new one: articles the old run found but had not read are read by the new one, and
      articles already read are not read again. Locally: `npm run news:backfill`.
   10. **One incident, one lead** (DECISIONS.md, item 98; needs the Anthropic key). Nothing to set
       up. Several outlets reporting one attack used to make several unconnected leads, and a
       follow-up that does not repeat the place (a vigil, an honor for the victims) could not be
       made into a record at all ("the article does not say where in the United States it
       happened"). Now:
       - **Google News headlines are looked up in GDELT.** Before a Google News item is read, its
         headline (without the outlet Google News adds) is asked of GDELT's news index as an exact
         phrase, a few days either side of its date: one free query, sent in turn with every other
         GDELT request (one every 6 seconds). A result is taken only when its title matches the
         headline closely and it is from the outlet Google News named (its domain, or the page's
         own site name); that page is then read in full like a GDELT article, and the lead and the
         record cite the publisher's own address. Otherwise it is read from its headline as before,
         and its note in the scan log says why ("Read from its Google News headline: GDELT has no
         article with this headline."). The job's answer counts these as `resolved`. In an
         85-second pass only the first few lookups fit (about three); a Google News item
         whose turn would come too late waits for the next pass without losing a try.
       - **Each reading is given the incidents already known**: up to eight records on the site
         and open leads, chosen by date, place and wording (plus the two most serious recent ones),
         and the reading names the one the article reports, follow-ups included.
       - **Reports of one incident share one lead.** An article that reports an open lead's incident
         (asked as the second question of step 8.5.7, with that lead among the incidents compared)
         joins that lead instead of making its own: the scan log notes "Another report of the
         incident of lead LEAD-…", the job's answer counts it as `grouped`, and the inbox lists the
         lead once, with "N news reports of this incident". The lead page lists every report
         (outlet, headline and link, date, read in full or headline only, found through Google
         News), and the record put to the vote cites all of them: it is built from the best-informed
         report, and every other is added as a further source with what it adds, in the order they
         were published: its legal steps (from the incident on, each with the agency that took it),
         every agency it names, each official finding that changes what the record says, dated (step
         8.5.7), its statements and the facts the first leaves out. A report read from its headline
         alone is cited by outlet, headline, link and date, and the editor notes say it was not read
         in full; it does not count toward V2, which takes two independent outlets read in full. A
         lead with several reports goes to the editors and is never published by itself. Reports of
         a record already on the site are added to it as in step 8.5.7.
       - **Regrouping at the start of each pass**: open leads the scan made, and leads it closed for
         want of a place in the United States, are compared once with the known incidents they may
         report (in their state, or, with no state, by wording); a clear match joins the two leads
         (the better-informed keeps the articles, and the other is closed as a duplicate, "Closed
         automatically by the news scan: Another report of the incident of lead …"), or names the
         record it reports for the vote. A lead is compared again only when an incident it was not
         compared with appears. Leads an editor has triaged are never touched. At most 8 comparisons
         in the morning's first pass and 2 in each 85-second pass, so the first mornings after this
         change work through the leads already in the inbox. The job's answer counts them as
         `regrouped`.
       - **Cost**: GDELT is free. The list of known incidents adds about 500 tokens to each reading,
         about $0.002 an article. A comparison costs about $0.01, now also when the article is near
         an open lead or names a known incident. A Google News item read in full at its publisher
         costs about $0.005–0.01 more for the page's text than its headline did. In all about $0.02
         an article, up to about $0.03; regrouping adds at most 8 comparisons a morning (about
         $0.08) plus 2 for each further pass, and none once every lead has been compared.

   11. **Prepared updates** (DECISIONS.md, item 100; needs the Anthropic key; **paid**, about
       $0.30–1 an update: a reading and a comparison for each article found, at most 12, and one
       long rewrite). Nothing to set up. A published record, live or unpublished, can be read
       again from its sources and the coverage found since, and written again whole, for an
       editor to read field by field and approve or discard. An editor starts it from the record's
       page ("Prepare an update", with up to five article addresses to read as well); the
       update's page carries it on while it is open, and its cost is shown there. The job does
       the same as the news scan's account, called again and again until it answers
       `"next": "done"` (the loop also stops on an answer without `next`, an error):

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

       Each call answers within about 80 seconds, under Cloudflare's limit, and carries on from
       where the last stopped: the record's sources read again, Google News and GDELT searched
       from three days before the incident to now, the articles found read and compared with the
       record, then the record written again. The rewrite runs after the call's answer, within
       the function's 300 seconds: meanwhile the job answers `"next": "wait"` (call again in about
       15 seconds). `urls` is optional; `&restart=1` sets an open one aside and starts again. It
       answers 400 for a bad id or address, 404 for an unknown record, 409 for one that cannot
       have an update (never published, combined into another, excluded), 503 without the
       Anthropic key, and 502 if it stopped: a preparation that failed says why in its `message`,
       and calling again prepares it anew; after an error (`error`), calling again carries on. The
       leads inbox lists the updates ready for a vote. Nothing in the record changes until an
       editor approves one.

## 9. Launch

Until launch every response carries `X-Robots-Tag: noindex` and robots.txt does not list the
sitemap, so the site stays out of search engines while it is being prepared. When the
checklist below is done, set `SITE_INDEXING=on` in Vercel and redeploy. The owner launched on
December 27, 2026 (DECISIONS.md, items 125 and 126).

- [ ] `npm run check:no-demo` passes against production (every deploy runs it).
- [ ] The final name in `src/lib/site.ts`; the role addresses forward to a monitored inbox.
- [x] About page and privacy policy completed, promising only what the project does today
      (DECISIONS.md, item 126). The owner decided on December 27, 2026 that no review by counsel,
      a media lawyer or an IRB is needed before launch.
- [ ] 50 seed records drafted, reviewed and published: approved by a second editor, or, while
      there is only one editor, by that editor and marked "Reviewed and published by one editor."
- [ ] Every editor has two-factor authentication (Users shows "on").
- [ ] A backup has been restored into a scratch project once.
- [ ] Turnstile, the scheduled jobs and the Cloudflare rules are in place.

## Preview deployments

Vercel builds every branch pushed to GitHub. A preview build would run migrations against the
database named in the Preview variables, and Vercel's import screen gives Preview the same
values as Production. So `scripts/vercel-ignore.mjs` skips previews ("Canceled by Ignored Build
Step"). To use them, create a second Supabase project (the free plan allows two), set the
Preview variables to it, never to production's, and add `ENABLE_PREVIEW_DEPLOYMENTS=true` for
Preview.

## Troubleshooting

| Build log says | Fix |
| --- | --- |
| `self-signed certificate in certificate chain` | `DATABASE_CA_CERT` is missing or is not the project's certificate. |
| `password authentication failed for user "postgres"` | The database password in `MIGRATION_DATABASE_URL` is wrong. |
| `Tenant or user not found` | The user name lacks `.<project-ref>`, or the host is not the one Supabase shows. |
| `This connection string is for "…"; it must use the record_app role` | `DATABASE_URL` (or `PUBLIC_DATABASE_URL`) names the wrong role. |
| `Give record_app a password of at least 16 characters` | Use the `openssl rand -hex 24` values in the URLs. |
| `Demo data found` | Demo data was seeded into production. Never run `db:seed` there; restore a backup or start a new project. |
| `Skipping this preview deployment` | Expected for branches other than the production branch. |

## Upgrades and schema changes

1. Edit `src/db/schema.ts`; run `npm run db:generate` to create a migration.
2. New tables need explicit grants and row-level security, as in `drizzle/0002_rules.sql`
   (the public role should only ever get views in `record_public`).
3. If you add a column to the public view, document it in `PUBLIC_FIELD_DOCS` (the type
   check fails otherwise) and run `npm run dictionary`.
4. Run `npm test` and `npm run test:e2e`, then push to the production branch; the deploy
   applies the migration.
