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
import { and, eq, inArray, notInArray } from 'drizzle-orm'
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
    expect(out).toEqual({ dryRun: true, created: [{ key: 'test-0001', leadId: null, sources: 2, possibleDuplicates: [], possibleGroups: [] }], skipped: [] })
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
    expect(again).toEqual({ dryRun: false, created: [], skipped: [{ key: 'test-0001', why: 'every source is held already (sent before)' }] })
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
