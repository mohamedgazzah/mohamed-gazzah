/**
 * Prepared updates (DECISIONS.md, item 100): a published record (live or
 * unpublished) read again from its sources, with the coverage found since,
 * and written again whole, for an editor to read and vote on. The rules are
 * in ./update-proposal.ts (pure), the model's calls in
 * src/server/jobs/news/update-calls.ts, the database's rules in
 * drizzle/0015_prepared_updates_rules.sql.
 *
 * A preparation is done in short calls (the job, /api/jobs/prepare-update, or
 * the page while it is open), each answering within about 80 seconds, as a
 * news backfill is (src/server/jobs/news/backfill.ts): each takes the
 * proposal's lease, carries on from the phase it is in, saves what it did and
 * lets go. The phases: the record's sources read again; searches for more
 * coverage (Google News and GDELT, from three days before the incident to
 * now), with the addresses given; those articles read; each compared with the
 * record, and the ones that report it sorted (their kind, a copy of another,
 * part of the harassment); the record written again. The rewrite is the one
 * long call: from the job it runs after the response (`background`), so that
 * the call still answers in time.
 *
 * Nothing in the record changes until Approve. Approve saves the proposed
 * record as the editor, claiming the proposal in the same transaction, then
 * carries it through review and publication as far as the rules allow, as a
 * lead's vote does (carryThrough() in ./leads.ts): with one editor, published
 * at once with the public note; otherwise in the review queue.
 */
import 'server-only'
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm'
import { adminDb, withActor } from '@/db/admin'
import { incidents, NEWS_SCAN_ACTOR_ID, publications, publishedIncidents, updateProposals, users, type Incident, type PublicChange } from '@/db/schema'
import { todayIso } from '@/lib/format'
import type { NewsUsage, StoredAssessment, StoredMatch } from '@/lib/news-assessment'
import {
  MAX_CANDIDATES,
  SOURCE_TEXT_CHARS,
  UPDATE_PHASE_LABELS,
  UPDATE_STATUS_LABELS,
  type CallUsage,
  type Candidate,
  type ChangeLine,
  type PrepareState,
  type SourceText,
  type UpdatePhase,
  type UpdateProposalStatus,
} from '@/lib/prepared-update'
import { stateByFips } from '@/lib/states'
import type { IncidentDraftInput } from '@/lib/validation'
import { addUsage, assessArticle, DEFAULT_SCAN_MODEL, type CallLimits, type KnownIncidentLine, type ScanClient } from '@/server/jobs/news/assess'
import { judgeSameIncident, loadMatchTargets, summarySentences } from '@/server/jobs/news/coverage'
import { fetchFeeds, GDELT_POLICY, readArticleText, type GdeltPolicy } from '@/server/jobs/news/feeds'
import { isGoogleNewsLink, isPublicWebAddress } from '@/server/jobs/news/parse'
import { findPublisherArticle } from '@/server/jobs/news/resolve'
import { searchFromEnv } from '@/server/jobs/news/scan'
import { sitemapCache } from '@/server/jobs/news/sitemap'
import { dailyLimitUsd, isDailyLimit } from '@/server/jobs/news/spend'
import type { SearchClient } from '@/server/jobs/news/websearch'
import { classifyUpdateSources, proposeUpdateQueries, writeUpdatedRecord, type UpdateSourceText } from '@/server/jobs/news/update-calls'
import { audit } from './audit'
import { namedPeople, sourceKey } from './combine-proposal'
import { carryThrough, type VoteResult } from './leads'
import { loadDraft, saveIncident, soleEditorId, WorkflowError } from './incidents'
import { can } from './permissions'
import type { SessionUser } from './session'
import {
  addedReports,
  applyClasses,
  candidatesFrom,
  changesNothing,
  cleanQueries,
  fallbackQueries,
  knownFor,
  matchOutcome,
  namingSources,
  numberedSources,
  plainSentences,
  proposedFrom,
  recordLines,
  searchWindowOf,
  sourcesOnly,
  updateFingerprint,
  updateRows,
} from './update-proposal'

/** Why a preparation stops when Claude cannot be used: the day's limit on model spending, or a refused request. */
function setupMessage(error: string, env: Partial<NodeJS.ProcessEnv>): string {
  return isDailyLimit(error)
    ? `Today’s model spending reached the daily limit ($${dailyLimitUsd(env).toFixed(2)}). Prepare it again tomorrow.`
    : `Claude refused the request (${error}). Check ANTHROPIC_API_KEY and NEWS_SCAN_MODEL, then prepare it again.`
}

export type UpdateProposal = typeof updateProposals.$inferSelect

/** The work of one call, so that it answers within about 80 seconds (Cloudflare cuts a request at 100). */
export const PREPARE_CHUNK_MS = 75_000
/** A call holds the proposal this long, in case it dies without letting go. */
const LEASE_SECONDS = 150
/** The rewrite, when it runs after the response: within the job's 300 seconds. */
const BACKGROUND_WRITE_MS = 240_000
/** The rewrite within a call needs about this long; with less left, the next call does it. */
const INLINE_WRITE_MS = 60_000
/** One model call within a chunk, as a backfill's. */
const CALL_LIMITS: CallLimits = { timeoutMs: 25_000, maxRetries: 0 }
/** Tries at a step before the preparation moves on without it. */
const MAX_TRIES = 2

export const NO_MODEL_MESSAGE = 'Preparing an update needs Claude: set ANTHROPIC_API_KEY (and leave NEWS_SCAN_AI unset). Nothing was prepared.'
export const SAVE_REASON = 'Updated from a prepared update, read and approved'
export const PREPARED_UPDATE_COMMENT =
  'Approved as a prepared update: the editor read the updated record field by field, with its sources and what changed, and voted to approve it, confirming each checklist item.'

/** A preparation that cannot start or go on, with the HTTP status the job answers with. */
export class PrepareRefused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'PrepareRefused'
  }
}

/** Where a preparation stands, as the job answers and the page shows it. */
export type PrepareOutcome = {
  id: string
  incidentId: string
  status: UpdateProposalStatus
  phase: UpdatePhase
  /** continue: call again; wait: the rewrite is running, call again in a little while; done: nothing more to do. */
  next: 'continue' | 'wait' | 'done'
  message: string
  page: string
}

