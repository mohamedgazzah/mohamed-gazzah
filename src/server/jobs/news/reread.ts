/**
 * Reading again in full (DECISIONS.md, items 103 and 106). Much of the inbox
 * was read from Google News headlines alone: the scan could not find most
 * Google News items' own articles then. A headline rarely says which incident
 * a follow-up story is about, or whether it reports one at all, and a report
 * read from its headline only does not count toward independent reporting
 * (src/server/admin/lead-group.ts). This job looks up, for the open leads,
 * articles read from their headline only, as the morning scan now looks up
 * new ones, and reads each one found again, in full:
 *
 *  - Which: the reports of open leads (the scan's, untriaged) read from their
 *    headline only. The leads with the fewest reports read in full first, one
 *    article of each in turn, until a lead has FULL_PER_LEAD read in full or
 *    TRIES_PER_LEAD of its articles were looked up. Among a lead's articles,
 *    outlets not yet read in full first, then the earliest published.
 *  - How: a Google News item in its outlet's sitemaps, and then, on its
 *    first and third lookup, with one web search (findPublisherArticle,
 *    ./resolve.ts); any other address read again from its page.
 *  - Then: the article's address is its publisher's, and its reading the new
 *    one, made as a new article's is (with the known incidents it may report).
 *    It stays a report of its lead, which then shows its best-informed
 *    article. A lead whose every reading now says to close it (not relevant,
 *    a roundup, outside the United States) is closed as the scan closes one
 *    (closeAutoClosable).
 *  - An article not found, or not read in full, keeps its reading and is
 *    looked up again the next day (LOOKUP_AGAIN_MS), MAX_LOOKUPS times in all.
 *
 * It publishes nothing, changes no lead an editor has triaged, and neither
 * joins nor splits leads: the sort of the inbox (./sort.ts) and the
 * regrouping (./groups.ts) do that with the new readings. Each run is kept
 * in the audit log (inbox.reread).
 */
import 'server-only'
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { adminDb, type AdminTx } from '@/db/admin'
import { leads, newsCandidates, sources } from '@/db/schema'
import { todayIso } from '@/lib/format'
import type { NewsUsage, RereadMark, StoredAssessment } from '@/lib/news-assessment'
import { audit } from '@/server/admin/audit'
import { addUsage, assessArticle, type CallLimits, type ScanClient } from './assess'
import { readArticleText, type ArticleRead } from './feeds'
import { IN_WINDOW, OPEN_LEAD, groupKey, inboxRegister, isOpenLead, knownKept, leadMembers, possibleGroups, readInFull, recordsNear, refreshLeadFace, type Member } from './groups'
import { isGoogleNewsLink } from './parse'
import { findPublisherArticle, publisherHeadline } from './resolve'
import { LOOKUP_AGAIN_MS, MAX_LOOKUPS, articleDetails, closeAutoClosable } from './scan'
import { sitemapCache } from './sitemap'
import type { SearchClient } from './websearch'

/** A lead has enough reports read in full with this many. */
export const FULL_PER_LEAD = 3
/** Articles of one lead looked up in all, found or not. */
export const TRIES_PER_LEAD = 8
/** Lookups of one article, at most, a day apart at least (as the scan's: ./scan.ts). */
export const MAX_TRIES = MAX_LOOKUPS
export const RETRY_AFTER_MS = LOOKUP_AGAIN_MS
/** Lookups that also search the web: the first, and the third. */
const SEARCH_ON: ReadonlySet<number> = new Set([1, 3])
/** One lookup's work: its outlet's sitemaps, a web search and the page. */
const LOOKUP_MS = 45_000
const PAGE_TIMEOUT_MS = 15_000
/** Time kept for the reading once a page is found: no lookup is begun later than this, with the lookup's own time, before the run ends. */
const READ_RESERVE_MS = 60_000
/** Readings (model calls) in one run, at most. */
export const MAX_READS = 40
const CONCURRENCY = 3
/** Articles named in a run's audit entry, at most. */
const AUDITED = 120

