/**
 * A one-time scan of past news (DECISIONS.md, item 93): the last 90 days, so
 * incidents reported before the morning scan began are found too. It runs in
 * short chunks, each answering in under about 90 seconds, so a call through
 * Cloudflare (which cuts a proxied request at 100 s) always gets its answer.
 * The run is kept in record.news_backfills, so every call carries on where
 * the last one stopped:
 *
 *  1. collect: first the Bluesky accounts' posts over the whole range, then
 *     one UTC day at a time from the newest back, GDELT with explicit start
 *     and end times (a day GDELT fills, 250 articles, is asked again in two
 *     halves) and the Google News searches with after:/before: dates;
 *  2. read: the run's articles, those with their own address first (Google
 *     News headlines last), with the morning scan's steps (readArticles in
 *     ./scan.ts): closed without an editor, added to a record already here,
 *     an update lead, a lead, or (with NEWS_AUTOPUBLISH=on) published;
 *  3. done: when nothing is left to read, or the run has read
 *     NEWS_BACKFILL_MAX_ARTICLES articles (the cost cap, default 1500; any
 *     left are kept, unread, in the scan log).
 *
 * Its articles, leads and publications are its own: they do not use the
 * morning scan's daily lead and publishing limits, and it may publish at most
 * NEWS_BACKFILL_MAX_PUBLISH records (default 200) in all. It needs the model:
 * without one it does nothing.
 */
import 'server-only'
import { and, count, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm'
import { adminDb, type AdminTx } from '@/db/admin'
import { newsBackfills, newsCandidates } from '@/db/schema'
import { autopublishSettings } from '@/lib/auto-publish'
import { MAX_BACKFILL_DAYS, backfillSettings, type BackfillStats } from '@/lib/news-backfill'
import { audit } from '@/server/admin/audit'
import { DEFAULT_SCAN_MODEL, type CallLimits, type ScanClient } from './assess'
import { blueskyAccounts, fetchBlueskyPosts, handleDomain, postToItem } from './bluesky'
import { GDELT_POLICY, USER_AGENT, dedupe, fetchFeeds, type FeedItem, type GdeltPolicy, type SearchWindow } from './feeds'
import { addCandidates, emptyResult, publishedByBackfill, readArticles, scanClientFromEnv, searchFromEnv, waitingCount, type ReadScope, type ScanResult } from './scan'
import { sitemapCache } from './sitemap'
import { isDailyLimit } from './spend'
import type { SearchClient } from './websearch'

const DAY_MS = 86_400_000
/** A chunk answers within this, so a call through Cloudflare (100 s) gets its answer. */
export const CHUNK_MS = 85_000
/** A window is collected only with at least this much of the chunk left (GDELT may take up to a minute). */
const WINDOW_MIN_MS = 40_000
/** The longest one article may take in a chunk: its page (10 s), the reading and a comparison, each capped below and cut to end by the chunk's answer. */
const BACKFILL_CALL_MS = 60_000
/** A backfill's model calls answer in time for the chunk, without the SDK's own retry (the article is tried again later). */
export const BACKFILL_CALL_LIMITS: CallLimits = { timeoutMs: 25_000, maxRetries: 0 }
/** Pages of 100 posts per Bluesky account over the range. */
const BLUESKY_MAX_PAGES = 10
/** A chunk holds the run this long at most; a chunk that dies frees it by then. */
const LEASE_SECONDS = 150

export type BackfillOptions = {
  /** Days back from today when a run starts (default and most: 90). */
  days?: number
  /** Start a new run even if one is unfinished, which is then set aside as done. */
  restart?: boolean
  fetchImpl?: typeof fetch
  /** The Anthropic client. Default: one from ANTHROPIC_API_KEY. Without one the backfill does nothing. */
  client?: ScanClient | null
  model?: string
  /** The web search for Google News items' own articles; default one from ANTHROPIC_API_KEY, unless `client` is given. */
  search?: { client: SearchClient; model: string } | null
  now?: () => Date
  /** Epoch milliseconds by which the chunk answers (default: now + CHUNK_MS). */
  deadline?: number
  concurrency?: number
  gdelt?: Partial<GdeltPolicy>
  /** Default NEWS_AUTOPUBLISH; never without a model. */
  autopublish?: boolean
  /** Default NEWS_BACKFILL_MAX_ARTICLES and NEWS_BACKFILL_MAX_PUBLISH, when a run starts. */
  maxArticles?: number
  maxPublish?: number
  limits?: CallLimits
  env?: NodeJS.ProcessEnv
}

type Run = typeof newsBackfills.$inferSelect

export type BackfillResult = {
  job: 'news-backfill'
  ok: boolean
  /** Another chunk holds the run: try again in a minute. */
  busy: boolean
  /** Why nothing could be done (no model), or why the model stopped this chunk (`aiError`). */
  error: string | null
  aiError: string | null
  backfillId: string | null
  phase: 'collect' | 'read' | 'done'
  done: boolean
  range: { start: string; end: string } | null
  /** The newest day not yet collected ends here; collection is done when it reaches the range's start. */
  cursor: string | null
  /** What this chunk did. */
  chunk: {
    windows: number
    found: number
    added: number
    read: number
    leads: number
    closed: number
    attached: number
    published: number
    skipped: number
    failed: number
    retrying: number
    /** Articles that joined another article's lead as reports of its incident, and Google News items read at their publisher's own address. */
    grouped: number
    resolved: number
    stoppedAt: ScanResult['stoppedAt'] | 'collecting'
    feedErrors: { feed: string; error: string }[]
  }
  /** The run so far. */
  totals: BackfillStats & { articlesRead: number; maxArticles: number; publishedRecords: number; maxPublish: number; waiting: number }
  /** New and updated records' sources, to be archived. */
  publishedRecords: { id: string; sourceIds: string[] }[]
  updatedRecords: { id: string; sourceIds: string[] }[]
}

const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))

