/**
 * The morning news scan. Each pass:
 *  1. collects new articles from the feeds (src/server/jobs/news/feeds.ts),
 *     skipping any already seen, already a lead, or already a record's source;
 *  2. closes the leads it made earlier whose reading says not relevant, a
 *     roundup or outside the United States (closeAutoClosable; item 95);
 *  3. joins the leads it made that report the same incident, and ties a lead
 *     to the record it reports (regroupLeads in ./groups.ts; item 98);
 *  4. reads waiting articles until its time is up, those with their own
 *     address (Bing, GDELT, organization feeds, Bluesky) before Google News
 *     headlines, whose publisher's own address is looked up in GDELT first
 *     (./resolve.ts): Claude judges each against the inclusion criteria and
 *     extracts every field of a record the article states, given the short
 *     list of incidents already known that it may report (knownIncidents);
 *  5. closes, without an editor, the articles judged not relevant (kept with
 *     the reason), adds an article that reports an incident already on the
 *     site to that record, or leaves the editors an update lead naming it
 *     (./coverage.ts; item 93), adds one that reports an incident already in
 *     the inbox to that incident's lead (joinGroup; item 98), and turns the
 *     rest into leads: one lead per incident, citing every article that
 *     reports it.
 * By default nothing here publishes: a lead is a suggestion, records are
 * drafted and reviewed by editors, and publishing takes two people (enforced
 * in the database). The exception is opt-in (NEWS_AUTOPUBLISH=on): a Claude
 * reading that passes every check in ./autopublish.ts is published at once by
 * the scan's own account, labelled "not yet reviewed by an editor", with its
 * lead linked to it (publishFromNews below); later reports of the same
 * incident are added to it as sources. Without an Anthropic API key the scan
 * still runs, with a keyword rule instead, and never publishes or closes
 * anything. With a key the API refuses (401, 403), an unknown model or a
 * format it will not take, a pass reads nothing more, leaves every article
 * waiting and reports the failure (`aiError`; the job answers 502). Articles
 * that an earlier version sent to the inbox unread in that case are read
 * again (requeueRefused), their leads kept.
 *
 * A backfill of past news (./backfill.ts) reads its own articles with the
 * same steps (readArticles), counted apart from the morning's daily limits.
 */
import 'server-only'
import { randomUUID } from 'node:crypto'
import Anthropic from '@anthropic-ai/sdk'
import { and, asc, count, eq, gte, inArray, isNotNull, isNull, lt, ne, notInArray, or, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { adminDb, withActor, type AdminTx } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, incidents, leads, newsCandidates, publications, sources } from '@/db/schema'
import { METHODOLOGY_VERSION, type NewsCandidateStatus } from '@/db/enums'
import { AUTO_PUBLISHED_CHANGE_NOTE, AUTO_PUBLISHED_LABEL, autopublishSettings } from '@/lib/auto-publish'
import { todayIso } from '@/lib/format'
import {
  AUTO_CLOSED_REASON_PREFIX,
  autoCloseReason,
  autoClosedTriageReason,
  type ArticleDetails,
  type AutoCloseReason,
  type StoredAssessment,
  type StoredMatch,
} from '@/lib/news-assessment'
import { slugify } from '@/lib/slug'
import type { IncidentDraftInput } from '@/lib/validation'
import { audit } from '@/server/admin/audit'
import { incidentValues, syncChildren } from '@/server/admin/incidents'
import { revalidateRecord } from '@/server/shared/revalidate'
import { DEFAULT_CALL_LIMITS, DEFAULT_SCAN_MODEL, MIN_CALL_MS, addUsage, assessArticle, type CallLimits, type ScanClient } from './assess'
import { attachGate, autopublishGate, buildAutoRecord, findingUpdate, newSource } from './autopublish'
import { attachToRecord, judgeSameIncident, loadMatchTargets } from './coverage'
import { GDELT_POLICY, fetchFeeds, readArticleText, type ArticleRead, type FeedItem, type GdeltPolicy } from './feeds'
import { groupKey, groupTarget, inboxRegister, joinGroup, knownKept, leadIdForKey, namedTheSame, openGroups, possibleGroups, rankMembers, recordsNear, regroupLeads } from './groups'
import { sortInbox } from './sort'
import { GOOGLE_NEWS_PREFIX, headlineKey, isBlueskyPostUrl, isGoogleNewsLink, keywordMatch, normalizeUrl } from './parse'
import { findPublisherArticle, publisherHeadline } from './resolve'

export { keywordMatch }

/** Tries per article before it is marked failed. */
export const MAX_ATTEMPTS = 3
/** A claim older than this was abandoned (the pass timed out); the article is taken again. */
const STALE_CLAIM_MINUTES = 10
/** Time a model call may take, so a pass stops starting new ones before its deadline. */
const CALL_MS = 50_000

/*
 * A pass that must answer in time (`budgetMs`): calls through Cloudflare, which
 * cuts a request at 100 s, ask for 85 s. Nothing is started that could not end
 * by then: an article's page gets 10 s at most, its reading answers with time
 * left for the comparison, the comparison by the end, each without the SDK's
 * own retry (an article that times out is read again by a later pass), and
 * GDELT's queries leave time to answer.
 */
/** Kept back from the budget for the work after the last article: its lead, the count of what waits, the answer. */
const BUDGET_MARGIN_MS = 4_000
/** The longest an article may take in a budgeted pass: its page, its reading and a comparison. */
export const BUDGETED_ARTICLE_MS = 60_000
/** An article's page in a budgeted pass, all redirects included. */
export const BUDGETED_PAGE_MS = 10_000
/** Left for the comparison with records when the reading of an article is given its time. */
const COMPARE_RESERVE_MS = 20_000
/** A budgeted pass's model calls: no SDK retry, and each cut to answer by the pass's end. */
export const BUDGETED_CALL_LIMITS: CallLimits = { timeoutMs: 45_000, maxRetries: 0 }
/** Left for reading after GDELT in a budgeted pass that collects (the other feeds take 12 s at most). */
const COLLECT_RESERVE_MS = 15_000
/**
 * A Google News item's publisher looked up in GDELT (./resolve.ts): GDELT's
 * answer within 20 s (10 s in a budgeted pass), the page then read like any.
 * The lookup is sent only while a new article could still start (its turn at
 * GDELT may wait behind others'), and in a budgeted pass only if the page, a
 * reading of 25 s and the comparison could still follow by the end; else the
 * item waits for the next pass, its try not counted.
 */
const LOOKUP_MS = 20_000
const BUDGETED_LOOKUP_MS = 10_000
const LOOKUP_RESERVE_MS = BUDGETED_LOOKUP_MS + BUDGETED_PAGE_MS + 25_000 + COMPARE_RESERVE_MS
/**
 * Regrouping at the start of a pass (regroupLeads): leads looked at, and
 * comparisons, at most. A budgeted pass compares only while its first batch
 * of articles could still start after, each comparison answering in 15 s.
 */
const REGROUP = { examine: 40, compare: 8, budgetedExamine: 12, budgetedCompare: 2, budgetedCallMs: 15_000 }
/** The sort of the inbox (sortInbox) answers within this, or within half of what is left of the pass. */
const SORT_CALL_MS = 150_000

export type ScanOptions = {
  /** Fetch the feeds first (default). Later passes of the same morning only read. */
  collect?: boolean
  /** Epoch milliseconds after which no new article is started. */
  deadline?: number
  /**
   * Answer within this many milliseconds, all work done: for calls through a
   * proxy that cuts a request (Cloudflare, at 100 s: pass 85_000). Replaces
   * `deadline`. See BUDGETED_ARTICLE_MS.
   */
  budgetMs?: number
  concurrency?: number
  fetchImpl?: typeof fetch
  /** The Anthropic client; null runs the keyword rule. Default: one from ANTHROPIC_API_KEY, if set. */
  client?: ScanClient | null
  model?: string
  maxLeadsPerDay?: number
  /** Publish readings that pass every check (default: NEWS_AUTOPUBLISH=on). Never without a model. */
  autopublish?: boolean
  /** Records the scan may publish in any 24 hours (default: NEWS_AUTOPUBLISH_MAX_PER_DAY, or 10). */
  maxAutoPublishPerDay?: number
  /** How GDELT is asked (default GDELT_POLICY; tests shorten the waits). Its gapMs also spaces the lookups of Google News items. */
  gdelt?: Partial<GdeltPolicy>
  /** Join the leads that report one incident before reading (regroupLeads; default on, with a model). */
  regroup?: boolean
  /** Sort the whole inbox into incidents first, when a lead was made since the last sort (sortInbox; default on, with a model, in a pass that is not budgeted). */
  sort?: boolean
  now?: () => Date
}

