/**
 * A Google News item's own article (DECISIONS.md, item 98). Google News gives
 * a redirect through Google that the scan cannot follow, and the scan never
 * calls Google's internal endpoints to decode it, so before such an item is
 * read its publisher's address is looked up in GDELT's index of world news:
 * one DOC API query for the exact headline (a quoted phrase, mode artlist,
 * a few days either side of the item's date), sent in turn with every other
 * GDELT request of the process (one every 5 seconds: askGdeltInTurn in
 * ./feeds.ts). A result is taken only when its title matches the headline
 * closely and its outlet is the one Google News named: by the address's
 * domain, or else by the page's own site name. That page is then read in
 * full, like any article with its own address.
 */
import 'server-only'
import { WIRE_SERVICES, registeredDomain } from '@/lib/news-sources'
import { sourceTitle } from './autopublish'
import { askGdeltInTurn, gdeltDateTime, readArticleText, type ArticleRead } from './feeds'
import { isGoogleNewsLink, normalizeUrl, parseGdelt } from './parse'

/** Words, folded: lower case, no accents, letters and digits only. */
export function titleWords(s: string): string[] {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}

/** The headline as the publisher wrote it: Google News adds " - Outlet". */
export function publisherHeadline(headline: string, outlet: string | null): string {
  return outlet?.trim() ? sourceTitle(headline, outlet.trim()) : headline.trim()
}

