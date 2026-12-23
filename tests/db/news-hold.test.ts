/**
 * The inbox brought to item 106's rule (DECISIONS.md: a lead's reports are
 * the articles read in full; nothing is decided from a headline alone),
 * against stand-ins for the publishers' pages and the model: an open lead's
 * articles read from their headline stop being its reports and wait, with no
 * lead, to be looked up; a lead left with none read in full is closed, unless
 * an editor added it; one of its articles read in full later is placed from
 * its full text; a lead with enough read in full has its others looked up
 * later; a lead an editor triaged is left alone; the look-back's articles go
 * to the morning scan; the morning scan's closures from a headline at low or
 * medium confidence are looked up again, after the leads' articles. New
 * articles are read before those looked up again.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, like } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { GET as rereadRoute } from '@/app/api/jobs/news-reread/route'
import { adminDb } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, auditLog, leads, newsBackfills, newsCandidates } from '@/db/schema'
import { AUTO_CLOSED_REASON_PREFIX, type NewsAssessment, type StoredAssessment } from '@/lib/news-assessment'
import { createManualLead } from '@/server/admin/leads'
import type { SessionUser } from '@/server/admin/session'
import { MATCH_PROMPT, type ScanClient } from '@/server/jobs/news/assess'
import { groupKey } from '@/server/jobs/news/groups'
import { LATER_MS, holdForFullReading } from '@/server/jobs/news/hold'
import { NOT_READ_REASON, runNewsScan } from '@/server/jobs/news/scan'
import { NOT_STATED, messageText, type MessageContent } from '../fixtures/news'
import { makeUser } from './helpers'

const TAG = `${randomUUID().replace(/-/g, '').slice(0, 8)}hold`
const SITE = 'https://holdtown.example'
const google = (name: string) => `https://news.google.com/rss/articles/${TAG}-${name}`
const PAGES = {
  a1: `${SITE}/${TAG}/mosque-vandalized`,
  // Read before as part of the article only; whole now.
  b1: `${SITE}/${TAG}/islamic-center-threat`,
  fresh: `${SITE}/${TAG}/new-report`,
}

const paragraphs = (what: string) => [
  `${what} (${TAG}). Police said they are investigating the incident and asked anyone with information to come forward, and community leaders asked for calm.`,
  'Officials said more details would be released as the investigation allows, and the congregation said it would keep its doors open to visitors.',
]
const page = (what: string) => `<html><head><meta property="og:site_name" content="Holdtown Daily"></head><body><article>${paragraphs(what).map((p) => `<p>${p}</p>`).join('')}</article></body></html>`

const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input)
  if (url === PAGES.b1) return new Response(page('A threatening letter was left at an Islamic center in Holdtown, Michigan'))
  if (url === PAGES.fresh) return new Response(page('A mosque in Holdtown, Michigan was vandalized overnight'))
  if (url === PAGES.a1) return new Response(page('A mosque in Holdtown, Michigan was vandalized'))
  return new Response('not found', { status: 404 })
}) as typeof fetch

const reading = (over: Partial<NewsAssessment> = {}): NewsAssessment => ({
  ...NOT_STATED,
  relevance: 'new_incident',
  confidence: 'high',
  reason: 'A threat against an Islamic center.',
  incident_date: '2026-12-20',
  date_precision: 'day',
  city: 'Holdtown',
  state_code: 'MI',
  incident_types: ['THRT'],
  target_type: 'mosque_islamic_center',
  bias_indicators: ['target_selection'],
  severity: 3,
  legal_status: null,
  legal_status_date: null,
  hate_crime_charged: 'unknown',
  summary: `A threatening letter was left at an Islamic center in Holdtown (${TAG}).`,
  person_names: [],
  public_title: `Threatening letter left at a Holdtown Islamic center (${TAG})`,
  public_summary: ['A threatening letter was left at an Islamic center in Holdtown, police said.'],
  ...over,
})

const stored = (fromPage: boolean, over: Partial<NewsAssessment> = {}): StoredAssessment => ({
  ...reading(over),
  possible_duplicates: [],
  article: { outlet: 'Holdtown Daily', title: fromPage ? 'A report' : null, published_date: '2026-12-20', author: null, wire: null, from_page: fromPage },
})

/** The stand-in model: this file's articles are relevant; anything else is not (another file's), and no comparison finds the same incident. */
function model(): ScanClient & { reads: string[] } {
  const reads: string[] = []
  const usage = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  return {
    reads,
    beta: {
      messages: {
        parse: (async (params: { system: { text: string }[]; messages: { content: MessageContent }[] }) => {
          const text = messageText(params.messages[0]!.content)
          const headline = /Headline: (.*)/.exec(text)?.[1] ?? ''
          if (params.system[0]!.text === MATCH_PROMPT)
            return { stop_reason: 'end_turn', parsed_output: { same_incident_as: 'none', confidence: 'low', reason: 'Different.', supported_sentences: [], new_information: false }, model: 'claude-opus-5-5', usage }
          reads.push(headline)
          const out = headline.includes(TAG) ? reading() : reading({ relevance: 'not_relevant', reason: 'Not this file’s.', incident_types: [], bias_indicators: [], city: null, state_code: null })
          return { stop_reason: 'end_turn', parsed_output: out, model: 'claude-opus-5-5', usage }
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
}

let editor: SessionUser
type Made = { lead: typeof leads.$inferSelect; members: (typeof newsCandidates.$inferSelect)[] }
const made: Record<string, Made> = {}
const closedOnes: Record<string, typeof newsCandidates.$inferSelect> = {}
/** The look-back's run (finished, as it is): its articles' backfill. */
let lookBack: string

/** A lead the scan made, with its articles: [url, read in full]. The lead shows its first. */
async function scanLead(name: string, articles: [string, boolean][], opts: { triagedBy?: string; backfillId?: string } = {}): Promise<Made> {
  const db = adminDb()
  const [lead] = await db
    .insert(leads)
    .values({ source: 'news_monitor', headline: `${name} ${TAG}`, url: articles[0]![0], outlet: 'Holdtown Daily', triagedBy: opts.triagedBy ?? null, triagedAt: opts.triagedBy ? new Date() : null })
    .returning()
  return { lead: lead!, members: await addArticles(lead!.id, name, articles, opts.backfillId) }
}

/** A lead an editor added by hand (source: News monitor), with the articles the scan listed with it, if any. */
async function handLead(name: string, articles: [string, boolean][]): Promise<Made> {
  const id = await createManualLead(editor, { headline: `${name} ${TAG}`, url: 'https://holdtown.example/tip', outlet: 'A reader', source: 'news_monitor' })
  return { lead: await leadNow(id), members: await addArticles(id, name, articles) }
}

async function addArticles(leadId: string, name: string, articles: [string, boolean][], backfillId?: string) {
  const db = adminDb()
  const members = []
  for (const [i, [url, full]] of articles.entries()) {
    const [c] = await db
      .insert(newsCandidates)
      .values({
        url,
        headline: `${name} ${i} ${TAG}`,
        outlet: 'Holdtown Daily',
        publishedAt: new Date('2026-12-20T14:00:00Z'),
        feed: 'google-1',
        leadSource: 'news_monitor',
        status: 'lead',
        assessment: stored(full),
        model: 'claude-opus-5-5',
        leadId,
        backfillId: backfillId ?? null,
        assessedAt: new Date(),
      })
      .returning()
    members.push(c!)
  }
  return members
}

/** An article the morning scan closed from its headline, with its lead (closed by the scan, or by an editor) or none. */
async function closedFromHeadline(name: string, opts: { confidence: 'low' | 'medium' | 'high'; lead?: 'scan' | 'editor'; status?: 'closed' | 'skipped' }) {
  const db = adminDb()
  const url = google(name)
  const headline = `${name} ${TAG}`
  const lead = opts.lead
    ? (
        await db
          .insert(leads)
          .values({
            source: 'news_monitor',
            headline,
            url,
            status: 'out_of_scope',
            triagedBy: opts.lead === 'scan' ? NEWS_SCAN_ACTOR_ID : editor.id,
            triagedAt: new Date(),
            triageReason: opts.lead === 'scan' ? `${AUTO_CLOSED_REASON_PREFIX}Only a headline: no incident.` : 'Not an incident.',
          })
          .returning()
      )[0]!
    : null
  const [c] = await db
    .insert(newsCandidates)
    .values({
      url,
      headline,
      feed: 'google-1',
      leadSource: 'news_monitor',
      status: opts.status ?? 'closed',
      assessment: stored(false, { relevance: 'not_relevant', confidence: opts.confidence, reason: 'Only a headline: no incident.', incident_types: [], bias_indicators: [] }),
      model: 'claude-opus-5-5',
      leadId: lead?.id ?? null,
      assessedAt: new Date(),
    })
    .returning()
  return c!
}

const mineOnly = () => ({ leadIds: Object.values(made).map((m) => m.lead.id), candidateIds: Object.values(closedOnes).map((c) => c.id) })
const candidate = async (id: string) => (await adminDb().select().from(newsCandidates).where(eq(newsCandidates.id, id)))[0]!
const leadNow = async (id: string) => (await adminDb().select().from(leads).where(eq(leads.id, id)))[0]!

beforeAll(async () => {
  editor = await makeUser('editor', `Hold editor ${TAG}`)
  // Read in full once; two more of its articles from their headline only. It shows a headline-only one.
  made.a = await scanLead('Mosque vandalized in Holdtown', [
    [google('a2'), false],
    [PAGES.a1, true],
    [google('a3'), false],
  ])
  // None read in full: its page gave only part of the article then.
  made.b = await scanLead('Threat against a Holdtown Islamic center', [[PAGES.b1, false]])
  // Three read in full: its fourth is looked up after the others.
  made.c = await scanLead('Holdtown mosque fire', [
    [`${SITE}/${TAG}/fire-1`, true],
    [`${SITE}/${TAG}/fire-2`, true],
    [`${SITE}/${TAG}/fire-3`, true],
    [google('c4'), false],
  ])
  // Triaged by an editor: left alone.
  made.d = await scanLead('Holdtown council statement', [[google('d1'), false]], { triagedBy: editor.id })
  // The look-back's: one of its articles read from its headline only.
  const [run] = await adminDb()
    .insert(newsBackfills)
    .values({ rangeStart: new Date('2026-09-20T00:00:00Z'), rangeEnd: new Date('2026-12-21T00:00:00Z'), cursor: new Date('2026-09-20T00:00:00Z'), phase: 'done', maxArticles: 10, maxPublish: 1, finishedAt: new Date() })
    .returning()
  lookBack = run!.id
  made.e = await scanLead('Holdtown school threat', [[google('e1'), false], [`${SITE}/${TAG}/school-1`, true]], { backfillId: lookBack })
  // Added by an editor: with no article, and with one the scan listed with it from its headline.
  made.f = await handLead('A tip about a Holdtown mosque', [])
  made.g = await handLead('A tip about Holdtown graffiti', [[google('g1'), false]])
  closedOnes.low = await closedFromHeadline('Vigil at a Holdtown mosque', { confidence: 'low', lead: 'scan' })
  closedOnes.skipped = await closedFromHeadline('Holdtown leaders speak out', { confidence: 'medium', status: 'skipped' })
  closedOnes.sure = await closedFromHeadline('Holdtown car show', { confidence: 'high', lead: 'scan' })
  closedOnes.byEditor = await closedFromHeadline('Holdtown interfaith dinner', { confidence: 'low', lead: 'editor' })
})

// This file's articles and leads put out of every later pass's way.
afterAll(async () => {
  const db = adminDb()
  await db.update(newsCandidates).set({ status: 'skipped' }).where(and(like(newsCandidates.url, `%${TAG}%`), inArray(newsCandidates.status, ['unread', 'pending', 'working'])))
  const rows = await db.select({ leadId: newsCandidates.leadId }).from(newsCandidates).where(like(newsCandidates.url, `%${TAG}%`))
  const ids = [...new Set(rows.map((r) => r.leadId).filter((id): id is string => !!id))]
  ids.push(made.f!.lead.id, made.g!.lead.id)
  await db.update(leads).set({ status: 'out_of_scope', triagedBy: editor.id, triagedAt: new Date(), triageReason: 'A test lead, closed.' }).where(and(inArray(leads.id, ids), eq(leads.status, 'new')))
})

describe('the inbox brought to item 106', () => {
  it('says what it would do in a dry run, and changes nothing', async () => {
    const r = await holdForFullReading({ now: () => new Date(), dryRun: true, again: true, only: mineOnly() })
    expect(r).toMatchObject({ dryRun: true, leads: 6, held: 6, later: 1, again: 2 })
    expect(r.closed).toEqual([made.b!.lead.id])
    expect(r.byLead).toEqual({
      [groupKey(made.a!.lead.id)]: { full: 1, held: 2, later: false, closes: false },
      [groupKey(made.b!.lead.id)]: { full: 0, held: 1, later: false, closes: true },
      [groupKey(made.c!.lead.id)]: { full: 3, held: 1, later: true, closes: false },
      [groupKey(made.e!.lead.id)]: { full: 1, held: 1, later: false, closes: false },
      // Added by an editor: its article is taken, the lead stays open.
      [groupKey(made.g!.lead.id)]: { full: 0, held: 1, later: false, closes: false },
    })
    expect(r.fromLookBack).toEqual({ [lookBack]: [made.e!.members[0]!.id] })
    expect((await candidate(made.a!.members[0]!.id)).status).toBe('lead')
    expect((await leadNow(made.b!.lead.id)).status).toBe('new')
  })

  it('takes from each open lead the articles not read in full, closes a lead left with none, and looks up the closures again', async () => {
    const at = new Date()
    const r = await holdForFullReading({ now: () => at, again: true, only: mineOnly() })
    expect(r).toMatchObject({ dryRun: false, held: 6, later: 1, again: 2, closed: [made.b!.lead.id] })

    // A: its two headline-only articles wait, due now, with no lead; it stays open, and shows the one read in full.
    for (const m of [made.a!.members[0]!, made.a!.members[2]!]) {
      const c = await candidate(m.id)
      expect(c).toMatchObject({ status: 'unread', leadId: null, attempts: 0, note: `Not read in full (read from its headline only): looked up, it is no longer one of ${groupKey(made.a!.lead.id)}’s reports. Nothing is decided from its headline.` })
      expect(Date.parse(c.lookup!.next!)).toBeLessThanOrEqual(at.getTime())
      expect(c.lookup).toMatchObject({ tries: 0, how: null, searches: 0 })
    }
    expect(await candidate(made.a!.members[1]!.id)).toMatchObject({ status: 'lead' })
    expect(await leadNow(made.a!.lead.id)).toMatchObject({ status: 'new', triagedBy: null, url: PAGES.a1, headline: `Mosque vandalized in Holdtown 1 ${TAG}` })

    // B: none read in full: closed by the scan.
    expect(await candidate(made.b!.members[0]!.id)).toMatchObject({ status: 'unread', leadId: null, note: expect.stringMatching(/^Not read in full \(its page could not be read in full\)/) })
    expect(await leadNow(made.b!.lead.id)).toMatchObject({ status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID, triageReason: NOT_READ_REASON })
    const closedLog = await adminDb().select().from(auditLog).where(eq(auditLog.entityId, made.b!.lead.id))
    expect(closedLog.map((a) => [a.action, a.actorId, (a.details as { reason?: string }).reason])).toEqual([['lead.out_of_scope', NEWS_SCAN_ACTOR_ID, 'not_read_in_full']])

    // C: enough read in full: its fourth is looked up once the others are.
    const c4 = await candidate(made.c!.members[3]!.id)
    expect(c4).toMatchObject({ status: 'unread', leadId: null, note: expect.stringMatching(/: looked up once the others are, it is no longer/) })
    expect(Date.parse(c4.lookup!.next!)).toBe(at.getTime() + LATER_MS)
    expect(await leadNow(made.c!.lead.id)).toMatchObject({ status: 'new' })

    // D, triaged by an editor: as it was.
    expect(await candidate(made.d!.members[0]!.id)).toMatchObject({ status: 'lead' })
    expect(await leadNow(made.d!.lead.id)).toMatchObject({ status: 'new', triagedBy: editor.id })

    // E, the look-back's: its article read from its headline is the morning scan's now; the one read in full stays its report.
    expect(await candidate(made.e!.members[0]!.id)).toMatchObject({ status: 'unread', leadId: null, backfillId: null })
    expect(await candidate(made.e!.members[1]!.id)).toMatchObject({ status: 'lead', leadId: made.e!.lead.id, backfillId: lookBack })

    // Added by an editor: open, as the editor made it, whatever was taken from it.
    expect(await leadNow(made.f!.lead.id)).toMatchObject({ status: 'new', triagedBy: null, headline: `A tip about a Holdtown mosque ${TAG}` })
    expect(await candidate(made.g!.members[0]!.id)).toMatchObject({ status: 'unread', leadId: null })
    expect(await leadNow(made.g!.lead.id)).toMatchObject({ status: 'new', triagedBy: null, headline: `A tip about Holdtown graffiti ${TAG}`, url: 'https://holdtown.example/tip' })

    // The closures at low or medium confidence, their lead closed by the scan or none: looked up after the leads' articles. Not one
    // closed at high confidence, nor one whose lead an editor closed.
    for (const c of [closedOnes.low!, closedOnes.skipped!]) {
      const now = await candidate(c.id)
      expect(now).toMatchObject({ status: 'unread', leadId: null, note: expect.stringMatching(/^Closed before from its headline alone, at (low|medium) confidence/) })
      expect(Date.parse(now.lookup!.next!)).toBeGreaterThan(Date.parse((await candidate(made.a!.members[0]!.id)).lookup!.next!))
    }
    expect(await candidate(closedOnes.sure!.id)).toMatchObject({ status: 'closed' })
    expect(await candidate(closedOnes.byEditor!.id)).toMatchObject({ status: 'closed' })

    // The run, in the audit log, with where each article was; and done once: again, nothing more.
    const entries = await adminDb().select().from(auditLog).where(eq(auditLog.action, 'inbox.held'))
    const entry = entries.find((e) => (e.details as { again_ids?: string[] }).again_ids?.includes(closedOnes.low!.id))
    expect(entry?.details).toMatchObject({
      held: 6,
      later: 1,
      again: 2,
      held_ids: { [made.a!.lead.id]: [made.a!.members[0]!.id, made.a!.members[2]!.id] },
      from_look_back: { [lookBack]: [made.e!.members[0]!.id] },
    })
    const again = await holdForFullReading({ now: () => new Date(), again: true, only: mineOnly() })
    expect(again).toMatchObject({ held: 0, again: 0, closed: [] })
  })

  it('reads new articles first, places an article read in full from its full text, and keeps headlines out of leads', async () => {
    // A new article, found after those waiting.
    await adminDb().insert(newsCandidates).values({ url: PAGES.fresh, headline: `Mosque vandalized overnight in Holdtown ${TAG}`, feed: 'gdelt-1', leadSource: 'news_monitor', status: 'pending' })
    const client = model()
    const res = await runNewsScan({ fetchImpl: fakeFetch, client, collect: false, concurrency: 1, regroup: false, sort: false, autopublish: false, maxLeadsPerDay: 1000, search: null })
    expect(res.ok).toBe(true)
    const mine = client.reads.filter((h) => h.includes(TAG))
    // The new article first; then B's, whose page is whole now. A's and C's Google News items are looked up (no website known, no
    // search here) and still have only their headlines: held again without asking the model.
    expect(mine).toEqual([`Mosque vandalized overnight in Holdtown ${TAG}`, `Threat against a Holdtown Islamic center 0 ${TAG}`])

    // B's article, read in full: compared with the incidents known (the model's stand-in finds none the same), it is a new lead's report.
    // B stays closed.
    const b = await candidate(made.b!.members[0]!.id)
    expect(b).toMatchObject({ status: 'lead', note: null })
    expect(b.leadId).not.toBe(made.b!.lead.id)
    expect(await leadNow(b.leadId!)).toMatchObject({ status: 'new', url: PAGES.b1, triagedBy: null })
    expect(await leadNow(made.b!.lead.id)).toMatchObject({ status: 'out_of_scope', triageReason: NOT_READ_REASON })

    // A's headline-only articles are not its reports: they wait, looked up once more, with no lead.
    for (const m of [made.a!.members[0]!, made.a!.members[2]!]) expect(await candidate(m.id)).toMatchObject({ status: 'unread', leadId: null, lookup: expect.objectContaining({ tries: 1 }) })
    expect(await leadNow(made.a!.lead.id)).toMatchObject({ status: 'new' })
  })

  it('runs from the re-read job with ?hold=1, a dry run with &dry=1', async () => {
    const call = (query: string, secret = process.env.CRON_SECRET) => rereadRoute(new Request(`http://localhost/api/jobs/news-reread?${query}`, { headers: { authorization: `Bearer ${secret}` } }))
    expect((await call('hold=1&dry=1', 'wrong')).status).toBe(401)
    const dry = await call('hold=1&dry=1&again=1')
    expect(dry.status).toBe(200)
    expect(await dry.json()).toMatchObject({ job: 'news-reread', ok: true, hold: true, dryRun: true })
  })
})