/**
 * The unfinished run; else the last one, finished (a backfill is done once:
 * calling again only reports it); else, or with `restart`, a new one over the
 * last `days` days, in whole UTC days up to the end of today.
 */
async function currentRun(opts: { days: number; restart: boolean; now: Date; maxArticles: number; maxPublish: number }): Promise<Run> {
  // One call at a time decides, so two calls at once never start two runs.
  return adminDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('record.news_backfill'))`)
    const [open] = await tx.select().from(newsBackfills).where(ne(newsBackfills.phase, 'done')).orderBy(desc(newsBackfills.createdAt)).limit(1)
    if (!opts.restart) {
      if (open) return open
      const [last] = await tx.select().from(newsBackfills).orderBy(desc(newsBackfills.createdAt)).limit(1)
      if (last) return last
    }
    const end = new Date(startOfUtcDay(opts.now).getTime() + DAY_MS)
    const start = new Date(end.getTime() - opts.days * DAY_MS)
    const [run] = await tx
      .insert(newsBackfills)
      .values({ rangeStart: start, rangeEnd: end, cursor: end, maxArticles: opts.maxArticles, maxPublish: opts.maxPublish, stats: {} })
      .returning()
    if (opts.restart) {
      // The runs set aside: done, and the articles they found but did not read are read by the new one.
      const old = await tx
        .update(newsBackfills)
        .set({ phase: 'done', finishedAt: new Date(), updatedAt: new Date(), leaseUntil: null })
        .where(and(ne(newsBackfills.phase, 'done'), ne(newsBackfills.id, run!.id)))
        .returning({ id: newsBackfills.id })
      if (old.length) {
        await tx
          .update(newsCandidates)
          .set({ backfillId: run!.id, status: 'pending', claimedAt: null })
          .where(and(inArray(newsCandidates.backfillId, old.map((o) => o.id)), inArray(newsCandidates.status, ['pending', 'working'])))
        for (const o of old) await handOn(tx, o.id)
      }
    }
    return run!
  })
}

/** Holds the run for this chunk; false when another chunk holds it. */
async function lease(id: string): Promise<boolean> {
  const rows = await adminDb()
    .update(newsBackfills)
    .set({ leaseUntil: sql`now() + make_interval(secs => ${LEASE_SECONDS})` })
    .where(and(eq(newsBackfills.id, id), or(isNull(newsBackfills.leaseUntil), lt(newsBackfills.leaseUntil, sql`now()`))))
    .returning({ id: newsBackfills.id })
  return rows.length > 0
}

/**
 * Articles of the run the model has read (or been asked to read): the cost
 * cap counts these. One held to be read in full (item 106) keeps its reading,
 * its tries starting again: it is still counted.
 */
async function articlesRead(id: string): Promise<number> {
  const [row] = await adminDb()
    .select({ n: count() })
    .from(newsCandidates)
    .where(and(eq(newsCandidates.backfillId, id), or(gt(newsCandidates.attempts, 0), isNotNull(newsCandidates.assessment))))
  return row?.n ?? 0
}

/**
 * A run's articles still waiting to be read in full when it ends (item 106):
 * the morning scan's from then on, which looks them up as it does its own,
 * under its own limits (the look-back reads only its own articles, and only
 * while it runs). The run keeps their count, and the audit log which they were.
 */
async function handOn(tx: AdminTx, runId: string): Promise<number> {
  const rows = await tx
    .update(newsCandidates)
    .set({ backfillId: null })
    .where(and(eq(newsCandidates.backfillId, runId), eq(newsCandidates.status, 'unread')))
    .returning({ id: newsCandidates.id })
  if (!rows.length) return 0
  const [run] = await tx.select({ stats: newsBackfills.stats }).from(newsBackfills).where(eq(newsBackfills.id, runId))
  const stats: BackfillStats = { ...(run?.stats ?? {}) }
  add(stats, 'handedOn', rows.length)
  await tx.update(newsBackfills).set({ stats, updatedAt: new Date() }).where(eq(newsBackfills.id, runId))
  await audit(tx, null, 'news_backfill.handed_on', 'news_backfill', runId, { via: 'news_backfill', ids: rows.map((r) => r.id) })
  return rows.length
}

type Counter = 'windows' | 'found' | 'added' | 'read' | 'leads' | 'published' | 'attached' | 'closed' | 'skipped' | 'failed' | 'grouped' | 'resolved' | 'handedOn'
const add = (stats: BackfillStats, key: Counter, n: number) => {
  stats[key] = (stats[key] ?? 0) + n
}

/** One chunk of the backfill: collect what fits, then read what fits, and save where it stopped. */
export async function runBackfillChunk(opts: BackfillOptions = {}): Promise<BackfillResult> {
  const now = opts.now ?? (() => new Date())
  const started = now().getTime()
  const deadline = opts.deadline ?? started + CHUNK_MS
  const env = opts.env ?? process.env
  const fetchImpl = opts.fetchImpl ?? fetch
  const client = opts.client === undefined ? scanClientFromEnv(env, 'backfill') : opts.client
  const model = opts.model ?? env.NEWS_SCAN_MODEL ?? DEFAULT_SCAN_MODEL
  const settings = backfillSettings(env)
  const chunk: BackfillResult['chunk'] = {
    windows: 0,
    found: 0,
    added: 0,
    read: 0,
    leads: 0,
    closed: 0,
    attached: 0,
    published: 0,
    skipped: 0,
    failed: 0,
    retrying: 0,
    grouped: 0,
    resolved: 0,
    stoppedAt: 'collecting',
    feedErrors: [],
  }
  const result: BackfillResult = {
    job: 'news-backfill',
    ok: true,
    busy: false,
    error: null,
    aiError: null,
    backfillId: null,
    phase: 'collect',
    done: false,
    range: null,
    cursor: null,
    chunk,
    totals: { articlesRead: 0, maxArticles: 0, publishedRecords: 0, maxPublish: 0, waiting: 0 },
    publishedRecords: [],
    updatedRecords: [],
  }
  if (!client) {
    return { ...result, ok: false, error: 'The backfill reads every article with the model: set ANTHROPIC_API_KEY (and leave NEWS_SCAN_AI unset).' }
  }

  const days = Math.min(MAX_BACKFILL_DAYS, Math.max(1, Math.round(opts.days ?? MAX_BACKFILL_DAYS)))
  let run = await currentRun({ days, restart: !!opts.restart, now: now(), maxArticles: opts.maxArticles ?? settings.maxArticles, maxPublish: opts.maxPublish ?? settings.maxPublish })
  Object.assign(result, { backfillId: run.id, phase: run.phase, range: { start: run.rangeStart.toISOString(), end: run.rangeEnd.toISOString() }, cursor: run.cursor.toISOString() })
  if (run.phase !== 'done' && !(await lease(run.id))) return { ...result, busy: true }

  const scope: ReadScope = { backfillId: run.id }
  const stats: BackfillStats = { ...run.stats }
  const save = async (patch: Partial<Run> = {}) => {
    const [row] = await adminDb()
      .update(newsBackfills)
      .set({ ...patch, stats, updatedAt: new Date() })
      .where(eq(newsBackfills.id, run.id))
      .returning()
    run = row!
  }

  try {
    // 1. Collect.
    if (run.phase === 'collect') {
      const errors: { feed: string; error: string }[] = []
      const timeLeft = () => deadline - now().getTime()
      if (!run.blueskyDone) {
        // The accounts' posts over the whole range, as many accounts as this chunk has time for.
        const accounts = blueskyAccounts(env)
        const accountDomains = accounts.map(handleDomain).filter((d): d is string => !!d)
        const items: FeedItem[] = []
        const done = new Set(stats.blueskyAccounts ?? [])
        const cursors = { ...stats.blueskyCursors }
        const failures = { ...stats.blueskyFailures }
        for (const actor of accounts.filter((a) => !done.has(a))) {
          if (timeLeft() < WINDOW_MIN_MS) break
          try {
            const page = await fetchBlueskyPosts(fetchImpl, actor, { since: run.rangeStart, until: run.rangeEnd, maxPages: BLUESKY_MAX_PAGES, userAgent: USER_AGENT, timeLeft, cursor: cursors[actor] })
            for (const p of page.posts) {
              const item = postToItem(p, { accountDomains })
              if (item) items.push(item)
            }
            // Out of time on this account: the next chunk carries on from where it stopped. Otherwise it is done (at most BLUESKY_MAX_PAGES pages).
            if (page.cursor && !page.capped) cursors[actor] = page.cursor
            else {
              delete cursors[actor]
              done.add(actor)
            }
          } catch (err) {
            errors.push({ feed: `bluesky:@${actor}`, error: (err as Error).message })
            // Asked again by the next chunk; given up on after three failures.
            failures[actor] = (failures[actor] ?? 0) + 1
            if (failures[actor] >= 3) done.add(actor)
          }
        }
        Object.assign(stats, { blueskyAccounts: [...done], blueskyCursors: cursors, blueskyFailures: failures })
        // The same normal form of each address as the morning scan's sources (dedupe), so a known article is known.
        const fresh = dedupe(items)
        chunk.found += fresh.length
        chunk.added += await addCandidates(fresh, scope)
        await save({ blueskyDone: accounts.every((a) => done.has(a)) })
      }
      /** One window's articles, from GDELT and Google News (or GDELT alone); true if GDELT could not give all of them. */
      const collect = async (window: SearchWindow, gdeltOnly = false): Promise<boolean> => {
        // GDELT may take up to its 90 s, but no longer than this chunk has left.
        const gdelt = { ...GDELT_POLICY, ...opts.gdelt, budgetMs: Math.min(opts.gdelt?.budgetMs ?? GDELT_POLICY.budgetMs, timeLeft() - 5_000) }
        const day = await fetchFeeds(fetchImpl, env, { window, gdelt, gdeltOnly })
        const items = [...day.items]
        errors.push(...day.errors)
        let missed = day.errors.some((e) => e.feed.startsWith('gdelt'))
        // A day GDELT filled may hold more: asked again in two halves (GDELT alone; Google News works in whole days).
        if (day.saturated.length) {
          const mid = new Date((window.start.getTime() + window.end.getTime()) / 2)
          for (const half of [{ start: window.start, end: mid }, { start: mid, end: window.end }]) {
            // No time for this half: the day is asked again later, as a failed one is.
            if (timeLeft() < WINDOW_MIN_MS) {
              missed = true
              break
            }
            const more = await fetchFeeds(fetchImpl, env, { window: half, gdelt: { ...gdelt, budgetMs: Math.min(gdelt.budgetMs, timeLeft() - 5_000) }, gdeltOnly: true })
            items.push(...more.items)
            errors.push(...more.errors)
            if (more.errors.length) missed = true
          }
        }
        chunk.windows += 1
        chunk.found += items.length
        chunk.added += await addCandidates(items, scope)
        return missed
      }
      while (run.cursor.getTime() > run.rangeStart.getTime() && timeLeft() >= WINDOW_MIN_MS) {
        const end = run.cursor
        const window: SearchWindow = { start: new Date(Math.max(run.rangeStart.getTime(), end.getTime() - DAY_MS)), end }
        if (await collect(window)) stats.missed = [...(stats.missed ?? []), window.start.toISOString()]
        await save({ cursor: window.start })
      }
      // Days whose GDELT queries failed are asked once more, GDELT alone, before reading.
      while (run.cursor.getTime() <= run.rangeStart.getTime() && stats.missed?.length && timeLeft() >= WINDOW_MIN_MS) {
        const [start, ...rest] = stats.missed
        stats.missed = rest
        stats.retried = (stats.retried ?? 0) + 1
        await collect({ start: new Date(start!), end: new Date(Math.min(new Date(start!).getTime() + DAY_MS, run.rangeEnd.getTime())) }, true)
        await save()
      }
      chunk.feedErrors = errors
      if (errors.length) console.warn('[news-backfill] sources failed:', JSON.stringify(errors))
      stats.lastErrors = errors.slice(0, 20)
      add(stats, 'windows', chunk.windows)
      add(stats, 'found', chunk.found)
      add(stats, 'added', chunk.added)
      if (run.blueskyDone && run.cursor.getTime() <= run.rangeStart.getTime() && !stats.missed?.length) await save({ phase: 'read' })
      else await save()
    }

    // 2. Read, with what is left of the chunk.
    if (run.phase === 'read') {
      const scan = emptyResult({ ai: true, model })
      const already = await articlesRead(run.id)
      const autoEnabled = opts.autopublish ?? autopublishSettings(env).enabled
      await readArticles({
        scope,
        client,
        model,
        fetchImpl,
        now,
        deadline,
        concurrency: opts.concurrency ?? 6,
        callMs: BACKFILL_CALL_MS,
        limits: opts.limits ?? BACKFILL_CALL_LIMITS,
        // Every article's page and calls end by the chunk's answer, so the call through Cloudflare gets it.
        endBy: deadline,
        // A Google News headline's own article is looked up as the morning scan's are, in its outlet's sitemaps and with a web search.
        search: opts.client === undefined ? searchFromEnv('backfill', env) : (opts.search ?? null),
        sitemaps: sitemapCache(),
        auto: { enabled: autoEnabled, cap: { max: run.maxPublish, counted: (db) => publishedByBackfill(run.id, db), reason: 'the backfill’s publishing limit (NEWS_BACKFILL_MAX_PUBLISH) reached' } },
        budget: { leads: Number.POSITIVE_INFINITY, articles: Math.max(0, run.maxArticles - already) },
        result: scan,
      })
      Object.assign(chunk, {
        read: scan.read,
        leads: scan.leads + scan.reread,
        closed: scan.closed,
        attached: scan.attached,
        published: scan.published,
        skipped: scan.skipped,
        failed: scan.failed,
        retrying: scan.retrying,
        grouped: scan.grouped,
        resolved: scan.resolved,
        stoppedAt: scan.stoppedAt,
      })
      result.aiError = scan.aiError
      result.publishedRecords = scan.publishedRecords
      result.updatedRecords = scan.updatedRecords
      for (const k of ['read', 'leads', 'closed', 'attached', 'published', 'skipped', 'failed', 'grouped', 'resolved'] as const) add(stats, k, chunk[k])
      const waiting = await waitingCount(scope)
      if (scan.stoppedAt === 'article_limit' || (!waiting && scan.stoppedAt === 'done')) {
        // The cost cap is reached, or nothing is left: articles not read are kept, unread, in the scan log.
        await adminDb()
          .update(newsCandidates)
          .set({ status: 'skipped', note: 'Not read: the backfill reached its article limit (NEWS_BACKFILL_MAX_ARTICLES).', claimedAt: null })
          .where(and(eq(newsCandidates.backfillId, run.id), inArray(newsCandidates.status, ['pending', 'working'])))
        // Those waiting to be read in full go on to the morning scan.
        const handed = await adminDb().transaction((tx) => handOn(tx, run.id))
        if (handed) add(stats, 'handedOn', handed)
        await save({ phase: 'done', finishedAt: new Date() })
      } else await save()
    }
  } finally {
    await adminDb().update(newsBackfills).set({ leaseUntil: null }).where(and(eq(newsBackfills.id, run.id), sql`${newsBackfills.leaseUntil} IS NOT NULL`))
  }

  const [read, published, waiting] = await Promise.all([articlesRead(run.id), publishedByBackfill(run.id), waitingCount(scope)])
  result.phase = run.phase as BackfillResult['phase']
  result.done = run.phase === 'done'
  result.cursor = run.cursor.toISOString()
  // Those handed on to the morning scan when it ended were read too (articlesRead counts only the run's own).
  result.totals = { ...run.stats, articlesRead: read + (run.stats.handedOn ?? 0), maxArticles: run.maxArticles, publishedRecords: published, maxPublish: run.maxPublish, waiting }
  // The day's limit on model spending is not a failure: the run carries on tomorrow.
  result.ok = !result.aiError || isDailyLimit(result.aiError)
  // Time used, for the logs: a chunk should answer well within Cloudflare's 100 s.
  console.info(`[news-backfill] chunk ${run.phase} in ${Math.round((now().getTime() - started) / 1000)} s: ${JSON.stringify(chunk)}`)
  return result
}
