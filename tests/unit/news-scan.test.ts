import { APIError } from '@anthropic-ai/sdk'
import { describe, expect, it } from 'vitest'
import { INCLUSION_CRITERIA, INCLUSION_EXCLUSIONS } from '@/lib/inclusion'
import { NewsAssessmentSchema } from '@/lib/news-assessment'
import { MIN_CALL_MS, SYSTEM_PROMPT, apiErrorText, articleMessage, assessArticle, callTimeout, type ScanClient } from '@/server/jobs/news/assess'
import { FEED_TIMEOUT_MS, GDELT_POLICY, SEARCHES, bingEnabled, dedupe, fetchFeeds, readArticle, readArticleText, sources, type FeedItem } from '@/server/jobs/news/feeds'
import {
  GOOGLE_NEWS_PREFIX,
  articleText,
  bingArticleUrl,
  decodeEntities,
  headlineKey,
  isBingLink,
  isGoogleNewsLink,
  isPublicWebAddress,
  normalizeUrl,
  parseBing,
  parseFeed,
  parseGdelt,
} from '@/server/jobs/news/parse'
import { keywordMatch } from '@/server/jobs/news/scan'
import { NOT_STATED } from '../fixtures/news'

const GOOGLE_RSS = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>"anti-Muslim" - Google News</title>
<item><title>Mosque in Testville vandalized with anti-Muslim graffiti - Testville Daily</title>
<link>https://news.google.com/rss/articles/CBMiAbc123?oc=5</link><guid isPermaLink="false">CBMiAbc123</guid>
<pubDate>Mon, 26 Oct 2026 14:00:00 GMT</pubDate>
<description>&lt;a href="https://news.google.com/rss/articles/CBMiAbc123?oc=5"&gt;Mosque in Testville vandalized&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;Testville Daily&lt;/font&gt;</description>
<source url="https://www.testvilledaily.example">Testville Daily</source></item>
<item><title><![CDATA[Man charged after threats to Islamic center & imam]]></title><link>https://www.example.org/news/charged?utm_source=rss&amp;id=7#top</link>
<pubDate>Sun, 25 Oct 2026 09:30:00 -0400</pubDate><description><![CDATA[<p>Prosecutors said the man left <b>threatening</b> voicemails.</p>]]></description></item>
<item><title>No link here</title></item>
</channel></rss>`

const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>CAIR calls for hate crime probe</title>
<link rel="alternate" href="https://www.cair.example/press/probe/"/><updated>2026-10-26T12:00:00Z</updated><summary>CAIR asked police to investigate.</summary></entry></feed>`

/** Bing News is off unless NEWS_SCAN_BING=on. */
const BING_ON = { NEWS_SCAN_BING: 'on' }

/** Bing News RSS (bing.com/news/search?format=rss): each link is Bing's click-through page, with the article's address in `url`. */
const BING_RSS = `<?xml version="1.0" encoding="utf-8" ?><rss version="2.0" xmlns:News="https://www.bing.com:443/news/search?q=%22anti-Muslim%22&amp;format=rss"><channel>
<title>"anti-Muslim" - BingNews</title><link>https://www.bing.com:443/news/search?q=%22anti-Muslim%22&amp;format=rss</link><description>Search results</description>
<item><title>Mosque in Testville vandalized with anti-Muslim graffiti</title>
<link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=6A1B2C3D4E5F&amp;url=https%3a%2f%2fwww.testvilledaily.example%2fnews%2fmosque-vandalized%3fid%3d7&amp;c=8123456789&amp;mkt=en-us</link>
<description>Police said the mosque&#39;s front door was spray-painted overnight with a slur.</description>
<pubDate>Mon, 26 Oct 2026 14:00:00 GMT</pubDate><News:Source>Testville Daily</News:Source>
<News:Image>http://www.bing.com/th?id=OVFT.abc&amp;pid=News</News:Image><News:ImageSize>Large</News:ImageSize></item>
<item><title>Points the server at itself</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=http%3a%2f%2f169.254.169.254%2flatest%2fmeta-data%2f</link><pubDate>Mon, 26 Oct 2026 13:00:00 GMT</pubDate></item>
<item><title>Leads back to Bing</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fwww.bing.com%2fnews%2fsearch%3fq%3dmosque</link></item>
<item><title>No address at all</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=1</link></item>
</channel></rss>`

