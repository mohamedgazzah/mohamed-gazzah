/**
 * Prepared updates (DECISIONS.md, item 100): the database's rules for
 * record.update_proposals (drizzle/0015_prepared_updates_rules.sql), the
 * preparation in its parts with Claude and the web stood in for
 * (src/server/admin/prepared-updates.ts), and the vote: Approve on a live
 * record and on an unpublished one (published again), with one editor and
 * with two; Discard; refusals; and an update the record moved past. The rules
 * of the rewrite itself are unit-tested in tests/unit/prepared-update.test.ts.
 *
 * One-editor mode needs a single active account that can review, so this
 * file sets the others aside for its run and restores them afterwards, as
 * tests/db/combine-records.test.ts does. A fictional record: a Muslim
 * community in "Pine Hollow", South Dakota, confronted and then threatened.
 */
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, withActor } from '@/db/admin'
import { auditLog, incidents, NEWS_SCAN_ACTOR_ID, publications, publishedIncidents, reviews, updateProposals, users } from '@/db/schema'
import { stripMarkers, splitSentences } from '@/lib/summary'
import type { IncidentDraftInput } from '@/lib/validation'
import { friendlyDbError } from '@/server/admin/errors'
import * as wf from '@/server/admin/incidents'
import {
  advancePreparation,
  approveUpdate,
  discardUpdate,
  NO_MODEL_MESSAGE,
  PREPARED_UPDATE_COMMENT,
  PrepareRefused,
  SAVE_REASON,
  startPreparation,
  updateView,
  type PrepareOutcome,
} from '@/server/admin/prepared-updates'
import type { SessionUser } from '@/server/admin/session'
import { MATCH_PROMPT, SYSTEM_PROMPT, type ScanClient } from '@/server/jobs/news/assess'
import { CLASSIFY_PROMPT, QUERIES_PROMPT, UPDATE_PROMPT, type UpdatedRecord } from '@/server/jobs/news/update-calls'
import { PUBLIC_NOTE, fakeClaude, recordFields, rewrite, sourceNumbers, world } from '../fixtures/prepared-update'
import { CHECKLIST_ALL, asApp, asPublic, completeDraft, makeUser, rejectionCode } from './helpers'

const run = randomUUID().slice(0, 6)
const REVIEWING_ROLES = ['editor', 'senior_editor', 'admin'] as const
// South Dakota, which no other test uses.
const STATE_FIPS = '46'
const SHERIFF = 'Pine County Sheriff’s Office'
const GDELT = { waits: [0, 0, 0], gapMs: 0 }
let seq = 0

let owner: SessionUser
const setAside: string[] = []

/** One record's world (tests/fixtures/prepared-update.ts), in a town of its own, and the record as it stands. */
function scene() {
  seq += 1
  const w = world({ town: `Pine Hollow ${run}${seq}`, state: 'South Dakota', stateCode: 'SD', sheriff: SHERIFF, host: (kind) => `https://${kind}-${run}-${seq}.example` })
  const draft = completeDraft({ ...recordFields(w, randomUUID()), stateFips: STATE_FIPS, lat: 44.3, lng: -100.3, editorNotes: '' })
  return { ...w, draft }
}

type Scene = ReturnType<typeof scene>
const claude = (s: Scene, recordId: () => string, write?: (attempt: number, message: string) => UpdatedRecord) => fakeClaude(s, recordId, write)

/** Written, reviewed and published by the only editor. */
async function publish(draft: IncidentDraftInput): Promise<string> {
  const { id } = await wf.saveIncident(owner, draft, 'test record')
  await wf.submitForReview(owner, id)
  await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
  await wf.publishIncident(owner, id, 'Published.')
  return id
}