type Outcome = RereadMark['outcome']

export type RereadLead = { leadId: string; createdAt: Date; members: readonly Member[] }

/**
 * The article may be looked up now: read from its headline only, and never
 * looked up, or looked up without being read in full RETRY_AFTER_MS ago or
 * more, fewer than MAX_TRIES times.
 */
export function lookupDue(m: Pick<Member, 'url' | 'assessment'>, now: Date): boolean {
  if (readInFull(m)) return false
  const r = m.assessment?.reread
  if (!r) return true
  return r.outcome !== 'read' && r.outcome !== 'same_article' && r.tries < MAX_TRIES && now.getTime() - Date.parse(r.at) >= RETRY_AFTER_MS
}

const outletOf = (m: Pick<Member, 'outlet' | 'assessment'>) => (m.assessment?.article?.outlet ?? m.outlet ?? '').trim().toLowerCase()
const timeOf = (d: Date | null) => d?.getTime() ?? Number.POSITIVE_INFINITY

/** A lead's articles to look up: one of each outlet not read in full yet first, then the rest, the earliest published first among them. */
function lookupOrder(ms: readonly Member[], readOutlets: ReadonlySet<string>): Member[] {
  const earliest = [...ms].sort((x, y) => timeOf(x.publishedAt) - timeOf(y.publishedAt) || x.createdAt.getTime() - y.createdAt.getTime() || x.id.localeCompare(y.id))
  const seen = new Set(readOutlets)
  const first: Member[] = []
  const rest: Member[] = []
  for (const m of earliest) {
    const o = outletOf(m)
    if (o && seen.has(o)) rest.push(m)
    else {
      first.push(m)
      if (o) seen.add(o)
    }
  }
  return [...first, ...rest]
}

/**
 * The articles to look up now, in turn: one article of each lead, then a
 * second, and so on, the leads with the fewest reports read in full first
 * (then those with the fewest reports, then the newest). A lead with
 * FULL_PER_LEAD read in full has none; of one, TRIES_PER_LEAD are looked up
 * in all, and those not read in full come again when due (lookupDue).
 */
export function rereadQueue(list: readonly RereadLead[], now: Date): Member[] {
  const perLead = list.flatMap((l) => {
    const full = l.members.filter(readInFull)
    if (full.length >= FULL_PER_LEAD) return []
    const headlineOnly = l.members.filter((m) => !readInFull(m))
    const tried = headlineOnly.filter((m) => m.assessment?.reread).length
    const fresh = lookupOrder(
      headlineOnly.filter((m) => !m.assessment?.reread),
      new Set(full.map(outletOf).filter(Boolean)),
    ).slice(0, Math.max(0, TRIES_PER_LEAD - tried))
    const again = headlineOnly.filter((m) => m.assessment?.reread && lookupDue(m, now))
    const queue = [...fresh, ...again]
    return queue.length ? [{ l, full: full.length, queue }] : []
  })
  perLead.sort((x, y) => x.full - y.full || x.l.members.length - y.l.members.length || y.l.createdAt.getTime() - x.l.createdAt.getTime() || x.l.leadId.localeCompare(y.l.leadId))
  const out: Member[] = []
  for (let i = 0; perLead.some((p) => i < p.queue.length); i++) for (const p of perLead) if (i < p.queue.length) out.push(p.queue[i]!)
  return out
}

/** Articles not read in full, to look up again once due. */
function waitingCount(list: readonly RereadLead[], now: Date): number {
  return list
    .flatMap((l) => l.members)
    .filter((m) => {
      const r = m.assessment?.reread
      return !!r && !readInFull(m) && r.outcome !== 'read' && r.outcome !== 'same_article' && r.tries < MAX_TRIES && !lookupDue(m, now)
    }).length
}