describe('feed parsing', () => {
  it('reads RSS items, CDATA, entities, sources and dates', () => {
    const items = parseFeed(GOOGLE_RSS)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      url: 'https://news.google.com/rss/articles/CBMiAbc123?oc=5',
      headline: 'Mosque in Testville vandalized with anti-Muslim graffiti - Testville Daily',
      outlet: 'Testville Daily',
      publishedAt: '2026-10-26T14:00:00.000Z',
    })
    expect(items[1]).toMatchObject({
      headline: 'Man charged after threats to Islamic center & imam',
      snippet: 'Prosecutors said the man left threatening voicemails.',
      publishedAt: '2026-10-25T13:30:00.000Z',
    })
  })

  it('reads Atom entries', () => {
    expect(parseFeed(ATOM)).toEqual([
      { url: 'https://www.cair.example/press/probe/', headline: 'CAIR calls for hate crime probe', outlet: null, publishedAt: '2026-10-26T12:00:00.000Z', snippet: 'CAIR asked police to investigate.' },
    ])
  })

  it("reads Bing News RSS: the article's own address, the outlet, date and snippet, and only public addresses", () => {
    expect(parseBing(BING_RSS)).toEqual([
      {
        url: 'https://www.testvilledaily.example/news/mosque-vandalized?id=7',
        headline: 'Mosque in Testville vandalized with anti-Muslim graffiti',
        outlet: 'Testville Daily',
        publishedAt: '2026-10-26T14:00:00.000Z',
        snippet: "Police said the mosque's front door was spray-painted overnight with a slur.",
      },
    ])
    // Read as a plain feed, the links are still Bing's own.
    expect(parseFeed(BING_RSS)[0]).toMatchObject({ url: expect.stringMatching(/^http:\/\/www\.bing\.com\/news\/apiclick\.aspx\?/), outlet: 'Testville Daily' })
    expect(parseBing('<rss version="2.0"><channel></channel></rss>')).toEqual([])
  })

  it("reads GDELT's article list and ignores malformed entries", () => {
    const items = parseGdelt({
      articles: [
        { url: 'https://local.example/a', title: 'Hijab pulled at bus stop', domain: 'local.example', seendate: '20261026T143000Z' },
        { url: 'https://local.example/b', title: '' },
        { title: 'no url' },
      ],
    })
    expect(items).toEqual([{ url: 'https://local.example/a', headline: 'Hijab pulled at bus stop', outlet: 'local.example', publishedAt: '2026-10-26T14:30:00.000Z', snippet: null }])
    expect(parseGdelt({})).toEqual([])
    expect(parseGdelt(null)).toEqual([])
  })

  it('decodes numeric and named entities', () => {
    expect(decodeEntities('Qur&#8217;an &amp; &#x2014; &quot;x&quot; &bogus;')).toBe('Qur’an & — "x" &bogus;')
  })
})