const incident = async (id: string) => (await adminDb().select().from(incidents).where(eq(incidents.id, id)))[0]!
const snapshot = async (id: string) => (await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, id)))[0]
const proposal = async (id: string) => (await adminDb().select().from(updateProposals).where(eq(updateProposals.id, id)))[0]!
const audits = (id: string) => adminDb().select().from(auditLog).where(eq(auditLog.entityId, id)).orderBy(asc(auditLog.id))

/** Carries a preparation on, call after call, as the job or the page does, until it is done. */
async function prepareAll(s: Scene, recordId: string, client: ScanClient, opts: { by?: string; urls?: string[] } = {}): Promise<{ id: string; outcomes: PrepareOutcome[] }> {
  const p = await startPreparation(opts.by ?? NEWS_SCAN_ACTOR_ID, recordId, { urls: opts.urls ?? [s.urls.reprint], client })
  const outcomes: PrepareOutcome[] = []
  for (let i = 0; i < 8; i++) {
    const out = await advancePreparation(p.id, { client, fetchImpl: s.fetchImpl, gdelt: GDELT })
    outcomes.push(out)
    if (out.next === 'done') break
  }
  return { id: p.id, outcomes }
}

/** A published record with a ready prepared update, rewritten by Claude. */
async function readyUpdate() {
  const s = scene()
  const recordId = await publish(s.draft)
  const ai = claude(s, () => recordId, (_, message) => rewrite(s, message))
  const { id } = await prepareAll(s, recordId, ai.client)
  return { s, recordId, proposalId: id, ai }
}

const shown = async (user: SessionUser, recordId: string) => (await updateView(user, recordId))!.fingerprint!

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