const PLAIN = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u
const EDGE = /^[\s"“”‘’'(\[«»]+|[\s"“”‘’'.,:;!?)\]«»…]+$/gu

/**
 * The phrase GDELT is asked for: the longest run of plain words in the
 * headline (punctuation and words with an apostrophe or a symbol end a run,
 * as an index may split them differently), at most ten words; null when no run
 * has four, which would match too much.
 */
export function gdeltPhrase(headline: string): string | null {
  const runs: string[][] = [[]]
  for (const raw of headline.normalize('NFKC').split(/\s+/)) {
    const word = raw.replace(EDGE, '')
    const startsRun = /^["“‘'(\[«]/u.test(raw)
    const endsRun = /["”’'.,:;!?)\]»…]$/u.test(raw)
    if (!word || !PLAIN.test(word)) {
      runs.push([])
      continue
    }
    if (startsRun) runs.push([])
    runs[runs.length - 1]!.push(word)
    if (endsRun) runs.push([])
  }
  const best = runs.reduce((a, b) => (b.length > a.length ? b : a), [])
  return best.length >= 4 ? best.slice(0, 10).join(' ') : null
}

/** A title without a trailing " | Site" or " - Site" of a few words, as a page's title often ends. */
function withoutSiteName(title: string): string {
  const m = /^(.*\S)\s+[|\-–—]\s+([^|\-–—]+)$/.exec(title.trim())
  return m && m[2]!.trim().split(/\s+/).length <= 6 ? m[1]! : title
}

/**
 * How closely two titles match, 0 to 1: shared words over all words (the Dice
 * coefficient), with or without a site name at the end; 0.9 when the shorter,
 * of six words or more, is how the longer begins (a feed that cut it short).
 */
export function titleCloseness(headline: string, title: string): number {
  const score = (a: string[], b: string[]) => {
    if (!a.length || !b.length) return 0
    const left = new Map<string, number>()
    for (const w of a) left.set(w, (left.get(w) ?? 0) + 1)
    let shared = 0
    for (const w of b) {
      const n = left.get(w) ?? 0
      if (n > 0) {
        shared += 1
        left.set(w, n - 1)
      }
    }
    const [short, long] = a.length <= b.length ? [a, b] : [b, a]
    const begins = short.length >= 6 && short.every((w, i) => long[i] === w)
    return Math.max((2 * shared) / (a.length + b.length), begins ? 0.9 : 0)
  }
  const h = titleWords(headline)
  return Math.max(score(h, titleWords(title)), score(h, titleWords(withoutSiteName(title))))
}

/** A title this close or closer is the same article's. */
export const TITLE_MATCH = 0.85

/** Words that name no outlet in particular, so they do not match one alone. */
const GENERIC = new Set(
  'the news daily weekly online media network today local live digital report reports world post press times herald tribune journal star sun gazette observer channel radio tv com org net magazine'.split(
    ' ',
  ),
)

/** The news agencies, by the names Google News gives them, and their own domains. */
const WIRE_NAMES: Record<string, string> = Object.fromEntries([
  ...WIRE_SERVICES.map((w) => [titleWords(w.name).join(' '), w.key]),
  ['the associated press', 'apnews.com'],
  ['ap', 'apnews.com'],
  ['ap news', 'apnews.com'],
  ['afp', 'afp.com'],
])

/**
 * The outlet Google News named is the one at this address (its domain: AFRO
 * News at afro.com, WISN at wisn.com, Wisconsin Public Radio at wpr.org), or
 * that names itself so on its page (its site name: Milwaukee Journal Sentinel
 * at jsonline.com). A news agency only at its own domain.
 */
export function outletMatches(outlet: string | null, at: { url?: string | null; siteName?: string | null }): boolean {
  const name = titleWords(outlet ?? '')
  if (!name.length) return false
  const compact = name.join('')
  const distinctive = name.filter((w) => w.length >= 4 && !GENERIC.has(w))
  const wire = WIRE_NAMES[name.join(' ')]
  const domain = at.url ? registeredDomain(at.url) : null
  if (wire) return domain === wire || (wire === 'apnews.com' && domain === 'ap.org')
  if (domain) {
    const label = domain.split('.')[0]!
    const initials = name.filter((w) => w !== 'the' && w !== 'of' && w !== 'and').map((w) => w[0]).join('')
    if (label.length >= 3 && compact === label) return true
    if (compact.length >= 4 && !GENERIC.has(compact) && label.includes(compact)) return true
    if (label.length >= 4 && !GENERIC.has(label) && compact.includes(label)) return true
    if (distinctive.some((w) => label.includes(w))) return true
    if (initials.length >= 3 && label.startsWith(initials)) return true
  }
  const site = titleWords(at.siteName ?? '')
  if (site.length) {
    const sc = site.join('')
    if (sc === compact) return true
    if (compact.length >= 4 && !GENERIC.has(compact) && sc.includes(compact)) return true
    if (sc.length >= 4 && !GENERIC.has(sc) && compact.includes(sc)) return true
    if (distinctive.some((w) => site.includes(w))) return true
  }
  return false
}

/** GDELT's DOC API, asked for the articles whose text holds this exact phrase. */
export function gdeltLookupUrl(phrase: string, around: Date | null, now: Date): string {
  const DAY = 86_400_000
  const range = around
    ? `&startdatetime=${gdeltDateTime(new Date(around.getTime() - 3 * DAY))}&enddatetime=${gdeltDateTime(new Date(Math.min(now.getTime(), around.getTime() + 3 * DAY)))}`
    : ''
  return `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(`"${phrase}"`)}&mode=artlist&format=json&maxrecords=25${range}&sort=datedesc`
}

export type Resolution =
  /** Found: the publisher's address, and the page as read (read.fromPage false when it could not be read). */
  | { found: true; url: string; read: ArticleRead; how: 'domain' | 'site name' }
  /** Not found, or GDELT could not be asked; `asked` when a request was sent. */
  | { found: false; asked: boolean; why: string }
  /** Its turn at GDELT would come too late in this pass: it waits for the next. */
  | { found: false; asked: false; why: 'no_time' }

export type ResolveOptions = {
  /** The pass's clock, now: `startBy` is on it. */
  now: Date
  /** Epoch milliseconds, on the pass's clock, by which its GDELT request must begin, or it is not sent. */
  startBy: number
  /** GDELT's answer, and then the page, each within this. */
  gdeltTimeoutMs: number
  pageTimeoutMs?: number
  /** Between two GDELT requests (GDELT_POLICY.gapMs; tests shorten it). */
  gapMs: number
}

/**
 * The publisher's own article for a Google News item: one GDELT query for the
 * headline as a quoted phrase; a result whose title matches closely and whose
 * outlet is Google News's (by domain first, else by the page's site name, for
 * the closest title only); that page read in full.
 */
export async function findPublisherArticle(
  fetchImpl: typeof fetch,
  item: { headline: string; outlet: string | null; publishedAt: Date | null; snippet: string | null },
  opts: ResolveOptions,
): Promise<Resolution> {
  const headline = publisherHeadline(item.headline, item.outlet)
  if (!item.outlet?.trim()) return { found: false, asked: false, why: 'Google News named no outlet to check GDELT’s result against' }
  const phrase = gdeltPhrase(headline)
  if (!phrase) return { found: false, asked: false, why: 'the headline is too short to look up' }
  let body: string | null
  try {
    // GDELT's turns are timed on the process's own clock; the pass's may differ (tests set it).
    const startBy = Date.now() + (opts.startBy - opts.now.getTime())
    body = await askGdeltInTurn(fetchImpl, gdeltLookupUrl(phrase, item.publishedAt, opts.now), { gapMs: opts.gapMs, timeoutMs: opts.gdeltTimeoutMs, startBy })
  } catch (err) {
    return { found: false, asked: true, why: `GDELT did not answer (${(err as Error).message.slice(0, 120)})` }
  }
  if (body === null) return { found: false, asked: false, why: 'no_time' }
  let json: unknown
  try {
    json = JSON.parse(body)
  } catch {
    // GDELT answers a query it refuses in plain words ("The specified phrase is too short", say).
    return { found: false, asked: true, why: `GDELT refused the query (${body.replace(/\s+/g, ' ').trim().slice(0, 120)})` }
  }
  const res = await outletArticle(fetchImpl, item, headline, parseGdelt(json), { timeoutMs: opts.pageTimeoutMs ?? 10_000 })
  if (res.found) return res
  if (!res.other) return { found: false, asked: true, why: 'GDELT has no article with this headline' }
  return { found: false, asked: true, why: `GDELT’s article with this headline is from another outlet (${res.other})` }
}

/**
 * Of the articles found for an item's headline (by GDELT, or by a web
 * search), its outlet's own: a title that matches closely (TITLE_MATCH), at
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
 * web search for its headline (./websearch.ts, DECISIONS.md item 105),
 * checked as GDELT's are (outletArticle), and read in full.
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
