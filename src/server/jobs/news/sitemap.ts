/**
 * A Google News item's own article, found in its outlet's sitemaps (DECISIONS.md,
 * item 106): the files a news site publishes for search engines, listing its
 * recent articles' addresses, and, in a news sitemap, each one's headline.
 * Google News names the outlet's website with the outlet (<source url>,
 * ./parse.ts). Free, and exact: the address is the outlet's own.
 *
 * For a website: the sitemaps its robots.txt lists, or else the usual
 * addresses (sitemap.xml, news-sitemap.xml, ...); news sitemaps first, then
 * those named for recent days, then those of articles and posts. Of a
 * sitemap index, the sitemaps of news or of the last few days are read (else
 * its last two), MAX_FILES files in all, each MAX_FILE_BYTES at most, all
 * within HOST_MS. Only addresses on the website's own domain are kept. One
 * pass reads a website's sitemaps once (SitemapCache), however many of its
 * articles it looks up.
 *
 * An entry is the article when its headline (news:title) matches closely
 * (TITLE_MATCH), or, for an entry without one, when the words of its address
 * match the headline (SLUG_MATCH) and then the page's own headline does.
 */
import 'server-only'
import { gunzipSync } from 'node:zlib'
import { registeredDomain } from '@/lib/news-sources'
import { USER_AGENT, readArticleText, type ArticleRead } from './feeds'
import { decodeEntities, isGoogleNewsLink, isPublicWebAddress, normalizeUrl } from './parse'
import { TITLE_MATCH, titleCloseness } from './titles'

/** Sitemap files read for one website, at most. */
export const MAX_FILES = 12
/** One sitemap file, at most (most news sitemaps are far smaller). */
export const MAX_FILE_BYTES = 25_000_000
/** And unpacked, when it is gzipped. */
const MAX_UNPACKED_BYTES = 60_000_000
/** All of one website's sitemaps, read within this. */
export const HOST_MS = 25_000
/** One file within this. */
const FILE_MS = 12_000
/** Sitemaps of a sitemap index read, at most. */
const INDEX_PICKS = 6
/** For an entry without a headline, the words of its address must match the headline this closely, and then the page's own headline must match (TITLE_MATCH). */
export const SLUG_MATCH = 0.6
const DAY = 86_400_000

export type SitemapEntry = { loc: string; title: string | null }
/** A website's recent entries; `files`: the sitemap files read (found, not only asked for); `declared`: those its robots.txt names. */
export type HostSitemaps = { entries: SitemapEntry[]; files: number; declared: number; notes: string[] }
/** One pass's websites, each read once. */
export type SitemapCache = Map<string, Promise<HostSitemaps>>

export const sitemapCache = (): SitemapCache => new Map()

/** A file, following up to three redirects, each to a public address only, gunzipped when it is gzipped; null when it could not be had. */
async function getFile(fetchImpl: typeof fetch, url: string, until: number): Promise<{ status: number; body: string } | null> {
  let current = url
  for (let hop = 0; hop <= 3; hop++) {
    if (!isPublicWebAddress(current)) return null
    const left = until - Date.now()
    if (left <= 0) return null
    let res: Response
    try {
      res = await fetchImpl(current, { headers: { 'user-agent': USER_AGENT, accept: 'application/xml,text/xml,*/*' }, signal: AbortSignal.timeout(Math.min(FILE_MS, left)), redirect: 'manual' })
    } catch {
      return null
    }
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      try {
        current = new URL(location, current).toString()
      } catch {
        return null
      }
      continue
    }
    if (!res.ok) return { status: res.status, body: '' }
    const bytes = await readCapped(res, MAX_FILE_BYTES)
    if (!bytes) return { status: res.status, body: '' }
    let buf = bytes
    if (buf[0] === 0x1f && buf[1] === 0x8b) {
      try {
        buf = gunzipSync(buf, { maxOutputLength: MAX_UNPACKED_BYTES })
      } catch {
        return { status: res.status, body: '' }
      }
    }
    return { status: res.status, body: buf.toString('utf8') }
  }
  return null
}

/** A response's body, or null past `max` bytes (stopped there). */
async function readCapped(res: Response, max: number): Promise<Buffer | null> {
  const stated = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(stated) && stated > max) {
    await res.body?.cancel().catch(() => undefined)
    return null
  }
  if (!res.body) return Buffer.from(await res.arrayBuffer())
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > max) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
  } catch {
    return null
  }
  return Buffer.concat(chunks)
}

const locOf = (block: string) => decodeEntities((/<loc>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/loc>/i.exec(block)?.[1] ?? '').trim())

/** The sitemaps of recent days, by their addresses: today's and the three days before, by day or by month. */
function recentPattern(now: Date): RegExp {
  const days = [0, 1, 2, 3].map((d) => new Date(now.getTime() - d * DAY).toISOString().slice(0, 10))
  const month = days[0]!.slice(0, 7)
  const forms = [...days.flatMap((d) => [d, d.replace(/-/g, '/'), d.replace(/-/g, '')]), month, month.replace('-', '/')]
  return new RegExp(forms.map((f) => f.replace(/[/]/g, '\\/')).join('|'))
}

