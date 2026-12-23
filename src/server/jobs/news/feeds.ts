/**
 * Where the morning scan looks, and fetching it. Free sources with no keys or
 * accounts: Google News searches, GDELT's index of world news, organization
 * feeds, the Bluesky accounts in NEWS_SCAN_BLUESKY_ACCOUNTS (./bluesky.ts),
 * and, only with NEWS_SCAN_BING=on, the same searches on Bing News.
 * GDELT and Bing give each article's own address, so the scan reads the
 * article itself; Google News gives only a redirect through Google that the
 * scan cannot follow, so before reading one it looks for the publisher's own
 * address in GDELT (./resolve.ts), and has only the headline and a snippet
 * when GDELT does not have it. Editors
 * can add RSS or Atom feeds with NEWS_SCAN_EXTRA_FEEDS (comma-separated URLs).
 *
 * A backfill (./backfill.ts) asks the sources that can search a past window
 * instead: GDELT with explicit start and end times, and Google News with
 * after:/before: dates (fetchFeeds with `window`).
 */
import 'server-only'
import type { LeadSource } from '@/db/enums'
import { wireServiceOf, type WireService } from '@/lib/news-sources'
import { SITE } from '@/lib/site'
import { blueskyAccounts, fetchBlueskyPosts, handleDomain, postToItem } from './bluesky'
import {
  articleMeta,
  headlineKey,
  isBingLink,
  isBlueskyPostUrl,
  isGoogleNewsLink,
  isPublicWebAddress,
  normalizeUrl,
  parseBing,
  parseFeed,
  parseGdelt,
  type ArticleMeta,
  type RawItem,
} from './parse'
import { pageText } from './readable'

export type FeedItem = RawItem & { feed: string; leadSource: LeadSource; matchedTerms: string[] }

type Source =
  | { id: string; kind: 'google'; query: string }
  | { id: string; kind: 'bing'; query: string }
  | { id: string; kind: 'gdelt'; query: string }
  | { id: string; kind: 'rss'; url: string; leadSource: LeadSource }
  | { id: string; kind: 'bluesky'; actor: string }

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
 * (DECISIONS.md, item 88): only NEWS_SCAN_BING=on turns it on. Unset, or any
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
    // Posts by the organizations and public figures the project follows; none unless NEWS_SCAN_BLUESKY_ACCOUNTS is set.
    ...blueskyAccounts(env).map((actor) => ({ id: `bluesky:@${actor}`, kind: 'bluesky' as const, actor })),
  ]
}

/** The window a backfill asks about: [start, end), in UTC. */
export type SearchWindow = { start: Date; end: Date }

/**
 * The sources that can search a past window: GDELT's two queries and the
 * Google News searches (with and without the Reuters and AP sites). Feeds,
 * Bing and Bluesky cannot be asked for a past window (Bluesky is paged back
 * by date in ./backfill.ts instead).
 */
export function windowSources(): Source[] {
  return sources({} as NodeJS.ProcessEnv).filter((s) => s.kind === 'google' || s.kind === 'gdelt')
}

/**
 * A query as GDELT takes it: its quoted phrases and its words of three
 * letters or more, in letters and digits only (GDELT's index splits words at
 * other characters), without operators (OR, site:); null when none is left.
 */
export function gdeltQueryOf(query: string): string | null {
  const words = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const parts = [...query.matchAll(/"([^"]+)"|(\S+)/g)].flatMap((m) => {
    if (m[1] !== undefined) {
      const phrase = words(m[1])
      return phrase.length >= 2 ? [`"${phrase.join(' ')}"`] : phrase.filter((w) => w.length >= 3)
    }
    const raw = m[2]!
    if (/^(OR|AND|NOT)$/.test(raw) || /^-|^[a-z]+:/i.test(raw)) return []
    return words(raw).filter((w) => w.length >= 3)
  })
  return parts.length ? `${[...new Set(parts)].join(' ')} sourcelang:english` : null
}

/**
 * Searches of one's own over a past window (a prepared update,
 * src/server/admin/prepared-updates.ts; fetchFeeds with `queries` and
 * `window`): each query on Google News, and on GDELT in the words it takes
 * (gdeltQueryOf), from outlets in any country.
 */
export function querySources(queries: readonly string[]): Source[] {
  return queries.flatMap((query, i) => {
    const gdelt = gdeltQueryOf(query)
    return [{ id: `query-google-${i + 1}`, kind: 'google' as const, query }, ...(gdelt ? [{ id: `query-gdelt-${i + 1}`, kind: 'gdelt' as const, query: gdelt }] : [])]
  })
}

/** How far back GDELT's DOC API searches: about the last three months (as src/lib/news-backfill.ts says). */
const GDELT_REACH_DAYS = 90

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

