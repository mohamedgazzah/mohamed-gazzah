/**
 * Reading an article in full (DECISIONS.md, item 106): its page's text found
 * with Readability, whole; what says a page is not the whole article; the
 * daily limit on model spending, kept against a stand-in store; and when a
 * Google News item's lookup comes again.
 */
import { describe, expect, it } from 'vitest'
import { callFailure } from '@/server/jobs/news/assess'
import { readArticleText } from '@/server/jobs/news/feeds'
import { MAX_TEXT, isVideoPage, pageText } from '@/server/jobs/news/readable'
import { LOOKUP_AGAIN_MS, MAX_LOOKUPS, inFullReading, lookupDue, nextLookup } from '@/server/jobs/news/scan'
import { DAILY_LIMIT_USD, DailyLimitReached, callCost, dailyLimitUsd, dayStart, isDailyLimit, meteredClient, type ModelClient, type SpendRow, type SpendStore } from '@/server/jobs/news/spend'
import type { StoredAssessment } from '@/lib/news-assessment'

const URL_OF_PAGE = 'https://testvilledaily.example/news/mosque-door-smashed'
const words = (n: number, word = 'word') => Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ')
const paragraphs = (n: number, each = 50) => Array.from({ length: n }, (_, i) => `<p>${words(each, `p${i}w`)}.</p>`).join('\n')
const page = (body: string, head = '') =>
  `<html><head><title>Mosque door smashed | Testville Daily</title><meta property="og:site_name" content="Testville Daily">${head}</head><body>
  <nav><a href="/">Home</a> <a href="/news">News</a> <a href="/sports">Sports</a></nav>
  <article><h1>Mosque door smashed</h1>${body}</article>
  <aside><h2>Most read</h2><ul><li><a href="/x">Another story entirely</a></li><li><a href="/y">And another</a></li></ul></aside>
  <footer>© Testville Daily</footer></body></html>`
const ld = (o: Record<string, unknown>) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', headline: 'Mosque door smashed', ...o })}</script>`

