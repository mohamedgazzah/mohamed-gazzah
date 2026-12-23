/**
 * A Google News item's own article (DECISIONS.md, item 106): found in its
 * outlet's sitemaps, else with a web search; how closely a title matches;
 * whether an address is the outlet Google News named; the lookup itself
 * against a stand-in publisher and model; and the known incidents a reading
 * is given. The fixture is modelled on the AFRO News report of the
 * Congressional Black Caucus honoring the two men killed protecting
 * worshippers at a Milwaukee mosque, which the scan once read from its Google
 * News headline alone.
 */
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { SYSTEM_PROMPT, articleMessage, assessArticle, knownIncidentsBlocks, knownLine, type KnownIncidentLine, type ScanClient } from '@/server/jobs/news/assess'
import { TITLE_MATCH, findPublisherArticle, outletMatches, publisherHeadline, titleCloseness } from '@/server/jobs/news/resolve'
import { hostSitemaps, sitemapCache, slugWords } from '@/server/jobs/news/sitemap'
import { meteredClient, type SpendStore } from '@/server/jobs/news/spend'
import type { SearchClient } from '@/server/jobs/news/websearch'

const GOOGLE_HEADLINE = 'Congressional Black Caucus honors two Black men killed while protecting muslim worshippers - AFRO News'
const HEADLINE = 'Congressional Black Caucus honors two Black men killed while protecting muslim worshippers'
// As the scan keeps addresses (normalizeUrl): no trailing slash, no tracking parameters.
const AFRO_URL = 'https://afro.com/congressional-black-caucus-honors-two-black-men-killed-while-protecting-muslim-worshippers'
const PAGE = `<html><head><title>${HEADLINE} | AFRO American Newspapers</title><meta property="og:site_name" content="AFRO American Newspapers"><meta property="og:title" content="${HEADLINE}"></head><body><article>
<p>The Congressional Black Caucus honored two Black men who were killed while protecting worshippers during the attack on the Islamic Society of Milwaukee.</p>
<p>Members of the caucus said the men stood between the gunman and the people at prayer. Police in Milwaukee are investigating the shooting as an act of terrorism.</p>
</article></body></html>`

const NOW = new Date('2026-12-22T10:10:00Z')
const PUBLISHED = new Date('2026-12-21T14:00:00Z')