export type ScanResult = {
  /** False when no source could be reached or the model could not be used (aiError); the job then answers 502. */
  ok: boolean
  ai: boolean
  model: string | null
  /** Why the model could not be used at all, like "authentication_error: Invalid bearer token". The pass read nothing after it. */
  aiError: string | null
  /** Publishing from news reports was on for this pass. */
  autopublish: boolean
  collected: number
  added: number
  /** Articles in the inbox without a reading, sent there when the API refused the key, put back this pass to be read. */
  requeued: number
  /** Open leads the scan made earlier whose reading says not relevant, a roundup or outside the US, closed this pass (closeAutoClosable). */
  cleaned: number
  /** Leads joined to another lead's incident, or tied to the record they report, at the start of this pass (regroupLeads). */
  regrouped: number
  /** Leads joined into one incident, tied to the record their incident is, or set aside, by the sort of the inbox at the start of this pass (sortInbox). */
  sorted: number
  read: number
  /** Google News items whose publisher's own article was found through GDELT and read in full. */
  resolved: number
  /** New leads for the editors, update leads included. Articles that already had one (requeued) are counted in `reread` instead, and not against the daily limit. */
  leads: number
  /** Requeued articles read this pass: each lead now has the reading, or was published from it. */
  reread: number
  /** Readings closed without an editor (not relevant, a roundup, outside the US), each kept as a closed lead. */
  closed: number
  /** Articles added as a further source to a record the scan published. */
  attached: number
  /** Articles that joined a lead already in the inbox as another report of its incident: no new lead. */
  grouped: number
  /** Records published by the scan itself; each also made a lead, counted in `leads`. */
  published: number
  /** Their ids and sources, so the caller can have the sources archived straight away. */
  publishedRecords: { id: string; sourceIds: string[] }[]
  /** Records the scan added sources to, and those sources, to be archived the same way. */
  updatedRecords: { id: string; sourceIds: string[] }[]
  /** Clearly irrelevant articles, kept in the scan log with the reason and never made leads. */
  skipped: number
  failed: number
  retrying: number
  remaining: number
  feedErrors: { feed: string; error: string }[]
  /** Every source failed: nothing new could be found (network or source outage). */
  allFeedsFailed: boolean
  stoppedAt: 'done' | 'deadline' | 'daily_limit' | 'article_limit' | 'ai_error'
}

export function emptyResult(over: Partial<ScanResult> = {}): ScanResult {
  return {
    ok: true,
    ai: false,
    model: null,
    aiError: null,
    autopublish: false,
    collected: 0,
    added: 0,
    requeued: 0,
    cleaned: 0,
    regrouped: 0,
    sorted: 0,
    read: 0,
    resolved: 0,
    leads: 0,
    reread: 0,
    closed: 0,
    attached: 0,
    grouped: 0,
    published: 0,
    publishedRecords: [],
    updatedRecords: [],
    skipped: 0,
    failed: 0,
    retrying: 0,
    remaining: 0,
    feedErrors: [],
    allFeedsFailed: false,
    stoppedAt: 'done',
    ...over,
  }
}

export function scanClientFromEnv(env: NodeJS.ProcessEnv = process.env): ScanClient | null {
  if (env.NEWS_SCAN_AI === 'off') return null
  if (!env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN) return null
  return new Anthropic()
}

type Candidate = typeof newsCandidates.$inferSelect
type Db = NodePgDatabase | AdminTx

/** Which articles a pass reads: the morning scan's (no backfill), or one backfill run's. */
export type ReadScope = { backfillId: string | null }

const inScope = (scope: ReadScope) => (scope.backfillId ? eq(newsCandidates.backfillId, scope.backfillId) : isNull(newsCandidates.backfillId))

/** Addresses already seen as a lead or as a source of a record in the last six months. */
async function knownUrls(): Promise<Set<string>> {
  const since = new Date(Date.now() - 183 * 86_400_000)
  const db = adminDb()
  const [fromLeads, fromSources] = await Promise.all([
    db.select({ url: leads.url }).from(leads).where(and(isNotNull(leads.url), gte(leads.createdAt, since))),
    db.select({ url: sources.url }).from(sources).where(gte(sources.createdAt, since)),
  ])
  return new Set([...fromLeads, ...fromSources].map((r) => (r.url ? normalizeUrl(r.url) : null)).filter((u): u is string => !!u))
}

/** Headlines found in the last week, so a story seen again under another address is not read twice. */
async function recentHeadlines(): Promise<Set<string>> {
  const since = new Date(Date.now() - 7 * 86_400_000)
  const rows = await adminDb().select({ headline: newsCandidates.headline, outlet: newsCandidates.outlet }).from(newsCandidates).where(gte(newsCandidates.createdAt, since))
  return new Set(rows.map((r) => headlineKey(r.headline, r.outlet)))
}

/** New articles saved to be read: those not seen before as an article, a lead, a record's source or the same headline. */
export async function addCandidates(items: FeedItem[], scope: ReadScope): Promise<number> {
  if (!items.length) return 0
  const [known, seen] = await Promise.all([knownUrls(), recentHeadlines()])
  const fresh = items.filter((i) => !known.has(i.url) && !seen.has(headlineKey(i.headline, i.outlet)))
  if (!fresh.length) return 0
  const inserted = await adminDb()
    .insert(newsCandidates)
    .values(
      fresh.map((i) => ({
        url: i.url,
        headline: i.headline.slice(0, 500),
        outlet: i.outlet?.slice(0, 200) ?? null,
        publishedAt: i.publishedAt ? new Date(i.publishedAt) : null,
        feed: i.feed,
        leadSource: i.leadSource,
        matchedTerms: i.matchedTerms,
        snippet: i.snippet?.slice(0, 2000) ?? null,
        backfillId: scope.backfillId,
      })),
    )
    .onConflictDoNothing({ target: newsCandidates.url })
    .returning({ id: newsCandidates.id })
  return inserted.length
}

/**
 * Take up to n waiting articles; parallel passes never take the same one.
 * `exclude` holds the ones this pass already tried, so a failure waits for the next pass.
 * Articles with their own address (Bing, GDELT, organization feeds, Bluesky) come
 * before Google News links, whose pages cannot be read: only an article read in
 * full can be published, so a pass's time and the daily lead limit go to those
 * first. Oldest first within each. `withLead` takes only articles that already
 * have a lead (requeueRefused), which the daily limit does not hold back.
 */
async function claim(n: number, exclude: string[], withLead: boolean, scope: ReadScope): Promise<Candidate[]> {
  const db = adminDb()
  const staleBefore = sql`now() - make_interval(mins => ${STALE_CLAIM_MINUTES})`
  const open = or(eq(newsCandidates.status, 'pending'), and(eq(newsCandidates.status, 'working'), lt(newsCandidates.claimedAt, staleBefore)))
  // Abandoned too often: give up on it.
  await db
    .update(newsCandidates)
    .set({ status: 'failed', note: 'Gave up after repeated tries.' })
    .where(and(open, gte(newsCandidates.attempts, MAX_ATTEMPTS)))
  const ids = db
    .select({ id: newsCandidates.id })
    .from(newsCandidates)
    .where(
      and(
        open,
        inScope(scope),
        lt(newsCandidates.attempts, MAX_ATTEMPTS),
        exclude.length ? notInArray(newsCandidates.id, exclude) : undefined,
        withLead ? isNotNull(newsCandidates.leadId) : undefined,
      ),
    )
    .orderBy(sql`starts_with(${newsCandidates.url}, ${GOOGLE_NEWS_PREFIX})`, asc(newsCandidates.createdAt), asc(newsCandidates.id))
    .limit(n)
    .for('update', { skipLocked: true })
  return db
    .update(newsCandidates)
    .set({ status: 'working', claimedAt: sql`now()`, attempts: sql`${newsCandidates.attempts} + 1` })
    .where(inArray(newsCandidates.id, ids))
    .returning()
}