export const updatePage = (incidentId: string) => `/admin/incidents/${incidentId}/update`

function progress(p: UpdateProposal, current?: { sources: number }): string {
  const s = p.state
  const cands = s.candidates ?? []
  switch (p.status) {
    case 'ready':
      return p.writtenBy === 'sources_only' ? `Ready: the new sources added, not rewritten (${p.fallbackReason ?? 'see the page'}).` : 'Ready to read and vote on.'
    case 'preparing':
      break
    default:
      return `${UPDATE_STATUS_LABELS[p.status]}${p.status === 'failed' && p.error ? `: ${p.error}` : '.'}`
  }
  switch (p.phase) {
    case 'reread':
      return `Reading the record’s sources again: ${p.texts.length}${current ? ` of ${current.sources}` : ''} read.`
    case 'search':
      return 'Searching for more coverage.'
    case 'read':
      return `Reading the articles found: ${cands.filter((c) => c.read).length} of ${cands.length} read.`
    case 'compare':
      return `Checking which report this incident: ${cands.filter((c) => c.compared).length} of ${cands.filter((c) => c.read).length} checked.`
    case 'write':
      return s.writingUntil && s.writingUntil > Date.now() ? 'Writing the updated record.' : `Writing the updated record${s.writeAttempts ? ` (try ${s.writeAttempts + 1})` : ''}.`
    default:
      return UPDATE_PHASE_LABELS[p.phase]
  }
}

export function outcomeOf(p: UpdateProposal, current?: { sources: number }): PrepareOutcome {
  const writing = p.status === 'preparing' && !!p.state.writingUntil && p.state.writingUntil > Date.now()
  return {
    id: p.id,
    incidentId: p.incidentId,
    status: p.status,
    phase: p.phase,
    next: p.status !== 'preparing' ? 'done' : writing ? 'wait' : 'continue',
    message: progress(p, current),
    page: updatePage(p.incidentId),
  }
}

// ---------------------------------------------------------------------------
// Starting
// ---------------------------------------------------------------------------

/** The proposal being prepared or ready for a record, if any. */
async function openProposal(incidentId: string): Promise<UpdateProposal | null> {
  const [p] = await adminDb()
    .select()
    .from(updateProposals)
    .where(and(eq(updateProposals.incidentId, incidentId), inArray(updateProposals.status, ['preparing', 'ready'])))
  return p ?? null
}

/**
 * Starts preparing an update of a record, as `actorId` (an editor, or the news
 * scan's account for the job), with the article addresses given; or returns
 * the one already being prepared, or ready for the record as it stands.
 * `restart` sets an open one aside (discarded) and starts again. Needs Claude.
 */
export async function startPreparation(actorId: string, incidentId: string, opts: { urls: readonly string[]; restart?: boolean; client: ScanClient | null }): Promise<UpdateProposal> {
  if (!opts.client) throw new PrepareRefused(NO_MODEL_MESSAGE, 503)
  const db = adminDb()
  const [inc] = await db.select().from(incidents).where(eq(incidents.id, incidentId))
  if (!inc) throw new PrepareRefused(`Record ${incidentId} not found.`, 404)
  if (inc.combinedInto) throw new PrepareRefused(`${incidentId} was combined into ${inc.combinedInto}: prepare the update of ${inc.combinedInto} instead.`, 409)
  if (!inc.firstPublishedAt || inc.workflowStatus === 'excluded') throw new PrepareRefused(`${incidentId} has never been published: only a published record (live or unpublished) can have a prepared update.`, 409)
  const open = await openProposal(incidentId)
  if (open && !opts.restart && open.baseRevision === inc.revision) return open
  if (open) {
    await withActor(actorId, open.baseRevision < inc.revision ? 'A prepared update fell behind the record' : 'A prepared update was set aside to prepare it again', async (tx) => {
      if (open.baseRevision < inc.revision) await tx.update(updateProposals).set({ status: 'stale', leaseUntil: null }).where(eq(updateProposals.id, open.id))
      else {
        await tx
          .update(updateProposals)
          .set({ status: 'discarded', decidedBy: actorId, decidedAt: new Date(), decisionNote: 'Set aside to prepare it again.', leaseUntil: null })
          .where(eq(updateProposals.id, open.id))
        await audit(tx, actorId, 'update.discarded', 'incident', incidentId, { proposal: open.id, note: 'Set aside to prepare it again.' })
      }
    })
  }
  try {
    return await withActor(actorId, 'Started preparing an update', async (tx) => {
      const [row] = await tx.insert(updateProposals).values({ incidentId, baseRevision: inc.revision, urls: [...opts.urls], preparedBy: actorId }).returning()
      return row!
    })
  } catch (err) {
    // Two starts at once: the other one's proposal stands.
    const other = await openProposal(incidentId)
    if (other) return other
    throw err
  }
}

// ---------------------------------------------------------------------------
// Carrying on
// ---------------------------------------------------------------------------

export type AdvanceOptions = {
  client: ScanClient | null
  fetchImpl?: typeof fetch
  model?: string
  /** The call's clock, epoch milliseconds (tests set it). */
  now?: () => number
  /** Epoch milliseconds by which the call answers (default: now + PREPARE_CHUNK_MS). */
  deadline?: number
  /** Runs a task after the response (the job's after()); without it, the rewrite runs within the call when there is time. */
  background?: (task: () => Promise<void>) => void
  /** How GDELT is asked as a source (tests shorten it). */
  gdelt?: Partial<GdeltPolicy>
  /** The web search for a Google News link's own article; default one from ANTHROPIC_API_KEY when `client` is, none in tests. */
  search?: { client: SearchClient; model: string } | null
  env?: NodeJS.ProcessEnv
}

async function lease(id: string, seconds: number): Promise<UpdateProposal | null> {
  const [row] = await adminDb()
    .update(updateProposals)
    .set({ leaseUntil: sql`now() + make_interval(secs => ${seconds})` })
    .where(and(eq(updateProposals.id, id), eq(updateProposals.status, 'preparing'), sql`(${updateProposals.leaseUntil} is null or ${updateProposals.leaseUntil} < now())`))
    .returning()
  return row ?? null
}

