/**
 * Research records published without review (DECISIONS.md, item 108): a
 * research lead whose record is independently reported (V2) or confirmed by
 * authorities (V3), and passes every check, is published by research's own
 * account, labelled, without the people charged and the statements; a
 * single-source (V1) research lead waits for the owner's vote. The database
 * allows research to publish nothing else without a second editor's approval,
 * and the account itself cannot be changed or used to sign in.
 *
 * The job reads a V2 record's news pages again, to find a wire story two
 * outlets carry: here from pages this file serves (`pages`), not the web.
 *
 * One-editor mode needs a single active account that can review, so this file
 * sets the others aside for its run and restores them afterwards, as
 * tests/db/research-import.test.ts does.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, withActor } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, RESEARCH_ACTOR_ID, auditLog, incidents, leads, newsCandidates, publishedIncidents, users } from '@/db/schema'
import { AUTO_PUBLISHED_SOURCES_LABEL, RESEARCH_AUTO_PUBLISHED_CHANGE_NOTE, autoPublishedLabel } from '@/lib/auto-publish'
import { NewsAssessmentSchema, type NewsAssessment } from '@/lib/news-assessment'
import type { IncidentDraftInput } from '@/lib/validation'
import * as wf from '@/server/admin/incidents'
import { leadProposal } from '@/server/admin/leads'
import type { SessionUser } from '@/server/admin/session'
import { listUsers, updateUser } from '@/server/admin/users'
import { importResearch, ResearchImportSchema, type ResearchSource } from '@/server/jobs/research/import'
import { publishResearchLeads } from '@/server/jobs/research/publish'
import { getIncident } from '@/server/public/incidents'
import { NOT_STATED } from '../fixtures/news'
import { CHECKLIST_ALL, asApp, asOwner, completeDraft, makeUser, rejectionCode } from './helpers'

const run = randomUUID().slice(0, 6)
const REVIEWING_ROLES = ['editor', 'senior_editor', 'admin'] as const
// Nebraska and towns no other test uses, so this file's leads match only each other.
const STATE = 'NE'
const CHECKED = { at: '2026-12-23T20:00:00Z', words: 900 }

let owner: SessionUser
const setAside: string[] = []

/** The first line of each page the job reads again, by address: a dateline, for a wire story. */
const pages = new Map<string, string>()
const VOCABULARY = 'the mosque fire police said night investigators city members community damage door window imam worshipers morning arson hate crime report officers neighbors building leaders federal agents county sheriff smoke'.split(' ')
/** Each page's own story: words in an order its address decides, so no two pages carry the same one. */
function story(url: string): string[] {
  let seed = [...url].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)
  const out: string[] = []
  for (let p = 0; p < 4; p++) {
    const w: string[] = []
    for (let i = 0; i < 40; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0
      w.push(VOCABULARY[seed % VOCABULARY.length]!)
    }
    out.push(`${w.join(' ')}.`)
  }
  return out
}
const fetchImpl: typeof fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input).split('#')[0]!
  const [first, ...rest] = story(url)
  const body = [`${pages.get(url) ?? ''}${first}`, ...rest].map((p) => `<p>${p}</p>`).join('')
  return new Response(`<!doctype html><html><head><title>Fire damages mosque</title></head><body><article><h1>Fire damages mosque</h1>${body}</article></body></html>`, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  })
}
const job = (opts: Omit<Parameters<typeof publishResearchLeads>[0], 'fetchImpl' | 'limit' | 'deadline'>) => publishResearchLeads({ limit: 10, deadline: Date.now() + 60_000, fetchImpl, ...opts })

const reading = (town: string, over: Partial<NewsAssessment> = {}): NewsAssessment =>
  NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'new_incident',
    confidence: 'high',
    reason: 'Someone set fire to a mosque, which investigators are treating as a hate crime against Muslims (criteria 1–3).',
    incident_date: '2018-03-04',
    date_precision: 'day',
    city: town,
    state_code: STATE,
    incident_types: ['ARSN'],
    target_type: 'mosque_islamic_center',
    bias_indicators: ['target_selection'],
    severity: 3,
    legal_status: 'under_investigation',
    legal_status_date: '2018-03-05',
    hate_crime_charged: 'unknown',
    summary: `Someone set fire to the mosque in ${town}; investigators said it was set deliberately.`,
    person_names: [],
    charged_names: [],
    public_title: `Fire set at a mosque in ${town}, Nebraska`,
    public_summary: [`Someone set fire to a mosque in ${town} overnight, investigators said.`, 'Investigators said the fire was set deliberately and they are treating it as a hate crime.'],
    complete: true,
    ...over,
  })

