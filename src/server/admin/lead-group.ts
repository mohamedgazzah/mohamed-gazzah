/**
 * The record for a lead with several reports of its incident (DECISIONS.md,
 * item 98: one lead per incident; the more sources an incident has, the
 * better). The news scan links every article that reports one incident to one
 * lead (src/server/jobs/news/groups.ts). The record put to the editor is built
 * from the best-informed of them (buildLeadRecord), and each other report is
 * then added to it as a further source with what it adds (attachToRecord, the
 * step that adds an article to a record already here): its legal steps, from
 * the incident on, each with the agency that took it; each official finding
 * that changes what the record says, dated (item 97); every agency it names;
 * statements; the facts the first leaves unstated. They are added in the order
 * they were published, so the record's timeline follows the story.
 *
 * A report the scan read only from its headline is cited by its outlet,
 * headline, address and date, and the editor notes say it was not read in
 * full. It does not count toward independent reporting: the record is V2 only
 * when two independent news outlets read in full report it (counted as
 * src/lib/news-sources.ts counts them). Pure: the lead page and the vote build
 * the same record.
 */
import 'server-only'
import { isFindingEvent, type VerificationLevel } from '@/db/enums'
import { todayIso } from '@/lib/format'
import type { StoredAssessment } from '@/lib/news-assessment'
import { independentOutlets } from '@/lib/news-sources'
import type { IncidentDraftInput, SourceInput } from '@/lib/validation'
import { agencyNamesOf } from '@/server/jobs/news/autopublish'
import { incidentSentences, summarySentences } from '@/server/jobs/news/coverage'
import { AUTHORITY_SOURCES, attachToRecord, buildLeadRecord, confirmedLine, NO_CITY, type Attachment, type BuiltRecord, type LeadArticle, type Place } from './lead-proposal'

/** One report of the lead's incident: an article the scan read and linked to the lead. */
export type LeadReport = {
  /** Its row in the scan log (news_candidates.id). */
  id: string
  reading: StoredAssessment
  model: string | null
  article: LeadArticle
  /** Read in full (its page, or a post's own text), not only from its headline. */
  readInFull: boolean
  /** The Google News link it was found through, when the scan found the publisher's own address in GDELT. */
  foundVia: string | null
}

/** What one report adds: the source it is in the record ([n]), or null when it is not added. */
export type ReportAdded = { id: string; source: number | null; readInFull: boolean; changes: string[] }

export type GroupRecord = BuiltRecord & { reports: ReportAdded[] }

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const inWords = (n: number) => NUMBER_WORDS[n] ?? String(n)

/** The editor note for a report read only from its headline. */
function headlineOnlyNote(n: number, s: SourceInput, r: LeadReport): string {
  return `Source [${n}] (${s.outlet}, “${s.title}”${s.publishedDate ? `, ${s.publishedDate}` : ''}) was not read in full: the scan had only its headline${r.foundVia ? ', and the publisher’s own page could not be read' : ''}.`
}

function addNotes(draft: IncidentDraftInput, lines: readonly string[]) {
  for (const line of lines) if (draft.editorNotes.length + line.length < 19_000) draft.editorNotes = draft.editorNotes ? `${draft.editorNotes}\n${line}` : line
}

/**
 * Confirmed by authorities (V3) when one of the lead's own reports read in
 * full (`fresh`) is a police statement, a prosecutor's release or a court
 * record (AUTHORITY_SOURCES); else independently reported (V2) when two
 * independent news outlets read in full report it (`counted`: the sources the
 * record had and those added from reports read in full). A record's own
 * sources are not judged again here: its level is the editors'. Returns the
 * line saying what was decided, and what the public note says, or null.
 */
function levelFromReports(
  draft: IncidentDraftInput,
  was: VerificationLevel,
  counted: readonly SourceInput[],
  headlines: number,
  fresh: readonly SourceInput[] = counted,
): { line: string; raised: boolean; said?: string } | null {
  const authority = was === 'V3' ? undefined : fresh.find((s) => AUTHORITY_SOURCES[s.sourceType])
  if (authority) {
    draft.verificationLevel = 'V3'
    return { line: confirmedLine(was, authority), raised: true, said: 'Marked it confirmed by authorities (V3)' }
  }
  if (was !== 'V0' && was !== 'V1') return null
  const outlets = independentOutlets(counted)
  if (outlets >= 2) {
    draft.verificationLevel = 'V2'
    return { line: `Verification: ${was} → V2 (independently reported), as ${inWords(outlets)} independent news outlets read in full report it.`, raised: true, said: 'Marked it independently reported (V2)' }
  }
  if (headlines && independentOutlets(draft.sources) >= 2) {
    return { line: `Verification stays ${was}: a report the scan had only the headline of does not count as independent reporting.`, raised: false }
  }
  return null
}

/**
 * The order further reports are added in: as published, oldest first, so a
 * later report's steps and findings follow the earlier ones' (a finding a
 * report does not date is dated the day it was published, and the latest
 * stands); on one day, those read only from their headline first, so a report
 * read in full has the last word; then as ranked. Undated ones last.
 */
