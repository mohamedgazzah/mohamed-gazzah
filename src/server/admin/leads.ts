/**
 * Leads inbox (Section 4, step 1): every public submission and monitor match
 * lands here. A lead the morning news scan has read is put to the editor as a
 * vote (DECISIONS.md, item 92): the complete record built from the reading, or
 * the article added to the record it reports on (the one the scan's comparison
 * named, leads.matched_incident_id, when it did), or closing it; Approve or
 * Reject. One editor alone (one-editor mode) carries an approved record through
 * review to publication in one step; with two or more editors it goes to the
 * review queue. Leads with no reading are triaged by hand: a new incident
 * (creating a V0 draft), an update to a record, a duplicate, or out of scope
 * with a reason. A lead stands for one incident: when the scan linked several
 * articles to it as reports of that incident (item 98), the record put to the
 * vote is built from all of them (./lead-group.ts).
 */
import 'server-only'
import { and, asc, count, desc, eq, exists, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm'
import { adminDb } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, incidents, leads, newsCandidates, publishedIncidents, sources, submissionFiles, submissionPrivate, submissions } from '@/db/schema'
import { INCIDENT_TYPES, REVIEW_CHECKLIST, type IncidentType, type LeadSource, type LeadStatus } from '@/db/enums'
import { AUTO_CLOSED_REASON_PREFIX, type ArticleDetails, type StoredAssessment } from '@/lib/news-assessment'
import { stateByCode, stateByFips } from '@/lib/states'
import { decryptText } from '@/lib/crypto'
import { isRecordId } from '@/lib/slug'
import { todayIso } from '@/lib/format'
import { wireNamed } from '@/lib/news-sources'
import { groupKey, isOpenLead, leadIdForKey, leadMembers, openGroups, rankMembers, readInFull, refreshLeadFace } from '@/server/jobs/news/groups'
import { normalizeUrl } from '@/server/jobs/news/parse'
import { audit } from './audit'
import { dbErrorCode } from './errors'
import {
  WorkflowError,
  emptyDraft,
  loadDraft,
  publishIncident,
  reviewIncident,
  saveIncident,
  soleEditorId,
  submitForReview,
  type Checklist,
} from './incidents'
import { attachGroup, buildGroupRecord, type GroupRecord, type LeadReport, type ReportAdded } from './lead-group'
import { defaultRejectReason, draftContent, fingerprint, placeFromRecords, suggest, type Attachment, type LeadArticle, type Place, type RecordMatch } from './lead-proposal'
import { can } from './permissions'
import type { SessionUser } from './session'

type Lead = typeof leads.$inferSelect

/**
 * A lead the news scan closed by itself: out of scope (not relevant, a roundup,
 * outside the United States), or a duplicate of a record already here that it
 * could add nothing to; triaged by the scan's own account, with a reason that
 * starts "Closed automatically by the news scan: " (isAutoClosedLead() in
 * src/lib/news-assessment.ts, in SQL). Keyed on the account and the prefix,
 * so it holds for the leads closed by hand the same way too.
 */
const autoClosed = sql<boolean>`(${leads.status} IN ('out_of_scope', 'duplicate') AND ${leads.triagedBy} IS NOT DISTINCT FROM ${NEWS_SCAN_ACTOR_ID}::uuid AND coalesce(starts_with(${leads.triageReason}, ${AUTO_CLOSED_REASON_PREFIX}), false))`

/** A status, every lead (`all`), or the leads the scan closed by itself (`auto_closed`), which no other view lists. */
export type LeadFilter = LeadStatus | 'all' | 'auto_closed'

/** One row per lead, with the scan's reading of its best-informed article and how many reports of its incident it has. */
export async function listLeads(filter: LeadFilter = 'new') {
  const where = filter === 'auto_closed' ? autoClosed : and(filter === 'all' ? undefined : eq(leads.status, filter), sql`NOT ${autoClosed}`)
  const db = adminDb()
  const rows = await db
    .select({
      id: leads.id,
      source: leads.source,
      status: leads.status,
      headline: leads.headline,
      url: leads.url,
      outlet: leads.outlet,
      publishedDate: leads.publishedDate,
      matchedTerms: leads.matchedTerms,
      incidentId: leads.incidentId,
      triageReason: leads.triageReason,
      createdAt: leads.createdAt,
      city: submissions.city,
      stateFips: submissions.stateFips,
    })
    .from(leads)
    .leftJoin(submissions, eq(submissions.id, leads.submissionId))
    .where(where)
    .orderBy(desc(leads.createdAt))
    .limit(200)
  const linked = rows.length
    ? await db
        .select({ id: newsCandidates.id, leadId: newsCandidates.leadId, url: newsCandidates.url, status: newsCandidates.status, assessment: newsCandidates.assessment, note: newsCandidates.note, createdAt: newsCandidates.createdAt })
        .from(newsCandidates)
        .where(inArray(newsCandidates.leadId, rows.map((r) => r.id)))
    : []
  return rows.map((r) => {
    const mine = linked.filter((c) => c.leadId === r.id)
    const reports = mine.filter((c) => c.status === 'lead' && c.assessment)
    const read = reports.length ? reports : mine.filter((c) => c.assessment)
    const primary = rankMembers(read)[0] ?? mine[0]
    return { ...r, scan: primary?.assessment ?? null, scanNote: primary?.note ?? null, reports: reports.length }
  })
}

