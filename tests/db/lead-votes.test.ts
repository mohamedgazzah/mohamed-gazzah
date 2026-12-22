/**
 * Read and vote in the leads inbox (DECISIONS.md, item 91): for a lead the
 * news scan has read, Approve carries out what the page showed (a new record,
 * published at once while the project has one editor; the article added to the
 * record it reports on, and the update published), Reject closes it, and "Edit
 * before approving" saves without submitting. Leads the scan closed by itself
 * are listed only under "Closed automatically". The proposals themselves are
 * unit-tested in tests/unit/lead-proposal.test.ts.
 *
 * One-editor mode needs a single active account that can review, so this file
 * sets the others aside for its run and restores them afterwards, as
 * tests/db/single-editor.test.ts does.
 */
import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, notInArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, incidents, leads, newsCandidates, publications, publishedIncidents, reviews, users } from '@/db/schema'
import { AUTO_CLOSED_REASON_PREFIX, NewsAssessmentSchema, type StoredAssessment } from '@/lib/news-assessment'
import * as wf from '@/server/admin/incidents'
import { approveLead, autoClosedCount, editLeadFirst, leadProposal, listLeads, rejectLead } from '@/server/admin/leads'
import type { SessionUser } from '@/server/admin/session'
import { NOT_STATED } from '../fixtures/news'
import { CHECKLIST_ALL, completeDraft, makeUser } from './helpers'

const run = randomUUID().slice(0, 6)
const REVIEWING_ROLES = ['editor', 'senior_editor', 'admin'] as const
// Wyoming and cities no other test uses, so this file's records match only each other.
const STATE = 'WY'
const STATE_FIPS = '56'
const city = (name: string) => `${name}ville ${run}`

let owner: SessionUser
const setAside: string[] = []

const reading = (over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'new_incident',
    confidence: 'high',
    reason: 'A mosque was vandalized with an anti-Muslim slur (criteria 1–3).',
    incident_date: '2026-10-25',
    date_precision: 'day',
    city: city('Vote'),
    state_code: STATE,
    incident_types: ['VAND'],
    target_type: 'mosque_islamic_center',
    bias_indicators: ['slur'],
    severity: 2,
    legal_status: 'under_investigation',
    legal_status_date: '2026-10-26',
    hate_crime_charged: 'unknown',
    summary: 'A mosque was spray-painted with a slur; police are investigating.',
    person_names: [],
    public_title: `Mosque in Voteville spray-painted with an anti-Muslim slur ${run}`,
    public_summary: ['A mosque was spray-painted overnight with an anti-Muslim slur, police said.', 'Police said they are investigating.'],
  }),
  possible_duplicates: [],
  ...over,
})

/**
 * A lead the scan made from an article, with its reading, as the morning scan stores them.
 * Made three days ago, so it does not count against the scan's daily lead limit in the other files' tests.
 */
async function scannedLead(a: StoredAssessment, opts: { outlet?: string; url?: string; matchedIncidentId?: string } = {}) {
  const url = opts.url ?? `https://wyoming-daily.example/${run}/${randomUUID().slice(0, 8)}`
  const headline = `Lead ${randomUUID().slice(0, 8)} - ${opts.outlet ?? 'Wyoming Daily'}`
  const db = adminDb()
  const [lead] = await db
    .insert(leads)
    .values({ source: 'news_monitor', headline, url, outlet: opts.outlet ?? 'Wyoming Daily', publishedDate: '2026-10-26', matchedIncidentId: opts.matchedIncidentId ?? null, createdAt: new Date(Date.now() - 3 * 86_400_000) })
    .returning()
  await db.insert(newsCandidates).values({
    url,
    headline,
    outlet: opts.outlet ?? 'Wyoming Daily',
    publishedAt: new Date('2026-10-26T15:00:00Z'),
    feed: 'gdelt',
    leadSource: 'news_monitor',
    status: 'lead',
    assessment: a,
    model: 'claude-opus-5-5',
    leadId: lead!.id,
    assessedAt: new Date(),
  })
  return { lead: lead!, url }
}

/** A record the owner wrote, reviewed and published (one-editor mode). */
async function publishedRecord(over: Parameters<typeof completeDraft>[0] = {}) {
  const { id } = await wf.saveIncident(owner, completeDraft({ stateFips: STATE_FIPS, lat: 44.1, lng: -107.5, ...over }), 'test record')
  await wf.submitForReview(owner, id)
  await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
  await wf.publishIncident(owner, id, 'Published.')
  return id
}

