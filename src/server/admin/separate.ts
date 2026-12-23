/**
 * Records combined by mistake, separated again (DECISIONS.md, item 101).
 *
 * Combining saved the kept record as a new revision with the other's facts and
 * sources, published it, and retired the other (record.combine_incidents()).
 * Separating undoes that. The kept record is saved again as it was before the
 * first of the combinations being undone, from the change log, and published
 * with a public note. Then each record combined into it by mistake points at
 * nothing again (record.separate_incidents()) and is published again as it
 * was, under the ordinary review and publishing rules.
 *
 * Only combinations that were the kept record's last changes are undone this
 * way: every change to its content since the first of them must be one of the
 * combinations being undone (or an earlier run of this step). Otherwise the
 * record is edited by hand. A run that stopped can be run again: what is done
 * is not done twice.
 */
import 'server-only'
import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm'
import { adminDb, withActor } from '@/db/admin'
import { auditLog, changeLog, incidents, publishedIncidents } from '@/db/schema'
import type { LegalEventType, SourceType, StatementType } from '@/db/enums'
import { formatDate, todayIso } from '@/lib/format'
import type { IncidentDraftInput } from '@/lib/validation'
import { loadDraft, saveIncident, soleEditorId, WorkflowError } from './incidents'
import { carryThrough } from './leads'
import { can } from './permissions'
import type { SessionUser } from './session'

/** Columns of the record's row that are bookkeeping, not content the draft holds (the slug follows the title). */
const NOT_CONTENT = new Set([
  'record',
  'slug',
  'workflow_status',
  'exclusion_reason',
  'submitted_at',
  'published_at',
  'first_published_at',
  'next_review_due',
  'lead_id',
  'updated_at',
  'revision',
  'revision_txid',
  'map_lat',
  'map_lng',
  'geom',
  'created_at',
  'created_by',
  'combined_into',
  'is_demo',
])

/** The reason a run of this step gives its save, so a later run knows the revision for one. */
export const SEPARATE_REASON = 'Separated from'

export type ChangeRow = { revision: number; field: string; oldValue: unknown; newValue: unknown; reason: string }
type Row = Record<string, unknown>

const camel = (s: string) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
const text = (v: unknown) => (v === null || v === undefined ? null : String(v))

const sourceFrom = (r: Row): IncidentDraftInput['sources'][number] => ({
  id: String(r.id),
  url: String(r.url),
  outlet: String(r.outlet),
  title: String(r.title),
  author: text(r.author),
  publishedDate: text(r.published_date),
  accessedDate: String(r.accessed_date),
  sourceType: r.source_type as SourceType,
  claimAttribution: text(r.claim_attribution),
})

const eventFrom = (r: Row): IncidentDraftInput['legalEvents'][number] => ({
  id: String(r.id),
  date: String(r.date),
  eventType: r.event_type as LegalEventType,
  description: String(r.description ?? ''),
  sourceId: String(r.source_id),
  caseId: text(r.case_id),
  agency: text(r.agency),
})

const statementFrom = (r: Row): IncidentDraftInput['statements'][number] => ({
  id: String(r.id),
  speaker: String(r.speaker),
  speakerRole: text(r.speaker_role),
  organization: text(r.organization),
  statementType: r.statement_type as StatementType,
  date: text(r.date),
  quote: text(r.quote),
  paraphrase: text(r.paraphrase),
  sourceId: String(r.source_id),
})

/**
 * The record as it was before these changes: each change in the change log,
 * from the latest back, undone on the draft. A field or row added is taken out,
 * one changed or deleted is put back as it was. Bookkeeping is left alone.
 */