/**
 * Leads the morning scan made for the editors since a time: by when the lead
 * was made, so a lead read again later (requeueRefused) is not counted twice.
 * Leads it closed by itself, articles it added to a record, and a backfill's
 * leads do not count.
 */
async function leadsCreatedSince(since: Date): Promise<number> {
  // A lead with several reports of its incident counts once.
  const [row] = await adminDb()
    .select({ n: sql<number>`count(DISTINCT ${leads.id})::int` })
    .from(newsCandidates)
    .innerJoin(leads, eq(leads.id, newsCandidates.leadId))
    .where(and(eq(newsCandidates.status, 'lead'), isNull(newsCandidates.backfillId), gte(leads.createdAt, since)))
  return row?.n ?? 0
}

/**
 * A note left by the model API refusing the key (401) or its permission (403).
 * The SDK's message starts with the status; the error's type may follow.
 */
const REFUSED_NOTE = '^40[13] |authentication_error|permission_error'

/**
 * Before a pass stopped on a refused key, the scan sent such articles to the
 * inbox unread, with only the error as a note (or gave up on them). This puts
 * them back to be read: those whose lead no editor has triaged yet, and those
 * without a lead. Their tries start again, and once one is read its lead gets
 * the reading (makeLead, publishFromNews) rather than a second lead. Run by
 * every pass with a model; an article read since no longer matches, so it is
 * safe to repeat.
 */
async function requeueRefused(): Promise<number> {
  const db = adminDb()
  const untriaged = db.select({ id: leads.id }).from(leads).where(and(eq(leads.status, 'new'), isNull(leads.incidentId)))
  const rows = await db
    .update(newsCandidates)
    .set({ status: 'pending', attempts: 0, note: null, usage: null, claimedAt: null, assessedAt: null })
    .where(
      and(
        isNull(newsCandidates.assessment),
        sql`${newsCandidates.note} ~* ${REFUSED_NOTE}`,
        or(
          and(eq(newsCandidates.status, 'lead'), inArray(newsCandidates.leadId, untriaged)),
          and(eq(newsCandidates.status, 'failed'), isNull(newsCandidates.leadId)),
        ),
      ),
    )
    .returning({ id: newsCandidates.id })
  return rows.length
}

/** Matches an assessment the scan would close today, in SQL, for readings stored before it closed them (closeAutoClosable). */
const CLOSABLE_READING = sql`(
  ${newsCandidates.assessment} ->> 'relevance' = 'not_relevant'
  OR ${newsCandidates.assessment} ->> 'roundup' = 'true'
  OR (${newsCandidates.assessment} ->> 'state_code' IS NULL
      AND (${newsCandidates.assessment} ->> 'outside_us' = 'true'
           OR (${newsCandidates.assessment} -> 'outside_us' IS NULL
               AND ${newsCandidates.assessment} ->> 'reason' ~* 'outside (of )?the (united states|u\\.s\\.?|us)([^a-z]|$)')))
)`

/**
 * The cleanup of the inbox (DECISIONS.md, item 95), run by every pass and safe
 * to repeat: each open lead the scan made (untriaged, no record) whose reading
 * says not relevant, a roundup, or an incident outside the United States is
 * closed the way the scan closes them now, as out of scope, triaged by the
 * news scan's account, its reason starting "Closed automatically by the news
 * scan: ". A lead with several reports of its incident (item 98) is closed
 * only when every one of them reads so, with the best-informed one's reason.
 * Leads already closed that way, by the scan or by hand, are left alone, and
 * so is every lead an editor has triaged. Their articles are marked closed in
 * the scan log.
 */
export async function closeAutoClosable(): Promise<number> {
  const db = adminDb()
  return db.transaction(async (tx) => {
    const open = await tx
      .select({ leadId: leads.id, assessment: newsCandidates.assessment })
      .from(leads)
      .innerJoin(newsCandidates, eq(newsCandidates.leadId, leads.id))
      .where(
        and(
          eq(leads.status, 'new'),
          isNull(leads.incidentId),
          isNull(leads.submissionId),
          inArray(leads.source, ['news_monitor', 'org_feed']),
          isNotNull(newsCandidates.assessment),
          CLOSABLE_READING,
        ),
      )
      .for('update', { skipLocked: true })
    // Every reading of the lead's articles: one that is not closable keeps the lead open.
    const leadIds = [...new Set(open.map((r) => r.leadId))]
    const readings = leadIds.length
      ? await tx
          .select({ id: newsCandidates.id, leadId: newsCandidates.leadId, url: newsCandidates.url, assessment: newsCandidates.assessment, createdAt: newsCandidates.createdAt })
          .from(newsCandidates)
          .where(and(inArray(newsCandidates.leadId, leadIds), isNotNull(newsCandidates.assessment)))
      : []
    let closed = 0
    for (const leadId of leadIds) {
      const mine = readings.filter((r) => r.leadId === leadId)
      if (mine.some((r) => !autoCloseReason(r.assessment!, { legacy: true }))) continue
      const a = rankMembers(mine)[0]!.assessment!
      const why = autoCloseReason(a, { legacy: true })
      if (!why) continue
      const done = await tx
        .update(leads)
        .set({ status: 'out_of_scope', triageReason: autoClosedTriageReason(why, a.reason), triagedBy: NEWS_SCAN_ACTOR_ID, triagedAt: new Date() })
        .where(and(eq(leads.id, leadId), eq(leads.status, 'new')))
        .returning({ id: leads.id })
      if (!done.length) continue
      closed += 1
      await audit(tx, NEWS_SCAN_ACTOR_ID, 'lead.out_of_scope', 'lead', leadId, { via: 'news_scan', auto_closed: true, cleanup: true, reason: why })
    }
    // Articles whose lead is closed this way, by the scan or by hand, show as closed in the scan log.
    await tx
      .update(newsCandidates)
      .set({ status: 'closed' })
      .where(
        and(
          eq(newsCandidates.status, 'lead'),
          inArray(
            newsCandidates.leadId,
            tx
              .select({ id: leads.id })
              .from(leads)
              .where(and(eq(leads.status, 'out_of_scope'), eq(leads.triagedBy, NEWS_SCAN_ACTOR_ID), sql`${leads.triageReason} LIKE ${`${AUTO_CLOSED_REASON_PREFIX}%`}`)),
          ),
        ),
      )
    return closed
  })
}

async function finish(c: Candidate, status: NewsCandidateStatus, patch: Partial<Candidate>) {
  await adminDb()
    .update(newsCandidates)
    .set({ ...patch, status, claimedAt: null, assessedAt: status === 'pending' ? null : new Date() })
    .where(eq(newsCandidates.id, c.id))
}

/**
 * What a lead is made as: open for the editors (naming the record it updates,
 * if any), or closed by the scan, as out of scope (not relevant, a roundup,
 * outside the US) or as a duplicate of a record it already has.
 */
type LeadPlan = {
  close?: { status: 'out_of_scope' | 'duplicate'; reason: string; why: AutoCloseReason | 'covered'; incidentId?: string }
  matchedIncidentId?: string | null
}

/** The article's outlet and date for a lead or a source: as its page gives them, else as the feed did. */
function bestOutlet(c: Candidate, details: ArticleDetails | null | undefined): string | null {
  return details?.outlet ?? c.outlet
}
function bestDate(c: Candidate, details: ArticleDetails | null | undefined): Date | null {
  const d = details?.published_date ? new Date(`${details.published_date}T12:00:00Z`) : null
  return d && !Number.isNaN(d.getTime()) ? d : c.publishedAt
}

