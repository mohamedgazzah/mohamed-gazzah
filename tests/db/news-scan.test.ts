/**
 * The morning news scan against stand-in feeds, article pages and model: it
 * reads each article once, sends relevant or unclear ones to the leads inbox,
 * keeps the rest with the reason, and never creates or publishes a record.
 */
import { randomUUID } from 'node:crypto'
import { APIError } from '@anthropic-ai/sdk'
import { eq, inArray, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { adminDb } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, auditLog, incidents, leads, newsCandidates, publishedIncidents } from '@/db/schema'
import { AUTO_CLOSED_REASON_PREFIX, type NewsAssessment } from '@/lib/news-assessment'
import * as wf from '@/server/admin/incidents'
import { MATCH_PROMPT, type SameIncident, type ScanClient } from '@/server/jobs/news/assess'
import { SEARCHES } from '@/server/jobs/news/feeds'
import { BUDGETED_ARTICLE_MS, NOT_READ_REASON, runNewsScan as runScan, type ScanOptions } from '@/server/jobs/news/scan'
import { meteredClient, type ModelClient, type SpendRow } from '@/server/jobs/news/spend'
import { NOT_STATED, messageText, type MessageContent } from '../fixtures/news'
import { completeDraft, team } from './helpers'

/** A pass, without the real gap between GDELT's queries, and without the daily lead limit unless a test sets one (other test files' leads count toward it). */
// The sort of the inbox (sortInbox) has tests of its own: tests/db/news-sort.test.ts.
const runNewsScan = (opts: ScanOptions = {}) => runScan({ gdelt: { gapMs: 0 }, maxLeadsPerDay: 1000, sort: false, ...opts })

let run = ''
let failing = new Set<string>()
/** What the stand-in model answers when asked whether an article reports a record already here. */
let sameIncident: SameIncident = { same_incident_as: 'none', confidence: 'low', reason: 'Different incidents.', supported_sentences: [], new_information: false }
let gdeltStatus = 200
/** Every address the scan asked for. */
let asked: string[] = []

const rss = (items: { title: string; link: string; source?: string }[]) =>
  `<rss version="2.0"><channel>${items
    .map((i) => `<item><title>${i.title}</title><link>${i.link}</link><pubDate>Mon, 26 Oct 2026 14:00:00 GMT</pubDate>${i.source ? `<source url="https://testvilledaily.example">${i.source}</source>` : ''}</item>`)
    .join('')}</channel></rss>`

/** Bing News RSS: each link is Bing's click-through page, with the article's address in its `url` parameter. */
const bingRss = (items: { title: string; target: string; source: string }[]) =>
  `<rss version="2.0" xmlns:News="https://www.bing.com:443/news/search?format=rss"><channel>${items
    .map(
      (i) =>
        `<item><title>${i.title}</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=T1&amp;url=${encodeURIComponent(i.target)}&amp;c=1&amp;mkt=en-us</link>` +
        `<description>${i.title}.</description><pubDate>Mon, 26 Oct 2026 14:00:00 GMT</pubDate><News:Source>${i.source}</News:Source></item>`,
    )
    .join('')}</channel></rss>`

/** An article's page, read in full. */
const ARTICLE_PAGE = `<html><body><article><p>Police in Testville said the building was spray-painted overnight with an anti-Muslim slur.</p><p>Members of the congregation found the graffiti before morning prayers and called the police, who said they are reviewing footage from cameras nearby and treating it as a possible hate crime.</p></article></body></html>`

/** Stand-ins for Google News, Bing News, GDELT, CAIR and article pages. */
const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input)
  asked.push(url)
  const host = new URL(url).hostname
  if (host === 'news.google.com' && url.includes('/rss/search'))
    return new Response(
      rss([
        { title: `Mosque in Testville vandalized ${run} - Testville Daily`, link: `https://news.google.com/rss/articles/${run}-vandal`, source: 'Testville Daily' },
        { title: `Mosque hosts interfaith dinner ${run}`, link: `https://news.google.com/rss/articles/${run}-dinner`, source: 'Testville Daily' },
      ]),
    )
  if (host === 'api.gdeltproject.org') {
    if (gdeltStatus !== 200) return new Response('down', { status: gdeltStatus })
    return Response.json({
      articles: [
        // The same story as the first Google item, with a direct link: kept instead of it.
        { url: `https://testvilledaily.example/${run}/vandal?utm_source=gdelt`, title: `Mosque in Testville vandalized ${run}`, domain: 'testvilledaily.example', seendate: '20261026T140000Z' },
        { url: `https://other.example/${run}/unclear`, title: `Unclear report near a mosque ${run}`, domain: 'other.example', seendate: '20261026T150000Z' },
      ],
    })
  }
  // Asked only with NEWS_SCAN_BING=on. Dated like the other stand-ins, so a pass on the next morning keeps them.
  if (host === 'www.bing.com' && url.includes('/news/search'))
    return new Response(
      bingRss([
        // The same story as Google's first item and GDELT's.
        { title: `Mosque in Testville vandalized ${run}`, target: `https://www.testvilledaily.example/${run}/vandal`, source: 'Testville Daily' },
        // Found only through Bing, and read at the publisher.
        { title: `Hijab pulled from a student ${run}`, target: `https://bingonly.example/${run}/hijab`, source: 'Bing Only News' },
        // An address the server must never be pointed at: left out.
        { title: `Points at the server itself ${run}`, target: `http://169.254.169.254/${run}`, source: 'Nobody' },
      ]),
    )
  if (host === 'www.cair.com') return new Response(rss([{ title: `CAIR condemns threats to Islamic center ${run}`, link: `https://www.cair.com/press/${run}-threats/` }]))
  // The outlet Google News names: its news sitemap lists its own address for the vandalism story (and not the dinner).
  if (url === 'https://testvilledaily.example/robots.txt') return new Response('User-agent: *\nSitemap: https://testvilledaily.example/news-sitemap.xml\n')
  if (url === 'https://testvilledaily.example/news-sitemap.xml')
    return new Response(
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"><url><loc>https://www.testvilledaily.example/${run}/vandal/</loc><news:news><news:title>Mosque in Testville vandalized ${run}</news:title></news:news></url></urlset>`,
    )
  if (url.includes(run)) return new Response(ARTICLE_PAGE)
  return new Response('not found', { status: 404 })
}) as typeof fetch

