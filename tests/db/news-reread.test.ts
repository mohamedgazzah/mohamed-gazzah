/**
 * Reading again in full (DECISIONS.md, item 103), against stand-ins for GDELT,
 * the publishers' pages and the model: of the open leads read from their
 * Google News headline only, one whose publisher's article GDELT has is read
 * again at the publisher's address and its lead shows it; one GDELT has not is
 * marked and not looked up again; one GDELT did not answer for is looked up
 * again once due; one read again as outside the United States is closed; one
 * whose article the scan has already is not read again. A lead with enough
 * read in full, and a lead an editor triaged, are not looked up.
 */
import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, like } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GET as rereadRoute } from '@/app/api/jobs/news-reread/route'
import { adminDb } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, auditLog, leads, newsCandidates } from '@/db/schema'
import type { NewsAssessment, StoredAssessment } from '@/lib/news-assessment'
import type { SessionUser } from '@/server/admin/session'
import { SYSTEM_PROMPT, type ScanClient } from '@/server/jobs/news/assess'
import { groupKey } from '@/server/jobs/news/groups'
import { rereadLeads, type RereadOptions } from '@/server/jobs/news/reread'
import { NOT_STATED, messageText, type MessageContent } from '../fixtures/news'
import { makeUser } from './helpers'

const TAG = `${randomUUID().replace(/-/g, '').slice(0, 8)}reread`
const NOW = new Date('2026-12-23T12:00:00Z')
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000)

const HEADLINES = {
  somali: `Somali rideshare driver dies after an attack in Minnesota ${TAG}`,
  sentinel: `Minnesota anti Muslim hate is rising this winter ${TAG}`,
  urbana: `Officials condemn threat against Urbana Islamic center ${TAG}`,
  london: `Council condemns email threats sent to mosques in Westminster ${TAG}`,
  vigil: `Hundreds attend a vigil for the rideshare driver in Minneapolis ${TAG}`,
  enough: `Another report of the Plano mosque attack ${TAG}`,
  triaged: `Mosque in Toledo receives a threatening letter ${TAG}`,
}
const OUTLETS: Record<keyof typeof HEADLINES, string> = {
  somali: 'Fictional Courier',
  sentinel: 'The Grand Junction Daily Sentinel',
  urbana: 'Fictional Radio',
  london: 'Fictional Gazette',
  vigil: 'Fictional Courier',
  enough: 'Fictional Wire',
  triaged: 'Fictional Radio',
}
const google = (name: string) => `https://news.google.com/rss/articles/${TAG}-${name}`
const PAGES = {
  somali: `https://fictionalcourier.com/${TAG}/somali-driver-dies`,
  urbana: `https://fictionalradio.com/${TAG}/urbana-threat`,
  london: `https://fictionalgazette.com/${TAG}/westminster-email-threats`,
  // The scan has this article already, found another way.
  vigil: `https://fictionalcourier.com/${TAG}/vigil-for-driver`,
}

const page = (paragraphs: string[], siteName: string) =>
  `<html><head><meta property="og:site_name" content="${siteName}"></head><body><article>${paragraphs.map((p) => `<p>${p}</p>`).join('')}</article></body></html>`
const body = (what: string) => [
  `${what} (${TAG}). Police said they are investigating, and community leaders asked for calm while the investigation continues.`,
  'Officials said more details would be released once the investigation allows, and asked anyone with information to come forward.',
]

/** GDELT's lookups asked, by the headline's first words; GDELT answers the Urbana lookup only once `urbanaAnswers`. */
let lookups: string[] = []
let urbanaAnswers = false

const fakeFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input instanceof Request ? input.url : input))
  if (url.hostname === 'api.gdeltproject.org') {
    const query = url.searchParams.get('query') ?? ''
    lookups.push(query)
    const result = (name: keyof typeof PAGES) => Response.json({ articles: [{ url: PAGES[name], title: HEADLINES[name], domain: new URL(PAGES[name]).hostname, seendate: '20261212T140000Z' }] })
    if (query.includes('Somali rideshare driver')) return result('somali')
    if (query.includes('email threats sent')) return result('london')
    if (query.includes('vigil for the rideshare')) return result('vigil')
    if (query.includes('Urbana Islamic center')) return urbanaAnswers ? result('urbana') : new Response('Please limit requests', { status: 429 })
    return Response.json({ articles: [] })
  }
  if (url.href === PAGES.somali) return new Response(page(body('A Somali rideshare driver died days after he was attacked in Minneapolis, Minnesota'), 'Fictional Courier'))
  if (url.href === PAGES.london) return new Response(page(body('A council in Westminster, London, condemned email threats sent to mosques in the borough'), 'Fictional Gazette'))
  if (url.href === PAGES.vigil) return new Response(page(body('Hundreds attended a vigil in Minneapolis for the rideshare driver'), 'Fictional Courier'))
  if (url.href === PAGES.urbana) return new Response(page(body('Officials condemned a threat against an Islamic center in Urbana, Illinois'), 'Fictional Radio'))
  return new Response('not found', { status: 404 })
}) as typeof fetch

