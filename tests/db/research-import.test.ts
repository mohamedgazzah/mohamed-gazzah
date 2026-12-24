/**
 * Research leads (DECISIONS.md, item 107): incidents found by researching
 * published sources are filed as leads, each source one of the lead's reports
 * with its own reading and kind of source, for an editor to read and vote on.
 * A prosecutor's release read in full makes the record confirmed by
 * authorities (V3); an incident before 2020 is a labelled backfill record.
 * Sending the same incidents again adds nothing.
 *
 * One-editor mode needs a single active account that can review, so this file
 * sets the others aside for its run and restores them afterwards, as
 * tests/db/lead-votes.test.ts does.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb } from '@/db/admin'
import { auditLog, incidents, leads, newsCandidates, publishedIncidents, users } from '@/db/schema'
import { NewsAssessmentSchema, type NewsAssessment } from '@/lib/news-assessment'
import { approveLead, leadProposal } from '@/server/admin/leads'
import type { SessionUser } from '@/server/admin/session'
import { importResearch, ResearchImportSchema, storedUrl, type ResearchIncident, type ResearchSource } from '@/server/jobs/research/import'
import { NOT_STATED } from '../fixtures/news'
import { makeUser } from './helpers'

const run = randomUUID().slice(0, 6)
const REVIEWING_ROLES = ['editor', 'senior_editor', 'admin'] as const
// Montana and a city no other test uses, so this file's leads match only each other.
const STATE = 'MT'
const CITY = `Researchton ${run}`
const CHECKED = { at: '2026-12-23T20:00:00Z', words: 900 }

let owner: SessionUser
const setAside: string[] = []

const reading = (over: Partial<NewsAssessment> = {}): NewsAssessment =>
  NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'new_incident',
    confidence: 'high',
    reason: 'A man set fire to a mosque and admitted he targeted it because its members are Muslim (criteria 1–3).',
    incident_date: '2016-11-04',
    date_precision: 'day',
    city: CITY,
    state_code: STATE,
    incident_types: ['ARSN'],
    target_type: 'mosque_islamic_center',
    bias_indicators: ['target_selection', 'hate_crime_charge'],
    severity: 3,
    legal_status: 'sentenced',
    legal_status_date: '2017-09-12',
    hate_crime_charged: 'yes',
    summary: 'A man set fire to the Researchton mosque and later pleaded guilty to a federal hate crime.',
    person_names: ['John Roe'],
    charged_names: ['John Roe'],
    public_title: `Arson at a mosque in Researchton, Montana ${run}`,
    public_summary: [
      'A man set fire to a mosque in Researchton, prosecutors said.',
      'He pleaded guilty to a federal hate crime and was sentenced, prosecutors said.',
    ],
    complete: true,
    ...over,
  })

const release = (over: Partial<ResearchSource> = {}): ResearchSource => ({
  url: `https://www.justice.gov/usao-mt/pr/researchton-mosque-arson-${run}`,
  source_type: 'prosecutor',
  publisher: 'U.S. Department of Justice',
  title: 'Researchton man sentenced for setting fire to mosque',
  published_date: '2017-09-12',
  author: null,
  passage: null,
  quotes: ['admitted that he set fire to the mosque because of the religious beliefs of its members'],
  reading: reading(),
  checked: CHECKED,
  ...over,
})

const news = (over: Partial<ResearchSource> = {}): ResearchSource => ({
  url: `https://researchton-tribune.example/${run}/mosque-fire`,
  source_type: 'news',
  publisher: 'Researchton Tribune',
  title: 'Fire damages Researchton mosque',
  published_date: '2016-11-05',
  author: 'Jane Doe',
  passage: null,
  quotes: ['Fire investigators said the blaze at the mosque was set deliberately'],
  reading: reading({ legal_status: 'under_investigation', legal_status_date: '2016-11-05', hate_crime_charged: 'unknown', bias_indicators: ['target_selection'], person_names: [], charged_names: [] }),
  checked: CHECKED,
  ...over,
})

const incident = (key: string, sources: ResearchSource[]): ResearchIncident => ResearchImportSchema.parse({ incidents: [{ key, sources }] }).incidents[0]!

beforeAll(async () => {
  owner = await makeUser('admin', 'owner')
  const others = await adminDb()
    .update(users)
    .set({ active: false })
    .where(and(eq(users.active, true), inArray(users.role, [...REVIEWING_ROLES]), notInArray(users.id, [owner.id])))
    .returning({ id: users.id })
  setAside.push(...others.map((u) => u.id))
})

afterAll(async () => {
  if (setAside.length) await adminDb().update(users).set({ active: true }).where(inArray(users.id, setAside))
})

describe('what research may send', () => {
  it('takes only sources read in full that report an incident in one state, and gives a page about several incidents its own link to each', () => {
    const bad = ResearchImportSchema.safeParse({
      incidents: [
        { key: 'x-0001', sources: [release({ reading: reading({ relevance: 'case_update' }) })] },
        { key: 'x-0002', sources: [release(), news({ reading: reading({ state_code: 'WY' }) })] },
        { key: 'x-0003', sources: [release({ reading: reading({ complete: false }) })] },
        { key: 'x-0004', sources: [release({ source_type: 'social_media' as never })] },
        { key: 'x-0005', sources: [release({ url: 'https://www.justice.gov/page#part' })] },
      ],
    })
    expect(bad.success).toBe(false)
    const messages = bad.error!.issues.map((i) => i.message)
    expect(messages).toEqual(
      expect.arrayContaining([
        'x-0001: no source reports the incident itself (relevance new_incident)',
        'x-0002: the sources give different states (MT, WY)',
        'x-0003: source 1 was not read in full',
      ]),
    )
    expect(bad.error!.issues.some((i) => i.path.join('.') === 'incidents.3.sources.0.source_type')).toBe(true)
    expect(bad.error!.issues.some((i) => i.path.join('.') === 'incidents.4.sources.0.url')).toBe(true)
    expect(storedUrl({ url: 'https://www.justice.gov/hatecrimes/hate-crimes-case-examples', passage: 'Montana | September 12, 2017 | Religion - arson' })).toBe(
      'https://www.justice.gov/hatecrimes/hate-crimes-case-examples#:~:text=Montana%20%7C%20September%2012%2C%202017%20%7C%20Religion%20%2D%20arson',
    )
  })
})

describe('a research lead', () => {
  it('works out the leads and changes nothing on a dry run', async () => {
    const out = await importResearch([incident('test-0001', [release(), news()])], { now: new Date(), dryRun: true })
    expect(out).toEqual({ dryRun: true, created: [{ key: 'test-0001', leadId: null, sources: 2, possibleDuplicates: [], possibleGroups: [] }], added: [], skipped: [] })
    expect(await adminDb().select().from(newsCandidates).where(eq(newsCandidates.url, release().url))).toEqual([])
  })

  it('is filed with each source as a report, and makes a backfill record confirmed by authorities, which the editor’s vote publishes', async () => {
    const out = await importResearch([incident('test-0001', [release(), news()])], { now: new Date() })
    expect(out.skipped).toEqual([])
    const leadId = out.created[0]!.leadId!
    const [lead] = await adminDb().select().from(leads).where(eq(leads.id, leadId))
    expect(lead).toMatchObject({ source: 'research', status: 'new', headline: release().title, url: release().url, outlet: 'U.S. Department of Justice', publishedDate: '2017-09-12' })
    const reports = await adminDb().select().from(newsCandidates).where(eq(newsCandidates.leadId, leadId))
    expect(reports.map((r) => [r.url, r.status, r.leadSource, r.feed, r.model]).sort()).toEqual(
      [
        [news().url, 'lead', 'research', 'research', 'Claude Code research'],
        [release().url, 'lead', 'research', 'research', 'Claude Code research'],
      ].sort(),
    )
    const doj = reports.find((r) => r.url === release().url)!
    expect(doj.assessment!.article).toEqual({ outlet: 'U.S. Department of Justice', title: release().title, published_date: '2017-09-12', author: null, wire: null, from_page: true, source_type: 'prosecutor' })
    expect(doj.assessment!.research).toEqual({ key: 'test-0001', passage: null, quotes: release().quotes, checked: CHECKED })
    const [made] = await adminDb().select().from(auditLog).where(and(eq(auditLog.entityId, leadId), eq(auditLog.action, 'lead.create')))
    expect(made).toMatchObject({ actorId: null, details: expect.objectContaining({ via: 'research', key: 'test-0001', sources: 2 }) })

    const view = (await leadProposal(owner, lead!))!
    expect(view.proposal).toMatchObject({ kind: 'record', built: { missing: [] } })
    if (view.proposal.kind !== 'record') throw new Error('expected a record')
    const draft = view.proposal.built.draft!
    expect(draft).toMatchObject({ verificationLevel: 'V3', tags: ['backfill'], dateStart: '2016-11-04', legalStatus: 'sentenced', hateCrimeCharged: 'yes' })
    expect(draft.sources.map((s) => [s.outlet, s.sourceType])).toEqual([
      ['U.S. Department of Justice', 'prosecutor'],
      ['Researchton Tribune', 'news'],
    ])
    expect(view.proposal.built.filled).toEqual(
      expect.arrayContaining([
        'Tag: backfill, as it happened before January 1, 2020; inclusion criterion 1 allows an earlier record only as a labelled backfill.',
        'Verification: V1 → V3 (confirmed by authorities), as a prosecutor’s release read in full (U.S. Department of Justice) reports it.',
      ]),
    )

    const voted = await approveLead(owner, leadId, view.fingerprint)
    expect(voted.result).toBe('published')
    const [snap] = await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, voted.id))
    expect(snap).toMatchObject({ verificationLevel: 'V3', dateStart: '2016-11-04', sourceCount: 2, autoPublished: false })
    const [inc] = await adminDb().select({ tags: incidents.tags, leadId: incidents.leadId }).from(incidents).where(eq(incidents.id, voted.id))
    expect(inc).toEqual({ tags: ['backfill'], leadId })
  })

  it('is not filed again when sent again, nor when one of its sources is held already', async () => {
    const again = await importResearch([incident('test-0001', [release(), news()])], { now: new Date() })
    expect(again).toEqual({ dryRun: false, created: [], added: [], skipped: [{ key: 'test-0001', why: 'every source is held already (sent before)' }] })
    const other = news({ url: `https://researchton-tribune.example/${run}/second-story` })
    const part = await importResearch([incident('test-0002', [release(), other])], { now: new Date() })
    expect(part.created).toEqual([])
    expect(part.skipped[0]!.why).toBe(`1 of its 2 sources are held already: ${release().url}`)
    expect(await adminDb().select().from(newsCandidates).where(eq(newsCandidates.url, other.url))).toEqual([])
  })

  it('files two incidents on one page of cases, each with its own link to its passage', async () => {
    const page = `https://www.justice.gov/hatecrimes/case-examples-${run}`
    const first = release({ url: page, title: 'Hate Crimes Case Examples', passage: 'Montana | September 12, 2017 | Religion', reading: reading({ city: `Northfield ${run}` }) })
    const second = release({ url: page, title: 'Hate Crimes Case Examples', passage: 'Montana | March 3, 2015 | Religion', reading: reading({ city: `Southfield ${run}`, incident_date: '2015-01-10', legal_status_date: '2015-03-03' }) })
    const out = await importResearch([incident('test-0003', [first]), incident('test-0004', [second])], { now: new Date() })
    expect(out.skipped).toEqual([])
    expect(out.created.map((c) => c.key)).toEqual(['test-0003', 'test-0004'])
    const rows = await adminDb()
      .select({ url: newsCandidates.url })
      .from(newsCandidates)
      .where(inArray(newsCandidates.leadId, out.created.map((c) => c.leadId!)))
    expect(rows.map((r) => r.url).sort()).toEqual([storedUrl(second), storedUrl(first)].sort())
    expect(storedUrl(first)).toBe(`${page}#:~:text=Montana%20%7C%20September%2012%2C%202017%20%7C%20Religion`)
  })
})

describe('further sources for an incident filed already', () => {
  // A city of its own, so these leads match only each other.
  const at = (over: Partial<NewsAssessment> = {}) => reading({ city: `Laterfield ${run}`, ...over })
  const first = () => news({ url: `https://laterfield-news.example/${run}/fire`, publisher: 'Laterfield News', reading: at({ legal_status: 'under_investigation', legal_status_date: '2016-11-05', hate_crime_charged: 'unknown', bias_indicators: ['target_selection'], person_names: [], charged_names: [] }) })
  const later = () => release({ url: `https://www.justice.gov/usao-mt/pr/laterfield-${run}`, reading: at() })
  const asked = (key: string, sources: ResearchSource[]) => ResearchImportSchema.parse({ incidents: [{ key, add_to_lead: true, sources }] }).incidents[0]!

  it('join the open research lead that holds its key, its first sources as they were', async () => {
    const filed = await importResearch([incident('later-0001', [first()])], { now: new Date() })
    const leadId = filed.created[0]!.leadId!

    const dry = await importResearch([asked('later-0001', [first(), later()])], { now: new Date(), dryRun: true })
    expect(dry).toEqual({ dryRun: true, created: [], added: [{ key: 'later-0001', leadId, sources: 1, revised: 0, possibleDuplicates: [], possibleGroups: [] }], skipped: [] })
    expect(await adminDb().select().from(newsCandidates).where(eq(newsCandidates.url, later().url))).toEqual([])

    const out = await importResearch([asked('later-0001', [first(), later()])], { now: new Date() })
    expect(out.added).toEqual([{ key: 'later-0001', leadId, sources: 1, revised: 0, possibleDuplicates: [], possibleGroups: [] }])
    const reports = await adminDb().select({ url: newsCandidates.url, status: newsCandidates.status, leadSource: newsCandidates.leadSource }).from(newsCandidates).where(eq(newsCandidates.leadId, leadId))
    expect(reports.map((r) => r.url).sort()).toEqual([first().url, later().url].sort())
    expect(reports.every((r) => r.status === 'lead' && r.leadSource === 'research')).toBe(true)
    const [grouped] = await adminDb().select().from(auditLog).where(and(eq(auditLog.entityId, leadId), eq(auditLog.action, 'lead.grouped')))
    expect(grouped).toMatchObject({ actorId: null, details: expect.objectContaining({ via: 'research', key: 'later-0001', sources: 1 }) })
    // The lead's record now has the prosecutor's release: confirmed by authorities.
    const [lead] = await adminDb().select().from(leads).where(eq(leads.id, leadId))
    const view = (await leadProposal(owner, lead!))!
    if (view.proposal.kind !== 'record') throw new Error('expected a record')
    expect(view.proposal.built.draft).toMatchObject({ verificationLevel: 'V3', legalStatus: 'sentenced' })

    // Sent again, nothing is added.
    const again = await importResearch([asked('later-0001', [first(), later()])], { now: new Date() })
    expect(again.added).toEqual([])
    expect(again.skipped).toEqual([{ key: 'later-0001', why: 'every source is held already (sent before)' }])
  })

  it('are not added when no open research lead holds the key, its held sources are another lead’s, or they give another state', async () => {
    const none = await importResearch([asked('later-0099', [news({ url: `https://laterfield-news.example/${run}/other`, reading: at() })])], { now: new Date() })
    expect(none.skipped).toEqual([{ key: 'later-0099', why: 'no research lead holds this key: send it without add_to_lead' }])

    const filed = await importResearch([incident('later-0002', [news({ url: `https://laterfield-news.example/${run}/second`, reading: at({ incident_date: '2016-12-01' }) })])], { now: new Date() })
    expect(filed.created).toHaveLength(1)
    // A source held by the first lead, sent as if it were this one's.
    const theirs = await importResearch([asked('later-0002', [news({ url: `https://laterfield-news.example/${run}/second`, reading: at({ incident_date: '2016-12-01' }) }), first()])], { now: new Date() })
    expect(theirs.skipped[0]!.why).toBe(`1 of its sources are held by another lead or the news scan: ${first().url}`)

    // The lead's own reports are in Montana: a new source elsewhere is not added, whatever the line says.
    const wy = (url: string) => news({ url, reading: at({ state_code: 'WY', incident_date: '2016-12-01' }) })
    const elsewhere = await importResearch([asked('later-0002', [wy(`https://laterfield-news.example/${run}/second`), wy(`https://laterfield-news.example/${run}/wyoming`)])], { now: new Date() })
    expect(elsewhere.skipped[0]!.why).toBe("its new sources give another state than the lead's (MT)")

    // Once the lead is no longer open, its further sources go to the record through an editor.
    await adminDb().update(leads).set({ status: 'duplicate' }).where(eq(leads.id, filed.created[0]!.leadId!))
    const closed = await importResearch([asked('later-0002', [news({ url: `https://laterfield-news.example/${run}/second`, reading: at({ incident_date: '2016-12-01' }) }), news({ url: `https://laterfield-news.example/${run}/third`, reading: at({ incident_date: '2016-12-01' }) })])], { now: new Date() })
    expect(closed.skipped[0]!.why).toBe('its lead is no longer open (duplicate): further sources go to the record through an editor')
    expect(await adminDb().select().from(newsCandidates).where(eq(newsCandidates.url, `https://laterfield-news.example/${run}/third`))).toEqual([])
  })

  it('take a source the lead holds, read again, in place of the reading held, while no person has acted on the lead (item 118)', async () => {
    const url = `https://laterfield-news.example/${run}/charged`
    const was = at({ incident_date: '2016-12-20', legal_status: 'charged', legal_status_date: '2016-12-21', public_summary: ['A man threw a rock through a window of the Laterfield mosque, police said.', 'He was charged with a hate crime, police said.'] })
    const readAgain = at({ incident_date: '2016-12-20', legal_status: 'charged', legal_status_date: '2016-12-21', public_summary: ['A man allegedly threw a rock through a window of the Laterfield mosque, police said.', 'He was charged with a hate crime, police said.'] })
    const filed = await importResearch([incident('later-0003', [news({ url, reading: was })])], { now: new Date() })
    const leadId = filed.created[0]!.leadId!
    // The publish job found the page to carry a wire story since: that stays.
    await adminDb()
      .update(newsCandidates)
      .set({ assessment: sql`jsonb_set(${newsCandidates.assessment}, '{article,wire}', '"Associated Press"')` })
      .where(eq(newsCandidates.url, url))
    const summaryOf = async () => (await adminDb().select({ a: newsCandidates.assessment }).from(newsCandidates).where(eq(newsCandidates.url, url)))[0]!.a!

    const line = () => asked('later-0003', [news({ url, reading: readAgain, revise: true })])
    const dry = await importResearch([line()], { now: new Date(), dryRun: true })
    expect(dry.added).toEqual([{ key: 'later-0003', leadId, sources: 0, revised: 1, possibleDuplicates: [], possibleGroups: [] }])
    expect((await summaryOf()).public_summary![0]).toBe('A man threw a rock through a window of the Laterfield mosque, police said.')

    const out = await importResearch([line()], { now: new Date() })
    expect(out.added).toEqual([{ key: 'later-0003', leadId, sources: 0, revised: 1, possibleDuplicates: [], possibleGroups: [] }])
    const now = await summaryOf()
    expect(now.public_summary![0]).toBe('A man allegedly threw a rock through a window of the Laterfield mosque, police said.')
    expect(now.article?.wire).toBe('Associated Press')
    expect(now.research).toMatchObject({ key: 'later-0003' })
    expect(await adminDb().select().from(newsCandidates).where(eq(newsCandidates.leadId, leadId))).toHaveLength(1)
    const [revised] = await adminDb().select().from(auditLog).where(and(eq(auditLog.entityId, leadId), eq(auditLog.action, 'lead.revised')))
    expect(revised).toMatchObject({ actorId: null, details: { via: 'research', key: 'later-0003', sources_read_again: [url] } })

    // Sent again as it is now, nothing changes.
    const again = await importResearch([line()], { now: new Date() })
    expect(again.skipped).toEqual([{ key: 'later-0003', why: 'every source is held already (sent before)' }])

    // A source the lead does not hold cannot be read again; nor can a lead's once a person has acted on it.
    const stray = await importResearch([asked('later-0003', [news({ url, reading: readAgain }), news({ url: `https://laterfield-news.example/${run}/never-sent`, reading: readAgain, revise: true })])], { now: new Date(), dryRun: true })
    expect(stray.skipped).toEqual([{ key: 'later-0003', why: `1 of the sources it marks revise are not its lead's: https://laterfield-news.example/${run}/never-sent` }])
    await adminDb().insert(auditLog).values({ actorId: owner.id, action: 'lead.note', entityType: 'lead', entityId: leadId, details: {} })
    const touched = await importResearch([asked('later-0003', [news({ url, reading: was, revise: true })])], { now: new Date() })
    expect(touched.skipped).toEqual([{ key: 'later-0003', why: 'a person has acted on its lead: a source read again goes to it through an editor' }])
    expect((await summaryOf()).public_summary![0]).toBe('A man allegedly threw a rock through a window of the Laterfield mosque, police said.')

    // Only a line marked add_to_lead can mark a source revise.
    expect(ResearchImportSchema.safeParse({ incidents: [{ key: 'later-0004', sources: [news({ url: `https://laterfield-news.example/${run}/x`, reading: readAgain, revise: true })] }] }).success).toBe(false)
  })
})