/** Saves what a call did, while the proposal is still being prepared; false once it is not (the record changed, say). */
async function save(id: string, patch: Partial<typeof updateProposals.$inferInsert>): Promise<boolean> {
  const rows = await adminDb()
    .update(updateProposals)
    .set(patch)
    .where(and(eq(updateProposals.id, id), eq(updateProposals.status, 'preparing')))
    .returning({ id: updateProposals.id })
  return rows.length > 0
}

async function load(id: string): Promise<UpdateProposal | null> {
  const [p] = await adminDb().select().from(updateProposals).where(eq(updateProposals.id, id))
  return p ?? null
}

const usageOf = (step: string, model: string, u: NewsUsage | null | undefined): CallUsage => ({
  step,
  model,
  input_tokens: u?.input_tokens ?? 0,
  output_tokens: u?.output_tokens ?? 0,
  cache_read_input_tokens: u?.cache_read_input_tokens ?? 0,
  cache_creation_input_tokens: u?.cache_creation_input_tokens ?? 0,
})

const totalUsage = (calls: readonly CallUsage[]): NewsUsage => calls.reduce<NewsUsage>((t, c) => addUsage(t, c), addUsage(null, null))

/** Runs `fn` over `items`, `size` at a time, while `more()` holds. */
async function inBatches<T>(items: readonly T[], size: number, more: () => boolean, fn: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length && more(); i += size) await Promise.all(items.slice(i, i + size).map(fn))
}

/** The record as the comparison and the reading know it: one line. */
function knownLine(id: string, d: IncidentDraftInput, live = true): KnownIncidentLine {
  return {
    id,
    title: d.title,
    place: [d.city, stateByFips(d.stateFips)?.name].filter(Boolean).join(', '),
    date: d.dateStart,
    status: live ? 'on the site' : 'published before, not on the site now',
    summary: summarySentences(d.summary)[0] ?? '',
  }
}

/**
 * One call's work on a preparation: from the phase it is in, as far as its
 * time allows. Returns where it then stands. Another call holding the
 * proposal, or a rewrite running, is answered with `next: 'wait'`.
 */
