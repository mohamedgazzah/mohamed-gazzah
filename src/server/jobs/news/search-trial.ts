/**
 * A trial of the web search lookup (DECISIONS.md, item 105), on chosen
 * articles of open leads read from their Google News headline only, changing
 * nothing. Each article's own page is looked up with web search
 * (./websearch.ts) and checked as the re-read job checks GDELT's
 * (publisherFromSearch). The page found is read again whole, and how much of
 * the article it gave is measured (articleSignals, readVerdict). What each
 * lookup cost is given with it. Nothing is saved: the answer is the trial's
 * whole record.
 */
import 'server-only'
import { inArray } from 'drizzle-orm'
import { adminDb } from '@/db/admin'
import { newsCandidates } from '@/db/schema'
import { todayIso } from '@/lib/format'
import type { StoredAssessment } from '@/lib/news-assessment'
import type { CallLimits } from './assess'
import { listPriceCost } from './cost'
import { getArticle } from './feeds'
import { groupKey, readInFull } from './groups'
import { articleSignals, isGoogleNewsLink, readVerdict, type ArticleSignals, type ReadVerdict } from './parse'
import { outletMatches, publisherFromSearch, publisherHeadline, titleCloseness } from './resolve'
import { SEARCH_PRICE, searchForArticle, type SearchClient } from './websearch'

/** Articles in one trial call, at most: all are looked up at once, so it answers well within Cloudflare's 100 seconds. */
export const TRIAL_MAX = 5
/** Results shown with each lookup. */
const TOP = 6

export type TrialArticle = {
  id: string
  leadId: string | null
  url: string
  headline: string
  outlet: string | null
  publishedAt: Date | null
  snippet: string | null
  /** The outlet's own domain, when the trial is given it: the search is then of that site only. */
  domain?: string | null
}

export type TrialRead = (ArticleSignals & { verdict: ReadVerdict }) | { error: string }

export type TrialRow = {
  candidate: string
  lead: string | null
  outlet: string | null
  /** The publisher's headline, as searched for. */
  headline: string
  /** The site searched, when the search was of the outlet's site only. */
  domain?: string
  queries: string[]
  searches: number
  /** Dollars, at list prices: the searches and their tokens. Null for a model whose prices are not known here. */
  cost: number | null
  /** The publisher's page, and how its outlet was recognized; null when none was. */
  found: { url: string; how: 'domain' | 'site name' } | null
  why?: string
  /** The page found, read again whole. */
  read?: TrialRead
  /** The search's first results: how close each title is, and whether its address is the outlet's. */
  top: { url: string; title: string; closeness: number; outlet: boolean }[]
  /** The model's own answer, not relied on. */
  answer?: string
  /** A search that failed (not billed). */
  searchErrors?: string[]
  error?: string
}

export type TrialOptions = { limits: CallLimits; pageTimeoutMs: number }

