/**
 * Combining two published records of one incident (DECISIONS.md, item 99),
 * in the read-and-vote style of the leads inbox: the page shows the two
 * records and the combined one, and the senior editor approves it in one
 * click, or says they are not the same incident.
 *
 * Approve saves the kept record's next revision (./combine-proposal.ts),
 * carries it through review and publication as far as the rules allow (with
 * one editor, all the way, the vote standing for the review), then retires
 * the other record through record.combine_incidents(), which the database
 * allows only to a senior editor and only once the kept record's live
 * version cites every source of the retired one. Each step is in the audit
 * log. A run that stops halfway is finished by the next: the page reads where
 * the pair stands (combinationState) and Approve does only what is left.
 */
import 'server-only'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { adminDb, withActor } from '@/db/admin'
import { INCIDENT_TYPE_META, LEGAL_STATUS_META, OFFICIAL_FINDING_META, REVIEW_CHECKLIST, SOURCE_TYPE_META, TARGET_TYPE_META, type WorkflowStatus } from '@/db/enums'
import { duplicateDismissals, incidents, publishedIncidents, sources, type Incident, type PublicSource } from '@/db/schema'
import { formatDate, formatPlace, todayIso } from '@/lib/format'
import { agencyNames, officialFinding, type TimelineEvent } from '@/lib/official-finding'
import { stateByFips } from '@/lib/states'
import { splitSentences, stripMarkers } from '@/lib/summary'
import type { IncidentDraftInput } from '@/lib/validation'
import { DEFAULT_SCAN_MODEL, rewriteCombined, type CallLimits, type CombineInput, type CombineRecordText } from '@/server/jobs/news/assess'
import { scanClientFromEnv } from '@/server/jobs/news/scan'
import { revalidateRecord } from '../shared/revalidate'
import { audit } from './audit'
import {
  checkCombinedText,
  comparisonRows,
  defaultKeep,
  fallbackSummary,
  knownTexts,
  mergeRecords,
  missingSources,
  namedPeople,
  renderSentences,
  sourceKey,
  withText,
  type FieldRow,
  type Merged,
} from './combine-proposal'
import { dbErrorCode } from './errors'
import { WorkflowError, loadDraft, publishIncident, reviewIncident, soleEditorId, submitForReview, saveIncident, type Checklist } from './incidents'
import { draftContent, fingerprint } from './lead-proposal'
import { can } from './permissions'
import type { SessionUser } from './session'

/** The marker the combined revision's editor notes carry, which tells a combination in progress from other edits. */
export const combinedFromNote = (retireId: string) => `Combined from ${retireId}`
/** The public note of the kept record's update. */
export const keptNote = (retireId: string) => `Combined with ${retireId}, which described the same incident.`
/** The public note of the retired record's unpublication. */
export const retiredNote = (keepId: string) => `Combined into ${keepId}, which describes the same incident.`

const CONFIRMED_BY_VOTE = Object.fromEntries(REVIEW_CHECKLIST.map((c) => [c.key, true])) as Checklist
const VOTE_COMMENT =
  'Approved on the combine page: the editor read the two records and the combined record built from both, and voted to approve it, confirming each checklist item.'

// ---------------------------------------------------------------------------
// The two records
// ---------------------------------------------------------------------------

type Live = {
  revision: number
  slug: string
  title: string
  sources: PublicSource[]
  isDemo: boolean
  stateFips: string
  publishedAt: Date
}

export type CombineSideView = {
  id: string
  incident: Incident
  /** The working copy. */
  draft: IncidentDraftInput
  /** The live version, if published. */
  live: Live | null
  /** The working copy has changes the public does not see yet. */
  unpublishedChanges: boolean
}

async function loadSide(id: string): Promise<CombineSideView | null> {
  const loaded = await loadDraft(id)
  if (!loaded) return null
  const [live] = await adminDb()
    .select({
      revision: publishedIncidents.revision,
      slug: publishedIncidents.slug,
      title: publishedIncidents.title,
      sources: publishedIncidents.sources,
      isDemo: publishedIncidents.isDemo,
      stateFips: publishedIncidents.stateFips,
      publishedAt: publishedIncidents.publishedAt,
    })
    .from(publishedIncidents)
    .where(eq(publishedIncidents.id, id))
  return {
    id,
    incident: loaded.incident,
    draft: loaded.draft,
    live: live ?? null,
    unpublishedChanges: !!live && loaded.incident.revision > live.revision,
  }
}

// ---------------------------------------------------------------------------
// Where a pair stands
// ---------------------------------------------------------------------------