const urlset = (entries: { loc: string; title?: string }[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">${entries
    .map((e) => `<url><loc>${e.loc}</loc>${e.title ? `<news:news><news:title><![CDATA[${e.title}]]></news:title></news:news>` : ''}</url>`)
    .join('')}</urlset>`

/** A stand-in web: each address's answer, by address; any other is not found. Every address asked is kept. */
function web(files: Record<string, string | Uint8Array>) {
  const asked: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    asked.push(url)
    const body = files[url]
    return body === undefined ? new Response('not found', { status: 404 }) : new Response(typeof body === 'string' ? body : new Uint8Array(body), { headers: { 'content-type': typeof body === 'string' && body.startsWith('<html') ? 'text/html' : 'application/xml' } })
  }) as typeof fetch
  return { fetchImpl, asked }
}

/** AFRO's website: its robots.txt names its news sitemap, which lists `entries`; its article's page. */
const afro = (entries: { loc: string; title?: string }[], more: Record<string, string> = {}) =>
  web({ 'https://afro.com/robots.txt': 'User-agent: *\nDisallow: /wp-admin/\nSitemap: https://afro.com/news-sitemap.xml\n', 'https://afro.com/news-sitemap.xml': urlset(entries), [AFRO_URL]: PAGE, ...more })

/** A stand-in for the model with web search, answering with the results given. */
function searcher(found: { url: string; title: string }[]) {
  const sent: Record<string, unknown>[] = []
  const client = {
    beta: {
      messages: {
        create: async (params: Record<string, unknown>) => {
          sent.push(params)
          return {
            model: params.model,
            stop_reason: 'end_turn',
            content: [
              { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: `"${HEADLINE}" AFRO News` } },
              { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: found.map((r) => ({ type: 'web_search_result', url: r.url, title: r.title, page_age: null, encrypted_content: 'x' })) },
              { type: 'text', text: found[0]?.url ?? 'NONE' },
            ],
            usage: { input_tokens: 9_000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: { web_search_requests: 1 } },
          }
        },
      },
    },
  } as unknown as SearchClient
  return { client, sent }
}

const item = { headline: GOOGLE_HEADLINE, outlet: 'AFRO News', site: 'afro.com', publishedAt: PUBLISHED, snippet: null }
const limits = { timeoutMs: 5_000, maxRetries: 0 }
const options = (over: Partial<Parameters<typeof findPublisherArticle>[2]> = {}) => ({ now: NOW, until: Date.now() + 60_000, pageTimeoutMs: 5_000, sitemaps: sitemapCache(), search: null, ...over })

describe('the headline looked up', () => {
  it('is the publisher’s, without the outlet Google News adds', () => {
    expect(publisherHeadline(GOOGLE_HEADLINE, 'AFRO News')).toBe(HEADLINE)
  })

  it('is in an address’s longest part, its words apart', () => {
    expect(slugWords(`${AFRO_URL}.html`)).toBe(HEADLINE.toLowerCase())
    expect(slugWords('https://example.com/news/2026/12/21/mosque-guards-honored_by-caucus/')).toBe('mosque guards honored by caucus')
  })
})

describe('a title that matches', () => {
  it('is the same words, with or without the site’s name at the end', () => {
    expect(titleCloseness(HEADLINE, HEADLINE)).toBe(1)
    expect(titleCloseness(HEADLINE, `${HEADLINE} | AFRO American Newspapers`)).toBeGreaterThanOrEqual(TITLE_MATCH)
    expect(titleCloseness(HEADLINE, HEADLINE.toUpperCase())).toBe(1)
  })

  it('is not another story about the same incident', () => {
    expect(titleCloseness(HEADLINE, 'Two men killed protecting worshippers at Milwaukee mosque, police say')).toBeLessThan(TITLE_MATCH)
  })
})

describe('the outlet Google News named', () => {
  it('is at its own domain, or names itself so on its page', () => {
    expect(outletMatches('AFRO News', { url: AFRO_URL })).toBe(true)
    expect(outletMatches('WISN', { url: 'https://www.wisn.com/article/milwaukee-mosque-shooting/1' })).toBe(true)
    expect(outletMatches('Wisconsin Public Radio', { url: 'https://www.wpr.org/news/milwaukee-mosque' })).toBe(true)
    // The Journal Sentinel's domain does not say its name; its page does.
    expect(outletMatches('Milwaukee Journal Sentinel', { url: 'https://www.jsonline.com/story/news/2026/12/19/' })).toBe(false)
    expect(outletMatches('Milwaukee Journal Sentinel', { siteName: 'Milwaukee Journal Sentinel' })).toBe(true)
    expect(outletMatches('AFRO News', { url: 'https://www.wral.com/story/cbc-honors/' })).toBe(false)
  })

  it('is a news agency only at its own domain, not at a paper that carries its story', () => {
    expect(outletMatches('The Associated Press', { url: 'https://apnews.com/article/milwaukee-mosque' })).toBe(true)
    expect(outletMatches('Associated Press', { url: 'https://www.wral.com/story/ap-milwaukee-mosque/' })).toBe(false)
  })
})

describe('the lookup', () => {
  it('finds the article in its outlet’s news sitemap by its headline, reads it in full, and searches nothing', async () => {
    const { fetchImpl, asked } = afro([
      { loc: 'https://afro.com/vigil-held-for-milwaukee-mosque-guards/', title: 'Vigil held for Milwaukee mosque guards' },
      // On the site's own domain, with tracking: kept as the scan keeps addresses.
      { loc: `https://www.afro.com/congressional-black-caucus-honors-two-black-men-killed-while-protecting-muslim-worshippers/?utm_source=sitemap`, title: HEADLINE },
      // Another website's address in the sitemap is never taken.
      { loc: 'https://www.wral.com/story/cbc-honors-two-men/', title: HEADLINE },
    ])
    const { client, sent } = searcher([])
    const sitemaps = sitemapCache()
    const res = await findPublisherArticle(fetchImpl, item, options({ sitemaps, search: { client, model: 'claude-haiku-5-5', limits } }))
    expect(res).toMatchObject({ found: true, url: AFRO_URL, how: 'sitemap', searches: 0 })
    if (!res.found) throw new Error('not found')
    expect(res.read.fromPage).toBe(true)
    expect(res.read.text).toContain('Islamic Society of Milwaukee')
    expect(sent).toHaveLength(0)
    expect(asked).toEqual(['https://afro.com/robots.txt', 'https://afro.com/news-sitemap.xml', AFRO_URL])
    // A pass reads a website's sitemaps once, however many of its articles it looks up.
    await findPublisherArticle(fetchImpl, { ...item, headline: 'Vigil held for Milwaukee mosque guards - AFRO News' }, options({ sitemaps }))
    expect(asked.filter((u) => u.endsWith('.xml') || u.endsWith('robots.txt'))).toHaveLength(2)
    expect(asked.some((u) => u.includes('google.'))).toBe(false)
  })

  it('takes an entry without a headline by the words of its address, once its page’s own headline matches too', async () => {
    const { fetchImpl } = afro([{ loc: `${AFRO_URL}/` }])
    expect(await findPublisherArticle(fetchImpl, item, options())).toMatchObject({ found: true, url: AFRO_URL, how: 'sitemap' })
    // An address of nearly the same words, whose page is another article: not taken.
    const other = `${AFRO_URL}-video`
    const look = afro([{ loc: other }], { [other]: PAGE.replace(/content="Congressional[^"]*"/, 'content="Watch: caucus ceremony"') })
    expect(await findPublisherArticle(look.fetchImpl, item, options())).toMatchObject({ found: false, why: expect.stringContaining('another article') })
  })

  it('searches the web once when the sitemaps do not have it, and takes only the outlet’s own page', async () => {
    const { fetchImpl } = afro([{ loc: 'https://afro.com/vigil-held-for-milwaukee-mosque-guards', title: 'Vigil held for Milwaukee mosque guards' }])
    const { client, sent } = searcher([
      // Another outlet's story with the same headline comes first: only AFRO's own address is taken.
      { url: 'https://www.wral.com/story/cbc-honors-two-men/', title: HEADLINE },
      { url: `${AFRO_URL}?utm_source=search`, title: `${HEADLINE} | AFRO American Newspapers` },
    ])
    const res = await findPublisherArticle(fetchImpl, item, options({ search: { client, model: 'claude-haiku-5-5', limits } }))
    expect(res).toMatchObject({ found: true, url: AFRO_URL, how: 'search', searches: 1 })
    // The whole web is searched, the outlet named, and nothing else.
    expect(sent[0]!.messages).toEqual([{ role: 'user', content: `Headline: ${HEADLINE}\nOutlet: AFRO News\nPublished: 2026-12-21` }])
    expect((sent[0]!.tools as Record<string, unknown>[])[0]).not.toHaveProperty('allowed_domains')
    const elsewhere = searcher([{ url: 'https://www.wral.com/story/cbc-honors-two-men/', title: HEADLINE }])
    const wral = afro([], { 'https://www.wral.com/story/cbc-honors-two-men': PAGE.replace(/AFRO American Newspapers/g, 'WRAL') })
    expect(await findPublisherArticle(wral.fetchImpl, item, options({ search: { client: elsewhere.client, model: 'claude-haiku-5-5', limits } }))).toMatchObject({
      found: false,
      searches: 1,
      why: expect.stringContaining('another outlet (wral.com)'),
    })
  })

  it('without a search, says where it looked; without an outlet to check against, asks nothing', async () => {
    const { fetchImpl, asked } = afro([])
    expect(await findPublisherArticle(fetchImpl, item, options())).toEqual({ found: false, why: 'no recent articles in afro.com’s sitemaps', searches: 0 })
    expect(await findPublisherArticle(fetchImpl, { ...item, site: null }, options())).toEqual({ found: false, why: 'Google News named no website for the outlet', searches: 0 })
    const before = asked.length
    expect(await findPublisherArticle(fetchImpl, { ...item, outlet: null }, options())).toMatchObject({ found: false, searches: 0 })
    expect(asked).toHaveLength(before)
  })

  it('stops for the day’s limit on model spending: the search is not made, and the article waits', async () => {
    const { fetchImpl } = afro([])
    const { client, sent } = searcher([{ url: AFRO_URL, title: HEADLINE }])
    const spent: SpendStore = { spentSince: async () => 3.19, record: async () => undefined }
    const metered = meteredClient(client as never, { job: 'test', limit: 3.2, store: spent }) as unknown as SearchClient
    const res = await findPublisherArticle(fetchImpl, item, options({ search: { client: metered, model: 'claude-haiku-5-5', limits } }))
    expect(res).toMatchObject({ found: false, searches: 0, setup: expect.stringMatching(/^daily_limit: /) })
    expect(sent).toHaveLength(0)
  })
})

