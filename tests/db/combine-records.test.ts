/**
 * Combining two published records of one incident (DECISIONS.md, item 99):
 * the database's rules (drizzle/0013_combine_records_rules.sql) and the vote
 * on the combine page (src/server/admin/combine.ts). The merge itself is
 * unit-tested in tests/unit/combine-proposal.test.ts.
 *
 * One-editor mode needs a single active account that can review, so this file
 * sets the others aside for its run and restores them afterwards, as
 * tests/db/single-editor.test.ts does. The model is never called here
 * (NEWS_SCAN_AI=off): the combined summary is the fallback.
 */
import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, withActor } from '@/db/admin'
import { auditLog, incidents, publications, publishedIncidents, reviews, users } from '@/db/schema'
import { combineRecords, combineView, dismissPair, keptNote, openDuplicatePairs, orientPairs, retiredNote } from '@/server/admin/combine'
import { sourceKey } from '@/server/admin/combine-proposal'
import { friendlyDbError } from '@/server/admin/errors'
import * as wf from '@/server/admin/incidents'
import { createManualLead, triageLead } from '@/server/admin/leads'
import type { SessionUser } from '@/server/admin/session'
import { combinedInto, getCombination, getIncident } from '@/server/public/incidents'
import type { IncidentDraftInput } from '@/lib/validation'
import { CHECKLIST_ALL, asApp, asOwner, asPublic, completeDraft, makeUser, rejectionCode } from './helpers'

const run = randomUUID().slice(0, 6)
const REVIEWING_ROLES = ['editor', 'senior_editor', 'admin'] as const
// Montana, and places no other test uses, so this file's records pair only with each other.
const STATE_FIPS = '30'
const SHERIFF = 'Valley County Sheriff’s Office'
let day = 0

let owner: SessionUser
const setAside: string[] = []
let aiSetting: string | undefined

/**
 * A pair like the two Coachella records: one from an advocacy group's roundup
 * naming the city, one from a news report a day earlier that names none and
 * says the sheriff's office is investigating it as a possible hate crime.
 * Each pair gets its own dates, so pairs do not match each other.
 */
function pairDrafts(): { kept: IncidentDraftInput; retired: IncidentDraftInput } {
  day += 10
  const d = (offset: number) => new Date(Date.UTC(2026, 5, 1 + day + offset)).toISOString().slice(0, 10)
  const place = `Cottonwood ${run}${day}`
  const k = randomUUID()
  const r = randomUUID()
  const kept = completeDraft({
    title: `Threat at a mosque or Islamic center in ${place}, Montana`,
    summary: `A threat was made against a mosque or Islamic center in ${place}, Montana, according to a roundup of incidents by an advocacy group.[1] A juvenile was taken into custody in connection with the threat, the roundup said.[1]`,
    dateStart: d(1),
    stateFips: STATE_FIPS,
    city: place,
    lat: 46.6,
    lng: -112.0,
    incidentTypes: ['THRT'],
    targetType: 'mosque_islamic_center',
    severity: 3,
    verificationLevel: 'V1',
    legalStatus: 'arrested',
    editorNotes: '',
    sources: [
      {
        id: k,
        url: `https://www.advocacy.example/press/${run}-${day}/`,
        outlet: 'Advocacy Group',
        title: 'Roundup of incidents',
        author: null,
        publishedDate: d(1),
        accessedDate: d(1),
        sourceType: 'advocacy_org',
        claimAttribution: null,
      },
    ],
    legalEvents: [{ id: randomUUID(), date: d(1), eventType: 'arrested', description: 'A juvenile was taken into custody.', sourceId: k, caseId: null, agency: null }],
  })
  const retired = completeDraft({
    title: `Juvenile taken into custody after threat against mosque in ${place} Valley, Montana`,
    summary: `A juvenile was taken into custody after allegedly threatening a mosque in the ${place} Valley, the newspaper reported.[1] The sheriff’s office said the threat was investigated as a possible hate crime.[1]`,
    dateStart: d(0),
    stateFips: STATE_FIPS,
    city: null,
    lat: null,
    lng: null,
    locationPrecision: 'state',
    incidentTypes: ['THRT'],
    targetType: 'mosque_islamic_center',
    severity: 3,
    verificationLevel: 'V1',
    legalStatus: 'arrested',
    editorNotes: '',
    sources: [
      {
        id: r,
        url: `https://news.example/${run}/${day}/juvenile-custody-threat-mosque`,
        outlet: 'Valley News',
        title: 'Juvenile taken into custody after threat against mosque',
        author: null,
        publishedDate: d(0),
        accessedDate: d(1),
        sourceType: 'news',
        claimAttribution: null,
      },
    ],
    legalEvents: [
      { id: randomUUID(), date: d(0), eventType: 'arrested', description: 'A juvenile was taken into custody.', sourceId: r, caseId: null, agency: SHERIFF },
      {
        id: randomUUID(),
        date: d(0),
        eventType: 'finding_under_review',
        description: 'Authorities said they were reviewing whether it was a hate crime.',
        sourceId: r,
        caseId: null,
        agency: SHERIFF,
      },
    ],
  })
  return { kept, retired }
}