const leadRow = async (id: string) => (await adminDb().select().from(leads).where(eq(leads.id, id)))[0]!
const snapshot = async (id: string) => (await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, id)))[0]
const proposalFor = async (leadId: string) => (await leadProposal(owner, await leadRow(leadId)))!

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

describe('Approve, with one editor', () => {
  it('publishes the record built from the reading, placed like the project’s other records of the city, the vote standing for the review', async () => {
    // Another record of the same city, months earlier: not the same incident, but it places the city.
    const earlier = await publishedRecord({ city: city('Vote'), dateStart: '2026-03-01', countyFips: '56025', lat: 42.85, lng: -106.32, legalEvents: [], legalStatus: 'unknown' })
    const { lead, url } = await scannedLead(reading())
    const view = await proposalFor(lead.id)
    expect(view.oneEditor).toBe(true)
    expect(view.proposal).toMatchObject({ kind: 'record', built: { missing: [] } })
    const draft = view.proposal.kind === 'record' ? view.proposal.built.draft! : null
    expect(draft).toMatchObject({ title: reading().public_title, lat: 42.85, lng: -106.32, countyFips: '56025', verificationLevel: 'V1' })
    expect(view.proposal.kind === 'record' && view.proposal.built.filled).toEqual([`Map position: the center of ${city('Vote')}, as in ${earlier}.`, `County: 56025 (FIPS), as in ${earlier}.`])

    const out = await approveLead(owner, lead.id, view.fingerprint)
    expect(out).toMatchObject({ result: 'published' })
    expect(out.newSourceIds).toHaveLength(1)
    const snap = (await snapshot(out.id))!
    expect(snap).toMatchObject({ title: reading().public_title, singleEditorReview: true, autoPublished: false, verificationLevel: 'V1', legalStatus: 'under_investigation', countyFips: '56025' })
    expect(snap.sources).toEqual([expect.objectContaining({ n: 1, url, outlet: 'Wyoming Daily' })])
    expect(snap.summary).toBe('A mosque was spray-painted overnight with an anti-Muslim slur, police said.[1] Police said they are investigating.[1]')
    const [review] = await adminDb().select().from(reviews).where(eq(reviews.incidentId, out.id))
    expect(review).toMatchObject({ decision: 'approved', reviewerId: owner.id, singleEditorReview: true, ...CHECKLIST_ALL })
    expect(review!.comments).toContain('Approved in the leads inbox')
    expect(await leadRow(lead.id)).toMatchObject({ status: 'new_incident', incidentId: out.id, triagedBy: owner.id })
    const [inc] = await adminDb().select({ leadId: incidents.leadId, createdBy: incidents.createdBy }).from(incidents).where(eq(incidents.id, out.id))
    expect(inc).toEqual({ leadId: lead.id, createdBy: owner.id })
  })

  it('refuses a vote on anything but what the page showed', async () => {
    const { lead } = await scannedLead(reading({ city: city('Stale') }))
    await expect(approveLead(owner, lead.id, 'not-what-was-shown')).rejects.toThrow(/has changed since the page was opened/)
    expect(await leadRow(lead.id)).toMatchObject({ status: 'new' })
  })

  it('adds another outlet’s report of a recorded incident as a source, publishes the update, and marks it independently reported', async () => {
    const id = await publishedRecord({ city: city('Dup'), dateStart: '2026-10-24', verificationLevel: 'V1', legalEvents: [], legalStatus: 'unknown' })
    const { lead, url } = await scannedLead(reading({ city: city('Dup') }), { outlet: 'Casper Courier' })
    const view = await proposalFor(lead.id)
    expect(view.proposal).toMatchObject({ kind: 'attach', decision: 'duplicate', match: { id, live: true }, why: 'Same city, same type of incident, 1 day apart.' })
    if (view.proposal.kind !== 'attach') throw new Error('expected attach')
    expect(view.proposal.attachment.changes).toEqual([
      expect.stringMatching(/^Adds the article as source \[2\]: Casper Courier/),
      'Legal status: Status unknown → Under investigation, Oct 26, 2026, citing the article.',
      'Verification: V1 → V2 (independently reported), as two independent news outlets now report it.',
    ])
    const out = await approveLead(owner, lead.id, view.fingerprint)
    expect(out).toEqual({ result: 'published', id, newSourceIds: [expect.any(String)] })
    const snap = (await snapshot(id))!
    expect(snap).toMatchObject({ sourceCount: 2, verificationLevel: 'V2', legalStatus: 'under_investigation', singleEditorReview: true })
    expect(snap.sources[1]).toMatchObject({ n: 2, url, outlet: 'Casper Courier' })
    const [pub] = await adminDb().select().from(publications).where(eq(publications.incidentId, id)).orderBy(desc(publications.id)).limit(1)
    expect(pub).toMatchObject({ action: 'updated', publicNote: 'Added a report from Casper Courier, updated the legal status to under investigation and marked it independently reported (V2).' })
    expect(await leadRow(lead.id)).toMatchObject({ status: 'duplicate', incidentId: id })
  })

  it('adds the dated legal step and hate-crime charge a case update reports', async () => {
    const id = await publishedRecord({ city: city('Case'), dateStart: '2026-09-01' })
    const update = reading({ relevance: 'case_update', city: city('Case'), incident_date: '2026-09-01', legal_status: 'charged', legal_status_date: '2026-10-20', hate_crime_charged: 'yes', public_title: '', public_summary: [] })
    const { lead } = await scannedLead(update)
    const view = await proposalFor(lead.id)
    expect(view.proposal).toMatchObject({ kind: 'attach', decision: 'update', match: { id } })
    const out = await approveLead(owner, lead.id, view.fingerprint)
    expect(out.result).toBe('published')
    const { draft } = (await wf.loadDraft(id))!
    expect(draft).toMatchObject({ legalStatus: 'charged', hateCrimeCharged: 'yes' })
    expect(draft.legalEvents.map((e) => [e.eventType, e.date])).toEqual([
      ['reported', '2026-05-01'],
      ['charged', '2026-10-20'],
    ])
    expect(draft.biasIndicators).toContain('hate_crime_charge')
    expect(await leadRow(lead.id)).toMatchObject({ status: 'update', incidentId: id })
  })

  it('marks an article the record already cites a duplicate, and changes nothing else', async () => {
    const url = `https://wyoming-daily.example/${run}/already-cited`
    const base = completeDraft()
    const id = await publishedRecord({ city: city('Cited'), sources: [{ ...base.sources[0]!, url }], legalEvents: [{ ...base.legalEvents[0]!, sourceId: base.sources[0]!.id }] })
    const before = (await wf.loadDraft(id))!.incident.revision
    const { lead } = await scannedLead(reading({ city: city('Cited') }), { url })
    const view = await proposalFor(lead.id)
    expect(view.proposal).toMatchObject({ kind: 'attach', decision: 'duplicate', match: { id, citesArticle: true }, attachment: { changes: [] } })
    expect(await approveLead(owner, lead.id, view.fingerprint)).toEqual({ result: 'linked', id, newSourceIds: [] })
    expect((await wf.loadDraft(id))!.incident.revision).toBe(before)
    expect(await leadRow(lead.id)).toMatchObject({ status: 'duplicate', incidentId: id })
  })

  it('cannot approve what cannot be completed: no state, or no anti-Muslim element', async () => {
    const nowhere = await scannedLead(reading({ city: null, state_code: null }))
    const view = await proposalFor(nowhere.lead.id)
    expect(view.proposal).toMatchObject({ kind: 'record', built: { draft: null, missing: ['The article does not say where in the United States it happened.'] } })
    await expect(approveLead(owner, nowhere.lead.id, view.fingerprint)).rejects.toThrow(/cannot be approved as it is/)
    const unbiased = await scannedLead(reading({ city: city('Plain'), bias_indicators: [], target_type: 'individual' }))
    const v2 = await proposalFor(unbiased.lead.id)
    await expect(approveLead(owner, unbiased.lead.id, v2.fingerprint)).rejects.toThrow(/no anti-Muslim element/)
    expect(await leadRow(unbiased.lead.id)).toMatchObject({ status: 'new' })
  })
})