describe('a website’s sitemaps', () => {
  it('are those its robots.txt names, else the usual addresses; of an index, the news and recent ones; gzipped or not', async () => {
    const index = `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <sitemap><loc>https://example.com/sitemaps/2019-01.xml</loc><lastmod>2019-02-01</lastmod></sitemap>
      <sitemap><loc>https://example.com/sitemaps/news.xml.gz</loc></sitemap>
      <sitemap><loc>https://example.com/sitemaps/2026-12.xml</loc></sitemap>
    </sitemapindex>`
    const { fetchImpl, asked } = web({
      'https://example.com/sitemap.xml': index,
      'https://example.com/sitemaps/news.xml.gz': gzipSync(Buffer.from(urlset([{ loc: 'https://example.com/a', title: 'A' }]))),
      'https://example.com/sitemaps/2026-12.xml': urlset([{ loc: 'https://example.com/b' }, { loc: 'https://cdn.other.net/c' }]),
    })
    const maps = await hostSitemaps(fetchImpl, 'example.com', { now: NOW, until: Date.now() + 30_000 })
    expect(maps.entries).toEqual([
      { loc: 'https://example.com/a', title: 'A' },
      { loc: 'https://example.com/b', title: null },
    ])
    // No robots.txt: the usual addresses, then the index's news sitemap and this month's, never the old one.
    expect(asked).toContain('https://example.com/robots.txt')
    expect(asked).not.toContain('https://example.com/sitemaps/2019-01.xml')
    expect(asked.indexOf('https://example.com/sitemaps/news.xml.gz')).toBeLessThan(asked.indexOf('https://example.com/sitemaps/2026-12.xml'))
  })
})