describe('preparing an update', () => {
  it('reads the sources again, searches, reads and sorts what it finds, and writes the record again, in parts, changing nothing yet', async () => {
    const s = scene()
    const recordId = await publish(s.draft)
    const before = await incident(recordId)
    const ai = claude(s, () => recordId, (_, message) => rewrite(s, message))
    const p = await startPreparation(NEWS_SCAN_ACTOR_ID, recordId, { urls: [s.urls.reprint], client: ai.client })
    expect(p).toMatchObject({ status: 'preparing', phase: 'reread', baseRevision: before.revision, preparedBy: NEWS_SCAN_ACTOR_ID, urls: [s.urls.reprint] })
    // Asked again while it is being prepared: the same one.
    expect((await startPreparation(NEWS_SCAN_ACTOR_ID, recordId, { urls: [], client: ai.client })).id).toBe(p.id)

    // A short call: the sources read again, then it stops before the searches, which need a minute.
    const first = await advancePreparation(p.id, { client: ai.client, fetchImpl: s.fetchImpl, gdelt: GDELT, deadline: Date.now() + 30_000 })
    expect(first).toMatchObject({ status: 'preparing', phase: 'search', next: 'continue', page: `/admin/incidents/${recordId}/update` })
    const reread = await proposal(p.id)
    expect(reread.texts).toEqual([expect.objectContaining({ n: 1, url: s.urls.release, fromPage: true })])
    expect(reread.texts[0]!.text).toContain('thorough law enforcement investigation')
    expect(reread.leaseUntil).toBeNull()

    // The rest in the next call.
    const second = await advancePreparation(p.id, { client: ai.client, fetchImpl: s.fetchImpl, gdelt: GDELT })
    expect(second).toMatchObject({ status: 'ready', phase: 'done', next: 'done' })
    const ready = await proposal(p.id)
    expect(ready).toMatchObject({ status: 'ready', writtenBy: 'claude', fallbackReason: null, publicNote: PUBLIC_NOTE })
    expect(ready.state.queries).toEqual([`"${s.town}" Muslim threats`, 'sheriff threats Muslim community'])
    expect(ready.state.window).toEqual({ start: '2026-12-10', end: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) })
    const byUrl = Object.fromEntries((ready.state.candidates ?? []).map((c) => [c.readUrl ?? c.url, c]))
    expect(byUrl[s.urls.reprint]).toMatchObject({ via: 'job', outcome: 'match', copyOf: '[1]' })
    expect(byUrl[s.urls.herald]).toMatchObject({ via: 'gdelt', outcome: 'match', sourceType: 'news', copyOf: null })
    expect(byUrl[s.urls.video]).toMatchObject({ outcome: 'harassment', harassmentReason: expect.stringContaining('confronted the community') })
    expect(byUrl[s.urls.unrelated]).toMatchObject({ outcome: 'not_relevant' })
    expect(byUrl[s.urls.gone]).toMatchObject({ outcome: 'unreadable', fromPage: false })

    // The record as proposed: its source first, the new ones after it, oldest first; no harassment; the reprint not counted.
    const d = ready.proposed!
    expect(d.sources.map((x) => x.url)).toEqual([s.urls.release, s.urls.herald, s.urls.reprint])
    expect(d.sources.some((x) => x.url === s.urls.video)).toBe(false)
    expect(d.verificationLevel).toBe('V1')
    expect(d.legalStatus).toBe('under_investigation')
    expect(d.legalEvents).toEqual([expect.objectContaining({ eventType: 'under_investigation', date: '2026-12-18', agency: SHERIFF })])
    expect(ready.editorNotes).toEqual(expect.arrayContaining(['Verification stays V1: a reprint or copy of another source does not count as independent reporting.']))
    // What it cost, and the model, recorded; the writer was not given the harassment's text.
    expect(ready.model).toBeTruthy()
    expect(ready.usage!.input_tokens).toBeGreaterThan(0)
    expect(ready.state.calls!.map((c) => c.step)).toEqual(expect.arrayContaining(['searches', 'reading', 'comparison', 'sorting', 'rewrite 1']))
    const writerMessage = ai.calls.find((c) => c.system === UPDATE_PROMPT)!.message
    expect(writerMessage).toContain('<not_used>')
    expect(writerMessage).not.toContain('repeating their claims about the community and the land')

    // Nothing in the record changed; the preparation is in the audit log.
    const after = await incident(recordId)
    expect([after.revision, after.title, after.workflowStatus]).toEqual([before.revision, before.title, 'published'])
    expect((await audits(recordId)).filter((a) => a.action === 'update.prepared')).toEqual([expect.objectContaining({ actorId: NEWS_SCAN_ACTOR_ID })])
    // Ready: asking again finds it.
    expect((await startPreparation(NEWS_SCAN_ACTOR_ID, recordId, { urls: [], client: ai.client })).id).toBe(p.id)
  })

  it('tries the rewrite again with what failed, and then adds the new sources alone', async () => {
    // A first answer naming a person, then one that passes.
    const s = scene()
    const recordId = await publish(s.draft)
    const ai = claude(s, () => recordId, (attempt, message) =>
      attempt === 1
        ? rewrite(s, message, { summary: [{ text: `Jane Roe and her neighbors in ${s.town}, South Dakota, were threatened.`, sources: [1] }, { text: 'The sheriff’s office is investigating.', sources: [sourceNumbers(message).get(s.urls.herald)!] }] })
        : rewrite(s, message),
    )
    const { id, outcomes } = await prepareAll(s, recordId, ai.client)
    expect(outcomes.at(-1)).toMatchObject({ status: 'ready' })
    const p = await proposal(id)
    expect(p).toMatchObject({ writtenBy: 'claude', state: expect.objectContaining({ writeAttempts: 2 }) })
    const second = ai.calls.filter((c) => c.system === UPDATE_PROMPT)[1]!.message
    expect(second).toContain('<last_attempt_failed>')
    expect(second).toContain('it names a person the records name')

    // Twice: the new sources added and cited, nothing rewritten.
    const t = scene()
    const other = await publish(t.draft)
    const bad = claude(t, () => other, (_, message) => rewrite(t, message, { official_finding: 'hate_crime' }))
    const done = await prepareAll(t, other, bad.client)
    const q = await proposal(done.id)
    expect(q).toMatchObject({ status: 'ready', writtenBy: 'sources_only' })
    expect(q.fallbackReason).toMatch(/failed the checks twice/)
    expect(q.proposed!.title).toBe(t.draft.title)
    expect(splitSentences(q.proposed!.summary).map(stripMarkers)).toEqual(splitSentences(t.draft.summary).map(stripMarkers))
    expect(q.proposed!.sources.map((x) => x.url)).toEqual([t.urls.release, t.urls.herald, t.urls.reprint])
    expect(q.proposed!.verificationLevel).toBe('V1')
  })

  it('asks for plain JSON, as the scan does, when the API will not compile a schema, and prepares the same update', async () => {
    const s = scene()
    const recordId = await publish(s.draft)
    const ai = fakeClaude(s, () => recordId, (_, message) => rewrite(s, message), { schemasRefused: true })
    const { id, outcomes } = await prepareAll(s, recordId, ai.client)
    expect(outcomes.at(-1)).toMatchObject({ status: 'ready' })
    const p = await proposal(id)
    expect(p).toMatchObject({ writtenBy: 'claude', fallbackReason: null, publicNote: PUBLIC_NOTE })
    expect(p.proposed!.sources.map((x) => x.url)).toEqual([s.urls.release, s.urls.herald, s.urls.reprint])
    // Every call goes through parseWith(): each schema is refused, then asked for as plain JSON, checked against it, and kept to
    // (the calls of a batch, made at once, may each try it compiled first).
    for (const prompt of [QUERIES_PROMPT, SYSTEM_PROMPT, MATCH_PROMPT, CLASSIFY_PROMPT, UPDATE_PROMPT]) {
      const asked = ai.calls.filter((c) => c.system === prompt)
      const firstPlain = asked.findIndex((c) => !c.compiled)
      expect(firstPlain).toBeGreaterThan(0)
      expect(asked.slice(firstPlain).filter((c) => c.compiled)).toEqual([])
    }
  })

  it('stops with a plain message without Claude, and writes nothing', async () => {
    const s = scene()
    const recordId = await publish(s.draft)
    const err = await startPreparation(owner.id, recordId, { urls: [], client: null }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(PrepareRefused)
    expect(err).toMatchObject({ status: 503, message: NO_MODEL_MESSAGE })
    expect(await adminDb().select().from(updateProposals).where(eq(updateProposals.incidentId, recordId))).toEqual([])
  })

  it('refuses a record never published, and says so', async () => {
    const s = scene()
    const { id } = await wf.saveIncident(owner, s.draft, 'a draft')
    const ai = claude(s, () => id, (_, m) => rewrite(s, m))
    await expect(startPreparation(owner.id, id, { urls: [], client: ai.client })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/never been published/) })
  })
})