function inOrderPublished(reports: readonly LeadReport[]): LeadReport[] {
  const day = (r: LeadReport) => (r.article.publishedAt ? todayIso(r.article.publishedAt) : '9999-12-31')
  return reports
    .map((r, i) => ({ r, i }))
    .sort((x, y) => day(x.r).localeCompare(day(y.r)) || Number(x.r.readInFull) - Number(y.r.readInFull) || x.i - y.i)
    .map((x) => x.r)
}

/** A report's reading as it is added: every agency it names, listed or on a legal step, so one on a step the record has from another report is kept. */
const withEveryAgency = (a: StoredAssessment): StoredAssessment => ({ ...a, agencies_involved: agencyNamesOf(a) })

/** The record's legal steps from its latest on (else from the incident): the window for each further report, as for one added alone. */
function stepWindow(d: IncidentDraftInput): { date: string; what: string } {
  const latest = d.legalEvents.filter((e) => !isFindingEvent(e.eventType)).reduce<string | null>((m, e) => (!m || e.date > m ? e.date : m), null)
  return latest ? { date: latest, what: 'the record’s latest legal event' } : { date: d.dateStart, what: 'the incident' }
}

/** The summary sentences the scan found a report supports, when it compared it with this lead's incident as `base` described it then. */
function supportedHere(r: LeadReport, leadId: string, base: LeadReport, aligned: boolean): number[] | undefined {
  const m = r.reading.match
  return aligned && m?.lead_id === leadId && m.against === base.id && m.supported_sentences.length ? m.supported_sentences : undefined
}

/**
 * The record for the lead's incident from all its reports, the best-informed
 * first (as the scan ranks them). With one report it is buildLeadRecord()'s.
 * With more, the first that makes a record is its base, and every other is
 * added to it as a further source, in the order they were published.
 */
export function buildGroupRecord(input: { reports: readonly LeadReport[]; leadId: string; today: string; place?: Place | null; newId?: () => string }): GroupRecord {
  const { reports, leadId, today } = input
  const build = (r: LeadReport) => buildLeadRecord({ reading: r.reading, model: r.model, article: r.article, leadId, today, place: input.place, newId: input.newId })
  const first = reports[0]
  if (!first) return { draft: null, filled: [], missing: ['The lead has no reading.'], empty: [], reports: [] }
  let base = first
  let built = build(first)
  for (const r of reports.slice(1)) {
    if (built.draft) break
    const b = build(r)
    if (b.draft) {
      base = r
      built = b
    }
  }
  if (!built.draft) return { ...built, reports: [{ id: base.id, source: null, readInFull: base.readInFull, changes: [] }] }
  if (reports.length === 1) {
    // One report: confirmed by authorities when it is an official source read in full (a single news report stays as built).
    const one = [{ id: base.id, source: 1, readInFull: base.readInFull, changes: [] }]
    const draft = structuredClone(built.draft)
    const level = levelFromReports(draft, draft.verificationLevel, base.readInFull ? draft.sources : [], 0)
    if (!level?.raised) return { ...built, reports: one }
    addNotes(draft, [level.line])
    return { ...built, draft, filled: [...built.filled, level.line], reports: one }
  }

  let draft = built.draft
  const was = draft.verificationLevel
  const counted: SourceInput[] = base.readInFull ? [...draft.sources] : []
  const notes: string[] = base.readInFull ? [] : [headlineOnlyNote(1, draft.sources[0]!, base)]
  const added: ReportAdded[] = [{ id: base.id, source: 1, readInFull: base.readInFull, changes: [] }]
  const skipped: string[] = []
  // The base's summary as the scan compared the other reports with it, so the sentence numbers they were given hold.
  const aligned = JSON.stringify(summarySentences(draft.summary)) === JSON.stringify(incidentSentences(base.reading))
  // A new record: every report's legal steps count from the incident on, whatever the order they are added in.
  const fromIncident = { date: draft.dateStart, what: 'the incident' }
  for (const r of inOrderPublished(reports.filter((x) => x !== base))) {
    const att = attachToRecord(draft, {
      reading: withEveryAgency(r.reading),
      model: r.model,
      article: r.article,
      leadId,
      today,
      newId: input.newId,
      supportedSentences: supportedHere(r, leadId, base, aligned),
      keepLevel: true,
      stepsFrom: fromIncident,
    })
    if (att.draft.sources.length === draft.sources.length) {
      added.push({ id: r.id, source: null, readInFull: r.readInFull, changes: att.citesArticle ? ['The record cites it already.'] : att.skipped })
      continue
    }
    draft = att.draft
    const n = draft.sources.length
    const source = draft.sources[n - 1]!
    if (r.readInFull) counted.push(source)
    else notes.push(headlineOnlyNote(n, source, r))
    added.push({ id: r.id, source: n, readInFull: r.readInFull, changes: att.changes })
    skipped.push(...att.skipped)
  }
  draft = structuredClone(draft)
  const headlines = added.filter((a) => a.source && !a.readInFull).length
  const level = levelFromReports(draft, was, counted, headlines)
  if (level) notes.push(level.line)
  addNotes(draft, notes)
  const others = added.filter((a) => a.source && a.source > 1)
  const filled = [
    ...built.filled,
    ...(others.length
      ? [
          `Sources: ${others.length === 1 ? 'one other report' : `${inWords(others.length)} other reports`} of this incident, each added with what it reports (${others
            .map((a) => `[${a.source}]${a.readInFull ? '' : ', from its headline only'}`)
            .join('; ')}).`,
        ]
      : []),
    ...(level?.raised ? [level.line] : []),
  ]
  // A city a later report gives (attachToRecord) has no map position: the place was looked up for the first report's.
  const cityLater = !built.draft.city && draft.city
  const empty = [
    ...built.empty.filter((e) => !(cityLater && e === NO_CITY)),
    ...(cityLater ? [`Map position: none, so the map shows it by state; the city, ${draft.city}, is from a later report.`] : []),
    ...(level && !level.raised ? [level.line] : []),
    ...skipped,
  ]
  return { draft, filled, missing: built.missing, empty, reports: added }
}

