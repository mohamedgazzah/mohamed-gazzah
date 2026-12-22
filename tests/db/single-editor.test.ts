/**
 * One-editor mode (DECISIONS.md, item 86; drizzle/0007_single_editor_rules.sql).
 * While exactly one active account can review (an editor, senior editor or
 * admin; the news scan's account aside) and that account may also publish,
 * its holder may approve and publish their own work, and the snapshot, the
 * public view, the downloads and the audit log say so. A second such account
 * ends it at once, with nothing to switch: every two-person rule applies
 * again, unchanged.
 *
 * The shared test database holds other files' accounts, so this file sets
 * every other active account that can review aside for its run, and restores
 * them afterwards.
 */
import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb, withActor } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, auditLog, incidents, publishedIncidents, reviews, sources, users } from '@/db/schema'
import { EMPTY_FILTERS } from '@/lib/filters'
import * as wf from '@/server/admin/incidents'
import type { SessionUser } from '@/server/admin/session'
import { exportFields, recordsForDownload } from '@/server/public/downloads'
import { exportRows, rowsToCsv } from '@/server/public/export'
import { getIncident } from '@/server/public/incidents'
import { CHECKLIST_ALL, asOwner, asPublic, completeDraft, makeUser, rejectionCode } from './helpers'

// A city no other test uses, so this file's records can be listed on their own.
const CITY = `Soloville ${randomUUID().slice(0, 6)}`
const REVIEWING_ROLES = ['editor', 'senior_editor', 'admin'] as const

let owner: SessionUser
let contributor: SessionUser
const setAside: string[] = []

const soleEditor = async () => (await adminDb().execute<{ id: string | null }>(sql`select record.sole_editor() as id`)).rows[0]?.id ?? null
const latestReview = async (id: string) => (await adminDb().select().from(reviews).where(eq(reviews.incidentId, id)).orderBy(desc(reviews.createdAt)).limit(1))[0]
const snapshot = async (id: string) => (await adminDb().select().from(publishedIncidents).where(eq(publishedIncidents.id, id)))[0]
const audits = (id: string) => adminDb().select().from(auditLog).where(and(eq(auditLog.entityType, 'incident'), eq(auditLog.entityId, id))).orderBy(auditLog.id)

async function submittedBy(user: SessionUser) {
  const { id } = await wf.saveIncident(user, completeDraft({ city: CITY }), 'test draft')
  await wf.submitForReview(user, id)
  return id
}

/** A draft written by the news scan's own account, which only it can publish without review. */
async function newsScanDraft() {
  const draft = completeDraft({ city: CITY, verificationLevel: 'V1' })
  return withActor(NEWS_SCAN_ACTOR_ID, 'news scan draft', async (tx) => {
    const id = (await tx.execute<{ id: string }>(sql`select record.next_id('US', 2026) as id`)).rows[0]!.id
    await tx.insert(incidents).values({ id, ...wf.incidentValues(draft), createdBy: NEWS_SCAN_ACTOR_ID })
    await wf.syncChildren(tx, id, draft, NEWS_SCAN_ACTOR_ID)
    return id
  })
}
const autopublish = (actor: string, id: string) => withActor(actor, 'x', (tx) => tx.execute(sql`select record.autopublish_incident(${id}, 'x', '1.0')`))

/** A record the news scan published, taken down and submitted again unedited: what an editor can approve "as is". */
async function newsRecordResubmittedUnedited(by: SessionUser) {
  const id = await newsScanDraft()
  await autopublish(NEWS_SCAN_ACTOR_ID, id)
  await wf.unpublishIncident(by, id, 'To check it against the article.')
  await wf.submitForReview(by, id)
  return id
}

