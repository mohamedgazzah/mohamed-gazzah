/**
 * Publishing from news reports (NEWS_AUTOPUBLISH=on), against stand-in feeds,
 * article pages and model: a reading that passes every check is published by
 * the news scan's own account, labelled, with its lead and article linked;
 * anything else stays a lead. The database allows nothing else without a
 * second editor's approval, and an editor's reviewed version replaces it.
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { adminDb, withActor } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, auditLog, incidents, leads, newsCandidates, publications, publishedIncidents, sources, users } from '@/db/schema'
import { AUTO_PUBLISHED_CHANGE_NOTE } from '@/lib/auto-publish'
import { EMPTY_FILTERS } from '@/lib/filters'
import type { NewsAssessment } from '@/lib/news-assessment'
import { todayIso } from '@/lib/format'
import * as wf from '@/server/admin/incidents'
import { listUsers, updateUser } from '@/server/admin/users'
import { archivePending } from '@/server/jobs/archive'
import type { ScanClient } from '@/server/jobs/news/assess'
import { buildAutoRecord } from '@/server/jobs/news/autopublish'
import { runNewsScan } from '@/server/jobs/news/scan'
import { getIncident, searchIncidents } from '@/server/public/incidents'
import { CHECKLIST_ALL, asApp, asOwner, completeDraft, rejectionCode, team } from './helpers'

let t: Awaited<ReturnType<typeof team>>
let run = ''
/** The articles the stand-in news index lists this test, and the model's reading of each. */
let world: { key: string; title: string; reading: NewsAssessment }[] = []
/** Which search lists them: GDELT (the default) or Bing News. */
let via: 'gdelt' | 'bing' = 'gdelt'

/** A reading that passes every check, for a mosque in a town of its own (Vermont), so no other test's records look like duplicates. */
const publishable = (town: string, date: string, over: Partial<NewsAssessment> = {}): NewsAssessment => ({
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

const article = (key: string) => `https://autonews.example/${run}/${key}`
const page = `<html><body><article>${[
  'Police in the town said the front wall of the mosque was spray-painted overnight with an anti-Muslim slur.',
  'Members of the congregation found the graffiti before morning prayers and called the police department.',
  'Investigators said they were reviewing camera footage from nearby businesses and asked witnesses to come forward.',
]
  .map((p) => `<p>${p}</p>`)
  .join('')}</article></body></html>`

/** Bing News RSS, dated now: each link is Bing's click-through page, with the article's address in its `url` parameter. */
const bingRss = (items: typeof world) =>
  `<rss version="2.0" xmlns:News="https://www.bing.com:443/news/search?format=rss"><channel>${items
    .map(
      (w) =>
        `<item><title>${w.title}</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=T1&amp;url=${encodeURIComponent(article(w.key))}&amp;c=1&amp;mkt=en-us</link>` +
        `<pubDate>${new Date().toUTCString()}</pubDate><News:Source>Auto News</News:Source></item>`,
    )
    .join('')}</channel></rss>`

const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input)
  const host = new URL(url).hostname
  if (host === 'api.gdeltproject.org')
    return Response.json({
      articles: (via === 'gdelt' ? world : []).map((w) => ({ url: article(w.key), title: w.title, domain: 'autonews.example', seendate: '20261026T140000Z' })),
    })
  if (host === 'www.bing.com') return new Response(bingRss(via === 'bing' ? world : []))
  if (host === 'news.google.com' || host === 'www.cair.com') return new Response('<rss version="2.0"><channel></channel></rss>')
  if (url.includes(run)) return new Response(page)
  return new Response('not found', { status: 404 })
}) as typeof fetch

