/**
 * More coverage for records from news reports (DECISIONS.md, items 93–95),
 * against stand-in news searches, article pages, Bluesky and model: further
 * reports of an incident the scan published are added to it (V2 with two
 * independent outlets), records a person reviewed get an update lead instead,
 * the database allows nothing else, readings that are not relevant are closed
 * without an editor, and the backfill runs in chunks under its own limits. A
 * later report that dates an official finding adds it to such a record, and
 * nothing else new (DECISIONS.md, item 97).
 */
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { adminDb, withActor } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, auditLog, incidents, leads, legalEvents, newsBackfills, newsCandidates, publications, publishedIncidents, sources } from '@/db/schema'
import { LEGAL_EVENT_META, type LegalEventType } from '@/db/enums'
import { AUTO_PUBLISHED_CHANGE_NOTE, autoUpdatedChangeNote } from '@/lib/auto-publish'
import { todayIso } from '@/lib/format'
import { AUTO_CLOSED_REASON_PREFIX, type NewsAssessment, type StoredAssessment } from '@/lib/news-assessment'
import { independentOutlets, sourcePublisher } from '@/lib/news-sources'
import { lintSummary } from '@/lib/summary'
import * as wf from '@/server/admin/incidents'
import { MATCH_PROMPT, type SameIncident, type ScanClient } from '@/server/jobs/news/assess'
import { runBackfillChunk } from '@/server/jobs/news/backfill'
import { closeAutoClosable, runNewsScan } from '@/server/jobs/news/scan'
import { getIncident } from '@/server/public/incidents'
import { GET as backfillRoute } from '@/app/api/jobs/news-backfill/route'
import { NOT_STATED, messageText, type MessageContent } from '../fixtures/news'
import { CHECKLIST_ALL, asApp, asOwner, completeDraft, rejectionCode, team } from './helpers'

type Article = { key: string; title: string; host: string; reading: NewsAssessment; page?: string; seen?: string; unreadable?: boolean }

let run = ''
/** The articles the stand-in news index lists, by GDELT window day (YYYYMMDD) for a backfill, or 'now'. */
let world: Article[] = []
/** What the stand-in model answers when asked whether an article reports a record already here, by headline. */
let sameIncident: (headline: string) => SameIncident | Promise<SameIncident>
/** The Bluesky posts the followed account has made. */
let posts: { rkey: string; text: string; at: string; link?: { uri: string; title: string } }[] = []
/** A clock tests can move (the backfill's chunks). */
let clock = Date.now()

const NONE: SameIncident = { same_incident_as: 'none', confidence: 'low', reason: 'Different incidents.', supported_sentences: [], new_information: false }
const same = (id: string, over: Partial<SameIncident> = {}): SameIncident => ({ same_incident_as: id, confidence: 'high', reason: 'The same mosque on the same night.', supported_sentences: [1], new_information: false, ...over })

/** A reading that passes every check, for a mosque in a town of its own (Vermont), so other tests' records are no duplicates. */
const publishable = (town: string, date: string, over: Partial<NewsAssessment> = {}): NewsAssessment => ({
  ...NOT_STATED,
  relevance: 'new_incident',
  confidence: 'high',
  reason: 'A mosque was spray-painted with an anti-Muslim slur.',
  incident_date: date,
  date_precision: 'day',
  city: town,
  state_code: 'VT',
  incident_types: ['VAND'],
  target_type: 'mosque_islamic_center',
  bias_indicators: ['slur'],
  severity: 2,
  legal_status: 'under_investigation',
  legal_status_date: date,
  hate_crime_charged: 'unknown',
  summary: `Imam Jane Doe found the mosque in ${town} spray-painted with a slur.`,
  person_names: ['Imam Jane Doe'],
  public_title: `Mosque in ${town}, Vermont, spray-painted with an anti-Muslim slur`,
  public_summary: [`A mosque in ${town} was spray-painted overnight with an anti-Muslim slur, police said.`, 'Police said they are investigating.'],
  ...over,
})

const PARAGRAPHS = [
  'Police in the town said the front wall of the mosque was spray-painted overnight with an anti-Muslim slur.',
  'Members of the congregation found the graffiti before morning prayers and called the police department.',
  'Investigators said they were reviewing camera footage from nearby businesses and asked witnesses to come forward.',
]
const page = (opts: { site?: string; dateline?: string } = {}) =>
  `<html><head>${opts.site ? `<meta property="og:site_name" content="${opts.site}">` : ''}<meta property="article:published_time" content="2026-09-11T08:00:00Z"></head><body><article>${PARAGRAPHS.map((p, i) => `<p>${i === 0 && opts.dateline ? `${opts.dateline} ` : ''}${p}</p>`).join('')}</article></body></html>`

const url = (a: Pick<Article, 'host' | 'key'>) => `https://${a.host}/${run}/${a.key}`

const fakeFetch = (async (input: string | URL | Request) => {
  const href = String(input instanceof Request ? input.url : input)
  const u = new URL(href)
  if (u.hostname === 'api.gdeltproject.org') {
    // A backfill asks for a window; only articles seen that day are listed.
    const start = u.searchParams.get('startdatetime')?.slice(0, 8)
    const list = world.filter((w) => (start ? w.seen === start : !w.seen))
    return Response.json({ articles: u.searchParams.get('query')!.includes('domainis:') ? [] : list.map((w) => ({ url: url(w), title: w.title, domain: w.host, seendate: `${w.seen ?? '20260911'}T140000Z` })) })
  }
  if (u.hostname === 'public.api.bsky.app')
    return Response.json({
      feed: posts.map((p) => ({
        post: {
          uri: `at://did:plc:cairtest/app.bsky.feed.post/${p.rkey}`,
          author: { did: 'did:plc:cairtest', handle: 'cair.com', displayName: 'CAIR National' },
          record: { text: p.text, createdAt: p.at },
          ...(p.link ? { embed: { $type: 'app.bsky.embed.external#view', external: { uri: p.link.uri, title: p.link.title, description: '' } } } : {}),
        },
      })),
    })
  if (u.hostname === 'news.google.com' || u.hostname === 'www.cair.com') return new Response('<rss version="2.0"><channel></channel></rss>')
  const w = world.find((x) => href === url(x))
  if (w?.unreadable) return new Response('Subscribe to read', { status: 403 })
  if (w) return new Response(w.page ?? page())
  return new Response('not found', { status: 404 })
}) as typeof fetch

