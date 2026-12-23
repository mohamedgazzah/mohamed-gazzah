/**
 * A Google News item's own article, found through GDELT (DECISIONS.md, item
 * 98): the phrase asked for, how closely a title matches, whether an address
 * is the outlet Google News named, and the lookup itself against a stand-in
 * GDELT and publisher; and the known incidents a reading is given. The
 * fixture is modelled on the AFRO News report of the Congressional Black
 * Caucus honoring the two men killed protecting worshippers at a Milwaukee
 * mosque, which the scan once read from its Google News headline alone.
 */
import { describe, expect, it } from 'vitest'
import { SYSTEM_PROMPT, articleMessage, assessArticle, knownIncidentsBlocks, knownLine, type KnownIncidentLine, type ScanClient } from '@/server/jobs/news/assess'
import { TITLE_MATCH, findPublisherArticle, gdeltLookupUrl, gdeltPhrase, outletMatches, publisherHeadline, titleCloseness } from '@/server/jobs/news/resolve'

const GOOGLE_HEADLINE = 'Congressional Black Caucus honors two Black men killed while protecting muslim worshippers - AFRO News'
const HEADLINE = 'Congressional Black Caucus honors two Black men killed while protecting muslim worshippers'
// As the scan keeps addresses (normalizeUrl): no trailing slash, no tracking parameters.
const AFRO_URL = 'https://afro.com/congressional-black-caucus-honors-two-black-men-killed-while-protecting-muslim-worshippers'
const PAGE = `<html><head><title>${HEADLINE} | AFRO American Newspapers</title><meta property="og:site_name" content="AFRO American Newspapers"></head><body><article>
<p>The Congressional Black Caucus honored two Black men who were killed while protecting worshippers during the attack on the Islamic Society of Milwaukee.</p>
<p>Members of the caucus said the men stood between the gunman and the people at prayer. Police in Milwaukee are investigating the shooting as an act of terrorism.</p>
</article></body></html>`

const NOW = new Date('2026-12-22T10:10:00Z')
const PUBLISHED = new Date('2026-12-21T14:00:00Z')

/** A stand-in GDELT, answering every query with `articles` (or `body`), and the publisher's pages. */
function stand(opts: { articles?: { url: string; title: string; domain: string }[]; body?: string; pages?: Record<string, string> }) {
  const asked: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    asked.push(url)
    if (new URL(url).hostname === 'api.gdeltproject.org') return new Response(opts.body ?? JSON.stringify({ articles: (opts.articles ?? []).map((a) => ({ ...a, seendate: '20261221T140000Z' })) }))
    const page = opts.pages?.[url]
    return page ? new Response(page, { headers: { 'content-type': 'text/html' } }) : new Response('not found', { status: 404 })
  }) as typeof fetch
  return { fetchImpl, asked }
}

const item = { headline: GOOGLE_HEADLINE, outlet: 'AFRO News', publishedAt: PUBLISHED, snippet: null }
const options = (over: Partial<Parameters<typeof findPublisherArticle>[2]> = {}) => ({ now: NOW, startBy: NOW.getTime() + 60_000, gdeltTimeoutMs: 5_000, gapMs: 0, ...over })

describe('the phrase asked of GDELT', () => {
  it('is the publisher’s headline, without the outlet Google News adds, at most ten words', () => {
    expect(publisherHeadline(GOOGLE_HEADLINE, 'AFRO News')).toBe(HEADLINE)
    expect(gdeltPhrase(HEADLINE)).toBe('Congressional Black Caucus honors two Black men killed while protecting')
  })

  it('is the longest run of plain words: punctuation and apostrophes end a run, and fewer than four words are not asked', () => {
    expect(gdeltPhrase('Police: man charged after threats to Islamic center in Testville')).toBe('man charged after threats to Islamic center in Testville')
    expect(gdeltPhrase('“Go home,” he said: mosque’s door smashed')).toBeNull()
  })

  it('is a quoted phrase, in artlist mode, three days either side of the item’s date', () => {
    const url = new URL(gdeltLookupUrl('Congressional Black Caucus honors two Black men', PUBLISHED, NOW))
    expect(url.searchParams.get('query')).toBe('"Congressional Black Caucus honors two Black men"')
    expect(url.searchParams.get('mode')).toBe('artlist')
    expect(url.searchParams.get('format')).toBe('json')
    expect(url.searchParams.get('startdatetime')).toBe('20261218140000')
    // Never later than now.
    expect(url.searchParams.get('enddatetime')).toBe('20261222101000')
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
  it('finds the publisher’s own article for the headline and reads it in full', async () => {
    const { fetchImpl, asked } = stand({
      articles: [
        // Another outlet's story with the same headline comes first: only AFRO's own address is taken.
        { url: 'https://www.wral.com/story/cbc-honors-two-men/', title: HEADLINE, domain: 'wral.com' },
        { url: `${AFRO_URL}?utm_source=gdelt`, title: `${HEADLINE} | AFRO American Newspapers`, domain: 'afro.com' },
      ],
      pages: { [AFRO_URL]: PAGE },
    })
    const res = await findPublisherArticle(fetchImpl, item, options())
    expect(res).toMatchObject({ found: true, url: AFRO_URL, how: 'domain' })
    if (!res.found) throw new Error('not found')
    expect(res.read.fromPage).toBe(true)
    expect(res.read.text).toContain('Islamic Society of Milwaukee')
    // One GDELT query, for the quoted phrase; then the page. Google itself is never asked.
    expect(asked.filter((u) => u.includes('api.gdeltproject.org'))).toHaveLength(1)
    expect(decodeURIComponent(asked[0]!)).toContain('query="Congressional Black Caucus honors two Black men killed while protecting"')
    expect(asked.some((u) => u.includes('google.'))).toBe(false)
  })

  it('takes nothing from another outlet, or a title that does not match', async () => {
    const other = stand({ articles: [{ url: 'https://www.wral.com/story/cbc-honors-two-men/', title: HEADLINE, domain: 'wral.com' }], pages: { 'https://www.wral.com/story/cbc-honors-two-men/': PAGE.replace(/AFRO American Newspapers/g, 'WRAL') } })
    expect(await findPublisherArticle(other.fetchImpl, item, options())).toMatchObject({ found: false, asked: true, why: expect.stringContaining('another outlet (wral.com)') })
    const unlike = stand({ articles: [{ url: AFRO_URL, title: 'Caucus to honor victims next week', domain: 'afro.com' }] })
    expect(await findPublisherArticle(unlike.fetchImpl, item, options())).toMatchObject({ found: false, asked: true, why: 'GDELT has no article with this headline' })
  })

  it('says why when GDELT refuses the query, and asks nothing without an outlet to check against', async () => {
    const refused = stand({ body: 'The specified phrase is too short.' })
    expect(await findPublisherArticle(refused.fetchImpl, item, options())).toMatchObject({ found: false, asked: true, why: expect.stringContaining('GDELT refused the query') })
    const none = stand({})
    expect(await findPublisherArticle(none.fetchImpl, { ...item, outlet: null }, options())).toMatchObject({ found: false, asked: false })
    expect(none.asked).toEqual([])
  })

  it('is not sent when its turn would come after the pass’s time for it, so the item waits for the next pass', async () => {
    const late = stand({ articles: [{ url: AFRO_URL, title: HEADLINE, domain: 'afro.com' }] })
    expect(await findPublisherArticle(late.fetchImpl, item, options({ startBy: NOW.getTime() - 1 }))).toEqual({ found: false, asked: false, why: 'no_time' })
    expect(late.asked).toEqual([])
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
