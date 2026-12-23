/**
 * A Google News item's own article (DECISIONS.md, items 98, 105 and 106).
 * Google News names an item's headline, its outlet and the outlet's website,
 * but links the article through Google, which the scan does not follow. Its
 * own page is found:
 *  1. in its outlet's sitemaps (./sitemap.ts): free, and exact;
 *  2. else, when the lookup may search, with one web search by Claude Haiku
 *     5.5 for its headline and outlet (./websearch.ts). A result is taken only
 *     when its title matches the headline closely and it is the outlet's own
 *     page: on the outlet's website, at a domain its name matches, or on a
 *     page that names itself so (outletArticle).
 * The page is then read like any article with its own address (./readable.ts).
 * GDELT, asked before, drops most requests from cloud servers and found few
 * articles; it is still one of the scan's sources (./feeds.ts).
 */
import 'server-only'
import { registeredDomain } from '@/lib/news-sources'
import { todayIso } from '@/lib/format'
import type { CallLimits } from './assess'
import { readArticleText, type ArticleRead } from './feeds'
import { isGoogleNewsLink, normalizeUrl } from './parse'
import { findInSitemaps, type SitemapCache } from './sitemap'
import { TITLE_MATCH, outletMatches, publisherHeadline, titleCloseness } from './titles'
import { searchForArticle, type SearchClient } from './websearch'

export { TITLE_MATCH, outletMatches, publisherHeadline, titleCloseness, titleWords } from './titles'

export type Resolution =
  /** Found: the publisher's address, and the page as read (read.fromPage false when it was not read in full). */
  | { found: true; url: string; read: ArticleRead; how: 'domain' | 'site name' }
  /** Not found; `asked` when a search was run. */
  | { found: false; asked: boolean; why: string }

export type Lookup =
  /** Found, and its page read (read.fromPage false when the page gave only part of the article). */
  | { found: true; url: string; read: ArticleRead; how: 'sitemap' | 'search'; searches: number }
  /**
   * Not found. `setup`: the search could not be used at all (a refused key,
   * or the day's limit on model spending), so the scan stops and the article
   * waits, its lookup not counted.
   */
  | { found: false; why: string; searches: number; setup?: string }

export type LookupOptions = {
  now: Date
  /** Epoch milliseconds by which the lookup's work must end. */
  until: number
  pageTimeoutMs: number
  /** The pass's websites, each one's sitemaps read once. */
  sitemaps: SitemapCache
  /** One web search, when this lookup may run one; none otherwise. */
  search?: { client: SearchClient; model: string; limits: CallLimits } | null
}

/** The publisher's own article for a Google News item (see the top of this file). */
export async function findPublisherArticle(
  fetchImpl: typeof fetch,
  item: { headline: string; outlet: string | null; site: string | null; publishedAt: Date | null; snippet: string | null },
  opts: LookupOptions,
): Promise<Lookup> {
  if (!item.outlet?.trim()) return { found: false, why: 'Google News named no outlet to check what is found against', searches: 0 }
  const headline = publisherHeadline(item.headline, item.outlet)
  const why: string[] = []
  if (item.site) {
    const s = await findInSitemaps(fetchImpl, { headline, site: item.site, snippet: item.snippet }, { cache: opts.sitemaps, now: opts.now, until: opts.until, pageTimeoutMs: opts.pageTimeoutMs })
    if (s.found) return { found: true, url: s.url, read: s.read, how: 'sitemap', searches: 0 }
    why.push(s.why)
  } else why.push('Google News named no website for the outlet')
  if (!opts.search) return { found: false, why: why.join('; '), searches: 0 }
  const res = await searchForArticle(
    opts.search.client,
    opts.search.model,
    { headline, outlet: item.outlet, publishedDate: item.publishedAt ? todayIso(item.publishedAt) : null },
    opts.search.limits,
  )
  if (!res.ok) return { found: false, why: [...why, `the web search failed (${res.error})`].join('; '), searches: 0, ...(res.setup ? { setup: res.error } : {}) }
  const found = await publisherFromSearch(fetchImpl, { headline: item.headline, outlet: item.outlet, snippet: item.snippet, domain: item.site }, res.results, { timeoutMs: opts.pageTimeoutMs })
  if (found.found) return { found: true, url: found.url, read: found.read, how: 'search', searches: res.searches }
  return { found: false, why: [...why, found.why].join('; '), searches: res.searches }
}

/**
 * Of the articles a web search found for an item's headline, its outlet's
 * own: a title that matches closely (TITLE_MATCH), at
 * the outlet Google News named, by the address's domain first, else by the
 * page's own site name, for the closest title only; that page read in full.
 * Not found: `other` is the domain of the closest title's page when it is
 * another outlet's, null when no title matches.
 */
async function outletArticle(
  fetchImpl: typeof fetch,
  item: { outlet: string | null; snippet: string | null; domain?: string | null },
  headline: string,
  found: readonly { url: string; headline: string }[],
  page: { timeoutMs: number },
): Promise<Extract<Resolution, { found: true }> | { found: false; other: string | null }> {
  const close = found
    .flatMap((r) => {
      const url = normalizeUrl(r.url)
      return url && !isGoogleNewsLink(url) ? [{ ...r, url }] : []
    })
    .map((r) => ({ ...r, closeness: titleCloseness(headline, r.headline) }))
    .filter((r) => r.closeness >= TITLE_MATCH)
    .sort((a, b) => b.closeness - a.closeness)
  if (!close.length) return { found: false, other: null }
  // The outlet's own domain, when it is known (Google News names it), or a domain its name matches.
  const own = item.domain ? registeredDomain(`https://${item.domain}/`) : null
  const byDomain = close.find((r) => (own !== null && registeredDomain(r.url) === own) || outletMatches(item.outlet, { url: r.url }))
  if (byDomain) return { found: true, url: byDomain.url, read: await readArticleText(fetchImpl, { url: byDomain.url, snippet: item.snippet }, page), how: 'domain' }
  const first = close[0]!
  const read = await readArticleText(fetchImpl, { url: first.url, snippet: item.snippet }, page)
  if (read.fromPage && outletMatches(item.outlet, { siteName: read.meta?.siteName })) return { found: true, url: first.url, read, how: 'site name' }
  return { found: false, other: registeredDomain(first.url) ?? first.url }
}

/**
 * The publisher's own article for a Google News item, among the results of a
 * web search for its headline (./websearch.ts, DECISIONS.md items 105 and
 * 106), checked by its title and outlet (outletArticle), and read in full.
 */
export async function publisherFromSearch(
  fetchImpl: typeof fetch,
  item: { headline: string; outlet: string | null; snippet: string | null; domain?: string | null },
  results: readonly { url: string; title: string }[],
  page: { timeoutMs: number } = { timeoutMs: 10_000 },
): Promise<Resolution> {
  if (!item.outlet?.trim()) return { found: false, asked: false, why: 'Google News named no outlet to check the search’s results against' }
  const headline = publisherHeadline(item.headline, item.outlet)
  const res = await outletArticle(
    fetchImpl,
    item,
    headline,
    results.map((r) => ({ url: r.url, headline: r.title })),
    page,
  )
  if (res.found) return res
  if (!res.other) return { found: false, asked: true, why: 'the web search found no article with this headline' }
  return { found: false, asked: true, why: `the web search’s article with this headline is from another outlet (${res.other})` }
}