describe('Reject and Edit before approving', () => {
  it('closes the lead with the scan’s reason, or the editor’s note', async () => {
    const reason = 'The article reports a prostitution charge against a former officer; no anti-Muslim element is stated.'
    const silly = await scannedLead(reading({ relevance: 'not_relevant', reason, incident_types: [], city: city('Beaver') }))
    expect((await proposalFor(silly.lead.id)).proposal).toEqual({ kind: 'close', reason, built: null })
    await rejectLead(owner, silly.lead.id, '')
    expect(await leadRow(silly.lead.id)).toMatchObject({ status: 'out_of_scope', triageReason: reason, triagedBy: owner.id })
    const abroad = await scannedLead(reading({ city: city('Abroad') }))
    await rejectLead(owner, abroad.lead.id, '  Outside the   United States. ')
    expect(await leadRow(abroad.lead.id)).toMatchObject({ status: 'out_of_scope', triageReason: 'Outside the United States.' })
    await expect(rejectLead(owner, abroad.lead.id, '')).rejects.toThrow('This lead has already been triaged.')
  })

  it('saves the record as a draft to edit, without submitting or publishing it', async () => {
    const { lead } = await scannedLead(reading({ city: city('Edit') }))
    const out = await editLeadFirst(owner, lead.id, 'record', null)
    const { incident, draft } = (await wf.loadDraft(out.id))!
    expect(incident.workflowStatus).toBe('draft')
    expect(draft.title).toBe(reading().public_title)
    expect(await snapshot(out.id)).toBeUndefined()
    expect(await leadRow(lead.id)).toMatchObject({ status: 'new_incident', incidentId: out.id })
  })
})