/** How many leads the news scan has closed by itself. */
export async function autoClosedCount(): Promise<number> {
  const [row] = await adminDb().select({ n: count() }).from(leads).where(autoClosed)
  return row?.n ?? 0
}

export type ContactDetails = { name: string | null; email: string | null; phone: string | null }

/** Submission details for editors. Contact details are decrypted only for roles allowed to see them. */
export async function loadSubmission(user: SessionUser, submissionId: string) {
  const db = adminDb()
  const [sub] = await db.select().from(submissions).where(eq(submissions.id, submissionId))
  if (!sub) return null
  const files = await db
    .select({ id: submissionFiles.id, mimeType: submissionFiles.mimeType, sizeBytes: submissionFiles.sizeBytes, metadataStripped: submissionFiles.metadataStripped, createdAt: submissionFiles.createdAt })
    .from(submissionFiles)
    .where(eq(submissionFiles.submissionId, submissionId))
  let contact: ContactDetails | null = null
  let address: string | null = null
  if (can.viewSubmitterDetails(user.role)) {
    const [priv] = await db.select().from(submissionPrivate).where(eq(submissionPrivate.submissionId, submissionId))
    if (priv?.contactEnc) contact = JSON.parse(decryptText(priv.contactEnc, 'SUBMISSIONS_ENCRYPTION_KEY', `contact:${submissionId}`)) as ContactDetails
    if (priv?.addressEnc) address = decryptText(priv.addressEnc, 'SUBMISSIONS_ENCRYPTION_KEY', `address:${submissionId}`)
    if (priv) await audit(null, user.id, 'submission.view_private', 'submission', submissionId)
  }
  return { submission: sub, files, contact, address }
}

export async function getLead(user: SessionUser, id: string) {
  const [lead] = await adminDb().select().from(leads).where(eq(leads.id, id))
  if (!lead) return null
  const sub = lead.submissionId ? await loadSubmission(user, lead.submissionId) : null
  return { lead, sub }
}

export type TriageDecision = Exclude<LeadStatus, 'new'>