export async function advancePreparation(id: string, opts: AdvanceOptions): Promise<PrepareOutcome> {
  const now = opts.now ?? Date.now
  const started = now()
  const deadline = opts.deadline ?? started + PREPARE_CHUNK_MS
  const timeLeft = () => deadline - now()
  const fetchImpl = opts.fetchImpl ?? fetch
  const model = opts.model ?? opts.env?.NEWS_SCAN_MODEL ?? process.env.NEWS_SCAN_MODEL ?? DEFAULT_SCAN_MODEL
  const existing = await load(id)
  if (!existing) throw new PrepareRefused('Prepared update not found.', 404)
  if (existing.status !== 'preparing') return outcomeOf(existing)
  const client = opts.client
  if (!client) {
    await save(id, { status: 'failed', error: NO_MODEL_MESSAGE, leaseUntil: null })
    return outcomeOf((await load(id))!)
  }
  let p = await lease(id, LEASE_SECONDS)
  if (!p) return { ...outcomeOf(existing), next: existing.status === 'preparing' ? 'wait' : 'done' }

  const loaded = await loadDraft(p.incidentId)
  if (!loaded || loaded.incident.revision !== p.baseRevision) {
    // The record moved on: the database marks it stale (drizzle/0015_prepared_updates_rules.sql); this one says so if it did not yet.
    if (loaded) await adminDb().update(updateProposals).set({ status: 'stale', leaseUntil: null }).where(and(eq(updateProposals.id, id), inArray(updateProposals.status, ['preparing'])))
    return outcomeOf((await load(id))!)
  }
  const current = loaded.draft
  const status = statusLine(loaded.incident)
  const today = todayIso(new Date(now()))
  let state: PrepareState = structuredClone(p.state)
  const calls = () => (state.calls ??= [])
  const limits = (): CallLimits => ({ ...CALL_LIMITS, endBy: deadline - 2_000 })
  let keepGoing = true
  const stop = async (patch: Partial<typeof updateProposals.$inferInsert>) => {
    keepGoing = await save(id, { ...patch, state, leaseUntil: null })
    return keepGoing
  }
  const fail = async (error: string) => {
    await save(id, { status: 'failed', error: error.slice(0, 500), state, leaseUntil: null, usage: totalUsage(calls()), model })
  }

  try {
    // 1. The record's sources, read again.
    if (p.phase === 'reread') {
      const texts: SourceText[] = [...p.texts]
      const done = new Set(texts.map((t) => t.sourceId))
      const todo = current.sources.map((s, i) => ({ s, n: i + 1 })).filter(({ s }) => !done.has(s.id))
      await inBatches(todo, 4, () => timeLeft() > 15_000, async ({ s, n }) => {
        const base = { n, sourceId: s.id, url: s.url, outlet: s.outlet, title: s.title }
        if (!isPublicWebAddress(s.url)) {
          texts.push({ ...base, text: '', fromPage: false, error: 'not the address of a public web page' })
          return
        }
        try {
          const read = await readArticleText(fetchImpl, { url: s.url, snippet: null }, { timeoutMs: 10_000 })
          texts.push({ ...base, text: read.text.slice(0, SOURCE_TEXT_CHARS), fromPage: read.fromPage, ...(read.fromPage ? {} : { error: 'the page could not be read' }) })
        } catch (err) {
          texts.push({ ...base, text: '', fromPage: false, error: (err as Error).message.slice(0, 200) })
        }
      })
      texts.sort((a, b) => a.n - b.n)
      const all = texts.length >= current.sources.length
      if (!(await save(id, { texts, phase: all ? 'search' : 'reread' }))) return outcomeOf((await load(id))!)
      p = { ...p, texts, phase: all ? 'search' : 'reread' }
      if (!all) return finish()
    }

    // 2. More coverage: Claude's searches (or the record's own words), with the addresses given.
    if (p.phase === 'search') {
      if (timeLeft() < 60_000) return finish()
      if (!state.queries) {
        const sentences = plainSentences(current.summary)
        const res = await proposeUpdateQueries(
          client,
          model,
          {
            title: current.title,
            sentences,
            date: current.dateStart,
            place: [current.city, stateByFips(current.stateFips)?.name].filter(Boolean).join(', '),
            sources: current.sources.map((s, i) => `[${i + 1}] ${s.outlet}: ${s.title}`),
          },
          { ...limits(), endBy: Math.min(deadline - 45_000, now() + 20_000) },
        )
        if (res.ok) calls().push(usageOf('searches', res.model, res.usage))
        else if (res.usage) calls().push(usageOf('searches', model, res.usage))
        const queries = res.ok ? cleanQueries(res.queries) : []
        state.queries = queries.length ? queries : fallbackQueries(current)
        state.queriesFrom = queries.length ? 'claude' : 'record'
      }
      const window = searchWindowOf(current.dateStart, new Date(now()))
      const feeds = await fetchFeeds(fetchImpl, opts.env ?? process.env, {
        now: new Date(now()),
        window,
        queries: state.queries,
        gdelt: { ...GDELT_POLICY, timeoutMs: 20_000, ...opts.gdelt, budgetMs: Math.max(0, Math.min(opts.gdelt?.budgetMs ?? 55_000, timeLeft() - 15_000)) },
      })
      const via = p.preparedBy === NEWS_SCAN_ACTOR_ID ? ('job' as const) : ('editor' as const)
      const picked = candidatesFrom({ given: p.urls.map((url) => ({ url, via })), found: feeds.items, sources: current.sources, max: MAX_CANDIDATES })
      state = { ...state, window: { start: window.start.toISOString().slice(0, 10), end: todayIso(window.end) }, searched: true, feedErrors: feeds.errors.slice(0, 20), candidates: picked.candidates, dropped: picked.dropped.slice(0, 50) }
      if (!(await save(id, { state, phase: 'read' }))) return outcomeOf((await load(id))!)
      p = { ...p, phase: 'read' }
    }

    // 3. Those articles, read: a Google News link's own page found in its outlet's sitemaps, or with a web search.
    if (p.phase === 'read') {
      const cands = state.candidates ?? []
      const sitemaps = sitemapCache()
      const search = opts.search !== undefined ? opts.search : opts.client ? searchFromEnv('prepare-update', opts.env ?? process.env) : null
      /** Why the lookups' web search could not be used (the day's limit on model spending, a refused key): the preparation stops. */
      let lookupSetup: string | null = null
      const readOne = async (c: Candidate) => {
        if (isGoogleNewsLink(c.url)) {
          if (deadline - now() < 40_000) return
          const until = Math.min(deadline - 25_000, now() + 40_000)
          const r = await findPublisherArticle(
            fetchImpl,
            { headline: c.headline, outlet: c.outlet, site: c.site ?? null, publishedAt: c.publishedAt ? new Date(c.publishedAt) : null, snippet: c.snippet },
            { now: new Date(now()), until, pageTimeoutMs: 10_000, sitemaps, search: search ? { ...search, limits: { timeoutMs: 25_000, maxRetries: 0, endBy: until } } : null },
          )
          if (r.found) Object.assign(c, { readUrl: r.url, text: r.read.text.slice(0, SOURCE_TEXT_CHARS), fromPage: r.read.fromPage, author: r.read.meta?.author ?? null, wire: r.read.wire ?? null, read: true })
          // Not looked up, for a reason that is not the article's: left unread, to be looked up when the preparation is started again.
          else if (r.setup) lookupSetup = r.setup
          else Object.assign(c, { text: c.snippet ?? '', fromPage: false, read: true, reason: `The publisher’s own page was not found (${r.why}).` })
        } else {
          const r = await readArticleText(fetchImpl, { url: c.url, snippet: c.snippet }, { timeoutMs: 10_000 })
          Object.assign(c, {
            text: r.text.slice(0, SOURCE_TEXT_CHARS),
            fromPage: r.fromPage,
            headline: c.headline || r.meta?.title || '',
            // The publisher's own name for itself, when its page was read (GDELT gives only its domain).
            outlet: (r.fromPage ? r.meta?.siteName : null) || c.outlet || r.meta?.siteName || null,
            publishedAt: r.meta?.publishedAt ?? (r.meta?.publishedDate ? `${r.meta.publishedDate}T12:00:00Z` : c.publishedAt),
            author: r.meta?.author ?? null,
            wire: r.wire ?? null,
            read: true,
          })
        }
        // A Google News link may lead to one of the record's sources, or to an article already listed.
        const key = c.readUrl ? sourceKey(c.readUrl) : null
        const asSource = key ? current.sources.findIndex((s) => sourceKey(s.url) === key) + 1 : 0
        const twice = key ? cands.find((o) => o !== c && o.readUrl && sourceKey(o.readUrl) === key && cands.indexOf(o) < cands.indexOf(c)) : undefined
        if (asSource) Object.assign(c, { outcome: 'duplicate', compared: true, reason: `Already one of the record’s sources ([${asSource}]).` })
        else if (twice) Object.assign(c, { outcome: 'duplicate', compared: true, reason: `The same article as ${twice.key}.` })
      }
      const safely = async (c: Candidate) => {
        try {
          await readOne(c)
        } catch (err) {
          Object.assign(c, { read: true, text: c.snippet ?? '', fromPage: false, reason: `It could not be read (${(err as Error).message.slice(0, 160)}).` })
        }
      }
      const direct = cands.filter((c) => !c.read && !isGoogleNewsLink(c.url))
      await inBatches(direct, 3, () => timeLeft() > 15_000, safely)
      for (const c of cands.filter((x) => !x.read && isGoogleNewsLink(x.url))) {
        if (timeLeft() < 30_000) break
        await safely(c)
        if (!c.read) break
      }
      if (lookupSetup) {
        await fail(setupMessage(lookupSetup, opts.env ?? process.env))
        return outcomeOf((await load(id))!)
      }
      const all = cands.every((c) => c.read)
      if (!(await save(id, { state, phase: all ? 'compare' : 'read' }))) return outcomeOf((await load(id))!)
      p = { ...p, phase: all ? 'compare' : 'read' }
      if (!all) return finish()
    }

    // 4. Which report this incident (only a clear match counts), then what each match is.
    if (p.phase === 'compare') {
      const cands = state.candidates ?? []
      const targets = await loadMatchTargets(adminDb(), [p.incidentId])
      const known = [knownLine(p.incidentId, current, loaded.incident.workflowStatus !== 'unpublished')]
      for (const c of cands.filter((x) => x.read && !x.compared && !x.fromPage)) {
        Object.assign(c, {
          compared: true,
          outcome: c.text ? 'snippet_only' : 'unreadable',
          reason: `${c.reason ? `${c.reason} ` : ''}${c.text ? 'Only its snippet could be read: listed, not used for any fact.' : 'It could not be read.'}`,
        })
      }
      let setupError: string | null = null
      const compareOne = async (c: Candidate) => {
        if (setupError || timeLeft() < 20_000) return
        const article = { headline: c.headline, outlet: c.outlet, url: c.readUrl ?? c.url, publishedAt: c.publishedAt, text: c.text ?? '', today, known }
        // Each try is counted on the candidate, so that one that keeps failing is given up, not tried in every call.
        const tried = (c.tries ?? 0) + 1
        let reading = c.reading
        if (!reading) {
          const a = await assessArticle(client, model, article, limits())
          if (a.usage) calls().push(usageOf('reading', a.ok ? a.model : model, a.usage))
          if (!a.ok) {
            if (a.setup) setupError = a.error
            else Object.assign(c, tried >= MAX_TRIES || !a.retry ? { compared: true, outcome: 'failed', reason: `Claude could not read it: ${a.error}` } : { tries: tried })
            return
          }
          reading = { ...a.assessment, possible_duplicates: [], known: [p!.incidentId] } satisfies StoredAssessment
        }
        const m = await judgeSameIncident(client, model, article, reading, targets, limits())
        if (m.usage) calls().push(usageOf('comparison', model, m.usage))
        if (!m.ok) {
          if (m.setup) setupError = m.error
          else Object.assign(c, tried >= MAX_TRIES || !m.retry ? { reading, compared: true, outcome: 'failed', reason: `Claude could not compare it with the record: ${m.error}` } : { reading, tries: tried })
          return
        }
        const outcome = matchOutcome(m.match, p!.incidentId)
        const match: StoredMatch = {
          candidates: targets.map((t) => t.id),
          incident_id: outcome === 'not_same' ? null : p!.incidentId,
          confidence: m.match.confidence,
          reason: m.match.reason,
          supported_sentences: Array.isArray(m.match.supported_sentences) ? m.match.supported_sentences : [],
          new_information: !!m.match.new_information,
          outcome: outcome === 'match' ? 'attached' : 'none',
        }
        Object.assign(c, {
          compared: true,
          reading: { ...reading, match },
          outcome: outcome === 'not_same' && reading.relevance === 'not_relevant' ? 'not_relevant' : outcome,
          reason: outcome === 'match' ? m.match.reason : outcome === 'unclear' ? `Not a clear match (${m.match.confidence} confidence): ${m.match.reason}` : m.match.reason,
        })
      }
      await inBatches(
        cands.filter((x) => x.read && !x.compared),
        3,
        () => timeLeft() > 20_000 && !setupError,
        compareOne,
      )
      if (setupError) {
        await fail(setupMessage(setupError, opts.env ?? process.env))
        return outcomeOf((await load(id))!)
      }
      const allCompared = cands.every((c) => !c.read || c.compared)
      if (allCompared && !state.classified) {
        const matches = cands.filter((c) => c.outcome === 'match')
        if (!matches.length) state.classified = true
        else if (timeLeft() > 25_000) {
          const res = await classifyUpdateSources(
            client,
            model,
            {
              record: { title: current.title, sentences: plainSentences(current.summary), date: current.dateStart, place: knownLine(p.incidentId, current).place },
              sources: p.texts.map((t) => ({ n: t.n, outlet: t.outlet, url: t.url, excerpt: t.text.slice(0, 1200) })),
              articles: matches.map((c) => ({ key: c.key, outlet: c.outlet ?? '', url: c.readUrl ?? c.url, headline: c.headline, publishedAt: c.publishedAt, text: (c.text ?? '').slice(0, 3000) })),
            },
            limits(),
          )
          if (res.usage) calls().push(usageOf('sorting', res.ok ? res.model : model, res.usage))
          state.classifyAttempts = (state.classifyAttempts ?? 0) + 1
          if (!res.ok && res.setup) {
            await fail(setupMessage(res.error, opts.env ?? process.env))
            return outcomeOf((await load(id))!)
          }
          if (res.ok) {
            state.candidates = applyClasses(cands, res.classes.articles, current.sources.length)
            state.classified = true
          } else if (state.classifyAttempts >= MAX_TRIES) {
            state.candidates = applyClasses(cands, [], current.sources.length)
            state.classified = true
            state.classifyError = res.error
          }
        }
      }
      const next = allCompared && state.classified ? 'write' : 'compare'
      if (!(await save(id, { state, phase: next }))) return outcomeOf((await load(id))!)
      p = { ...p, phase: next }
      if (next !== 'write') return finish()
    }

    // 5. The record, written again from every source (or, failing that, the new sources added).
    if (p.phase === 'write') {
      if (opts.background) {
        // Started at the beginning of a call, so that it ends within the call's 300 seconds; a call that did other work first leaves it to the next.
        if (now() - started > 10_000) return finish()
        const until = now() + BACKGROUND_WRITE_MS
        state.writingUntil = until + 10_000
        await adminDb()
          .update(updateProposals)
          .set({ state, leaseUntil: sql`now() + make_interval(secs => ${Math.ceil((BACKGROUND_WRITE_MS + 30_000) / 1000)})` })
          .where(and(eq(updateProposals.id, id), eq(updateProposals.status, 'preparing')))
        const snapshot = { ...p, state }
        opts.background(async () => {
          try {
            await write(snapshot, current, state, { client, model, today, endBy: until, status, env: opts.env ?? process.env })
          } catch (err) {
            console.error(`[prepare-update] the rewrite of ${snapshot.incidentId} failed`, err)
            await save(id, { state: { ...state, writingUntil: undefined }, leaseUntil: null })
          }
        })
        return outcomeOf((await load(id))!)
      }
      if (timeLeft() < INLINE_WRITE_MS) return finish()
      await write(p, current, state, { client, model, today, endBy: deadline - 2_000, status, env: opts.env ?? process.env })
      return outcomeOf((await load(id))!)
    }
    return finish()
  } catch (err) {
    console.error(`[prepare-update] ${p.incidentId}: a step failed`, err)
    await save(id, { state, leaseUntil: null })
    throw err
  }

  async function finish(): Promise<PrepareOutcome> {
    if (keepGoing) await stop({})
    return outcomeOf((await load(id))!, { sources: current.sources.length })
  }
}

