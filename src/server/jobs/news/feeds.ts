/**
 * Where the morning scan looks, and fetching it. Free sources with no keys or
 * accounts: Google News searches, GDELT's index of world news, organization
 * feeds, and, only with NEWS_SCAN_BING=on, the same searches on Bing News.
 * GDELT and Bing give each article's own address, so the scan reads the
 * article itself; Google News gives only a redirect through Google that the
 * scan cannot follow, so for those it has the headline and a snippet. Editors
 * can add RSS or Atom feeds with NEWS_SCAN_EXTRA_FEEDS (comma-separated URLs).
 */
import 'server-only'
import type { LeadSource } from '@/db/enums'
import { SITE } from '@/lib/site'
import { articleText, headlineKey, isBingLink, isGoogleNewsLink, isPublicWebAddress, normalizeUrl, parseBing, parseFeed, parseGdelt, type RawItem } from './parse'

export type FeedItem = RawItem & { feed: string; leadSource: LeadSource; matchedTerms: string[] }

type Source =
  | { id: string; kind: 'google'; query: string }
  | { id: string; kind: 'bing'; query: string }
  | { id: string; kind: 'gdelt'; query: string }
  | { id: string; kind: 'rss'; url: string; leadSource: LeadSource }

/**
 * Searches that describe the kinds of incident the record includes. Each runs
 * on Google News, and on Bing News when it is on, over about the last day:
 * Google's own "when:1d", and for Bing, whose search address carries no date,
 * items older than WINDOW_HOURS are left out.
 */
export const SEARCHES = [
  '"anti-Muslim"',
  'Islamophobic OR Islamophobia',
  'mosque vandalized OR "mosque vandalism" OR "mosque fire" OR "mosque threat"',
  '"hate crime" Muslim',
  '"hate crime" mosque',
  'hijab attacked OR "hijab pulled" OR "hijab ripped"',
  'Quran burned OR "Quran desecrated"',
  'CAIR "hate crime" OR "CAIR condemns"',
]

/** Reuters and the Associated Press, searched on their own as well, so their reports are not crowded out of a busy day's results. */
export const REUTERS_AP_SITES = 'site:reuters.com OR site:apnews.com'

const GDELT_TERMS =
  '("anti-Muslim" OR Islamophobic OR Islamophobia OR mosque OR hijab OR Quran) (attack OR assault OR threat OR threatened OR vandalism OR vandalized OR arson OR "hate crime" OR harassed OR slur)'
const GDELT_QUERY = `${GDELT_TERMS} sourcecountry:US sourcelang:english`
/** The same terms on Reuters and AP only, without the US-outlet filter, so Reuters counts however GDELT files it. */
const GDELT_REUTERS_AP_QUERY = `${GDELT_TERMS} (domainis:reuters.com OR domainis:apnews.com) sourcelang:english`

/** How far back GDELT looks, and the age past which a Bing item is left out. */
const WINDOW_HOURS = 36

/**
 * Bing News is built but off, pending a review of Bing's terms for its feeds
 * (DECISIONS.md, item 86): only NEWS_SCAN_BING=on turns it on. Unset, or any
 * other value, and no request is made to Bing.
 */
export function bingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NEWS_SCAN_BING === 'on'
}

export function sources(env: NodeJS.ProcessEnv = process.env): Source[] {
  const extra = (env.NEWS_SCAN_EXTRA_FEEDS ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean)
  return [
    ...SEARCHES.map((query, i) => ({ id: `google-${i + 1}`, kind: 'google' as const, query })),
    ...SEARCHES.map((query, i) => ({ id: `google-reuters-ap-${i + 1}`, kind: 'google' as const, query: `${query} ${REUTERS_AP_SITES}` })),
    // The same searches on Bing News, whose items carry the article's own address.
    ...(bingEnabled(env) ? SEARCHES.map((query, i) => ({ id: `bing-${i + 1}`, kind: 'bing' as const, query })) : []),
    // GDELT's queries are asked one after another (askGdelt), in this order.
    { id: 'gdelt', kind: 'gdelt', query: GDELT_QUERY },
    { id: 'gdelt-reuters-ap', kind: 'gdelt', query: GDELT_REUTERS_AP_QUERY },
    // CAIR's national press releases: many report incidents and calls for hate-crime charges.
    { id: 'cair', kind: 'rss', url: 'https://www.cair.com/feed/', leadSource: 'org_feed' },
    ...extra.map((url, i) => ({ id: `extra-${i + 1}`, kind: 'rss' as const, url, leadSource: 'org_feed' as const })),
  ]
}