/** Open leads (the scan's, untriaged, made in the last 120 days), newest first, each with its reports, best-informed first. */
async function listOpen(only?: readonly string[]): Promise<RereadLead[]> {
  if (only && !only.length) return []
  const db = adminDb()
  const rows = await db
    .select({ id: leads.id, createdAt: leads.createdAt })
    .from(leads)
    .where(and(OPEN_LEAD, IN_WINDOW, only ? inArray(leads.id, [...only]) : undefined))
    .orderBy(desc(leads.createdAt))
  const members = await leadMembers(
    db,
    rows.map((r) => r.id),
  )
  return rows.map((r) => ({ leadId: r.id, createdAt: r.createdAt, members: members.get(r.id) ?? [] }))
}

/** The address is the scan's already: another article's, a lead's, or a record's source. */
async function knownElsewhere(tx: AdminTx | ReturnType<typeof adminDb>, url: string, id: string): Promise<boolean> {
  const [article] = await tx
    .select({ id: newsCandidates.id })
    .from(newsCandidates)
    .where(and(eq(newsCandidates.url, url), ne(newsCandidates.id, id)))
    .limit(1)
  const [lead] = await tx.select({ id: leads.id }).from(leads).where(eq(leads.url, url)).limit(1)
  const [source] = await tx.select({ id: sources.id }).from(sources).where(eq(sources.url, url)).limit(1)
  return !!(article || lead || source)
}

const uniqueViolation = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } }
  return e?.code === '23505' || e?.cause?.code === '23505'
}

type Saved = 'saved' | 'same_article' | 'gone'

/**
 * The article's new reading, at its publisher's address, kept if it is still
 * a report of an open lead; that lead then shows its best-informed article.
 * Its lead is the one it has now (a sort may have joined it to another).
 */
async function saveReading(
  m: Member,
  w: { url: string; headline: string; assessment: StoredAssessment; model: string; usage: NewsUsage; note: string },
): Promise<{ saved: Saved; leadId: string | null }> {
  const db = adminDb()
  const [cur] = await db.select({ leadId: newsCandidates.leadId }).from(newsCandidates).where(eq(newsCandidates.id, m.id))
  const leadId = cur?.leadId ?? null
  if (!leadId) return { saved: 'gone', leadId }
  try {
    const saved = await db.transaction(async (tx): Promise<Saved> => {
      const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update')
      if (!lead || !isOpenLead(lead)) return 'gone'
      const [now] = await tx.select().from(newsCandidates).where(eq(newsCandidates.id, m.id)).for('update')
      if (!now || now.status !== 'lead' || now.leadId !== leadId) return 'gone'
      if (w.url !== now.url && (await knownElsewhere(tx, w.url, m.id))) return 'same_article'
      await tx
        .update(newsCandidates)
        .set({ url: w.url, headline: w.headline, assessment: w.assessment, model: w.model, usage: addUsage(now.usage, w.usage), note: w.note, assessedAt: new Date() })
        .where(eq(newsCandidates.id, m.id))
      await refreshLeadFace(tx, leadId)
      await audit(tx, null, 'lead.reading', 'lead', leadId, { via: 'news_scan', candidate: m.id, reread: true, relevance: w.assessment.relevance, confidence: w.assessment.confidence })
      return 'saved'
    })
    return { saved, leadId }
  } catch (err) {
    // Another pass saved the same address a moment ago (an address is the scan's once).
    if (uniqueViolation(err)) return { saved: 'same_article', leadId }
    throw err
  }
}

/** The look-up kept with the article's reading, which stays as it was (what else is kept with it too), and what a failed reading cost. */
async function markLookup(m: Member, mark: RereadMark, usage: NewsUsage | null): Promise<void> {
  await adminDb()
    .update(newsCandidates)
    .set({ assessment: sql`jsonb_set(${newsCandidates.assessment}, '{reread}', ${JSON.stringify(mark)}::jsonb)`, ...(usage ? { usage: addUsage(m.usage, usage) } : {}) })
    .where(and(eq(newsCandidates.id, m.id), eq(newsCandidates.status, 'lead')))
}