/** Written, reviewed and published by the only editor. */
async function publish(draft: IncidentDraftInput): Promise<string> {
  const { id } = await wf.saveIncident(owner, draft, 'test record')
  await wf.submitForReview(owner, id)
  await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
  await wf.publishIncident(owner, id, 'Published.')
  return id
}

/** Two published records of one incident, the first published first. */
async function publishedPair() {
  const { kept, retired } = pairDrafts()
  const keep = await publish(kept)
  const retire = await publish(retired)
  return { keep, retire }
}

const incident = async (id: string) => (await adminDb().select().from(incidents).where(eq(incidents.id, id)))[0]!
const snapshot = async (id: string) => (await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, id)))[0]
const pubs = (id: string) => adminDb().select().from(publications).where(eq(publications.incidentId, id)).orderBy(asc(publications.id))
const audits = (id: string) => adminDb().select().from(auditLog).where(eq(auditLog.entityId, id)).orderBy(asc(auditLog.id))
const duplicatesOf = async (id: string) => {
  const k = await incident(id)
  return wf.findDuplicates({ id, dateStart: k.dateStart, stateFips: k.stateFips, city: k.city, lat: k.lat, lng: k.lng, text: `${k.title} ${k.summary}` })
}
const combineCall = (actor: string, a: string, b: string, note: string) =>
  withActor(actor, 'try', (tx) => tx.execute(sql`select record.combine_incidents(${a}, ${b}, ${note})`))

/** The vote as the page casts it. */
async function approve(keep: string, retire: string, user = owner) {
  const view = await combineView(user, keep, retire)
  return combineRecords(user, keep, retire, { fingerprint: view.fingerprint, text: view.text ? { title: view.text.title, summary: view.text.summary, by: view.text.by } : null })
}

beforeAll(async () => {
  aiSetting = process.env.NEWS_SCAN_AI
  process.env.NEWS_SCAN_AI = 'off'
  owner = await makeUser('admin', 'owner')
  const others = await adminDb()
    .update(users)
    .set({ active: false })
    .where(and(eq(users.active, true), inArray(users.role, [...REVIEWING_ROLES]), notInArray(users.id, [owner.id])))
    .returning({ id: users.id })
  setAside.push(...others.map((u) => u.id))
})

afterAll(async () => {
  if (aiSetting === undefined) delete process.env.NEWS_SCAN_AI
  else process.env.NEWS_SCAN_AI = aiSetting
  if (setAside.length) await adminDb().update(users).set({ active: true }).where(inArray(users.id, setAside))
})

describe('finding the pair', () => {
  it('proposes two published records of one incident: the same state, a day apart, one without a city, similar text', async () => {
    const { keep, retire } = await publishedPair()
    expect((await duplicatesOf(keep)).find((d) => d.id === retire)).toMatchObject({ live: true, cityMissing: true, days: 1 })
    const pair = (await openDuplicatePairs({ id: keep })).find((p) => p.retire.id === retire || p.keep.id === retire)
    expect(pair).toMatchObject({ keep: { id: keep }, retire: { id: retire }, stage: 'proposal', days: 1, cityMissing: retire })
    expect((await orientPairs(retire, [keep])).get(keep)).toEqual({ keep, retire, stage: 'proposal' })
  })
})