describe('the database’s rules for prepared updates', () => {
  const insert = (actor: string, incidentId: string, baseRevision: number, over: Record<string, unknown> = {}) =>
    withActor(actor, 'try', (tx) => tx.insert(updateProposals).values({ incidentId, baseRevision, preparedBy: actor, ...over }).returning())

  it('starts one only from the record as it stands, by an editor or the job, for a record published at least once', async () => {
    const s = scene()
    const recordId = await publish(s.draft)
    const rev = (await incident(recordId)).revision
    const contributor = await makeUser('contributor', 'contributor')
    expect(await rejectionCode(insert(contributor.id, recordId, rev))).toBe('update_requires_editor')
    expect(await rejectionCode(insert(owner.id, recordId, rev - 1))).toBe('update_revision_mismatch')
    expect(await rejectionCode(insert(owner.id, recordId, rev, { status: 'ready' }))).toBe('update_starts_preparing')
    expect(await rejectionCode(withActor(owner.id, 'try', (tx) => tx.insert(updateProposals).values({ incidentId: recordId, baseRevision: rev, preparedBy: NEWS_SCAN_ACTOR_ID })))).toBe('update_actor_mismatch')
    const { id: draft } = await wf.saveIncident(owner, scene().draft, 'a draft')
    expect(await rejectionCode(insert(owner.id, draft, 1))).toBe('update_requires_published_record')

    const [row] = await insert(owner.id, recordId, rev)
    const second = await insert(NEWS_SCAN_ACTOR_ID, recordId, rev).catch((e: unknown) => e)
    expect(friendlyDbError(second)).toBe('An update of this record is already being prepared or is ready.')
    // Its record and revision never change; it cannot be approved before it is ready.
    expect(await rejectionCode(adminDb().update(updateProposals).set({ baseRevision: rev + 1 }).where(eq(updateProposals.id, row!.id)))).toBe('update_proposal_fields_are_permanent')
    expect(await rejectionCode(withActor(owner.id, 'try', (tx) => tx.update(updateProposals).set({ status: 'approved', decidedBy: owner.id, decidedAt: new Date() }).where(eq(updateProposals.id, row!.id))))).toBe(
      'update_status_change_not_allowed',
    )
    expect(await rejectionCode(adminDb().update(updateProposals).set({ status: 'ready' }).where(eq(updateProposals.id, row!.id)))).toBe('update_ready_requires_proposal')
    expect(await rejectionCode(adminDb().update(updateProposals).set({ status: 'stale' }).where(eq(updateProposals.id, row!.id)))).toBe('update_not_stale')
  })

  it('freezes a ready one, keeps every decided one, and lets only the app role read and write them', async () => {
    const { recordId, proposalId } = await readyUpdate()
    expect(await rejectionCode(adminDb().update(updateProposals).set({ publicNote: 'Changed.' }).where(eq(updateProposals.id, proposalId)))).toBe('update_ready_is_frozen')
    await discardUpdate(owner, recordId, proposalId, 'Not now.')
    expect(await rejectionCode(adminDb().update(updateProposals).set({ decisionNote: 'Other.' }).where(eq(updateProposals.id, proposalId)))).toBe('update_proposal_is_final')
    expect(await rejectionCode(asApp((c) => c.query('DELETE FROM record.update_proposals WHERE id = $1', [proposalId])))).toMatch(/permission denied/)
    expect(await rejectionCode(asPublic((c) => c.query('SELECT * FROM record.update_proposals')))).toMatch(/permission denied/)
  })

  it('refuses a demonstration record unless the database allows them', async () => {
    const s = scene()
    const { id } = await wf.saveIncident(owner, s.draft, 'demo record', { idPrefix: 'DEMO' })
    await wf.submitForReview(owner, id)
    await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(owner, id, 'Published.')
    const rev = (await incident(id)).revision
    const code = await rejectionCode(
      asApp(async (c) => {
        await c.query('BEGIN')
        await c.query(`select set_config('app.actor_id', $1, true), set_config('record.allow_demo', 'off', true)`, [owner.id])
        await c.query('INSERT INTO record.update_proposals (incident_id, base_revision, prepared_by) VALUES ($1, $2, $3)', [id, rev, owner.id])
      }),
    )
    expect(code).toBe('update_demo_record')
  })
})