export type RereadOptions = {
  client: ScanClient
  model: string
  /** The run's clock: when look-ups are due, and what they are marked with. */
  now: () => Date
  /** Epoch milliseconds, on the process's clock, by which the run's work must be done. */
  endBy: number
  /** Each reading's limits: cut to end by endBy. */
  limits: CallLimits
  fetchImpl?: typeof fetch
  /** Readings in this run, at most (MAX_READS). */
  maxReads?: number
  concurrency?: number
  /** The web search for Google News items' own articles (./websearch.ts); none: their outlets' sitemaps only. */
  search?: { client: SearchClient; model: string } | null
  pageTimeoutMs?: number
  readReserveMs?: number
  /** Only these leads (tests). */
  leadIds?: readonly string[]
  /** What would be looked up, changing nothing. */
  dryRun?: boolean
}

/** A reading in a line, before and after. */
type Brief = { relevance: string; confidence: string; state: string | null; known: string }
const brief = (a: StoredAssessment | null | undefined): Brief | null =>
  a ? { relevance: a.relevance, confidence: a.confidence, state: a.state_code ?? null, known: a.known_incident ?? '' } : null

export type RereadArticle = { lead: string; candidate: string; outlet: string | null; outcome: Outcome; why?: string; before?: Brief | null; after?: Brief | null }

export type RereadResult = {
  /** Open leads listed. */
  leads: number
  /** Articles to look up when the run began. */
  queued: number
  /** Of them, by lead (a dry run). */
  byLead?: Record<string, number>
  looked: number
  read: number
  notFound: number
  noAnswer: number
  sameArticle: number
  failed: number
  /** Leads closed once read again (closeAutoClosable). */
  closed: number
  /** Web searches run. */
  searches: number
  /** Articles to look up now, when the run ended: for the next run. */
  remaining: number
  /** Articles not read in full, to look up again once due. */
  later: number
  usage: NewsUsage | null
  stoppedAt: 'done' | 'time' | 'read_limit' | 'ai_error'
  setupError: string | null
  articles: RereadArticle[]
}

/**
 * Looks up articles of the open leads read from their headline only, and
 * reads those found again in full (see the top of this file). Kept in the
 * audit log (inbox.reread), but for a dry run.
 */