export const USER_AGENT = `TheRecordNewsScan/1.0 (+${SITE.url}/about)`

/** Time a source may take to answer, GDELT excepted (GDELT_POLICY). */
export const FEED_TIMEOUT_MS = 12_000

async function get(fetchImpl: typeof fetch, url: string, timeoutMs = FEED_TIMEOUT_MS): Promise<string> {
  const res = await fetchImpl(url, { headers: { 'user-agent': USER_AGENT, accept: '*/*' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  return text.length > 3_000_000 ? text.slice(0, 3_000_000) : text
}

export type GdeltPolicy = { timeoutMs: number; waits: readonly number[]; gapMs: number; budgetMs: number }

/**
 * How GDELT is asked. Its DOC API is often slow, so a request may take 30 s
 * (other sources 12 s). After a 429 or a timeout it is asked again, after 6,
 * then 12, then 20 s: GDELT limits requests by network address (one every 5
 * seconds), and hosting providers share theirs, so a refusal is usually
 * someone else's traffic and a short wait clears it. Its queries go one after
 * another, 6 s apart. A try is started only if it would end within 90 s of
 * GDELT's first request, so the feed stage leaves at least three minutes of a
 * pass (about 270 s; ./scan.ts) for reading.
 */
export const GDELT_POLICY: GdeltPolicy = { timeoutMs: 30_000, waits: [6_000, 12_000, 20_000], gapMs: 6_000, budgetMs: 90_000 }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** A timeout (AbortSignal.timeout names its error TimeoutError) or GDELT's "too many requests". */
function worthAskingAgain(err: unknown): boolean {
  return (err as Error)?.name === 'TimeoutError' || (err as Error)?.message === 'HTTP 429'
}

/** One GDELT query, asked again after a timeout or a 429 while a whole try still ends by `until`. */
async function getGdelt(fetchImpl: typeof fetch, url: string, policy: GdeltPolicy, until: number): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await get(fetchImpl, url, policy.timeoutMs)
    } catch (err) {
      const wait = policy.waits[attempt]
      const fits = wait !== undefined && Date.now() + wait + policy.timeoutMs <= until
      if (!worthAskingAgain(err) || !fits) throw attempt ? new Error(`${(err as Error).message} (${attempt + 1} tries)`) : err
      await sleep(wait)
    }
  }
}

/**
 * GDELT's queries, one after another with policy.gapMs between them, all
 * within policy.budgetMs of the first request: a query that could not end in
 * time is not asked, and says so.
 */
function askGdelt(fetchImpl: typeof fetch, list: Source[], policy: GdeltPolicy): Map<string, Promise<string>> {
  const until = Date.now() + policy.budgetMs
  const asked = new Map<string, Promise<string>>()
  let previous: Promise<string> | null = null
  for (const s of list) {
    const before = previous
    const body = (async () => {
      if (before) {
        await before.catch(() => undefined)
        if (Date.now() + policy.gapMs + policy.timeoutMs > until) throw new Error('Not asked: no time left after the GDELT query before it')
        await sleep(policy.gapMs)
      }
      return getGdelt(fetchImpl, sourceUrl(s), policy, until)
    })()
    asked.set(s.id, body)
    previous = body
  }
  return asked
}

function sourceUrl(s: Source): string {
  if (s.kind === 'google') return `https://news.google.com/rss/search?q=${encodeURIComponent(`${s.query} when:1d`)}&hl=en-US&gl=US&ceid=US:en`
  if (s.kind === 'bing') return `https://www.bing.com/news/search?q=${encodeURIComponent(s.query)}&format=rss&setlang=en-US&cc=US`
  if (s.kind === 'gdelt')
    return `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(s.query)}&mode=artlist&format=json&timespan=${WINDOW_HOURS}h&maxrecords=100&sort=datedesc`
  return s.url
}

/**
 * A source's items. A reply that is not a feed (a block page, for instance),
 * or Bing items whose links hold no article address, count as the source
 * failing, so a change on the source's side shows in the scan's errors.
 */
function parseSource(s: Source, body: string, oldest: number): RawItem[] {
  if (s.kind === 'gdelt') return parseGdelt(JSON.parse(body))
  if (!/<(rss|feed|rdf:RDF)[\s>]/i.test(body)) throw new Error('Not an RSS or Atom feed')
  if (s.kind !== 'bing') return parseFeed(body)
  const items = parseBing(body)
  if (!items.length && /<item[\s>]/i.test(body)) throw new Error('No article address in Bing’s links')
  // Bing's search address carries no date, so its older items are left out here.
  return items.filter((i) => !i.publishedAt || Date.parse(i.publishedAt) >= oldest)
}