describe('who may combine', () => {
  it('refuses anyone but a senior editor, in the database and on the server', async () => {
    const { keep, retire } = await publishedPair()
    const contributor = await makeUser('contributor', 'contributor')
    const editor = await makeUser('editor', 'editor')
    try {
      for (const u of [contributor, editor]) {
        expect(await rejectionCode(combineCall(u.id, keep, retire, 'note'))).toBe('combine_requires_senior_editor')
        expect(await rejectionCode(withActor(u.id, 'try', (tx) => tx.execute(sql`select record.dismiss_duplicate(${keep}, ${retire}, '')`)))).toBe(
          'combine_requires_senior_editor',
        )
        await expect(combineRecords(u, keep, retire, { fingerprint: 'x', text: null })).rejects.toThrow(/Only senior editors/)
        await expect(combineView(u, keep, retire)).rejects.toThrow(/Only senior editors/)
        await expect(dismissPair(u, keep, retire, '')).rejects.toThrow(/Only senior editors/)
      }
    } finally {
      // Back to one editor for the rest of the file.
      await adminDb().update(users).set({ active: false }).where(eq(users.id, editor.id))
    }
    expect(await snapshot(retire)).toBeTruthy()
  })

  it('lets no one set or clear combined_into but the combine step itself', async () => {
    const { keep, retire } = await publishedPair()
    await wf.unpublishIncident(owner, retire, 'test')
    const code = await rejectionCode(
      asApp(async (c) => {
        await c.query('BEGIN')
        await c.query(`select set_config('app.actor_id', $1, true), set_config('record.publishing', $2, true)`, [owner.id, retire])
        await c.query(`UPDATE record.incidents SET combined_into = $1 WHERE id = $2`, [keep, retire])
      }),
    )
    expect(code).toBe('combine_via_combine_incidents_only')
    expect(
      await rejectionCode(asApp((c) => c.query(`INSERT INTO record.duplicate_dismissals (incident_a, incident_b, dismissed_by) VALUES ($1, $2, $3)`, [keep, retire, owner.id]))),
    ).toMatch(/permission denied/)
    expect((await incident(retire)).combinedInto).toBeNull()
  })
})

describe('the database’s rules for combining', () => {
  it('refuses a kept record whose live version does not cite every source of the other', async () => {
    const { keep, retire } = await publishedPair()
    const err = await combineCall(owner.id, keep, retire, 'note').catch((e: unknown) => e)
    expect(await rejectionCode(Promise.reject(err))).toBe('combine_sources_missing')
    expect(friendlyDbError(err)).toMatch(/must cite every source of the other record first.*1 of the 1 sources/)
    expect(await snapshot(retire)).toBeTruthy()
    expect((await incident(retire)).combinedInto).toBeNull()
  })

  it('refuses one record, a record not published, and a blank note', async () => {
    const { keep, retire } = await publishedPair()
    expect(await rejectionCode(combineCall(owner.id, keep, keep, 'note'))).toBe('combine_requires_two_records')
    expect(await rejectionCode(combineCall(owner.id, keep, retire, ' '))).toBe('combine_requires_note')
    const { id: draft } = await wf.saveIncident(owner, pairDrafts().kept, 'a draft')
    expect(await rejectionCode(combineCall(owner.id, keep, draft, 'note'))).toBe('combine_requires_live_records')
  })
})