function model(): ScanClient {
  return {
    beta: {
      messages: {
        parse: (async (params: { messages: { content: string }[] }) => {
          const headline = /Headline: (.*)/.exec(params.messages[0]!.content)![1]!
          const w = world.find((x) => x.title === headline)!
          return { stop_reason: 'end_turn', parsed_output: w.reading, model: 'claude-opus-5-5', usage: { input_tokens: 100, output_tokens: 80, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 } }
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
}

const scan = (over: Parameters<typeof runNewsScan>[0] = {}) =>
  runNewsScan({ fetchImpl: fakeFetch, client: model(), autopublish: true, maxAutoPublishPerDay: 100, maxLeadsPerDay: 1000, concurrency: 1, gdelt: { gapMs: 0 }, ...over })

const town = () => `Autoville ${randomUUID().slice(0, 6)}`

/** One record published by the scan, through the whole pass. */
async function publishOne(over: Partial<NewsAssessment> = {}) {
  run = `auto${randomUUID().slice(0, 8)}`
  world = [{ key: 'story', title: `Mosque spray-painted with slur ${run}`, reading: publishable(town(), '2026-09-10', over) }]
  const res = await scan()
  expect(res.published).toBe(1)
  return res.publishedRecords[0]!
}

async function candidates() {
  return adminDb().select().from(newsCandidates).where(sql`${newsCandidates.url} LIKE ${`%${run}%`}`)
}

/** A draft written by the news scan's account, not yet published. */
async function scanDraft(over: Partial<NewsAssessment> = {}, level: 'V1' | 'V2' = 'V1') {
  const [lead] = await adminDb().insert(leads).values({ source: 'news_monitor', headline: 'A test lead', url: 'https://autonews.example/draft' }).returning({ id: leads.id })
  const draft = buildAutoRecord({
    assessment: { ...publishable(town(), '2026-08-01', over), possible_duplicates: [] },
    model: 'claude-opus-5-5',
    article: { url: `https://autonews.example/draft/${randomUUID()}`, headline: 'Mosque spray-painted', outlet: 'Auto News', publishedAt: null },
    leadId: lead!.id,
    today: todayIso(),
  })
  return withActor(NEWS_SCAN_ACTOR_ID, 'test draft', async (tx) => {
    const id = (await tx.execute<{ id: string }>(sql`select record.next_id('US', 2026) as id`)).rows[0]!.id
    await tx.insert(incidents).values({ id, ...wf.incidentValues({ ...draft, verificationLevel: level }), createdBy: NEWS_SCAN_ACTOR_ID, leadId: lead!.id })
    await wf.syncChildren(tx, id, draft, NEWS_SCAN_ACTOR_ID)
    return id
  })
}

const autopublish = (actor: string, id: string) => withActor(actor, 'x', (tx) => tx.execute(sql`select record.autopublish_incident(${id}, 'x', '1.0')`))

beforeAll(async () => {
  t = await team()
})

beforeEach(async () => {
  world = []
  via = 'gdelt'
  // Each test reads only its own articles.
  await adminDb().update(newsCandidates).set({ status: 'skipped' }).where(inArray(newsCandidates.status, ['pending', 'working']))
})

describe('publishing from news reports', () => {
  it('publishes a reading that passes every check, labelled, with its lead and article linked', async () => {
    const { id, sourceIds } = await publishOne()
    const [c] = await candidates()
    expect(c).toMatchObject({ status: 'lead', note: `Published automatically as ${id}.` })
    const [lead] = await adminDb().select().from(leads).where(eq(leads.id, c!.leadId!))
    expect(lead).toMatchObject({ status: 'new_incident', incidentId: id, triagedBy: NEWS_SCAN_ACTOR_ID, url: article('story') })
    const [inc] = await adminDb().select().from(incidents).where(eq(incidents.id, id))
    expect(inc).toMatchObject({ leadId: lead!.id, createdBy: NEWS_SCAN_ACTOR_ID, workflowStatus: 'published', verificationLevel: 'V1', perpetratorNames: [] })

    // The public view, read as the public role.
    const pub = (await getIncident(id))!
    expect(pub).toMatchObject({ autoPublished: true, verificationLevel: 'V1', legalStatus: 'under_investigation', perpetratorNames: [], statements: [] })
    expect(pub.title).toMatch(/^Mosque in Autoville .*, Vermont, spray-painted with an anti-Muslim slur$/)
    expect(pub.summary).toMatch(/police said\.\[1\] Police said they are investigating\.\[1\]$/)
    expect(JSON.stringify(pub)).not.toContain('Doe')
    expect(pub.sources).toHaveLength(1)
    expect(pub.sources[0]).toMatchObject({ n: 1, url: article('story'), outlet: 'autonews.example', title: `Mosque spray-painted with slur ${run}`, source_type: 'news', archived_url: null })
    expect(pub.legalEvents).toEqual([expect.objectContaining({ event_type: 'under_investigation', date: '2026-09-10', source_n: 1 })])
    expect(pub.changeLog.map((e) => e.note)).toEqual([AUTO_PUBLISHED_CHANGE_NOTE])

    // Single-source: listed with V1 included, outside the verified (default) views.
    const all = await searchIncidents({ ...EMPTY_FILTERS, v: ['V1', 'V2', 'V3'] }, { sort: 'newest', page: 1, pageSize: 1000 })
    expect(all.rows.find((r) => r.id === id)?.autoPublished).toBe(true)
    const verified = await searchIncidents({ ...EMPTY_FILTERS, v: ['V2', 'V3'] }, { sort: 'newest', page: 1, pageSize: 1000 })
    expect(verified.rows.map((r) => r.id)).not.toContain(id)

    // No review behind it, and the news scan's account named as publisher, in the snapshot, the change log and the audit log.
    const [snap] = await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, id))
    expect(snap).toMatchObject({ autoPublished: true, approvedReviewId: null, publishedBy: NEWS_SCAN_ACTOR_ID })
    const [publication] = await adminDb().select().from(publications).where(eq(publications.incidentId, id))
    expect(publication).toMatchObject({ action: 'published', actorId: NEWS_SCAN_ACTOR_ID, reviewId: null })
    const logged = await adminDb().select().from(auditLog).where(inArray(auditLog.entityId, [id, lead!.id]))
    expect(logged.map((a) => a.action).sort()).toEqual(['incident.auto_published', 'incident.create', 'lead.create'])
    expect(logged.every((a) => a.actorId === NEWS_SCAN_ACTOR_ID)).toBe(true)

    // The article is a source like any other: the archiving job picks it up.
    const [src] = await adminDb().select().from(sources).where(eq(sources.incidentId, id))
    expect(sourceIds).toEqual([src!.id])
    expect(src).toMatchObject({ archiveStatus: 'pending', createdBy: NEWS_SCAN_ACTOR_ID })
  })

  it('with NEWS_SCAN_BING=on, publishes an article found through Bing News, read and cited at its publisher', async () => {
    run = `auto${randomUUID().slice(0, 8)}`
    via = 'bing'
    world = [{ key: 'story', title: `Mosque spray-painted with slur ${run}`, reading: publishable(town(), '2026-01-20') }]
    // Off by default: Bing is not asked, so nothing is found.
    expect(await scan()).toMatchObject({ added: 0, published: 0 })
    process.env.NEWS_SCAN_BING = 'on'
    try {
      const res = await scan()
      expect(res).toMatchObject({ published: 1, leads: 1 })
      const [c] = await candidates()
      expect(c).toMatchObject({ url: article('story'), leadSource: 'news_monitor', outlet: 'Auto News', note: `Published automatically as ${res.publishedRecords[0]!.id}.` })
      expect(c!.feed).toMatch(/^bing-\d+$/)
      const pub = (await getIncident(res.publishedRecords[0]!.id))!
      expect(pub.autoPublished).toBe(true)
      expect(pub.sources).toEqual([expect.objectContaining({ n: 1, url: article('story'), outlet: 'Auto News', title: `Mosque spray-painted with slur ${run}` })])
    } finally {
      delete process.env.NEWS_SCAN_BING
    }
  })

  it('publishes from the lead an article already has, when a refused key had sent it to the inbox unread', async () => {
    run = `auto${randomUUID().slice(0, 8)}`
    world = [{ key: 'unread', title: `Mosque spray-painted with slur ${run}`, reading: publishable(town(), '2026-01-25') }]
    // As the scan left it before it stopped on a refused key: a lead, and the article with only the error as its note.
    const [lead] = await adminDb().insert(leads).values({ source: 'news_monitor', headline: world[0]!.title, url: article('unread') }).returning({ id: leads.id })
    await adminDb()
      .insert(newsCandidates)
      .values({
        url: article('unread'),
        headline: world[0]!.title,
        outlet: 'autonews.example',
        feed: 'gdelt',
        leadSource: 'news_monitor',
        status: 'lead',
        leadId: lead!.id,
        attempts: 1,
        assessedAt: new Date(),
        note: '401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"}}',
      })
    const res = await scan({ collect: false })
    expect(res).toMatchObject({ requeued: 1, reread: 1, leads: 0, published: 1 })
    const id = res.publishedRecords[0]!.id
    const [c] = await candidates()
    expect(c).toMatchObject({ status: 'lead', leadId: lead!.id, note: `Published automatically as ${id}.` })
    // The same lead, triaged by the scan as the new incident, linked both ways; no second lead.
    expect(await adminDb().select().from(leads).where(eq(leads.url, article('unread')))).toEqual([
      expect.objectContaining({ id: lead!.id, status: 'new_incident', incidentId: id, triagedBy: NEWS_SCAN_ACTOR_ID }),
    ])
    const [inc] = await adminDb().select().from(incidents).where(eq(incidents.id, id))
    expect(inc).toMatchObject({ leadId: lead!.id, createdBy: NEWS_SCAN_ACTOR_ID, workflowStatus: 'published' })
    expect((await getIncident(id))?.autoPublished).toBe(true)
    const logged = await adminDb().select().from(auditLog).where(eq(auditLog.entityId, lead!.id))
    expect(logged.map((a) => a.action)).toEqual(['lead.new_incident'])
  })

  it('keeps every other reading a lead, exactly as before, and says why a new incident was not published', async () => {
    run = `auto${randomUUID().slice(0, 8)}`
    world = [
      { key: 'medium', title: `Possible mosque vandalism ${run}`, reading: publishable(town(), '2026-07-01', { confidence: 'medium' }) },
      { key: 'update', title: `Charge filed in mosque case ${run}`, reading: publishable(town(), '2026-06-01', { relevance: 'case_update' }) },
    ]
    const before = await adminDb().select({ n: sql<number>`count(*)::int` }).from(incidents)
    const res = await scan()
    expect(res).toMatchObject({ autopublish: true, published: 0, leads: 2 })
    expect(await adminDb().select({ n: sql<number>`count(*)::int` }).from(incidents)).toEqual(before)
    const found = await candidates()
    const byKey = (k: string) => found.find((c) => c.url.endsWith(`/${k}`))!
    expect(byKey('medium').note).toBe('Not published automatically: confidence is medium.')
    expect(byKey('update').note).toBeNull()
    const made = await adminDb().select().from(leads).where(inArray(leads.id, found.map((c) => c.leadId!)))
    expect(made.every((l) => l.status === 'new' && l.incidentId === null)).toBe(true)
  })

  it('never publishes with the setting off, or with the keyword rule', async () => {
    run = `auto${randomUUID().slice(0, 8)}`
    world = [{ key: 'off', title: `Mosque spray-painted with slur ${run}`, reading: publishable(town(), '2026-05-01') }]
    expect(await scan({ autopublish: false })).toMatchObject({ autopublish: false, published: 0, leads: 1 })
    run = `auto${randomUUID().slice(0, 8)}`
    world = [{ key: 'kw', title: `Mosque vandalized with slur ${run}`, reading: publishable(town(), '2026-05-01') }]
    expect(await scan({ client: null })).toMatchObject({ ai: false, autopublish: false, published: 0, leads: 1 })
  })

  it('stops at the daily cap, counted over the last 24 hours', async () => {
    const [done] = await adminDb()
      .select({ n: sql<number>`count(*)::int` })
      .from(publications)
      .where(and(eq(publications.actorId, NEWS_SCAN_ACTOR_ID), sql`${publications.createdAt} > now() - interval '24 hours'`))
    run = `auto${randomUUID().slice(0, 8)}`
    world = [
      { key: 'first', title: `Mosque spray-painted with slur ${run}`, reading: publishable(town(), '2026-04-01') },
      { key: 'second', title: `Islamic center vandalized ${run}`, reading: publishable(town(), '2026-03-01') },
    ]
    const res = await scan({ maxAutoPublishPerDay: done!.n + 1 })
    expect(res).toMatchObject({ published: 1, leads: 2 })
    const notes = (await candidates()).map((c) => c.note)
    expect(notes).toContain('Not published automatically: daily limit reached.')
  })

  it('publishes one incident once, even when two articles about it are read at the same time', async () => {
    run = `auto${randomUUID().slice(0, 8)}`
    const place = town()
    world = [
      { key: 'a', title: `Mosque spray-painted with slur ${run}`, reading: publishable(place, '2026-02-10') },
      { key: 'b', title: `Slur painted on mosque wall ${run}`, reading: publishable(place, '2026-02-10') },
    ]
    const res = await scan({ concurrency: 2 })
    expect(res).toMatchObject({ published: 1, leads: 2 })
    const held = (await candidates()).find((c) => c.note?.startsWith('Not published'))!
    expect(held.note).toContain(`possible duplicate of ${res.publishedRecords[0]!.id}`)
    expect(held.assessment?.possible_duplicates).toContain(res.publishedRecords[0]!.id)
  })
})

describe('what the database allows', () => {
  it('lets only the news scan’s account publish without review', async () => {
    const id = await scanDraft()
    expect(await rejectionCode(autopublish(t.senior.id, id))).toBe('autopublish_requires_news_scan')
  })

  it('refuses a record a person drafted, or one a person has edited', async () => {
    const { id: theirs } = await wf.saveIncident(t.author, completeDraft({ verificationLevel: 'V1' }), 'x')
    expect(await rejectionCode(autopublish(NEWS_SCAN_ACTOR_ID, theirs))).toBe('autopublish_own_drafts_only')
    const edited = await scanDraft()
    const { draft } = (await wf.loadDraft(edited))!
    await wf.saveIncident(t.author, { ...draft, lat: 44.26, lng: -72.58 }, 'placed on the map')
    expect(await rejectionCode(autopublish(NEWS_SCAN_ACTOR_ID, edited))).toBe('autopublish_record_edited_by_a_person')
  })

  it('publishes only single-source records this way, and only once', async () => {
    expect(await rejectionCode(autopublish(NEWS_SCAN_ACTOR_ID, await scanDraft({}, 'V2')))).toBe('autopublish_requires_single_source')
    const { id } = await publishOne()
    expect(await rejectionCode(autopublish(NEWS_SCAN_ACTOR_ID, id))).toBe('autopublish_requires_draft')
  })

  it('stops even the schema owner from writing an auto-published snapshot directly', async () => {
    const id = await scanDraft()
    const code = await asOwner(async (c) => {
      try {
        await c.query(
          `INSERT INTO record.published_incidents (id, revision, slug, title, summary, date_start, state_fips, incident_types, target_type, severity,
             state_code, verification_level, legal_status, source_types, source_count, sources, legal_events, statements, cases,
             methodology_version, is_demo, created_at, published_at, updated_at, approved_review_id, published_by, auto_published, search_text)
           VALUES ($1, 1, 's', 't', 's', '2026-01-01', '50', '{VAND}', 'other', 1, 'VT', 'V1', 'unknown', '{news}', 1, '[{}]', '[]', '[]', '[]',
             '1.0', false, now(), now(), now(), NULL, $2, true, 'x')`,
          [id, NEWS_SCAN_ACTOR_ID],
        )
        return 'inserted'
      } catch (e) {
        return (e as Error).message.split(':')[0]
      }
    })
    expect(code).toBe('autopublish_via_autopublish_incident_only')
  })

  it('keeps the news scan’s account fixed, unable to sign in, and out of the Users list', async () => {
    const res = await adminDb().execute<{ id: string }>(sql`select record.news_scan_actor() as id`)
    expect(res.rows[0]!.id).toBe(NEWS_SCAN_ACTOR_ID)
    const [account] = await adminDb().select().from(users).where(eq(users.id, NEWS_SCAN_ACTOR_ID))
    expect(account).toMatchObject({ active: false, role: 'contributor', passwordHash: '!' })
    const updates = [`UPDATE record.users SET active = true WHERE id = $1`, `UPDATE record.users SET role = 'admin' WHERE id = $1`, `UPDATE record.users SET password_hash = 'x' WHERE id = $1`]
    for (const q of updates) {
      const msg = await asApp((c) => c.query(q, [NEWS_SCAN_ACTOR_ID]).then(() => 'ok', (e: Error) => e.message))
      expect(msg, q).toMatch(/^news_scan_account_is_fixed/)
    }
    // The app role cannot delete accounts at all; the schema owner cannot delete this one.
    const del = await asOwner((c) => c.query(`DELETE FROM record.users WHERE id = $1`, [NEWS_SCAN_ACTOR_ID]).then(() => 'ok', (e: Error) => e.message))
    expect(del).toMatch(/^news_scan_account_is_fixed/)
    expect((await listUsers()).map((u) => u.id)).not.toContain(NEWS_SCAN_ACTOR_ID)
    await expect(updateUser({ ...t.senior, role: 'admin' }, NEWS_SCAN_ACTOR_ID, 'reset_password')).rejects.toThrow(/cannot be changed/)
  })
})

describe('what editors do with it', () => {
  it('confirm it the usual way: edit, a second editor approves, publish; the label goes away', async () => {
    const { id } = await publishOne()
    const { draft } = (await wf.loadDraft(id))!
    await wf.saveIncident(t.author, { ...draft, lat: 44.26, lng: -72.58 }, 'checked against the article; placed on the map')
    // Still the unreviewed version in public, with its label, until the reviewed one is published.
    expect((await getIncident(id))?.autoPublished).toBe(true)
    await wf.submitForReview(t.author, id)
    expect(await rejectionCode(wf.reviewIncident(t.author, id, 'approved', CHECKLIST_ALL, ''))).toBe('reviewer_edited_revision')
    await wf.reviewIncident(t.reviewer, id, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(t.senior, id, 'Reviewed by an editor; map position added.')
    const pub = (await getIncident(id))!
    expect(pub.autoPublished).toBe(false)
    expect(pub.changeLog.map((e) => e.note)).toEqual([AUTO_PUBLISHED_CHANGE_NOTE, 'Reviewed by an editor; map position added.'])
    const [snap] = await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, id))
    expect(snap?.approvedReviewId).not.toBeNull()
  })

  it('cannot confirm it as it stands: no one approves the news scan’s text until a person has edited it', async () => {
    const { id } = await publishOne()
    // The path one senior editor could once take alone: unpublish, submit, approve unedited, publish.
    await wf.unpublishIncident(t.senior, id, 'Taken down to be confirmed.')
    await wf.submitForReview(t.senior, id)
    expect(await rejectionCode(wf.reviewIncident(t.senior, id, 'approved', CHECKLIST_ALL, ''))).toBe('news_scan_revision_unedited')
    // Nor any other editor: until a person edits it, no one has taken on the text.
    expect(await rejectionCode(wf.reviewIncident(t.reviewer, id, 'approved', CHECKLIST_ALL, ''))).toBe('news_scan_revision_unedited')
    // Only approval is refused: returning it with comments still works.
    await wf.reviewIncident(t.reviewer, id, 'returned', CHECKLIST_ALL, 'Check the date against the article.')
    expect(await getIncident(id)).toBeNull()

    // Allowed: one editor edits it and a second approves it, here the senior editor who took it down.
    const { draft } = (await wf.loadDraft(id))!
    await wf.saveIncident(t.author, { ...draft, lat: 44.26, lng: -72.58 }, 'checked against the article; placed on the map')
    await wf.submitForReview(t.author, id)
    await wf.reviewIncident(t.senior, id, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(t.senior, id, 'Reviewed by an editor; map position added.')
    const pub = (await getIncident(id))!
    expect(pub.autoPublished).toBe(false)
    expect(pub.changeLog.at(-1)?.note).toBe('Reviewed by an editor; map position added.')
  })

  it('will not publish it on an approval given before that rule, without a person’s edit', async () => {
    const { id } = await publishOne()
    await wf.unpublishIncident(t.senior, id, 'Taken down to be confirmed.')
    await wf.submitForReview(t.senior, id)
    // An approval of the unedited text, as one given before the rule existed: written past the review trigger by the schema owner.
    await asOwner(async (c) => {
      await c.query('BEGIN')
      try {
        await c.query('ALTER TABLE record.reviews DISABLE TRIGGER reviews_before_insert')
        await c.query(`SELECT set_config('app.actor_id', $1, true)`, [t.senior.id])
        await c.query(
          `INSERT INTO record.reviews (incident_id, revision, reviewer_id, decision, chk_sources_cited, chk_allegations_labelled, chk_victim_privacy, chk_location_precision, chk_taxonomy_correct)
           SELECT id, revision, $2, 'approved', true, true, true, true, true FROM record.incidents WHERE id = $1`,
          [id, t.senior.id],
        )
        await c.query('ALTER TABLE record.reviews ENABLE TRIGGER reviews_before_insert')
        await c.query('COMMIT')
      } catch (e) {
        await c.query('ROLLBACK')
        throw e
      }
    })
    const [inc] = await adminDb().select({ status: incidents.workflowStatus }).from(incidents).where(eq(incidents.id, id))
    expect(inc?.status).toBe('approved')
    expect(await rejectionCode(wf.publishIncident(t.senior, id, 'Confirmed.'))).toBe('news_scan_revision_unedited')
    expect(await getIncident(id)).toBeNull()
  })

  it('unpublish it at once, then exclude it', async () => {
    const { id } = await publishOne()
    await wf.unpublishIncident(t.senior, id, 'Not an anti-Muslim incident, on a closer reading.')
    expect(await getIncident(id)).toBeNull()
    await wf.excludeIncident(t.reviewer, id, 'Police ruled out an anti-Muslim element.')
    const [inc] = await adminDb().select({ status: incidents.workflowStatus }).from(incidents).where(eq(incidents.id, id))
    expect(inc?.status).toBe('excluded')
  })
})

describe('archiving its source', () => {
  let server: http.Server
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const target = req.url?.slice('/save/'.length) ?? ''
      res.writeHead(302, { Location: `/web/20261026120000/${target}` })
      res.end()
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    process.env.WAYBACK_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    delete process.env.WAYBACK_ACCESS_KEY
  })
  afterAll(() => {
    server.close()
    delete process.env.WAYBACK_BASE_URL
  })

  it('adds the archived copy to the live, still-labelled record', async () => {
    const { id, sourceIds } = await publishOne()
    expect((await archivePending({ ids: sourceIds })).archived).toBe(1)
    const pub = (await getIncident(id))!
    expect(pub.sources[0]?.archived_url).toMatch(/^https:\/\/web\.archive\.org\/web\/20261026120000\//)
    expect(pub.autoPublished).toBe(true)
  })
})