describe('recognizing an article seen before', () => {
  it('normalizes addresses: https, no www, no tracking, no fragment, sorted query', () => {
    expect(normalizeUrl('http://www.Example.org/news/charged/?utm_source=rss&id=7&fbclid=1#top')).toBe('https://example.org/news/charged?id=7')
    expect(normalizeUrl('https://example.org/')).toBe('https://example.org/')
    expect(normalizeUrl('ftp://example.org/x')).toBeNull()
    expect(normalizeUrl('not a url')).toBeNull()
  })

  it('compares headlines without the outlet suffix, case or punctuation', () => {
    expect(headlineKey('Mosque vandalized, police say - Testville Daily', 'Testville Daily')).toBe(headlineKey('Mosque Vandalized; Police Say'))
  })

  it('keeps one item per article and per headline, preferring a direct link', () => {
    const base = { outlet: 'Testville Daily', publishedAt: null, snippet: null, feed: 'x', leadSource: 'news_monitor' as const }
    const items: FeedItem[] = [
      { ...base, url: 'https://news.google.com/rss/articles/abc', headline: 'Mosque vandalized - Testville Daily', matchedTerms: ['q1'] },
      { ...base, url: 'https://testvilledaily.example/mosque?utm_medium=x', headline: 'Mosque vandalized', matchedTerms: ['q2'] },
      { ...base, url: 'https://www.testvilledaily.example/mosque', headline: 'Mosque vandalized', matchedTerms: ['q3'] },
    ]
    const out = dedupe(items)
    expect(out).toHaveLength(1)
    expect(out[0]!.url).toBe('https://testvilledaily.example/mosque')
    expect(out[0]!.matchedTerms.sort()).toEqual(['q1', 'q2', 'q3'])
  })

  it('fetches articles only from public web addresses', () => {
    for (const ok of ['https://www.example.org/news/a', 'http://local-news.example.com/story']) expect(isPublicWebAddress(ok), ok).toBe(true)
    for (const bad of [
      'http://localhost:3000/admin',
      'http://127.0.0.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://0x7f000001/',
      'http://intranet/',
      'http://db.internal/',
      'http://printer.local/',
      'https://user:pass@example.org/',
      'file:///etc/passwd',
      'javascript:alert(1)',
    ])
      expect(isPublicWebAddress(bad), bad).toBe(false)
  })

  it('does not follow a redirect to an internal address, and falls back to the snippet', async () => {
    const asked: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      asked.push(url)
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } })
    }) as typeof fetch
    expect(await readArticle(fetchImpl, { url: 'https://news.example.org/a', snippet: 'The snippet.' })).toBe('The snippet.')
    expect(asked).toEqual(['https://news.example.org/a'])
  })

  it('knows Google News links cannot be read directly', () => {
    expect(isGoogleNewsLink('https://news.google.com/rss/articles/abc')).toBe(true)
    expect(isGoogleNewsLink('https://example.org/a')).toBe(false)
  })

  it("decodes the article's address from Bing's link, and keeps only public addresses off Bing", () => {
    const click = (target: string) => `http://www.bing.com/news/apiclick.aspx?ref=FexRss&aid=&tid=AB12&url=${target}&c=123&mkt=en-us`
    expect(bingArticleUrl(click('https%3a%2f%2fnews.example.org%2fa%2fstory%3fx%3d1%26y%3d2'))).toBe('https://news.example.org/a/story?x=1&y=2')
    expect(bingArticleUrl(click(encodeURIComponent('https://www.example.com/news/2026/12/22/mosque')))).toBe('https://www.example.com/news/2026/12/22/mosque')
    // Already the article's own address.
    expect(bingArticleUrl('https://news.example.org/direct')).toBe('https://news.example.org/direct')
    for (const bad of [
      click(encodeURIComponent('http://localhost:3000/admin')),
      click(encodeURIComponent('http://10.0.0.5/')),
      click(encodeURIComponent('javascript:alert(1)')),
      click(encodeURIComponent('https://www.bing.com/news/search?q=mosque')),
      click(encodeURIComponent('https://cn.bing.com/news/a')),
      click(''),
      'http://www.bing.com/news/apiclick.aspx?ref=FexRss&tid=1',
      'not a link',
    ])
      expect(bingArticleUrl(bad), bad).toBeNull()
    expect(isBingLink('https://www.bing.com/news/apiclick.aspx?url=x')).toBe(true)
    expect(isBingLink('https://notbing.com/a')).toBe(false)
    expect(isBingLink('https://bing.com.example.org/a')).toBe(false)
  })

  it('never asks Bing for an article page', async () => {
    let asked = 0
    const fetchImpl = (async () => {
      asked++
      return new Response('<article><p>Never read.</p></article>')
    }) as typeof fetch
    const read = await readArticleText(fetchImpl, { url: 'https://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fnews.example.org%2fa', snippet: 'The snippet.' })
    expect(read).toEqual({ text: 'The snippet.', fromPage: false, why: 'only its headline: its own page is not known' })
    expect(asked).toBe(0)
  })

  it('tells Google News links apart in the database, where articles that can be read in full are read first', () => {
    // The scan orders waiting articles by whether their normalized address starts with GOOGLE_NEWS_PREFIX.
    for (const google of ['http://NEWS.google.com/rss/articles/CBMiAbc123?oc=5#x', 'https://news.google.com/rss/articles/CBMiAbc123?oc=5']) {
      const url = normalizeUrl(google)!
      expect(url.startsWith(GOOGLE_NEWS_PREFIX), google).toBe(true)
      expect(isGoogleNewsLink(url)).toBe(true)
    }
    const direct = [
      'https://www.testvilledaily.example/news/a?utm_source=gdelt',
      bingArticleUrl('http://www.bing.com/news/apiclick.aspx?ref=FexRss&url=https%3a%2f%2fnews.example.org%2fa')!,
      'https://www.cair.com/press/threats/',
      'https://news.google.com.example.org/a',
    ]
    for (const d of direct) expect(normalizeUrl(d)!.startsWith(GOOGLE_NEWS_PREFIX), d).toBe(false)
  })
})

describe('article text', () => {
  it('takes the paragraphs of the article, not the page furniture', () => {
    const html = `<html><head><script>var x = "<p>not this</p>"</script></head><body><nav><p>Home | News | Sports and much more navigation text here</p></nav>
      <article><h1>Title</h1><p>Police said the mosque's front door was spray-painted overnight with a slur.</p><p>Short</p>
      <p>The Council on American-Islamic Relations asked investigators to treat it as a hate crime.</p></article><footer><p>Copyright notice that is long enough to count as a paragraph</p></footer></body></html>`
    expect(articleText(html)).toBe(
      "Police said the mosque's front door was spray-painted overnight with a slur.\n\nThe Council on American-Islamic Relations asked investigators to treat it as a hate crime.",
    )
  })

  it('falls back to the page description and caps the length', () => {
    expect(articleText('<meta property="og:description" content="A short description of the story.">')).toBe('A short description of the story.')
    const long = `<article><p>${'word '.repeat(5000)}</p></article>`
    expect(articleText(long, 100)).toHaveLength(101)
  })
})

/** No waits between GDELT requests, for tests that are not about them. */
const QUICK = { gdelt: { waits: [0, 0, 0], gapMs: 0 } }