/** A website's recent sitemap entries (see the top of this file). */
export async function hostSitemaps(fetchImpl: typeof fetch, host: string, opts: { now: Date; until: number }): Promise<HostSitemaps> {
  const until = Math.min(opts.until, Date.now() + HOST_MS)
  const out: HostSitemaps = { entries: [], files: 0, declared: 0, notes: [] }
  const robots = await getFile(fetchImpl, `https://${host}/robots.txt`, until)
  let maps = robots && robots.status === 200 ? [...robots.body.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]!.trim()) : []
  out.declared = maps.length
  if (!maps.length) maps = ['sitemap.xml', 'news-sitemap.xml', 'sitemap_news.xml', 'sitemap_index.xml'].map((p) => `https://${host}/${p}`)
  const recent = recentPattern(opts.now)
  const rank = (u: string) => (/news/i.test(u) ? 0 : recent.test(u) ? 1 : /post|article|stor/i.test(u) ? 2 : 3)
  const queue = [...new Set(maps)].sort((a, b) => rank(a) - rank(b))
  const seen = new Set<string>()
  const own = registeredDomain(`https://${host}/`)
  let asked = 0
  while (queue.length && asked < MAX_FILES && Date.now() < until) {
    const url = queue.shift()!
    if (seen.has(url)) continue
    seen.add(url)
    const file = await getFile(fetchImpl, url, until)
    asked += 1
    if (!file || file.status !== 200 || !file.body) {
      out.notes.push(`${file?.status ?? 'no answer'}: ${url.slice(0, 120)}`)
      continue
    }
    out.files += 1
    if (/<sitemapindex[\s>]/i.test(file.body)) {
      const kids = [...file.body.matchAll(/<sitemap>([\s\S]*?)<\/sitemap>/gi)].map((m) => ({ loc: locOf(m[1]!), lastmod: /<lastmod>\s*([\s\S]*?)\s*<\/lastmod>/i.exec(m[1]!)?.[1] ?? null })).filter((k) => k.loc)
      const fresh = kids.filter((k) => /news/i.test(k.loc) || recent.test(k.loc) || (k.lastmod !== null && Date.parse(k.lastmod) > opts.now.getTime() - 3 * DAY))
      const picks = (fresh.length ? fresh : kids.slice(-2)).sort((a, b) => rank(a.loc) - rank(b.loc)).slice(0, INDEX_PICKS)
      queue.unshift(...picks.map((k) => k.loc))
      continue
    }
    for (const m of file.body.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
      const block = m[1]!
      // As the scan keeps addresses (normalizeUrl), so an article it has already is known by its address.
      const loc = normalizeUrl(locOf(block))
      if (!loc || isGoogleNewsLink(loc) || registeredDomain(loc) !== own) continue
      const title = /<news:title>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/news:title>/i.exec(block)?.[1]
      out.entries.push({ loc, title: title ? decodeEntities(title).trim() || null : null })
    }
  }
  return out
}

/** The words of an address's longest path segment: most news sites put the headline there. */
export function slugWords(url: string): string {
  try {
    const segments = decodeURIComponent(new URL(url).pathname)
      .replace(/\.[a-z0-9]+$/i, '')
      .split('/')
      .filter(Boolean)
    return (segments.sort((a, b) => b.length - a.length)[0] ?? '').replace(/[-_+]+/g, ' ')
  } catch {
    return ''
  }
}

export type SitemapFind =
  | { found: true; url: string; read: ArticleRead; how: 'news:title' | 'address and page headline' }
  | { found: false; why: string }

/**
 * The article in its outlet's sitemaps (see the top of this file), and its
 * page read. `headline` is the publisher's (without the outlet Google News
 * adds to it).
 */
export async function findInSitemaps(
  fetchImpl: typeof fetch,
  item: { headline: string; site: string; snippet: string | null },
  opts: { cache: SitemapCache; now: Date; until: number; pageTimeoutMs: number },
): Promise<SitemapFind> {
  const host = item.site.toLowerCase()
  let maps = opts.cache.get(host)
  if (!maps) {
    maps = hostSitemaps(fetchImpl, host, { now: opts.now, until: opts.until }).catch((): HostSitemaps => ({ entries: [], files: 0, declared: 0, notes: ['could not be read'] }))
    opts.cache.set(host, maps)
  }
  const info = await maps
  if (!info.entries.length) return { found: false, why: info.declared || info.files ? `no recent articles in ${host}’s sitemaps` : `${host} has no sitemap` }
  const scored = info.entries
    .map((e) => ({ e, closeness: e.title ? titleCloseness(item.headline, e.title) : titleCloseness(item.headline, slugWords(e.loc)), titled: !!e.title }))
    .filter((s) => (s.titled ? s.closeness >= TITLE_MATCH : s.closeness >= SLUG_MATCH))
    .sort((a, b) => Number(b.titled) - Number(a.titled) || b.closeness - a.closeness)
  const best = scored[0]
  if (!best) return { found: false, why: `not in ${host}’s recent sitemaps` }
  const read = await readArticleText(fetchImpl, { url: best.e.loc, snippet: item.snippet }, { timeoutMs: opts.pageTimeoutMs })
  if (best.titled) return { found: true, url: best.e.loc, read, how: 'news:title' }
  // Only the address's words matched: the page's own headline must too.
  const pageTitle = read.meta?.title ?? null
  if (pageTitle && titleCloseness(item.headline, pageTitle) >= TITLE_MATCH) return { found: true, url: best.e.loc, read, how: 'address and page headline' }
  return { found: false, why: `the closest address in ${host}’s sitemaps is another article’s` }
}