export type CombineState =
  /** Nothing done yet: Approve saves the combined record, publishes it and retires the other. */
  | { kind: 'proposal' }
  /** The combined record is saved as the kept record's working copy but not published yet: Approve continues from there. */
  | { kind: 'in_progress'; status: WorkflowStatus }
  /** The combined record is published, and its live version cites every source of the other: Approve only retires the other. */
  | { kind: 'ready' }
  | { kind: 'combined' }
  | { kind: 'unavailable'; why: string }

export function combinationState(keep: CombineSideView, retire: CombineSideView): CombineState {
  if (retire.incident.combinedInto === keep.id) return { kind: 'combined' }
  if (retire.incident.combinedInto)
    return {
      kind: 'unavailable',
      why: `${retire.id} was combined into ${retire.incident.combinedInto}.`,
    }
  if (keep.incident.combinedInto)
    return {
      kind: 'unavailable',
      why: `${keep.id} was combined into ${keep.incident.combinedInto}.`,
    }
  const off = [keep, retire].filter((s) => !s.live).map((s) => s.id)
  if (off.length)
    return {
      kind: 'unavailable',
      why: `${off.join(' and ')} ${off.length > 1 ? 'are' : 'is'} not published. Only two published records can be combined.`,
    }
  if (keep.incident.isDemo !== retire.incident.isDemo)
    return {
      kind: 'unavailable',
      why: 'One is a demonstration record and the other is not.',
    }
  // One incident happens in one place (DECISIONS.md, item 101): the database refuses the rest too.
  if (keep.live!.stateFips !== retire.live!.stateFips || keep.draft.stateFips !== retire.draft.stateFips)
    return {
      kind: 'unavailable',
      why: `${keep.id} and ${retire.id} are in different states, so they describe different incidents and stay separate records.`,
    }
  // Only a combination this page started counts as one under way: a record that happens to cite the other's sources still gets the other's facts.
  const marked = keep.draft.editorNotes.includes(combinedFromNote(retire.id))
  if (marked && !missingSources(keep.live!.sources, retire.live!.sources).length) return { kind: 'ready' }
  if (marked && keep.incident.workflowStatus !== 'published' && !missingSources(keep.draft.sources, retire.live!.sources).length) {
    return { kind: 'in_progress', status: keep.incident.workflowStatus }
  }
  return { kind: 'proposal' }
}

// ---------------------------------------------------------------------------
// The combined record's text
// ---------------------------------------------------------------------------

export type CombinedTextChoice = {
  title: string
  summary: string
  /** Who wrote it: the model, or both records' own sentences put together (the fallback). */
  by: 'claude' | 'fallback'
  model?: string
  /** Why the fallback was used. */
  reason?: string
}

const placeOf = (d: IncidentDraftInput) => formatPlace(d.city, stateByFips(d.stateFips)?.code) || (stateByFips(d.stateFips)?.name ?? '')

function sentenceSources(summary: string, renumber?: ReadonlyMap<number, number>) {
  return splitSentences(summary).map((s) => ({
    text: stripMarkers(s),
    sources: [...s.matchAll(/\[(\d{1,3})\]/g)].map((m) => (renumber ? renumber.get(Number(m[1])) : Number(m[1]))).filter((n): n is number => !!n),
  }))
}

function recordText(id: string, d: IncidentDraftInput, renumber?: ReadonlyMap<number, number>): CombineRecordText {
  return {
    id,
    title: d.title,
    sentences: sentenceSources(d.summary, renumber),
    date: formatDate(d.dateStart, d.datePrecision),
    place: placeOf(d),
    types: d.incidentTypes.map((t) => INCIDENT_TYPE_META[t].label),
    target: TARGET_TYPE_META[d.targetType].label,
    legalStatus: d.legalStatus ? LEGAL_STATUS_META[d.legalStatus].label : 'not set',
  }
}

/** A draft's legal steps, as the official-finding rules read them. */
const timelineOf = (d: IncidentDraftInput): TimelineEvent[] => {
  const n = new Map(d.sources.map((s, i) => [s.id, i + 1]))
  return d.legalEvents.map((e) => ({ date: e.date, event_type: e.eventType, agency: e.agency, source_n: n.get(e.sourceId) ?? null }))
}

/** The official bias finding in words, with its date, agency and source: "Under review (Dec 21, 2026, Riverside County Sheriff’s Office) [2]". */
function findingText(d: IncidentDraftInput): string {
  const f = officialFinding(timelineOf(d), d)
  const when = [f.date ? formatDate(f.date) : '', f.agency ?? ''].filter(Boolean).join(', ')
  return `${OFFICIAL_FINDING_META[f.finding].description}${when ? ` (${when})` : ''}${f.sourceN ? ` [${f.sourceN}]` : ''}`
}