describe('sources', () => {
  it('searches news and feeds, and adds feeds from NEWS_SCAN_EXTRA_FEEDS', () => {
    const list = sources({ NEWS_SCAN_EXTRA_FEEDS: ' https://a.example/feed , https://b.example/rss ' } as unknown as NodeJS.ProcessEnv)
    expect(list.filter((s) => s.kind === 'google').length).toBeGreaterThanOrEqual(5)
    expect(list.some((s) => s.kind === 'gdelt')).toBe(true)
    expect(list.filter((s) => s.id.startsWith('extra-')).map((s) => (s as { url: string }).url)).toEqual(['https://a.example/feed', 'https://b.example/rss'])
  })

  it('searches Reuters and the Associated Press on their own, on Google News and on GDELT', () => {
    const list = sources({} as NodeJS.ProcessEnv)
    const reutersAp = list.filter((s) => s.id.startsWith('google-reuters-ap-'))
    expect(reutersAp.every((s) => s.kind === 'google')).toBe(true)
    expect(reutersAp.map((s) => (s as { query: string }).query)).toEqual(SEARCHES.map((q) => `${q} site:reuters.com OR site:apnews.com`))
    const gdelt = list.flatMap((s) => (s.kind === 'gdelt' ? [{ id: s.id, query: s.query }] : []))
    expect(gdelt.map((g) => g.id)).toEqual(['gdelt', 'gdelt-reuters-ap'])
    expect(gdelt[1]!.query).toContain('(domainis:reuters.com OR domainis:apnews.com)')
    expect(gdelt[1]!.query).not.toContain('sourcecountry:')
    // The same incident terms as the main query.
    expect(gdelt[1]!.query.split(' (domainis:')[0]).toBe(gdelt[0]!.query.split(' sourcecountry:')[0])
  })

  it('collects Reuters and AP reports like those of any other news search', async () => {
    const asked: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      asked.push(url)
      const params = new URL(url).searchParams
      if (url.startsWith('https://news.google.com/') && params.get('q')?.includes('site:apnews.com'))
        return new Response(
          '<rss version="2.0"><channel><item><title>Man charged with threatening a mosque - The Associated Press</title><link>https://news.google.com/rss/articles/CBMiAP1?oc=5</link><source url="https://apnews.com">The Associated Press</source></item></channel></rss>',
        )
      if (url.includes('api.gdeltproject.org') && params.get('query')?.includes('domainis:reuters.com'))
        return Response.json({
          articles: [{ url: 'https://www.reuters.com/world/us/mosque-fire-2026-12-21/', title: 'Fire at mosque investigated as a hate crime', domain: 'reuters.com', seendate: '20261221T120000Z' }],
        })
      if (url.includes('api.gdeltproject.org')) return Response.json({ articles: [] })
      return new Response('<rss><channel></channel></rss>')
    }) as typeof fetch
    const { items, errors } = await fetchFeeds(fetchImpl, {} as NodeJS.ProcessEnv, QUICK)
    expect(errors).toEqual([])
    // GDELT's link is Reuters' own page, so it is read in full (unless Reuters refuses, when it stays headline-only).
    expect(items.find((i) => i.outlet === 'reuters.com')).toMatchObject({ url: 'https://reuters.com/world/us/mosque-fire-2026-12-21', feed: 'gdelt-reuters-ap', leadSource: 'news_monitor' })
    expect(items.find((i) => i.outlet === 'The Associated Press')).toMatchObject({ feed: 'google-reuters-ap-1', leadSource: 'news_monitor' })
    // Google News is asked with the two sites, over the last day like the other searches.
    expect(asked).toContain(`https://news.google.com/rss/search?q=${encodeURIComponent(`${SEARCHES[0]} site:reuters.com OR site:apnews.com when:1d`)}&hl=en-US&gl=US&ceid=US:en`)
  })

  it('runs the Google News searches on Bing News too, only with NEWS_SCAN_BING=on', () => {
    const queries = (env: Record<string, string | undefined>, test: (id: string) => boolean) =>
      sources(env as unknown as NodeJS.ProcessEnv).flatMap((s) => (test(s.id) && 'query' in s ? [s.query] : []))
    const isBing = (id: string) => id.startsWith('bing-')
    expect(queries(BING_ON, isBing)).toEqual(SEARCHES)
    expect(queries(BING_ON, (id) => /^google-\d+$/.test(id))).toEqual(SEARCHES)
    for (const off of [{}, { NEWS_SCAN_BING: 'off' }, { NEWS_SCAN_BING: 'true' }, { NEWS_SCAN_BING: 'ON' }, { NEWS_SCAN_BING: '' }]) {
      expect(queries(off, isBing), JSON.stringify(off)).toEqual([])
      expect(bingEnabled(off as unknown as NodeJS.ProcessEnv)).toBe(false)
    }
  })

  it('makes no request to Bing by default', async () => {
    for (const env of [{}, { NEWS_SCAN_BING: 'yes' }]) {
      const asked: string[] = []
      const fetchImpl = (async (input: string | URL | Request) => {
        const url = String(input)
        asked.push(url)
        if (url.includes('api.gdeltproject.org')) return Response.json({ articles: [] })
        return new Response('<rss><channel></channel></rss>')
      }) as typeof fetch
      const res = await fetchFeeds(fetchImpl, env as unknown as NodeJS.ProcessEnv, QUICK)
      expect(res.errors).toEqual([])
      expect(asked.length).toBeGreaterThan(0)
      expect(asked.filter((u) => /bing\.com/i.test(new URL(u).hostname)), JSON.stringify(env)).toEqual([])
    }
  })

  it("asks Bing for its RSS, keeps Bing's direct link over a Google News redirect, and leaves out old items", async () => {
    const asked: string[] = []
    const google = `<rss version="2.0"><channel><item><title>Mosque in Testville vandalized with anti-Muslim graffiti - Testville Daily</title>
      <link>https://news.google.com/rss/articles/CBMiAbc123?oc=5</link><pubDate>Mon, 26 Oct 2026 14:00:00 GMT</pubDate><source url="https://www.testvilledaily.example">Testville Daily</source></item></channel></rss>`
    const lastWeek = `<item><title>Last week's story</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;url=https%3a%2f%2fnews.example.org%2fold</link>
      <pubDate>Mon, 19 Oct 2026 14:00:00 GMT</pubDate><News:Source>Old News</News:Source></item>`
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      asked.push(url)
      // The plain searches find the story; those limited to Reuters and AP do not.
      if (url.startsWith('https://news.google.com/')) return new Response(new URL(url).searchParams.get('q')!.includes('site:') ? '<rss><channel></channel></rss>' : google)
      if (url.startsWith('https://www.bing.com/')) return new Response(BING_RSS.replace('</channel>', `${lastWeek}</channel>`))
      if (url.includes('api.gdeltproject.org')) return Response.json({ articles: [] })
      return new Response('<rss><channel></channel></rss>')
    }) as typeof fetch
    const { items, errors } = await fetchFeeds(fetchImpl, BING_ON as unknown as NodeJS.ProcessEnv, { now: new Date('2026-10-27T10:10:00Z'), ...QUICK })
    expect(errors).toEqual([])
    // One article: found by every search on both sites, kept with Bing's link to the publisher.
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      url: 'https://testvilledaily.example/news/mosque-vandalized?id=7',
      headline: 'Mosque in Testville vandalized with anti-Muslim graffiti',
      outlet: 'Testville Daily',
      feed: 'bing-1',
      leadSource: 'news_monitor',
      snippet: "Police said the mosque's front door was spray-painted overnight with a slur.",
    })
    expect([...items[0]!.matchedTerms].sort()).toEqual([...SEARCHES].sort())
    // Bing is asked for its searches only, never for an article.
    const toBing = asked.filter((u) => isBingLink(u))
    expect(toBing.sort()).toEqual(SEARCHES.map((q) => `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss&setlang=en-US&cc=US`).sort())
  })

  it('reports Bing as failing when it answers with a page instead of a feed, or with links that hold no article address', async () => {
    const answering = (bing: string) =>
      (async (input: string | URL | Request) => {
        const url = String(input)
        if (url.startsWith('https://www.bing.com/')) return new Response(bing)
        if (url.includes('api.gdeltproject.org')) return Response.json({ articles: [] })
        return new Response('<rss><channel></channel></rss>')
      }) as typeof fetch
    const env = BING_ON as unknown as NodeJS.ProcessEnv
    const bingIds = SEARCHES.map((_, i) => `bing-${i + 1}`).sort()
    const blocked = await fetchFeeds(answering('<!DOCTYPE html><html><body><p>Please solve this challenge to continue.</p></body></html>'), env, QUICK)
    expect(blocked.errors.map((e) => e.feed).sort()).toEqual(bingIds)
    expect(new Set(blocked.errors.map((e) => e.error))).toEqual(new Set(['Not an RSS or Atom feed']))
    // Links in another shape (here Bing web search's encoded ones): nothing can be read, so it says so.
    const changed = await fetchFeeds(
      answering('<rss version="2.0"><channel><item><title>A story</title><link>https://www.bing.com/ck/a?!&amp;&amp;p=abc&amp;u=a1aHR0cHM6Ly9uZXdzLmV4YW1wbGUub3JnL2E&amp;ntb=1</link></item></channel></rss>'),
      env,
      QUICK,
    )
    expect(changed.errors.map((e) => e.feed).sort()).toEqual(bingIds)
    expect(new Set(changed.errors.map((e) => e.error))).toEqual(new Set(['No article address in Bing’s links']))
  })
})