describe('Approve, with one editor', () => {
  it('publishes the combined record and retires the other, every step in the audit log', async () => {
    const { keep, retire } = await publishedPair()
    const before = (await snapshot(keep))!
    const retiredBefore = await incident(retire)
    const view = await combineView(owner, keep, retire)
    expect(view).toMatchObject({ state: { kind: 'proposal' }, oneEditor: true, blockers: [], text: { by: 'fallback' } })
    expect(view.text!.reason).toMatch(/not set up/)
    expect(view.rows.find((r) => r.label === 'Date')!.changed).toBe(true)
    expect(view.rows.find((r) => r.label === 'Official bias finding')).toMatchObject({ keep: 'No statement', changed: true })

    const out = await approve(keep, retire)
    expect(out).toMatchObject({ result: 'combined', keep, retire })
    expect(out.newSourceIds).toHaveLength(1)

    // The kept record: both sources, the earlier date, its city, the fallback summary, published.
    const snap = (await snapshot(keep))!
    expect(snap.revision).toBeGreaterThan(before.revision)
    expect(snap.sources.map((s) => s.outlet)).toEqual(['Advocacy Group', 'Valley News'])
    expect(snap.dateStart).toBe(retiredBefore.dateStart)
    expect(snap.city).toBe(before.city)
    expect(snap.summary).toBe(`${before.summary} ${retiredBefore.summary.replaceAll('[1]', '[2]')}`)
    expect(snap.singleEditorReview).toBe(true)
    // The arrest both give, once, as the report that names the sheriff's office gives it; and its finding, with the agency.
    expect(snap.legalEvents).toEqual([
      expect.objectContaining({ date: retiredBefore.dateStart, event_type: 'arrested', agency: SHERIFF, source_n: 2 }),
      expect.objectContaining({ date: retiredBefore.dateStart, event_type: 'finding_under_review', agency: SHERIFF, source_n: 2 }),
    ])
    const keptPubs = await pubs(keep)
    expect(keptPubs.at(-1)).toMatchObject({ action: 'updated', publicNote: keptNote(retire) })
    const [review] = await adminDb().select().from(reviews).where(eq(reviews.incidentId, keep)).orderBy(desc(reviews.revision)).limit(1)
    expect(review).toMatchObject({ decision: 'approved', reviewerId: owner.id, singleEditorReview: true, ...CHECKLIST_ALL })
    expect(review!.comments).toMatch(/combine page/)
    expect((await incident(keep)).editorNotes).toContain(`Combined from ${retire} on`)

    // The retired record: unpublished, pointing at the kept one, with its note; frozen.
    expect(await incident(retire)).toMatchObject({ workflowStatus: 'unpublished', combinedInto: keep })
    expect(await snapshot(retire)).toBeUndefined()
    expect((await pubs(retire)).at(-1)).toMatchObject({ action: 'unpublished', publicNote: retiredNote(keep), actorId: owner.id })
    const loaded = (await wf.loadDraft(retire))!
    const err = await wf.saveIncident(owner, { ...loaded.draft, title: 'Changed after combining' }, 'edit').catch((e: unknown) => e)
    expect(friendlyDbError(err)).toBe('This record was combined into another and can no longer be changed.')

    // Every step, in order.
    const keptAudit = (await audits(keep)).map((a) => a.action)
    expect(keptAudit.slice(keptAudit.lastIndexOf('incident.combine_approved'))).toEqual([
      'incident.combine_approved',
      'incident.save',
      'incident.submit',
      'incident.review.approved',
      'incident.updated',
    ])
    const combined = (await audits(retire)).find((a) => a.action === 'incident.combined')
    expect(combined).toMatchObject({ actorId: owner.id, details: { into: keep, kept_revision: snap.revision, note: retiredNote(keep) } })

    // The public side: the retired id leads to the kept record, which lists it, with the agency and the finding.
    const live = (await getIncident(keep))!
    expect(live).toMatchObject({ combinedIds: [retire], officialFinding: 'under_review', officialFindingDate: retiredBefore.dateStart, agenciesInvolved: [SHERIFF] })
    expect(await getIncident(retire)).toBeNull()
    expect(await getCombination(retire)).toEqual({ id: keep, slug: snap.slug })
    expect(await getCombination(keep)).toBeNull()
    expect(await combinedInto(keep)).toEqual([{ id: retire, date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }])
    const cols = await asPublic(async (c) => (await c.query(`select * from record_public.combined_records where id = $1`, [retire])).fields.map((f) => f.name))
    expect(cols).toEqual(['id', 'combined_into', 'combined_at'])

    // And the pair is not proposed again.
    expect((await openDuplicatePairs({ id: retire })).some((p) => [p.keep.id, p.retire.id].includes(retire))).toBe(false)
    expect((await duplicatesOf(keep)).map((d) => d.id)).not.toContain(retire)

    // A lead is not filed under the retired record: the editor is sent to the kept one.
    const lead = await createManualLead(owner, { headline: 'Another report of the threat', url: null, outlet: null, source: 'manual' })
    await expect(triageLead(owner, lead, 'duplicate', { incidentId: retire })).rejects.toThrow(`${retire} was combined into ${keep}: enter ${keep}.`)
  })

  it('refuses a vote on anything but what the page showed', async () => {
    const { keep, retire } = await publishedPair()
    const view = await combineView(owner, keep, retire)
    const text = { title: view.text!.title, summary: view.text!.summary, by: view.text!.by }
    await expect(combineRecords(owner, keep, retire, { fingerprint: 'stale', text })).rejects.toThrow(/changed since the page was opened/)
    await expect(combineRecords(owner, keep, retire, { fingerprint: view.fingerprint, text: { ...text, summary: `${text.summary} More.[1]` } })).rejects.toThrow(
      /text has changed/,
    )
    await expect(combineRecords(owner, keep, retire, { fingerprint: view.fingerprint, text: { ...text, by: 'claude', summary: 'One sentence.[1]' } })).rejects.toThrow(
      /does not pass the checks/,
    )
    expect((await incident(retire)).combinedInto).toBeNull()
    expect((await incident(keep)).workflowStatus).toBe('published')
  })
})