export async function triageLead(
  user: SessionUser,
  id: string,
  decision: TriageDecision,
  opts: { reason?: string; incidentId?: string; stateFips?: string; incidentType?: IncidentType },
) {
  if (!can.triage(user.role)) throw new WorkflowError('Only editors can triage leads.')
  const db = adminDb()
  const [lead] = await db.select().from(leads).where(eq(leads.id, id))
  if (!lead) throw new WorkflowError('Lead not found.')
  if (lead.status !== 'new') throw new WorkflowError('This lead has already been triaged.')
  const reason = opts.reason?.trim() ?? ''
  let incidentId = opts.incidentId?.trim().toUpperCase() || null

  if (decision === 'out_of_scope' && !reason) throw new WorkflowError('Give the reason it is out of scope.')
  if ((decision === 'update' || (decision === 'duplicate' && incidentId)) && !(incidentId && isRecordId(incidentId))) {
    throw new WorkflowError('Enter the id of the existing record, e.g. US-2026-0412.')
  }
  if (incidentId && decision !== 'new_incident') {
    const [exists] = await db.select({ id: incidents.id, combinedInto: incidents.combinedInto }).from(incidents).where(eq(incidents.id, incidentId))
    if (!exists) throw new WorkflowError(`No record ${incidentId}.`)
    // A record combined into another can no longer change; the one it was combined into cites all it did (DECISIONS.md, item 99).
    if (exists.combinedInto) throw new WorkflowError(`${incidentId} was combined into ${exists.combinedInto}: enter ${exists.combinedInto}.`)
  }

  if (decision === 'new_incident') {
    const sub = lead.submissionId ? (await db.select().from(submissions).where(eq(submissions.id, lead.submissionId)))[0] : undefined
    // From the morning scan: its reading of the best-informed report, unverified.
    const reports = await leadReports(lead)
    const scan = reports[0] ? { a: reports[0].reading, model: reports[0].model } : undefined
    const a = scan?.a ?? null
    const scanDate = a?.incident_date && /^\d{4}-\d{2}-\d{2}$/.test(a.incident_date) && a.incident_date >= '2020-01-01' && a.incident_date <= todayIso() ? a.incident_date : null
    const draft = emptyDraft()
    draft.title = `Untriaged lead: ${lead.headline}`.slice(0, 110)
    draft.dateStart = sub?.incidentDate ?? scanDate ?? lead.publishedDate ?? todayIso()
    const stateFips = opts.stateFips || sub?.stateFips || ''
    if (!stateByFips(stateFips)) throw new WorkflowError('Choose the state for the new draft.')
    if (!opts.incidentType || !INCIDENT_TYPES.includes(opts.incidentType)) throw new WorkflowError('Choose an incident type for the new draft.')
    draft.stateFips = stateFips
    draft.city = sub?.city ?? a?.city ?? null
    draft.incidentTypes = [opts.incidentType]
    draft.editorNotes = [
      `Created from lead ${lead.id} (${lead.source}).`,
      sub ? `Submission says: ${sub.whatHappened}` : null,
      lead.url ? `Lead link: ${lead.url}` : null,
      reports.length > 1 ? `Reports of this incident the scan linked to the lead: ${reports.map((r) => `${r.article.url}${r.readInFull ? '' : ' (headline only)'}`).join(' ')}` : null,
      a ? `Morning scan (${scan?.model ?? 'model'}), unverified: ${a.summary} Why: ${a.reason}` : null,
      sub?.links.length ? `Links given: ${sub.links.join(' ')}` : null,
    ]
      .filter(Boolean)
      .join('\n')
    const res = await saveIncident(user, draft, 'Draft created from lead', { leadId: lead.id })
    incidentId = res.id
  }

  await db
    .update(leads)
    .set({ status: decision, triageReason: reason || null, incidentId, triagedBy: user.id, triagedAt: new Date() })
    .where(and(eq(leads.id, id), eq(leads.status, 'new')))
  if (lead.submissionId && (decision === 'duplicate' || decision === 'out_of_scope')) {
    await db.update(submissions).set({ resolvedAt: new Date() }).where(eq(submissions.id, lead.submissionId))
  }
  await audit(null, user.id, `lead.${decision}`, 'lead', id, { incidentId, reason })
  return { incidentId }
}

export async function createManualLead(user: SessionUser, input: { headline: string; url: string | null; outlet: string | null; source: LeadSource }) {
  if (!can.triage(user.role)) throw new WorkflowError('Only editors can add leads.')
  if (!input.headline.trim()) throw new WorkflowError('Give the lead a headline.')
  const [row] = await adminDb()
    .insert(leads)
    .values({ source: input.source, headline: input.headline.trim().slice(0, 300), url: input.url, outlet: input.outlet })
    .returning({ id: leads.id })
  await audit(null, user.id, 'lead.create', 'lead', row!.id)
  return row!.id
}

export async function leadCounts() {
  const res = await adminDb().execute<{ status: LeadStatus; n: number }>(sql`select status, count(*)::int as n from record.leads group by status`)
  return Object.fromEntries(res.rows.map((r) => [r.status, Number(r.n)])) as Partial<Record<LeadStatus, number>>
}

// ---------------------------------------------------------------------------
// Read and vote: what the inbox proposes for a lead the scan has read
// ---------------------------------------------------------------------------

const isoDay = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)

/**
 * Records the article may report on: the one the scan's comparison named, those
 * the reading listed as possible duplicates, any that cites the article, and,
 * in the same state, those within a week of the date in the same city (or with
 * no city on either side), and for a case update those of the same city or
 * with similar wording at any date.
 */