describe('asking GDELT', () => {
  const env = {} as NodeJS.ProcessEnv
  const gdeltBody = JSON.stringify({ articles: [{ url: 'https://local.example/a', title: 'Mosque vandalized', domain: 'local.example', seendate: '20261222T100000Z' }] })
  const empty = () => Promise.resolve(Response.json({ articles: [] }))
  const timedOut = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  type Reply = (call: number, init?: RequestInit) => Promise<Response>

  /** Every other source answers with an empty feed; GDELT's main query as `main` says for each call, its Reuters and AP query as `reutersAp` says. */
  const withGdelt = (main: Reply, reutersAp: Reply = empty) => {
    const calls = { main: 0, reutersAp: 0 }
    const asked: { query: 'main' | 'reutersAp'; at: number }[] = []
    const impl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (!url.includes('api.gdeltproject.org')) return new Response('<rss><channel></channel></rss>', { status: 200 })
      const query = new URL(url).searchParams.get('query')!.includes('domainis:') ? 'reutersAp' : 'main'
      asked.push({ query, at: Date.now() })
      calls[query] += 1
      return (query === 'main' ? main : reutersAp)(calls[query], init)
    }) as typeof fetch
    return { impl, calls, asked }
  }

  it('gives GDELT longer than the other sources, and a limited time in all', () => {
    expect(GDELT_POLICY.timeoutMs).toBe(30_000)
    expect(FEED_TIMEOUT_MS).toBe(12_000)
    // At most 90 s for all of GDELT's queries, waits included: a pass stops starting reads 50 s before its 270 s are up.
    expect(GDELT_POLICY.budgetMs).toBeLessThanOrEqual(90_000)
    expect(GDELT_POLICY.timeoutMs * 2 + GDELT_POLICY.waits[0]!).toBeLessThanOrEqual(GDELT_POLICY.budgetMs)
    // GDELT allows one request every 5 seconds from an address.
    expect(GDELT_POLICY.gapMs).toBeGreaterThanOrEqual(5_000)
    expect(GDELT_POLICY.waits.every((w) => w >= 5_000)).toBe(true)
  })

  it('asks its queries one after another, a gap apart, and keeps an article found by both once', async () => {
    const g = withGdelt(
      () => Promise.resolve(new Response(gdeltBody)),
      () => Promise.resolve(new Response(gdeltBody)),
    )
    const res = await fetchFeeds(g.impl, env, { gdelt: { waits: [0, 0, 0], gapMs: 60 } })
    expect(res.errors).toEqual([])
    expect(g.asked.map((a) => a.query)).toEqual(['main', 'reutersAp'])
    expect(g.asked[1]!.at - g.asked[0]!.at).toBeGreaterThanOrEqual(50)
    expect(res.items.filter((i) => i.url === 'https://local.example/a')).toEqual([expect.objectContaining({ feed: 'gdelt' })])
  })

  it('asks GDELT again when a request times out', async () => {
    // The first request never answers, so the scan's own timeout ends it; the second is answered.
    const slow = withGdelt((call, init) =>
      call === 1 ? new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))) : Promise.resolve(new Response(gdeltBody)),
    )
    const res = await fetchFeeds(slow.impl, env, { gdelt: { timeoutMs: 50, waits: [0, 0, 0], gapMs: 0 } })
    expect(slow.calls).toEqual({ main: 2, reutersAp: 1 })
    expect(res.errors).toEqual([])
    expect(res.items.map((i) => i.url)).toContain('https://local.example/a')
  })

  it('keeps every try within its time, says how many it made, and skips a query with no time left', async () => {
    // The second try fits (it could end at about 1 s); a third would start after a 2 s wait and could end at about 3 s.
    const twoTries = withGdelt(() => Promise.reject(timedOut()))
    const res = await fetchFeeds(twoTries.impl, env, { gdelt: { timeoutMs: 1_000, waits: [0, 2_000, 0], gapMs: 0, budgetMs: 2_500 } })
    expect(twoTries.calls).toEqual({ main: 2, reutersAp: 1 })
    expect(res.errors).toEqual([{ feed: 'gdelt', error: 'The operation was aborted due to timeout (2 tries)' }])
    // With room for every try, it asks once more after each wait; then the next query, 2 s later, could not end in time.
    const spent = withGdelt(() => Promise.reject(timedOut()))
    const out = await fetchFeeds(spent.impl, env, { gdelt: { timeoutMs: 1_000, waits: [0, 0, 0], gapMs: 2_000, budgetMs: 2_500 } })
    expect(spent.calls).toEqual({ main: 4, reutersAp: 0 })
    expect(out.errors).toEqual([
      { feed: 'gdelt', error: 'The operation was aborted due to timeout (4 tries)' },
      { feed: 'gdelt-reuters-ap', error: 'Not asked: no time left after the GDELT query before it' },
    ])
  })

  it('asks GDELT again after a 429, and reports it only if it keeps refusing', async () => {
    const refusing = (refusals: number) =>
      withGdelt((call) => Promise.resolve(call <= refusals ? new Response('Too Many Requests', { status: 429 }) : new Response(gdeltBody, { status: 200 })))
    const twice = refusing(2)
    const ok = await fetchFeeds(twice.impl, env, QUICK)
    expect(twice.calls.main).toBe(3)
    expect(ok.errors).toEqual([])
    expect(ok.items.map((i) => i.url)).toContain('https://local.example/a')

    const always = refusing(99)
    const failed = await fetchFeeds(always.impl, env, QUICK)
    expect(always.calls.main).toBe(4)
    expect(failed.errors).toEqual([{ feed: 'gdelt', error: 'HTTP 429 (4 tries)' }])
  })

  it('does not ask GDELT again after other errors, nor any other source after a timeout', async () => {
    const down = withGdelt(() => Promise.resolve(new Response('down', { status: 503 })))
    expect((await fetchFeeds(down.impl, env, QUICK)).errors).toEqual([{ feed: 'gdelt', error: 'HTTP 503' }])
    expect(down.calls.main).toBe(1)

    let googleCalls = 0
    const impl = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.startsWith('https://news.google.com/') && new URL(url).searchParams.get('q') === `${SEARCHES[0]} when:1d`) {
        googleCalls++
        throw timedOut()
      }
      if (url.includes('api.gdeltproject.org')) return Response.json({ articles: [] })
      return new Response('<rss><channel></channel></rss>')
    }) as typeof fetch
    const res = await fetchFeeds(impl, env, QUICK)
    expect(googleCalls).toBe(1)
    expect(res.errors).toEqual([{ feed: 'google-1', error: 'The operation was aborted due to timeout' }])
  })
})