describe('an article page’s text', () => {
  it('is its article’s paragraphs, kept apart and whole, without the site’s menus and lists of other stories', () => {
    const long = page(paragraphs(100, 40))
    const t = pageText(long, URL_OF_PAGE)
    // 4,000 words: far past the 8,000 characters the scan once read, and all of them.
    expect(t.words).toBeGreaterThanOrEqual(4_000)
    expect(t.text.length).toBeGreaterThan(8_000)
    expect(t.text).toContain('p99w39.')
    expect(t.text).toMatch(/p0w39\.\n\np1w0/)
    expect(t.text).not.toContain('Most read')
    expect(t.text).not.toContain('Sports')
    expect(t.partial).toBeNull()
    // Only a very long page (a live blog, say) is cut, at MAX_TEXT.
    const blog = pageText(page(paragraphs(400, 40)), URL_OF_PAGE)
    expect(blog.text.length).toBe(MAX_TEXT + 1)
    expect(blog.text.endsWith('…')).toBe(true)
    // The cut is the scan's, not the page's: a page as long as it states is not, for it, less than it states.
    const stated = pageText(page(paragraphs(400, 40), ld({ wordCount: 16_000 })), URL_OF_PAGE)
    expect(stated.words).toBeGreaterThanOrEqual(16_000)
    expect(stated.partial).toBeNull()
  })

  it('is the whole article for a short brief too: its length alone says nothing, the model tells a brief from a teaser', () => {
    const brief = page('<p>FALLS CHURCH, Va. (AP) — A mosque was spray-painted overnight with an anti-Muslim slur, police said on Monday morning.</p><p>Members of the congregation found the graffiti before prayers and called the police, who are reviewing camera footage.</p>')
    expect(pageText(brief, URL_OF_PAGE).partial).toBeNull()
  })

  it('is not the whole article: a video’s page, wording that the rest is elsewhere or behind a sign-in, a paywall’s teaser, or less than the length it states', () => {
    expect(pageText(page(paragraphs(8)), 'https://testvilledaily.example/video/mosque-door').partial).toBe('a video’s page, not an article')
    expect(isVideoPage(page(paragraphs(8), '<meta property="og:type" content="video.other">'), URL_OF_PAGE)).toBe(true)
    expect(isVideoPage(page(paragraphs(8), '<script type="application/ld+json">{"@type":"VideoObject","name":"x"}</script>'), URL_OF_PAGE)).toBe(true)
    expect(isVideoPage(page(paragraphs(8), '<script type="application/ld+json">[{"@type":"VideoObject"},{"@type":"NewsArticle"}]</script>'), URL_OF_PAGE)).toBe(false)
    expect(pageText(page(`${paragraphs(4)}<p>Continue reading this story at our partner’s site.</p>`), URL_OF_PAGE).partial).toMatch(/^the page says “Continue reading/)
    expect(pageText(page(`${paragraphs(4)}<p>Already a subscriber? Sign in.</p>`), URL_OF_PAGE).partial).toMatch(/behind a sign-in/)
    expect(pageText(page(paragraphs(3), ld({ isAccessibleForFree: false })), URL_OF_PAGE).partial).toBe('behind a paywall: the page gives only the start of the article')
    expect(pageText(page(paragraphs(8), ld({ isAccessibleForFree: false })), URL_OF_PAGE).partial).toBeNull()
    expect(pageText(page(paragraphs(6), ld({ wordCount: 1_000 })), URL_OF_PAGE).partial).toMatch(/of the 1000 words the page says the article has$/)
    // A newsletter's sign-up is no sign of it: many whole articles ask for that. Nor a whole article's note that it was first published elsewhere.
    expect(pageText(page(`${paragraphs(4)}<p>Sign up for our newsletter.</p>`), URL_OF_PAGE).partial).toBeNull()
    expect(pageText(page(`${paragraphs(4)}<p>This article originally appeared in The Conversation.</p>`), URL_OF_PAGE).partial).toBeNull()
    expect(pageText(page(`${paragraphs(4)}<p>This story was originally published on Capital B News.</p>`), URL_OF_PAGE).partial).toBeNull()
  })

  it('is read so by the scan: in full only when nothing says it is not, and why when not', async () => {
    const fetchOf = (html: string) => (async () => new Response(html, { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    expect(await readArticleText(fetchOf(page(paragraphs(6))), { url: URL_OF_PAGE, snippet: null })).toMatchObject({ fromPage: true, meta: { siteName: 'Testville Daily' } })
    const teaser = await readArticleText(fetchOf(page(paragraphs(3), ld({ isAccessibleForFree: false }))), { url: URL_OF_PAGE, snippet: null })
    expect(teaser).toMatchObject({ fromPage: false, why: 'behind a paywall: the page gives only the start of the article' })
    expect(teaser.text.length).toBeGreaterThan(200)
    const failed = await readArticleText((async () => new Response('gone', { status: 404 })) as unknown as typeof fetch, { url: URL_OF_PAGE, snippet: 'The snippet.' })
    expect(failed).toMatchObject({ fromPage: false, text: 'The snippet.', why: expect.stringMatching(/^its page could not be read/) })
  })
})

describe('the daily limit on model spending', () => {
  type Sent = { model: string; tools?: unknown[] }
  const inner = (served = 'claude-opus-5-5', searches = 0) => {
    const calls: Sent[] = []
    const answer = (params: Sent) => {
      calls.push(params)
      return Promise.resolve({ model: served, usage: { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: { web_search_requests: searches } } })
    }
    return { client: { beta: { messages: { parse: answer, create: answer } } } as unknown as ModelClient, calls }
  }
  const store = (spent: number) => {
    const kept: SpendRow[] = []
    const s: SpendStore = { spentSince: async () => spent + kept.reduce((t, r) => t + r.cost, 0), record: async (r) => void kept.push(r) }
    return { s, kept }
  }

  it('keeps what each call cost at list prices, its web searches included, with its job and the model that served it', async () => {
    const opus = inner()
    const { s, kept } = store(0)
    await meteredClient(opus.client, { job: 'news-scan', limit: 10, store: s }).beta.messages.parse({ model: 'claude-opus-5-5' } as never)
    expect(kept).toEqual([{ job: 'news-scan', model: 'claude-opus-5-5', usage: { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, searches: 0, cost: 4 }])
    const haiku = inner('claude-haiku-5-5', 2)
    await meteredClient(haiku.client, { job: 'news-lookup', limit: 10, store: s }).beta.messages.create({ model: 'claude-haiku-5-5', tools: [{ type: 'web_search_20260318' }] } as never)
    expect(kept[1]).toMatchObject({ job: 'news-lookup', searches: 2 })
    // A million tokens in above 100K: Haiku's dearer rate; and two searches at a cent each.
    expect(kept[1]!.cost).toBeCloseTo(0.5 + 0.02, 6)
    // A model whose prices are not known is priced as the scan's own.
    expect(callCost('claude-unknown-9', { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, 0)).toBe(4)
  })

  it('makes no call that would pass it, and the job stops as for a refused key: nothing is closed for it', async () => {
    const opus = inner()
    const { s } = store(3.15)
    const metered = meteredClient(opus.client, { job: 'news-scan', limit: 3.2, store: s })
    const err = await metered.beta.messages.parse({ model: 'claude-opus-5-5' } as never).then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(DailyLimitReached)
    expect(opus.calls).toHaveLength(0)
    const f = callFailure(err)
    expect(f).toMatchObject({ ok: false, retry: true, setup: true, limit: true })
    expect(isDailyLimit(f.error)).toBe(true)
    expect(f.error).toContain('$3.15 of the $3.20 daily limit')
    // A small model's call still fits.
    await meteredClient(inner('claude-haiku-5-5').client, { job: 'news-lookup', limit: 3.2, store: s }).beta.messages.parse({ model: 'claude-haiku-5-5' } as never)
  })

  it('is $3.20 a day, in UTC, unless MODEL_DAILY_LIMIT_USD says otherwise', () => {
    expect(DAILY_LIMIT_USD).toBe(3.2)
    expect(dailyLimitUsd({})).toBe(3.2)
    expect(dailyLimitUsd({ MODEL_DAILY_LIMIT_USD: '5' })).toBe(5)
    expect(dailyLimitUsd({ MODEL_DAILY_LIMIT_USD: 'lots' })).toBe(3.2)
    expect(dailyLimitUsd({ MODEL_DAILY_LIMIT_USD: '-1' })).toBe(3.2)
    expect(dayStart(new Date('2026-12-23T23:59:00-05:00')).toISOString()).toBe('2026-12-24T00:00:00.000Z')
  })
})

describe('a Google News item’s lookups', () => {
  const now = new Date('2026-12-23T10:10:00Z')

  it('come a day apart, four in all, the searches and the page found kept', () => {
    expect(lookupDue(null, now)).toBe(true)
    let l = nextLookup(null, now, { how: null, why: 'not in afro.com’s recent sitemaps', searches: 1 })
    expect(l).toEqual({ tries: 1, at: now.toISOString(), next: new Date(now.getTime() + LOOKUP_AGAIN_MS).toISOString(), how: null, why: 'not in afro.com’s recent sitemaps', searches: 1 })
    expect(lookupDue(l, now)).toBe(false)
    expect(lookupDue(l, new Date(now.getTime() + LOOKUP_AGAIN_MS))).toBe(true)
    l = nextLookup(l, now, { how: 'sitemap', via: 'https://news.google.com/rss/articles/CBMi', words: 120 })
    expect(l).toMatchObject({ tries: 2, how: 'sitemap', searches: 1, via: 'https://news.google.com/rss/articles/CBMi', words: 120 })
    for (let i = 2; i < MAX_LOOKUPS; i++) l = nextLookup(l, now, { how: null })
    expect(l).toMatchObject({ tries: MAX_LOOKUPS, next: null })
    expect(lookupDue(l, new Date(now.getTime() + 30 * LOOKUP_AGAIN_MS))).toBe(false)
  })

  it('end once an article is read in full: its page, whole, as the model found too', () => {
    const reading = (article: Partial<NonNullable<StoredAssessment['article']>> | null, complete?: boolean) => ({ ...(complete === undefined ? {} : { complete }), article }) as unknown as StoredAssessment
    expect(inFullReading(reading({ from_page: true }), URL_OF_PAGE)).toBe(true)
    expect(inFullReading(reading({ from_page: true }, false), URL_OF_PAGE)).toBe(false)
    expect(inFullReading(reading({ from_page: false }), URL_OF_PAGE)).toBe(false)
    // Readings kept before from_page was: a page's own title, not a Google News link's.
    expect(inFullReading(reading({ title: 'Mosque door smashed' }), URL_OF_PAGE)).toBe(true)
    expect(inFullReading(reading({ title: 'Mosque door smashed' }), 'https://news.google.com/rss/articles/CBMi')).toBe(false)
    expect(inFullReading(reading(null), URL_OF_PAGE)).toBe(false)
    // A Bluesky post is the whole of it (its page is never read: from_page is false), unless the model found it was not.
    const post = 'https://bsky.app/profile/cair.com/post/3lxyz'
    expect(inFullReading(reading({ from_page: false }), post)).toBe(true)
    expect(inFullReading(reading({ from_page: false }, false), post)).toBe(false)
  })
})