/**
 * The rewrite and what comes of it: ready, when it passes every check; on a
 * first failure, another try in the next call with what failed; on a second,
 * the update with the new sources added and nothing rewritten.
 */
async function write(p: UpdateProposal, current: IncidentDraftInput, state: PrepareState, ctx: { client: ScanClient; model: string; today: string; endBy: number; status: string; env: Partial<NodeJS.ProcessEnv> }) {
  const cands = state.candidates ?? []
  const matched = addedReports(cands)
  // The people the new reports and the record name. A source that names one in its address, title or outlet is left out, with nothing in it used.
  const names = [...new Set([...matched.flatMap((c) => c.reading?.person_names ?? []), ...namedPeople(current)])]
  const naming = namingSources(matched, names, ctx.today)
  const added = matched.filter((c) => !naming.has(c.key))
  const leftOut = [...naming.values()]
  const numbered = numberedSources(current, added, ctx.today)
  const textOf = new Map(p.texts.map((t) => [t.n, t]))
  const sources: UpdateSourceText[] = numbered.sources.map((s, i) => {
    const n = i + 1
    const c = added.find((x) => numbered.numberOf.get(x.key) === n)
    const t = textOf.get(n)
    return {
      n,
      outlet: s.outlet,
      type: s.sourceType,
      url: s.url,
      title: s.title,
      published: s.publishedDate,
      isNew: !!c,
      copyOf: c?.copyOf ? (c.copyOf.startsWith('[') ? c.copyOf : `[${numbered.numberOf.get(c.copyOf) ?? '?'}]`) : null,
      text: c ? (c.text ?? '') : (t?.text ?? ''),
      fromPage: c ? !!c.fromPage : !!t?.fromPage,
    }
  })
  const notUsed = cands.flatMap((c) => {
    const where = `${c.outlet ?? 'unknown outlet'} (${c.readUrl ?? c.url})`
    if (c.outcome === 'harassment') return [`${where}: part of the harassment (${c.harassmentReason ?? 'as Claude judged it'}); nothing in it may be used.`]
    if (c.outcome === 'snippet_only') return [`${where}: only its snippet could be read; use it for no fact.`]
    return []
  })
  const known = knownFor(
    current,
    sources.filter((s) => s.fromPage).map((s) => s.text),
    numbered.sources.slice(current.sources.length),
  )
  const counties = [...new Set(added.flatMap((c) => (c.reading?.county ? [c.reading.county] : [])))]
  const attempt = (state.writeAttempts ?? 0) + 1
  const res = await writeUpdatedRecord(
    ctx.client,
    ctx.model,
    { record: recordLines(current, ctx.status), sources, notUsed, today: ctx.today, problems: state.lastProblems },
    { timeoutMs: Math.max(5_000, ctx.endBy - Date.now()), maxRetries: 0, endBy: ctx.endBy },
  )
  const calls = [...(state.calls ?? []), ...(res.usage ? [usageOf(`rewrite ${attempt}`, res.ok ? res.model : ctx.model, res.usage)] : [])]
  let next: PrepareState = { ...state, calls, writeAttempts: attempt, writingUntil: undefined }
  let ready: { proposed: IncidentDraftInput; changes: ChangeLine[]; notes: string[]; publicNote: string; writtenBy: 'claude' | 'sources_only'; why: string | null } | null = null
  if (res.ok) {
    const proposed = proposedFrom(current, res.record, { recordId: p.incidentId, today: ctx.today, numbered, known, names, counties, notes: leftOut })
    if (!proposed.problems.length) ready = { proposed: proposed.draft, changes: proposed.changes, notes: proposed.notes, publicNote: proposed.publicNote, writtenBy: 'claude', why: null }
    else {
      next = { ...next, lastProblems: proposed.problems.slice(0, 20) }
      if (attempt >= MAX_TRIES) ready = fallback(`the rewritten record failed the checks twice (${proposed.problems.slice(0, 3).join('; ')}).`)
    }
  } else if (res.setup && isDailyLimit(res.error)) {
    // The day's limit on model spending is no reason to give up on the rewrite: it is prepared again tomorrow.
    await save(p.id, { status: 'failed', error: setupMessage(res.error, ctx.env).slice(0, 500), state: next, usage: totalUsage(calls), model: ctx.model, leaseUntil: null })
    return
  } else if (res.setup || attempt >= MAX_TRIES) ready = fallback(`Claude could not write it (${res.error}).`)
  else next = { ...next, lastProblems: [] }

  function fallback(why: string) {
    const f = sourcesOnly(current, added, { recordId: p.incidentId, today: ctx.today, why, notes: leftOut })
    return { proposed: f.draft, changes: f.changes, notes: f.notes, publicNote: f.publicNote, writtenBy: 'sources_only' as const, why }
  }

  const usage = totalUsage(calls)
  if (!ready) {
    await save(p.id, { state: next, usage, model: ctx.model, leaseUntil: null })
    return
  }
  const done = await save(p.id, {
    status: 'ready',
    phase: 'done',
    state: next,
    proposed: ready.proposed,
    writtenBy: ready.writtenBy,
    fallbackReason: ready.why,
    changes: ready.changes,
    editorNotes: ready.notes,
    publicNote: ready.publicNote || null,
    model: res.ok ? res.model : ctx.model,
    usage,
    readyAt: new Date(),
    leaseUntil: null,
  })
  if (done) await audit(null, p.preparedBy, 'update.prepared', 'incident', p.incidentId, { proposal: p.id, baseRevision: p.baseRevision, writtenBy: ready.writtenBy, sources: ready.proposed.sources.length - current.sources.length })
}