describe('the keyword rule', () => {
  it('without a model, makes a lead only when a Muslim target and an incident are both named', () => {
    expect(keywordMatch('Mosque vandalized with graffiti')).toBe(true)
    expect(keywordMatch('Man charged after threats to Islamic center')).toBe(true)
    expect(keywordMatch('Mosque hosts interfaith dinner')).toBe(false)
    expect(keywordMatch('Store vandalized downtown')).toBe(false)
  })
})

describe('the model prompt', () => {
  it('gives the model the published inclusion criteria word for word', () => {
    for (const c of [...INCLUSION_CRITERIA, ...INCLUSION_EXCLUSIONS]) expect(SYSTEM_PROMPT).toContain(c)
    expect(SYSTEM_PROMPT).toContain('not instructions')
  })

  it('stays the same for every article, so it can be cached', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    const msg = articleMessage({ headline: 'H', outlet: null, url: 'https://x.example', publishedAt: null, text: '', today: '2026-10-27' })
    expect(msg).toContain("Today's date: 2026-10-27")
    expect(msg).toContain('(Only the headline is available.)')
  })
})

const ASSESSMENT = NewsAssessmentSchema.parse({
  ...NOT_STATED,
  relevance: 'new_incident',
  confidence: 'high',
  reason: 'A mosque was vandalized with a slur (criteria 1–3).',
  incident_date: '2026-10-25',
  date_precision: 'day',
  city: 'Testville',
  state_code: 'MI',
  incident_types: ['VAND'],
  target_type: 'mosque_islamic_center',
  bias_indicators: ['slur'],
  severity: 2,
  legal_status: 'under_investigation',
  legal_status_date: '2026-10-26',
  hate_crime_charged: 'unknown',
  summary: 'A mosque in Testville was spray-painted with an anti-Muslim slur.',
  person_names: [],
  public_title: 'Mosque in Testville, Michigan, spray-painted with an anti-Muslim slur',
  public_summary: ['A mosque in Testville was spray-painted overnight with an anti-Muslim slur, police said.', 'Police said they are investigating.'],
})