const reading = (over: Partial<NewsAssessment> = {}): NewsAssessment => ({
  ...NOT_STATED,
  relevance: 'new_incident',
  confidence: 'high',
  reason: 'A mosque was vandalized with a slur.',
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
  ...over,
})

function model(): ScanClient & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    beta: {
      messages: {
        parse: (async (params: { system: { text: string }[]; messages: { content: MessageContent }[] }) => {
          const text = messageText(params.messages[0]!.content)
          const headline = /Headline: (.*)/.exec(text)![1]!
          const usage = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 }
          if (params.system[0]!.text === MATCH_PROMPT) return { stop_reason: 'end_turn', parsed_output: sameIncident, model: 'claude-opus-5-5', usage }
          calls.push(headline)
          if ([...failing].some((f) => headline.includes(f))) throw Object.assign(new Error('Overloaded'), { status: 529 })
          const out = headline.includes('interfaith')
            ? reading({ relevance: 'not_relevant', reason: 'A community event, not an incident.', incident_types: [], bias_indicators: [] })
            : headline.includes('Unclear')
              ? reading({ relevance: 'not_relevant', confidence: 'low', reason: 'Too little detail to tell.' })
              : headline.includes('CAIR')
                ? reading({ relevance: 'new_incident', incident_types: ['THRT'] })
                : reading()
          return { stop_reason: 'end_turn', parsed_output: out, model: 'claude-opus-5-5', usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 } }
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
}

/** A model API that refuses every call, as with a wrong key (the SDK's own error). */
function refusingModel(status = 401, type = 'authentication_error', message = 'Invalid bearer token'): ScanClient & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    beta: {
      messages: {
        parse: (async (params: { messages: { content: MessageContent }[] }) => {
          calls.push(/Headline: (.*)/.exec(messageText(params.messages[0]!.content))![1]!)
          throw APIError.generate(status, { type: 'error', error: { type, message }, request_id: 'req_test' }, undefined, new Headers())
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
}

async function rows() {
  return adminDb().select().from(newsCandidates).where(sql`${newsCandidates.url} LIKE ${`%${run}%`}`)
}

const REFUSED = '401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"},"request_id":"req_011"}'

/** An article as the scan left it, before it stopped on a refused key: sent to the inbox unread, the error its only note (or given up on). */
async function sentUnread(key: string, headline: string, opts: { note?: string; status?: 'lead' | 'failed'; triaged?: boolean } = {}) {
  const url = `https://news.google.com/rss/articles/${run}-${key}`
  const status = opts.status ?? 'lead'
  const [lead] =
    status === 'lead'
      ? await adminDb()
          .insert(leads)
          .values({ source: 'news_monitor', headline, url, ...(opts.triaged ? { status: 'out_of_scope' as const, triageReason: 'Outside the United States.' } : {}) })
          .returning({ id: leads.id })
      : [null]
  const [c] = await adminDb()
    .insert(newsCandidates)
    .values({ url, headline, feed: 'google-1', leadSource: 'news_monitor', status, leadId: lead?.id ?? null, note: opts.note ?? REFUSED, attempts: 1, assessedAt: new Date() })
    .returning()
  return c!
}

beforeEach(async () => {
  run = `run${randomUUID().slice(0, 8)}`
  failing = new Set()
  sameIncident = { same_incident_as: 'none', confidence: 'low', reason: 'Different incidents.', supported_sentences: [], new_information: false }
  gdeltStatus = 200
  asked = []
  // Each test reads only its own articles: none another left waiting, nor unread with a lookup due.
  await adminDb().update(newsCandidates).set({ status: 'skipped' }).where(inArray(newsCandidates.status, ['pending', 'working', 'unread']))
})

describe('morning news scan', () => {
  it('reads each article once and sends relevant or unclear ones to the inbox', async () => {
    const client = model()
    const res = await runNewsScan({ fetchImpl: fakeFetch, client, now: () => new Date('2026-10-27T10:10:00Z') })
    expect(res).toMatchObject({ ok: true, ai: true, model: 'claude-opus-5-5', aiError: null, added: 4, read: 4, leads: 2, closed: 1, skipped: 1, failed: 0, remaining: 0, stoppedAt: 'done', feedErrors: [] })
    expect(client.calls).toHaveLength(4)
    // Bing News is off unless NEWS_SCAN_BING=on.
    expect(asked.some((u) => new URL(u).hostname.endsWith('bing.com'))).toBe(false)

    const found = await rows()
    const byStatus = Object.fromEntries(found.map((r) => [r.headline.replace(` ${run}`, '').replace(' - Testville Daily', ''), r.status]))
    // Judged not relevant, even unsure: closed without an editor, its lead kept out of the inbox.
    expect(byStatus).toEqual({
      'Mosque in Testville vandalized': 'lead',
      'Unclear report near a mosque': 'closed',
      'CAIR condemns threats to Islamic center': 'lead',
      'Mosque hosts interfaith dinner': 'skipped',
    })
    // The direct link was kept over the Google News redirect, without tracking parameters.
    expect(found.map((r) => r.url)).toContain(`https://testvilledaily.example/${run}/vandal`)
    const skipped = found.find((r) => r.status === 'skipped')!
    expect(skipped.assessment?.reason).toBe('A community event, not an incident.')
    expect(skipped.leadId).toBeNull()

    const made = await adminDb().select().from(leads).where(inArray(leads.id, found.flatMap((r) => (r.leadId ? [r.leadId] : []))))
    expect(made).toHaveLength(3)
    const open = made.filter((l) => l.status === 'new')
    expect(open.map((l) => l.headline.replace(` ${run}`, '').replace(' - Testville Daily', '')).sort()).toEqual(['CAIR condemns threats to Islamic center', 'Mosque in Testville vandalized'])
    expect(made.find((l) => l.headline.startsWith('CAIR'))?.source).toBe('org_feed')
    expect(made.find((l) => l.headline.startsWith('Mosque in'))?.source).toBe('news_monitor')
    expect(made.find((l) => l.headline.startsWith('Mosque in'))?.publishedDate).toBe('2026-10-26')
    // The closed one: out of scope, triaged by the news scan, with the model's reason after the marker the inbox filters on.
    const shut = made.find((l) => l.headline.startsWith('Unclear'))!
    expect(shut).toMatchObject({ status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID, triageReason: 'Closed automatically by the news scan: Too little detail to tell.' })

    const logged = await adminDb().select().from(auditLog).where(inArray(auditLog.entityId, open.map((l) => l.id)))
    expect(logged.map((a) => a.action)).toEqual(['lead.create', 'lead.create'])
    expect(logged.every((a) => a.actorId === null && (a.details as { via: string }).via === 'news_scan')).toBe(true)
    const closing = await adminDb().select().from(auditLog).where(eq(auditLog.entityId, shut.id))
    expect(closing.map((a) => [a.action, a.actorId])).toEqual([
      ['lead.create', null],
      ['lead.out_of_scope', NEWS_SCAN_ACTOR_ID],
    ])

    // A second pass the same morning finds nothing new and asks the model nothing.
    const again = await runNewsScan({ fetchImpl: fakeFetch, client, now: () => new Date('2026-10-27T10:45:00Z') })
    expect(again).toMatchObject({ added: 0, read: 0, leads: 0 })
    expect(client.calls).toHaveLength(4)
  })

  it('with NEWS_SCAN_BING=on, also searches Bing News, and reads its articles at the publisher', async () => {
    process.env.NEWS_SCAN_BING = 'on'
    try {
      const res = await runNewsScan({ fetchImpl: fakeFetch, client: model(), maxLeadsPerDay: 1000, now: () => new Date('2026-10-27T10:10:00Z') })
      expect(res).toMatchObject({ added: 5, read: 5, leads: 3, closed: 1, skipped: 1, feedErrors: [] })
      const found = await rows()
      // The vandalism story: Bing's link to the publisher, the same as GDELT's.
      expect(found.find((r) => r.url === `https://testvilledaily.example/${run}/vandal`)).toMatchObject({ feed: 'bing-1', outlet: 'Testville Daily' })
      const bingOnly = found.find((r) => r.url === `https://bingonly.example/${run}/hijab`)!
      expect(bingOnly).toMatchObject({ status: 'lead', outlet: 'Bing Only News', leadSource: 'news_monitor', feed: 'bing-1' })
      const [lead] = await adminDb().select().from(leads).where(eq(leads.id, bingOnly.leadId!))
      expect(lead).toMatchObject({ source: 'news_monitor', url: `https://bingonly.example/${run}/hijab`, outlet: 'Bing Only News' })
      // Bing is asked for its searches only; the article is read at its publisher, and the internal address never asked.
      expect(asked).toContain(`https://bingonly.example/${run}/hijab`)
      expect(asked.filter((u) => new URL(u).hostname === 'www.bing.com')).toHaveLength(SEARCHES.length)
      expect(asked.some((u) => u.includes('apiclick') || u.includes('169.254.169.254'))).toBe(false)
    } finally {
      delete process.env.NEWS_SCAN_BING
    }
  })

  it('reads the articles it can read in full before Google News headlines, and spends the daily limit on them first', async () => {
    const client = model()
    // A clock a year ahead, so leads made by the other tests are outside its 24 hours.
    const later = () => new Date(Date.now() + 365 * 86_400_000)
    // One morning GDELT is down: Google News (headlines only) and CAIR are found, and the limit leaves no room to read.
    gdeltStatus = 503
    expect(await runNewsScan({ fetchImpl: fakeFetch, client, maxLeadsPerDay: 0, now: later })).toMatchObject({ added: 3, read: 0, stoppedAt: 'daily_limit' })
    // The next pass finds GDELT's unclear article (its vandalism story is the one Google already found), with room for two leads.
    gdeltStatus = 200
    const res = await runNewsScan({ fetchImpl: fakeFetch, client, maxLeadsPerDay: 2, concurrency: 1, now: later })
    // The unclear one is closed without using the limit, which leaves room for a Google News headline.
    expect(res).toMatchObject({ added: 1, leads: 2, closed: 1, stoppedAt: 'daily_limit' })
    // The articles with their own address went first, oldest first, though the Google News ones were found before GDELT's.
    expect(client.calls.slice(0, 2).map((h) => h.replace(` ${run}`, ''))).toEqual(['CAIR condemns threats to Islamic center', 'Unclear report near a mosque'])
    const found = await rows()
    // The Google News headline was looked up in its outlet's news sitemap, which has the publisher's own address: read there in full, and the lead links to it.
    const vandal = found.find((r) => r.url === `https://testvilledaily.example/${run}/vandal`)!
    expect(vandal.status).toBe('lead')
    expect(vandal.assessment?.article).toMatchObject({ from_page: true, found_via: `https://news.google.com/rss/articles/${run}-vandal` })
    expect(vandal.lookup).toMatchObject({ tries: 1, how: 'sitemap', via: `https://news.google.com/rss/articles/${run}-vandal`, searches: 0 })
    expect(vandal.outletSite).toBe('testvilledaily.example')
    // The dinner, found with the vandalism story at the same moment, was read before it (skipped) or waits, unread.
    const dinner = found.find((r) => r.url.endsWith('-dinner'))!
    expect(dinner.status === 'skipped' || (dinner.status === 'pending' && dinner.attempts === 0)).toBe(true)
  })

  it('reads the page a later lookup finds for a Google News headline: the model reads it, and it is a lead once whole', async () => {
    // Its outlet's news sitemap lists the story only from the second lookup on.
    let listed = false
    const story = `https://latetown.example/${run}/late/`
    const lateFetch = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url === 'https://latetown.example/robots.txt') return new Response('User-agent: *\nSitemap: https://latetown.example/news-sitemap.xml\n')
      if (url === 'https://latetown.example/news-sitemap.xml')
        return new Response(
          `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">` +
            (listed ? `<url><loc>${story}</loc><news:news><news:title>Mosque in Latetown vandalized ${run}</news:title></news:news></url>` : '') +
            `</urlset>`,
        )
      if (url.startsWith(`https://latetown.example/${run}/late`)) return new Response(ARTICLE_PAGE)
      return new Response('not found', { status: 404 })
    }) as typeof fetch
    // The model finds its headline alone not the whole article, and its page whole.
    const texts: string[] = []
    const usage = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    const client = {
      beta: {
        messages: {
          parse: (async (params: { system: { text: string }[]; messages: { content: MessageContent }[] }) => {
            if (params.system[0]!.text === MATCH_PROMPT) return { stop_reason: 'end_turn', parsed_output: sameIncident, model: 'claude-opus-5-5', usage }
            const text = messageText(params.messages[0]!.content)
            texts.push(text)
            return { stop_reason: 'end_turn', parsed_output: reading({ complete: text.includes('spray-painted overnight') }), model: 'claude-opus-5-5', usage }
          }) as unknown as ScanClient['beta']['messages']['parse'],
        },
      },
    } as ScanClient
    const [c] = await adminDb()
      .insert(newsCandidates)
      .values({
        url: `https://news.google.com/rss/articles/${run}-late`,
        headline: `Mosque in Latetown vandalized ${run} - Latetown Daily`,
        outlet: 'Latetown Daily',
        outletSite: 'latetown.example',
        feed: 'google-1',
        leadSource: 'news_monitor',
        status: 'pending',
        publishedAt: new Date(Date.now() - 3_600_000),
      })
      .returning()
    const row = async () => (await adminDb().select().from(newsCandidates).where(eq(newsCandidates.id, c!.id)))[0]!
    const pass = () => runNewsScan({ fetchImpl: lateFetch, client, collect: false, concurrency: 1, regroup: false, search: null })
    // The first lookup finds nothing: read from its headline, and held.
    await pass()
    const first = await row()
    expect(first).toMatchObject({ status: 'unread', leadId: null, lookup: expect.objectContaining({ tries: 1, how: null }) })
    expect(texts).toHaveLength(1)
    // The second, once due, finds its page: the model reads it (it is not the page found partial before), whole.
    listed = true
    await adminDb().update(newsCandidates).set({ lookup: { ...first.lookup!, next: new Date(Date.now() - 60_000).toISOString() } }).where(eq(newsCandidates.id, c!.id))
    await pass()
    expect(texts).toHaveLength(2)
    expect(texts[1]).toContain('spray-painted overnight')
    const second = await row()
    expect(second).toMatchObject({ status: 'lead', lookup: expect.objectContaining({ tries: 2, how: 'sitemap' }) })
    expect(second.url.startsWith(`https://latetown.example/${run}/late`)).toBe(true)
    expect(second.assessment).toMatchObject({ complete: true, article: expect.objectContaining({ from_page: true }) })
  })

  it('stops at the day’s limit on model spending: nothing is closed or sent on for it, and the articles wait for tomorrow', async () => {
    const inner = model()
    const kept: SpendRow[] = []
    // $3.15 already spent today: a reading (estimated at 6 cents) would pass $3.20.
    const client = meteredClient(inner as unknown as ModelClient, { job: 'news-scan', limit: 3.2, store: { spentSince: async () => 3.15, record: async (r) => void kept.push(r) } }) as unknown as ScanClient
    const res = await runNewsScan({ fetchImpl: fakeFetch, client, concurrency: 1, now: () => new Date('2026-10-27T10:10:00Z') })
    // Not a failure: the scheduled job stops, and nothing is wrong with the key.
    expect(res).toMatchObject({ ok: true, stoppedAt: 'spend_limit', read: 0, leads: 0, closed: 0, held: 0, aiError: expect.stringMatching(/^daily_limit: /) })
    expect(inner.calls).toEqual([])
    expect(kept).toEqual([])
    const left = await rows()
    expect(left.length).toBeGreaterThan(0)
    for (const r of left) expect(r, r.headline).toMatchObject({ status: 'pending', attempts: 0, leadId: null })
    // Untouched, or (when the limit is reached at the first reading, not at the regrouping before it) put back with why.
    for (const r of left) expect([null, 'Waiting: today’s model spending reached the daily limit ($3.20); read tomorrow.']).toContain(r.note)
    // With room again, they are read.
    const next = await runNewsScan({ fetchImpl: fakeFetch, client: model(), collect: false, now: () => new Date('2026-10-28T10:10:00Z') })
    expect(next).toMatchObject({ ok: true, aiError: null })
    expect(next.read).toBeGreaterThanOrEqual(3)
  })

  it('opens again a lead it had closed by itself once the article, read in full, is relevant; one read again as not relevant stays closed', async () => {
    const closedLead = async (key: string, headline: string) => {
      const url = `https://testvilledaily.example/${run}/${key}`
      const [lead] = await adminDb()
        .insert(leads)
        .values({ source: 'news_monitor', headline, url, status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID, triagedAt: new Date(), triageReason: `${AUTO_CLOSED_REASON_PREFIX}Too little detail to tell.` })
        .returning()
      const [c] = await adminDb().insert(newsCandidates).values({ url, headline, feed: 'google-1', leadSource: 'news_monitor', status: 'pending', leadId: lead!.id }).returning()
      return { lead: lead!, c: c! }
    }
    // Closed once from its headline; its page, read in full now, reports an incident.
    const relevant = await closedLead('reopen', `Mosque in Testville vandalized ${run}`)
    // Closed once, and read again as too unclear: it stays closed.
    const unclear = await closedLead('stays', `Unclear report near a mosque ${run}`)
    const res = await runNewsScan({ fetchImpl: fakeFetch, client: model(), collect: false, concurrency: 1, now: () => new Date('2026-10-27T10:10:00Z') })
    // Both had a lead already: read again, not new leads.
    expect(res).toMatchObject({ read: 2, reread: 2, leads: 0, closed: 1 })

    const leadNow = async (id: string) => (await adminDb().select().from(leads).where(eq(leads.id, id)))[0]!
    const candidateNow = async (id: string) => (await adminDb().select().from(newsCandidates).where(eq(newsCandidates.id, id)))[0]!
    expect(await leadNow(relevant.lead.id)).toMatchObject({ status: 'new', triagedBy: null, triagedAt: null, triageReason: null })
    expect(await candidateNow(relevant.c.id)).toMatchObject({ status: 'lead', leadId: relevant.lead.id })
    const reopened = await adminDb().select().from(auditLog).where(eq(auditLog.entityId, relevant.lead.id))
    expect(reopened.map((a) => [a.action, a.actorId, (a.details as { reread?: boolean }).reread ?? null])).toEqual([['lead.reopened', NEWS_SCAN_ACTOR_ID, true]])

    expect(await leadNow(unclear.lead.id)).toMatchObject({ status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID })
    expect(await candidateNow(unclear.c.id)).toMatchObject({ status: 'closed', leadId: unclear.lead.id })
    const kept = await adminDb().select().from(auditLog).where(eq(auditLog.entityId, unclear.lead.id))
    expect(kept.map((a) => a.action)).toEqual(['lead.reading'])
  })

  it('never creates or publishes a record', async () => {
    const before = await adminDb().select({ n: sql<number>`count(*)::int` }).from(incidents)
    const published = await adminDb().select({ n: sql<number>`count(*)::int` }).from(publishedIncidents)
    await runNewsScan({ fetchImpl: fakeFetch, client: model() })
    expect(await adminDb().select({ n: sql<number>`count(*)::int` }).from(incidents)).toEqual(before)
    expect(await adminDb().select({ n: sql<number>`count(*)::int` }).from(publishedIncidents)).toEqual(published)
  })

  it('skips articles already in the inbox, and flags records in the same place and week', async () => {
    const t = await team()
    const { id } = await wf.saveIncident(t.author, completeDraft({ dateStart: '2026-10-23', stateFips: '26', city: 'Testville' }), 'x')
    await adminDb().insert(leads).values({ source: 'manual', headline: 'Entered by hand', url: `https://www.cair.com/press/${run}-threats` })
    await runNewsScan({ fetchImpl: fakeFetch, client: model() })
    const found = await rows()
    expect(found.some((r) => r.url.includes('-threats'))).toBe(false)
    const vandal = found.find((r) => r.url.includes('/vandal'))!
    expect(vandal.assessment?.possible_duplicates).toContain(id)
  })

  it('stops at the daily lead limit and leaves the rest for the next pass', async () => {
    // A clock a year ahead, so leads made by the other tests are outside its 24 hours.
    const res = await runNewsScan({ fetchImpl: fakeFetch, client: model(), maxLeadsPerDay: 1, concurrency: 1, now: () => new Date(Date.now() + 365 * 86_400_000) })
    expect(res.leads).toBe(1)
    expect(res.stoppedAt).toBe('daily_limit')
    expect(res.remaining).toBeGreaterThan(0)
  })

  it('counts only its own leads against the daily lead limit, not those the research import filed', async () => {
    // A clock a year ahead, so leads made by the other tests are outside its 24 hours.
    const at = Date.now() + 365 * 86_400_000
    // An hour before the pass, the research import filed two leads, each with its source's row as the import writes it (src/server/jobs/research/import.ts).
    const filed: string[] = []
    for (const i of [1, 2]) {
      const [lead] = await adminDb()
        .insert(leads)
        .values({ source: 'research', headline: `Researched incident ${i} ${run}`, url: `https://research.example/${run}/${i}`, createdAt: new Date(at - 3_600_000) })
        .returning({ id: leads.id })
      filed.push(lead!.id)
      await adminDb().insert(newsCandidates).values({ url: `https://research.example/${run}/${i}`, headline: `Researched incident ${i} ${run}`, feed: 'research', leadSource: 'research', status: 'lead', leadId: lead!.id })
    }
    try {
      const res = await runNewsScan({ fetchImpl: fakeFetch, client: model(), maxLeadsPerDay: 1, concurrency: 1, now: () => new Date(at) })
      // Its own limit is whole: it reads, and makes the one lead it may.
      expect(res.leads).toBe(1)
      expect(res.stoppedAt).toBe('daily_limit')
    } finally {
      // Not counted by any later test, whatever it counts (leads are never deleted).
      await adminDb().update(newsCandidates).set({ status: 'skipped' }).where(inArray(newsCandidates.leadId, filed))
    }
  })

  it('retries an article when the model is unavailable, and keeps going when a feed is down', async () => {
    failing = new Set(['Unclear'])
    gdeltStatus = 503
    const res = await runNewsScan({ fetchImpl: fakeFetch, client: model() })
    // Both of GDELT's queries (the second limited to Reuters and AP).
    expect(res.feedErrors).toEqual([
      { feed: 'gdelt', error: 'HTTP 503' },
      { feed: 'gdelt-reuters-ap', error: 'HTTP 503' },
    ])
    expect(res.allFeedsFailed).toBe(false)
    // Without GDELT the Google items are kept; the unclear article came only from GDELT.
    expect(res.added).toBe(3)

    gdeltStatus = 200
    const res2 = await runNewsScan({ fetchImpl: fakeFetch, client: model() })
    // The vandalism story seen yesterday through Google News is not read again from GDELT.
    expect(res2.added).toBe(1)
    expect(res2.retrying).toBe(1)
    expect(res2.read).toBe(1)
    const unclear = (await rows()).find((r) => r.url.includes('unclear'))!
    expect(unclear).toMatchObject({ status: 'pending', attempts: 1, note: 'Overloaded' })

    failing = new Set()
    await runNewsScan({ fetchImpl: fakeFetch, client: model(), collect: false })
    // Read on its second try: judged not relevant, so closed without an editor.
    expect((await rows()).find((r) => r.url.includes('unclear'))).toMatchObject({ status: 'closed', attempts: 2 })
  })

  it('says so when no source can be reached', async () => {
    const offline = (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch
    const res = await runNewsScan({ fetchImpl: offline, client: model() })
    expect(res).toMatchObject({ ok: false, aiError: null, allFeedsFailed: true, added: 0 })
    expect(res.feedErrors.every((e) => e.error === 'fetch failed')).toBe(true)
  })

  it('without an API key, uses the keyword rule', async () => {
    const res = await runNewsScan({ fetchImpl: fakeFetch, client: null })
    expect(res).toMatchObject({ ai: false, model: null })
    const found = await rows()
    const status = (part: string) => found.find((r) => r.url.includes(part))!.status
    expect(status('/vandal')).toBe('lead')
    expect(status('-threats')).toBe('lead')
    expect(status('-dinner')).toBe('skipped')
    expect(found.find((r) => r.url.includes('-dinner'))!.note).toContain('keyword rule')
    const lead = await adminDb().select().from(leads).where(eq(leads.id, found.find((r) => r.url.includes('/vandal'))!.leadId!))
    expect(lead[0]!.status).toBe('new')
  })

  it('stops at a refused key: reads nothing more, sends nothing on unread, uses up no try, and reports it', async () => {
    const refused = refusingModel()
    const res = await runNewsScan({ fetchImpl: fakeFetch, client: refused, concurrency: 1, maxLeadsPerDay: 1000 })
    expect(res).toMatchObject({ ok: false, aiError: 'authentication_error: Invalid bearer token', stoppedAt: 'ai_error', added: 4, read: 0, leads: 0, skipped: 0, failed: 0, remaining: 4 })
    // The first call was refused, and no other article was sent to the model.
    expect(refused.calls).toHaveLength(1)
    const found = await rows()
    expect(found).toHaveLength(4)
    expect(found.every((r) => r.status === 'pending' && r.attempts === 0 && r.leadId === null && r.assessment === null)).toBe(true)
    expect(found.filter((r) => r.note).map((r) => r.note)).toEqual(['Not read yet: the model could not be used (authentication_error: Invalid bearer token).'])
    expect(await adminDb().select().from(leads).where(inArray(leads.url, found.map((r) => r.url)))).toEqual([])

    // A permission refused, with several articles in flight at once: the same.
    const forbidden = await runNewsScan({ fetchImpl: fakeFetch, client: refusingModel(403, 'permission_error', 'Not allowed.'), collect: false, maxLeadsPerDay: 1000 })
    expect(forbidden).toMatchObject({ ok: false, aiError: 'permission_error: Not allowed.', read: 0, leads: 0, remaining: 4 })
    expect((await rows()).every((r) => r.status === 'pending' && r.attempts === 0)).toBe(true)

    // With a working key, the next pass reads them all, each on its first try.
    const next = await runNewsScan({ fetchImpl: fakeFetch, client: model(), collect: false, maxLeadsPerDay: 1000 })
    expect(next).toMatchObject({ ok: true, aiError: null, read: 4, leads: 2, closed: 1, skipped: 1, remaining: 0 })
    expect((await rows()).every((r) => r.attempts === 1 && r.status !== 'pending')).toBe(true)
  })

  it('reads again the articles sent to the inbox unread by a refused key: a lead keeps none it could read only from its headline', async () => {
    // A clock a year ahead, so leads made by the other tests are outside its 24 hours.
    const later = () => new Date(Date.now() + 365 * 86_400_000)
    const relevant = await sentUnread('a', `Mosque in Testville vandalized ${run}`)
    const irrelevant = await sentUnread('b', `Mosque hosts interfaith dinner ${run}`)
    const permission = await sentUnread('d', `Islamic center threatened ${run}`, { note: '403 {"type":"error","error":{"type":"permission_error","message":"Not allowed."}}' })
    const gaveUp = await sentUnread('e', `Hijab pulled from a student ${run}`, { status: 'failed' })
    // Left as they are: a lead an editor has triaged, and a note that is not a refused key.
    const triaged = await sentUnread('c', `Quran burned outside a mosque ${run}`, { triaged: true })
    const declined = await sentUnread('f', `Mosque fire ${run}`, { note: 'The model declined to assess it (general_harms).' })

    // While the key is still refused they are put back once, and wait.
    expect(await runNewsScan({ fetchImpl: fakeFetch, client: refusingModel(), collect: false, concurrency: 1, now: later })).toMatchObject({
      ok: false,
      requeued: 4,
      read: 0,
      reread: 0,
      stoppedAt: 'ai_error',
    })
    expect(await runNewsScan({ fetchImpl: fakeFetch, client: refusingModel(), collect: false, concurrency: 1, now: later })).toMatchObject({ requeued: 0, read: 0 })

    // With a working key, all four are read, each from its Google News headline only (its outlet named no website to look it up in).
    // Nothing is decided from a headline (DECISIONS.md, item 106): the one judged not relevant with confidence is closed with its lead;
    // the others wait, not read in full, and the leads that had them, left with no report read in full, are closed until one is.
    const client = model()
    const res = await runNewsScan({ fetchImpl: fakeFetch, client, collect: false, maxLeadsPerDay: 1, concurrency: 1, now: later })
    expect(res).toMatchObject({ ok: true, requeued: 0, read: 4, reread: 1, leads: 0, held: 3, remaining: 0 })
    expect(client.calls.map((h) => h.replace(` ${run}`, '')).sort()).toEqual(['Hijab pulled from a student', 'Islamic center threatened', 'Mosque hosts interfaith dinner', 'Mosque in Testville vandalized'])

    const now = async (c: { id: string }) => (await adminDb().select().from(newsCandidates).where(eq(newsCandidates.id, c.id)))[0]!
    // Each waits, its reading kept, to be looked up again; its place in a lead was decided from its headline, so it has none now.
    for (const c of [relevant, permission]) {
      expect(await now(c), c.headline).toMatchObject({ status: 'unread', leadId: null, model: 'claude-opus-5-5', attempts: 0, note: expect.stringMatching(/^Not read in full \(.*no longer one of LEAD-[0-9A-F]{8}’s reports\.$/) })
      expect((await now(c)).lookup).toMatchObject({ tries: 1, next: expect.any(String) })
    }
    expect((await now(relevant)).assessment).toMatchObject({ relevance: 'new_incident', state_code: 'MI', city: 'Testville' })
    // The one judged not relevant: its lead closed by the scan.
    expect(await now(irrelevant)).toMatchObject({ status: 'closed', leadId: irrelevant.leadId, model: 'claude-opus-5-5', attempts: 1 })
    expect((await now(irrelevant)).assessment).toMatchObject({ relevance: 'not_relevant', reason: 'A community event, not an incident.' })
    const all = [relevant, irrelevant, permission, gaveUp, triaged, declined]
    const leadRows = await adminDb().select().from(leads).where(inArray(leads.url, all.map((c) => c.url)))
    for (const c of all) expect(leadRows.filter((l) => l.url === c.url), c.headline).toHaveLength(c === gaveUp ? 0 : 1)
    // Their leads: closed by the scan until an article is read in full (the scan opens them again then).
    for (const l of leadRows.filter((r) => [relevant, permission].some((c) => c.leadId === r.id)))
      expect(l).toMatchObject({ status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID, triageReason: NOT_READ_REASON })
    expect(leadRows.find((l) => l.id === irrelevant.leadId)).toMatchObject({ status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID, triageReason: 'Closed automatically by the news scan: A community event, not an incident.' })
    // The article given up on had no lead, and has none now: it waits, its reading kept, to be looked up again.
    expect(await now(gaveUp)).toMatchObject({ status: 'unread', leadId: null, attempts: 0, model: 'claude-opus-5-5', note: expect.stringMatching(/^Not read in full \(/) })
    expect((await now(gaveUp)).lookup).toMatchObject({ tries: 1, how: null })
    expect(await now(triaged)).toMatchObject({ status: 'lead', assessment: null, note: REFUSED })
    expect(await now(declined)).toMatchObject({ status: 'lead', assessment: null, note: 'The model declined to assess it (general_harms).' })
    const logged = await adminDb().select().from(auditLog).where(inArray(auditLog.entityId, [relevant, irrelevant, permission].map((c) => c.leadId!)))
    expect(logged.map((a) => a.action).sort()).toEqual(['lead.out_of_scope', 'lead.out_of_scope', 'lead.out_of_scope', 'lead.reading'])
    expect(logged.filter((a) => (a.details as { reason?: string }).reason === 'not_read_in_full').map((a) => a.entityId).sort()).toEqual([relevant.leadId, permission.leadId].sort())

    // Done once: another pass reads none of them again.
    expect(await runNewsScan({ fetchImpl: fakeFetch, client, collect: false, now: later })).toMatchObject({ requeued: 0, read: 0 })
    expect(client.calls).toHaveLength(4)
  })
})

describe('a pass with a time budget (?budget=85, for calls through Cloudflare)', () => {
  /** Articles waiting to be read, as an earlier pass collected them. */
  async function waiting(n: number) {
    for (let i = 0; i < n; i++) {
      await adminDb()
        .insert(newsCandidates)
        .values({ url: `https://testvilledaily.example/${run}/story-${i}`, headline: `Mosque in Testville vandalized ${run} ${i}`, feed: 'gdelt-1', leadSource: 'news_monitor' })
    }
  }

  /** The stand-in model, keeping the options of every call. */
  function timedModel() {
    const inner = model()
    const options: { timeout?: number; maxRetries?: number }[] = []
    const parse = inner.beta.messages.parse as unknown as (body: unknown, opts: { timeout?: number; maxRetries?: number }) => Promise<unknown>
    return {
      options,
      beta: { messages: { parse: ((body: unknown, opts: { timeout?: number; maxRetries?: number }) => (options.push(opts), parse(body, opts))) as unknown as ScanClient['beta']['messages']['parse'] } },
    }
  }

  it('reads with each call cut to the budget and no SDK retry, and says what still waits', async () => {
    await waiting(2)
    const client = timedModel()
    const started = Date.now()
    const res = await runNewsScan({ fetchImpl: fakeFetch, client, collect: false, budgetMs: 85_000 })
    expect(Date.now() - started).toBeLessThan(85_000)
    expect(res).toMatchObject({ ok: true, read: 2, remaining: 0 })
    expect(client.options.length).toBeGreaterThanOrEqual(2)
    for (const o of client.options) {
      expect(o.maxRetries).toBe(0)
      expect(o.timeout).toBeLessThanOrEqual(45_000)
    }
  })

  it('starts no article that could not end in time, and leaves it for the next pass untried', async () => {
    await waiting(2)
    const client = timedModel()
    const res = await runNewsScan({ fetchImpl: fakeFetch, client, collect: false, budgetMs: BUDGETED_ARTICLE_MS })
    expect(res).toMatchObject({ read: 0, stoppedAt: 'deadline', remaining: 2 })
    expect(client.options).toEqual([])
    expect((await rows()).map((r) => [r.status, r.attempts])).toEqual([
      ['pending', 0],
      ['pending', 0],
    ])
  })
})