export function combineInput(keep: CombineSideView, retire: CombineSideView, m: Merged): CombineInput {
  const d = m.draft
  return {
    kept: recordText(keep.id, keep.draft),
    retired: recordText(retire.id, retire.draft, m.renumber),
    facts: [
      `Date: ${formatDate(d.dateStart, d.datePrecision)}`,
      `Place: ${placeOf(d)}`,
      `Type: ${d.incidentTypes.map((t) => INCIDENT_TYPE_META[t].label).join(', ')}`,
      `Target: ${TARGET_TYPE_META[d.targetType].label}`,
      `Legal status: ${d.legalStatus ? LEGAL_STATUS_META[d.legalStatus].label : 'not set'}`,
      `Official bias finding: ${findingText(d)}`,
      `Investigating agencies: ${agencyNames(d.agenciesInvolved, timelineOf(d)).join(', ') || 'none named'}`,
    ],
    sources: d.sources.map((s, i) => `[${i + 1}] ${s.outlet} (${SOURCE_TYPE_META[s.sourceType].label.toLowerCase()})`),
  }
}

/** The text when the model is not used: the kept record's title, and both records' sentences. */
export function fallbackText(keep: CombineSideView, retire: CombineSideView, m: Merged, reason: string): CombinedTextChoice {
  return {
    title: keep.draft.title,
    summary: fallbackSummary(keep.draft.summary, retire.draft.summary, m.renumber),
    by: 'fallback',
    reason,
  }
}

const textCheck = (keep: CombineSideView, retire: CombineSideView, m: Merged) => ({
  sourceCount: m.draft.sources.length,
  status: m.draft.legalStatus,
  known: knownTexts(keep.draft, retire.draft),
  names: namedPeople(keep.draft, retire.draft),
})

const REWRITE_LIMITS: CallLimits = { timeoutMs: 30_000, maxRetries: 1 }

/**
 * The title and summary, written by the model through the news scan's client
 * (the same model and the same rules for public text), and checked as the
 * news scan's public text is. If the model is not set up, fails, or writes
 * anything that does not pass, both records' own sentences are used instead.
 */