/**
 * A lead in the inbox and the article marked as sent, together. An article
 * that already has its lead (sent there unread: requeueRefused) gets the
 * reading there instead of a second lead. A lead the scan closes by itself
 * (plan.close) is made, or its existing lead closed if no editor has triaged
 * it, as out of scope or a duplicate, with the scan's reason, so it never
 * shows in the inbox; a lead with other reports of its incident stays open,
 * and only the article is closed.
 */
async function makeLead(c: Candidate, patch: Partial<Candidate>, plan: LeadPlan = {}) {
  await adminDb().transaction(async (tx) => {
    const a = patch.assessment
    const details = { via: 'news_scan', candidate: c.id, relevance: a?.relevance ?? null, confidence: a?.confidence ?? null, ...(plan.matchedIncidentId ? { matched: plan.matchedIncidentId } : {}) }
    const closed = plan.close
      ? { status: plan.close.status, triageReason: plan.close.reason, triagedBy: NEWS_SCAN_ACTOR_ID, triagedAt: new Date(), ...(plan.close.incidentId ? { incidentId: plan.close.incidentId } : {}) }
      : null
    let leadId = c.leadId ? ((await tx.select({ id: leads.id }).from(leads).where(eq(leads.id, c.leadId)))[0]?.id ?? null) : null
    /** The lead is closed by the scan: made closed, or closed now (an editor's triage is left as it is). */
    let isClosed = !!closed
    if (leadId) {
      await audit(tx, null, 'lead.reading', 'lead', leadId, details)
      const untriaged = and(eq(leads.id, leadId), eq(leads.status, 'new'), isNull(leads.incidentId))
      const others = closed
        ? await tx
            .select({ id: newsCandidates.id })
            .from(newsCandidates)
            .where(and(eq(newsCandidates.leadId, leadId), eq(newsCandidates.status, 'lead'), ne(newsCandidates.id, c.id)))
            .limit(1)
        : []
      if (closed && !others.length) {
        const done = await tx.update(leads).set(closed).where(untriaged).returning({ id: leads.id })
        isClosed = done.length > 0
        if (isClosed) await audit(tx, NEWS_SCAN_ACTOR_ID, `lead.${plan.close!.status}`, 'lead', leadId, { ...details, auto_closed: true, reason: plan.close!.why })
      }
      if (plan.matchedIncidentId) await tx.update(leads).set({ matchedIncidentId: plan.matchedIncidentId }).where(eq(leads.id, leadId))
    } else {
      const published = bestDate(c, a?.article)
      const [lead] = await tx
        .insert(leads)
        .values({
          source: c.leadSource,
          headline: c.headline,
          url: c.url,
          outlet: bestOutlet(c, a?.article),
          publishedDate: published ? todayIso(published) : null,
          matchedTerms: c.matchedTerms,
          matchedIncidentId: plan.matchedIncidentId ?? null,
          ...(closed ?? {}),
        })
        .returning({ id: leads.id })
      leadId = lead!.id
      await audit(tx, null, 'lead.create', 'lead', leadId, details)
      if (closed) await audit(tx, NEWS_SCAN_ACTOR_ID, `lead.${plan.close!.status}`, 'lead', leadId, { ...details, auto_closed: true, reason: plan.close!.why })
    }
    await tx
      .update(newsCandidates)
      .set({ ...patch, status: isClosed ? 'closed' : 'lead', leadId, claimedAt: null, assessedAt: new Date() })
      .where(eq(newsCandidates.id, c.id))
  })
}

type Reading = Partial<Candidate> & { assessment: StoredAssessment; model: string }
type Published = { ok: true; id: string; slug: string; sourceIds: string[] } | { ok: false; reason: string; duplicates?: string[] }

/**
 * Records the morning scan has published since a time (the scan's account
 * publishes nothing else), leaving out those a backfill published, which have
 * a cap of their own.
 */
async function publishedSince(since: Date, db: Db = adminDb()): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(publications)
    .where(
      and(
        eq(publications.actorId, NEWS_SCAN_ACTOR_ID),
        eq(publications.action, 'published'),
        gte(publications.createdAt, since),
        sql`NOT EXISTS (SELECT 1 FROM ${incidents} i JOIN ${newsCandidates} c ON c.lead_id = i.lead_id WHERE i.id = ${publications.incidentId} AND c.backfill_id IS NOT NULL)`,
      ),
    )
  return row?.n ?? 0
}

/** Records one backfill run has published, in all. */
export async function publishedByBackfill(backfillId: string, db: Db = adminDb()): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(publications)
    .where(
      and(
        eq(publications.actorId, NEWS_SCAN_ACTOR_ID),
        eq(publications.action, 'published'),
        sql`EXISTS (SELECT 1 FROM ${incidents} i JOIN ${newsCandidates} c ON c.lead_id = i.lead_id WHERE i.id = ${publications.incidentId} AND c.backfill_id = ${backfillId})`,
      ),
    )
  return row?.n ?? 0
}

/** How many records a pass may publish, how many count against that already (read again under the publishing lock), and how a reached cap is described. */
type PublishCap = { max: number; counted: (db: Db) => Promise<number>; reason?: string }

/**
 * A reading that passed the gate, published as a record by the news scan's own
 * account, with a lead linked both ways and the article marked: all in one
 * transaction, so either all of it happens or none does (and the article
 * becomes an ordinary lead). The cap and the duplicate check are run again
 * under a lock, so passes running at once can neither exceed the cap nor
 * publish one incident twice. The database itself refuses anything but a
 * first publication of a record this account drafted (record.autopublish_incident()).
 * An article that already has its lead (requeueRefused) is published from that
 * lead, if no editor has triaged it meanwhile, instead of a new one.
 */
