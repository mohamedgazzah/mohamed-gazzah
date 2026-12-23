/**
 * Records combined by mistake, separated again, and no combining across states
 * (DECISIONS.md, item 101): src/server/admin/separate.ts and the rules in
 * drizzle/0016_separate_records_rules.sql.
 *
 * As on December 23, 2026: a record (A) was combined with its true duplicate
 * (A2), then two records of other incidents (B and C) were combined into it by
 * mistake. Separating B and C puts A back as it was after A2 alone, and
 * publishes B and C again as they were.
 *
 * One-editor mode needs a single active account that can review, so this file
 * sets the others aside for its run and restores them afterwards, as
 * tests/db/combine-records.test.ts does. The model is never called here.
 */
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, withActor } from '@/db/admin'
import { auditLog, changeLog, incidents, publications, publishedIncidents, users } from '@/db/schema'
import { combinationState, combineRecords, combineView } from '@/server/admin/combine'
import { friendlyDbError } from '@/server/admin/errors'
import * as wf from '@/server/admin/incidents'
import { keptSeparatedNote, revertChanges, separatedNote, separateRecords, SEPARATE_REASON } from '@/server/admin/separate'
import type { SessionUser } from '@/server/admin/session'
import { combinedInto, getIncident } from '@/server/public/incidents'
import type { IncidentDraftInput } from '@/lib/validation'
import { CHECKLIST_ALL, completeDraft, makeUser, rejectionCode } from './helpers'

const run = randomUUID().slice(0, 6)
const REVIEWING_ROLES = ['editor', 'senior_editor', 'admin'] as const
// Washington and Oregon, which no other test uses.
const STATE = '53'
const OTHER_STATE = '41'
const VIA = 'separated by the test'
let month = 0

let owner: SessionUser
const setAside: string[] = []
let aiSetting: string | undefined

function draft(over: Partial<IncidentDraftInput> & { place: string; date: string }): IncidentDraftInput {
  const s = randomUUID()
  const { place, date, ...rest } = over
  return completeDraft({
    title: `Incident in ${place} ${run}`,
    summary: `Something happened in ${place}, a newspaper reported.[1]`,
    dateStart: date,
    stateFips: STATE,
    city: place,
    lat: 47.6,
    lng: -122.3,
    editorNotes: '',
    sources: [
      {
        id: s,
        url: `https://news.example/${run}/${randomUUID()}`,
        outlet: `${place} News`,
        title: `Report from ${place}`,
        author: null,
        publishedDate: date,
        accessedDate: date,
        sourceType: 'news',
        claimAttribution: null,
      },
    ],
    legalEvents: [{ id: randomUUID(), date, eventType: 'reported', description: 'Reported.', sourceId: s, caseId: null, agency: null }],
    ...rest,
  })
}

/** Written, reviewed and published by the only editor. */
async function publish(d: IncidentDraftInput): Promise<string> {
  const { id } = await wf.saveIncident(owner, d, 'test record')
  await wf.submitForReview(owner, id)
  await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
  await wf.publishIncident(owner, id, 'Published.')
  return id
}

/** The vote as the combine page casts it. */
async function combine(keep: string, retire: string) {
  const view = await combineView(owner, keep, retire)
  return combineRecords(owner, keep, retire, { fingerprint: view.fingerprint, text: view.text ? { title: view.text.title, summary: view.text.summary, by: view.text.by } : null })
}

const incident = async (id: string) => (await adminDb().select().from(incidents).where(eq(incidents.id, id)))[0]!
const snapshot = async (id: string) => (await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, id)))[0]
const pubs = (id: string) => adminDb().select().from(publications).where(eq(publications.incidentId, id)).orderBy(asc(publications.id))
const audits = (id: string, action: string) =>
  adminDb()
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityId, id), eq(auditLog.action, action)))
    .orderBy(asc(auditLog.id))
/** What a reader sees of a live version: its text and its sources. */
const content = (s: Awaited<ReturnType<typeof snapshot>>) => ({
  title: s!.title,
  summary: s!.summary,
  dateStart: s!.dateStart,
  incidentTypes: s!.incidentTypes,
  severity: s!.severity,
  sources: s!.sources.map((x) => x.url),
})