async function recordMatches(a: StoredAssessment, article: LeadArticle, today: string, matchedId: string | null, more: readonly (string | null | undefined)[] = []): Promise<RecordMatch[]> {
  const db = adminDb()
  const state = a.state_code ? stateByCode(a.state_code) : undefined
  const city = a.city?.trim() || null
  const day = isoDay(a.incident_date) ?? (article.publishedAt ? todayIso(article.publishedAt) : today)
  const text = [a.public_title, ...(a.public_summary ?? []), a.summary].filter(Boolean).join(' ').slice(0, 2000)
  const urls = Array.from(new Set([article.url, normalizeUrl(article.url)].filter((u): u is string => !!u)))
  const ids = Array.from(new Set([matchedId, a.match?.incident_id, ...a.possible_duplicates, ...more].filter((v): v is string => !!v && isRecordId(v))))
  const similarity = sql<number>`similarity(${incidents.title} || ' ' || ${incidents.summary}, ${text})`

  const conds = [exists(db.select({ one: sql`1` }).from(sources).where(and(eq(sources.incidentId, incidents.id), inArray(sources.url, urls))))]
  if (ids.length) conds.push(inArray(incidents.id, ids))
  if (state) {
    const near = and(sql`abs(${incidents.dateStart} - ${day}::date) <= 7`, city ? sql`(${incidents.city} IS NULL OR lower(${incidents.city}) = lower(${city}))` : undefined)
    const sameCase = a.relevance === 'case_update' ? or(city ? sql`lower(${incidents.city}) = lower(${city})` : undefined, sql`${similarity} > 0.2`) : undefined
    conds.push(and(eq(incidents.stateFips, state.fips), sameCase ? or(near, sameCase) : near)!)
  }
  const rows = await db
    .select({
      id: incidents.id,
      title: incidents.title,
      dateStart: incidents.dateStart,
      datePrecision: incidents.datePrecision,
      city: incidents.city,
      stateFips: incidents.stateFips,
      incidentTypes: incidents.incidentTypes,
      workflowStatus: incidents.workflowStatus,
      live: sql<boolean>`${publishedIncidents.id} IS NOT NULL`,
      autoPublished: sql<boolean>`coalesce(${publishedIncidents.autoPublished}, false)`,
      textScore: similarity.mapWith(Number),
    })
    .from(incidents)
    .leftJoin(publishedIncidents, eq(publishedIncidents.id, incidents.id))
    // A record combined into another is never a match: the record it was combined into cites all it did (DECISIONS.md, item 99).
    .where(and(ne(incidents.workflowStatus, 'excluded'), isNull(incidents.combinedInto), or(...conds)))
    .orderBy(desc(similarity), desc(incidents.dateStart))
    .limit(10)
  if (!rows.length) return []
  const cited = await db.select({ incidentId: sources.incidentId, url: sources.url }).from(sources).where(inArray(sources.incidentId, rows.map((r) => r.id)))
  const key = normalizeUrl(article.url) ?? article.url
  return rows.map((r) => ({ ...r, citesArticle: cited.some((s) => s.incidentId === r.id && (normalizeUrl(s.url) ?? s.url) === key) }))
}

/** Where the project's other records of the reading's city place it (lead-proposal.ts, placeFromRecords). */
async function placeFor(a: StoredAssessment): Promise<Place | null> {
  const state = a.state_code ? stateByCode(a.state_code) : undefined
  const city = a.city?.trim()
  if (!state || !city) return null
  const rows = await adminDb()
    .select({ id: incidents.id, lat: incidents.lat, lng: incidents.lng, countyFips: incidents.countyFips, locationPrecision: incidents.locationPrecision })
    .from(incidents)
    .where(and(eq(incidents.stateFips, state.fips), sql`lower(${incidents.city}) = lower(${city})`, ne(incidents.workflowStatus, 'excluded')))
    .orderBy(desc(incidents.updatedAt))
    .limit(50)
  return placeFromRecords(rows)
}

export type Proposal =
  /** A new record, built from the reading (from every report of the incident). */
  | { kind: 'record'; built: GroupRecord; nearby: RecordMatch[] }
  /** The article (every report of the incident) added to the record it reports on. `built` is the new record it would make instead. */
  | {
      kind: 'attach'
      decision: 'update' | 'duplicate'
      match: RecordMatch
      why: string
      nearby: RecordMatch[]
      byScan: boolean
      attachment: Attachment & { reports: ReportAdded[] }
      revision: number
      built: GroupRecord
    }
  /** Closing the lead with the scan's reason. `built` is the record it would make, if any. */
  | { kind: 'close'; reason: string; built: GroupRecord | null }

export type LeadProposal = {
  /** The reading of the best-informed report, which the proposal follows. */
  reading: StoredAssessment
  model: string | null
  article: LeadArticle
  /** Every report of the lead's incident the scan read, the best-informed first (`article` is the first's). */
  reports: LeadReport[]
  proposal: Proposal
  /** What Approve would do, fingerprinted: the vote is refused if it changed since the page was read. */
  fingerprint: string
  /** The viewer is the project's only editor (one-editor mode): their approval is the review. */
  oneEditor: boolean
}

function voteContent(p: Proposal) {
  if (p.kind === 'record') return { kind: p.kind, draft: p.built.draft ? draftContent(p.built.draft) : null, missing: p.built.missing }
  if (p.kind === 'attach') return { kind: p.kind, decision: p.decision, record: p.match.id, revision: p.revision, draft: draftContent(p.attachment.draft), changes: p.attachment.changes }
  return { kind: p.kind, reason: p.reason }
}

/** A day the page gave, as a date to file the source under. */
function pageDate(details: ArticleDetails | null | undefined): Date | null {
  const d = details?.published_date && /^\d{4}-\d{2}-\d{2}$/.test(details.published_date) ? new Date(`${details.published_date}T12:00:00Z`) : null
  return d && !Number.isNaN(d.getTime()) ? d : null
}