function model(): ScanClient & { calls: number } {
  const client = {
    calls: 0,
    beta: {
      messages: {
        parse: (async (params: { system: { text: string }[]; messages: { content: MessageContent }[] }) => {
          client.calls += 1
          const usage = { input_tokens: 100, output_tokens: 80, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 }
          const headline = /Headline: (.*)/.exec(messageText(params.messages[0]!.content))![1]!
          if (params.system[0]!.text === MATCH_PROMPT) return { stop_reason: 'end_turn', parsed_output: await sameIncident(headline), model: 'claude-opus-5-5', usage }
          const fromPost = posts.find((p) => headline.includes(p.text.slice(0, 40)))
          const w = world.find((x) => x.title === headline) ?? (fromPost ? { reading: statementReading } : null)
          return { stop_reason: 'end_turn', parsed_output: w!.reading, model: 'claude-opus-5-5', usage }
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
  return client
}
let statementReading: NewsAssessment

const scan = (over: Parameters<typeof runNewsScan>[0] = {}) =>
  runNewsScan({ fetchImpl: fakeFetch, client: model(), autopublish: true, maxAutoPublishPerDay: 1000, maxLeadsPerDay: 1000, concurrency: 1, gdelt: { gapMs: 0 }, sort: false, ...over })

const town = () => `Covertown ${randomUUID().slice(0, 6)}`

async function candidate(key: string) {
  return (await adminDb().select().from(newsCandidates).where(sql`${newsCandidates.url} LIKE ${`%${run}/${key}`}`))[0]!
}

/** One record published by the scan from outlet-a.example. */
async function publishOne(place: string, date = '2026-09-10', pageOpts: Parameters<typeof page>[0] = {}, host = 'outlet-a.example') {
  world = [{ key: 'first', title: `Mosque spray-painted with slur ${run}`, host, reading: publishable(place, date), page: page(pageOpts) }]
  const res = await scan()
  expect(res.published).toBe(1)
  return res.publishedRecords[0]!.id
}

beforeEach(async () => {
  run = `cov${randomUUID().slice(0, 8)}`
  world = []
  posts = []
  sameIncident = () => NONE
  clock = Date.now()
  delete process.env.NEWS_SCAN_BLUESKY_ACCOUNTS
  // Each test reads only its own articles, and starts without a backfill under way.
  await adminDb().update(newsCandidates).set({ status: 'skipped' }).where(inArray(newsCandidates.status, ['pending', 'working']))
  await adminDb().update(newsBackfills).set({ phase: 'done', leaseUntil: null }).where(sql`${newsBackfills.phase} <> 'done'`)
})

describe('adding further reports to a record the scan published', () => {
  it('adds another outlet’s report as source [2], cites it, and makes the record independently reported (V2)', async () => {
    const place = town()
    const id = await publishOne(place)
    expect((await getIncident(id))?.verificationLevel).toBe('V1')

    world = [{ key: 'second', title: `Slur painted on mosque wall ${run}`, host: 'outlet-b.example', reading: publishable(place, '2026-09-10'), page: page({ site: 'Outlet B News' }) }]
    sameIncident = () => same(id, { supported_sentences: [1] })
    const res = await scan()
    expect(res).toMatchObject({ attached: 1, published: 0, leads: 0, closed: 0 })
    const [src] = await adminDb().select().from(sources).where(and(eq(sources.incidentId, id), eq(sources.position, 2)))
    expect(res.updatedRecords).toEqual([{ id, sourceIds: [src!.id] }])

    // The article: added, with no lead of its own.
    const c = await candidate('second')
    expect(c).toMatchObject({ status: 'attached', leadId: null, note: `Added as source [2] of ${id}, now independently reported (V2).` })
    expect(c.assessment?.match).toMatchObject({ incident_id: id, confidence: 'high', outcome: 'attached', candidates: [id] })

    // The public record: still labelled, now V2, the new source complete and cited where it reports the same.
    const pub = (await getIncident(id))!
    expect(pub).toMatchObject({ autoPublished: true, verificationLevel: 'V2', sourceCount: 2 })
    expect(pub.sources[1]).toMatchObject({ n: 2, url: url({ host: 'outlet-b.example', key: 'second' }), outlet: 'Outlet B News', title: `Slur painted on mosque wall ${run}`, published_date: '2026-09-11', source_type: 'news', accessed_date: todayIso() })
    expect(pub.summary).toMatch(/police said\.\[1\]\[2\] Police said they are investigating\.\[1\]$/)
    expect(lintSummary(pub.summary, 2)).toEqual([])
    expect(pub.changeLog.map((e) => e.note)).toEqual([
      AUTO_PUBLISHED_CHANGE_NOTE,
      'Updated automatically: A further news report was added as a source; with two or more independent news outlets among its sources, the record is now independently reported (V2). Not yet reviewed by an editor.',
    ])
    expect(pub.changeLog[1]).toMatchObject({ action: 'updated', changed_fields: ['sources', 'summary', 'verification_level'] })
    expect(JSON.stringify(pub)).not.toContain('Doe')

    // By the news scan's account, with no review, and in the audit log.
    const [snap] = await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, id))
    expect(snap).toMatchObject({ autoPublished: true, approvedReviewId: null, publishedBy: NEWS_SCAN_ACTOR_ID, revision: 2 })
    const logged = await adminDb().select().from(auditLog).where(and(eq(auditLog.entityId, id), inArray(auditLog.action, ['incident.source_added', 'incident.auto_updated'])))
    expect(logged.map((a) => [a.action, a.actorId]).sort()).toEqual([
      ['incident.auto_updated', NEWS_SCAN_ACTOR_ID],
      ['incident.source_added', NEWS_SCAN_ACTOR_ID],
    ])
    const [inc] = await adminDb().select().from(incidents).where(eq(incidents.id, id))
    expect(inc).toMatchObject({ workflowStatus: 'published', verificationLevel: 'V2' })
    expect(inc!.editorNotes).toContain('Source [2] added automatically by the news scan')
  })

  it('counts a wire story once, however many outlets carry it', async () => {
    const place = town()
    // An Associated Press story on a local site, then the same story on AP's own site.
    const id = await publishOne(place, '2026-09-10', { dateline: 'MONTPELIER, Vt. (AP) —' }, 'local-tv.example')
    const [first] = await adminDb().select().from(sources).where(eq(sources.incidentId, id))
    expect(first).toMatchObject({ claimAttribution: 'Associated Press' })
    world = [{ key: 'ap', title: `Vermont mosque defaced ${run}`, host: 'apnews.com', reading: publishable(place, '2026-09-10') }]
    sameIncident = () => same(id)
    expect(await scan()).toMatchObject({ attached: 1 })
    expect(await getIncident(id)).toMatchObject({ verificationLevel: 'V1', sourceCount: 2 })
    // A third outlet with its own reporting makes two.
    world = [{ key: 'own', title: `Mosque graffiti under investigation ${run}`, host: 'vtdigger-test.example', reading: publishable(place, '2026-09-10') }]
    expect(await scan()).toMatchObject({ attached: 1 })
    expect(await getIncident(id)).toMatchObject({ verificationLevel: 'V2', sourceCount: 3 })
  })

  it('leaves an update lead naming the record, and never changes it, when a person has reviewed it', async () => {
    const t = await team()
    const place = town()
    const { id } = await wf.saveIncident(t.author, completeDraft({ dateStart: '2026-09-10', stateFips: '50', city: place }), 'x')
    await wf.submitForReview(t.author, id)
    await wf.reviewIncident(t.reviewer, id, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(t.senior, id, 'x')
    const before = (await getIncident(id))!

    world = [{ key: 'report', title: `Mosque spray-painted, police say ${run}`, host: 'outlet-c.example', reading: publishable(place, '2026-09-10'), page: page({ site: 'Outlet C' }) }]
    sameIncident = () => same(id)
    const res = await scan()
    expect(res).toMatchObject({ attached: 0, published: 0, leads: 1 })
    const c = await candidate('report')
    expect(c.status).toBe('lead')
    expect(c.note).toBe(`Reports ${id}; not added to it by itself: a person has reviewed or edited the record, so an editor adds it.`)
    expect(c.assessment?.match).toMatchObject({ incident_id: id, outcome: 'update' })
    const [lead] = await adminDb().select().from(leads).where(eq(leads.id, c.leadId!))
    // Open for the editors, with the record to update and the article's details filled in.
    expect(lead).toMatchObject({ status: 'new', incidentId: null, matchedIncidentId: id, outlet: 'Outlet C', publishedDate: '2026-09-11', url: url({ host: 'outlet-c.example', key: 'report' }) })
    expect(await getIncident(id)).toEqual(before)
  })

  it('leaves an update lead when a person has edited a record the scan published', async () => {
    const t = await team()
    const place = town()
    const id = await publishOne(place)
    const { draft } = (await wf.loadDraft(id))!
    await wf.saveIncident(t.author, { ...draft, lat: 44.26, lng: -72.58 }, 'placed on the map')
    world = [{ key: 'b', title: `Second report on mosque ${run}`, host: 'outlet-b.example', reading: publishable(place, '2026-09-10') }]
    sameIncident = () => same(id)
    expect(await scan()).toMatchObject({ attached: 0, leads: 1 })
    const c = await candidate('b')
    const [lead] = await adminDb().select().from(leads).where(eq(leads.id, c.leadId!))
    expect(lead).toMatchObject({ status: 'new', matchedIncidentId: id })
    expect((await getIncident(id))?.sourceCount).toBe(1)
  })

  it('adds nothing on an unsure answer, a case update or a name in the headline, and says why', async () => {
    const place = town()
    const id = await publishOne(place)
    world = [
      { key: 'medium', title: `Possibly the same mosque ${run}`, host: 'b.example', reading: publishable(place, '2026-09-10') },
      { key: 'low', title: `Another mosque story ${run}`, host: 'c.example', reading: publishable(place, '2026-09-10') },
      { key: 'update', title: `Man arrested in mosque vandalism ${run}`, host: 'd.example', reading: publishable(place, '2026-09-10', { relevance: 'case_update', legal_status: 'arrested', legal_status_date: '2026-09-12' }) },
      { key: 'named', title: `Jane Doe speaks after mosque vandalized ${run}`, host: 'e.example', reading: publishable(place, '2026-09-10') },
    ]
    sameIncident = (h) => (h.includes('Possibly') ? same(id, { confidence: 'medium' }) : h.includes('Another') ? same(id, { confidence: 'low' }) : same(id))
    const res = await scan()
    expect(res).toMatchObject({ attached: 0, published: 0, leads: 4 })
    const leadOf = async (key: string) => (await adminDb().select().from(leads).where(eq(leads.id, (await candidate(key)).leadId!)))[0]!
    expect(await leadOf('medium')).toMatchObject({ matchedIncidentId: id, status: 'new' })
    expect((await candidate('medium')).note).toContain('the match is medium confidence')
    // Too unsure to name a record: an ordinary lead, the records it was compared with listed as possible duplicates.
    expect(await leadOf('low')).toMatchObject({ matchedIncidentId: null })
    expect((await candidate('low')).assessment).toMatchObject({ possible_duplicates: [id], match: { incident_id: null, outcome: 'none' } })
    expect((await candidate('update')).note).toContain('new development in the case, for an editor to add')
    expect(await leadOf('update')).toMatchObject({ matchedIncidentId: id })
    expect((await candidate('named')).note).toContain('names a person')
    expect((await getIncident(id))?.sourceCount).toBe(1)
  })

  it('decides nothing from a report it could not read in full, of a record or not: it waits, to be looked up again', async () => {
    const place = town()
    const id = await publishOne(place)
    world = [{ key: 'paywall', title: `Mosque defaced overnight ${run}`, host: 'paywalled.example', reading: publishable(place, '2026-09-10'), unreadable: true }]
    sameIncident = () => same(id)
    // Not closed as a duplicate of the record from its snippet, nor sent to the editors (DECISIONS.md, item 106).
    expect(await scan()).toMatchObject({ attached: 0, closed: 0, leads: 0, held: 1 })
    const c = await candidate('paywall')
    expect(c).toMatchObject({ status: 'unread', leadId: null, attempts: 0, note: expect.stringMatching(/^Not read in full \(its page could not be read/) })
    expect(c.lookup).toMatchObject({ tries: 1, next: expect.any(String) })
    expect((await getIncident(id))?.sourceCount).toBe(1)
    // A second pass the same day reads it again only once its lookup is due, tomorrow.
    expect(await scan()).toMatchObject({ read: 0, held: 0 })
    // One that reports something new (an arrest, say) waits too: no lead is made from a snippet.
    world = [{ key: 'paywall2', title: `Arrest in mosque defacing ${run}`, host: 'paywalled.example', reading: publishable(place, '2026-09-10'), unreadable: true }]
    sameIncident = () => same(id, { new_information: true })
    expect(await scan()).toMatchObject({ closed: 0, leads: 0, held: 1 })
    expect(await candidate('paywall2')).toMatchObject({ status: 'unread', leadId: null })
  })

  it('adds a report to the record another article published a moment before, in the same pass', async () => {
    const place = town()
    world = [
      { key: 'a', title: `Mosque spray-painted with slur ${run}`, host: 'a.example', reading: publishable(place, '2026-02-10') },
      { key: 'b', title: `Slur painted on mosque wall ${run}`, host: 'b.example', reading: publishable(place, '2026-02-10') },
    ]
    // The model says the second reports whatever record the first became.
    sameIncident = async () => {
      const [rec] = await adminDb().select({ id: incidents.id }).from(incidents).where(eq(incidents.city, place))
      return rec ? same(rec.id) : NONE
    }
    // Read one after the other: the first is published, the second compared with it and added.
    const res = await scan()
    expect(res).toMatchObject({ published: 1, attached: 1, leads: 1 })
    expect((await getIncident(res.publishedRecords[0]!.id))?.sourceCount).toBe(2)
  })

  it('adds a Bluesky statement as a social-media source, which is not an outlet, and never publishes one', async () => {
    process.env.NEWS_SCAN_BLUESKY_ACCOUNTS = 'cair.com'
    const place = town()
    const id = await publishOne(place)
    posts = [{ rkey: `${run}a`, text: `CAIR condemns the vandalism of the mosque in ${place} and urges a hate crime probe.`, at: new Date().toISOString() }]
    statementReading = publishable(place, '2026-09-10')
    sameIncident = () => same(id, { supported_sentences: [] })
    expect(await scan({ collect: true })).toMatchObject({ attached: 1, published: 0 })
    const pub = (await getIncident(id))!
    expect(pub).toMatchObject({ verificationLevel: 'V1', sourceCount: 2 })
    expect(pub.sources[1]).toMatchObject({ n: 2, outlet: 'CAIR National', source_type: 'social_media', url: `https://bsky.app/profile/did:plc:cairtest/post/${run}a` })
    expect(pub.changeLog.at(-1)?.note).toContain('A public statement on social media was added as a source')

    // A statement about an incident not on the site: a lead, never a record, publishing on or not.
    const elsewhere = town()
    posts = [{ rkey: `${run}b`, text: `CAIR condemns the vandalism of the mosque in ${elsewhere}, Vermont.`, at: new Date().toISOString() }]
    statementReading = publishable(elsewhere, '2026-09-12')
    world = []
    sameIncident = () => NONE
    const res = await scan()
    expect(res).toMatchObject({ published: 0, leads: 1 })
    const [c] = await adminDb().select().from(newsCandidates).where(eq(newsCandidates.url, `https://bsky.app/profile/did:plc:cairtest/post/${run}b`))
    expect(c).toMatchObject({ status: 'lead', leadSource: 'org_feed', feed: 'bluesky' })
    expect(c!.note).toContain('not from a news search')
  })
})

describe('an official finding a later report gives (DECISIONS.md, item 97)', () => {
  const step = (event_type: LegalEventType, date: string, agency = '') => ({ event_type, date, agency, description: '' })
  /** A later report of the incident in `place` that says what authorities found, and nothing else new. */
  const findingReport = (place: string, over: Partial<NewsAssessment>) =>
    publishable(place, '2026-09-10', { relevance: 'case_update', ...over })

  it('is added to the record the scan published, dated, with its agency, citing the report, and the indicator follows', async () => {
    const place = town()
    const id = await publishOne(place)
    world = [
      {
        key: 'fbi',
        title: `FBI says mosque vandalism was a hate crime ${run}`,
        host: 'outlet-b.example',
        reading: findingReport(place, { official_finding: 'hate_crime', agencies_involved: ['FBI'], legal_steps: [step('finding_hate_crime', '2026-09-12', 'FBI')] }),
        page: page({ site: 'Outlet B News' }),
      },
    ]
    sameIncident = () => same(id, { new_information: true, supported_sentences: [] })
    const res = await scan()
    expect(res).toMatchObject({ attached: 1, published: 0, leads: 0 })
    expect((await candidate('fbi')).note).toBe(`Added as source [2] of ${id}, with the official finding (hate crime), now independently reported (V2).`)

    const pub = (await getIncident(id))!
    expect(pub).toMatchObject({ autoPublished: true, verificationLevel: 'V2', officialFinding: 'hate_crime', officialFindingDate: '2026-09-12' })
    expect(pub.legalEvents.at(-1)).toEqual({ date: '2026-09-12', event_type: 'finding_hate_crime', description: LEGAL_EVENT_META.finding_hate_crime.description, case_id: null, source_n: 2, agency: 'FBI' })
    expect(pub.biasIndicators).toEqual(['slur', 'official_finding'])
    // The agency comes with its event; the record's own list is as the scan published it.
    expect(pub.agenciesInvolved).toEqual(['FBI'])
    expect(pub.changeLog.at(-1)?.note).toBe(autoUpdatedChangeNote({ sourceType: 'news', nowV2: true, finding: 'hate_crime' }))
    expect(pub.changeLog.at(-1)?.changed_fields).toEqual(expect.arrayContaining(['bias_indicators', 'legal_events', 'sources', 'verification_level']))
    const [inc] = await adminDb().select().from(incidents).where(eq(incidents.id, id))
    expect(inc!.editorNotes).toContain('It reports official finding: hate crime (2026-09-12, FBI), added as a dated legal event.')

    // Said again by another report, it adds the report alone.
    world = [{ key: 'again', title: `Police call mosque vandalism a hate crime ${run}`, host: 'outlet-c.example', reading: findingReport(place, { official_finding: 'hate_crime', legal_steps: [step('finding_hate_crime', '2026-09-13', 'FBI')] }) }]
    sameIncident = () => same(id, { supported_sentences: [] })
    expect(await scan()).toMatchObject({ attached: 0, leads: 1 })
    expect((await candidate('again')).note).toContain('new development in the case')
    expect((await getIncident(id))?.legalEvents.filter((e) => e.event_type === 'finding_hate_crime')).toHaveLength(1)
  })

  it('adds an investigation "as a hate crime" as under review, which leaves the bias indicators as they are', async () => {
    const place = town()
    const id = await publishOne(place)
    // The reading the instructions ask for (src/server/jobs/news/assess.ts): investigating a possibility is not finding it.
    world = [
      {
        key: 'probe',
        title: `Police investigating mosque vandalism as a hate crime ${run}`,
        host: 'outlet-b.example',
        reading: findingReport(place, { official_finding: 'under_review', legal_steps: [step('finding_under_review', '2026-09-11', 'Covertown Police Department')] }),
      },
    ]
    sameIncident = () => same(id, { new_information: true, supported_sentences: [] })
    expect(await scan()).toMatchObject({ attached: 1, leads: 0 })
    const pub = (await getIncident(id))!
    expect(pub).toMatchObject({ officialFinding: 'under_review', officialFindingDate: '2026-09-11', biasIndicators: ['slur'], agenciesInvolved: ['Covertown Police Department'] })
    expect(pub.legalEvents.at(-1)).toMatchObject({ event_type: 'finding_under_review', description: LEGAL_EVENT_META.finding_under_review.description, source_n: 2 })
    expect(pub.changeLog.at(-1)?.note).toBe(autoUpdatedChangeNote({ sourceType: 'news', nowV2: true, finding: 'under_review' }))
  })

  it('goes to the editors as an update lead when it is undated, comes with another step, or reverses a finding of bias', async () => {
    const place = town()
    const id = await publishOne(place)
    world = [
      { key: 'undated', title: `Police say mosque graffiti not a hate crime ${run}`, host: 'b.example', reading: findingReport(place, { official_finding: 'not_hate_crime' }) },
      {
        key: 'arrest',
        title: `Arrest made, police call mosque graffiti a hate crime ${run}`,
        host: 'c.example',
        reading: findingReport(place, { official_finding: 'hate_crime', legal_status: 'arrested', legal_status_date: '2026-09-12', legal_steps: [step('finding_hate_crime', '2026-09-12', 'Covertown Police Department')] }),
      },
    ]
    sameIncident = () => same(id, { new_information: true })
    expect(await scan()).toMatchObject({ attached: 0, leads: 2 })
    expect((await candidate('undated')).note).toContain('an official finding (not a hate crime) without a date, for an editor to add')
    expect((await candidate('arrest')).note).toContain('it reports a new legal step, for an editor to add')
    expect(await getIncident(id)).toMatchObject({ sourceCount: 1, officialFinding: 'no_statement' })

    // A finding of bias, then one that says otherwise: the reversal waits for an editor.
    world = [{ key: 'yes', title: `FBI calls mosque graffiti a hate crime ${run}`, host: 'd.example', reading: findingReport(place, { official_finding: 'hate_crime', legal_steps: [step('finding_hate_crime', '2026-09-12', 'FBI')] }) }]
    expect(await scan()).toMatchObject({ attached: 1 })
    world = [{ key: 'no', title: `FBI finds no bias in mosque graffiti ${run}`, host: 'e.example', reading: findingReport(place, { official_finding: 'not_hate_crime', legal_steps: [step('finding_not_hate_crime', '2026-09-20', 'FBI')] }) }]
    expect(await scan()).toMatchObject({ attached: 0, leads: 1 })
    expect((await candidate('no')).note).toContain('it reverses an official finding of bias, for an editor to review')
    const [lead] = await adminDb().select().from(leads).where(eq(leads.id, (await candidate('no')).leadId!))
    expect(lead).toMatchObject({ status: 'new', matchedIncidentId: id })
    expect(await getIncident(id)).toMatchObject({ sourceCount: 2, officialFinding: 'hate_crime', officialFindingDate: '2026-09-12' })
  })
})

describe('what the database allows', () => {
  /** A scan-published record, and a change to it made as the news scan, then republished through the scan's path. */
  const update = (id: string, change: (tx: Parameters<Parameters<typeof withActor>[2]>[0]) => Promise<unknown>, actor = NEWS_SCAN_ACTOR_ID) =>
    withActor(actor, 'test', async (tx) => {
      await change(tx)
      await tx.execute(sql`select record.autopublish_update(${id}, 'Updated.', '1.0')`)
    })
  const addSource = (id: string, host: string, position = 2, sourceType: 'news' | 'police' = 'news') => (tx: Parameters<Parameters<typeof withActor>[2]>[0]) =>
    tx.insert(sources).values({ incidentId: id, position, url: `https://${host}/${randomUUID()}`, outlet: host, title: 'A report', sourceType, createdBy: NEWS_SCAN_ACTOR_ID })

  it('lets the news scan add sources to its own record, and nothing else', async () => {
    const id = await publishOne(town())
    await update(id, addSource(id, 'outlet-z.example'))
    expect((await getIncident(id))?.sourceCount).toBe(2)
    // Changing anything else, or a source already published, is refused.
    expect(await rejectionCode(update(id, async (tx) => tx.update(incidents).set({ title: 'Another title' }).where(eq(incidents.id, id))))).toBe('autopublish_update_sources_only')
    expect(await rejectionCode(update(id, async (tx) => tx.update(sources).set({ title: 'Changed' }).where(and(eq(sources.incidentId, id), eq(sources.position, 1)))))).toBe(
      'autopublish_update_sources_only',
    )
    expect(await rejectionCode(update(id, async (tx) => tx.update(incidents).set({ summary: 'Different words.[1] Entirely.[1]' }).where(eq(incidents.id, id))))).toBe('autopublish_update_sources_only')
    expect(await rejectionCode(update(id, addSource(id, 'police.example', 3, 'police')))).toBe('autopublish_update_source_type')
    // Nothing new: nothing to publish.
    expect(await rejectionCode(withActor(NEWS_SCAN_ACTOR_ID, 'x', (tx) => tx.execute(sql`select record.autopublish_update(${id}, 'Updated.', '1.0')`)))).toBe('autopublish_update_nothing_to_publish')
  })

  it('allows V2 only with two independent news outlets, in the function and in the check on the snapshot', async () => {
    const id = await publishOne(town())
    // The same outlet again is no second outlet.
    expect(
      await rejectionCode(
        update(id, async (tx) => {
          await addSource(id, 'outlet-a.example')(tx)
          await tx.update(incidents).set({ verificationLevel: 'V2' }).where(eq(incidents.id, id))
        }),
      ),
    ).toBe('autopublish_requires_independent_outlets')
    expect(await rejectionCode(update(id, async (tx) => tx.update(incidents).set({ verificationLevel: 'V3' }).where(eq(incidents.id, id))))).toBe('autopublish_update_level')
    await update(id, async (tx) => {
      await addSource(id, 'another-outlet.example')(tx)
      await tx.update(incidents).set({ verificationLevel: 'V2' }).where(eq(incidents.id, id))
    })
    expect((await getIncident(id))?.verificationLevel).toBe('V2')

    // The check on published_incidents itself, with the publish trigger set aside (as only the schema owner could).
    const code = await asOwner(async (c) => {
      await c.query('BEGIN')
      try {
        await c.query('ALTER TABLE record.published_incidents DISABLE TRIGGER published_incidents_rules')
        await c.query(`UPDATE record.published_incidents SET sources = jsonb_build_array(sources -> 0) WHERE id = $1`, [id])
        return 'updated'
      } catch (e) {
        return (e as { constraint?: string }).constraint ?? (e as Error).message
      } finally {
        await c.query('ROLLBACK')
      }
    })
    expect(code).toBe('published_auto_levels')
  })

  it('refuses anyone but the news scan, and any record a person has touched or published', async () => {
    const t = await team()
    const id = await publishOne(town())
    expect(await rejectionCode(update(id, addSource(id, 'x.example'), t.senior.id))).toBe('autopublish_requires_news_scan')
    const { draft } = (await wf.loadDraft(id))!
    await wf.saveIncident(t.author, { ...draft, lat: 44.26, lng: -72.58 }, 'placed on the map')
    expect(await rejectionCode(update(id, addSource(id, 'x.example')))).toBe('autopublish_record_edited_by_a_person')
    const { id: theirs } = await wf.saveIncident(t.author, completeDraft({ stateFips: '50', city: town() }), 'x')
    await wf.submitForReview(t.author, theirs)
    await wf.reviewIncident(t.reviewer, theirs, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(t.senior, theirs, 'x')
    expect(await rejectionCode(update(theirs, addSource(theirs, 'x.example')))).toBe('autopublish_own_drafts_only')
  })

  describe('an official finding added by the news scan (migration 0011)', () => {
    type Tx = Parameters<Parameters<typeof withActor>[2]>[0]
    /** A new news report as source [2], and a legal event citing it. */
    const reported = (id: string, ev: Partial<typeof legalEvents.$inferInsert> = {}, sourceType: 'news' | 'advocacy_org' = 'news') => async (tx: Tx) => {
      const [src] = await tx
        .insert(sources)
        .values({ incidentId: id, position: 2, url: `https://outlet-f.example/${randomUUID()}`, outlet: 'outlet-f.example', title: 'A report', sourceType, createdBy: NEWS_SCAN_ACTOR_ID })
        .returning()
      await tx.insert(legalEvents).values({
        incidentId: id,
        date: '2026-09-12',
        eventType: 'finding_under_review',
        description: LEGAL_EVENT_META.finding_under_review.description,
        sourceId: src!.id,
        agency: 'Covertown Police Department',
        ...ev,
      })
    }
    const setBias = (id: string, bias: (typeof incidents.$inferSelect)['biasIndicators']) => (tx: Tx) => tx.update(incidents).set({ biasIndicators: bias }).where(eq(incidents.id, id))
    const both = (...steps: ((tx: Tx) => Promise<unknown>)[]) => async (tx: Tx) => {
      for (const s of steps) await s(tx)
    }

    it('lets it add one, dated and citing a news report it adds, with the standard words', async () => {
      const id = await publishOne(town())
      await update(id, reported(id))
      expect(await getIncident(id)).toMatchObject({ officialFinding: 'under_review', officialFindingDate: '2026-09-12', agenciesInvolved: ['Covertown Police Department'] })
    })

    it.each([
      ['another kind of event', { eventType: 'arrested' as const, description: LEGAL_EVENT_META.arrested.description }],
      ['words of its own', { description: 'The police said a great many things.' }],
      ['a date before the incident', { date: '2026-09-01' }],
    ])('refuses %s', async (_name, ev) => {
      const id = await publishOne(town())
      expect(await rejectionCode(update(id, reported(id, ev)))).toBe('autopublish_update_events')
    })

    it('refuses one citing a source published before, or anything but a news report', async () => {
      const id = await publishOne(town())
      const [first] = await adminDb().select().from(sources).where(eq(sources.incidentId, id))
      const onFirst = async (tx: Tx) => {
        await addSource(id, 'outlet-g.example')(tx)
        await tx.insert(legalEvents).values({ incidentId: id, date: '2026-09-12', eventType: 'finding_under_review', description: LEGAL_EVENT_META.finding_under_review.description, sourceId: first!.id })
      }
      expect(await rejectionCode(update(id, onFirst))).toBe('autopublish_update_events')
      expect(await rejectionCode(update(id, reported(id, {}, 'advocacy_org')))).toBe('autopublish_update_events')
    })

    it('keeps the "official finding" indicator in step: added with a finding of a hate crime, never otherwise', async () => {
      const id = await publishOne(town())
      const hate = { eventType: 'finding_hate_crime' as const, description: LEGAL_EVENT_META.finding_hate_crime.description }
      expect(await rejectionCode(update(id, reported(id, hate)))).toBe('autopublish_update_finding')
      // Another indicator, or one without a finding, is refused.
      expect(await rejectionCode(update(id, both(addSource(id, 'outlet-h.example'), setBias(id, ['slur', 'official_finding']))))).toBe('autopublish_update_sources_only')
      expect(await rejectionCode(update(id, both(reported(id, hate), setBias(id, ['slur', 'symbol', 'official_finding']))))).toBe('autopublish_update_sources_only')
      await update(id, both(reported(id, hate), setBias(id, ['slur', 'official_finding'])))
      expect(await getIncident(id)).toMatchObject({ officialFinding: 'hate_crime', biasIndicators: ['slur', 'official_finding'] })
      // A finding that says otherwise cannot keep the indicator, nor drop it: it waits for an editor.
      const not = (position: number) => async (tx: Tx) => {
        const [src] = await tx
          .insert(sources)
          .values({ incidentId: id, position, url: `https://outlet-i.example/${randomUUID()}`, outlet: 'outlet-i.example', title: 'A report', sourceType: 'news', createdBy: NEWS_SCAN_ACTOR_ID })
          .returning()
        await tx.insert(legalEvents).values({ incidentId: id, date: '2026-09-20', eventType: 'finding_not_hate_crime', description: LEGAL_EVENT_META.finding_not_hate_crime.description, sourceId: src!.id })
      }
      expect(await rejectionCode(update(id, not(3)))).toBe('autopublish_update_finding')
      expect(await rejectionCode(update(id, both(not(3), setBias(id, ['slur']))))).toBe('autopublish_update_sources_only')
    })

    it('keeps every published event as it was, and the agencies the record lists', async () => {
      const id = await publishOne(town())
      const changed = (patch: Partial<typeof legalEvents.$inferInsert>) => both(addSource(id, 'outlet-j.example'), (tx: Tx) => tx.update(legalEvents).set(patch).where(eq(legalEvents.incidentId, id)))
      expect(await rejectionCode(update(id, changed({ agency: 'Covertown Police Department' })))).toBe('autopublish_update_sources_only')
      expect(await rejectionCode(update(id, changed({ description: 'Other words.' })))).toBe('autopublish_update_sources_only')
      expect(await rejectionCode(update(id, both(addSource(id, 'outlet-k.example'), (tx: Tx) => tx.update(incidents).set({ agenciesInvolved: ['FBI'] }).where(eq(incidents.id, id)))))).toBe(
        'autopublish_update_sources_only',
      )
    })
  })

  it('counts publishers in SQL exactly as the app does', async () => {
    const cases: [string, string | null][] = [
      ['https://www.washingtonpost.com/a/', null],
      ['https://edition.cnn.com/x', null],
      ['https://news.bbc.co.uk/x', null],
      ['https://www.abc.net.au/x', null],
      ['https://wtop.com/x', 'Associated Press'],
      ['https://wtop.com/x', 'The Associated Press'],
      ['https://www.ap.org/x', null],
      ['https://local.example/x', 'Reuters'],
      ['https://local.example/x', 'AFP'],
      ['https://local.example/x', 'CAIR-Chicago, citing court records'],
      ['https://WWW.Example.COM.:443/x', null],
      ['https://user:pw@m.example.org/x', null],
      ['http://localhost/x', null],
    ]
    const rows = await asApp((c) => c.query<{ k: string | null }>(`SELECT record.source_publisher(u, a) AS k FROM unnest($1::text[], $2::text[]) AS t(u, a)`, [cases.map((x) => x[0]), cases.map((x) => x[1])]))
    expect(rows.rows.map((r) => r.k)).toEqual(cases.map(([u, a]) => sourcePublisher(u, a)))
    const list = [
      { url: 'https://wtop.com/a', source_type: 'news', claim_attribution: 'Associated Press' },
      { url: 'https://apnews.com/b', source_type: 'news', claim_attribution: null },
      { url: 'https://www.cair.com/c', source_type: 'advocacy_org', claim_attribution: null },
      { url: 'https://vtdigger.example/d', source_type: 'news', claim_attribution: null },
    ]
    for (const n of [1, 2, 3, 4]) {
      const res = await asApp((c) => c.query<{ n: number }>(`SELECT record.independent_outlets($1::jsonb) AS n`, [JSON.stringify(list.slice(0, n))]))
      expect(res.rows[0]!.n, String(n)).toBe(independentOutlets(list.slice(0, n)))
    }
  })
})

describe('closing readings without an editor', () => {
  /** A lead the scan made, with its article and reading, as earlier versions left them. */
  async function scanLead(a: Partial<StoredAssessment> | null, lead: Partial<typeof leads.$inferInsert> = {}) {
    const u = `https://closing.example/${run}/${randomUUID().slice(0, 6)}`
    const [l] = await adminDb().insert(leads).values({ source: 'news_monitor', headline: `A lead ${run}`, url: u, ...lead }).returning()
    const assessment = a ? ({ ...publishable('Anywhere', '2026-09-10'), possible_duplicates: [], ...a } as StoredAssessment) : null
    const [c] = await adminDb().insert(newsCandidates).values({ url: u, headline: l!.headline, feed: 'gdelt', leadSource: 'news_monitor', status: 'lead', leadId: l!.id, assessment, attempts: 1 }).returning()
    return { lead: l!, candidate: c! }
  }
  const leadNow = async (id: string) => (await adminDb().select().from(leads).where(eq(leads.id, id)))[0]!
  const candidateNow = async (id: string) => (await adminDb().select().from(newsCandidates).where(eq(newsCandidates.id, id)))[0]!

  it('closes open scan leads whose reading is not relevant, a roundup or outside the US, once, as the hand-closed ones were', async () => {
    const t = await team()
    const notRelevant = await scanLead({ relevance: 'not_relevant', confidence: 'high', reason: 'A prostitution charge; no anti-Muslim element.' })
    const roundup = await scanLead({ roundup: true, reason: 'A weekly roundup.' })
    // A reading from before the scan asked about the US: its reason says so.
    const abroad = await scanLead({ state_code: null, outside_us: undefined, reason: 'An attack in Serbia, outside the United States.' })
    const usNoState = await scanLead({ state_code: null, outside_us: false, reason: 'A threat to a mosque; the state is not named.' })
    const triaged = await scanLead({ relevance: 'not_relevant' }, { status: 'duplicate', triagedBy: t.author.id, triagedAt: new Date() })
    // Closed by hand in production on December 22: the same marker, its article still marked as a lead.
    const byHand = await scanLead(
      { relevance: 'not_relevant', reason: 'Not an incident.' },
      { status: 'out_of_scope', triageReason: `${AUTO_CLOSED_REASON_PREFIX}Not an incident.`, triagedBy: NEWS_SCAN_ACTOR_ID, triagedAt: new Date('2026-12-22T12:00:00Z') },
    )
    const unread = await scanLead(null)

    const closed = await closeAutoClosable()
    expect(closed).toBeGreaterThanOrEqual(3)
    for (const [x, reason] of [
      [notRelevant, `${AUTO_CLOSED_REASON_PREFIX}A prostitution charge; no anti-Muslim element.`],
      [roundup, `${AUTO_CLOSED_REASON_PREFIX}A roundup of several stories, not a report of one incident; each is read on its own. A weekly roundup.`],
      [abroad, `${AUTO_CLOSED_REASON_PREFIX}The incident took place outside the United States. An attack in Serbia, outside the United States.`],
    ] as const) {
      expect(await leadNow(x.lead.id), reason).toMatchObject({ status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID, triageReason: reason })
      expect((await candidateNow(x.candidate.id)).status).toBe('closed')
    }
    expect(await leadNow(usNoState.lead.id)).toMatchObject({ status: 'new', triagedBy: null })
    expect(await leadNow(triaged.lead.id)).toMatchObject({ status: 'duplicate', triagedBy: t.author.id })
    expect(await leadNow(unread.lead.id)).toMatchObject({ status: 'new' })
    // The one closed by hand is left as it was, its article now shown as closed too.
    expect(await leadNow(byHand.lead.id)).toMatchObject({ status: 'out_of_scope', triageReason: `${AUTO_CLOSED_REASON_PREFIX}Not an incident.`, triagedAt: new Date('2026-12-22T12:00:00Z') })
    expect((await candidateNow(byHand.candidate.id)).status).toBe('closed')
    const logged = await adminDb().select().from(auditLog).where(eq(auditLog.entityId, notRelevant.lead.id))
    expect(logged).toEqual([expect.objectContaining({ action: 'lead.out_of_scope', actorId: NEWS_SCAN_ACTOR_ID })])

    // Once: a second run closes nothing more.
    expect(await closeAutoClosable()).toBe(0)
  })

  it('closes a reading outside the US or a roundup as it is read, keeping it as a closed lead', async () => {
    world = [
      { key: 'serbia', title: `Mosque attacked in Belgrade ${run}`, host: 'intl.example', reading: publishable('Belgrade', '2026-09-10', { state_code: null, city: 'Belgrade', outside_us: true, reason: 'An attack in Serbia.' }) },
      { key: 'digest', title: `This week in hate crimes ${run}`, host: 'digest.example', reading: publishable('Anytown', '2026-09-10', { roundup: true, reason: 'A list of headlines.' }) },
    ]
    const res = await scan()
    expect(res).toMatchObject({ closed: 2, leads: 0, published: 0 })
    for (const key of ['serbia', 'digest']) {
      const c = await candidate(key)
      expect(c.status).toBe('closed')
      expect((await adminDb().select().from(leads).where(eq(leads.id, c.leadId!)))[0]).toMatchObject({ status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID })
    }
  })
})

describe('the backfill', () => {
  const NOW = new Date('2026-12-20T10:00:00Z')
  const chunk = (over: Parameters<typeof runBackfillChunk>[0] = {}) =>
    runBackfillChunk({ fetchImpl: fakeFetch, client: model(), autopublish: true, now: () => new Date(clock), gdelt: { gapMs: 0, waits: [0, 0, 0] }, concurrency: 1, ...over })

  it('collects day by day, then reads, carrying on from where each chunk stopped', async () => {
    clock = NOW.getTime()
    const a = town()
    const b = town()
    world = [
      { key: 'day20', title: `Mosque spray-painted ${run}`, host: 'a.example', reading: publishable(a, '2026-12-20'), seen: '20261220' },
      { key: 'day19', title: `Islamic center vandalized ${run}`, host: 'b.example', reading: publishable(b, '2026-12-19'), seen: '20261219' },
    ]
    // Each GDELT request takes 30 s on this clock, so a chunk has room for one day.
    const slow = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('api.gdeltproject.org')) clock += 30_000
      return fakeFetch(input, init)
    }) as typeof fetch
    const first = await chunk({ days: 2, fetchImpl: slow, deadline: clock + 85_000, restart: true })
    expect(first).toMatchObject({ ok: true, phase: 'collect', done: false, range: { start: '2026-12-19T00:00:00.000Z', end: '2026-12-21T00:00:00.000Z' }, cursor: '2026-12-20T00:00:00.000Z' })
    expect(first.chunk).toMatchObject({ windows: 1, added: 1, read: 0 })
    // The same run, from its cursor: the second day, then no time to read.
    const second = await chunk({ fetchImpl: slow, deadline: clock + 85_000 })
    expect(second).toMatchObject({ backfillId: first.backfillId, phase: 'read', cursor: '2026-12-19T00:00:00.000Z' })
    expect(second.chunk).toMatchObject({ windows: 1, added: 1 })
    // Then the reading: both published, under the backfill's own cap, not the morning's.
    const third = await chunk({ deadline: clock + 85_000 })
    expect(third).toMatchObject({ phase: 'done', done: true })
    expect(third.chunk).toMatchObject({ read: 2, published: 2 })
    expect(third.totals).toMatchObject({ articlesRead: 2, publishedRecords: 2, windows: 2, added: 2, read: 2, published: 2, waiting: 0 })
    const found = await adminDb().select().from(newsCandidates).where(eq(newsCandidates.backfillId, first.backfillId!))
    expect(found.map((c) => c.feed).sort()).toEqual(['backfill-gdelt', 'backfill-gdelt'])
    // Done once: calling again only reports the finished run; a new one takes ?restart=1.
    const again = await chunk({ days: 1 })
    expect(again).toMatchObject({ backfillId: first.backfillId, done: true, phase: 'done' })
    expect(again.chunk).toMatchObject({ windows: 0, read: 0 })
    const fresh = await chunk({ days: 1, restart: true })
    expect(fresh.backfillId).not.toBe(first.backfillId)
    expect(fresh.range).toEqual({ start: '2026-12-20T00:00:00.000Z', end: '2026-12-21T00:00:00.000Z' })
  })

  it('asks GDELT once more for a day it could not answer, before reading', async () => {
    clock = NOW.getTime()
    world = [{ key: 'late', title: `Mosque window smashed ${run}`, host: 'late.example', reading: publishable(town(), '2026-12-20'), seen: '20261220' }]
    // GDELT refuses its first request (a 429), then answers.
    let refusals = 1
    const flaky = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('api.gdeltproject.org') && refusals-- > 0) return new Response('Too Many Requests', { status: 429 })
      return fakeFetch(input, init)
    }) as typeof fetch
    const res = await chunk({ days: 1, fetchImpl: flaky, restart: true, gdelt: { gapMs: 0, waits: [] }, deadline: clock + 45_000 })
    expect(res.chunk.feedErrors).toEqual([{ feed: 'gdelt', error: 'HTTP 429' }])
    expect(res.chunk).toMatchObject({ windows: 2, added: 1 })
    expect(res).toMatchObject({ phase: 'read' })
    expect(res.totals).toMatchObject({ retried: 1, missed: [] })
    expect((await candidate('late')).backfillId).toBe(res.backfillId)
  })

  it('stops at its article limit, keeps what it did not read, and publishes only up to its own cap', async () => {
    clock = NOW.getTime()
    world = [1, 2, 3].map((i) => ({ key: `n${i}`, title: `Mosque vandalized, case ${i} ${run}`, host: `h${i}.example`, reading: publishable(town(), '2026-12-20'), seen: '20261220' }))
    const res = await chunk({ days: 1, maxArticles: 2, maxPublish: 1, restart: true })
    expect(res).toMatchObject({ phase: 'done', done: true })
    expect(res.chunk).toMatchObject({ read: 2, published: 1, stoppedAt: 'article_limit' })
    expect(res.totals).toMatchObject({ articlesRead: 2, maxArticles: 2, publishedRecords: 1, maxPublish: 1 })
    const found = await adminDb().select().from(newsCandidates).where(eq(newsCandidates.backfillId, res.backfillId!))
    expect(found.filter((c) => c.status === 'skipped').map((c) => c.note)).toEqual(['Not read: the backfill reached its article limit (NEWS_BACKFILL_MAX_ARTICLES).'])
    const held = found.find((c) => c.note?.startsWith('Not published'))!
    expect(held.note).toBe('Not published automatically: the backfill’s publishing limit (NEWS_BACKFILL_MAX_PUBLISH) reached.')
  })

  it('keeps apart from the morning scan: its own articles, leads and publications', async () => {
    clock = NOW.getTime()
    world = [{ key: 'old', title: `Mosque fire investigated ${run}`, host: 'old.example', reading: publishable(town(), '2026-12-20'), seen: '20261220' }]
    // Collect only (no time left to read).
    const res = await chunk({ days: 1, deadline: clock + 45_000, restart: true })
    expect(res).toMatchObject({ phase: 'read' })
    // The morning scan does not read the backfill's articles, nor count them as waiting.
    const morning = await scan({ collect: false })
    expect(morning).toMatchObject({ read: 0 })
    expect((await candidate('old')).status).toBe('pending')
    // The backfill reads and publishes it, and the morning scan's cap of one is still free.
    const done = await chunk({ maxPublish: 5 })
    expect(done.chunk).toMatchObject({ read: 1, published: 1 })
    world = [{ key: 'today', title: `Mosque threatened today ${run}`, host: 'new.example', reading: publishable(town(), todayIso()) }]
    expect(await scan({ maxAutoPublishPerDay: (await publishedTodayByMorning()) + 1 })).toMatchObject({ published: 1 })
  })

  it('reads Bluesky over the whole range, holds the run while a chunk works, and needs the model', async () => {
    clock = NOW.getTime()
    process.env.NEWS_SCAN_BLUESKY_ACCOUNTS = 'cair.com'
    posts = [
      { rkey: `${run}in`, text: `CAIR condemns the attack on the mosque in ${town()}.`, at: '2026-12-19T15:00:00Z' },
      { rkey: `${run}out`, text: 'CAIR condemns an attack on a mosque, long ago.', at: '2026-11-01T15:00:00Z' },
    ]
    const res = await chunk({ days: 2, deadline: clock + 45_000, restart: true })
    const found = await adminDb().select().from(newsCandidates).where(eq(newsCandidates.backfillId, res.backfillId!))
    expect(found.map((c) => c.url)).toEqual([`https://bsky.app/profile/did:plc:cairtest/post/${run}in`])
    const [held] = await adminDb().select().from(newsBackfills).where(eq(newsBackfills.id, res.backfillId!))
    expect(held!.blueskyDone).toBe(true)

    await adminDb().update(newsBackfills).set({ leaseUntil: sql`now() + interval '1 minute'` }).where(eq(newsBackfills.id, res.backfillId!))
    expect(await chunk()).toMatchObject({ busy: true, backfillId: res.backfillId })
    expect(await runBackfillChunk({ client: null, fetchImpl: fakeFetch })).toMatchObject({ ok: false, error: expect.stringContaining('ANTHROPIC_API_KEY') })
  })

  it('hands the articles a run set aside had not read to the new run', async () => {
    clock = NOW.getTime()
    world = [{ key: 'carried', title: `Mosque sign burned ${run}`, host: 'carry.example', reading: publishable(town(), '2026-12-20'), seen: '20261220' }]
    const first = await chunk({ days: 1, deadline: clock + 45_000, restart: true })
    expect(first).toMatchObject({ phase: 'read' })
    expect((await candidate('carried')).backfillId).toBe(first.backfillId)
    const second = await chunk({ days: 1, deadline: clock + 45_000, restart: true })
    expect(second.backfillId).not.toBe(first.backfillId)
    expect(await candidate('carried')).toMatchObject({ backfillId: second.backfillId, status: 'pending' })
    const [old] = await adminDb().select().from(newsBackfills).where(eq(newsBackfills.id, first.backfillId!))
    expect(old!.phase).toBe('done')
  })

  it('hands an article it could not read in full on to the morning scan when it ends, still counted as read', async () => {
    // On the real clock: the article is due again on the database's own (item 106: 20 hours on).
    clock = Date.now()
    // The backfill searches whole UTC days: the article is seen today in UTC (US Eastern time is a day behind until 5 a.m. UTC).
    const day = new Date(clock).toISOString().slice(0, 10)
    world = [
      { key: 'whole', title: `Mosque door kicked in ${run}`, host: 'whole.example', reading: publishable(town(), day), seen: day.replace(/-/g, '') },
      { key: 'locked', title: `Mosque sign defaced ${run}`, host: 'locked.example', reading: publishable(town(), day), seen: day.replace(/-/g, ''), unreadable: true },
    ]
    const res = await chunk({ days: 1, restart: true, maxPublish: 5 })
    expect(res).toMatchObject({ ok: true, phase: 'done', done: true })
    // Both read by the model (the cost cap counts both); the one whose page could not be read waits to be read in full.
    expect(res.totals).toMatchObject({ articlesRead: 2, handedOn: 1, waiting: 0 })
    const locked = await candidate('locked')
    expect(locked).toMatchObject({ status: 'unread', backfillId: null, leadId: null })
    expect((await candidate('whole')).backfillId).toBe(res.backfillId)
    const log = await adminDb().select().from(auditLog).where(and(eq(auditLog.action, 'news_backfill.handed_on'), eq(auditLog.entityId, res.backfillId!)))
    expect(log.map((e) => e.details)).toEqual([{ via: 'news_backfill', ids: [locked.id] }])
  })

  it('answers only with the job secret', async () => {
    expect((await backfillRoute(new Request('http://localhost/api/jobs/news-backfill'))).status).toBe(401)
    expect((await backfillRoute(new Request('http://localhost/api/jobs/news-backfill', { headers: { authorization: 'Bearer wrong' } }))).status).toBe(401)
  })
})

/** Records the morning scan published in the last 24 hours, backfill ones aside. */
async function publishedTodayByMorning(): Promise<number> {
  const rows = await adminDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(publications)
    .where(
      and(
        eq(publications.actorId, NEWS_SCAN_ACTOR_ID),
        eq(publications.action, 'published'),
        sql`${publications.createdAt} > now() - interval '24 hours'`,
        sql`NOT EXISTS (SELECT 1 FROM record.incidents i JOIN record.news_candidates c ON c.lead_id = i.lead_id WHERE i.id = ${publications.incidentId} AND c.backfill_id IS NOT NULL)`,
      ),
    )
  return rows[0]!.n
}