/** One article's lookup and reading (see the top of this file). */
export async function trialLookup(client: SearchClient, model: string, fetchImpl: typeof fetch, a: TrialArticle, o: TrialOptions): Promise<TrialRow> {
  const headline = publisherHeadline(a.headline, a.outlet)
  const base = { candidate: a.id, lead: a.leadId ? groupKey(a.leadId) : null, outlet: a.outlet, headline, ...(a.domain ? { domain: a.domain } : {}), queries: [] as string[], searches: 0, found: null, top: [] }
  if (!a.outlet?.trim()) return { ...base, cost: 0, why: 'Google News named no outlet' }
  const s = await searchForArticle(client, model, { headline, outlet: a.outlet, domain: a.domain, restrict: !!a.domain, publishedDate: a.publishedAt ? todayIso(a.publishedAt) : null }, o.limits)
  if (!s.ok) return { ...base, cost: null, error: s.error }
  const tokens = listPriceCost(s.model, { input: s.usage.input_tokens, output: s.usage.output_tokens, cacheRead: s.usage.cache_read_input_tokens, cacheWrite: s.usage.cache_creation_input_tokens }, { oneCall: true })
  const row = {
    ...base,
    queries: s.queries,
    searches: s.searches,
    cost: tokens === null ? null : Math.round((tokens + s.searches * SEARCH_PRICE) * 10_000) / 10_000,
    top: s.results.slice(0, TOP).map((r) => ({ url: r.url, title: r.title, closeness: Math.round(titleCloseness(headline, r.title) * 100) / 100, outlet: outletMatches(a.outlet, { url: r.url }) })),
    answer: s.answer,
    ...(s.errors.length ? { searchErrors: s.errors } : {}),
  }
  const res = await publisherFromSearch(fetchImpl, a, s.results, { timeoutMs: o.pageTimeoutMs })
  if (!res.found) return { ...row, why: res.why }
  let read: TrialRead
  try {
    const signals = articleSignals(await getArticle(fetchImpl, res.url, Date.now() + o.pageTimeoutMs))
    read = { ...signals, verdict: readVerdict(signals) }
  } catch (err) {
    read = { error: (err as Error).message.slice(0, 200) }
  }
  return { ...row, found: { url: res.url, how: res.how }, read }
}

export type TrialResult = {
  rows: TrialRow[]
  skipped: { candidate: string; why: string }[]
  totals: { looked: number; found: number; readInFull: number; searches: number; cost: number | null }
}

/** The trial on these articles (TRIAL_MAX at most), all looked up at once; with `domains`, an article's search is of its outlet's site only. */
export async function searchTrial(
  o: TrialOptions & { client: SearchClient; model: string; ids: readonly string[]; domains?: Readonly<Record<string, string>>; fetchImpl?: typeof fetch },
): Promise<TrialResult> {
  const rows = o.ids.length
    ? await adminDb()
        .select({
          id: newsCandidates.id,
          leadId: newsCandidates.leadId,
          url: newsCandidates.url,
          headline: newsCandidates.headline,
          outlet: newsCandidates.outlet,
          publishedAt: newsCandidates.publishedAt,
          snippet: newsCandidates.snippet,
          assessment: newsCandidates.assessment,
        })
        .from(newsCandidates)
        .where(inArray(newsCandidates.id, [...o.ids]))
    : []
  const skipped: TrialResult['skipped'] = []
  const articles: TrialArticle[] = []
  for (const id of o.ids) {
    const c = rows.find((r) => r.id === id)
    if (!c) skipped.push({ candidate: id, why: 'no such article' })
    else if (!isGoogleNewsLink(c.url)) skipped.push({ candidate: id, why: 'not a Google News item' })
    else if (readInFull({ url: c.url, assessment: c.assessment as StoredAssessment | null })) skipped.push({ candidate: id, why: 'read in full already' })
    else articles.push({ ...c, domain: o.domains?.[id] ?? null })
  }
  const fetchImpl = o.fetchImpl ?? fetch
  const looked = await Promise.all(
    articles.map((a) =>
      trialLookup(o.client, o.model, fetchImpl, a, o).catch(
        (err): TrialRow => ({
          candidate: a.id,
          lead: a.leadId ? groupKey(a.leadId) : null,
          outlet: a.outlet,
          headline: a.headline,
          queries: [],
          searches: 0,
          cost: null,
          found: null,
          top: [],
          error: (err as Error).message.slice(0, 200),
        }),
      ),
    ),
  )
  const costs = looked.map((r) => r.cost)
  return {
    rows: looked,
    skipped,
    totals: {
      looked: looked.length,
      found: looked.filter((r) => r.found).length,
      readInFull: looked.filter((r) => r.read && 'verdict' in r.read && r.read.verdict === 'full').length,
      searches: looked.reduce((n, r) => n + r.searches, 0),
      cost: costs.some((c) => c === null) ? null : Math.round(costs.reduce((n: number, c) => n + (c ?? 0), 0) * 10_000) / 10_000,
    },
  }
}