/**
 * The article as the scan found it, with what its page gives: outlet, date,
 * byline, and the news agency of a wire story; for a source research found,
 * also a wire story the research noted (wireNamed()), as a story carried by
 * several outlets counts once.
 */
function leadArticle(scan: typeof newsCandidates.$inferSelect, lead: Lead): LeadArticle {
  const details = scan.assessment?.article
  const noted = details?.source_type ? wireNamed({ url: scan.url, outlet: details.outlet, author: details.author, reason: scan.assessment?.reason }) : null
  return {
    url: scan.url,
    headline: scan.headline,
    outlet: details?.outlet ?? scan.outlet ?? lead.outlet,
    publishedAt: pageDate(details) ?? scan.publishedAt ?? (lead.publishedDate ? new Date(`${lead.publishedDate}T12:00:00Z`) : null),
    leadSource: scan.leadSource,
    wire: details?.wire ?? noted,
    author: details?.author ?? null,
    sourceType: details?.source_type ?? null,
  }
}

/**
 * The reports of the lead's incident the scan read, the best-informed first
 * (as the scan ranks them): the articles linked to it as its reports, else,
 * for a lead closed with its article, whatever it read.
 */
export async function leadReports(lead: Lead): Promise<LeadReport[]> {
  const rows = await adminDb()
    .select()
    .from(newsCandidates)
    .where(and(eq(newsCandidates.leadId, lead.id), isNotNull(newsCandidates.assessment)))
  return reportsOf(rows, lead)
}

/** The lead's reports from its articles with a reading, as leadReports() reads them from the scan log: pure. */
export function reportsOf(rows: readonly (typeof newsCandidates.$inferSelect)[], lead: Lead): LeadReport[] {
  const reports = rows.filter((r) => r.status === 'lead')
  return rankMembers(reports.length ? reports : rows).map((scan) => ({
    id: scan.id,
    reading: scan.assessment!,
    model: scan.model,
    article: leadArticle(scan, lead),
    readInFull: readInFull(scan),
    foundVia: scan.assessment!.article?.found_via ?? null,
  }))
}

/** What the inbox puts to the editor for a lead the scan has read; null for a lead with no reading. */
export async function leadProposal(user: Pick<SessionUser, 'id'>, lead: Lead, opts: { leaveOut?: ReadonlySet<string> } = {}): Promise<LeadProposal | null> {
  // `leaveOut`: reports (news_candidates ids) the record is built without, as the research publish job
  // builds one without its sources that name someone (src/server/jobs/research/publish.ts).
  const reports = (await leadReports(lead)).filter((r) => !opts.leaveOut?.has(r.id))
  const primary = reports[0]
  if (!primary) return null
  const { reading, article } = primary
  const today = todayIso()
  const matchedId = lead.matchedIncidentId ?? reading.match?.incident_id ?? null
  // The records the other reports were found to report, or found near, are listed too.
  const more = reports.slice(1).flatMap((r) => [r.reading.match?.incident_id, ...r.reading.possible_duplicates])
  const [matches, place, sole] = await Promise.all([recordMatches(reading, article, today, matchedId, more), placeFor(reading), soleEditorId()])
  const build = () => buildGroupRecord({ reports, leadId: lead.id, today, place })
  const s = suggest(reading, matches, { matchedId })
  let proposal: Proposal
  const loaded = s.kind === 'attach' ? await loadDraft(s.match.id) : null
  if (s.kind === 'attach' && loaded) {
    const attachment = attachGroup(loaded.draft, { reports, recordId: s.match.id, leadId: lead.id, today })
    proposal = { ...s, attachment, revision: loaded.incident.revision, built: build() }
  } else if (s.kind === 'close') proposal = { ...s, built: reading.incident_types.length ? build() : null }
  else proposal = { kind: 'record', built: build(), nearby: s.kind === 'record' ? s.nearby : matches }
  return { reading, model: primary.model, article, reports, proposal, fingerprint: fingerprint(voteContent(proposal)), oneEditor: !!sole && sole === user.id }
}

export type VoteResult = {
  /**
   * published: approved and published by the only editor; submitted: in the review
   * queue for a second editor; stopped: a step was refused (`step`, `why`);
   * linked: marked a duplicate, nothing to add; drafted: added to a record that is not public yet.
   */
  result: 'published' | 'submitted' | 'stopped' | 'linked' | 'drafted'
  id: string
  step?: 'submit' | 'approve' | 'publish'
  /** The database's reason code for a refused step. */
  why?: string
  /** Sources added, to archive at once. */
  newSourceIds: string[]
}

