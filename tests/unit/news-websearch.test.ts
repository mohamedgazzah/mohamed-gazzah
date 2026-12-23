/**
 * A Google News item's own article, looked up with web search (DECISIONS.md,
 * item 105): the request sent, the results taken from the search itself, the
 * checks of title and outlet they pass as GDELT's do, how much of an article
 * a page gave, and one trial lookup end to end, against a stand-in model and
 * publisher. The fixture is modelled on a local TV report of a threat against
 * an Islamic center, which the scan read from its Google News headline alone.
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_SCAN_MODEL } from '@/server/jobs/news/assess'
import { articleSignals, articleText, readVerdict } from '@/server/jobs/news/parse'
import { publisherFromSearch } from '@/server/jobs/news/resolve'
import { trialLookup } from '@/server/jobs/news/search-trial'
import { MAX_SEARCHES, SEARCH_PROMPT, searchForArticle, searchMessage, type SearchClient } from '@/server/jobs/news/websearch'

const GOOGLE_HEADLINE = 'Officials condemn threat against Testville Islamic center - WTST'
const HEADLINE = 'Officials condemn threat against Testville Islamic center'
// As the scan keeps addresses (normalizeUrl): no www., which the publisher's redirect restores.
const URL_OF_PAGE = 'https://wtsttv.com/news/officials-condemn-threat-against-testville-islamic-center'

const words = (n: number, word = 'word') => Array.from({ length: n }, (_, i) => `${word}${i}`).join(' ')
const paragraphs = (n: number) => Array.from({ length: n }, (_, i) => `<p>${words(50, `p${i}w`)}.</p>`).join('\n')
const page = (body: string, head = '') =>
  `<html><head><title>${HEADLINE} | WTST</title><meta property="og:site_name" content="WTST"><meta name="description" content="City officials condemned a threat.">${head}</head><body><article>${body}</article></body></html>`
const ld = (o: Record<string, unknown>) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', headline: HEADLINE, ...o })}</script>`

/** A stand-in for the model with web search: records each request, and answers with `content` and `usage`. */
function model(content: unknown[], usage: Record<string, unknown> = {}, opts: { fail?: { status: number; message: string }; stop?: string } = {}) {
  const sent: Record<string, unknown>[] = []
  const client = {
    beta: {
      messages: {
        create: async (params: Record<string, unknown>) => {
          sent.push(params)
          if (opts.fail) throw Object.assign(new Error(opts.fail.message), { status: opts.fail.status })
          return {
            model: params.model,
            stop_reason: opts.stop ?? 'end_turn',
            content,
            usage: { input_tokens: 9_000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: { web_search_requests: 1 }, ...usage },
          }
        },
      },
    },
  } as unknown as SearchClient
  return { client, sent }
}

const searched = (query: string, id = 'srvtoolu_1') => ({ type: 'server_tool_use', id, name: 'web_search', input: { query } })
const results = (rs: { url: string; title: string }[], id = 'srvtoolu_1') => ({
  type: 'web_search_tool_result',
  tool_use_id: id,
  content: rs.map((r) => ({ type: 'web_search_result', url: r.url, title: r.title, page_age: 'December 10, 2026', encrypted_content: 'x' })),
})

/** The publisher's pages, by address; any other address is not found. */
function publisher(pages: Record<string, string>) {
  const asked: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    asked.push(url)
    const html = pages[url]
    return html ? new Response(html, { headers: { 'content-type': 'text/html' } }) : new Response('not found', { status: 404 })
  }) as typeof fetch
  return { fetchImpl, asked }
}

const limits = { timeoutMs: 5_000, maxRetries: 0 }