/** When this process last sent GDELT a request: a lookup of a Google News item's own address (askGdeltInTurn) keeps its distance from it. */
let gdeltLastAt = 0
/** Lookups wait for one another: each is sent once the one before it has ended. */
let gdeltTurns: Promise<unknown> = Promise.resolve()

/**
 * One GDELT request outside the feed stage (./resolve.ts), in turn: once every
 * lookup before it has ended, and `gapMs` after the last request this process
 * sent GDELT began (GDELT allows one request every 5 seconds per address).
 * Not sent, and null, when its turn would come after `startBy`. Not asked
 * again after a timeout or a 429: the article is then read from its headline.
 */
export function askGdeltInTurn(fetchImpl: typeof fetch, url: string, opts: { gapMs: number; timeoutMs: number; startBy: number }): Promise<string | null> {
  const turn = gdeltTurns.then(async () => {
    const at = Math.max(Date.now(), gdeltLastAt + opts.gapMs)
    if (at > opts.startBy) return null
    if (at > Date.now()) await sleep(at - Date.now())
    gdeltLastAt = Date.now()
    return get(fetchImpl, url, opts.timeoutMs)
  })
  gdeltTurns = turn.catch(() => undefined)
  return turn
}

/** One GDELT query, asked again after a timeout or a 429 while a whole try still ends by `until`. */
async function getGdelt(fetchImpl: typeof fetch, url: string, policy: GdeltPolicy, until: number): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      gdeltLastAt = Date.now()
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
function askGdelt(fetchImpl: typeof fetch, list: Source[], policy: GdeltPolicy, window?: SearchWindow): Map<string, Promise<string>> {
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
      return getGdelt(fetchImpl, sourceUrl(s, window), policy, until)
    })()
    asked.set(s.id, body)
    previous = body
  }
  return asked
}

/** GDELT's most articles per request (DOC 2.0 API, maxrecords), asked for in a backfill window. */
export const GDELT_MAX_RECORDS = 250

/** 20261021143000: GDELT's start and end times, in UTC. */
export function gdeltDateTime(d: Date): string {
  return d.toISOString().replace(/[-:T]/g, '').slice(0, 14)
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10)