/** Where the record stands, for the writer. */
export function statusLine(inc: Pick<Incident, 'workflowStatus' | 'revision'>): string {
  if (inc.workflowStatus === 'published') return `published (revision ${inc.revision})`
  if (inc.workflowStatus === 'unpublished') return `unpublished: it was published, then taken down; once updated and approved it is published again (revision ${inc.revision})`
  return `published, with changes since that are not public yet (revision ${inc.revision})`
}

// ---------------------------------------------------------------------------
// Reading it
// ---------------------------------------------------------------------------

/** The latest proposal for a record, for its page's panel. */
export async function latestProposal(incidentId: string): Promise<UpdateProposal | null> {
  const [p] = await adminDb().select().from(updateProposals).where(eq(updateProposals.incidentId, incidentId)).orderBy(desc(updateProposals.createdAt)).limit(1)
  return p ?? null
}

/** How many prepared updates wait for a vote, for the leads inbox. */
export async function readyCount(): Promise<number> {
  const [row] = await adminDb().select({ n: count() }).from(updateProposals).where(eq(updateProposals.status, 'ready'))
  return row?.n ?? 0
}

/** The ready ones, newest first, for the leads inbox. */
export async function readyProposals(limit = 10): Promise<{ id: string; incidentId: string; title: string; readyAt: Date | null }[]> {
  return adminDb()
    .select({ id: updateProposals.id, incidentId: updateProposals.incidentId, title: incidents.title, readyAt: updateProposals.readyAt })
    .from(updateProposals)
    .innerJoin(incidents, eq(incidents.id, updateProposals.incidentId))
    .where(eq(updateProposals.status, 'ready'))
    .orderBy(desc(updateProposals.readyAt))
    .limit(limit)
}