/** The review checklist, confirmed by the Approve vote, which says so (the lead page lists the items). */
const CONFIRMED_BY_VOTE = Object.fromEntries(REVIEW_CHECKLIST.map((c) => [c.key, true])) as Checklist
const VOTE_COMMENT = 'Approved in the leads inbox: the editor read the record built from the news scan’s reading and voted to approve it, confirming each checklist item.'

/** A lead triaged by the vote, if no one else has triaged it meanwhile. */
async function settleLead(user: SessionUser, lead: Lead, decision: TriageDecision, incidentId: string | null, reason: string, details: Record<string, unknown>) {
  const db = adminDb()
  const rows = await db
    .update(leads)
    .set({ status: decision, triageReason: reason || null, incidentId, triagedBy: user.id, triagedAt: new Date() })
    .where(and(eq(leads.id, lead.id), eq(leads.status, 'new')))
    .returning({ id: leads.id })
  if (!rows.length) throw new WorkflowError(`This lead was triaged by someone else meanwhile${incidentId ? `; ${incidentId} was saved` : ''}.`)
  if (lead.submissionId && (decision === 'duplicate' || decision === 'out_of_scope')) {
    await db.update(submissions).set({ resolvedAt: new Date() }).where(eq(submissions.id, lead.submissionId))
  }
  await audit(null, user.id, `lead.${decision}`, 'lead', lead.id, { incidentId, reason, ...details })
}

/**
 * Submit, approve and publish, as far as the rules allow: with one editor, all
 * three, the vote standing for the review (recorded with `comment`, which says
 * where the vote was cast); otherwise it waits in the review queue. Stops at
 * the first step the database or the workflow refuses. Also used by the vote
 * on a prepared update (./prepared-updates.ts).
 */
export async function carryThrough(user: SessionUser, id: string, note: string, comment: string = VOTE_COMMENT): Promise<Omit<VoteResult, 'newSourceIds'>> {
  const stop = (step: 'submit' | 'approve' | 'publish', err: unknown) => {
    const why = dbErrorCode(err) ?? (err instanceof WorkflowError ? 'workflow' : 'error')
    if (why === 'error') console.error(`[leads] approving ${id} stopped at ${step}`, err)
    return { result: 'stopped' as const, id, step, why }
  }
  try {
    await submitForReview(user, id)
  } catch (err) {
    return stop('submit', err)
  }
  if (!can.publish(user.role) || (await soleEditorId()) !== user.id) return { result: 'submitted', id }
  try {
    await reviewIncident(user, id, 'approved', CONFIRMED_BY_VOTE, comment)
  } catch (err) {
    return stop('approve', err)
  }
  try {
    await publishIncident(user, id, note)
  } catch (err) {
    return stop('publish', err)
  }
  return { result: 'published', id }
}

async function openLead(user: SessionUser, leadId: string): Promise<Lead> {
  if (!can.triage(user.role)) throw new WorkflowError('Only editors can triage leads.')
  const [lead] = await adminDb().select().from(leads).where(eq(leads.id, leadId))
  if (!lead) throw new WorkflowError('Lead not found.')
  if (lead.status !== 'new') throw new WorkflowError('This lead has already been triaged.')
  return lead
}

/**
 * The Approve vote. Carries out what the lead page showed, recomputed here and
 * checked against the fingerprint the page was given: a new record is saved and
 * carried through review and publication as far as the rules allow; an article
 * for a record already published is added and the update published the same way;
 * one for a record not yet public is added to its working copy.
 */
export async function approveLead(user: SessionUser, leadId: string, shown: string): Promise<VoteResult> {
  const lead = await openLead(user, leadId)
  const view = await leadProposal(user, lead)
  if (!view) throw new WorkflowError('This lead has no reading to approve. Triage it with the form instead.')
  if (view.fingerprint !== shown) {
    throw new WorkflowError('What this lead proposes has changed since the page was opened (a record or the reading changed). Reload the page and read it again before voting.')
  }
  const p = view.proposal
  if (p.kind === 'close') throw new WorkflowError('There is no record to approve: Claude suggests closing this lead. Use Reject.')
  if (p.kind === 'record') {
    const draft = p.built.draft
    if (!draft || p.built.missing.length) throw new WorkflowError(`This record cannot be approved as it is. ${p.built.missing.join(' ')}`)
    const saved = await saveIncident(user, draft, 'Created from a lead, read and approved in the leads inbox', { leadId: lead.id })
    await settleLead(user, lead, 'new_incident', saved.id, 'Approved in the leads inbox: the record was built from the news scan’s reading.', { via: 'inbox_vote' })
    return { ...(await carryThrough(user, saved.id, '')), newSourceIds: saved.newSourceIds }
  }
  const { match, attachment } = p
  if (!attachment.changes.length) {
    await settleLead(user, lead, 'duplicate', match.id, `Approved in the leads inbox: ${match.id} already has this article.`, { via: 'inbox_vote' })
    return { result: 'linked', id: match.id, newSourceIds: [] }
  }
  const saved = await saveIncident(user, attachment.draft, `Added a news report from lead ${lead.id}, approved in the leads inbox`)
  await settleLead(user, lead, p.decision, match.id, `Approved in the leads inbox: added to ${match.id}.`, { via: 'inbox_vote', changes: attachment.changes })
  if (!match.live) return { result: 'drafted', id: match.id, newSourceIds: saved.newSourceIds }
  return { ...(await carryThrough(user, match.id, attachment.publicNote)), newSourceIds: saved.newSourceIds }
}