describe('a combination that stopped halfway', () => {
  it('only retires the other record once the combined record is published, and does nothing a third time', async () => {
    const { keep, retire } = await publishedPair()
    // The combined record published, as if the retire step had failed.
    const view = await combineView(owner, keep, retire)
    await wf.saveIncident(owner, view.combined!, `Combined from ${retire}`)
    await wf.submitForReview(owner, keep)
    await wf.reviewIncident(owner, keep, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(owner, keep, keptNote(retire))
    const published = (await snapshot(keep))!.revision
    const keptPubs = (await pubs(keep)).length

    expect((await combineView(owner, keep, retire)).state).toEqual({ kind: 'ready' })
    expect((await openDuplicatePairs({ id: keep })).find((p) => p.keep.id === keep)?.stage).toBe('ready')
    expect(await approve(keep, retire)).toMatchObject({ result: 'combined' })
    expect((await snapshot(keep))!.revision).toBe(published)
    expect(await pubs(keep)).toHaveLength(keptPubs)
    expect((await incident(retire)).combinedInto).toBe(keep)

    expect(await approve(keep, retire)).toMatchObject({ result: 'already' })
    expect((await audits(retire)).filter((a) => a.action === 'incident.combined')).toHaveLength(1)
  })

  it('carries on from a combined record saved but not submitted', async () => {
    const { keep, retire } = await publishedPair()
    const view = await combineView(owner, keep, retire)
    await wf.saveIncident(owner, view.combined!, `Combined from ${retire}`)
    expect((await combineView(owner, keep, retire)).state).toEqual({ kind: 'in_progress', status: 'draft' })
    expect(await approve(keep, retire)).toMatchObject({ result: 'combined' })
    expect((await snapshot(keep))!.sources).toHaveLength(2)
    expect((await incident(retire)).combinedInto).toBe(keep)
  })
})

describe('with a second editor', () => {
  it('sends the combined record to the review queue, then retires the other once it is published', async () => {
    const { keep, retire } = await publishedPair()
    const second = await makeUser('editor', 'second')
    try {
      expect(await approve(keep, retire)).toMatchObject({ result: 'submitted' })
      expect((await incident(keep)).workflowStatus).toBe('in_review')
      expect(await snapshot(retire)).toBeTruthy()
      const waiting = await combineView(owner, keep, retire)
      expect(waiting).toMatchObject({ state: { kind: 'in_progress', status: 'in_review' }, oneEditor: false })
      // Not approved yet: Approve has nothing more it may do.
      expect(await approve(keep, retire)).toMatchObject({ result: 'submitted' })
      await wf.reviewIncident(second, keep, 'approved', CHECKLIST_ALL, 'Same incident.')
      expect(await approve(keep, retire)).toMatchObject({ result: 'combined' })
      expect((await snapshot(keep))!.singleEditorReview).toBe(false)
      expect((await incident(retire)).combinedInto).toBe(keep)
    } finally {
      await adminDb().update(users).set({ active: false }).where(eq(users.id, second.id))
    }
  })
})

describe('Not the same incident', () => {
  it('remembers the pair, once, so it is not proposed again', async () => {
    const { keep, retire } = await publishedPair()
    await dismissPair(owner, retire, keep, '  Two different threats.  ')
    await dismissPair(owner, keep, retire, 'again')
    const [a, b] = keep < retire ? [keep, retire] : [retire, keep]
    const rows = await asOwner(async (c) => (await c.query(`select * from record.duplicate_dismissals where incident_a = $1 and incident_b = $2`, [a, b])).rows)
    expect(rows).toEqual([expect.objectContaining({ incident_a: a, incident_b: b, note: 'Two different threats.', dismissed_by: owner.id })])
    expect((await audits(a)).filter((x) => x.action === 'incident.duplicate_dismissed')).toHaveLength(1)
    expect((await openDuplicatePairs({ id: keep })).some((p) => p.keep.id === keep || p.retire.id === keep)).toBe(false)
    expect((await duplicatesOf(keep)).map((d) => d.id)).not.toContain(retire)
    expect(await snapshot(keep)).toBeTruthy()
    expect(await snapshot(retire)).toBeTruthy()
  })
})

describe('record.source_key()', () => {
  it('matches sourceKey() in src/server/admin/combine-proposal.ts', async () => {
    const urls = [
      'https://www.Example.com/a/b/?x=1#frag',
      'http://example.com/a/b?x=1',
      'https://m.example.com',
      'https://amp.example.com/a/',
      '  https://example.com/a///  ',
      'https://example.com/A?b=2&a=1',
      'https://www.cair.com/press/roundup-december/',
      'https://patch.com/california/palmdesert/juvenile-custody-threat-mosque#comments',
      'not a url',
      'HTTPS://WWW.EXAMPLE.COM/Path',
    ]
    const keys = await asApp(
      async (c) => (await c.query(`select record.source_key(u) as k from unnest($1::text[]) with ordinality t(u, i) order by i`, [urls])).rows.map((r) => r.k as string),
    )
    expect(keys).toEqual(urls.map(sourceKey))
  })
})