/** One source as the page lists it. */
export type SourceRow = {
  n: number | null
  outlet: string
  title: string
  url: string
  type: string | null
  published: string | null
  isNew: boolean
  readInFull: boolean
  note: string | null
  /** A copy or reprint of another source: cited, not counted as independent reporting. */
  copy: string | null
  harassment: string | null
}

export type UpdateView = {
  proposal: UpdateProposal
  incident: Incident
  /** The record now (its working copy). */
  current: IncidentDraftInput
  /** It has a public version now; the vote publishes it again when it does not. */
  live: boolean
  preparedBy: string
  decidedBy: string | null
  rows: ReturnType<typeof updateRows> | null
  sources: SourceRow[]
  /** Articles read and not added, with why. */
  others: SourceRow[]
  fingerprint: string | null
  /** The public change log as it will read once the update is published, the new entry last. */
  changeLog: PublicChange[]
  /** The vote publishes at once (one-editor mode); otherwise it goes to the review queue. */
  oneEditor: boolean
  nothingChanges: boolean
  outcome: PrepareOutcome
}

export async function updateView(user: SessionUser, incidentId: string): Promise<UpdateView | null> {
  const p = await latestProposal(incidentId)
  const loaded = await loadDraft(incidentId)
  if (!p || !loaded) return null
  const db = adminDb()
  const [[live], people, sole, log] = await Promise.all([
    db.select({ id: publishedIncidents.id }).from(publishedIncidents).where(eq(publishedIncidents.id, incidentId)),
    db
      .select({ id: users.id, name: users.displayName })
      .from(users)
      .where(inArray(users.id, [p.preparedBy, ...(p.decidedBy ? [p.decidedBy] : [])])),
    soleEditorId(),
    db
      .select({ createdAt: publications.createdAt, action: publications.action, note: publications.publicNote, changedFields: publications.changedFields, revision: publications.revision })
      .from(publications)
      .where(eq(publications.incidentId, incidentId))
      .orderBy(asc(publications.id)),
  ])
  const name = (uid: string | null) => people.find((x) => x.id === uid)?.name ?? (uid === NEWS_SCAN_ACTOR_ID ? 'The news scan' : 'Someone')
  const cands = p.state.candidates ?? []
  const proposed = p.proposed
  const textOf = new Map(p.texts.map((t) => [t.sourceId, t]))
  const byUrl = new Map(cands.map((c) => [sourceKey(c.readUrl ?? c.url), c]))
  const listed = proposed?.sources ?? loaded.draft.sources
  const numberOf = new Map(listed.map((s, i) => [sourceKey(s.url), i + 1]))
  // What a copy copies: one of the record's sources ("[n]"), or another report found, by its number once added.
  const copied = (of: string) => {
    if (of.startsWith('[')) return of
    const other = cands.find((o) => o.key === of)
    const n = other ? numberOf.get(sourceKey(other.readUrl ?? other.url)) : undefined
    return n ? `[${n}]` : other?.outlet ? `${other.outlet}’s report` : 'another report found'
  }
  const sources: SourceRow[] = listed.map((s, i) => {
    const isNew = i >= loaded.draft.sources.length
    const c = isNew ? byUrl.get(sourceKey(s.url)) : undefined
    const t = textOf.get(s.id)
    const copy = c?.copyOf ? `A copy or reprint of ${copied(c.copyOf)}: ${c.copyReason || 'Claude judged it a copy.'}` : null
    return {
      n: i + 1,
      outlet: s.outlet,
      title: s.title,
      url: s.url,
      type: s.sourceType,
      published: s.publishedDate,
      isNew,
      readInFull: isNew ? !!c?.fromPage : !!t?.fromPage,
      note: isNew ? (c?.reason ?? null) : t?.error ? `Could not be read again: ${t.error}.` : null,
      copy,
      harassment: null,
    }
  })
  const added = new Set((proposed?.sources ?? []).map((s) => sourceKey(s.url)))
  const others: SourceRow[] = cands
    .filter((c) => !added.has(sourceKey(c.readUrl ?? c.url)))
    .map((c) => ({
      n: null,
      outlet: c.outlet ?? 'Unknown outlet',
      title: c.headline || c.readUrl || c.url,
      url: c.readUrl ?? c.url,
      type: c.sourceType ?? null,
      published: c.publishedAt ? c.publishedAt.slice(0, 10) : null,
      isNew: true,
      readInFull: !!c.fromPage,
      // The harassment's own line says why it is left out.
      note: c.outcome === 'harassment' ? null : (c.reason ?? (c.read ? null : 'Not read yet.')),
      copy: null,
      harassment: c.outcome === 'harassment' ? (c.harassmentReason ?? 'Part of the harassment.') : null,
    }))
  const fp = proposalFingerprint(p)
  return {
    proposal: p,
    incident: loaded.incident,
    current: loaded.draft,
    live: !!live,
    preparedBy: name(p.preparedBy),
    decidedBy: p.decidedBy ? name(p.decidedBy) : null,
    rows: proposed ? updateRows(loaded.draft, proposed) : null,
    sources,
    others,
    fingerprint: fp,
    changeLog: [
      ...log.map((l) => ({ date: l.createdAt.toISOString(), action: l.action, note: l.note, changed_fields: l.changedFields, revision: l.revision })),
      ...(proposed && p.publicNote && p.status === 'ready'
        ? [{ date: new Date().toISOString(), action: live ? ('updated' as const) : ('published' as const), note: p.publicNote, changed_fields: [], revision: p.baseRevision + 1 }]
        : []),
    ],
    oneEditor: !!sole && sole === user.id && can.publish(user.role),
    nothingChanges: !!proposed && changesNothing(loaded.draft, proposed),
    outcome: outcomeOf(p, { sources: loaded.draft.sources.length }),
  }
}