export type FeedOptions = {
  /** The pass's time, for Bing's window (default: now). */
  now?: Date
  /** How GDELT is asked (default GDELT_POLICY; tests shorten it). */
  gdelt?: Partial<GdeltPolicy>
}

/**
 * Every item from every source, each address normalized, the same article or
 * headline from several sources kept once (preferring a direct link over a
 * Google News redirect). One failing source does not stop the others.
 */
export async function fetchFeeds(fetchImpl: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env, opts: FeedOptions = {}) {
  const gdelt = { ...GDELT_POLICY, ...opts.gdelt }
  const oldest = (opts.now ?? new Date()).getTime() - WINDOW_HOURS * 3_600_000
  const errors: { feed: string; error: string }[] = []
  const list = sources(env)
  // GDELT's queries one after another; every other source at once.
  const fromGdelt = askGdelt(
    fetchImpl,
    list.filter((s) => s.kind === 'gdelt'),
    gdelt,
  )
  const lists = await Promise.all(
    list.map(async (s) => {
      try {
        const body = s.kind === 'gdelt' ? await fromGdelt.get(s.id)! : await get(fetchImpl, sourceUrl(s))
        return parseSource(s, body, oldest).map(
          (r): FeedItem => ({
            ...r,
            feed: s.id,
            leadSource: s.kind === 'rss' ? s.leadSource : 'news_monitor',
            matchedTerms: s.kind === 'rss' ? [] : [s.query],
          }),
        )
      } catch (err) {
        errors.push({ feed: s.id, error: (err as Error).message })
        return []
      }
    }),
  )
  return { items: dedupe(lists.flat()), errors, tried: lists.length }
}

export function dedupe(items: FeedItem[]): FeedItem[] {
  const byUrl = new Map<string, FeedItem>()
  for (const item of items) {
    const url = normalizeUrl(item.url)
    if (!url) continue
    const prev = byUrl.get(url)
    if (prev) prev.matchedTerms = [...new Set([...prev.matchedTerms, ...item.matchedTerms])]
    else byUrl.set(url, { ...item, url })
  }
  const byHeadline = new Map<string, FeedItem>()
  for (const item of byUrl.values()) {
    const key = headlineKey(item.headline, item.outlet)
    const prev = byHeadline.get(key)
    if (!prev) byHeadline.set(key, item)
    else {
      const merged = [...new Set([...prev.matchedTerms, ...item.matchedTerms])]
      // The same story through Google News and directly: keep the direct link.
      const keep = isGoogleNewsLink(prev.url) && !isGoogleNewsLink(item.url) ? item : prev
      byHeadline.set(key, { ...keep, matchedTerms: merged, outlet: keep.outlet ?? prev.outlet ?? item.outlet })
    }
  }
  return [...byHeadline.values()]
}

/** An article page, following up to three redirects, each to a public address only. */
async function getArticle(fetchImpl: typeof fetch, url: string): Promise<string> {
  let current = url
  for (let hop = 0; hop <= 3; hop++) {
    if (!isPublicWebAddress(current)) throw new Error('Not a public web address')
    const res = await fetchImpl(current, { headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*' }, signal: AbortSignal.timeout(10_000), redirect: 'manual' })
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).toString()
      continue
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const text = await res.text()
    return text.length > 3_000_000 ? text.slice(0, 3_000_000) : text
  }
  throw new Error('Too many redirects')
}

/**
 * The article's text for the model, or the feed's snippet when the page cannot
 * be read. `fromPage` says which: a record is never published from a snippet.
 */
export async function readArticleText(fetchImpl: typeof fetch, item: { url: string; snippet: string | null }): Promise<{ text: string; fromPage: boolean }> {
  // Google News links are redirects the scan cannot follow. Bing's are decoded when collected (parseBing), and Bing is never asked for a page.
  if (!isGoogleNewsLink(item.url) && !isBingLink(item.url)) {
    try {
      const text = articleText(await getArticle(fetchImpl, item.url))
      if (text.length > 200) return { text, fromPage: true }
    } catch {
      // Fall through to the snippet: paywalls and blocks are common.
    }
  }
  return { text: item.snippet ?? '', fromPage: false }
}

export async function readArticle(fetchImpl: typeof fetch, item: { url: string; snippet: string | null }): Promise<string> {
  return (await readArticleText(fetchImpl, item)).text
}