export function sourceUrl(s: Source, window?: SearchWindow): string {
  if (s.kind === 'google') {
    // Google News takes whole days: after: is the first day, before: the day after the last.
    const when = window ? `after:${isoDay(window.start)} before:${isoDay(new Date(window.end.getTime() + 86_399_999))}` : 'when:1d'
    return `https://news.google.com/rss/search?q=${encodeURIComponent(`${s.query} ${when}`)}&hl=en-US&gl=US&ceid=US:en`
  }
  if (s.kind === 'bing') return `https://www.bing.com/news/search?q=${encodeURIComponent(s.query)}&format=rss&setlang=en-US&cc=US`
  if (s.kind === 'gdelt') {
    const range = window
      ? `startdatetime=${gdeltDateTime(window.start)}&enddatetime=${gdeltDateTime(window.end)}&maxrecords=${GDELT_MAX_RECORDS}`
      : `timespan=${WINDOW_HOURS}h&maxrecords=100`
    return `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(s.query)}&mode=artlist&format=json&${range}&sort=datedesc`
  }
  if (s.kind === 'bluesky') return `bluesky:${s.actor}`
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
  /** The pass's time, for Bing's and Bluesky's window (default: now). */
  now?: Date
  /** How GDELT is asked (default GDELT_POLICY; tests shorten it). */
  gdelt?: Partial<GdeltPolicy>
  /** A past window to search (a backfill): only GDELT and Google News are asked. */
  window?: SearchWindow
  /** Ask GDELT alone (a backfill splitting a window GDELT filled; Google News works in whole days). */
  gdeltOnly?: boolean
  /** Ask these searches only (querySources), over `window`; GDELT over the part of it within its reach. */
  queries?: readonly string[]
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
  let list = (opts.queries ? querySources(opts.queries) : opts.window ? windowSources() : sources(env)).filter((s) => !opts.gdeltOnly || s.kind === 'gdelt')
  // Searches of one's own reach back further than GDELT keeps: it is asked about the part of the window it can search, if any.
  let gdeltWindow = opts.window
  if (opts.queries && opts.window) {
    const reach = (opts.now ?? new Date()).getTime() - GDELT_REACH_DAYS * 86_400_000
    gdeltWindow = { start: new Date(Math.max(opts.window.start.getTime(), reach)), end: opts.window.end }
    if (gdeltWindow.start >= gdeltWindow.end) {
      for (const s of list.filter((x) => x.kind === 'gdelt')) errors.push({ feed: s.id, error: 'Not asked: GDELT searches only the last three months' })
      list = list.filter((s) => s.kind !== 'gdelt')
    }
  }
  const accountDomains = list.flatMap((s) => (s.kind === 'bluesky' ? [handleDomain(s.actor)].filter((d): d is string => !!d) : []))
  // GDELT's queries one after another; every other source at once.
  const fromGdelt = askGdelt(
    fetchImpl,
    list.filter((s) => s.kind === 'gdelt'),
    gdelt,
    gdeltWindow,
  )
  /** Per GDELT query, whether it returned as many articles as it may (the window may hold more). */
  const saturated: string[] = []
  const lists = await Promise.all(
    list.map(async (s) => {
      try {
        if (s.kind === 'bluesky') {
          const { posts } = await fetchBlueskyPosts(fetchImpl, s.actor, { since: new Date(oldest), userAgent: USER_AGENT, timeoutMs: FEED_TIMEOUT_MS })
          return posts.flatMap((p) => {
            const item = postToItem(p, { accountDomains })
            return item ? [item] : []
          })
        }
        const body = s.kind === 'gdelt' ? await fromGdelt.get(s.id)! : await get(fetchImpl, sourceUrl(s, opts.window))
        const items = parseSource(s, body, oldest)
        if (s.kind === 'gdelt' && opts.window && items.length >= GDELT_MAX_RECORDS) saturated.push(s.id)
        return items.map(
          (r): FeedItem => ({
            ...r,
            feed: opts.window && !opts.queries ? `backfill-${s.id}` : s.id,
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
  return { items: dedupe(lists.flat()), errors, tried: lists.length, saturated }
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

/** An article page, following up to three redirects, each to a public address only, within 10 s a request and `until` in all. */
export async function getArticle(fetchImpl: typeof fetch, url: string, until = Number.POSITIVE_INFINITY): Promise<string> {
  let current = url
  for (let hop = 0; hop <= 3; hop++) {
    if (!isPublicWebAddress(current)) throw new Error('Not a public web address')
    const left = until - Date.now()
    if (left <= 0) throw new Error('No time left to read the page')
    const res = await fetchImpl(current, { headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*' }, signal: AbortSignal.timeout(Math.min(10_000, left)), redirect: 'manual' })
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

export type ArticleRead = {
  text: string
  /**
   * The page was read and nothing says its text is not the whole article
   * (./readable.ts): a record is never published, nor a lead made, from less.
   * The careful model's own judgment of it is kept apart (`complete`, ./assess.ts).
   */
  fromPage: boolean
  /** The page's own details (outlet, headline, date, byline), when it was read. */
  meta?: ArticleMeta
  /** The news agency whose story the page carries, when another outlet publishes it. */
  wire?: WireService | null
  /** Why it was not read in full, in a few words for the scan log: the page could not be read, or gave only part of the article. */
  why?: string
}

/**
 * The article's text for the model, and whether it is the whole article: its
 * page read with Mozilla Readability (./readable.ts), or the feed's snippet
 * when the page cannot be read. Text from a page that gives only part of the
 * article (a paywall, a video's page, too short) is given too, with
 * `fromPage` false and why. A Bluesky post is read from its own text, which
 * the feed gave in full.
 */
export async function readArticleText(fetchImpl: typeof fetch, item: { url: string; snippet: string | null }, opts: { timeoutMs?: number } = {}): Promise<ArticleRead> {
  // A Bluesky post is the feed's own text, whole: its page is not asked for.
  if (isBlueskyPostUrl(item.url)) return { text: item.snippet ?? '', fromPage: false }
  // Google News links are redirects the scan cannot follow. Bing's are decoded when collected (parseBing), and Bing is never asked for a page.
  if (isGoogleNewsLink(item.url) || isBingLink(item.url)) return { text: item.snippet ?? '', fromPage: false, why: 'only its headline: its own page is not known' }
  let html: string
  try {
    html = await getArticle(fetchImpl, item.url, opts.timeoutMs === undefined ? undefined : Date.now() + opts.timeoutMs)
  } catch (err) {
    // Paywalls and blocks are common: the snippet, if any.
    return { text: item.snippet ?? '', fromPage: false, why: `its page could not be read (${(err as Error).message.slice(0, 80)})` }
  }
  const page = pageText(html, item.url)
  if (page.text.length <= 200) return { text: item.snippet ?? page.text, fromPage: false, why: page.partial ?? 'its page has no article text' }
  const meta = articleMeta(html)
  return { text: page.text, fromPage: !page.partial, meta, wire: wireServiceOf({ url: item.url, text: page.text, author: meta.author }), ...(page.partial ? { why: page.partial } : {}) }
}

export async function readArticle(fetchImpl: typeof fetch, item: { url: string; snippet: string | null }): Promise<string> {
  return (await readArticleText(fetchImpl, item)).text
}