const source = (town: string, host: string, over: Partial<ResearchSource> = {}): ResearchSource => ({
  url: `https://${host}/${run}/${encodeURIComponent(town)}/mosque-fire`,
  source_type: 'news',
  publisher: host,
  title: 'Fire damages mosque; investigators say it was set deliberately',
  published_date: '2018-03-05',
  author: null,
  passage: null,
  quotes: ['investigators said the fire at the mosque was set deliberately'],
  reading: reading(town),
  checked: CHECKED,
  ...over,
})

async function fileLead(key: string, sources: ResearchSource[]): Promise<string> {
  const parsed = ResearchImportSchema.parse({ incidents: [{ key, sources }] }).incidents
  const out = await importResearch(parsed, { now: new Date() })
  expect(out.skipped).toEqual([])
  return out.created[0]!.leadId!
}

const snapshot = async (id: string) => (await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, id)))[0]
const leadRow = async (id: string) => (await adminDb().select().from(leads).where(eq(leads.id, id)))[0]!
const publishResearch = (actor: string, id: string) => withActor(actor, 'x', (tx) => tx.execute(sql`select record.autopublish_research_incident(${id}, null, '1.0')`))

/** A draft written by research's account for a lead of `leadSource`, not yet published. */
async function researchDraft(over: Partial<IncidentDraftInput> = {}, leadSource: 'research' | 'news_monitor' = 'research') {
  const [lead] = await adminDb().insert(leads).values({ source: leadSource, headline: 'A test lead', url: `https://example.org/lead/${randomUUID()}` }).returning({ id: leads.id })
  const base = completeDraft({ city: `Testburg ${run}`, stateFips: '31', dateStart: '2018-03-04', tags: ['backfill'], ...over })
  const draft: IncidentDraftInput = {
    ...base,
    // Two independent outlets unless the test says otherwise.
    sources: over.sources ?? [
      base.sources[0]!,
      { ...base.sources[0]!, id: randomUUID(), url: `https://example.net/test/${randomUUID()}`, outlet: 'Other Outlet' },
    ],
    legalEvents: over.legalEvents ?? [{ ...base.legalEvents[0]!, date: '2018-03-04', sourceId: base.sources[0]!.id }],
  }
  return withActor(RESEARCH_ACTOR_ID, 'test draft', async (tx) => {
    const id = (await tx.execute<{ id: string }>(sql`select record.next_id('US', 2018) as id`)).rows[0]!.id
    await tx.insert(incidents).values({ id, ...wf.incidentValues(draft), createdBy: RESEARCH_ACTOR_ID, leadId: lead!.id })
    await wf.syncChildren(tx, id, draft, RESEARCH_ACTOR_ID)
    return id
  })
}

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

describe('research’s account', () => {
  it('is the one the database names, cannot sign in, is not listed among the people, and cannot be changed', async () => {
    expect((await adminDb().execute<{ id: string }>(sql`select record.research_actor() as id`)).rows[0]!.id).toBe(RESEARCH_ACTOR_ID)
    const [account] = await adminDb().select({ active: users.active, role: users.role, hash: users.passwordHash }).from(users).where(eq(users.id, RESEARCH_ACTOR_ID))
    expect(account).toEqual({ active: false, role: 'contributor', hash: '!' })
    const listed = (await listUsers()).map((u) => u.id)
    expect(listed).not.toContain(RESEARCH_ACTOR_ID)
    expect(listed).not.toContain(NEWS_SCAN_ACTOR_ID)
    await expect(updateUser(owner, RESEARCH_ACTOR_ID, 'activate')).rejects.toThrow('Research’s account cannot be changed.')
    const updates = [`UPDATE record.users SET active = true WHERE id = $1`, `UPDATE record.users SET role = 'admin' WHERE id = $1`, `UPDATE record.users SET password_hash = 'x' WHERE id = $1`]
    for (const q of updates) {
      const msg = await asApp((c) => c.query(q, [RESEARCH_ACTOR_ID]).then(() => 'ok', (e: Error) => e.message))
      expect(msg, q).toMatch(/^research_account_is_fixed/)
    }
    // The app role cannot delete accounts at all; the schema owner cannot delete this one.
    const del = await asOwner((c) => c.query(`DELETE FROM record.users WHERE id = $1`, [RESEARCH_ACTOR_ID]).then(() => 'ok', (e: Error) => e.message))
    expect(del).toMatch(/^research_account_is_fixed/)
  })
})