describe('the known incidents given with a reading', () => {
  const known: KnownIncidentLine[] = [
    {
      id: 'LEAD-3F2A9C1E',
      title: 'Two men killed in shooting at the Islamic Society of Milwaukee',
      place: 'Milwaukee, WI',
      date: '2026-12-18',
      status: 'in the inbox, not yet published',
      summary: 'Two men were shot and killed while protecting worshippers at the Islamic Society of Milwaukee.',
      also: ['Vigil held for mosque guards', 'Governor orders flags lowered'],
    },
    { id: 'US-2026-0412', title: 'Mosque in Testville spray-painted with a slur', place: 'Testville, MI', date: '2026-10-25', status: 'on the site', summary: 'A mosque was spray-painted.' },
  ]
  const input = { headline: HEADLINE, outlet: 'AFRO News', url: AFRO_URL, publishedAt: PUBLISHED.toISOString(), text: 'The caucus honored two men.', today: '2026-12-22' }

  it('are listed one a line, each with its id, place, date, status and other headlines', () => {
    expect(knownLine(known[0]!)).toBe(
      '- LEAD-3F2A9C1E: Two men killed in shooting at the Islamic Society of Milwaukee. Milwaukee, WI; 2026-12-18; in the inbox, not yet published. Two men were shot and killed while protecting worshippers at the Islamic Society of Milwaukee. Also reported as: “Vigil held for mosque guards”; “Governor orders flags lowered”.',
    )
    expect(knownLine(known[1]!)).toBe('- US-2026-0412: Mosque in Testville spray-painted with a slur. Testville, MI; 2026-10-25; on the site. A mosque was spray-painted.')
  })

  it('come before the article: every one known in a block cached with the instructions, those found since in one after it', () => {
    const blocks = knownIncidentsBlocks({ known, knownSince: [known[0]!] })
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toMatchObject({ cache: true })
    expect(blocks[0]!.text).toMatch(/^<known_incidents>\n/)
    expect(blocks[0]!.text).toContain(knownLine(known[1]!))
    expect(blocks[1]).toMatchObject({ cache: false })
    expect(blocks[1]!.text).toMatch(/^<known_incidents_since>[\s\S]*- LEAD-3F2A9C1E: [\s\S]*<\/known_incidents_since>$/)
    expect(knownIncidentsBlocks({})).toEqual([])
    expect(knownIncidentsBlocks({ known: [], knownSince: [] })).toEqual([])
    // The article's own message is the same with or without them.
    expect(articleMessage({ ...input, known })).toBe(articleMessage(input))
    expect(articleMessage(input)).not.toContain('known_incidents')
  })

  it('are sent so, and the message alone when there are none', async () => {
    const calls: { messages: { content: unknown }[] }[] = []
    const client = {
      beta: {
        messages: {
          parse: async (body: { messages: { content: unknown }[] }) => {
            calls.push(body)
            return { stop_reason: 'end_turn', parsed_output: null, usage: {}, model: 'm' }
          },
        },
      },
    } as unknown as ScanClient
    await assessArticle(client, 'm', { ...input, known, knownSince: [known[0]!] })
    await assessArticle(client, 'm', input)
    const [first, second] = calls.map((c) => c.messages[0]!.content)
    expect(first).toEqual([
      { type: 'text', text: knownIncidentsBlocks({ known })[0]!.text, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: knownIncidentsBlocks({ knownSince: [known[0]!] })[0]!.text },
      { type: 'text', text: articleMessage(input) },
    ])
    expect(second).toBe(articleMessage(input))
  })

  it('are explained in the instructions, which stay the same for every article', () => {
    expect(SYSTEM_PROMPT).toContain('Before the article, the message lists every incident already known')
    expect(SYSTEM_PROMPT).toContain('known_incident')
    expect(SYSTEM_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/)
  })
})
