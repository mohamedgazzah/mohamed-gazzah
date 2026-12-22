/**
 * Bluesky: public posts by the organizations and public figures the project
 * follows (NEWS_SCAN_BLUESKY_ACCOUNTS, comma-separated handles; empty by
 * default, so nothing is asked until it is set). DECISIONS.md, item 90.
 *
 * Each account's posts come from Bluesky's public AppView, without signing in:
 *   GET https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed
 *       ?actor=<handle or DID>&limit=<1–100>&filter=posts_no_replies[&cursor=<from the page before>]
 * which answers { cursor?, feed: [{ post, reason? }] }, newest first. (Built
 * from Bluesky's API reference; the build environment cannot reach Bluesky, so
 * it is tested with stand-ins.)
 *
 *  - A post that links to an article gives the article, read at its
 *    publisher like a GDELT link. A link to the posting organization's own
 *    site (or another advocacy group's) is an organization release, never
 *    published by itself.
 *  - A post with no link is a statement. Its own text is read; it can be added
 *    to a matching record as a source, or become a lead, but it never creates
 *    or publishes a record on its own.
 *  - Reposts give only their links. Only posts that name a Muslim target and an
 *    incident (the keyword rule) are kept, so most of an account's posts are
 *    never sent to the model.
 */
import 'server-only'
import type { LeadSource } from '@/db/enums'
import { registeredDomain } from '@/lib/news-sources'
import type { FeedItem } from './feeds'
import { isBlueskyPostUrl, isPublicWebAddress, keywordMatch } from './parse'

export const BLUESKY_APPVIEW = 'https://public.api.bsky.app'
/** Posts per page: the API's most. */
export const BLUESKY_PAGE_SIZE = 100

const HANDLE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/
const DID = /^did:(plc|web):[a-z0-9._:%-]+$/

/** The accounts to follow: handles (with or without @) or DIDs, from NEWS_SCAN_BLUESKY_ACCOUNTS. */
export function blueskyAccounts(env: NodeJS.ProcessEnv = process.env): string[] {
  const out = new Set<string>()
  for (const raw of (env.NEWS_SCAN_BLUESKY_ACCOUNTS ?? '').split(/[\s,]+/)) {
    const v = raw.trim().replace(/^@/, '').toLowerCase()
    if (v && (HANDLE.test(v) || DID.test(v))) out.add(v)
  }
  return [...out].slice(0, 100)
}

/** Advocacy and civil-rights organizations' own sites: a link there is a release, not a news report. */
export const ADVOCACY_DOMAINS = [
  'cair.com',
  'muslimadvocates.org',
  'mpac.org',
  'aclu.org',
  'splcenter.org',
  'adl.org',
  'aaiusa.org',
  'adc.org',
  'emgageaction.org',
  'isna.net',
  'icna.org',
  'civilrights.org',
  'naacp.org',
] as const

export type BlueskyPost = {
  /** at://did/app.bsky.feed.post/rkey */
  uri: string
  /** Its page, by the account's DID, so the link keeps working if the handle changes. */
  url: string
  did: string
  handle: string
  displayName: string | null
  text: string
  /** When it was posted (ISO), or when Bluesky saw it. */
  postedAt: string | null
  /** The article it links to, from its link card or its text. */
  link: { uri: string; title: string | null; description: string | null } | null
  /** Another account's post, reposted by this one. */
  repost: boolean
  /** Pinned to the top of the account's feed, whatever its date (only sent with includePins). */
  pinned: boolean
}

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