/** A and its true duplicate A2 combined, then B and C, records of other incidents in the same state, combined into it by mistake. */
async function mistakenlyCombined() {
  month += 1
  const date = (d: number) => `2025-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  const a = await publish(draft({ place: `Riverton ${run}${month}`, date: date(10), incidentTypes: ['THRT'], severity: 3 }))
  const a2 = await publish(draft({ place: `Riverton ${run}${month}`, date: date(11), incidentTypes: ['THRT'], severity: 3 }))
  const b = await publish(draft({ place: `Lakeside ${run}${month}`, date: date(12), incidentTypes: ['ASLT'], severity: 4 }))
  const c = await publish(draft({ place: `Hillcrest ${run}${month}`, date: date(13), incidentTypes: ['HARS'], severity: 2 }))
  await combine(a, a2)
  const afterA2 = (await snapshot(a))!
  const draftAfterA2 = (await wf.loadDraft(a))!.draft
  await combine(a, b)
  await combine(a, c)
  return { a, a2, b, c, afterA2, draftAfterA2 }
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

describe('separating records combined by mistake', () => {
  it('puts the kept record back as it was and publishes the others again as they were, every step in the logs', async () => {
    const { a, a2, b, c, afterA2, draftAfterA2 } = await mistakenlyCombined()
    const bBefore = await incident(b)
    const combinedA = (await snapshot(a))!
    expect(combinedA.sources).toHaveLength(4)

    const out = await separateRecords(owner, a, [b, c], { via: VIA })
    expect(out).toMatchObject({ keep: a, separated: [b, c], restored: true })

    // The kept record: what it said after A2 alone, published with a note, A2 still combined into it.
    const snap = (await snapshot(a))!
    expect(content(snap)).toEqual(content(afterA2))
    expect(snap.revision).toBe(out.keptRevision)
    expect(snap.revision).toBe(combinedA.revision + 1)
    const working = (await wf.loadDraft(a))!.draft
    expect({ ...working, editorNotes: '' }).toEqual({ ...draftAfterA2, editorNotes: '' })
    expect(working.editorNotes).toContain(`Separated from ${b} and ${c}`)
    expect(working.editorNotes).toContain(VIA)
    expect((await pubs(a)).at(-1)).toMatchObject({ action: 'updated', publicNote: keptSeparatedNote([b, c]), revision: snap.revision })
    expect((await incident(a2)).combinedInto).toBe(a)
    const reasons = await adminDb().select({ reason: changeLog.reason }).from(changeLog).where(and(eq(changeLog.incidentId, a), eq(changeLog.revision, snap.revision), eq(changeLog.field, 'sources')))
    expect(reasons[0]!.reason).toMatch(new RegExp(`^${SEPARATE_REASON} ${b} and ${c}, combined into this record by mistake: saved again as it was at revision \\d+; ${VIA}$`))

    // The others: pointed at nothing, published again as they were, with their own address back.
    for (const id of [b, c]) {
      const inc = await incident(id)
      expect(inc).toMatchObject({ combinedInto: null, workflowStatus: 'published' })
      expect((await snapshot(id))!.revision).toBe(inc.revision)
      expect((await pubs(id)).at(-1)).toMatchObject({ action: 'published', publicNote: separatedNote(a) })
      expect(await audits(id, 'incident.separated')).toHaveLength(1)
      expect((await audits(id, 'incident.separated'))[0]!.details).toMatchObject({ from: a, note: expect.stringContaining(VIA) })
      expect((await getIncident(id))?.id).toBe(id)
    }
    expect((await incident(b)).revision).toBe(bBefore.revision)
    // Only the true duplicate's address still leads to the kept record.
    expect((await combinedInto(a)).map((r) => r.id)).toEqual([a2])

    // Again: nothing done twice.
    const again = await separateRecords(owner, a, [b, c], { via: VIA })
    expect(again).toMatchObject({ restored: false, keptRevision: snap.revision })
    expect((await snapshot(a))!.revision).toBe(snap.revision)
    expect(await audits(b, 'incident.separated')).toHaveLength(1)
    expect((await pubs(b)).filter((p) => p.publicNote === separatedNote(a))).toHaveLength(1)
  })

  it('carries on from a run that saved the kept record and stopped before publishing it', async () => {
    const { a, b, c, afterA2 } = await mistakenlyCombined()
    // As if a run stopped right after its save.
    const loaded = (await wf.loadDraft(a))!
    const rows = await adminDb()
      .select({ revision: changeLog.revision, field: changeLog.field, oldValue: changeLog.oldValue, newValue: changeLog.newValue, reason: changeLog.reason })
      .from(changeLog)
      .where(and(eq(changeLog.incidentId, a), sql`${changeLog.revision} > ${afterA2.revision}`))
      .orderBy(asc(changeLog.id))
    const { draft: back } = revertChanges(loaded.draft, rows)
    await wf.saveIncident(owner, back, `${SEPARATE_REASON} ${b} and ${c}, by hand`)
    expect((await snapshot(a))!.revision).toBeLessThan((await incident(a)).revision)

    const out = await separateRecords(owner, a, [b, c])
    expect(out.restored).toBe(false)
    expect(content(await snapshot(a))).toEqual(content(afterA2))
    expect((await snapshot(b))).toBeTruthy()
    expect((await snapshot(c))).toBeTruthy()
  })

  it('refuses to undo only the earlier of two combinations, a record not combined into it, and a record changed since', async () => {
    const { a, b, c } = await mistakenlyCombined()
    await expect(separateRecords(owner, a, [b])).rejects.toThrow(new RegExp(`Separate ${c} as well`))
    const { id: stray } = await wf.saveIncident(owner, draft({ place: `Elsewhere ${run}`, date: '2025-12-01' }), 'stray')
    await expect(separateRecords(owner, a, [stray])).rejects.toThrow(new RegExp(`${stray} is not combined into ${a}`))
    await expect(separateRecords(owner, a, [a])).rejects.toThrow(/cannot be separated from itself/)

    // A later edit of the kept record, published: separating would undo it, so it is edited by hand instead.
    const working = (await wf.loadDraft(a))!.draft
    await wf.saveIncident(owner, { ...working, severity: 5 }, 'later edit')
    await wf.submitForReview(owner, a)
    await wf.reviewIncident(owner, a, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(owner, a, 'Severity corrected.')
    await expect(separateRecords(owner, a, [b, c])).rejects.toThrow(/Edit it by hand instead/)
    expect((await incident(b)).combinedInto).toBe(a)
  })

  it('lets only senior editors separate, in the database and on the server', async () => {
    const { a, b } = await mistakenlyCombined()
    const editor = await makeUser('editor', 'editor')
    try {
      await expect(separateRecords(editor, a, [b])).rejects.toThrow(/Only senior editors/)
      expect(await rejectionCode(withActor(editor.id, 'try', (tx) => tx.execute(sql`select record.separate_incidents(${a}, ${b}, 'note')`)))).toBe(
        'separate_requires_senior_editor',
      )
    } finally {
      await adminDb().update(users).set({ active: false }).where(eq(users.id, editor.id))
    }
    expect(await rejectionCode(withActor(owner.id, 'try', (tx) => tx.execute(sql`select record.separate_incidents(${a}, ${b}, ' ')`)))).toBe('separate_requires_note')
    expect(await rejectionCode(withActor(owner.id, 'try', (tx) => tx.execute(sql`select record.separate_incidents(${b}, ${a}, 'note')`)))).toBe(
      'separate_requires_combined',
    )
    expect((await incident(b)).combinedInto).toBe(a)
  })
})

describe('combining across states', () => {
  it('is not offered, and the database refuses it', async () => {
    month += 1
    const date = `2025-${String(month).padStart(2, '0')}-15`
    const here = await publish(draft({ place: `Border ${run}`, date }))
    const there = await publish(draft({ place: `Border ${run}`, date, stateFips: OTHER_STATE }))
    const view = await combineView(owner, here, there)
    expect(view.state).toMatchObject({ kind: 'unavailable', why: expect.stringMatching(/in different states/) })
    expect(combinationState(view.keep, view.retire)).toMatchObject({ kind: 'unavailable' })
    await expect(combine(here, there)).rejects.toThrow()

    const err = await withActor(owner.id, 'try', (tx) => tx.execute(sql`select record.combine_incidents(${here}, ${there}, 'note')`)).catch((e: unknown) => e)
    expect(await rejectionCode(Promise.reject(err))).toBe('combine_requires_one_state')
    expect(friendlyDbError(err)).toMatch(/different states describe different incidents/)
    expect(await snapshot(there)).toBeTruthy()
    expect((await incident(there)).combinedInto).toBeNull()
  })
})
