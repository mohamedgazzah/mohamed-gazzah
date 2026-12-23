/**
 * Parsing for the news scan: feed formats (RSS 2.0, Atom, Bing News RSS,
 * GDELT's article list), article pages and their details (outlet, headline,
 * date, byline), and the normal forms used to recognize an article seen
 * before. No dependencies and no network, so it is all unit-tested. Bluesky's
 * author feeds are parsed in ./bluesky.ts.
 */

export type RawItem = {
  url: string
  headline: string
  outlet: string | null
  publishedAt: string | null
  snippet: string | null
  /** The outlet's own website (its host), when the feed names it: Google News gives it with the outlet's name. */
  site?: string | null
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…' }

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Text of an HTML fragment: tags removed, entities decoded, whitespace squashed. */
export function stripTags(html: string): string {
  return squash(decodeEntities(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')))
}

function unwrap(value: string): string {
  const cdata = value.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/)
  return cdata ? cdata[1]! : value
}

function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'))
  return m ? unwrap(m[1]!) : null
}

function toIso(date: string | null): string | null {
  if (!date) return null
  const d = new Date(date.trim())
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** Items of an RSS 2.0 or Atom feed. An item's outlet is its <source>, or Bing's <News:Source>. */
/**
 * The host of an outlet's website as a feed gives it (Google News:
 * <source url="https://www.example.com">Example News</source>), lower case;
 * null unless it is a public web address.
 */
export function siteHost(raw: string | null | undefined): string | null {
  if (!raw) return null
  const value = decodeEntities(raw).trim()
  if (!isPublicWebAddress(value)) return null
  try {
    return new URL(value).hostname.toLowerCase().replace(/\.$/, '') || null
  } catch {
    return null
  }
}

export function parseFeed(xml: string): RawItem[] {
  const items: RawItem[] = []
  for (const m of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const block = m[1]!
    const url = stripTags(tag(block, 'link') ?? '')
    const headline = stripTags(tag(block, 'title') ?? '')
    if (!url || !headline) continue
    const source = block.match(/<source(?:\s[^>]*)?>([\s\S]*?)<\/source>/i)
    const description = tag(block, 'description')
    const site = siteHost(block.match(/<source\b[^>]*?\burl\s*=\s*(?:"([^"]*)"|'([^']*)')/i)?.slice(1).find((v) => v !== undefined))
    items.push({
      url,
      headline,
      outlet: (source ? stripTags(unwrap(source[1]!)) : stripTags(tag(block, 'News:Source') ?? '')) || null,
      publishedAt: toIso(tag(block, 'pubDate') ?? tag(block, 'dc:date')),
      snippet: description ? stripTags(description) || null : null,
      ...(site ? { site } : {}),
    })
  }
  for (const m of xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi)) {
    const block = m[1]!
    const link = block.match(/<link\b[^>]*?href="([^"]+)"[^>]*>/i)
    const headline = stripTags(tag(block, 'title') ?? '')
    if (!link || !headline) continue
    const summary = tag(block, 'summary') ?? tag(block, 'content')
    items.push({
      url: decodeEntities(link[1]!),
      headline,
      outlet: null,
      publishedAt: toIso(tag(block, 'published') ?? tag(block, 'updated')),
      snippet: summary ? stripTags(summary) || null : null,
    })
  }
  return items
}

/**
 * Items of a Bing News RSS search (bing.com/news/search?format=rss). Each
 * item links to Bing's click-through page; the article's own address is taken
 * from that link (bingArticleUrl), and an item without a public one is left out.
 */
export function parseBing(xml: string): RawItem[] {
  return parseFeed(xml).flatMap((item) => {
    const url = bingArticleUrl(item.url)
    return url ? [{ ...item, url }] : []
  })
}

/** Articles from GDELT's DOC 2.0 API (mode=artlist, format=json). */
export function parseGdelt(body: unknown): RawItem[] {
  const articles = (body as { articles?: unknown })?.articles
  if (!Array.isArray(articles)) return []
  return articles.flatMap((a) => {
    const { url, title, domain, seendate } = a as Record<string, unknown>
    if (typeof url !== 'string' || typeof title !== 'string' || !title.trim()) return []
    // seendate is UTC, like 20261026T143000Z.
    const m = typeof seendate === 'string' ? seendate.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/) : null
    return [
      {
        url,
        headline: squash(decodeEntities(title)),
        outlet: typeof domain === 'string' ? domain : null,
        publishedAt: m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z` : null,
        snippet: null,
      },
    ]
  })
}

const TRACKING = /^(utm_|fbclid$|gclid$|mc_|ocid$|cmpid$|ref$|ref_src$|smid$|taid$|cid$|at_)/i

/** One address per article: https, no tracking parameters, no fragment, no trailing slash. Null if not http(s). */
export function normalizeUrl(raw: string): string | null {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  u.protocol = 'https:'
  u.hostname = u.hostname.toLowerCase().replace(/^(www|amp|m)\./, '')
  u.hash = ''
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key)
  u.searchParams.sort()
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1)
  return u.toString()
}

/**
 * A headline reduced for comparison, so one story from two feeds is read
 * once: lower case, no outlet suffix (" - Outlet" in Google News titles),
 * letters and digits only.
 */
export function headlineKey(headline: string, outlet?: string | null): string {
  let h = headline
  if (outlet && h.toLowerCase().endsWith(` - ${outlet.toLowerCase()}`)) h = h.slice(0, -(outlet.length + 3))
  return h
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * The readable text of an article page: paragraphs from <article> (or <main>,
 * or the whole body), without scripts, navigation and boilerplate, up to
 * `max` characters. Falls back to the page's description.
 */
export function articleText(html: string, max = 8_000): string {
  const text = articleBody(html).text
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** An article's text as articleText reads it, uncut, and where it is from: the page's paragraphs, or its description when it has none. */
function articleBody(html: string): { text: string; from: 'paragraphs' | 'description' | 'none' } {
  const clean = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|nav|header|footer|aside|form|template)\b[\s\S]*?<\/\1>/gi, ' ')
  const region = clean.match(/<article\b[\s\S]*?<\/article>/i)?.[0] ?? clean.match(/<main\b[\s\S]*?<\/main>/i)?.[0] ?? clean
  const paragraphs = [...region.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => stripTags(m[1]!)).filter((p) => p.length > 40)
  if (paragraphs.length) return { text: paragraphs.join('\n\n'), from: 'paragraphs' }
  const meta =
    html.match(/<meta[^>]+(?:property|name)=["'](?:og:description|description)["'][^>]+content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:description|description)["']/i)
  const text = meta ? squash(decodeEntities(meta[1]!)) : ''
  return { text, from: text ? 'description' : 'none' }
}

/** How much of an article a page gave (DECISIONS.md, item 105). */
export type ArticleSignals = {
  /** Words of its text as articleText reads it, uncut. */
  words: number
  /** Where that text is from: the page's paragraphs, or only its description. */
  from: 'paragraphs' | 'description' | 'none'
  /** The article's length as the page states it (JSON-LD wordCount), when it does. */
  statedWords: number | null
  /** The page says the article is not free to read (JSON-LD isAccessibleForFree false): behind a paywall. */
  paywalled: boolean
}

export function articleSignals(html: string): ArticleSignals {
  const body = articleBody(html)
  const ld = jsonLdArticles(html.slice(0, 300_000))
  const stated = ld.map((o) => Number(typeof o.wordCount === 'string' ? o.wordCount.trim() : o.wordCount)).find((n) => Number.isFinite(n) && n > 0)
  return {
    words: body.text.split(/\s+/).filter(Boolean).length,
    from: body.from,
    statedWords: stated ?? null,
    paywalled: ld.some((o) => o.isAccessibleForFree === false || (typeof o.isAccessibleForFree === 'string' && o.isAccessibleForFree.trim().toLowerCase() === 'false')),
  }
}

/** Fewer words than this is not an article read in full. */
export const MIN_ARTICLE_WORDS = 150
/** Of the length a page states, at least this share must be read. */
export const STATED_SHARE = 0.8
/** A paywalled page that states no length: fewer words than this is its teaser. */
export const TEASER_WORDS = 300

export type ReadVerdict = 'full' | 'description' | 'short' | 'teaser' | 'partial'

/**
 * Whether a page gave the whole article (DECISIONS.md, item 105): its
 * paragraphs, not only its description; MIN_ARTICLE_WORDS words or more; not
 * a paywall's teaser; and, when the page states its length, STATED_SHARE of
 * it or more. The scan does not decide by it yet: a trial measures it.
 */
export function readVerdict(s: ArticleSignals): ReadVerdict {
  if (s.from !== 'paragraphs') return 'description'
  if (s.words < MIN_ARTICLE_WORDS) return 'short'
  if (s.paywalled && s.words < (s.statedWords ? STATED_SHARE * s.statedWords : TEASER_WORDS)) return 'teaser'
  if (s.statedWords && s.words < STATED_SHARE * s.statedWords) return 'partial'
  return 'full'
}

export type ArticleMeta = {
  /** The publication's name (og:site_name, or the JSON-LD publisher). */
  siteName: string | null
  /** The headline as the page gives it (og:title, or the JSON-LD headline). */
  title: string | null
  /** When it was published, as an ISO timestamp (article:published_time, or the JSON-LD datePublished). */
  publishedAt: string | null
  /** The day it was published as the page writes it (in the publisher's own time zone), YYYY-MM-DD. */
  publishedDate: string | null
  /** The byline (meta author, or the JSON-LD author), used to recognize a wire story. */
  author: string | null
}

/** Every <meta> tag's attributes, names in lower case, values decoded. */
function metaTags(html: string): Record<string, string>[] {
  const tags: Record<string, string>[] = []
  for (const m of html.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs: Record<string, string> = {}
    for (const a of m[1]!.matchAll(/([a-zA-Z_:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) attrs[a[1]!.toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '')
    tags.push(attrs)
  }
  return tags
}

/** The content of the first meta tag whose property, name or itemprop is one of `names` (lower case). */
function metaContent(tags: Record<string, string>[], names: readonly string[]): string | null {
  for (const name of names) {
    const tag = tags.find((t) => [t.property, t.name, t.itemprop].some((k) => k?.toLowerCase() === name))
    const v = tag?.content ? squash(tag.content) : ''
    if (v) return v
  }
  return null
}

type JsonLd = Record<string, unknown>

/** The JSON-LD objects of a page that describe an article, flattened out of @graph and arrays. */
function jsonLdArticles(html: string): JsonLd[] {
  const out: JsonLd[] = []
  const visit = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(visit)
    if (!v || typeof v !== 'object') return
    const o = v as JsonLd
    if (Array.isArray(o['@graph'])) (o['@graph'] as unknown[]).forEach(visit)
    const type = o['@type']
    const types = (Array.isArray(type) ? type : [type]).filter((t): t is string => typeof t === 'string')
    if (types.some((t) => /Article|Posting|Report/i.test(t))) out.push(o)
  }
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(m[1]!.trim()))
    } catch {
      // Malformed JSON-LD is common; the meta tags still count.
    }
  }
  return out
}

const nameOf = (v: unknown): string | null => {
  if (typeof v === 'string') return squash(decodeEntities(v)) || null
  if (Array.isArray(v)) return v.map(nameOf).filter(Boolean).join(', ') || null
  if (v && typeof v === 'object' && typeof (v as JsonLd).name === 'string') return squash(decodeEntities((v as JsonLd).name as string)) || null
  return null
}

/** The details of an article page that a source needs, from its meta tags and JSON-LD. */
export function articleMeta(html: string): ArticleMeta {
  const head = html.slice(0, 300_000)
  const tags = metaTags(head)
  const ld = jsonLdArticles(head)[0]
  const published =
    metaContent(tags, ['article:published_time', 'og:published_time', 'datepublished', 'pubdate', 'publishdate', 'parsely-pub-date', 'sailthru.date', 'dc.date', 'date']) ??
    (typeof ld?.datePublished === 'string' ? ld.datePublished : null)
  const publishedAt = toIso(published)
  return {
    siteName: metaContent(tags, ['og:site_name', 'application-name']) ?? nameOf(ld?.publisher),
    title: metaContent(tags, ['og:title', 'twitter:title']) ?? (typeof ld?.headline === 'string' ? squash(decodeEntities(ld.headline)) || null : null),
    publishedAt,
    publishedDate: publishedAt ? (/^(\d{4}-\d{2}-\d{2})/.exec(published!.trim())?.[1] ?? publishedAt.slice(0, 10)) : null,
    author: metaContent(tags, ['author', 'byl', 'article:author']) ?? nameOf(ld?.author),
  }
}

/** A post on Bluesky's own site (bsky.app), which the scan never asks for: its text comes from Bluesky's API. */
export function isBlueskyPostUrl(url: string): boolean {
  try {
    return new URL(url).hostname === 'bsky.app'
  } catch {
    return false
  }
}

// Without a model: a lead only when the headline or snippet names both a
// Muslim target and an incident. Coarse on purpose; editors triage the rest.
// Also the filter for Bluesky posts before any is read (./bluesky.ts).
const MUSLIM_TERMS = /\b(muslims?|islam\w*|mosques?|masjids?|hijabs?|qurans?|korans?|cair)\b/i
const INCIDENT_TERMS = /\b(attack\w*|assault\w*|threat\w*|vandal\w*|arson\w*|fires?|hate crimes?|harass\w*|slurs?|graffiti|desecrat\w*|arrest\w*|charged|indicted|convicted|sentenced)\b/i
export function keywordMatch(text: string): boolean {
  return MUSLIM_TERMS.test(text) && INCIDENT_TERMS.test(text)
}

/** Google News links redirect through Google with scripts, so their pages cannot be read directly. */
export function isGoogleNewsLink(url: string): boolean {
  try {
    return new URL(url).hostname === 'news.google.com'
  } catch {
    return false
  }
}

/** How every Google News link begins once normalized (normalizeUrl), so a database query can tell them apart too. */
export const GOOGLE_NEWS_PREFIX = 'https://news.google.com/'

const BING_HOST = /(^|\.)bing\.com$/i

/** An address on Bing's own site. The scan never fetches one: a Bing News item is read at its publisher. */
export function isBingLink(url: string): boolean {
  try {
    return BING_HOST.test(new URL(url).hostname)
  } catch {
    return false
  }
}

/**
 * The article's own address in a Bing News item. Bing links each item to its
 * click-through page, bing.com/news/apiclick.aspx?…&url=<the article's
 * address, encoded>; the address is decoded from that parameter here, so Bing
 * is never asked for it. A link that is already the article's is kept. Null
 * when there is none, when it is not a public web address, or when it leads
 * back to Bing.
 */
export function bingArticleUrl(link: string): string | null {
  const target = isBingLink(link) ? (new URL(link).searchParams.get('url') ?? '').trim() : link
  return isPublicWebAddress(target) && !isBingLink(target) ? target : null
}

/**
 * Whether an address from a feed may be fetched: http(s) on a public host name.
 * Feeds are third-party content, so an item must not point the server at
 * itself or its network (localhost, IP literals, internal names).
 */
export function isPublicWebAddress(raw: string): boolean {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
  if (u.username || u.password) return false
  const host = u.hostname.toLowerCase()
  if (!host.includes('.') || host.startsWith('[') || /^[\d.]+$/.test(host) || /^0x/i.test(host)) return false
  return !/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(host)
}