describe('the research publish job', () => {
  const v2Town = `Plainsville ${run}`
  const v3Town = `Sandhill ${run}`
  const v1Town = `Prairieton ${run}`
  const wireTown = `Grassland ${run}`
  let v2Lead = ''
  let v3Lead = ''
  let v1Lead = ''
  let wireLead = ''

  beforeAll(async () => {
    v2Lead = await fileLead(`pub${run}-001`, [source(v2Town, 'plainsville-herald.example'), source(v2Town, 'plains-radio.example', { title: 'Mosque fire was arson, investigators say' })])
    v3Lead = await fileLead(`pub${run}-002`, [
      source(v3Town, 'www.justice.gov', {
        source_type: 'prosecutor',
        publisher: 'U.S. Department of Justice',
        title: 'Man sentenced for setting fire to a mosque',
        published_date: '2019-06-20',
        reading: reading(v3Town, {
          legal_status: 'sentenced',
          legal_status_date: '2019-06-20',
          hate_crime_charged: 'yes',
          bias_indicators: ['target_selection', 'hate_crime_charge'],
          person_names: ['John Roe'],
          charged_names: ['John Roe'],
          summary: `John Roe set fire to the mosque in ${v3Town} and was sentenced for a federal hate crime.`,
          public_summary: [`A man set fire to a mosque in ${v3Town}, prosecutors said.`, 'He pleaded guilty to a federal hate crime and was sentenced, prosecutors said.'],
        }),
      }),
      source(v3Town, 'sandhill-sentinel.example'),
    ])
    v1Lead = await fileLead(`pub${run}-003`, [source(v1Town, 'prairieton-press.example')])
    // One Associated Press story on two sites: the research noted it on one; the other's page says so.
    const ap = source(wireTown, 'grassland-daily.example', { publisher: 'Grassland Daily (AP)' })
    const other = source(wireTown, 'plains-tv.example')
    pages.set(other.url, 'LINCOLN, Neb. (AP) — ')
    wireLead = await fileLead(`pub${run}-004`, [ap, other])
  })

  it('works out what it would publish and hold on a dry run, and changes nothing', async () => {
    const out = await job({ dryRun: true, leadIds: [v2Lead, v3Lead, v1Lead] })
    expect(out.considered).toBe(3)
    expect(out.published.map((p) => [p.leadId, p.level, p.id]).sort()).toEqual(
      [
        [v2Lead, 'V2', null],
        [v3Lead, 'V3', null],
      ].sort(),
    )
    expect(out.held).toHaveLength(1)
    expect(out.held[0]!.leadId).toBe(v1Lead)
    expect(out.held[0]!.reasons).toContain("it is a single-source report (V1): it waits for an editor's vote")
    expect(out.published.find((p) => p.leadId === v3Lead)!.leftOut).toEqual([expect.stringMatching(/^the people charged \(John Roe\)$/)])
    expect((await leadRow(v2Lead)).status).toBe('new')
  })

  it('publishes the independently reported and the confirmed records as research’s own, labelled, naming no one, with their leads triaged', async () => {
    const out = await job({ dryRun: false, leadIds: [v2Lead, v3Lead, v1Lead] })
    expect(out.held.map((h) => h.leadId)).toEqual([v1Lead])
    expect(out.published).toHaveLength(2)
    for (const p of out.published) {
      const lead = await leadRow(p.leadId)
      expect(lead).toMatchObject({ status: 'new_incident', incidentId: p.id, triagedBy: RESEARCH_ACTOR_ID })
      const [inc] = await adminDb().select({ createdBy: incidents.createdBy, leadId: incidents.leadId, tags: incidents.tags, names: incidents.perpetratorNames }).from(incidents).where(eq(incidents.id, p.id!))
      expect(inc).toEqual({ createdBy: RESEARCH_ACTOR_ID, leadId: p.leadId, tags: ['backfill'], names: [] })
      const snap = (await snapshot(p.id!))!
      expect(snap).toMatchObject({ autoPublished: true, publishedBy: RESEARCH_ACTOR_ID, verificationLevel: p.level, singleEditorReview: false, approvedReviewId: null })
      const pub = (await getIncident(p.id!))!
      expect(pub.changeLog.map((c) => c.note)).toEqual([RESEARCH_AUTO_PUBLISHED_CHANGE_NOTE])
      expect(JSON.stringify(pub)).not.toContain('John Roe')
      const made = await adminDb().select({ action: auditLog.action, actor: auditLog.actorId, details: auditLog.details }).from(auditLog).where(eq(auditLog.entityId, p.id!))
      expect(made.map((a) => a.action)).toEqual(['incident.create', 'incident.auto_published'])
      expect(made.every((a) => a.actor === RESEARCH_ACTOR_ID)).toBe(true)
      expect(made[1]!.details).toMatchObject({ via: 'research', verification_level: p.level })
    }
    const v3 = out.published.find((p) => p.leadId === v3Lead)!
    const v3pub = (await getIncident(v3.id!))!
    expect(autoPublishedLabel(v3pub.sourceTypes)).toBe(AUTO_PUBLISHED_SOURCES_LABEL)
    expect(v3pub.sources.map((s) => s.source_type).sort()).toEqual(['news', 'prosecutor'])
    // The editor who confirms it is told what was left out.
    const { draft } = (await wf.loadDraft(v3.id!))!
    expect(draft.editorNotes).toContain('Published automatically by research, without the people charged (John Roe)')
    // Its lead stays in the inbox no longer; the single-source one does, for the owner's vote.
    expect((await leadRow(v1Lead)).status).toBe('new')
  })

  it('does not publish the same lead twice', async () => {
    const again = await job({ dryRun: false, leadIds: [v2Lead, v3Lead] })
    expect(again).toMatchObject({ considered: 0, published: [], held: [] })
  })

  it('holds a record whose two outlets carry one wire story, and keeps the wire with the lead, so the inbox counts it once', async () => {
    const lead = await leadRow(wireLead)
    // The inbox counts the outlet the research noted as the agency's: still two outlets, until the other page is read.
    expect((await leadProposal({ id: owner.id }, lead))!.proposal.built!.draft!.verificationLevel).toBe('V2')
    const dry = await job({ dryRun: true, leadIds: [wireLead] })
    expect(dry.held).toEqual([
      expect.objectContaining({
        leadId: wireLead,
        reasons: [expect.stringMatching(/^its pages read again show fewer than two independent news outlets \(source \[[12]\] \(plains-tv\.example\) carries the Associated Press’s story\): it waits for an editor's vote$/)],
      }),
    ])
    const out = await job({ dryRun: false, leadIds: [wireLead] })
    expect(out.published).toEqual([])
    expect(out.held.map((h) => h.leadId)).toEqual([wireLead])
    const kept = await adminDb().select({ url: newsCandidates.url, wire: sql<string | null>`${newsCandidates.assessment} -> 'article' ->> 'wire'` }).from(newsCandidates).where(eq(newsCandidates.leadId, wireLead))
    // The page read again says so; the research's own note stays where it was, in the outlet's name.
    expect(kept.map((k) => [k.url.includes('plains-tv.example'), k.wire]).sort()).toEqual([
      [false, null],
      [true, 'Associated Press'],
    ])
    const again = (await leadProposal({ id: owner.id }, await leadRow(wireLead)))!
    expect(again.proposal.built!.draft!.verificationLevel).toBe('V1')
    expect((await leadRow(wireLead)).status).toBe('new')
  })

  it('holds a V2 record whose news page cannot be read again', async () => {
    const town = `Badlands ${run}`
    const id = await fileLead(`pub${run}-005`, [source(town, 'badlands-news.example'), source(town, 'badlands-radio.example')])
    const failing: typeof fetch = async () => new Response('Forbidden', { status: 403 })
    const out = await publishResearchLeads({ dryRun: true, limit: 10, deadline: Date.now() + 60_000, leadIds: [id], fetchImpl: failing })
    expect(out.held).toEqual([
      expect.objectContaining({
        leadId: id,
        reasons: [expect.stringMatching(/^its pages read again show fewer than two independent news outlets \(the page of source \[1\] \(.+\) could not be read again, so it is not counted; the page of source \[2\] \(.+\) could not be read again, so it is not counted\): it waits for an editor's vote$/)],
      }),
    ])
  })

  it('publishes a record without a source whose title names someone, when the rest pass every check without it (item 117)', async () => {
    const town = `Cedar Bluffs ${run}`
    const naming = (over: Partial<ResearchSource> = {}) =>
      source(town, 'www.justice.gov', {
        source_type: 'prosecutor',
        publisher: 'U.S. Department of Justice',
        title: 'John Roe sentenced for setting fire to a mosque',
        published_date: '2019-06-20',
        reading: reading(town, {
          legal_status: 'sentenced',
          legal_status_date: '2019-06-20',
          hate_crime_charged: 'yes',
          bias_indicators: ['target_selection', 'hate_crime_charge'],
          person_names: ['John Roe'],
          charged_names: ['John Roe'],
          public_summary: [`A man set fire to a mosque in ${town}, prosecutors said.`, 'He pleaded guilty to a federal hate crime and was sentenced, prosecutors said.'],
        }),
        ...over,
      })
    // Two news outlets report the sentence too, without naming him.
    const sentenced = reading(town, {
      legal_status: 'sentenced',
      legal_status_date: '2019-06-20',
      hate_crime_charged: 'yes',
      bias_indicators: ['target_selection', 'hate_crime_charge'],
      public_summary: [`A man set fire to a mosque in ${town}, prosecutors said.`, 'He pleaded guilty to a federal hate crime and was sentenced, prosecutors said.'],
    })
    const id = await fileLead(`pub${run}-006`, [
      naming(),
      source(town, 'cedar-bluffs-news.example', { title: 'Man sentenced for mosque fire', published_date: '2019-06-21', reading: sentenced }),
      source(town, 'cedar-radio.example', { title: 'Mosque arsonist sentenced, prosecutors say', published_date: '2019-06-21', reading: sentenced }),
    ])
    // As first built, the record cites the release, whose title names the man sentenced.
    const first = (await leadProposal({ id: owner.id }, await leadRow(id)))!
    expect(first.proposal.built!.draft!.verificationLevel).toBe('V3')

    const dry = await job({ dryRun: true, leadIds: [id] })
    expect(dry.held).toEqual([])
    expect(dry.published).toEqual([
      expect.objectContaining({ leadId: id, level: 'V2', leftOut: [expect.stringMatching(/^the source whose title or address names someone \(U\.S\. Department of Justice, https:\/\/www\.justice\.gov\/.+\)$/)] }),
    ])
    const out = await job({ dryRun: false, leadIds: [id] })
    expect(out.published.map((p) => [p.leadId, p.level])).toEqual([[id, 'V2']])
    const pub = (await getIncident(out.published[0]!.id!))!
    expect(pub.sources.map((s) => s.source_type)).toEqual(['news', 'news'])
    expect(JSON.stringify(pub)).not.toContain('John Roe')
    const { draft } = (await wf.loadDraft(out.published[0]!.id!))!
    expect(draft.editorNotes).toContain('Published automatically by research, without the source whose title or address names someone (U.S. Department of Justice, https://www.justice.gov/')
    // The release stays with the lead, for the editor who confirms the record.
    const kept = await adminDb().select({ url: newsCandidates.url }).from(newsCandidates).where(eq(newsCandidates.leadId, id))
    expect(kept).toHaveLength(3)
    expect((await leadRow(id)).status).toBe('new_incident')
  })

  it('holds a record whose sources left without the one that names someone report an earlier legal step than it does', async () => {
    const town = `Ashland ${run}`
    const id = await fileLead(`pub${run}-008`, [
      source(town, 'www.justice.gov', {
        source_type: 'prosecutor',
        publisher: 'U.S. Department of Justice',
        title: 'John Roe sentenced for setting fire to a mosque',
        published_date: '2019-06-20',
        reading: reading(town, { legal_status: 'sentenced', legal_status_date: '2019-06-20', hate_crime_charged: 'yes', person_names: ['John Roe'], charged_names: ['John Roe'] }),
      }),
      source(town, 'ashland-news.example'),
      source(town, 'ashland-radio.example', { title: 'Mosque fire was arson, investigators say' }),
    ])
    const out = await job({ dryRun: true, leadIds: [id] })
    expect(out.published).toEqual([])
    // Without the release, the record would say the fire is under investigation, though the man was sentenced.
    expect(out.held).toEqual([expect.objectContaining({ leadId: id, reasons: ['a source’s title or address names a person'] })])
  })

  it('holds a record whose other sources do not pass without the source that names someone', async () => {
    const town = `Wahoo ${run}`
    const id = await fileLead(`pub${run}-007`, [
      source(town, 'www.justice.gov', {
        source_type: 'prosecutor',
        publisher: 'U.S. Department of Justice',
        title: 'John Roe sentenced for setting fire to a mosque',
        published_date: '2019-06-20',
        reading: reading(town, { legal_status: 'sentenced', legal_status_date: '2019-06-20', person_names: ['John Roe'], charged_names: ['John Roe'] }),
      }),
      source(town, 'wahoo-news.example'),
    ])
    const out = await job({ dryRun: true, leadIds: [id] })
    expect(out.published).toEqual([])
    // Held as first built: one news outlet alone is a single-source report.
    expect(out.held).toEqual([expect.objectContaining({ leadId: id, reasons: ['a source’s title or address names a person'] })])
  })

  it('lets the owner confirm a research record no one else edited, as one editor', async () => {
    const id = (await leadRow(v2Lead)).incidentId!
    await wf.unpublishIncident(owner, id, 'To check it against its sources.')
    await wf.submitForReview(owner, id)
    await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(owner, id, 'Reviewed by an editor.')
    expect(await snapshot(id)).toMatchObject({ autoPublished: false, singleEditorReview: true, publishedBy: owner.id })
  })
})

describe('the database', () => {
  it('lets research publish its own independently reported research draft', async () => {
    const id = await researchDraft()
    await publishResearch(RESEARCH_ACTOR_ID, id)
    expect(await snapshot(id)).toMatchObject({ autoPublished: true, publishedBy: RESEARCH_ACTOR_ID, verificationLevel: 'V2' })
  })

  it('refuses anyone else, and research on the news scan’s path', async () => {
    expect(await rejectionCode(publishResearch(owner.id, await researchDraft()))).toBe('autopublish_requires_research')
    expect(await rejectionCode(publishResearch(NEWS_SCAN_ACTOR_ID, await researchDraft()))).toBe('autopublish_requires_research')
    const id = await researchDraft({ verificationLevel: 'V1' })
    expect(await rejectionCode(withActor(RESEARCH_ACTOR_ID, 'x', (tx) => tx.execute(sql`select record.autopublish_incident(${id}, 'x', '1.0')`)))).toBe('autopublish_requires_news_scan')
  })

  it('refuses a record of a lead that research did not find', async () => {
    expect(await rejectionCode(publishResearch(RESEARCH_ACTOR_ID, await researchDraft({}, 'news_monitor')))).toBe('autopublish_research_leads_only')
  })

  it('refuses a single-source record, a V2 without two independent outlets and a V3 without an official source', async () => {
    expect(await rejectionCode(publishResearch(RESEARCH_ACTOR_ID, await researchDraft({ verificationLevel: 'V1' })))).toBe('autopublish_research_requires_corroboration')
    const one = completeDraft().sources[0]!
    const sameOutlet = { ...one, id: randomUUID(), url: `https://example.org/other/${randomUUID()}` }
    expect(
      await rejectionCode(publishResearch(RESEARCH_ACTOR_ID, await researchDraft({ sources: [one, sameOutlet], legalEvents: [{ id: randomUUID(), date: '2018-03-04', eventType: 'reported', description: 'Reported.', sourceId: one.id, caseId: null, agency: null }] }))),
    ).toBe('autopublish_requires_independent_outlets')
    expect(await rejectionCode(publishResearch(RESEARCH_ACTOR_ID, await researchDraft({ verificationLevel: 'V3' })))).toBe('autopublish_requires_official_source')
  })

  it('refuses a source of another kind, a legal step dated before the incident, and a record a person edited', async () => {
    const social = { ...completeDraft().sources[0]!, sourceType: 'social_media' as const }
    const news = { ...completeDraft().sources[0]!, url: `https://example.net/x/${randomUUID()}` }
    expect(
      await rejectionCode(publishResearch(RESEARCH_ACTOR_ID, await researchDraft({ sources: [social, news], legalEvents: [{ id: randomUUID(), date: '2018-03-04', eventType: 'reported', description: 'Reported.', sourceId: news.id, caseId: null, agency: null }] }))),
    ).toBe('autopublish_research_sources_only')
    const early = await researchDraft()
    const { draft } = (await wf.loadDraft(early))!
    await withActor(RESEARCH_ACTOR_ID, 'x', async (tx) => {
      await wf.syncChildren(tx, early, { ...draft, legalEvents: draft.legalEvents.map((e) => ({ ...e, date: '2018-03-01' })) }, RESEARCH_ACTOR_ID)
    })
    expect(await rejectionCode(publishResearch(RESEARCH_ACTOR_ID, early))).toBe('autopublish_event_before_incident')
    const edited = await researchDraft()
    const loaded = (await wf.loadDraft(edited))!
    await wf.saveIncident(owner, { ...loaded.draft, summary: 'An editor rewrote this sentence.[1] And this one.[2]' }, 'edited')
    expect(await rejectionCode(publishResearch(RESEARCH_ACTOR_ID, edited))).toBe('autopublish_record_edited_by_a_person')
  })
})