describe('one system with the news scan', () => {
  it('adds the article to the record the scan matched it to, cited where the scan found it reports the summary', async () => {
    // Another city and a month earlier: only the scan's comparison ties the article to it.
    const id = await publishedRecord({ city: city('Matched'), dateStart: '2026-09-20', verificationLevel: 'V1', legalEvents: [], legalStatus: 'unknown' })
    const before = (await wf.loadDraft(id))!.draft.summary
    const { lead } = await scannedLead(
      reading({
        city: city('Elsewhere'),
        match: {
          candidates: [id],
          incident_id: id,
          confidence: 'medium',
          reason: 'Both report the same attack on the mosque.',
          supported_sentences: [1],
          new_information: false,
          outcome: 'update',
          why: 'the match is medium confidence',
        },
      }),
      { outlet: 'Laramie Ledger', matchedIncidentId: id },
    )
    const view = await proposalFor(lead.id)
    expect(view.proposal).toMatchObject({ kind: 'attach', decision: 'duplicate', match: { id }, byScan: true })
    if (view.proposal.kind !== 'attach') throw new Error('expected attach')
    expect(view.proposal.why).toContain('Claude compared the article with the record (medium confidence): Both report the same attack on the mosque.')
    expect(view.proposal.attachment.changes).toContain('Cites it in the summary, on sentence 1, which it also reports.')
    const out = await approveLead(owner, lead.id, view.fingerprint)
    expect(out.result).toBe('published')
    const snap = (await snapshot(id))!
    const first = before.split(/(?<=\])\s+/)[0]!
    expect(snap.summary.startsWith(`${first}[2]`)).toBe(true)
    expect(snap).toMatchObject({ verificationLevel: 'V2', sourceCount: 2 })
  })

  it('counts a wire story carried by another outlet as the agency’s: a second copy of one AP story does not make it V2', async () => {
    const base = completeDraft()
    const ap = { ...base.sources[0]!, url: `https://apnews.com/article/${run}-mosque`, outlet: 'AP News', sourceType: 'news' as const }
    const id = await publishedRecord({ city: city('Wire'), dateStart: '2026-10-24', verificationLevel: 'V1', sources: [ap], legalEvents: [], legalStatus: 'unknown' })
    const a = reading({ city: city('Wire'), article: { outlet: 'Casper Courier', title: 'Mosque vandalized', published_date: '2026-10-26', author: null, wire: 'Associated Press' } })
    const { lead } = await scannedLead(a, { outlet: 'Casper Courier' })
    const view = await proposalFor(lead.id)
    if (view.proposal.kind !== 'attach') throw new Error('expected attach')
    expect(view.proposal.attachment.draft.sources[1]).toMatchObject({ outlet: 'Casper Courier', claimAttribution: 'Associated Press' })
    expect(view.proposal.attachment.draft.verificationLevel).toBe('V1')
    expect(view.proposal.attachment.skipped).toContain('Verification stays V1: the article is from an outlet the record cites already (a wire story carried by several outlets counts once).')
    await approveLead(owner, lead.id, view.fingerprint)
    expect(await snapshot(id)).toMatchObject({ verificationLevel: 'V1', sourceCount: 2 })
  })

  it('builds the record with everything the reading holds, for the editor to read and vote on', async () => {
    const { lead } = await scannedLead(
      reading({
        city: city('Full'),
        injuries: 1,
        property_damage: 'yes',
        agencies_involved: ['Laramie Police Department', 'FBI'],
        legal_status: 'charged',
        legal_status_date: '2026-10-26',
        legal_steps: [{ event_type: 'arrested', date: '2026-10-25', description: 'Police arrested a suspect.' }],
        charged_names: ['Sam Doe'],
        statements: [{ speaker: 'Lt. Kay Moss', speaker_role: 'police spokesperson', organization: 'Laramie Police Department', statement_type: 'official', date: '2026-10-26', quote: 'This was a hateful act.', paraphrase: '' }],
      }),
    )
    const view = await proposalFor(lead.id)
    if (view.proposal.kind !== 'record') throw new Error('expected a record')
    expect(view.proposal.built.missing).toEqual([])
    const out = await approveLead(owner, lead.id, view.fingerprint)
    expect(out.result).toBe('published')
    const { draft } = (await wf.loadDraft(out.id))!
    expect(draft).toMatchObject({ injuries: 1, propertyDamage: 'yes', agenciesInvolved: ['Laramie Police Department', 'FBI'], legalStatus: 'charged', perpetratorNames: ['Sam Doe'] })
    expect(draft.legalEvents.map((e) => e.eventType)).toEqual(['arrested', 'charged'])
    expect(draft.statements).toEqual([expect.objectContaining({ speaker: 'Lt. Kay Moss', quote: 'This was a hateful act.', statementType: 'official' })])
  })

  it('lists the scan’s closed duplicates only under "Closed automatically" too', async () => {
    const id = await publishedRecord({ city: city('Covered') })
    const [dup] = await adminDb()
      .insert(leads)
      .values({
        source: 'news_monitor',
        headline: `Another headline for a recorded incident ${run}`,
        status: 'duplicate',
        incidentId: id,
        matchedIncidentId: id,
        triagedBy: NEWS_SCAN_ACTOR_ID,
        triagedAt: new Date(),
        triageReason: `${AUTO_CLOSED_REASON_PREFIX}Reports ${id}, already on the site; only the feed snippet could be read, not the article.`,
      })
      .returning()
    const ids = async (f: Parameters<typeof listLeads>[0]) => (await listLeads(f)).map((l) => l.id)
    expect(await ids('duplicate')).not.toContain(dup!.id)
    expect(await ids('all')).not.toContain(dup!.id)
    expect(await ids('auto_closed')).toContain(dup!.id)
  })
})