export async function chooseCombinedText(keep: CombineSideView, retire: CombineSideView, m: Merged): Promise<CombinedTextChoice> {
  const client = scanClientFromEnv(process.env, 'combine')
  if (!client) return fallbackText(keep, retire, m, 'Claude is not set up on this server, so the summary puts the two records’ own sentences together.')
  const model = process.env.NEWS_SCAN_MODEL ?? DEFAULT_SCAN_MODEL
  const res = await rewriteCombined(client, model, combineInput(keep, retire, m), REWRITE_LIMITS)
  if (!res.ok)
    return fallbackText(keep, retire, m, `Claude could not write it (${res.error.slice(0, 160)}), so the summary puts the two records’ own sentences together.`)
  const text = {
    title: res.text.title.replace(/\s+/g, ' ').trim(),
    summary: renderSentences(res.text.sentences),
  }
  const problems = checkCombinedText(text, textCheck(keep, retire, m))
  if (problems.length)
    return fallbackText(
      keep,
      retire,
      m,
      `Claude’s text did not pass the checks (${problems.join('; ')}), so the summary puts the two records’ own sentences together.`,
    )
  return { ...text, by: 'claude', model: res.model }
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

export type PairMatch = {
  sameState: boolean
  days: number
  sameCity: boolean
  cityMissing: string | null
  textScore: number
}

export type CombineView = {
  keep: CombineSideView
  retire: CombineSideView
  state: CombineState
  /** For a proposal: the combined record and how it was built. */
  merged: Merged | null
  text: CombinedTextChoice | null
  /** The record as it will read once combined (the kept record's working copy while in progress). */
  combined: IncidentDraftInput | null
  rows: FieldRow[]
  /** What the editor should know before voting. */
  warnings: string[]
  /** What stops Approve. */
  blockers: string[]
  match: PairMatch
  fingerprint: string
  /** The signed-in editor is the only editor: their vote is the review. */
  oneEditor: boolean
}

async function pairMatch(keep: CombineSideView, retire: CombineSideView): Promise<PairMatch> {
  const k = keep.draft
  const r = retire.draft
  const res = await adminDb().execute<{ score: number }>(sql`select similarity(${`${k.title} ${k.summary}`}, ${`${r.title} ${r.summary}`}) as score`)
  const days = Math.abs(Math.round((Date.parse(k.dateStart) - Date.parse(r.dateStart)) / 86_400_000))
  return {
    sameState: k.stateFips === r.stateFips,
    days,
    sameCity: !!k.city && !!r.city && k.city.toLowerCase() === r.city.toLowerCase() && k.stateFips === r.stateFips,
    cityMissing: !k.city && r.city ? keep.id : k.city && !r.city ? retire.id : null,
    textScore: Number(res.rows[0]?.score ?? 0),
  }
}

function viewFingerprint(keep: CombineSideView, retire: CombineSideView, state: CombineState, combined: IncidentDraftInput | null): string {
  return fingerprint({
    state: state.kind,
    keep: [keep.id, keep.incident.revision, keep.live?.revision ?? null],
    retire: [retire.id, retire.incident.revision, retire.live?.revision ?? null],
    combined: combined ? draftContent(combined) : null,
  })
}

async function loadPair(keepId: string, retireId: string) {
  if (keepId === retireId) throw new WorkflowError('Choose two different records.')
  const [keep, retire] = await Promise.all([loadSide(keepId), loadSide(retireId)])
  if (!keep || !retire) throw new WorkflowError('Record not found.')
  return { keep, retire, state: combinationState(keep, retire) }
}

function warningsFor(keep: CombineSideView, retire: CombineSideView, state: CombineState): string[] {
  const out: string[] = []
  if (state.kind !== 'proposal') return out
  if (keep.unpublishedChanges) out.push(`${keep.id} has changes that are not published yet. They are part of the combined record shown here.`)
  if (retire.unpublishedChanges) out.push(`${retire.id} has changes that are not published yet. They are part of the combined record shown here.`)
  if (keep.incident.workflowStatus === 'in_review' || keep.incident.workflowStatus === 'approved') {
    out.push(`${keep.id} is waiting in the review queue. Approving replaces that revision with the combined one.`)
  }
  return out
}

/** Everything the combine page shows, with the model's text (or the fallback) for a proposal. */
export async function combineView(user: SessionUser, keepId: string, retireId: string): Promise<CombineView> {
  if (!can.publish(user.role)) throw new WorkflowError('Only senior editors can combine records.')
  const { keep, retire, state } = await loadPair(keepId, retireId)
  const [sole, match] = await Promise.all([soleEditorId(), pairMatch(keep, retire)])
  let merged: Merged | null = null
  let text: CombinedTextChoice | null = null
  let combined: IncidentDraftInput | null = null
  let rows: FieldRow[] = []
  const blockers: string[] = []
  if (state.kind === 'proposal') {
    merged = mergeRecords(
      { id: keep.id, draft: keep.draft, liveSources: keep.live!.sources },
      { id: retire.id, draft: retire.draft, liveSources: retire.live!.sources },
      { today: todayIso() },
    )
    blockers.push(...merged.problems)
    text = merged.problems.length
      ? fallbackText(keep, retire, merged, 'The combined record has problems to fix first.')
      : await chooseCombinedText(keep, retire, merged)
    combined = withText(merged, text)
    rows = comparisonRows(keep.draft, retire.draft, combined)
  } else if (state.kind === 'in_progress' || state.kind === 'ready') {
    combined = keep.draft
  }
  if (state.kind === 'unavailable') blockers.push(state.why)
  return {
    keep,
    retire,
    state,
    merged,
    text,
    combined,
    rows,
    warnings: warningsFor(keep, retire, state),
    blockers,
    match,
    fingerprint: viewFingerprint(keep, retire, state, combined),
    oneEditor: !!sole && sole === user.id,
  }
}

// ---------------------------------------------------------------------------
// The vote
// ---------------------------------------------------------------------------

export type CombineResult = {
  /**
   * combined: the kept record published and the other retired; submitted: the combined
   * record waits for a second editor's review, and Approve retires the other once it is
   * published; stopped: a step was refused (`step`, `why`); already: it was combined before.
   */
  result: 'combined' | 'submitted' | 'stopped' | 'already'
  keep: string
  retire: string
  step?: 'save' | 'submit' | 'approve' | 'publish' | 'retire'
  why?: string
  /** Sources added to the kept record that have no archived copy yet, to archive at once. */
  newSourceIds: string[]
}

export type ShownText = { title: string; summary: string; by: string }

function stopped(keep: string, retire: string, step: NonNullable<CombineResult['step']>, err: unknown, newSourceIds: string[] = []): CombineResult {
  const why = dbErrorCode(err) ?? (err instanceof WorkflowError ? 'workflow' : 'error')
  if (why === 'error') console.error(`[combine] combining ${retire} into ${keep} stopped at ${step}`, err)
  return { result: 'stopped', keep, retire, step, why, newSourceIds }
}

/**
 * Submit, approve and publish the kept record from wherever its working copy
 * stands, as far as the rules allow: with one editor, all three, the vote
 * standing for the review; otherwise it waits in the review queue for a
 * second editor (or, once approved, is published here).
 */
async function carryOn(user: SessionUser, keep: string, retire: string): Promise<CombineResult | null> {
  const status = async () => (await adminDb().select({ s: incidents.workflowStatus }).from(incidents).where(eq(incidents.id, keep)))[0]?.s
  let s = await status()
  // Nothing in the content changed (the two said the same and cited the same sources): the live version is already the combined one.
  if (s === 'published') return null
  if (s === 'draft' || s === 'returned') {
    try {
      await submitForReview(user, keep)
    } catch (err) {
      return stopped(keep, retire, 'submit', err)
    }
    s = await status()
  }
  if (s === 'in_review') {
    if ((await soleEditorId()) !== user.id) return { result: 'submitted', keep, retire, newSourceIds: [] }
    try {
      await reviewIncident(user, keep, 'approved', CONFIRMED_BY_VOTE, VOTE_COMMENT)
    } catch (err) {
      return stopped(keep, retire, 'approve', err)
    }
    s = await status()
  }
  if (s !== 'approved') return stopped(keep, retire, 'publish', new WorkflowError(`The combined record is ${s ?? 'missing'}, not approved.`))
  try {
    await publishIncident(user, keep, keptNote(retire))
  } catch (err) {
    return stopped(keep, retire, 'publish', err)
  }
  return null
}

/** The last step: the other record retired into the kept one, by the database's own rule. */
async function retireInto(user: SessionUser, keep: CombineSideView, retire: CombineSideView): Promise<CombineResult> {
  try {
    await withActor(user.id, `Combined into ${keep.id}`, async (tx) => {
      await tx.execute(sql`select record.combine_incidents(${keep.id}, ${retire.id}, ${retiredNote(keep.id)})`)
    })
  } catch (err) {
    return stopped(keep.id, retire.id, 'retire', err)
  }
  const [after] = await adminDb().select({ slug: publishedIncidents.slug }).from(publishedIncidents).where(eq(publishedIncidents.id, keep.id))
  revalidateRecord(retire.id, [retire.live?.slug, retire.incident.slug])
  revalidateRecord(keep.id, [keep.live?.slug, after?.slug])
  return {
    result: 'combined',
    keep: keep.id,
    retire: retire.id,
    newSourceIds: [],
  }
}

/** The retired record's archived copies, carried over to the same sources on the kept record (not a new revision). */
async function carryArchives(added: Merged['added'], retire: CombineSideView): Promise<string[]> {
  if (!added.length) return []
  const db = adminDb()
  const fromIds = added.map((a) => a.fromId).filter((x): x is string => !!x)
  const rows = fromIds.length
    ? await db
        .select({
          id: sources.id,
          archivedUrl: sources.archivedUrl,
          archiveStatus: sources.archiveStatus,
          archivedAt: sources.archivedAt,
        })
        .from(sources)
        .where(and(eq(sources.incidentId, retire.id), inArray(sources.id, fromIds)))
    : []
  const byId = new Map(rows.map((r) => [r.id, r]))
  const liveByKey = new Map((retire.live?.sources ?? []).map((s) => [sourceKey(s.url), s]))
  const pending: string[] = []
  for (const a of added) {
    const row = a.fromId ? byId.get(a.fromId) : undefined
    const archivedUrl = row?.archivedUrl ?? liveByKey.get(sourceKey(a.url))?.archived_url ?? null
    if (!archivedUrl) {
      pending.push(a.id)
      continue
    }
    await db
      .update(sources)
      .set({
        archivedUrl,
        archiveStatus: 'archived',
        archivedAt: row?.archivedAt ?? new Date(),
        archiveAttempts: 0,
        archiveLastError: null,
        archiveJobId: null,
      })
      .where(eq(sources.id, a.id))
  }
  return pending
}

/**
 * The Approve vote. Recomputes what the page showed and checks it against the
 * fingerprint the page was given, then does what is left for this pair: save
 * the combined record, publish it, retire the other.
 */
export async function combineRecords(
  user: SessionUser,
  keepId: string,
  retireId: string,
  shown: { fingerprint: string; text: ShownText | null },
): Promise<CombineResult> {
  if (!can.publish(user.role)) throw new WorkflowError('Only senior editors can combine records.')
  const { keep, retire, state } = await loadPair(keepId, retireId)
  if (state.kind === 'combined')
    return {
      result: 'already',
      keep: keep.id,
      retire: retire.id,
      newSourceIds: [],
    }
  if (state.kind === 'unavailable') throw new WorkflowError(state.why)

  let combined: IncidentDraftInput | null = null
  let merged: Merged | null = null
  if (state.kind === 'proposal') {
    merged = mergeRecords(
      { id: keep.id, draft: keep.draft, liveSources: keep.live!.sources },
      { id: retire.id, draft: retire.draft, liveSources: retire.live!.sources },
      { today: todayIso() },
    )
    if (merged.problems.length) throw new WorkflowError(`These records cannot be combined as they are: ${merged.problems.join(' ')}`)
    const t = shown.text
    if (!t) throw new WorkflowError('The combined record’s text is missing. Reload the page.')
    if (t.by === 'fallback') {
      const fb = fallbackText(keep, retire, merged, '')
      if (fb.title !== t.title.trim() || fb.summary !== t.summary.trim())
        throw new WorkflowError('The combined record’s text has changed. Reload the page and read it again before voting.')
    } else {
      const problems = checkCombinedText(t, textCheck(keep, retire, merged))
      if (problems.length) throw new WorkflowError(`The combined record’s text does not pass the checks: ${problems.join('; ')}.`)
    }
    combined = withText(merged, t)
  } else {
    combined = keep.draft
  }
  if (viewFingerprint(keep, retire, state, combined) !== shown.fingerprint) {
    throw new WorkflowError('The records have changed since the page was opened. Reload the page and read it again before voting.')
  }
  await audit(null, user.id, 'incident.combine_approved', 'incident', keep.id, {
    retire: retire.id,
    stage: state.kind,
    text: state.kind === 'proposal' ? shown.text?.by : null,
  })

  if (state.kind === 'ready') return retireInto(user, keep, retire)

  let pending: string[] = []
  if (state.kind === 'proposal') {
    try {
      await saveIncident(user, combined, `${combinedFromNote(retire.id)}: both records described the same incident; approved on the combine page`)
      pending = await carryArchives(merged!.added, retire)
    } catch (err) {
      return stopped(keep.id, retire.id, 'save', err)
    }
  }
  const chain = await carryOn(user, keep.id, retire.id)
  if (chain) return { ...chain, newSourceIds: pending }
  const fresh = await loadSide(keep.id)
  const out = await retireInto(user, fresh ?? keep, retire)
  return { ...out, newSourceIds: pending }
}

/** "Not the same incident": the pair is not proposed again. */
export async function dismissPair(user: SessionUser, a: string, b: string, note: string) {
  if (!can.publish(user.role)) throw new WorkflowError('Only senior editors can decide that two records are not the same incident.')
  await withActor(user.id, 'Not the same incident', async (tx) => {
    await tx.execute(sql`select record.dismiss_duplicate(${a}, ${b}, ${note.replace(/\s+/g, ' ').trim().slice(0, 300)})`)
  })
}

// ---------------------------------------------------------------------------
// Pairs to look at
// ---------------------------------------------------------------------------

export type PairRecord = {
  id: string
  title: string
  dateStart: string
  datePrecision: IncidentDraftInput['datePrecision']
  city: string | null
  stateCode: string
  sourceCount: number
}

export type DuplicatePair = {
  keep: PairRecord
  retire: PairRecord
  days: number
  sameCity: boolean
  /** The record of the two that gives no city, if one does not. */
  cityMissing: string | null
  textScore: number
  km: number | null
  /** How far a combination of the two has got. */
  stage: 'proposal' | 'in_progress' | 'ready'
}

type PairRow = {
  a_id: string
  b_id: string
  a_title: string
  b_title: string
  a_date: string
  b_date: string
  a_precision: IncidentDraftInput['datePrecision']
  b_precision: IncidentDraftInput['datePrecision']
  a_city: string | null
  b_city: string | null
  state_code: string
  a_sources: PublicSource[]
  b_sources: PublicSource[]
  a_first: string | null
  b_first: string | null
  a_notes: string
  b_notes: string
  a_status: WorkflowStatus
  b_status: WorkflowStatus
  days: number
  text_score: number
  km: number | null
}

/** Which of the two is kept: the one a combination already started on, else the one published first (the lower number on a tie). */
type OrientRow = Pick<PairRow, 'a_id' | 'b_id' | 'a_sources' | 'b_sources' | 'a_first' | 'b_first' | 'a_notes' | 'b_notes'>

function orient(r: OrientRow): {
  keep: 'a' | 'b'
  stage: DuplicatePair['stage']
} {
  for (const [k, o] of [
    ['a', 'b'],
    ['b', 'a'],
  ] as const) {
    if (!r[`${k}_notes`].includes(combinedFromNote(r[`${o}_id`]))) continue
    return {
      keep: k,
      stage: missingSources(r[`${k}_sources`], r[`${o}_sources`]).length ? 'in_progress' : 'ready',
    }
  }
  const [first] = defaultKeep({ id: r.a_id, firstPublishedAt: r.a_first }, { id: r.b_id, firstPublishedAt: r.b_first })
  return { keep: first.id === r.a_id ? 'a' : 'b', stage: 'proposal' }
}

const PAIR_CONDITION = sql`(
  (a.city IS NOT NULL AND b.city IS NOT NULL AND lower(a.city) = lower(b.city))
  OR s.score > 0.2
  OR ((a.city IS NULL OR b.city IS NULL) AND s.score > 0.1)
  OR (a.lat IS NOT NULL AND a.lng IS NOT NULL AND b.lat IS NOT NULL AND b.lng IS NOT NULL
      AND ST_DWithin(ST_SetSRID(ST_MakePoint(a.lng, a.lat), 4326)::geography, ST_SetSRID(ST_MakePoint(b.lng, b.lat), 4326)::geography, 25000))
)`

/**
 * Published records that may describe the same incident, for the leads inbox
 * and a record's page: the same state, dates within three days, and the same
 * city, similar text (less similar when one gives no city), or within 25 km.
 * Pairs an editor said are not the same incident are left out.
 */
export async function openDuplicatePairs(opts: { id?: string; limit?: number } = {}): Promise<DuplicatePair[]> {
  const res = await adminDb().execute<PairRow>(sql`
    SELECT a.id AS a_id, b.id AS b_id, a.title AS a_title, b.title AS b_title,
      a.date_start AS a_date, b.date_start AS b_date, a.date_precision AS a_precision, b.date_precision AS b_precision,
      a.city AS a_city, b.city AS b_city, a.state_code AS state_code, a.sources AS a_sources, b.sources AS b_sources,
      ia.first_published_at AS a_first, ib.first_published_at AS b_first,
      ia.editor_notes AS a_notes, ib.editor_notes AS b_notes, ia.workflow_status AS a_status, ib.workflow_status AS b_status,
      abs(a.date_start - b.date_start) AS days, s.score AS text_score,
      CASE WHEN a.lat IS NOT NULL AND a.lng IS NOT NULL AND b.lat IS NOT NULL AND b.lng IS NOT NULL
        THEN round((ST_DistanceSphere(ST_SetSRID(ST_MakePoint(a.lng, a.lat), 4326), ST_SetSRID(ST_MakePoint(b.lng, b.lat), 4326)) / 1000)::numeric, 1)::float8
      END AS km
    FROM record.published_incidents a
    JOIN record.published_incidents b
      ON a.id < b.id AND a.state_fips = b.state_fips AND a.is_demo = b.is_demo AND abs(a.date_start - b.date_start) <= 3
    JOIN record.incidents ia ON ia.id = a.id
    JOIN record.incidents ib ON ib.id = b.id
    CROSS JOIN LATERAL (SELECT similarity(a.title || ' ' || a.summary, b.title || ' ' || b.summary) AS score) s
    WHERE ${PAIR_CONDITION}
      AND ia.combined_into IS NULL AND ib.combined_into IS NULL
      AND NOT EXISTS (SELECT 1 FROM record.duplicate_dismissals d WHERE d.incident_a = a.id AND d.incident_b = b.id)
      ${opts.id ? sql`AND (a.id = ${opts.id} OR b.id = ${opts.id})` : sql``}
    ORDER BY greatest(a.date_start, b.date_start) DESC, a.id, b.id
    LIMIT ${opts.limit ?? 20}`)
  return res.rows.map((r) => {
    const { keep, stage } = orient(r)
    const side = (k: 'a' | 'b'): PairRecord => ({
      id: r[`${k}_id`],
      title: r[`${k}_title`],
      dateStart: r[`${k}_date`],
      datePrecision: r[`${k}_precision`],
      city: r[`${k}_city`],
      stateCode: r.state_code,
      sourceCount: r[`${k}_sources`].length,
    })
    const other = keep === 'a' ? 'b' : 'a'
    return {
      keep: side(keep),
      retire: side(other),
      days: Number(r.days),
      sameCity: !!r.a_city && !!r.b_city && r.a_city.toLowerCase() === r.b_city.toLowerCase(),
      cityMissing: !r.a_city && r.b_city ? r.a_id : r.a_city && !r.b_city ? r.b_id : null,
      textScore: Number(r.text_score),
      km: r.km === null ? null : Number(r.km),
      stage,
    }
  })
}

/** For a record's page: for each other live record, which of the two is kept and how far a combination has got. */
export async function orientPairs(id: string, others: string[]): Promise<Map<string, { keep: string; retire: string; stage: DuplicatePair['stage'] }>> {
  const out = new Map<string, { keep: string; retire: string; stage: DuplicatePair['stage'] }>()
  if (!others.length) return out
  const ids = [id, ...others]
  const res = await adminDb().execute<{
    id: string
    sources: PublicSource[]
    first: string | null
    notes: string
  }>(sql`
    SELECT p.id, p.sources, i.first_published_at AS first, i.editor_notes AS notes
    FROM record.published_incidents p JOIN record.incidents i ON i.id = p.id
    WHERE p.id IN (${sql.join(
      ids.map((x) => sql`${x}`),
      sql`, `,
    )})`)
  const by = new Map(res.rows.map((r) => [r.id, r]))
  const me = by.get(id)
  if (!me) return out
  for (const o of others) {
    const r = by.get(o)
    if (!r) continue
    const { keep, stage } = orient({
      a_id: id,
      b_id: o,
      a_sources: me.sources,
      b_sources: r.sources,
      a_first: me.first,
      b_first: r.first,
      a_notes: me.notes,
      b_notes: r.notes,
    })
    out.set(o, keep === 'a' ? { keep: id, retire: o, stage } : { keep: o, retire: id, stage })
  }
  return out
}

/** The button that opens a pair, by how far its combination has got. */
export const STAGE_LABEL: Record<DuplicatePair['stage'], string> = { proposal: 'Combine', in_progress: 'Continue combining', ready: 'Finish combining' }

/** Why a pair looks like one incident, in a line. */
export function pairWhy(p: { days: number; sameCity: boolean; cityMissing: string | null; textScore: number; km?: number | null; sameState?: boolean }): string {
  const parts = [p.days === 0 ? 'the same day' : `${p.days} ${p.days === 1 ? 'day' : 'days'} apart`]
  if (p.sameCity) parts.push('the same city')
  else if (p.cityMissing) parts.push(`${p.cityMissing} gives no city`)
  else if (p.km !== null && p.km !== undefined) parts.push(`${p.km} km apart`)
  if (p.textScore >= 0.1) parts.push(`similar text (${Math.round(p.textScore * 100)}%)`)
  return `${p.sameState === false ? 'Different states' : 'Same state'}, ${parts.join(', ')}.`
}

/** The records combined into this one, with the date, for the record's admin page. */
export async function combinedFrom(id: string): Promise<{ id: string; at: Date | null }[]> {
  const res = await adminDb().execute<{ id: string; at: Date | null }>(sql`
    SELECT i.id, (SELECT max(p.created_at) FROM record.publications p WHERE p.incident_id = i.id AND p.action = 'unpublished') AS at
    FROM record.incidents i WHERE i.combined_into = ${id} ORDER BY i.id`)
  return res.rows.map((r) => ({ id: r.id, at: r.at ? new Date(r.at) : null }))
}

/** When a retired record was combined, for its admin page. */
export async function combinedAt(id: string): Promise<Date | null> {
  const res = await adminDb().execute<{ at: Date | null }>(sql`
    SELECT max(p.created_at) AS at FROM record.publications p WHERE p.incident_id = ${id} AND p.action = 'unpublished'`)
  const at = res.rows[0]?.at
  return at ? new Date(at) : null
}

/** Pairs dismissed as different incidents, for the record's admin page. */
export async function dismissedWith(id: string): Promise<string[]> {
  const rows = await adminDb()
    .select({
      a: duplicateDismissals.incidentA,
      b: duplicateDismissals.incidentB,
    })
    .from(duplicateDismissals)
    .where(sql`${duplicateDismissals.incidentA} = ${id} OR ${duplicateDismissals.incidentB} = ${id}`)
  return rows.map((r) => (r.a === id ? r.b : r.a))
}