function isoOf(v: unknown): string | null {
  const s = str(v)
  if (!s) return null
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** The external link of a post: its link card (in the view or the record), else the first link in its text. */
function linkOf(post: Obj, record: Obj): BlueskyPost['link'] {
  const fromEmbed = (embed: Obj | null): BlueskyPost['link'] => {
    if (!embed) return null
    const external = obj(embed.external) ?? obj(obj(embed.media)?.external)
    const uri = str(external?.uri)
    return uri ? { uri, title: str(external?.title), description: str(external?.description) } : null
  }
  const card = fromEmbed(obj(post.embed)) ?? fromEmbed(obj(record.embed))
  if (card) return card
  for (const facet of Array.isArray(record.facets) ? record.facets : []) {
    for (const feature of Array.isArray(obj(facet)?.features) ? (obj(facet)!.features as unknown[]) : []) {
      const f = obj(feature)
      if (f?.$type === 'app.bsky.richtext.facet#link' && str(f.uri)) return { uri: str(f.uri)!, title: null, description: null }
    }
  }
  return null
}

/** The posts of one page of app.bsky.feed.getAuthorFeed, and the cursor for the next. */
export function parseAuthorFeed(body: unknown): { posts: BlueskyPost[]; cursor: string | null } {
  const page = obj(body)
  const posts: BlueskyPost[] = []
  for (const item of Array.isArray(page?.feed) ? page!.feed : []) {
    const post = obj(obj(item)?.post)
    const record = obj(post?.record)
    const author = obj(post?.author)
    const uri = str(post?.uri)
    const m = uri ? /^at:\/\/(did:[^/]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._~:-]+)$/.exec(uri) : null
    const did = str(author?.did) ?? m?.[1] ?? null
    if (!post || !record || !m || !did) continue
    posts.push({
      uri: uri!,
      url: `https://bsky.app/profile/${m[1]}/post/${m[2]}`,
      did,
      handle: str(author?.handle) ?? did,
      displayName: str(author?.displayName),
      text: typeof record.text === 'string' ? record.text : '',
      postedAt: isoOf(record.createdAt) ?? isoOf(post.indexedAt),
      link: linkOf(post, record),
      repost: obj(obj(item)?.reason)?.$type === 'app.bsky.feed.defs#reasonRepost',
      pinned: obj(obj(item)?.reason)?.$type === 'app.bsky.feed.defs#reasonPin',
    })
  }
  return { posts, cursor: str(page?.cursor) }
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

function excerpt(text: string, max: number): string {
  const t = squash(text)
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)).trim()}…`
}

/**
 * The candidate a post gives the scan, or null: a linked article, or the post
 * itself as a statement. Only posts the keyword rule matches; a repost gives
 * only its link.
 */
export function postToItem(post: BlueskyPost, opts: { accountDomains?: readonly string[] } = {}): FeedItem | null {
  const name = post.displayName || `@${post.handle}`
  const terms = [`bluesky:@${post.handle}`]
  if (!keywordMatch(`${post.text} ${post.link?.title ?? ''} ${post.link?.description ?? ''}`)) return null
  const link = post.link && isPublicWebAddress(post.link.uri) && !isBlueskyPostUrl(post.link.uri) ? post.link : null
  if (link) {
    const domain = registeredDomain(link.uri)
    const release = !!domain && ([...ADVOCACY_DOMAINS, ...(opts.accountDomains ?? [])] as string[]).includes(domain)
    return {
      url: link.uri,
      headline: link.title || excerpt(post.text, 200) || link.uri,
      outlet: null,
      publishedAt: post.postedAt,
      snippet: link.description || squash(post.text) || null,
      feed: 'bluesky-link',
      leadSource: (release ? 'org_feed' : 'news_monitor') satisfies LeadSource,
      matchedTerms: terms,
    }
  }
  if (post.repost || !squash(post.text)) return null
  return {
    url: post.url,
    headline: `${name} on Bluesky: “${excerpt(post.text, 140)}”`,
    outlet: name,
    publishedAt: post.postedAt,
    snippet: squash(post.text),
    feed: 'bluesky',
    leadSource: 'org_feed',
    matchedTerms: terms,
  }
}

/** The domain an account's handle names, when it is a domain handle (cair.com), for telling an organization's own releases apart. */
export function handleDomain(actor: string): string | null {
  return actor.startsWith('did:') || actor.endsWith('.bsky.social') ? null : registeredDomain(`https://${actor}/`)
}

export type BlueskyFetchOptions = {
  /** Posts before this are not wanted; paging stops once a page reaches them. */
  since: Date
  /** Posts after this are not wanted (a backfill window); default none. */
  until?: Date
  /** Pages per account: 1 for the morning scan, more for a backfill. */
  maxPages?: number
  timeoutMs?: number
  /** Time left for the caller (a backfill chunk): no further page is asked once too little is left. */
  timeLeft?: () => number
  /** Carry on from this cursor (a backfill chunk that ran out of time on this account). */
  cursor?: string | null
  userAgent: string
}

export type BlueskyPage = {
  posts: BlueskyPost[]
  /** Where the next page would start, when paging stopped before reaching `since` (time or `maxPages`); null when it got there. */
  cursor: string | null
  /** It stopped because `maxPages` were read, not because it reached `since`. */
  capped: boolean
}

/** One account's posts between `since` and `until`, newest first, paging back as far as `maxPages` and the time allow. */
export async function fetchBlueskyPosts(fetchImpl: typeof fetch, actor: string, opts: BlueskyFetchOptions): Promise<BlueskyPage> {
  const out: BlueskyPost[] = []
  let cursor: string | null = opts.cursor ?? null
  const pages = Math.max(1, opts.maxPages ?? 1)
  const timeoutMs = opts.timeoutMs ?? 12_000
  for (let page = 0; page < pages; page++) {
    if (page && opts.timeLeft && opts.timeLeft() < timeoutMs + 5_000) return { posts: out, cursor, capped: false }
    const q = new URLSearchParams({ actor, limit: String(BLUESKY_PAGE_SIZE), filter: 'posts_no_replies' })
    if (cursor) q.set('cursor', cursor)
    const res = await fetchImpl(`${BLUESKY_APPVIEW}/xrpc/app.bsky.feed.getAuthorFeed?${q}`, {
      headers: { 'user-agent': opts.userAgent, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}${page ? ` (page ${page + 1})` : ''}`)
    const parsed = parseAuthorFeed(await res.json())
    let older = false
    for (const p of parsed.posts) {
      const at = p.postedAt ? Date.parse(p.postedAt) : NaN
      if (Number.isNaN(at)) continue
      // The feed is newest first: the account's own post older than the window ends the paging (a repost or a pin is dated by the original).
      if (at < opts.since.getTime()) {
        if (!p.repost && !p.pinned) older = true
        continue
      }
      if (opts.until && at >= opts.until.getTime()) continue
      out.push(p)
    }
    cursor = parsed.cursor
    if (older || !cursor || !parsed.posts.length) return { posts: out, cursor: null, capped: false }
  }
  return { posts: out, cursor, capped: true }
}