/** The Reject vote: out of scope, with the editor's note, else the scan's reason when it judged the article not relevant. */
export async function rejectLead(user: SessionUser, leadId: string, note: string) {
  const lead = await openLead(user, leadId)
  const a = (await leadReports(lead))[0]?.reading ?? null
  const reason = note.replace(/\s+/g, ' ').trim().slice(0, 300) || (a ? defaultRejectReason(a) : '')
  if (!reason) throw new WorkflowError('Give the reason it is out of scope.')
  await settleLead(user, lead, 'out_of_scope', null, reason, { via: 'inbox_vote' })
}

/** A lead's id, alone or in its page's address. */
const LEAD_UUID = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i

/** An open lead the editor may say this one's incident is, and why it is offered. */
export type SameIncidentOption = { id: string; key: string; title: string; place: string | null; date: string | null; reports: number; why: string }
/** What "Same incident as" offers: the leads, and a record the sort of the inbox thought the lead may report, unsure. */
export type SameIncidentOffer = { leads: SameIncidentOption[]; record: { id: string; reason: string } | null }

/**
 * The open leads this lead may share its incident with, for "Same incident as"
 * (DECISIONS.md, item 104): the one the sort of the inbox thought it may be but
 * was unsure of, those its articles' readings named, and those in the same
 * place within a week; at most six. And the record the sort thought it may
 * report, unsure, for the editor to see before voting on a new record.
 */
export async function sameIncidentOptions(lead: Lead): Promise<SameIncidentOffer> {
  if (!isOpenLead(lead)) return { leads: [], record: null }
  const db = adminDb()
  const members = (await leadMembers(db, [lead.id])).get(lead.id) ?? []
  const maybeRecord = members.map((m) => m.assessment?.sort_check?.maybe).find((m) => !!m && !m.id.startsWith('LEAD-') && m.id !== lead.matchedIncidentId)
  const why = new Map<string, string>()
  const offer = (id: string | null, reason: string) => {
    if (id && id !== lead.id && !why.has(id)) why.set(id, reason)
  }
  for (const m of members) {
    const maybe = m.assessment?.sort_check?.maybe
    if (maybe?.id.startsWith('LEAD-')) offer(await leadIdForKey(db, maybe.id), `The sort of the inbox thought it may be the same incident, but was unsure: ${maybe.reason}`)
  }
  for (const m of members) {
    const named = m.assessment?.known_incident
    if (named?.startsWith('LEAD-')) offer(await leadIdForKey(db, named), 'The news scan’s reading of one of its articles named it.')
  }
  for (const m of members) for (const id of m.assessment?.possible_groups ?? []) offer(id, 'In the same place, within a week.')
  const groups = await openGroups(db, [...why.keys()])
  return {
    leads: groups.slice(0, 6).map((g) => ({
      id: g.leadId,
      key: g.key,
      title: g.title,
      place: [g.city, stateByFips(g.stateFips)?.name].filter(Boolean).join(', ') || null,
      date: g.date,
      reports: g.members.length,
      why: why.get(g.leadId)!,
    })),
    record: maybeRecord ? { id: maybeRecord.id, reason: maybeRecord.reason } : null,
  }
}

/**
 * "Same incident as": the editor files this lead's articles under another
 * open lead, as further reports of the incident that lead stands for
 * (DECISIONS.md, item 104), and this lead is closed as its duplicate, by the
 * editor's account. Both must be leads the news scan made that no one has
 * triaged; the other is named by its LEAD- key, its id, or its page's address.
 */