/**
 * Every report of the lead's incident added to the record it reports, in the
 * order they were published, each cited on the summary sentences the scan
 * found it reports when it compared it with that record. With one report it
 * is attachToRecord()'s.
 */
export function attachGroup(
  current: IncidentDraftInput,
  input: {
    reports: readonly LeadReport[]
    recordId: string
    leadId: string
    today: string
    newId?: () => string
    /** Reports added but not counted as independent reporting: copies or reprints of another source (a prepared update, ./update-proposal.ts). */
    notCounted?: readonly string[]
    /** How the editor notes name where each report came from (attachToRecord's noteLabel). */
    noteLabel?: string
  },
): Attachment & { reports: ReportAdded[] } {
  const { reports, recordId, leadId, today } = input
  const notCounted = new Set(input.notCounted ?? [])
  const attach = (draft: IncidentDraftInput, r: LeadReport, group?: { stepsFrom: { date: string; what: string } }) =>
    attachToRecord(draft, {
      reading: group ? withEveryAgency(r.reading) : r.reading,
      model: r.model,
      article: r.article,
      leadId,
      today,
      newId: input.newId,
      supportedSentences: r.reading.match?.incident_id === recordId ? r.reading.match.supported_sentences : undefined,
      noteLabel: input.noteLabel,
      ...(group ? { keepLevel: true, stepsFrom: group.stepsFrom } : {}),
    })
  // One report counts by attachToRecord's own rule; one that must not count is added as one of a group, which counts only those that do.
  if (reports.length <= 1 && !reports.some((r) => notCounted.has(r.id))) {
    const only = reports[0]
    if (!only) return { draft: structuredClone(current), changes: [], skipped: [], publicNote: '', citesArticle: false, statusChanged: false, reports: [] }
    const att = attach(current, only)
    const grew = att.draft.sources.length > current.sources.length
    return { ...att, reports: [{ id: only.id, source: grew ? att.draft.sources.length : null, readInFull: only.readInFull, changes: att.changes }] }
  }
  let draft = current
  const added: ReportAdded[] = []
  const changes: string[] = []
  const skipped: string[] = []
  const said: string[] = []
  const counted: SourceInput[] = [...current.sources]
  const notes: string[] = []
  let cites = true
  // Each report's legal steps count from the record's latest as it stands, as for one added alone.
  const stepsFrom = stepWindow(current)
  for (const r of inOrderPublished(reports)) {
    const att = attach(draft, r, { stepsFrom })
    cites &&= att.citesArticle
    const grew = att.draft.sources.length > draft.sources.length
    if (grew) {
      const n = att.draft.sources.length
      const source = att.draft.sources[n - 1]!
      if (r.readInFull && !notCounted.has(r.id)) counted.push(source)
      else if (!r.readInFull) notes.push(headlineOnlyNote(n, source, r))
    }
    added.push({ id: r.id, source: grew ? att.draft.sources.length : null, readInFull: r.readInFull, changes: att.changes })
    changes.push(...att.changes)
    skipped.push(...att.skipped)
    if (att.publicNote) said.push(att.publicNote.replace(/\.$/, ''))
    draft = att.draft
  }
  draft = structuredClone(draft)
  const level = levelFromReports(draft, current.verificationLevel, counted, added.filter((a) => a.source && !a.readInFull).length, counted.slice(current.sources.length))
  if (level?.raised) {
    changes.push(level.line)
    if (level.said) said.push(level.said)
  } else if (level) skipped.push(level.line)
  if (level) notes.push(level.line)
  addNotes(draft, notes)
  return {
    draft,
    changes,
    skipped,
    publicNote: said.length ? `${said.join('. ')}.`.slice(0, 300) : '',
    citesArticle: cites,
    statusChanged: draft.legalStatus !== current.legalStatus,
    reports: added,
  }
}