describe('the inbox', () => {
  it('lists the leads the scan closed by itself only under "Closed automatically"', async () => {
    const db = adminDb()
    const [auto] = await db
      .insert(leads)
      .values({ source: 'news_monitor', headline: `Attack in Serbia ${run}`, status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID, triagedAt: new Date(), triageReason: `${AUTO_CLOSED_REASON_PREFIX}The incident happened in Serbia, outside the United States.` })
      .returning()
    // An editor's own out-of-scope decision is listed as before, whatever its wording.
    const [mine] = await db
      .insert(leads)
      .values({ source: 'news_monitor', headline: `Interfaith dinner ${run}`, status: 'out_of_scope', triagedBy: owner.id, triagedAt: new Date(), triageReason: `${AUTO_CLOSED_REASON_PREFIX}copied by hand.` })
      .returning()
    const ids = async (f: Parameters<typeof listLeads>[0]) => (await listLeads(f)).map((l) => l.id)
    expect(await ids('out_of_scope')).toContain(mine!.id)
    expect(await ids('out_of_scope')).not.toContain(auto!.id)
    expect(await ids('all')).not.toContain(auto!.id)
    expect(await ids('auto_closed')).toContain(auto!.id)
    expect(await ids('auto_closed')).not.toContain(mine!.id)
    expect(await autoClosedCount()).toBeGreaterThanOrEqual(1)
  })
})

describe('Approve, with two editors', () => {
  it('sends the record to the review queue instead, unpublished', async () => {
    const second = await makeUser('editor', 'second')
    try {
      expect(await wf.soleEditorId()).toBeNull()
      const { lead } = await scannedLead(reading({ city: city('Queue') }))
      const view = await proposalFor(lead.id)
      expect(view.oneEditor).toBe(false)
      const out = await approveLead(owner, lead.id, view.fingerprint)
      expect(out.result).toBe('submitted')
      expect((await wf.loadDraft(out.id))!.incident.workflowStatus).toBe('in_review')
      expect(await snapshot(out.id)).toBeUndefined()
      expect(await adminDb().select().from(reviews).where(eq(reviews.incidentId, out.id))).toEqual([])
    } finally {
      await adminDb().update(users).set({ active: false }).where(eq(users.id, second.id))
    }
  })
})