describe('Approve, with one editor', () => {
  it('saves the update as the editor’s next revision and publishes it with the public note, the vote standing for the review', async () => {
    const { s, recordId, proposalId } = await readyUpdate()
    const before = await incident(recordId)
    const view = (await updateView(owner, recordId))!
    expect(view).toMatchObject({ live: true, oneEditor: true, nothingChanges: false, outcome: { next: 'done' } })
    expect(view.rows!.find((r) => r.label === 'Summary')!.changed).toBe(true)
    expect(view.sources.map((x) => [x.n, x.isNew])).toEqual([
      [1, false],
      [2, true],
      [3, true],
    ])
    expect(view.sources[2]!.copy).toBe('A copy or reprint of [1]: It runs the group’s press release word for word.')
    // The harassment listed with its kind and why, once.
    expect(view.others.find((o) => o.url === s.urls.video)).toMatchObject({ type: 'social_media', note: null, harassment: expect.stringMatching(/confronted the community/) })
    expect(view.changeLog.at(-1)).toMatchObject({ action: 'updated', note: PUBLIC_NOTE })

    await expect(approveUpdate(owner, recordId, proposalId, 'not-what-was-shown')).rejects.toThrow(/changed since the page was opened/)
    const out = await approveUpdate(owner, recordId, proposalId, view.fingerprint!)
    expect(out).toMatchObject({ result: 'published', id: recordId, wasLive: true })
    expect(out.newSourceIds).toHaveLength(2)

    const snap = (await snapshot(recordId))!
    expect(snap.summary).toContain('The sheriff’s office said it is investigating the threats')
    expect(snap.sources.map((x) => x.url)).toEqual([s.urls.release, s.urls.herald, s.urls.reprint])
    expect(snap.singleEditorReview).toBe(true)
    const pubs = await adminDb().select().from(publications).where(eq(publications.incidentId, recordId)).orderBy(asc(publications.id))
    expect(pubs.at(-1)).toMatchObject({ action: 'updated', publicNote: PUBLIC_NOTE, actorId: owner.id })
    const [review] = await adminDb().select().from(reviews).where(and(eq(reviews.incidentId, recordId), eq(reviews.revision, snap.revision)))
    expect(review).toMatchObject({ decision: 'approved', comments: PREPARED_UPDATE_COMMENT, singleEditorReview: true })

    const p = await proposal(proposalId)
    expect(p).toMatchObject({ status: 'approved', decidedBy: owner.id, savedRevision: before.revision + 1 })
    const actions = (await audits(recordId)).map((a) => a.action)
    expect(actions).toEqual(expect.arrayContaining(['update.prepared', 'update.approved']))
    expect(actions.indexOf('update.approved')).toBeLessThan(actions.lastIndexOf('incident.updated'))
    const reason = await adminDb().execute<{ reason: string }>(sql`select reason from record.change_log where incident_id = ${recordId} and revision = ${before.revision + 1} and field = 'summary'`)
    expect(reason.rows[0]?.reason).toBe(SAVE_REASON)
    // Decided once.
    await expect(approveUpdate(owner, recordId, proposalId, view.fingerprint!)).rejects.toThrow(/approved/i)
  })

  it('publishes an unpublished record again, and says so before the vote', async () => {
    const s = scene()
    const recordId = await publish(s.draft)
    await wf.unpublishIncident(owner, recordId, 'Needs to be updated')
    expect(await snapshot(recordId)).toBeUndefined()
    const ai = claude(s, () => recordId, (_, message) => rewrite(s, message))
    const { id } = await prepareAll(s, recordId, ai.client, { by: owner.id })
    const view = (await updateView(owner, recordId))!
    expect(view).toMatchObject({ live: false, outcome: { status: 'ready' } })
    expect(view.changeLog.map((c) => c.action)).toEqual(['published', 'unpublished', 'published'])
    const out = await approveUpdate(owner, recordId, id, view.fingerprint!)
    expect(out).toMatchObject({ result: 'published', wasLive: false })
    const snap = (await snapshot(recordId))!
    expect(snap.sources).toHaveLength(3)
    expect((await incident(recordId)).workflowStatus).toBe('published')
    const pubs = await adminDb().select().from(publications).where(eq(publications.incidentId, recordId)).orderBy(asc(publications.id))
    expect(pubs.map((p) => p.action)).toEqual(['published', 'unpublished', 'published'])
    expect(pubs.at(-1)!.publicNote).toBe(PUBLIC_NOTE)
  })
})