async function publishFromNews(c: Candidate, reading: Reading, opts: { cap: PublishCap; today: string }): Promise<Published> {
  const leadId = c.leadId ?? randomUUID()
  const details = reading.assessment.article
  let draft: IncidentDraftInput
  try {
    draft = buildAutoRecord({
      assessment: reading.assessment,
      model: reading.model,
      article: { url: c.url, headline: c.headline, outlet: bestOutlet(c, details), publishedAt: bestDate(c, details), wire: details?.wire ?? null },
      leadId,
      today: opts.today,
    })
  } catch (err) {
    const issue = (err as { issues?: { path: PropertyKey[]; message: string }[] }).issues?.[0]
    return { ok: false, reason: `the record would not pass an editor's validation (${issue ? `${issue.path.join('.')}: ${issue.message}` : (err as Error).message})` }
  }
  try {
    const out = await withActor(NEWS_SCAN_ACTOR_ID, 'Published automatically from a news report', async (tx): Promise<Published> => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('record.news_autopublish'))`)
      if (c.leadId) {
        const [lead] = await tx.select({ status: leads.status, incidentId: leads.incidentId }).from(leads).where(eq(leads.id, c.leadId)).for('update')
        if (!lead) return { ok: false, reason: 'its lead was removed' }
        if (lead.status !== 'new' || lead.incidentId) return { ok: false, reason: 'an editor has already triaged its lead' }
      }
      if ((await opts.cap.counted(tx)) >= opts.cap.max) return { ok: false, reason: opts.cap.reason ?? 'daily limit reached' }
      const duplicates = await recordsNear(reading.assessment, draft.dateStart, tx)
      if (duplicates.length) return { ok: false, reason: `possible duplicate of ${duplicates.join(', ')}`, duplicates }

      const year = Number(draft.dateStart.slice(0, 4))
      const id = (await tx.execute<{ id: string }>(sql`select record.next_id('US', ${year}) as id`)).rows[0]!.id
      // The lead, triaged by the scan itself as a new incident, and the record it produced.
      const triage = {
        status: 'new_incident' as const,
        incidentId: id,
        triageReason: `Published automatically by the news scan. ${AUTO_PUBLISHED_LABEL}`,
        triagedBy: NEWS_SCAN_ACTOR_ID,
        triagedAt: new Date(),
      }
      if (c.leadId) await tx.update(leads).set(triage).where(eq(leads.id, leadId))
      else
        await tx.insert(leads).values({
          id: leadId,
          source: c.leadSource,
          headline: c.headline,
          url: c.url,
          outlet: bestOutlet(c, details),
          publishedDate: draft.sources[0]?.publishedDate ?? null,
          matchedTerms: c.matchedTerms,
          ...triage,
        })
      await tx.insert(incidents).values({ id, ...incidentValues(draft), createdBy: NEWS_SCAN_ACTOR_ID, isDemo: false, leadId })
      const sourceIds = await syncChildren(tx, id, draft, NEWS_SCAN_ACTOR_ID)
      await audit(tx, NEWS_SCAN_ACTOR_ID, 'incident.create', 'incident', id, { via: 'news_scan', lead: leadId, candidate: c.id })
      // Writes the public snapshot, the "Published automatically…" change-log entry and the audit entry.
      await tx.execute(sql`select record.autopublish_incident(${id}, ${AUTO_PUBLISHED_CHANGE_NOTE}, ${METHODOLOGY_VERSION})`)
      await tx
        .update(newsCandidates)
        .set({ ...reading, status: 'lead', leadId, note: `Published automatically as ${id}.`, claimedAt: null, assessedAt: new Date() })
        .where(eq(newsCandidates.id, c.id))
      // An existing lead is triaged, as an editor's would be (lead.<decision>); a new one is created.
      await audit(tx, NEWS_SCAN_ACTOR_ID, c.leadId ? 'lead.new_incident' : 'lead.create', 'lead', leadId, {
        via: 'news_scan',
        candidate: c.id,
        relevance: reading.assessment.relevance,
        confidence: reading.assessment.confidence,
        incident: id,
        auto_published: true,
      })
      return { ok: true, id, slug: slugify(draft.title), sourceIds }
    })
    if (out.ok) revalidateRecord(out.id, [out.slug])
    return out
  } catch (err) {
    // The database's own message (a rule's code), not the query text that wraps it.
    const cause = (err as { cause?: { message?: string } }).cause?.message ?? (err as Error).message
    return { ok: false, reason: `publishing failed (${cause.slice(0, 200)})` }
  }
}

/** The article's own details from its page, for a complete lead or source. `foundVia`: the Google News link it was found through. */
export function articleDetails(c: Pick<Candidate, 'outlet' | 'publishedAt'>, read: ArticleRead, foundVia?: string | null): ArticleDetails {
  return {
    outlet: read.meta?.siteName ?? c.outlet ?? null,
    title: read.meta?.title ?? null,
    // The page's own calendar date, as its publisher wrote it, not that moment's date in UTC.
    published_date: read.meta?.publishedDate ?? (c.publishedAt ? todayIso(c.publishedAt) : null),
    author: read.meta?.author ?? null,
    wire: read.wire ?? null,
    from_page: read.fromPage,
    ...(foundVia ? { found_via: foundVia } : {}),
  }
}

export type ReadContext = {
  scope: ReadScope
  client: ScanClient | null
  model: string
  fetchImpl: typeof fetch
  now: () => Date
  deadline: number
  concurrency: number
  /** Time an article may take (one or two model calls): no article is started later than this before the deadline. */
  callMs: number
  limits: CallLimits
  /**
   * Epoch milliseconds by which every article's work must be done, for a pass
   * or chunk that must answer in time: each page is capped at
   * BUDGETED_PAGE_MS and each model call cut to fit (CallLimits.endBy).
   */
  endBy?: number
  auto: { enabled: boolean; cap: PublishCap }
  /** New leads for the editors this pass may still make, and articles it may still read with the model. */
  budget: { leads: number; articles: number }
  /** Between two GDELT requests, for the lookups of Google News items (default GDELT_POLICY.gapMs; tests shorten it). */
  lookupGapMs?: number
  result: ScanResult
}

/**
 * The article now stands for its publisher's own address, found through
 * GDELT, and its headline is the publisher's (without the outlet Google News
 * adds); not when the scan already has that address, as an article, a lead or
 * a record's source (the same article, found twice).
 */
async function moveToPublisher(c: Candidate, url: string, headline: string): Promise<{ ok: true } | { ok: false; note: string }> {
  const db = adminDb()
  const same = `The same article as ${url}, which the scan already has (its Google News headline was looked up in GDELT).`
  const [lead, source] = await Promise.all([
    db.select({ id: leads.id }).from(leads).where(eq(leads.url, url)).limit(1),
    db.select({ id: sources.id }).from(sources).where(eq(sources.url, url)).limit(1),
  ])
  if (lead.length || source.length) return { ok: false, note: same }
  try {
    const moved = await db
      .update(newsCandidates)
      .set({ url, headline })
      .where(and(eq(newsCandidates.id, c.id), sql`NOT EXISTS (SELECT 1 FROM ${newsCandidates} o WHERE o.url = ${url})`))
      .returning({ id: newsCandidates.id })
    return moved.length ? { ok: true } : { ok: false, note: same }
  } catch {
    // Another pass saved the same address a moment ago (the address is unique).
    return { ok: false, note: same }
  }
}

/** Another report of the incident is linked to the article's lead. */
async function hasOtherReports(c: Candidate): Promise<boolean> {
  if (!c.leadId) return false
  const rows = await adminDb()
    .select({ id: newsCandidates.id })
    .from(newsCandidates)
    .where(and(eq(newsCandidates.leadId, c.leadId), eq(newsCandidates.status, 'lead'), ne(newsCandidates.id, c.id)))
    .limit(1)
  return rows.length > 0
}

const RECORD_ID = /^(US|DEMO)-\d{4}-\d{4,}$/

/**
 * Reads waiting articles in the scope until the time, the lead budget or the
 * article budget is spent: the steps every pass and every backfill chunk share.
 */
export async function readArticles(ctx: ReadContext): Promise<void> {
  const { result, client, model, fetchImpl, budget } = ctx
  const today = todayIso(ctx.now())
  let publishedRecently = ctx.auto.enabled ? await ctx.auto.cap.counted(adminDb()) : 0
  // Every incident known as the pass begins, given with each article it reads, so each is placed in the incident
  // it reports (DECISIONS.md, item 104); one list for the whole pass, cached with the instructions. The leads the
  // pass makes are listed after it (on the process's clock, as the database's, with a margin: those already listed are left out).
  const registerAt = new Date(Date.now() - 60_000)
  const register = client ? await inboxRegister(adminDb(), today) : []
  const listed = new Set(register.map((k) => k.id))

  /** Back to wait, unread, its try not counted: the model could not be used (result.aiError). */
  const putBack = (c: Candidate) => finish(c, 'pending', { attempts: c.attempts - 1, note: `Not read yet: the model could not be used (${result.aiError}).` })
  /** Room for its lead: always for an article that has one already (requeueRefused), which is not counted again. */
  const room = (c: Candidate) => !!c.leadId || budget.leads > 0
  const take = (c: Candidate) => {
    if (c.leadId) result.reread += 1
    else {
      budget.leads -= 1
      result.leads += 1
    }
  }
  /** A lead counted by take() that was not made after all: the article was added to a record instead. */
  const untake = (c: Candidate) => {
    if (c.leadId) result.reread -= 1
    else {
      budget.leads += 1
      result.leads -= 1
    }
  }
  const setupFailed = (error: string) => {
    if (!result.aiError) {
      result.aiError = error
      console.error(`[news-scan] the model could not be used (${error}); this pass reads no more articles and leaves them waiting`)
    }
  }

  /**
   * Closed without an editor: an article that has a lead already gets it
   * closed; a clearly irrelevant one stays in the scan log as before, never a
   * lead; the rest (low confidence, a roundup, outside the US) become closed
   * leads, kept for audit.
   */
  const closeReading = async (c: Candidate, patch: Reading, why: AutoCloseReason) => {
    if (!c.leadId && patch.assessment.relevance === 'not_relevant' && patch.assessment.confidence !== 'low') {
      result.skipped += 1
      return finish(c, 'skipped', patch)
    }
    if (c.leadId) result.reread += 1
    result.closed += 1
    return makeLead(c, patch, { close: { status: 'out_of_scope', reason: autoClosedTriageReason(why, patch.assessment.reason), why } })
  }

  /**
   * Compared, in one call, with the records in the same place and week, the
   * incidents other articles reported there that are not records yet (open
   * groups), and the known incident the reading names: true when that settled
   * it (added to the record, an update lead for the editors, another report
   * joined to an open group's lead, or put back), false when the article goes
   * on as before. `taken`: its lead was already counted (take()).
   */
  const coverage = async (c: Candidate, patch: Reading, read: ArticleRead, ids: readonly string[], groupIds: readonly string[] = [], taken = false): Promise<boolean> => {
    if (!client || (!ids.length && !groupIds.length)) return false
    const [targets, groups] = await Promise.all([loadMatchTargets(adminDb(), ids), openGroups(adminDb(), groupIds.filter((id) => id !== c.leadId))])
    if (!targets.length && !groups.length) return false
    /** Back to wait with its reading kept, its try not counted: the comparison waits for a pass that can use the model. */
    const holdBack = async () => {
      if (taken) untake(c)
      await finish(c, 'pending', { assessment: patch.assessment, model: patch.model, usage: patch.usage ?? null, attempts: c.attempts - 1, note: `Not compared yet: the model could not be used (${result.aiError}).` })
      return true
    }
    if (result.aiError) return holdBack()
    const article = { headline: c.headline, outlet: bestOutlet(c, patch.assessment.article), url: c.url, publishedAt: c.publishedAt?.toISOString() ?? null, text: read.text, today }
    const res = await judgeSameIncident(client, model, article, patch.assessment, targets, ctx.endBy === undefined ? ctx.limits : { ...ctx.limits, endBy: ctx.endBy }, groups.map(groupTarget))
    if (!res.ok) {
      if (res.setup) {
        setupFailed(res.error)
        return holdBack()
      }
      // Could not compare: an editor sees the records it is near, as before.
      patch.note = `Not compared with ${[...targets.map((t) => t.id), ...groups.map((g) => g.key)].join(', ')}: ${res.error}`
      return false
    }
    patch.usage = addUsage(patch.usage, res.usage)
    const m = res.match
    const said = String(m.same_incident_as ?? '').trim().toUpperCase()
    const target = targets.find((t) => t.id === said)
    // An open incident is joined at low confidence too when the reading named it (namedTheSame): a headline alone rarely settles more.
    const group = !target && (m.confidence !== 'low' || namedTheSame(patch.assessment, said)) ? groups.find((g) => g.key === said) : undefined
    const matched = !!target && m.confidence !== 'low'
    const match: StoredMatch = {
      candidates: targets.map((t) => t.id),
      groups: groups.map((g) => g.leadId),
      incident_id: matched ? target!.id : null,
      lead_id: group?.leadId ?? null,
      ...(group ? { against: group.primary.id } : {}),
      confidence: m.confidence,
      reason: m.reason,
      supported_sentences: Array.isArray(m.supported_sentences) ? m.supported_sentences : [],
      new_information: !!m.new_information,
      outcome: 'none',
    }
    patch.assessment = { ...patch.assessment, match }
    if (group) {
      // Another report of an incident already in the inbox: it joins that incident's lead, whose record cites it.
      const joined = await joinGroup(
        c,
        { assessment: { ...patch.assessment, match: { ...match, outcome: 'grouped' } }, model: patch.model, usage: patch.usage ?? null, note: [patch.note, `Another report of the incident of lead ${group.key}, listed there.`].filter(Boolean).join(' ') },
        group.leadId,
      )
      if (joined) {
        if (taken) untake(c)
        result.grouped += 1
        return true
      }
      // An editor triaged that lead meanwhile: the article goes on as before.
      patch.assessment = { ...patch.assessment, match: { ...match, lead_id: null, why: 'that lead was triaged meanwhile' } }
      return false
    }
    if (!matched) return false

    // The same incident as a record already here.
    const details = patch.assessment.article
    const fullText = read.fromPage || isBlueskyPostUrl(c.url)
    const source = newSource({ url: c.url, headline: c.headline, outlet: bestOutlet(c, details), publishedAt: bestDate(c, details), wire: details?.wire ?? null, leadSource: c.leadSource, today })
    // An official finding it reports is added with it only when that is all that is new (DECISIONS.md, item 97).
    const findings = target!.scanOwned ? findingUpdate(patch.assessment, target!, { today, sourceType: source.sourceType }) : null
    const gate = target!.scanOwned
      ? attachGate({
          assessment: patch.assessment,
          model: patch.model,
          article: { url: c.url, headline: c.headline, outlet: source.outlet, title: source.title, leadSource: c.leadSource, fullText },
          match: { confidence: m.confidence, sameRecord: true },
          sourceCount: target!.sourceCount,
          findings,
        })
      : { ok: false, reasons: ['a person has reviewed or edited the record, so an editor adds it'] }
    let reasons = gate.reasons
    if (gate.ok) {
      const out = await attachToRecord({ candidate: c, reading: { assessment: { ...patch.assessment, match: { ...match, outcome: 'attached' } }, model: patch.model, usage: patch.usage ?? null }, target: target!, supportedSentences: match.supported_sentences, source })
      if (out.ok) {
        if (taken) untake(c)
        result.attached += 1
        result.updatedRecords.push({ id: out.id, sourceIds: [out.sourceId] })
        return true
      }
      reasons = [out.reason]
    }
    // A headline the scan could not read in full, or a report of a record that has its fill of sources,
    // adds nothing an editor could use (unless it reports something new, an official finding among it): closed as a duplicate of that record, which names it.
    const nothingToAdd = (r: string) => r.startsWith('only the feed snippet') || r.startsWith('no article address') || r.includes('sources already')
    if (target!.scanOwned && gate.reasons.length && gate.reasons.every(nothingToAdd) && m.confidence === 'high' && !match.new_information && !findings && patch.assessment.relevance === 'new_incident') {
      if (taken) untake(c)
      if (c.leadId) result.reread += 1
      result.closed += 1
      await makeLead(
        c,
        { ...patch, assessment: { ...patch.assessment, match: { ...match, outcome: 'none', why: reasons.join('; ') } }, note: `Reports ${target!.id}, already on the site; not added: ${reasons.join('; ')}.` },
        { close: { status: 'duplicate', reason: `${AUTO_CLOSED_REASON_PREFIX}Reports ${target!.id}, already on the site; ${reasons.join('; ')}.`, why: 'covered', incidentId: target!.id }, matchedIncidentId: target!.id },
      )
      return true
    }
    // An update lead for the editors, naming the record; the scan never changes it.
    if (!taken) {
      if (!room(c)) {
        result.retrying += 1
        await finish(c, 'pending', patch)
        return true
      }
      take(c)
    }
    await makeLead(
      c,
      { ...patch, assessment: { ...patch.assessment, match: { ...match, outcome: 'update', why: reasons.join('; ') } }, note: `Reports ${target!.id}; not added to it by itself: ${reasons.join('; ')}.` },
      { matchedIncidentId: target!.id },
    )
    return true
  }

  /**
   * A lead for the editors, or, when publishing from news reports is on and
   * the reading passes every check, a record published with its lead linked.
   * A new incident that is not published says why, for the editors.
   */
  const deliver = async (c: Candidate, patch: Reading, read: ArticleRead) => {
    const a = patch.assessment
    if (!ctx.auto.enabled || a.relevance !== 'new_incident') return makeLead(c, patch)
    const gate = autopublishGate({
      assessment: a,
      model: patch.model,
      article: { url: c.url, headline: c.headline, leadSource: c.leadSource, fromPage: read.fromPage },
      today,
      publishedLast24h: publishedRecently,
      maxPerDay: ctx.auto.cap.max,
      limitReason: ctx.auto.cap.reason,
    })
    let reasons = gate.reasons
    // Near an incident other articles reported that is not a record yet, or a lead with other reports: an editor builds the record from all of them.
    const nearGroups = (a.possible_groups ?? []).filter((id) => id !== c.leadId)
    if (nearGroups.length) reasons = [...reasons, `possible duplicate of lead ${nearGroups.map(groupKey).join(', ')}, which other articles reported`]
    if (await hasOtherReports(c)) reasons = [...reasons, 'its lead has other reports of the incident, for an editor to build the record from']
    let reading: StoredAssessment = a
    if (gate.ok && !reasons.length) {
      const out = await publishFromNews(c, patch, { cap: ctx.auto.cap, today })
      if (out.ok) {
        publishedRecently += 1
        result.published += 1
        result.publishedRecords.push({ id: out.id, sourceIds: out.sourceIds })
        return
      }
      reasons = [out.reason]
      if (out.duplicates) {
        reading = { ...a, possible_duplicates: out.duplicates }
        // Published by another pass a moment ago: if it is the same incident, this article is added to that record.
        if (await coverage(c, { ...patch, assessment: reading }, read, out.duplicates, [], true)) return
      }
    }
    await makeLead(c, { ...patch, assessment: reading, note: `Not published automatically: ${reasons.join('; ')}.` })
  }

  /** The known incident the reading names (known_incident), if it was listed with it: a record, or an open group's lead. */
  const namedIncident = async (a: StoredAssessment): Promise<{ record: string | null; group: string | null }> => {
    const key = (a.known_incident ?? '').trim().toUpperCase()
    if (!key || !a.known?.includes(key)) return { record: null, group: null }
    if (RECORD_ID.test(key)) return { record: key, group: null }
    return { record: null, group: await leadIdForKey(adminDb(), key) }
  }

  /** A reading, whatever it says: closed, added to a record, joined to an incident in the inbox, or a lead. */
  const handleReading = async (c: Candidate, patch: Reading, read: ArticleRead) => {
    const a = patch.assessment
    const named = await namedIncident(a)
    const why = autoCloseReason(a)
    if (why) {
      // It names an incident already known (a follow-up that states no place, say): compared with that first.
      if (why !== 'roundup' && (named.record || named.group) && (await coverage(c, patch, read, named.record ? [named.record] : [], named.group ? [named.group] : []))) return
      return closeReading(c, patch, why)
    }
    const ids = [...new Set([...a.possible_duplicates, ...(named.record ? [named.record] : [])])].slice(0, 5)
    const groupIds = [...new Set([...(a.possible_groups ?? []), ...(named.group ? [named.group] : [])])].slice(0, 4)
    if ((ids.length || groupIds.length) && (await coverage(c, patch, read, ids, groupIds))) return
    if (room(c)) {
      take(c)
      await deliver(c, patch, read)
    } else {
      result.retrying += 1
      await finish(c, 'pending', patch)
    }
  }

  const process1 = async (claimed: Candidate) => {
    let c = claimed
    if (result.aiError) return putBack(c)
    // A Google News headline: its publisher's own article, found through GDELT, is read in full instead (./resolve.ts).
    let found: ArticleRead | null = null
    let foundVia: string | null = null
    let lookupNote: string | null = null
    if (client && isGoogleNewsLink(c.url) && !(c.assessment && c.model) && !c.leadId) {
      const res = await findPublisherArticle(
        fetchImpl,
        { headline: c.headline, outlet: c.outlet, publishedAt: c.publishedAt, snippet: c.snippet },
        {
          now: ctx.now(),
          startBy: ctx.endBy === undefined ? ctx.deadline - ctx.callMs : ctx.endBy - LOOKUP_RESERVE_MS,
          gdeltTimeoutMs: ctx.endBy === undefined ? LOOKUP_MS : BUDGETED_LOOKUP_MS,
          pageTimeoutMs: ctx.endBy === undefined ? undefined : BUDGETED_PAGE_MS,
          gapMs: ctx.lookupGapMs ?? GDELT_POLICY.gapMs,
        },
      )
      if (!res.found && res.why === 'no_time') {
        // GDELT's turn would come too late in this pass: it waits for the next, its try not counted, unread.
        budget.articles += 1
        return finish(c, 'pending', { attempts: c.attempts - 1, note: 'Waiting to look up its publisher’s own address in GDELT: no time was left in this pass.' })
      }
      if (res.found) {
        const headline = publisherHeadline(c.headline, c.outlet) || c.headline
        const moved = await moveToPublisher(c, res.url, headline)
        if (!moved.ok) {
          budget.articles += 1
          result.skipped += 1
          return finish(c, 'skipped', { note: moved.note })
        }
        foundVia = c.url
        c = { ...c, url: res.url, headline }
        found = res.read
        if (res.read.fromPage) result.resolved += 1
      } else if (res.asked) lookupNote = `Read from its Google News headline: ${res.why}.`
    }
    const read = found ?? (await readArticleText(fetchImpl, c, ctx.endBy === undefined ? {} : { timeoutMs: BUDGETED_PAGE_MS }))
    if (!client) {
      result.read += 1
      const match = keywordMatch(`${c.headline} ${c.snippet ?? ''} ${read.text.slice(0, 2000)}`)
      // An article that has its lead already keeps it, whatever the rule says.
      if (c.leadId || (match && budget.leads > 0)) {
        take(c)
        await makeLead(c, { note: match ? 'Keyword match (no model configured).' : 'No model configured, and the headline did not match the keyword rule.' })
      } else {
        result.skipped += 1
        await finish(c, 'skipped', { note: 'No model configured, and the headline did not match the keyword rule.' })
      }
      return
    }
    const fallbackDay = c.publishedAt ? todayIso(c.publishedAt) : today
    // Read in an earlier pass but held back by the daily limit: use that reading, with the page's details as read now.
    if (c.assessment && c.model) {
      result.read += 1
      const earlier = c.assessment
      const assessment: StoredAssessment = {
        ...earlier,
        possible_groups: await possibleGroups(adminDb(), earlier, fallbackDay, c.leadId),
        article: read.fromPage ? articleDetails(c, read, earlier.article?.found_via) : (earlier.article ?? articleDetails(c, read)),
      }
      return handleReading(c, { assessment, model: c.model, usage: c.usage, note: null }, read)
    }
    // Another article's call was refused while this page loaded.
    if (result.aiError) return putBack(c)
    // Every incident known that it may report, listed with it (a follow-up story often names neither the place nor the date), and those this pass found since.
    const since = await inboxRegister(adminDb(), today, { createdSince: registerAt, exclude: listed })
    const res = await assessArticle(
      client,
      model,
      { headline: c.headline, outlet: read.meta?.siteName ?? c.outlet, url: c.url, publishedAt: c.publishedAt?.toISOString() ?? null, text: read.text, today, known: register, knownSince: since },
      // With a time to answer by, the reading leaves time for a comparison after it.
      ctx.endBy === undefined ? ctx.limits : { ...ctx.limits, endBy: ctx.endBy - COMPARE_RESERVE_MS },
    )
    if (!res.ok && res.setup) {
      // The key, its permission, the model or the request's format: not this article. Nothing more is read this pass, and nothing is sent on unread.
      setupFailed(res.error)
      return putBack(c)
    }
    result.read += 1
    if (!res.ok) {
      if (res.retry && c.attempts < MAX_ATTEMPTS) {
        result.retrying += 1
        await finish(c, 'pending', { note: res.error, usage: res.usage ?? null })
      } else if (!res.retry && room(c)) {
        // Declined or unreadable for good: an editor decides.
        take(c)
        await makeLead(c, { note: res.error, usage: res.usage ?? null })
      } else {
        result.failed += 1
        await finish(c, 'failed', { note: res.error, usage: res.usage ?? null })
      }
      return
    }
    const a = res.assessment
    const [possibleDuplicates, nearGroups] = await Promise.all([recordsNear(a, fallbackDay), possibleGroups(adminDb(), a, fallbackDay, c.leadId)])
    const stored: StoredAssessment = {
      ...a,
      possible_duplicates: possibleDuplicates,
      possible_groups: nearGroups,
      ...knownKept(a.known_incident, [...register, ...since]),
      article: articleDetails(c, read, foundVia),
    }
    await handleReading(c, { assessment: stored, model: res.model, usage: res.usage, note: lookupNote }, read)
  }

  const tried: string[] = []
  for (;;) {
    if (result.aiError) {
      result.stoppedAt = 'ai_error'
      break
    }
    if (ctx.now().getTime() + ctx.callMs > ctx.deadline) {
      result.stoppedAt = 'deadline'
      break
    }
    if (budget.articles <= 0) {
      result.stoppedAt = 'article_limit'
      break
    }
    // Past the daily lead limit, only articles that have their lead already are read.
    const limited = budget.leads <= 0
    const batch = await claim(Math.min(ctx.concurrency, limited ? ctx.concurrency : budget.leads, budget.articles), tried, limited, ctx.scope)
    if (!batch.length) {
      if (limited) result.stoppedAt = 'daily_limit'
      break
    }
    tried.push(...batch.map((c) => c.id))
    // Articles read before (held back by the limit) are not read by the model again.
    budget.articles -= batch.filter((c) => !(c.assessment && c.model)).length
    await Promise.all(
      batch.map((c) =>
        process1(c).catch(async (err) => {
          result.retrying += 1
          await finish(c, 'pending', { note: `Pass error: ${(err as Error).message.slice(0, 300)}` })
        }),
      ),
    )
  }
}

/** Articles still waiting to be read in a scope. */
export async function waitingCount(scope: ReadScope): Promise<number> {
  const [left] = await adminDb()
    .select({ n: count() })
    .from(newsCandidates)
    .where(and(inArray(newsCandidates.status, ['pending', 'working']), lt(newsCandidates.attempts, MAX_ATTEMPTS), inScope(scope)))
  return left?.n ?? 0
}

export async function runNewsScan(opts: ScanOptions = {}): Promise<ScanResult> {
  const now = opts.now ?? (() => new Date())
  const started = now().getTime()
  // A budgeted pass ends all its work by `endBy`; otherwise only new articles stop at the deadline.
  const endBy = opts.budgetMs && opts.budgetMs > 0 ? started + opts.budgetMs - BUDGET_MARGIN_MS : undefined
  const deadline = endBy ?? opts.deadline ?? started + 270_000
  const fetchImpl = opts.fetchImpl ?? fetch
  const client = opts.client === undefined ? scanClientFromEnv() : opts.client
  const model = opts.model ?? process.env.NEWS_SCAN_MODEL ?? DEFAULT_SCAN_MODEL
  const maxLeads = opts.maxLeadsPerDay ?? Number(process.env.NEWS_SCAN_MAX_LEADS_PER_DAY ?? 40)
  const settings = autopublishSettings()
  // Only Claude's readings are ever published; the keyword rule only makes leads.
  const autoEnabled = !!client && (opts.autopublish ?? settings.enabled)
  const result = emptyResult({ ai: !!client, model: client ? model : null, autopublish: autoEnabled })
  const scope: ReadScope = { backfillId: null }

  if (opts.collect !== false) {
    // In a budgeted pass GDELT's queries end in time to answer; the articles they find are read by the next passes.
    const gdelt = endBy === undefined ? opts.gdelt : { ...opts.gdelt, budgetMs: Math.max(0, Math.min(opts.gdelt?.budgetMs ?? GDELT_POLICY.budgetMs, endBy - now().getTime() - COLLECT_RESERVE_MS)) }
    const { items, errors, tried } = await fetchFeeds(fetchImpl, process.env, { now: now(), gdelt })
    result.collected = items.length
    result.feedErrors = errors
    // Also in the platform's logs, where the scheduled pass's answer is not kept.
    if (errors.length) console.warn('[news-scan] sources failed:', JSON.stringify(errors))
    result.allFeedsFailed = tried > 0 && errors.length === tried
    result.added = await addCandidates(items, scope)
  }

  // Articles sent to the inbox unread, when the model API refused the key, are read now.
  if (client) {
    result.requeued = await requeueRefused()
    if (result.requeued) console.info(`[news-scan] reading again ${result.requeued} articles sent to the editors unread when the model API refused the key`)
  }
  // Open leads whose reading the scan now closes by itself (not relevant, a roundup, outside the US).
  result.cleaned = await closeAutoClosable()
  if (result.cleaned) console.info(`[news-scan] closed ${result.cleaned} open leads whose reading is not relevant, a roundup or outside the US`)

  // The whole inbox sorted into incidents (item 102), once a lead was made since the last sort: one call that
  // may take a minute or two, so only in a pass that is not budgeted (the morning's first), and never past half of it.
  // A sort that fails is tried again by the next pass; the pass goes on without it.
  if (client && opts.sort !== false && endBy === undefined && !result.aiError) {
    try {
      const sorted = await sortInbox({ client, model, now, limits: { timeoutMs: Math.max(MIN_CALL_MS, Math.min(SORT_CALL_MS, (deadline - now().getTime()) / 2)), maxRetries: 0 } })
      result.sorted = sorted.merged + sorted.matched + sorted.setAside
      if (sorted.ran) console.info(`[news-scan] sorted ${sorted.listed} open leads: ${sorted.merged} joined to another lead of their incident, ${sorted.matched} tied to a record, ${sorted.setAside} set aside${sorted.error ? ` (not sorted: ${sorted.error})` : ''}`)
      if (sorted.setupError) {
        result.aiError = sorted.setupError
        console.error(`[news-scan] the model could not be used (${sorted.setupError}); this pass reads no articles and leaves them waiting`)
      }
    } catch (e) {
      console.error(`[news-scan] the inbox could not be sorted: ${(e as Error).message}`)
    }
  }

  // Leads that report one incident become one, and a lead is tied to the record it reports (item 98).
  // A budgeted pass compares only while its first articles could still start after, so reading is not held up.
  if (client && opts.regroup !== false && !result.aiError) {
    const budgeted = endBy !== undefined
    const rg = await regroupLeads({
      client,
      model,
      now,
      limits: budgeted ? { timeoutMs: REGROUP.budgetedCallMs, maxRetries: 0, endBy: deadline - BUDGETED_ARTICLE_MS } : DEFAULT_CALL_LIMITS,
      until: budgeted ? deadline - BUDGETED_ARTICLE_MS - REGROUP.budgetedCallMs : Math.min(started + 60_000, deadline - CALL_MS),
      maxCompare: budgeted ? REGROUP.budgetedCompare : REGROUP.compare,
      maxExamine: budgeted ? REGROUP.budgetedExamine : REGROUP.examine,
    })
    result.regrouped = rg.grouped + rg.matched
    if (result.regrouped) console.info(`[news-scan] regrouped ${rg.grouped} leads into the incident another lead reports, and tied ${rg.matched} to the record they report`)
    if (rg.setupError) {
      result.aiError = rg.setupError
      console.error(`[news-scan] the model could not be used (${rg.setupError}); this pass reads no articles and leaves them waiting`)
    }
  }

  // The daily limits count leads made, and records published, in the last 24 hours.
  const dayAgo = new Date(now().getTime() - 86_400_000)
  await readArticles({
    scope,
    client,
    model,
    fetchImpl,
    now,
    deadline,
    concurrency: opts.concurrency ?? 6,
    callMs: endBy === undefined ? CALL_MS : BUDGETED_ARTICLE_MS,
    limits: endBy === undefined ? DEFAULT_CALL_LIMITS : BUDGETED_CALL_LIMITS,
    endBy,
    auto: { enabled: autoEnabled, cap: { max: opts.maxAutoPublishPerDay ?? settings.maxPerDay, counted: (db) => publishedSince(dayAgo, db) } },
    budget: { leads: Math.max(0, maxLeads - (await leadsCreatedSince(dayAgo))), articles: Number.POSITIVE_INFINITY },
    lookupGapMs: opts.gdelt?.gapMs,
    result,
  })

  result.remaining = await waitingCount(scope)
  result.ok = !result.allFeedsFailed && !result.aiError
  return result
}