describe('the web search for an article', () => {
  it('asks for the exact headline with the outlet’s name, twice at most, plain searches from the United States, of the outlet’s site only when asked to keep to it', async () => {
    const { client, sent } = model([{ type: 'text', text: 'NONE' }])
    await searchForArticle(client, DEFAULT_SCAN_MODEL, { headline: HEADLINE, outlet: 'WTST', publishedDate: '2026-12-10' }, limits)
    await searchForArticle(client, DEFAULT_SCAN_MODEL, { headline: HEADLINE, outlet: 'WTST', domain: 'wtsttv.com', restrict: true }, limits)
    await searchForArticle(client, DEFAULT_SCAN_MODEL, { headline: HEADLINE, outlet: 'WTST', domain: 'wtsttv.com' }, limits)
    const [first, second, third] = sent
    const plain = { type: 'web_search_20260318', name: 'web_search', max_uses: MAX_SEARCHES, allowed_callers: ['direct'], user_location: { type: 'approximate', country: 'US' } }
    expect(first).toMatchObject({ model: DEFAULT_SCAN_MODEL, system: SEARCH_PROMPT, output_config: { effort: 'low' } })
    expect(first!.messages).toEqual([{ role: 'user', content: `Headline: ${HEADLINE}\nOutlet: WTST\nPublished: 2026-12-10` }])
    expect(first!.tools).toEqual([plain])
    expect((second!.tools as Record<string, unknown>[])[0]).toMatchObject({ allowed_domains: ['wtsttv.com'] })
    expect(searchMessage({ headline: HEADLINE, outlet: 'WTST', domain: 'wtsttv.com', restrict: true })).toBe(`Headline: ${HEADLINE}\nOutlet: WTST\nIts website: wtsttv.com`)
    // The scan's search: of the whole web, its outlet named, its website not (the site is checked once the page is found).
    expect(third!.tools).toEqual([plain])
    expect(third!.messages).toEqual([{ role: 'user', content: `Headline: ${HEADLINE}\nOutlet: WTST` }])
    expect(SEARCH_PROMPT).toMatch(/exact headline/)
  })

  it('takes the results from the searches themselves, each address once, with what was searched for, how many searches ran, and their tokens', async () => {
    const { client } = model(
      [
        searched(`"${HEADLINE}" WTST`),
        results([
          { url: URL_OF_PAGE, title: `${HEADLINE} | WTST` },
          { url: 'https://www.other.com/story', title: 'Another story' },
        ]),
        searched('Testville Islamic center threat WTST', 'srvtoolu_2'),
        results([{ url: URL_OF_PAGE, title: `${HEADLINE} | WTST` }], 'srvtoolu_2'),
        { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_3', content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } },
        { type: 'text', text: URL_OF_PAGE },
      ],
      { server_tool_use: { web_search_requests: 2 } },
    )
    const r = await searchForArticle(client, DEFAULT_SCAN_MODEL, { headline: HEADLINE, outlet: 'WTST' }, limits)
    expect(r).toMatchObject({
      ok: true,
      queries: [`"${HEADLINE}" WTST`, 'Testville Islamic center threat WTST'],
      searches: 2,
      errors: ['unavailable'],
      answer: URL_OF_PAGE,
      usage: { input_tokens: 9_000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    })
    expect(r.ok && r.results.map((x) => x.url)).toEqual([URL_OF_PAGE, 'https://www.other.com/story'])
  })

  it('fails as the scan’s calls do: a refused key is the setup, not this article; a refusal is not tried again', async () => {
    const refused = model([], {}, { fail: { status: 401, message: 'invalid x-api-key' } })
    expect(await searchForArticle(refused.client, DEFAULT_SCAN_MODEL, { headline: HEADLINE, outlet: 'WTST' }, limits)).toMatchObject({ ok: false, setup: true, retry: false })
    const declined = model([], {}, { stop: 'refusal' })
    expect(await searchForArticle(declined.client, DEFAULT_SCAN_MODEL, { headline: HEADLINE, outlet: 'WTST' }, limits)).toMatchObject({ ok: false, retry: false })
  })
})

describe('a search’s result taken as the publisher’s article', () => {
  const item = { headline: GOOGLE_HEADLINE, outlet: 'WTST', snippet: null }
  const full = page(paragraphs(4))

  it('is the outlet’s own page for the headline, by its domain or by the site name on its page', async () => {
    const { fetchImpl } = publisher({ [URL_OF_PAGE]: full, 'https://channel9news.com/threat': full })
    expect(await publisherFromSearch(fetchImpl, item, [{ url: URL_OF_PAGE, title: `${HEADLINE} | WTST` }])).toMatchObject({ found: true, url: URL_OF_PAGE, how: 'domain', read: { fromPage: true } })
    // A station whose site is not named after it: its page names it.
    expect(await publisherFromSearch(fetchImpl, item, [{ url: 'https://channel9news.com/threat', title: HEADLINE }])).toMatchObject({ found: true, how: 'site name' })
  })

  it('is never another outlet’s copy, another story, or a Google News link, and needs an outlet to check against', async () => {
    const { fetchImpl } = publisher({ 'https://aggregator.com/copy': page(paragraphs(4)).replace('content="WTST"', 'content="Aggregator"') })
    expect(await publisherFromSearch(fetchImpl, item, [{ url: 'https://aggregator.com/copy', title: HEADLINE }])).toMatchObject({
      found: false,
      why: 'the web search’s article with this headline is from another outlet (aggregator.com)',
    })
    expect(
      await publisherFromSearch(fetchImpl, item, [
        { url: 'https://wtsttv.com/news/vigil', title: 'Vigil held for Testville mosque' },
        { url: 'https://news.google.com/rss/articles/CBMi', title: HEADLINE },
      ]),
    ).toMatchObject({ found: false, why: 'the web search found no article with this headline' })
    expect(await publisherFromSearch(fetchImpl, { ...item, outlet: null }, [{ url: URL_OF_PAGE, title: HEADLINE }])).toMatchObject({ found: false, asked: false })
  })
})

describe('how much of an article a page gave', () => {
  it('counts the words of its paragraphs, uncut, or says it gave only its description', () => {
    const long = page(paragraphs(60))
    expect(articleSignals(long)).toEqual({ words: 3_000, from: 'paragraphs', statedWords: null, paywalled: false })
    // The scan's reading is still cut at 8,000 characters; the measure is not.
    expect(articleText(long).length).toBeLessThanOrEqual(8_001)
    expect(articleSignals(page('<div>Subscribe to read.</div>'))).toMatchObject({ from: 'description', words: 5 })
  })

  it('reads the length and the paywall the page states (JSON-LD), as a number or as text', () => {
    expect(articleSignals(page(paragraphs(3), ld({ wordCount: 799, isAccessibleForFree: false })))).toMatchObject({ statedWords: 799, paywalled: true })
    expect(articleSignals(page(paragraphs(3), ld({ wordCount: '1042', isAccessibleForFree: 'False' })))).toMatchObject({ statedWords: 1042, paywalled: true })
    expect(articleSignals(page(paragraphs(3), ld({ isAccessibleForFree: true })))).toMatchObject({ statedWords: null, paywalled: false })
  })

  it('is the whole article only from its paragraphs, long enough, not a paywall’s teaser, and near the length it states', () => {
    const s = { from: 'paragraphs' as const, statedWords: null, paywalled: false }
    expect(readVerdict({ ...s, words: 600 })).toBe('full')
    expect(readVerdict({ ...s, words: 600, from: 'description' })).toBe('description')
    expect(readVerdict({ ...s, words: 120 })).toBe('short')
    // A paywalled page: its teaser, unless it gave most of what it states.
    expect(readVerdict({ ...s, words: 120, paywalled: true })).toBe('short')
    expect(readVerdict({ ...s, words: 157, paywalled: true })).toBe('teaser')
    expect(readVerdict({ ...s, words: 732, paywalled: true })).toBe('full')
    expect(readVerdict({ ...s, words: 400, paywalled: true, statedWords: 1_000 })).toBe('teaser')
    expect(readVerdict({ ...s, words: 900, paywalled: true, statedWords: 1_000 })).toBe('full')
    // Not paywalled, but much less than it states.
    expect(readVerdict({ ...s, words: 619, statedWords: 799 })).toBe('partial')
    expect(readVerdict({ ...s, words: 944, statedWords: 1_042 })).toBe('full')
  })
})

describe('a trial lookup', () => {
  const article = { id: '00000000-0000-4000-8000-000000000001', leadId: '184ce320-0000-4000-8000-000000000000', url: 'https://news.google.com/rss/articles/CBMi', headline: GOOGLE_HEADLINE, outlet: 'WTST', publishedAt: new Date('2026-12-10T15:00:00Z'), snippet: null }
  const options = { limits, pageTimeoutMs: 5_000 }

  it('finds the publisher’s page, reads it again whole, and gives what it cost', async () => {
    const { client, sent } = model([searched(`"${HEADLINE}" WTST`), results([{ url: URL_OF_PAGE, title: `${HEADLINE} | WTST` }]), { type: 'text', text: URL_OF_PAGE }])
    const { fetchImpl } = publisher({ [URL_OF_PAGE]: page(paragraphs(12), ld({ wordCount: 600 })) })
    const row = await trialLookup(client, DEFAULT_SCAN_MODEL, fetchImpl, article, options)
    expect(sent[0]!.messages).toEqual([{ role: 'user', content: `Headline: ${HEADLINE}\nOutlet: WTST\nPublished: 2026-12-10` }])
    expect(row).toMatchObject({
      lead: 'LEAD-184CE320',
      headline: HEADLINE,
      searches: 1,
      found: { url: URL_OF_PAGE, how: 'domain' },
      read: { words: 600, from: 'paragraphs', statedWords: 600, verdict: 'full' },
      top: [{ url: URL_OF_PAGE, closeness: 1, outlet: true }],
    })
    // 9,000 tokens in and 300 out at list prices, and one search.
    expect(row.cost).toBeCloseTo(0.036 + 0.006 + 0.01, 4)
  })

  it('prices a lookup by the model that answered, the low-cost one at its own prices, and asks no fallback of a model that has none', async () => {
    const haiku = 'claude-haiku-5-5'
    const { client, sent } = model([searched(`"${HEADLINE}" WTST`), results([{ url: URL_OF_PAGE, title: `${HEADLINE} | WTST` }]), { type: 'text', text: URL_OF_PAGE }], { input_tokens: 20_000, output_tokens: 400 })
    const { fetchImpl } = publisher({ [URL_OF_PAGE]: page(paragraphs(12), ld({ wordCount: 600 })) })
    const row = await trialLookup(client, haiku, fetchImpl, article, options)
    expect(sent[0]).toMatchObject({ model: haiku, output_config: { effort: 'low' } })
    expect(sent[0]).not.toHaveProperty('betas')
    expect(sent[0]).not.toHaveProperty('fallbacks')
    expect(row).toMatchObject({ found: { url: URL_OF_PAGE, how: 'domain' }, read: { verdict: 'full' } })
    // 20,000 tokens in and 400 out at $0.10 and $0.50 per million, and one search.
    expect(row.cost).toBeCloseTo(0.002 + 0.0002 + 0.01, 4)
    // The scan's model asks for the server's fallback on a refusal.
    await trialLookup(client, DEFAULT_SCAN_MODEL, fetchImpl, article, options)
    expect(sent[1]).toMatchObject({ betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })
  })

  it('searches the outlet’s site only when its domain is known, and takes a page there as the outlet’s, whatever its name', async () => {
    // The station's site does not carry its call letters, and names itself otherwise.
    const ON_SITE = 'https://ch9now.com/news/officials-condemn-threat-against-testville-islamic-center'
    const found = [searched(`"${HEADLINE}" WTST`), results([{ url: ON_SITE, title: `${HEADLINE} | Channel 9` }])]
    const pages = { [ON_SITE]: page(paragraphs(12)).replace('content="WTST"', 'content="Channel 9"') }
    const unknown = await trialLookup(model(found).client, DEFAULT_SCAN_MODEL, publisher(pages).fetchImpl, article, options)
    expect(unknown).toMatchObject({ found: null, why: 'the web search’s article with this headline is from another outlet (ch9now.com)' })
    const { client, sent } = model(found)
    const known = await trialLookup(client, DEFAULT_SCAN_MODEL, publisher(pages).fetchImpl, { ...article, domain: 'www.ch9now.com' }, options)
    expect((sent[0]!.tools as Record<string, unknown>[])[0]).toMatchObject({ allowed_domains: ['www.ch9now.com'] })
    expect(sent[0]!.messages).toEqual([{ role: 'user', content: `Headline: ${HEADLINE}\nOutlet: WTST\nIts website: www.ch9now.com\nPublished: 2026-12-10` }])
    expect(known).toMatchObject({ domain: 'www.ch9now.com', found: { url: ON_SITE, how: 'domain' }, read: { verdict: 'full' } })
  })

  it('says why when nothing it found is the outlet’s page for the headline', async () => {
    const { client } = model([searched(`"${HEADLINE}" WTST`), results([{ url: 'https://www.other.com/story', title: 'Another story' }])])
    const row = await trialLookup(client, DEFAULT_SCAN_MODEL, publisher({}).fetchImpl, article, options)
    expect(row).toMatchObject({ found: null, why: 'the web search found no article with this headline', searches: 1 })
    expect(row.read).toBeUndefined()
  })
})