export async function sameIncidentAs(user: SessionUser, leadId: string, other: string): Promise<{ into: string }> {
  if (!can.triage(user.role)) throw new WorkflowError('Only editors can triage leads.')
  const db = adminDb()
  const raw = other.trim()
  if (!raw) throw new WorkflowError('Choose a lead, or enter its id (e.g. LEAD-3F2A9C1E).')
  const into = LEAD_UUID.exec(raw)?.[1]?.toLowerCase() ?? (await leadIdForKey(db, raw))
  if (!into) throw new WorkflowError(`No open lead has the id ${raw}. Enter it as shown on that lead, e.g. LEAD-3F2A9C1E.`)
  if (into === leadId) throw new WorkflowError('That is this lead.')
  return db.transaction(async (tx) => {
    const locked = await tx
      .select()
      .from(leads)
      .where(inArray(leads.id, [leadId, into]))
      .orderBy(asc(leads.id))
      .for('update')
    const src = locked.find((l) => l.id === leadId)
    const dst = locked.find((l) => l.id === into)
    if (!src) throw new WorkflowError('Lead not found.')
    if (!isOpenLead(src)) throw new WorkflowError('This lead has already been triaged, or is not one the news scan made.')
    if (!dst || !isOpenLead(dst)) throw new WorkflowError(`${groupKey(into)} is not an open lead of the news scan: it was triaged, or is not one the scan made.`)
    if (src.matchedIncidentId && dst.matchedIncidentId && src.matchedIncidentId !== dst.matchedIncidentId) {
      throw new WorkflowError(`The two leads are tied to different records (${src.matchedIncidentId} and ${dst.matchedIncidentId}), so they are not one incident.`)
    }
    const moved = await tx
      .update(newsCandidates)
      .set({ leadId: into, status: 'lead' })
      .where(and(eq(newsCandidates.leadId, leadId), inArray(newsCandidates.status, ['lead', 'closed']), isNotNull(newsCandidates.assessment)))
      .returning({ id: newsCandidates.id })
    if (src.matchedIncidentId && !dst.matchedIncidentId) await tx.update(leads).set({ matchedIncidentId: src.matchedIncidentId }).where(eq(leads.id, into))
    await tx
      .update(leads)
      .set({ status: 'duplicate', triageReason: `The same incident as lead ${into}: an editor filed its articles there.`, triagedBy: user.id, triagedAt: new Date(), incidentId: null })
      .where(eq(leads.id, leadId))
    await refreshLeadFace(tx, into)
    await audit(tx, user.id, 'lead.duplicate', 'lead', leadId, { via: 'inbox_same_incident', grouped_into: into, moved: moved.map((m) => m.id) })
    await audit(tx, user.id, 'lead.grouped', 'lead', into, { via: 'inbox_same_incident', merged: leadId, candidates: moved.map((m) => m.id) })
    return { into }
  })
}

/**
 * "Edit before approving": the proposed record saved as a draft, or the article
 * added to a record's working copy (the suggested one, or another listed), to
 * open in the editor. Nothing is submitted or published.
 */
export async function editLeadFirst(user: SessionUser, leadId: string, mode: 'record' | 'attach', recordId: string | null): Promise<{ id: string; newSourceIds: string[] }> {
  const lead = await openLead(user, leadId)
  const view = await leadProposal(user, lead)
  if (!view) throw new WorkflowError('This lead has no reading. Triage it with the form instead.')
  const p = view.proposal
  if (mode === 'record') {
    const draft = p.built?.draft
    if (!draft) throw new WorkflowError(`A record cannot be made from this reading. ${p.built?.missing.join(' ') ?? 'It gives no incident type.'}`)
    const saved = await saveIncident(user, draft, 'Created from a lead, to edit before approving', { leadId: lead.id })
    await settleLead(user, lead, 'new_incident', saved.id, 'Drafted in the leads inbox from the news scan’s reading, to edit before approving.', { via: 'inbox_edit' })
    return { id: saved.id, newSourceIds: saved.newSourceIds }
  }
  const listed = p.kind === 'attach' ? [p.match, ...p.nearby] : p.kind === 'record' ? p.nearby : []
  const target = listed.find((m) => m.id === (recordId ?? (p.kind === 'attach' ? p.match.id : null)))
  if (!target) throw new WorkflowError('Choose one of the records listed on the lead.')
  const loaded = await loadDraft(target.id)
  if (!loaded) throw new WorkflowError('Record not found.')
  const att = attachGroup(loaded.draft, { reports: view.reports, recordId: target.id, leadId: lead.id, today: todayIso() })
  const newSourceIds = att.changes.length ? (await saveIncident(user, att.draft, `Added a news report from lead ${lead.id}, to edit before approving`)).newSourceIds : []
  const decision = !att.changes.length ? 'duplicate' : view.reading.relevance === 'case_update' ? 'update' : 'duplicate'
  await settleLead(user, lead, decision, target.id, `Added in the leads inbox to ${target.id}, to edit before approving.`, { via: 'inbox_edit', changes: att.changes })
  return { id: target.id, newSourceIds }
}