export function revertChanges(current: IncidentDraftInput, changes: readonly ChangeRow[]): { draft: IncidentDraftInput; problems: string[] } {
  const draft = structuredClone(current)
  const fields = draft as unknown as Record<string, unknown>
  const problems: string[] = []
  const position = new Map(draft.sources.map((s, i) => [s.id, i + 1]))
  for (const c of [...changes].reverse()) {
    if (NOT_CONTENT.has(c.field)) continue
    const before = (c.oldValue ?? null) as Row | null
    const after = (c.newValue ?? null) as Row | null
    if (c.field === 'incident_cases') {
      const caseId = text((after ?? before)?.case_id)
      if (!caseId) continue
      draft.caseIds = draft.caseIds.filter((x) => x !== caseId)
      if (before) draft.caseIds.push(caseId)
      continue
    }
    if (c.field === 'sources' || c.field === 'legal_events' || c.field === 'statements') {
      const id = text((after ?? before)?.id)
      if (!id) continue
      const put = <T extends { id: string }>(list: T[], item: T | null) => {
        const at = list.findIndex((x) => x.id === id)
        if (!item) {
          if (at >= 0) list.splice(at, 1)
        } else if (at >= 0) list[at] = item
        else list.push(item)
      }
      if (c.field === 'sources') {
        put(draft.sources, before ? sourceFrom(before) : null)
        if (before) position.set(id, Number(before.position))
        else position.delete(id)
      } else if (c.field === 'legal_events') put(draft.legalEvents, before ? eventFrom(before) : null)
      else put(draft.statements, before ? statementFrom(before) : null)
      continue
    }
    const key = camel(c.field)
    if (!(key in fields)) {
      problems.push(`The change log names ${c.field}, which this step cannot put back.`)
      continue
    }
    fields[key] = c.oldValue
  }
  draft.sources.sort((a, b) => (position.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (position.get(b.id) ?? Number.MAX_SAFE_INTEGER))
  draft.legalEvents.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  return { draft, problems }
}

const list = (ids: readonly string[]) => (ids.length < 2 ? (ids[0] ?? '') : `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}`)

/** The kept record's public note: what was taken out, and why. */
export const keptSeparatedNote = (ids: readonly string[]) =>
  ids.length > 1
    ? `${list(ids)} were combined into this record by mistake. They describe other incidents and are separate records again; this record is again as it was before.`
    : `${list(ids)} was combined into this record by mistake. It describes another incident and is a separate record again; this record is again as it was before.`

/** The separated record's public note. */
export const separatedNote = (keepId: string) => `Published again: this record was combined into ${keepId} by mistake, and ${keepId} describes a different incident.`

/** `restored`: this run saved the kept record as it was (false when an earlier run had). */
export type SeparateResult = { keep: string; separated: string[]; keptRevision: number; restored: boolean }

/**
 * Separates records combined into `keepId` by mistake: the kept record goes
 * back to what it was before the first of these combinations, published with
 * a note, and each of them is published again as it was. `via` is added to
 * the reasons and notes the change log and audit log keep, to say how it was
 * done. For now this needs one-editor mode: both records are published at once.
 */
export async function separateRecords(user: SessionUser, keepId: string, retireIds: readonly string[], opts: { via?: string } = {}): Promise<SeparateResult> {
  if (!can.publish(user.role)) throw new WorkflowError('Only senior editors can separate combined records.')
  if ((await soleEditorId()) !== user.id) throw new WorkflowError('Separating publishes both records at once, so for now it needs one-editor mode.')
  const ids = [...new Set(retireIds.map((s) => s.trim()).filter(Boolean))]
  if (!ids.length) throw new WorkflowError('Choose the records to separate.')
  if (ids.includes(keepId)) throw new WorkflowError('A record cannot be separated from itself.')
  const via = opts.via?.trim() ? `; ${opts.via.trim()}` : ''
  const db = adminDb()

  const [keep] = await db.select().from(incidents).where(eq(incidents.id, keepId))
  if (!keep) throw new WorkflowError(`${keepId} was not found.`)
  if (keep.combinedInto) throw new WorkflowError(`${keepId} was combined into ${keep.combinedInto}.`)
  const [live] = await db.select({ revision: publishedIncidents.revision }).from(publishedIncidents).where(eq(publishedIncidents.id, keepId))
  if (!live) throw new WorkflowError(`${keepId} is not published.`)

  // Each record must be combined into the kept one, or separated from it by an earlier run of this step.
  const retired = await db.select({ id: incidents.id, combinedInto: incidents.combinedInto }).from(incidents).where(inArray(incidents.id, ids))
  const audits = await db
    .select({ entityId: auditLog.entityId, action: auditLog.action, details: auditLog.details })
    .from(auditLog)
    .where(
      and(
        inArray(auditLog.action, ['incident.combined', 'incident.separated']),
        eq(auditLog.entityType, 'incident'),
        sql`(${auditLog.details} ->> 'into' = ${keepId} OR ${auditLog.details} ->> 'from' = ${keepId})`,
      ),
    )
    .orderBy(asc(auditLog.id))
  const combinedRevision = new Map<string, number>()
  const separatedBefore = new Set<string>()
  for (const a of audits) {
    const d = (a.details ?? {}) as { into?: string; from?: string; kept_revision?: number }
    if (a.action === 'incident.combined' && d.into === keepId && typeof d.kept_revision === 'number') combinedRevision.set(a.entityId!, d.kept_revision)
    if (a.action === 'incident.separated' && d.from === keepId) separatedBefore.add(a.entityId!)
  }
  for (const id of ids) {
    const r = retired.find((x) => x.id === id)
    if (!r) throw new WorkflowError(`${id} was not found.`)
    if (r.combinedInto !== keepId && !(r.combinedInto === null && separatedBefore.has(id))) throw new WorkflowError(`${id} is not combined into ${keepId}.`)
    if (!combinedRevision.has(id)) throw new WorkflowError(`The combination of ${id} into ${keepId} is not in the audit log.`)
  }

  // The kept record's content changes since the first of these combinations, by revision.
  const first = Math.min(...ids.map((id) => combinedRevision.get(id)!))
  const rows = await db
    .select({ revision: changeLog.revision, field: changeLog.field, oldValue: changeLog.oldValue, newValue: changeLog.newValue, reason: changeLog.reason })
    .from(changeLog)
    .where(and(eq(changeLog.incidentId, keepId), gte(changeLog.revision, first)))
    .orderBy(asc(changeLog.id))
  const content = rows.filter((c) => !NOT_CONTENT.has(c.field))
  const byRevision = new Map<number, ChangeRow[]>()
  for (const c of content) byRevision.set(c.revision, [...(byRevision.get(c.revision) ?? []), c])
  const ours = (rev: number) => byRevision.get(rev)!.every((c) => c.reason.startsWith(SEPARATE_REASON))
  const lastRevision = Math.max(0, ...byRevision.keys())
  // A run that saved the kept record and stopped before publishing it, or one that finished: its save is the last change.
  const restoredBefore = lastRevision > 0 && ours(lastRevision)
  const undone = new Set(ids.map((id) => combinedRevision.get(id)!))

  // 1. The kept record, as it was before the first combination, published with its note.
  let keptRevision = keep.revision
  if (!restoredBefore) {
    if (keep.revision !== live.revision) throw new WorkflowError(`${keepId} has changes that are not published yet. Publish them or put them back first.`)
    const other = [...byRevision.keys()].filter((rev) => !undone.has(rev))
    if (other.length) {
      const later = [...combinedRevision.entries()].filter(([id, rev]) => other.includes(rev) && !ids.includes(id)).map(([id]) => id)
      throw new WorkflowError(
        later.length
          ? `Separate ${list(later)} as well: ${later.length > 1 ? 'they were' : 'it was'} combined into ${keepId} after ${list(ids)}.`
          : `${keepId} was changed after ${list(ids)} ${ids.length > 1 ? 'were' : 'was'} combined into it (revision ${other.join(', ')}). Edit it by hand instead.`,
      )
    }
    const loaded = (await loadDraft(keepId))!
    const { draft, problems } = revertChanges(loaded.draft, content)
    if (problems.length) throw new WorkflowError(problems.join(' '))
    draft.editorNotes = `${draft.editorNotes.trim()}\n\nSeparated from ${list(ids)} on ${formatDate(todayIso())}: ${
      ids.length > 1 ? 'they were combined into this record by mistake and describe other incidents' : 'it was combined into this record by mistake and describes another incident'
    }${via}.`.trim()
    const saved = await saveIncident(user, draft, `${SEPARATE_REASON} ${list(ids)}, combined into this record by mistake: saved again as it was at revision ${first - 1}${via}`)
    keptRevision = saved.revision
  }
  const [now] = await db.select({ revision: publishedIncidents.revision }).from(publishedIncidents).where(eq(publishedIncidents.id, keepId))
  if (now!.revision !== keptRevision) {
    const out = await carryThrough(user, keepId, keptSeparatedNote(ids), `${SEPARATE_REASON} ${list(ids)}, combined by mistake${via}.`)
    if (out.result !== 'published') throw new WorkflowError(`${keepId} was saved as it was, but publishing it stopped${'step' in out ? ` at ${out.step}` : ''}. Run this again to carry on.`)
  }

  // 2. Each record combined into it by mistake: pointed at nothing again and published again as it was.
  for (const id of ids) {
    const [r] = await db.select({ combinedInto: incidents.combinedInto, workflowStatus: incidents.workflowStatus }).from(incidents).where(eq(incidents.id, id))
    if (r!.combinedInto === keepId) {
      await withActor(user.id, `${SEPARATE_REASON} ${keepId}${via}`, (tx) =>
        tx.execute(sql`select record.separate_incidents(${keepId}, ${id}, ${`Combined into ${keepId} by mistake: ${keepId} describes a different incident${via}.`})`),
      )
    }
    const [isLive] = await db.select({ id: publishedIncidents.id }).from(publishedIncidents).where(eq(publishedIncidents.id, id))
    if (isLive) continue
    const out = await carryThrough(user, id, separatedNote(keepId), `Published again: combined into ${keepId} by mistake${via}.`)
    if (out.result !== 'published') throw new WorkflowError(`${id} is separated from ${keepId}, but publishing it again stopped${'step' in out ? ` at ${out.step}` : ''}. Run this again to carry on.`)
  }
  return { keep: keepId, separated: ids, keptRevision, restored: !restoredBefore }
}