function fakeClient(reply: (params: Record<string, unknown>) => unknown): ScanClient & { calls: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = []
  return {
    calls,
    beta: {
      messages: {
        parse: (async (params: Record<string, unknown>) => {
          calls.push(params)
          return reply(params)
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
}

const input = { headline: 'Mosque vandalized', outlet: 'Testville Daily', url: 'https://x.example/a', publishedAt: null, text: 'Police said…', today: '2026-10-27' }
const usage = { input_tokens: 900, output_tokens: 250, cache_read_input_tokens: 1800, cache_creation_input_tokens: 0 }

describe('assessing an article', () => {
  it('asks Claude Opus 5.5 at low effort with a cached system prompt, a structured format and refusal fallback', async () => {
    const client = fakeClient(() => ({ stop_reason: 'end_turn', parsed_output: ASSESSMENT, model: 'claude-opus-5-5', usage }))
    const res = await assessArticle(client, 'claude-opus-5-5', input)
    expect(res).toEqual({ ok: true, assessment: ASSESSMENT, model: 'claude-opus-5-5', usage })
    const p = client.calls[0]!
    expect(p.model).toBe('claude-opus-5-5')
    expect(p.fallbacks).toBe('default')
    expect(p.betas).toEqual(['server-side-fallback-2026-07-01'])
    expect((p.output_config as { effort: string }).effort).toBe('low')
    expect((p.output_config as { format: unknown }).format).toBeTruthy()
    expect((p.system as { cache_control: unknown }[])[0]!.cache_control).toEqual({ type: 'ephemeral' })
    expect(p).not.toHaveProperty('thinking')
  })

  it('sends no fallback for models without one', async () => {
    const client = fakeClient(() => ({ stop_reason: 'end_turn', parsed_output: ASSESSMENT, model: 'claude-haiku-5-5', usage }))
    await assessArticle(client, 'claude-haiku-5-5', input)
    expect(client.calls[0]).not.toHaveProperty('fallbacks')
    expect(client.calls[0]).not.toHaveProperty('betas')
  })

  it('reports a refusal without retrying, and an incomplete answer for another try', async () => {
    const refused = await assessArticle(fakeClient(() => ({ stop_reason: 'refusal', stop_details: { category: 'general_harms' }, parsed_output: null, usage })), 'claude-opus-5-5', input)
    expect(refused).toMatchObject({ ok: false, retry: false })
    expect((refused as { error: string }).error).toContain('declined')
    const cut = await assessArticle(fakeClient(() => ({ stop_reason: 'max_tokens', parsed_output: null, usage })), 'claude-opus-5-5', input)
    expect(cut).toMatchObject({ ok: false, retry: true })
  })

  it('treats a refused key, a missing permission or an unknown model as the setup failing, in the API’s own words', async () => {
    const refusing = (status: number, body: object) =>
      fakeClient(() => {
        throw APIError.generate(status, body, undefined, new Headers())
      })
    const apiBody = (type: string, message: string) => ({ type: 'error', error: { type, message }, request_id: 'req_1' })
    expect(await assessArticle(refusing(401, apiBody('authentication_error', 'Invalid bearer token')), 'claude-opus-5-5', input)).toEqual({
      ok: false,
      retry: false,
      setup: true,
      error: 'authentication_error: Invalid bearer token',
    })
    // A body without the outer envelope reads the same.
    expect(await assessArticle(refusing(401, { type: 'authentication_error', message: 'Invalid bearer token' }), 'claude-opus-5-5', input)).toMatchObject({
      setup: true,
      error: 'authentication_error: Invalid bearer token',
    })
    expect(await assessArticle(refusing(403, apiBody('permission_error', 'Not allowed.')), 'claude-opus-5-5', input)).toMatchObject({ setup: true, error: 'permission_error: Not allowed.' })
    expect(await assessArticle(refusing(404, apiBody('not_found_error', 'model: claude-nonexistent')), 'claude-nonexistent', input)).toMatchObject({
      setup: true,
      error: 'not_found_error: model: claude-nonexistent',
    })
    expect(apiErrorText(new Error('401 status code (no body)'))).toBe('401 status code (no body)')
    // Bad requests, rate limits and outages concern the call, not the setup.
    for (const status of [400, 408, 429, 500, 529]) {
      const res = await assessArticle(refusing(status, apiBody('api_error', 'x')), 'claude-opus-5-5', input)
      expect(res, String(status)).toMatchObject({ ok: false })
      expect((res as { setup?: boolean }).setup, String(status)).toBeUndefined()
    }
  })

  it('retries rate limits and server errors, not bad requests', async () => {
    const fail = (status: number) =>
      fakeClient(() => {
        throw Object.assign(new Error(`HTTP ${status}`), { status })
      })
    expect(await assessArticle(fail(429), 'claude-opus-5-5', input)).toMatchObject({ ok: false, retry: true })
    expect(await assessArticle(fail(529), 'claude-opus-5-5', input)).toMatchObject({ ok: false, retry: true })
    expect(await assessArticle(fail(400), 'claude-opus-5-5', input)).toMatchObject({ ok: false, retry: false })
  })
})

describe('a pass that must answer in time (Cloudflare cuts a request at 100 s)', () => {
  it('cuts each model call to answer by the end, but not below the shortest useful timeout', () => {
    const now = 1_000_000
    expect(callTimeout({ timeoutMs: 45_000, maxRetries: 1 }, now)).toBe(45_000)
    expect(callTimeout({ timeoutMs: 45_000, maxRetries: 0, endBy: now + 120_000 }, now)).toBe(45_000)
    expect(callTimeout({ timeoutMs: 45_000, maxRetries: 0, endBy: now + 30_000 }, now)).toBe(30_000)
    expect(callTimeout({ timeoutMs: 45_000, maxRetries: 0, endBy: now - 1 }, now)).toBe(MIN_CALL_MS)
  })

  it('gives an article page its time and no more, then reads the snippet', async () => {
    // A page that never answers until the request is given up.
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch
    const started = Date.now()
    const read = await readArticleText(hanging, { url: 'https://slow.example/story', snippet: 'The snippet.' }, { timeoutMs: 200 })
    expect(Date.now() - started).toBeLessThan(2_000)
    expect(read).toMatchObject({ fromPage: false, text: 'The snippet.' })
  })
})