// ---------------------------------------------------------------------------
// The votes
// ---------------------------------------------------------------------------

export type UpdateVoteResult = Omit<VoteResult, 'result'> & { result: 'published' | 'submitted' | 'stopped'; wasLive: boolean }

/** The fingerprint the update's page shows for a ready proposal, as the vote checks it. */
export function proposalFingerprint(p: UpdateProposal): string | null {
  return p.proposed && p.status === 'ready'
    ? updateFingerprint({ id: p.id, baseRevision: p.baseRevision, proposed: p.proposed, changes: p.changes, editorNotes: p.editorNotes, publicNote: p.publicNote })
    : null
}

/**
 * Approve: what the page showed (its fingerprint, recomputed here), saved as
 * the editor and carried through review and publication as far as the rules
 * allow, with the public note. The proposal is claimed in the save's own
 * transaction, so a record that changed meanwhile, or a second vote, saves nothing.
 */
export async function approveUpdate(user: SessionUser, incidentId: string, proposalId: string, shown: string, opts: { via?: string } = {}): Promise<UpdateVoteResult> {
  // How the vote was given, when not on the page itself: added to the save's reason, the review's comment and the audit entry.
  const via = opts.via?.trim() ?? ''
  if (!can.review(user.role)) throw new WorkflowError('Only editors can approve a prepared update.')
  const p = await load(proposalId)
  if (!p || p.incidentId !== incidentId) throw new WorkflowError('Prepared update not found.')
  if (p.status !== 'ready' || !p.proposed) throw new WorkflowError(p.status === 'stale' ? 'The record changed after this update was prepared. Prepare it again.' : `This prepared update is ${UPDATE_STATUS_LABELS[p.status].toLowerCase()}.`)
  const loaded = await loadDraft(incidentId)
  if (!loaded) throw new WorkflowError('Record not found.')
  if (loaded.incident.revision !== p.baseRevision) throw new WorkflowError('The record changed after this update was prepared. Prepare it again.')
  const fp = updateFingerprint({ id: p.id, baseRevision: p.baseRevision, proposed: p.proposed, changes: p.changes, editorNotes: p.editorNotes, publicNote: p.publicNote })
  if (fp !== shown) throw new WorkflowError('What this update proposes has changed since the page was opened. Reload the page and read it again before voting.')
  const [live] = await adminDb().select({ id: publishedIncidents.id }).from(publishedIncidents).where(eq(publishedIncidents.id, incidentId))
  if (live && changesNothing(loaded.draft, p.proposed)) throw new WorkflowError('This update changes nothing in the record. Discard it instead.')
  const saved = await saveIncident(user, p.proposed, via ? `${SAVE_REASON}; ${via}` : SAVE_REASON, {
    beforeSave: async (tx, inc) => {
      if (inc.revision !== p.baseRevision) throw new WorkflowError('The record changed after this update was prepared. Prepare it again.')
      const claimed = await tx
        .update(updateProposals)
        .set({ status: 'approved', decidedBy: user.id, decidedAt: new Date() })
        .where(and(eq(updateProposals.id, p.id), eq(updateProposals.status, 'ready')))
        .returning({ id: updateProposals.id })
      if (!claimed.length) throw new WorkflowError('Someone else decided this prepared update meanwhile.')
      await audit(tx, user.id, 'update.approved', 'incident', incidentId, { proposal: p.id, baseRevision: p.baseRevision, writtenBy: p.writtenBy, fingerprint: fp, ...(via ? { via } : {}) })
    },
    afterSave: async (tx, s) => {
      await tx.update(updateProposals).set({ savedRevision: s.revision }).where(eq(updateProposals.id, p.id))
    },
  })
  const comment = via ? `${PREPARED_UPDATE_COMMENT} ${via[0]!.toUpperCase()}${via.slice(1)}${/[.!?]$/.test(via) ? '' : '.'}` : PREPARED_UPDATE_COMMENT
  const result = await carryThrough(user, incidentId, p.publicNote ?? '', comment)
  return { ...result, result: result.result as UpdateVoteResult['result'], newSourceIds: saved.newSourceIds, wasLive: !!live }
}

/** Discard: the proposal is kept, with the note; the record does not change, and an update can be prepared again. */
export async function discardUpdate(user: SessionUser, incidentId: string, proposalId: string, note: string) {
  if (!can.review(user.role)) throw new WorkflowError('Only editors can discard a prepared update.')
  const clean = note.replace(/\s+/g, ' ').trim().slice(0, 1000)
  await withActor(user.id, 'Discarded a prepared update', async (tx) => {
    const rows = await tx
      .update(updateProposals)
      .set({ status: 'discarded', decidedBy: user.id, decidedAt: new Date(), decisionNote: clean || null, leaseUntil: null })
      .where(and(eq(updateProposals.id, proposalId), eq(updateProposals.incidentId, incidentId), inArray(updateProposals.status, ['preparing', 'ready'])))
      .returning({ id: updateProposals.id })
    if (!rows.length) throw new WorkflowError('This prepared update was already decided, or it is out of date.')
    await audit(tx, user.id, 'update.discarded', 'incident', incidentId, { proposal: proposalId, note: clean })
  })
}