const reading = (over: Partial<NewsAssessment> = {}): NewsAssessment => ({
  ...NOT_STATED,
  relevance: 'new_incident',
  confidence: 'low',
  reason: 'Headline only.',
  incident_date: null,
  date_precision: null,
  city: null,
  state_code: null,
  incident_types: [],
  target_type: null,
  bias_indicators: [],
  severity: null,
  legal_status: null,
  legal_status_date: null,
  hate_crime_charged: 'unknown',
  summary: `A headline about an incident (${TAG}).`,
  person_names: [],
  public_title: '',
  public_summary: [],
  ...over,
})

const headlineOnly = (outlet: string, over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...reading(),
  possible_duplicates: [],
  article: { outlet, title: null, published_date: '2026-12-12', author: null, wire: null, from_page: false },
  ...over,
})

/** The stand-in model: the article's page, read in full, says where it happened. */
function model(): ScanClient & { reads: string[] } {
  const reads: string[] = []
  const usage = { input_tokens: 3000, output_tokens: 600, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 }
  return {
    reads,
    beta: {
      messages: {
        parse: (async (params: { system: { text: string }[]; messages: { content: MessageContent }[] }) => {
          expect(params.system[0]!.text).toBe(SYSTEM_PROMPT)
          const text = messageText(params.messages[0]!.content)
          const headline = /Headline: (.*)/.exec(text)![1]!
          reads.push(headline)
          expect(text).toContain('Police said they are investigating')
          const out = headline.includes('Westminster')
            ? reading({ outside_us: true, confidence: 'high', reason: 'Threats to mosques in London, outside the United States.', summary: 'A London council condemned email threats to mosques.' })
            : headline.includes('Urbana')
              ? reading({ confidence: 'medium', city: 'Urbana', state_code: 'IL', incident_types: ['THRT'], target_type: 'mosque_islamic_center', summary: 'Officials condemned a threat against an Islamic center in Urbana.' })
              : reading({
                  confidence: 'high',
                  reason: 'A Somali man died after an attack in Minneapolis.',
                  incident_date: '2026-11-28',
                  date_precision: 'day',
                  city: 'Minneapolis',
                  state_code: 'MN',
                  incident_types: ['HOM'],
                  target_type: 'individual',
                  severity: 5,
                  deaths: 1,
                  summary: 'A Somali rideshare driver died days after he was attacked in Minneapolis.',
                })
          return { stop_reason: 'end_turn', parsed_output: out, model: 'claude-opus-5-5', usage }
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
}

const EARLIER_USAGE = { input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }

/** A lead the scan made, with its articles (Google News items read from their headline, unless given as read in full). */
async function scanLead(name: keyof typeof HEADLINES, opts: { full?: number; triagedBy?: string } = {}) {
  const db = adminDb()
  const outlet = OUTLETS[name]
  const [lead] = await db
    .insert(leads)
    .values({ source: 'news_monitor', headline: `${HEADLINES[name]} - ${outlet}`, url: google(name), outlet, triagedBy: opts.triagedBy ?? null, triagedAt: opts.triagedBy ? new Date() : null })
    .returning()
  const insert = (url: string, headline: string, assessment: StoredAssessment) =>
    db
      .insert(newsCandidates)
      .values({ url, headline, outlet, publishedAt: new Date('2026-12-12T14:00:00Z'), feed: 'google-1', leadSource: 'news_monitor', status: 'lead', assessment, model: 'claude-opus-5-5', usage: EARLIER_USAGE, leadId: lead!.id, assessedAt: new Date() })
      .returning()
  const [candidate] = await insert(google(name), `${HEADLINES[name]} - ${outlet}`, headlineOnly(outlet))
  for (let i = 0; i < (opts.full ?? 0); i++)
    await insert(`https://fictionalwire.com/${TAG}/${name}-${i}`, `${HEADLINES[name]} (${i})`, headlineOnly(outlet, { article: { outlet: `Wire ${i}`, title: 'A report', published_date: '2026-12-12', author: null, wire: null, from_page: true } }))
  return { lead: lead!, candidate: candidate! }
}

let editor: SessionUser
const made: Record<string, Awaited<ReturnType<typeof scanLead>>> = {}
const mine = () => Object.values(made).map((m) => m.lead.id)

const run = (opts: Partial<RereadOptions> & { client: ScanClient }) =>
  rereadLeads({
    model: 'claude-opus-5-5',
    now: () => NOW,
    endBy: Date.now() + 60_000,
    limits: { timeoutMs: 10_000, maxRetries: 0 },
    fetchImpl: fakeFetch,
    gapMs: 0,
    maxGapMs: 0,
    gdeltTimeoutMs: 5_000,
    pageTimeoutMs: 5_000,
    readReserveMs: 5_000,
    concurrency: 1,
    leadIds: mine(),
    ...opts,
  })

const candidate = async (id: string) => (await adminDb().select().from(newsCandidates).where(eq(newsCandidates.id, id)))[0]!
const lead = async (id: string) => (await adminDb().select().from(leads).where(eq(leads.id, id)))[0]!

beforeAll(async () => {
  editor = await makeUser('editor', `Reread editor ${TAG}`)
  for (const name of ['somali', 'sentinel', 'urbana', 'london', 'vigil'] as const) made[name] = await scanLead(name)
  made.enough = await scanLead('enough', { full: 3 })
  made.triaged = await scanLead('triaged', { triagedBy: editor.id })
  // The vigil's own article, which the scan found another way.
  await adminDb()
    .insert(newsCandidates)
    .values({ url: PAGES.vigil, headline: HEADLINES.vigil, outlet: 'Fictional Courier', feed: 'gdelt-1', leadSource: 'news_monitor', status: 'skipped', note: 'Found another way.' })
})

// This file's leads, closed by an editor once it is done, so no other file's pass reads or sorts them.
afterAll(async () => {
  const db = adminDb()
  const rows = await db.select({ leadId: newsCandidates.leadId }).from(newsCandidates).where(like(newsCandidates.url, `%${TAG}%`))
  const ids = [...new Set(rows.map((r) => r.leadId).filter((id): id is string => !!id))]
  if (ids.length) await db.update(leads).set({ status: 'out_of_scope', triagedBy: editor.id, triagedAt: new Date(), triageReason: 'A test lead, closed.' }).where(and(inArray(leads.id, ids), eq(leads.status, 'new')))
})

describe('reading again in full', () => {
  it('lists what it would look up in a dry run, and changes nothing', async () => {
    lookups = []
    const client = model()
    const r = await run({ client, dryRun: true })
    expect(r.queued).toBe(5)
    expect(Object.keys(r.byLead!).sort()).toEqual(['somali', 'sentinel', 'urbana', 'london', 'vigil'].map((n) => groupKey(made[n]!.lead.id)).sort())
    expect(lookups).toEqual([])
    expect(client.reads).toEqual([])
    expect((await candidate(made.somali!.candidate.id)).assessment?.reread).toBeUndefined()
  })

  it('reads the articles GDELT finds at their publisher’s address, and marks those it does not', async () => {
    lookups = []
    const client = model()
    const r = await run({ client })
    expect(r).toMatchObject({ queued: 5, looked: 5, read: 2, notFound: 1, noAnswer: 1, sameArticle: 1, failed: 0, setupError: null })
    // Read: the driver's article and the London one; not the vigil's, which the scan had already.
    expect(client.reads.sort()).toEqual([HEADLINES.london, HEADLINES.somali].sort())

    // The driver's article: at its publisher's address, with the publisher's headline, read in full, and its lead shows it.
    const somali = await candidate(made.somali!.candidate.id)
    expect(somali).toMatchObject({ url: PAGES.somali, headline: HEADLINES.somali, status: 'lead', leadId: made.somali!.lead.id, note: 'Read again in full, from its publisher’s own page, found through GDELT.' })
    expect(somali.assessment).toMatchObject({ state_code: 'MN', city: 'Minneapolis', confidence: 'high', reread: { outcome: 'read', tries: 1, at: NOW.toISOString() } })
    expect(somali.assessment?.article).toMatchObject({ outlet: 'Fictional Courier', from_page: true, found_via: google('somali') })
    // What it cost is added to what its first reading cost.
    expect(somali.usage).toMatchObject({ input_tokens: 3500, output_tokens: 700, cache_read_input_tokens: 9000 })
    expect(await lead(made.somali!.lead.id)).toMatchObject({ status: 'new', url: PAGES.somali, headline: HEADLINES.somali, outlet: 'Fictional Courier', triagedBy: null })

    // GDELT has no article with the sentinel's headline: its reading stays, marked, as GDELT said.
    const sentinel = await candidate(made.sentinel!.candidate.id)
    expect(sentinel).toMatchObject({ url: google('sentinel'), status: 'lead' })
    expect(sentinel.assessment).toMatchObject({ confidence: 'low', article: { from_page: false }, reread: { outcome: 'not_found', tries: 1, why: 'GDELT has no article with this headline' } })
    // GDELT did not answer for Urbana's: looked up again later.
    expect((await candidate(made.urbana!.candidate.id)).assessment?.reread).toMatchObject({ outcome: 'no_answer', tries: 1, why: 'GDELT did not answer (HTTP 429)' })
    // The vigil's: the scan has the publisher's article already, so it is not read again, nor moved.
    const vigil = await candidate(made.vigil!.candidate.id)
    expect(vigil).toMatchObject({ url: google('vigil'), status: 'lead' })
    expect(vigil.assessment?.reread).toMatchObject({ outcome: 'same_article' })

    // Read again, the London one is outside the United States: closed as the scan closes one.
    expect(await lead(made.london!.lead.id)).toMatchObject({ status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID })
    expect(r.closed).toBeGreaterThanOrEqual(1)

    // A lead with three read in full, and one an editor triaged, are not looked up.
    expect(lookups.some((q) => q.includes('Plano mosque attack') || q.includes('Toledo'))).toBe(false)
    expect((await candidate(made.enough!.candidate.id)).assessment?.reread).toBeUndefined()
    expect((await candidate(made.triaged!.candidate.id)).assessment?.reread).toBeUndefined()

    // The run, in the audit log.
    const [entry] = await adminDb().select().from(auditLog).where(eq(auditLog.action, 'inbox.reread')).orderBy(desc(auditLog.id)).limit(1)
    expect(entry!.details).toMatchObject({ via: 'news_scan', read: 2, notFound: 1, noAnswer: 1, sameArticle: 1, remaining: 0, later: 1 })
    expect((entry!.details as { articles: { candidate: string; outcome: string; after?: { state: string } }[] }).articles).toEqual(
      expect.arrayContaining([expect.objectContaining({ candidate: made.somali!.candidate.id, outcome: 'read', after: expect.objectContaining({ state: 'MN' }) })]),
    )
  })

  it('looks up again an article GDELT did not answer for only once due, and nothing else again', async () => {
    lookups = []
    urbanaAnswers = true
    const client = model()
    const soon = await run({ client, now: () => minutes(5) })
    expect(soon).toMatchObject({ queued: 0, looked: 0, read: 0, later: 1 })
    expect(lookups).toEqual([])

    const due = await run({ client, now: () => minutes(31) })
    expect(due).toMatchObject({ queued: 1, looked: 1, read: 1, later: 0 })
    expect(client.reads).toEqual([HEADLINES.urbana])
    const urbana = await candidate(made.urbana!.candidate.id)
    expect(urbana).toMatchObject({ url: PAGES.urbana, headline: HEADLINES.urbana })
    expect(urbana.assessment).toMatchObject({ state_code: 'IL', reread: { outcome: 'read', tries: 2 } })
  })
})

describe('the web search trial', () => {
  it('searches with the model asked for, only one whose list prices are known, for the articles it is given', async () => {
    const saved = { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, NEWS_SCAN_AI: process.env.NEWS_SCAN_AI }
    // A client is made but never called: no article asked for exists, so nothing is searched for.
    process.env.ANTHROPIC_API_KEY = 'test-key'
    delete process.env.NEWS_SCAN_AI
    const call = (query: string, secret = process.env.CRON_SECRET) =>
      rereadRoute(new Request(`http://localhost/api/jobs/news-reread?${query}`, { headers: { authorization: `Bearer ${secret}` } }))
    try {
      const missing = randomUUID()
      const asked = await call(`trial=1&ids=${missing}&model=claude-haiku-5-5`)
      expect(asked.status).toBe(200)
      expect(await asked.json()).toMatchObject({
        ok: true,
        trial: true,
        model: 'claude-haiku-5-5',
        rows: [],
        skipped: [{ candidate: missing, why: 'no such article' }],
        totals: { looked: 0, cost: 0 },
      })
      const unpriced = await call(`trial=1&ids=${missing}&model=another-model`)
      expect(unpriced.status).toBe(400)
      expect(await unpriced.json()).toMatchObject({ ok: false, error: expect.stringContaining('list prices') })
      expect((await call('trial=1&ids=not-an-id&model=claude-haiku-5-5')).status).toBe(400)
      // The outlets' domains, one per id in their order, or nothing for one.
      const other = randomUUID()
      const withSites = await call(`trial=1&ids=${missing},${other}&domains=nj.com,&model=claude-haiku-5-5`)
      expect(withSites.status).toBe(200)
      expect((await withSites.json()).skipped).toHaveLength(2)
      expect((await call(`trial=1&ids=${missing},${other}&domains=nj.com`)).status).toBe(400)
      expect((await call(`trial=1&ids=${missing}&domains=not a domain`)).status).toBe(400)
      expect((await call(`trial=1&ids=${missing}`, 'wrong')).status).toBe(401)
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    }
  })
})