/** The schema owner writing a snapshot directly, bypassing record.publish_incident(); the trigger's answer. */
async function writeSnapshotAsOwner(id: string, reviewId: string, publishedBy: string, singleEditorReview: boolean) {
  return asOwner(async (c) => {
    try {
      await c.query(
        `INSERT INTO record.published_incidents (id, revision, slug, title, summary, date_start, state_fips, incident_types, target_type, severity,
           state_code, verification_level, legal_status, source_types, source_count, sources, legal_events, statements, cases,
           methodology_version, is_demo, created_at, published_at, updated_at, approved_review_id, published_by, single_editor_review, search_text)
         VALUES ($1, 1, 's', 't', 's', '2026-01-01', '26', '{VAND}', 'other', 1, 'MI', 'V2', 'reported', '{news}', 1, '[{}]', '[]', '[]', '[]',
           '1.0', false, now(), now(), now(), $2, $3, $4, 'x')`,
        [id, reviewId, publishedBy, singleEditorReview],
      )
      return 'inserted'
    } catch (e) {
      return (e as Error).message
    }
  })
}

beforeAll(async () => {
  owner = await makeUser('admin', 'owner')
  contributor = await makeUser('contributor', 'helper')
  // Only the owner can review now; the contributor cannot review at all.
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

describe('with one editor', () => {
  it('names the only active account that can review and publish; contributors and the news scan do not count', async () => {
    expect(await soleEditor()).toBe(owner.id)
    expect(await wf.soleEditorId()).toBe(owner.id)
    const [scan] = await adminDb().select({ active: users.active, role: users.role }).from(users).where(eq(users.id, NEWS_SCAN_ACTOR_ID))
    expect(scan).toEqual({ active: false, role: 'contributor' })
  })

  it('lets them approve their own record and publish it, marked in the snapshot, the public view, the downloads and the audit log', async () => {
    const id = await submittedBy(owner)
    expect((await wf.reviewQueue(owner)).find((r) => r.id === id)).toMatchObject({ canReview: true, ownWork: true, whyNot: null })
    await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
    const rev = (await latestReview(id))!
    expect(rev).toMatchObject({ decision: 'approved', reviewerId: owner.id, singleEditorReview: true })

    await wf.publishIncident(owner, id, 'Published.')
    expect(await snapshot(id)).toMatchObject({ singleEditorReview: true, approvedReviewId: rev.id, publishedBy: owner.id, autoPublished: false })
    // Read as the public role.
    const pub = (await getIncident(id))!
    expect(pub).toMatchObject({ singleEditorReview: true, autoPublished: false })
    expect(pub.changeLog.map((c) => c.note)).toEqual(['Published.'])

    const logged = await audits(id)
    expect(logged.find((a) => a.action === 'incident.review.approved')?.details).toEqual({
      review_id: rev.id,
      revision: rev.revision,
      single_editor_review: true,
      note: 'One-editor mode: the only editor reviewed this alone, with no second person behind the review.',
    })
    expect(logged.find((a) => a.action === 'incident.published')?.details).toMatchObject({ review_id: rev.id, single_editor_review: true })

    // Every download carries it.
    const rows = await recordsForDownload({ ...EMPTY_FILTERS, city: CITY }, { sort: 'newest', fields: exportFields(null) })
    expect(rows.find((r) => r.id === id)?.single_editor_review).toBe(true)
    const nightly = await exportRows(null)
    expect(nightly.find((r) => r.id === id)?.single_editor_review).toBe(true)
    // Columns are added to the end; the official finding came after it (DECISIONS.md, item 97), then combined_ids (item 99).
    expect(rowsToCsv(nightly).split('\r\n')[0]!.split(',').slice(-4)).toEqual(['single_editor_review', 'official_finding', 'official_finding_date', 'combined_ids'])
  })

  it('lets them approve a revision they edited, but a contributor’s record they only reviewed is ordinary two-person review', async () => {
    const theirs = await submittedBy(contributor)
    await wf.reviewIncident(owner, theirs, 'approved', CHECKLIST_ALL, '')
    expect((await latestReview(theirs))?.singleEditorReview).toBe(false)
    await wf.publishIncident(owner, theirs, 'Published.')
    expect((await snapshot(theirs))?.singleEditorReview).toBe(false)
    expect((await getIncident(theirs))?.singleEditorReview).toBe(false)
    expect((await audits(theirs)).find((a) => a.action === 'incident.review.approved')?.details).not.toHaveProperty('single_editor_review')

    const edited = await submittedBy(contributor)
    const { draft } = (await wf.loadDraft(edited))!
    await wf.saveIncident(owner, { ...draft, title: `${draft.title} (checked)` }, 'checked the sources')
    await wf.submitForReview(owner, edited)
    await wf.reviewIncident(owner, edited, 'approved', CHECKLIST_ALL, '')
    expect((await latestReview(edited))?.singleEditorReview).toBe(true)
  })

  it('lets them return their own record with comments, logged the same way', async () => {
    const id = await submittedBy(owner)
    await wf.reviewIncident(owner, id, 'returned', CHECKLIST_ALL, 'The date needs a second source.')
    expect((await latestReview(id))?.singleEditorReview).toBe(true)
    const [row] = await adminDb().select({ status: incidents.workflowStatus }).from(incidents).where(eq(incidents.id, id))
    expect(row?.status).toBe('returned')
    expect((await audits(id)).find((a) => a.action === 'incident.review.returned')?.details).toMatchObject({ single_editor_review: true })
  })

  it('sets the mark itself, whatever the app sends', async () => {
    const own = await submittedBy(owner)
    await withActor(owner.id, 'x', (tx) =>
      tx.insert(reviews).values({ incidentId: own, revision: 0, reviewerId: owner.id, decision: 'approved', ...CHECKLIST_ALL, singleEditorReview: false }),
    )
    expect((await latestReview(own))?.singleEditorReview).toBe(true)
    const theirs = await submittedBy(contributor)
    await withActor(owner.id, 'x', (tx) =>
      tx.insert(reviews).values({ incidentId: theirs, revision: 0, reviewerId: owner.id, decision: 'approved', ...CHECKLIST_ALL, singleEditorReview: true }),
    )
    expect((await latestReview(theirs))?.singleEditorReview).toBe(false)
  })

  it('lets them confirm a record the news scan published, after editing it; the news scan’s own path is unchanged', async () => {
    // Publishing without review is still the news scan's alone, for its own drafts only.
    expect(await rejectionCode(autopublish(owner.id, await newsScanDraft()))).toBe('autopublish_requires_news_scan')
    const id = await newsScanDraft()
    await autopublish(NEWS_SCAN_ACTOR_ID, id)
    expect(await snapshot(id)).toMatchObject({ autoPublished: true, singleEditorReview: false, approvedReviewId: null })

    const { draft } = (await wf.loadDraft(id))!
    await wf.saveIncident(owner, { ...draft, lat: 42.31, lng: -83.21 }, 'checked against the article; placed on the map')
    await wf.submitForReview(owner, id)
    await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(owner, id, 'Reviewed by an editor; map position added.')
    expect(await snapshot(id)).toMatchObject({ autoPublished: false, singleEditorReview: true, publishedBy: owner.id })
    const pub = (await getIncident(id))!
    expect(pub).toMatchObject({ autoPublished: false, singleEditorReview: true })
    expect(pub.changeLog).toHaveLength(2)
  })

  it('also marks an approval of a news-scan record no other person edited: no second person is behind it either', async () => {
    const id = await newsRecordResubmittedUnedited(owner)
    await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
    expect((await latestReview(id))?.singleEditorReview).toBe(true)
    await wf.publishIncident(owner, id, 'Checked against the article.')
    expect(await snapshot(id)).toMatchObject({ autoPublished: false, singleEditorReview: true })
    expect((await getIncident(id))?.singleEditorReview).toBe(true)
  })

  it('puts single_editor_review after auto_published in the public view, then the official finding and combined_ids, last', async () => {
    const res = await asPublic((c) =>
      c.query<{ column_name: string }>(
        `select column_name from information_schema.columns where table_schema = 'record_public' and table_name = 'incidents' order by ordinal_position`,
      ),
    )
    expect(res.rows.map((r) => r.column_name).slice(-5)).toEqual(['auto_published', 'single_editor_review', 'official_finding', 'official_finding_date', 'combined_ids'])
  })
})

describe('with two editors: the two-person rule, unchanged', () => {
  let second: SessionUser
  /** Approved by the owner alone while they were the only editor, not yet published. */
  let approvedAlone: string
  /** Published by the owner alone while they were the only editor. */
  let publishedAlone: string

  /** A news-scan record the owner approved unedited while they were the only editor. */
  let newsApprovedAlone: string

  beforeAll(async () => {
    newsApprovedAlone = await newsRecordResubmittedUnedited(owner)
    await wf.reviewIncident(owner, newsApprovedAlone, 'approved', CHECKLIST_ALL, '')
    approvedAlone = await submittedBy(owner)
    await wf.reviewIncident(owner, approvedAlone, 'approved', CHECKLIST_ALL, '')
    publishedAlone = await submittedBy(owner)
    await wf.reviewIncident(owner, publishedAlone, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(owner, publishedAlone, 'Published.')
    // A second account that can review (an editor, who cannot publish) is enough to end one-editor mode.
    second = await makeUser('editor', 'second')
  })

  it('ends one-editor mode as soon as the second account exists', async () => {
    expect(await soleEditor()).toBeNull()
    expect(await wf.soleEditorId()).toBeNull()
  })

  it('refuses the author’s approval, and an editor of the revision’s, as before', async () => {
    const id = await submittedBy(owner)
    expect((await wf.reviewQueue(owner)).find((r) => r.id === id)).toMatchObject({ canReview: false, ownWork: false, whyNot: 'You wrote it' })
    expect(await rejectionCode(wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, ''))).toBe('reviewer_is_author')
    expect(await rejectionCode(wf.reviewIncident(owner, id, 'returned', CHECKLIST_ALL, 'Note to self.'))).toBe('reviewer_is_author')

    const theirs = await submittedBy(contributor)
    const { draft } = (await wf.loadDraft(theirs))!
    await wf.saveIncident(owner, { ...draft, title: `${draft.title} (edited)` }, 'owner edit')
    await wf.submitForReview(owner, theirs)
    expect(await rejectionCode(wf.reviewIncident(owner, theirs, 'approved', CHECKLIST_ALL, ''))).toBe('reviewer_edited_revision')
  })

  it('takes the second editor’s approval, with single_editor_review false everywhere', async () => {
    const id = await submittedBy(owner)
    await wf.reviewIncident(second, id, 'approved', CHECKLIST_ALL, '')
    const rev = (await latestReview(id))!
    expect(rev).toMatchObject({ reviewerId: second.id, singleEditorReview: false })
    await wf.publishIncident(owner, id, 'Published.')
    expect(await snapshot(id)).toMatchObject({ singleEditorReview: false, approvedReviewId: rev.id })
    expect((await getIncident(id))?.singleEditorReview).toBe(false)
    expect((await audits(id)).find((a) => a.action === 'incident.review.approved')?.details).toEqual({ review_id: rev.id, revision: rev.revision })
    const rows = await recordsForDownload({ ...EMPTY_FILTERS, city: CITY }, { sort: 'newest', fields: exportFields(['id', 'single_editor_review']) })
    expect(rows.find((r) => r.id === id)).toEqual({ id, single_editor_review: false })
  })

  it('will not publish an approval its author gave while they were the only editor; a second editor’s approval replaces it', async () => {
    expect(await rejectionCode(wf.publishIncident(owner, approvedAlone, 'Published.'))).toBe('publish_requires_second_editor_approval')
    // Not even the schema owner, writing the snapshot directly, gets past the trigger: with the review's mark, or without it.
    const rev = (await latestReview(approvedAlone))!
    expect(rev.singleEditorReview).toBe(true)
    expect(await writeSnapshotAsOwner(approvedAlone, rev.id, owner.id, true)).toBe('publish_requires_second_editor_approval: reviewer is the author')
    expect(await writeSnapshotAsOwner(approvedAlone, rev.id, owner.id, false)).toMatch(/^publish_requires_second_editor_approval: single_editor_review must match/)

    await wf.withdrawFromReview(owner, approvedAlone)
    await wf.submitForReview(owner, approvedAlone)
    await wf.reviewIncident(second, approvedAlone, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(owner, approvedAlone, 'Published.')
    expect(await snapshot(approvedAlone)).toMatchObject({ singleEditorReview: false })
  })

  it('lets an approval of an unedited news-scan record given alone lapse too; the path itself is unchanged and unmarked', async () => {
    expect((await latestReview(newsApprovedAlone))?.singleEditorReview).toBe(true)
    expect(await rejectionCode(wf.publishIncident(owner, newsApprovedAlone, 'Checked.'))).toBe('publish_requires_second_editor_approval')
    const rev = (await latestReview(newsApprovedAlone))!
    expect(await writeSnapshotAsOwner(newsApprovedAlone, rev.id, owner.id, true)).toBe(
      'publish_requires_second_editor_approval: approved by one editor alone while they were the only editor',
    )
    // With two editors the two-person rule allows this approval as before (the news scan, not the reviewer, wrote it), and nothing marks it.
    const id = await newsRecordResubmittedUnedited(owner)
    await wf.reviewIncident(owner, id, 'approved', CHECKLIST_ALL, '')
    expect((await latestReview(id))?.singleEditorReview).toBe(false)
    await wf.publishIncident(owner, id, 'Checked against the article.')
    expect((await getIncident(id))?.singleEditorReview).toBe(false)
  })

  it('cannot mark a two-person review as one editor’s, even writing the snapshot as the schema owner', async () => {
    const id = await submittedBy(owner)
    await wf.reviewIncident(second, id, 'approved', CHECKLIST_ALL, '')
    const rev = (await latestReview(id))!
    expect(await writeSnapshotAsOwner(id, rev.id, owner.id, true)).toMatch(/^publish_requires_second_editor_approval: single_editor_review must match/)
  })

  it('keeps the records one editor published as they were, and their archived links still arrive', async () => {
    expect((await getIncident(publishedAlone))?.singleEditorReview).toBe(true)
    const archived = `https://web.archive.org/web/20261222000000/https://example.org/${randomUUID()}`
    await adminDb().update(sources).set({ archivedUrl: archived, archiveStatus: 'archived', archivedAt: new Date() }).where(eq(sources.incidentId, publishedAlone))
    await adminDb().execute(sql`select record.refresh_archived_urls(${publishedAlone})`)
    const pub = (await getIncident(publishedAlone))!
    expect(pub.sources[0]?.archived_url).toBe(archived)
    expect(pub.singleEditorReview).toBe(true)
  })

  it('replaces the mark once a later revision is approved by the second editor and published', async () => {
    const { draft } = (await wf.loadDraft(publishedAlone))!
    await wf.saveIncident(owner, { ...draft, title: `${draft.title} (second look)` }, 'second look')
    await wf.submitForReview(owner, publishedAlone)
    await wf.reviewIncident(second, publishedAlone, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(owner, publishedAlone, 'Reviewed by a second editor.')
    expect((await getIncident(publishedAlone))?.singleEditorReview).toBe(false)
  })

  it('needs no switch: one-editor mode returns when the second account goes, and never for an editor who cannot publish', async () => {
    await adminDb().update(users).set({ active: false }).where(eq(users.id, second.id))
    expect(await soleEditor()).toBe(owner.id)
    // With the owner gone too and only the second editor left, nobody may review their own work: an editor cannot publish.
    await adminDb().update(users).set({ active: true }).where(eq(users.id, second.id))
    await adminDb().update(users).set({ active: false }).where(eq(users.id, owner.id))
    try {
      expect(await soleEditor()).toBeNull()
      const { id } = await wf.saveIncident(second, completeDraft({ city: CITY }), 'x')
      await wf.submitForReview(second, id)
      expect(await rejectionCode(wf.reviewIncident(second, id, 'approved', CHECKLIST_ALL, ''))).toBe('reviewer_is_author')
    } finally {
      await adminDb().update(users).set({ active: true }).where(eq(users.id, owner.id))
    }
  })
})