describe('Approve, with a second editor', () => {
  it('sends the update to the review queue; once reviewed, it is published with the note', async () => {
    const { recordId, proposalId } = await readyUpdate()
    const second = await makeUser('editor', 'second')
    try {
      const view = (await updateView(owner, recordId))!
      expect(view.oneEditor).toBe(false)
      const out = await approveUpdate(owner, recordId, proposalId, view.fingerprint!)
      expect(out).toMatchObject({ result: 'submitted', wasLive: true })
      expect((await incident(recordId)).workflowStatus).toBe('in_review')
      // The public page still shows the record as it was.
      expect((await snapshot(recordId))!.sources).toHaveLength(1)
      await wf.reviewIncident(second, recordId, 'approved', CHECKLIST_ALL, 'Read it.')
      const p = await proposal(proposalId)
      await wf.publishIncident(owner, recordId, p.publicNote!)
      const snap = (await snapshot(recordId))!
      expect(snap.sources).toHaveLength(3)
      expect(snap.singleEditorReview).toBe(false)
    } finally {
      await adminDb().update(users).set({ active: false }).where(eq(users.id, second.id))
    }
  })
})

describe('who may vote, and an update the record moved past', () => {
  it('refuses anyone below an editor', async () => {
    const { recordId, proposalId } = await readyUpdate()
    const contributor = await makeUser('contributor', 'contributor')
    const fp = await shown(owner, recordId)
    await expect(approveUpdate(contributor, recordId, proposalId, fp)).rejects.toThrow(/Only editors/)
    await expect(discardUpdate(contributor, recordId, proposalId, '')).rejects.toThrow(/Only editors/)
    expect(
      await rejectionCode(withActor(contributor.id, 'try', (tx) => tx.update(updateProposals).set({ status: 'discarded', decidedBy: contributor.id, decidedAt: new Date() }).where(eq(updateProposals.id, proposalId)))),
    ).toBe('update_requires_editor')
    expect((await proposal(proposalId)).status).toBe('ready')
  })

  it('goes out of date when the record changes, cannot be approved, and can be prepared again', async () => {
    const { s, recordId, proposalId, ai } = await readyUpdate()
    const fp = await shown(owner, recordId)
    const loaded = (await wf.loadDraft(recordId))!
    await wf.saveIncident(owner, { ...loaded.draft, title: `${loaded.draft.title} (edited)` }, 'edited by hand')
    expect((await proposal(proposalId)).status).toBe('stale')
    await expect(approveUpdate(owner, recordId, proposalId, fp)).rejects.toThrow(/changed after this update was prepared/)
    expect((await updateView(owner, recordId))!.outcome).toMatchObject({ status: 'stale', next: 'done' })
    const again = await startPreparation(owner.id, recordId, { urls: [], client: ai.client })
    expect(again.id).not.toBe(proposalId)
    expect(again).toMatchObject({ status: 'preparing', baseRevision: (await incident(recordId)).revision })
    expect(s.asked.length).toBeGreaterThan(0)
  })

  it('Discard keeps the update with the note, changes nothing, and lets another be prepared', async () => {
    const { recordId, proposalId, ai } = await readyUpdate()
    const before = await incident(recordId)
    await discardUpdate(owner, recordId, proposalId, '  Wait for the sheriff’s statement.  ')
    expect(await proposal(proposalId)).toMatchObject({ status: 'discarded', decidedBy: owner.id, decisionNote: 'Wait for the sheriff’s statement.' })
    expect((await incident(recordId)).revision).toBe(before.revision)
    expect((await audits(recordId)).filter((a) => a.action === 'update.discarded')).toHaveLength(1)
    await expect(discardUpdate(owner, recordId, proposalId, '')).rejects.toThrow(/already decided/)
    const again = await startPreparation(owner.id, recordId, { urls: [], client: ai.client })
    expect(again.id).not.toBe(proposalId)
  })
})