export async function rereadLeads(o: RereadOptions): Promise<RereadResult> {
  const fetchImpl = o.fetchImpl ?? fetch
  const listed = await listOpen(o.leadIds)
  const queue = rereadQueue(listed, o.now())
  const out: RereadResult = {
    leads: listed.length,
    queued: queue.length,
    looked: 0,
    read: 0,
    notFound: 0,
    noAnswer: 0,
    sameArticle: 0,
    failed: 0,
    closed: 0,
    searches: 0,
    remaining: queue.length,
    later: 0,
    usage: null,
    stoppedAt: 'done',
    setupError: null,
    articles: [],
  }
  const leadOf = new Map(listed.flatMap((l) => l.members.map((m) => [m.id, l.leadId] as const)))
  if (o.dryRun) {
    out.later = waitingCount(listed, o.now())
    out.byLead = {}
    for (const m of queue) {
      const key = groupKey(leadOf.get(m.id)!)
      out.byLead[key] = (out.byLead[key] ?? 0) + 1
    }
    return out
  }

  const full = new Map(listed.map((l) => [l.leadId, l.members.filter(readInFull).length]))
  // Every incident known, given with each reading, as the scan gives it (DECISIONS.md, item 104): built once, so it is cached. Its own lead is listed too.
  const register = await inboxRegister(adminDb(), todayIso(o.now()))
  const pageTimeoutMs = o.pageTimeoutMs ?? PAGE_TIMEOUT_MS
  const readReserve = o.readReserveMs ?? READ_RESERVE_MS
  // No look-up is begun once it, the page and the reading could not end in time.
  const startBy = o.endBy - LOOKUP_MS - readReserve
  const maxReads = o.maxReads ?? MAX_READS
  const sitemaps = sitemapCache()
  let reads = 0
  // Readings left to promise: each article looked up may need one, so no more are begun than are left.
  let slots = maxReads
  let next = 0

  const note = (outcome: RereadArticle) => {
    if (out.articles.length < AUDITED) out.articles.push(outcome)
  }

  const markOf = (m: Member, now: Date, outcome: Outcome, why?: string): RereadMark => ({
    at: now.toISOString(),
    outcome,
    tries: (m.assessment?.reread?.tries ?? 0) + 1,
    ...(why ? { why: why.slice(0, 300) } : {}),
  })
  const recordOf = (m: Member, leadId: string) => ({ lead: groupKey(leadId), candidate: m.id, outlet: m.assessment?.article?.outlet ?? m.outlet })

  const one = async (m: Member, leadId: string, slot: { used: boolean }): Promise<'stop' | void> => {
    const now = o.now()
    const mark = (outcome: Outcome, why?: string) => markOf(m, now, outcome, why)
    const record = recordOf(m, leadId)
    const missed = async (outcome: Exclude<Outcome, 'read'>, why: string, usage: NewsUsage | null = null) => {
      if (outcome === 'not_found') out.notFound += 1
      else if (outcome === 'no_answer') out.noAnswer += 1
      else if (outcome === 'same_article') out.sameArticle += 1
      else out.failed += 1
      await markLookup(m, mark(outcome, why), usage)
      note({ ...record, outcome, why })
    }

    // The article's own page: a Google News item's found in its outlet's sitemaps or with a web search, any other read again.
    let url = m.url
    let headline = m.headline
    let foundVia: string | null = null
    let how: 'sitemap' | 'search' | null = null
    let read: ArticleRead
    if (isGoogleNewsLink(m.url)) {
      const n = (m.assessment?.reread?.tries ?? 0) + 1
      const until = Math.min(o.endBy - readReserve, Date.now() + LOOKUP_MS)
      const res = await findPublisherArticle(
        fetchImpl,
        { headline: m.headline, outlet: m.outlet, site: m.outletSite, publishedAt: m.publishedAt, snippet: m.snippet },
        {
          now,
          until,
          pageTimeoutMs,
          sitemaps,
          search: o.search && SEARCH_ON.has(n) ? { ...o.search, limits: { timeoutMs: 30_000, maxRetries: 0, endBy: until } } : null,
        },
      )
      if (!res.found && res.setup) {
        // The web search could not be used (a refused key, or the day's limit on model spending): not this article, left unmarked.
        out.setupError = res.setup
        return 'stop'
      }
      out.looked += 1
      out.searches += res.searches
      if (!res.found) return missed('not_found', res.why)
      if (!res.read.fromPage) return missed('not_found', `its publisher’s page gives only part of the article (${res.read.why ?? res.url})`)
      url = res.url
      headline = publisherHeadline(m.headline, m.outlet) || m.headline
      foundVia = m.url
      how = res.how
      read = res.read
    } else {
      out.looked += 1
      read = await readArticleText(fetchImpl, { url: m.url, snippet: m.snippet }, { timeoutMs: pageTimeoutMs })
      if (!read.fromPage) return missed('not_found', `its page could not be read in full again (${read.why ?? 'no text'})`)
    }

    // Read again, as a new article is, unless the scan has the publisher's article already.
    if (out.setupError) return 'stop'
    const db = adminDb()
    if (url !== m.url && (await knownElsewhere(db, url, m.id))) return missed('same_article', `the same article as ${url}, which the scan has already`)
    reads += 1
    slot.used = true
    const today = todayIso(now)
    const day = m.publishedAt ? todayIso(m.publishedAt) : today
    const res = await assessArticle(
      o.client,
      o.model,
      { headline, outlet: read.meta?.siteName ?? m.outlet, url, publishedAt: m.publishedAt?.toISOString() ?? null, text: read.text, today, known: register },
      { ...o.limits, endBy: o.endBy },
    )
    if (res.usage) out.usage = addUsage(out.usage, res.usage)
    if (!res.ok) {
      if (res.setup) {
        // The key, its permission, the model or the request's format: not this article. Nothing more is read, and it is not marked.
        out.setupError = res.error
        return 'stop'
      }
      return missed(res.retry ? 'failed' : 'not_found', `the reading failed: ${res.error}`, res.usage ?? null)
    }
    out.read += 1
    const a = res.assessment
    // Claude found the page is not the whole article: the reading it had is kept, and it is looked up again.
    if (a.complete === false) return missed('not_found', 'its page is not the whole article, Claude found', res.usage)
    const [possibleDuplicates, nearGroups] = await Promise.all([recordsNear(a, day, db), possibleGroups(db, a, day, leadId)])
    const assessment: StoredAssessment = {
      ...a,
      possible_duplicates: possibleDuplicates,
      possible_groups: nearGroups,
      ...knownKept(a.known_incident, register),
      article: articleDetails(m, read, foundVia),
      reread: mark('read'),
    }
    const where = how === 'sitemap' ? 'its publisher’s own page, found in its sitemaps' : how === 'search' ? 'its publisher’s own page, found with a web search' : 'its page'
    const saved = await saveReading(m, { url, headline, assessment, model: res.model, usage: res.usage, note: `Read again in full, from ${where}.` })
    if (saved.saved === 'same_article') return missed('same_article', `the same article as ${url}, which the scan has already`)
    if (saved.saved === 'gone') {
      note({ ...record, outcome: 'read', why: 'no longer a report of an open lead: not kept' })
      return
    }
    full.set(saved.leadId!, (full.get(saved.leadId!) ?? 0) + 1)
    note({ ...record, outcome: 'read', before: brief(m.assessment), after: brief(assessment) })
  }

  const worker = async () => {
    for (;;) {
      if (out.setupError) return
      if (slots <= 0) {
        out.stoppedAt = 'read_limit'
        return
      }
      if (Date.now() > startBy) {
        out.stoppedAt = 'time'
        return
      }
      const m = queue[next]
      if (!m) return
      next += 1
      const leadId = leadOf.get(m.id)!
      // Enough read in full already, this run included.
      if ((full.get(leadId) ?? 0) >= FULL_PER_LEAD) continue
      slots -= 1
      const slot = { used: false }
      try {
        if ((await one(m, leadId, slot)) === 'stop') {
          // The model or the web search cannot be used: left unmarked, for the next run.
          out.stoppedAt = out.setupError ? 'ai_error' : 'time'
          return
        }
      } catch (err) {
        // Not this run's end: the article is marked as failed (looked up again later, MAX_TRIES times in all), and the run goes on.
        const why = `the look-up failed: ${(err as Error).message}`
        out.failed += 1
        note({ ...recordOf(m, leadId), outcome: 'failed', why: why.slice(0, 300) })
        await markLookup(m, markOf(m, o.now(), 'failed', why), null).catch(() => undefined)
      } finally {
        // Not read (not found, say): its reading is left for another article.
        if (!slot.used) slots += 1
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, o.concurrency ?? CONCURRENCY) }, worker))

  out.closed = await closeAutoClosable()
  const left = await listOpen(o.leadIds)
  const now = o.now()
  out.remaining = rereadQueue(left, now).length
  out.later = waitingCount(left, now)
  await audit(null, null, 'inbox.reread', 'inbox', null, { via: 'news_scan', model: o.model, ...out })
  return out
}
