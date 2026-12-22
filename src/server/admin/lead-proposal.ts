/**
 * What the leads inbox puts to the reviewer for a lead the morning news scan
 * has read (DECISIONS.md, item 90: "everything must be filled in, and the
 * reviewer's job at most is to read through it and vote on it"). One of:
 *
 *  - a complete record, built from the reading exactly as the scan builds the
 *    records it publishes (buildAutoRecord() in src/server/jobs/news/autopublish.ts),
 *    after any field the reading lacks is filled in here: from the reading
 *    itself, from the article, or from the project's own records of the same city;
 *  - the article added to the record it reports on: another report of a
 *    recorded incident (duplicate), or a new development in a recorded case
 *    (update), with the legal step it reports;
 *  - closing the lead, with the scan's reason.
 *
 * Pure functions, unit-tested (tests/unit/lead-proposal.test.ts). The data
 * comes from, and the vote is carried out by, src/server/admin/leads.ts.
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  INCIDENT_TYPE_META,
  INCLUSION_START_DATE,
  LEGAL_EVENT_META,
  LEGAL_STATUS_META,
  SEVERITY_META,
  type DatePrecision,
  type IncidentType,
  type LegalStatus,
  type LocationPrecision,
  type Severity,
  type TargetType,
  type WorkflowStatus,
} from '@/db/enums'
import { formatDate, todayIso } from '@/lib/format'
import type { StoredAssessment } from '@/lib/news-assessment'
import { stateByCode, stateByFips } from '@/lib/states'
import { incidentDraftInput, type IncidentDraftInput } from '@/lib/validation'
import { buildAutoRecord, namesIn, publicSentences } from '@/server/jobs/news/autopublish'
import { normalizeUrl } from '@/server/jobs/news/parse'

/** The article behind a lead, as the scan found it. */
export type LeadArticle = { url: string; headline: string; outlet: string | null; publishedAt: Date | null }

/** The prefix of the reason the news scan gives a lead it closes by itself. */
export const AUTO_CLOSED_REASON_PREFIX = 'Closed automatically by the news scan: '

function validIso(v: string | null | undefined): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000)
}

const fold = (s: string | null | undefined) => (s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase()

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

function outletName(article: LeadArticle): string {
  return article.outlet?.trim() || hostOf(article.url) || 'a news report'
}

// ---------------------------------------------------------------------------
// Filling in what a reading lacks
// ---------------------------------------------------------------------------

/** The least harm each type of incident involves: the severity of a reading that gives none. */
const TYPE_SEVERITY: Record<IncidentType, Severity> = { HOM: 5, MASS: 4, ASLT: 3, PLOT: 3, ARSN: 2, VAND: 2, DESC: 2, THRT: 1, HARS: 1, OFCL: 1, SCHL: 1, EMPL: 1 }

export function severityFor(types: readonly IncidentType[]): Severity {
  return types.reduce<Severity>((most, t) => (TYPE_SEVERITY[t] > most ? TYPE_SEVERITY[t] : most), 1)
}

const TYPE_PHRASE: Record<IncidentType, string> = {
  HOM: 'a homicide',
  ASLT: 'a physical assault',
  THRT: 'a threat',
  HARS: 'harassment',
  VAND: 'vandalism',
  ARSN: 'an arson or explosive attack',
  DESC: 'desecration',
  MASS: 'a mass-casualty attack',
  PLOT: 'a disrupted plot',
  OFCL: 'official misconduct',
  SCHL: 'school or campus bullying',
  EMPL: 'a workplace incident',
}

const TARGET_PHRASE: Record<TargetType, string> = {
  individual: 'against a person',
  multiple_individuals: 'against several people',
  mosque_islamic_center: 'at a mosque or Islamic center',
  school: 'at a school',
  business: 'at a business',
  home: 'at a home',
  vehicle: 'involving a vehicle',
  other: '',
}

/** A sentence for each legal status, saying "alleged" of anyone accused and naming no one. */
const STATUS_SENTENCE: Partial<Record<LegalStatus, string>> = {
  under_investigation: 'Authorities said they were investigating.',
  suspect_identified: 'Authorities said they had identified an alleged perpetrator.',
  arrested: 'An alleged perpetrator was arrested.',
  charged: 'An alleged perpetrator was charged.',
  in_court: 'The case against the alleged perpetrator is before a court.',
  convicted: 'A defendant was convicted.',
  acquitted: 'A defendant was acquitted.',
  dismissed: 'The charges were dismissed.',
  plea_deal: 'A defendant entered a plea agreement.',
  deferred: 'Prosecution or judgment was deferred.',
  sentenced: 'A defendant was sentenced.',
  no_arrest: 'Authorities said no arrest had been made.',
  suspect_deceased: 'The suspect died before trial.',
  not_prosecuted: 'Prosecutors declined to bring charges.',
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()
const ucfirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function listOf(items: string[]): string {
  return items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

type Fields = { types: IncidentType[]; target: TargetType; city: string | null; stateName: string }

/** A factual, name-free title from the record's fields, at most 110 characters. */
export function fieldTitle(f: Fields): string {
  const what = INCIDENT_TYPE_META[f.types[0]!].label
  const place = f.city ? `${f.city}, ${f.stateName}` : f.stateName
  const options = [`${what} ${TARGET_PHRASE[f.target]} in ${place}`, `${what} in ${place}`, `${what} in ${f.stateName}`].map(squash)
  return options.find((s) => s.length <= 110) ?? options[2]!.slice(0, 110)
}

/** Name-free sentences from the record's fields, for a reading with no public summary. */
export function fieldSentences(f: Fields & { date: string | null; precision: DatePrecision; outlet: string; status: LegalStatus | null; articleDate: string | null }): string[] {
  const what = ucfirst(listOf(Array.from(new Set(f.types)).map((t) => TYPE_PHRASE[t])))
  // "Vandalism at a mosque or Islamic center in Testville, Michigan, on October 20, 2026, was reported by …"
  let first = `${what} ${TARGET_PHRASE[f.target]} in ${f.city ? `${f.city}, ${f.stateName},` : f.stateName}`
  if (f.date) first += ` ${f.precision === 'day' ? 'on' : 'in'} ${formatDate(f.date, f.precision, 'long')},`
  first = squash(`${first} was reported by ${f.outlet}.`)
  const second = (f.status && STATUS_SENTENCE[f.status]) || (f.articleDate ? `${ucfirst(f.outlet)} published the report on ${formatDate(f.articleDate, 'day', 'long')}.` : null)
  return second ? [first, second] : [first]
}

export type Completion = {
  /** The reading with every field a record needs, ready for buildAutoRecord(); null without a state or an incident type. */
  reading: StoredAssessment | null
  /** What was filled in, and from where, in plain words for the reviewer. */
  filled: string[]
  /** What stops the record being approved as it is. */
  missing: string[]
}

/**
 * The reading, with every field a record needs. A field the reading lacks is
 * filled from the reading itself (severity from the incident type, the
 * "target selection" indicator from a mosque target), from the article (its
 * date), or written from the fields (a title and summary that name no one).
 * `fallback` gives the state and types of the record an article is added to.
 */
export function completeReading(a: StoredAssessment, ctx: { article: LeadArticle; today: string; fallback?: { stateFips: string; incidentTypes: IncidentType[] } }): Completion {
  const filled: string[] = []
  const missing: string[] = []
  const articleDate = ctx.article.publishedAt ? todayIso(ctx.article.publishedAt) : null
  const outlet = outletName(ctx.article)

  // When.
  const stated = validIso(a.incident_date)
  let date = stated && stated <= ctx.today ? stated : null
  let precision: DatePrecision = (date && a.date_precision) || 'day'
  const dated = !!date
  if (!date) {
    date = articleDate && articleDate <= ctx.today ? articleDate : ctx.today
    precision = 'day'
    filled.push(
      articleDate && date === articleDate
        ? `Date: ${formatDate(date)}, the day the article was published; it does not say when the incident happened.`
        : `Date: ${formatDate(date)}, the day it was read; the article gives no date.`,
    )
  } else if (!a.date_precision) filled.push('Date precision: the exact day, as the reading gives none.')
  if (date < INCLUSION_START_DATE) missing.push(`It happened before ${formatDate(INCLUSION_START_DATE, 'day', 'long')}, outside the inclusion window.`)

  // Where and what.
  const state = (a.state_code ? stateByCode(a.state_code) : undefined) ?? (ctx.fallback ? stateByFips(ctx.fallback.stateFips) : undefined)
  if (!state) missing.push('The article does not say where in the United States it happened.')
  const types = a.incident_types.length ? a.incident_types : (ctx.fallback?.incidentTypes ?? [])
  if (!types.length) missing.push('The article does not say what happened: no incident type.')
  let target = a.target_type
  if (!target) {
    target = 'other'
    filled.push('Target: Other, as the article does not say what was targeted.')
  }
  let bias = a.bias_indicators
  if (!bias.length && target === 'mosque_islamic_center') {
    bias = ['target_selection']
    filled.push('Bias indicator: target selection, as the target is a mosque or Islamic center.')
  }
  if (!bias.length) missing.push('The article states no anti-Muslim element (inclusion criterion 2).')
  let severity: Severity | null = a.severity ?? null
  if (!severity && types.length) {
    severity = severityFor(types)
    filled.push(`Severity: ${severity} (${SEVERITY_META[severity].label.toLowerCase()}), the usual level for ${listOf(types.map((t) => INCIDENT_TYPE_META[t].label.toLowerCase()))}; the reading gives none.`)
  }

  // The legal status, and the date of the step behind it.
  const status = a.legal_status
  let stepDate = a.legal_status_date ?? null
  if (status && status !== 'unknown') {
    const given = validIso(stepDate)
    if (!given || given < date || given > ctx.today) {
      stepDate = articleDate && articleDate >= date && articleDate <= ctx.today ? articleDate : date
      filled.push(
        `Date of the legal step (${LEGAL_STATUS_META[status].label.toLowerCase()}): ${formatDate(stepDate)}, ${stepDate === articleDate ? 'the day the article was published' : 'the date of the incident'}; the article does not say when.`,
      )
    }
  }

  // The public text: the reading's, written to be published and naming no one; otherwise written from the fields.
  let title = a.public_title?.trim() ?? ''
  let sentences = publicSentences(a.public_summary)
  if (a.person_names?.length && namesIn([title, ...sentences], a.person_names).length) {
    title = ''
    sentences = []
    filled.push('Title and summary: written from the record’s fields, as the scan’s text for publishing named a person.')
  }
  if (!state || !types.length) return { reading: null, filled, missing }
  const fields: Fields = { types, target, city: a.city?.trim() || null, stateName: state.name }
  if (!title || title.length > 110) {
    if (title) filled.push('Title: written from the record’s fields, as the scan’s title is over 110 characters.')
    else if (!filled.some((f) => f.startsWith('Title and summary'))) filled.push('Title: written from the record’s fields; the reading has none to publish.')
    title = fieldTitle(fields)
  }
  if (!sentences.length) {
    sentences = fieldSentences({ ...fields, date: dated ? date : null, precision, outlet, status, articleDate })
    if (!filled.some((f) => f.startsWith('Title and summary'))) filled.push('Summary: written from the record’s fields; the reading has none to publish.')
  }

  return {
    reading: {
      ...a,
      incident_date: date,
      date_precision: precision,
      state_code: state.code,
      incident_types: types,
      target_type: target,
      bias_indicators: bias,
      severity,
      legal_status: status,
      legal_status_date: stepDate,
      person_names: a.person_names ?? [],
      public_title: title,
      public_summary: sentences,
    },
    filled,
    missing,
  }
}

// ---------------------------------------------------------------------------
// Place: the project's own records of the same city
// ---------------------------------------------------------------------------

export type PlaceRow = { id: string; lat: number | null; lng: number | null; countyFips: string | null; locationPrecision: LocationPrecision }
export type Place = { coords: { lat: number; lng: number; from: string } | null; county: { fips: string; from: string } | null }

function commonest<T>(items: { key: string; value: T; from: string }[]): { value: T; from: string } | null {
  const tally = new Map<string, { value: T; from: string; n: number }>()
  for (const i of items) {
    const t = tally.get(i.key)
    if (t) t.n += 1
    else tally.set(i.key, { value: i.value, from: i.from, n: 1 })
  }
  let best: { value: T; from: string; n: number } | null = null
  for (const t of tally.values()) if (!best || t.n > best.n) best = t
  return best ? { value: best.value, from: best.from } : null
}

/**
 * Where the project's other records of a city put it: the commonest position
 * among those placed at the city (its centroid), and the commonest county.
 * `rows` are the records of the same city and state, most recent first.
 */
export function placeFromRecords(rows: readonly PlaceRow[]): Place {
  const coords = commonest(
    rows
      .filter((r) => r.locationPrecision === 'city' && r.lat !== null && r.lng !== null)
      .map((r) => ({ key: `${r.lat},${r.lng}`, value: { lat: r.lat!, lng: r.lng! }, from: r.id })),
  )
  const county = commonest(rows.filter((r) => r.countyFips).map((r) => ({ key: r.countyFips!, value: r.countyFips!, from: r.id })))
  return { coords: coords ? { ...coords.value, from: coords.from } : null, county: county ? { fips: county.value, from: county.from } : null }
}

// ---------------------------------------------------------------------------
// A new record
// ---------------------------------------------------------------------------

export type BuiltRecord = {
  /** Null when the reading cannot make a record: it gives no state or no incident type. */
  draft: IncidentDraftInput | null
  filled: string[]
  /** What stops it being approved as it is. */
  missing: string[]
  /** Optional fields left empty, so the reviewer knows. */
  empty: string[]
}

/**
 * The complete record for a lead, built by buildAutoRecord() from the reading
 * completed above, placed from the project's records of the same city, with
 * editor notes saying where it came from.
 */
export function buildLeadRecord(input: {
  reading: StoredAssessment
  model: string | null
  article: LeadArticle
  leadId: string
  today: string
  place?: Place | null
  newId?: () => string
}): BuiltRecord {
  const c = completeReading(input.reading, { article: input.article, today: input.today })
  if (!c.reading) return { draft: null, filled: c.filled, missing: c.missing, empty: [] }
  let built: IncidentDraftInput
  try {
    built = buildAutoRecord({ assessment: c.reading, model: input.model ?? 'the model', article: input.article, leadId: input.leadId, today: input.today, newId: input.newId })
  } catch (err) {
    const issue = (err as { issues?: { path: PropertyKey[]; message: string }[] }).issues?.[0]
    const why = issue ? `${issue.path.join('.')}: ${issue.message}` : (err as Error).message
    return { draft: null, filled: c.filled, missing: [...c.missing, `The record would not pass validation (${why}).`], empty: [] }
  }
  const filled = [...c.filled]
  const empty: string[] = []
  let { lat, lng, countyFips } = built
  if (built.city) {
    const p = input.place
    if (p?.coords) {
      lat = p.coords.lat
      lng = p.coords.lng
      filled.push(`Map position: the center of ${built.city}, as in ${p.coords.from}.`)
    } else empty.push(`Map position: none, so the map shows it by state; no other record places ${built.city}.`)
    if (p?.county) {
      countyFips = p.county.fips
      filled.push(`County: ${p.county.fips} (FIPS), as in ${p.county.from}.`)
    } else empty.push(`County: none; no other record of ${built.city} gives it.`)
  } else empty.push('City and map position: none, as the article names only the state.')
  const notes = [
    `Drafted from lead ${input.leadId}, from the news scan’s reading (${input.model ?? 'the model'}) of the article, for an editor to read and vote on in the leads inbox.`,
    `Article: ${input.article.url}`,
    `The scan’s reading, for editors: ${input.reading.summary} Why: ${input.reading.reason}`,
    filled.length ? `Filled in automatically: ${filled.join(' ')}` : null,
  ]
  const draft = incidentDraftInput.parse({ ...built, lat, lng, countyFips, editorNotes: notes.filter(Boolean).join('\n') })
  return { draft, filled, missing: c.missing, empty }
}

// ---------------------------------------------------------------------------
// The article added to a record it reports on
// ---------------------------------------------------------------------------

export type Attachment = {
  /** The record's working copy with the article added. */
  draft: IncidentDraftInput
  /** What changes, in plain words; empty when the record has it all already. */
  changes: string[]
  /** What the article reports that is not added, and why. */
  skipped: string[]
  /** One line for the public change log, when the update is published. */
  publicNote: string
  citesArticle: boolean
  /** The legal status moves on; the summary, which is not rewritten, may describe the earlier stage. */
  statusChanged: boolean
}

/** Distinct outlets (by web address) among a record's news sources. */
export function newsOutlets(sources: IncidentDraftInput['sources']): number {
  return new Set(sources.filter((s) => s.sourceType === 'news').map((s) => hostOf(s.url) ?? s.url)).size
}

/**
 * The record with the article as a further source (unless it cites it
 * already, when nothing changes: it was written from it); with the legal step
 * the article reports, when the record lacks it and the article dates it no
 * earlier than the record's latest; with a hate-crime charge it reports; and
 * independently reported (V2) once two outlets report it, as the owner decided
 * for the news scan's own additions. The source and legal event are those
 * buildAutoRecord() makes of the article.
 */
export function attachToRecord(
  current: IncidentDraftInput,
  input: { reading: StoredAssessment; model: string | null; article: LeadArticle; leadId: string; today: string; newId?: () => string },
): Attachment {
  const draft: IncidentDraftInput = structuredClone(current)
  const changes: string[] = []
  const skipped: string[] = []
  const said: string[] = []
  const c = completeReading(input.reading, { article: input.article, today: input.today, fallback: { stateFips: current.stateFips, incidentTypes: current.incidentTypes } })
  let built: IncidentDraftInput | null = null
  try {
    if (c.reading) built = buildAutoRecord({ assessment: c.reading, model: input.model ?? 'the model', article: input.article, leadId: input.leadId, today: input.today, newId: input.newId ?? randomUUID })
  } catch {
    built = null
  }
  // A record that cites the article already was written from it: it is a duplicate, and nothing changes.
  const key = normalizeUrl(input.article.url) ?? input.article.url
  if (current.sources.some((s) => (normalizeUrl(s.url) ?? s.url) === key)) return { draft, changes, skipped, publicNote: '', citesArticle: true, statusChanged: false }
  if (!built) return { draft, changes, skipped: ['The article could not be made into a source.'], publicNote: '', citesArticle: false, statusChanged: false }

  const source = built.sources[0]!
  draft.sources = [...draft.sources, source]
  const sourceId = source.id
  changes.push(`Adds the article as source [${draft.sources.length}]: ${source.outlet}, “${source.title}”.`)
  said.push(`added a report from ${source.outlet}`)

  // A legal step the record has already is nothing new: not added, and not mentioned.
  const event = built.legalEvents[0]
  const status = c.reading?.legal_status ?? null
  if (event && status && status !== 'unknown' && status !== current.legalStatus && !current.legalEvents.some((e) => e.eventType === event.eventType)) {
    const statedDate = validIso(input.reading.legal_status_date)
    const latest = current.legalEvents.reduce<string | null>((m, e) => (!m || e.date > m ? e.date : m), null)
    const label = LEGAL_STATUS_META[status].label
    const step = `The article’s legal step, “${LEGAL_EVENT_META[event.eventType].label}”, is not added`
    if (!statedDate || statedDate > input.today) {
      skipped.push(`${step}: the article does not say when it happened.`)
    } else if (latest && statedDate < latest) {
      skipped.push(`${step}: it is dated ${formatDate(statedDate)}, before the record’s latest legal event.`)
    } else {
      draft.legalEvents = [...draft.legalEvents, { ...event, date: statedDate, sourceId }]
      draft.legalStatus = status
      changes.push(`Legal status: ${LEGAL_STATUS_META[current.legalStatus ?? 'unknown'].label} → ${label}, ${formatDate(statedDate)}, citing the article.`)
      said.push(`updated the legal status to ${label.toLowerCase()}`)
    }
  }

  if (input.reading.hate_crime_charged === 'yes' && current.hateCrimeCharged !== 'yes') {
    draft.hateCrimeCharged = 'yes'
    if (!draft.biasIndicators.includes('hate_crime_charge')) draft.biasIndicators = [...draft.biasIndicators, 'hate_crime_charge']
    changes.push('Hate-crime charge: yes, as the article reports.')
    said.push('recorded the hate-crime charge')
  }

  if ((current.verificationLevel === 'V0' || current.verificationLevel === 'V1') && newsOutlets(draft.sources) >= 2) {
    draft.verificationLevel = 'V2'
    changes.push(`Verification: ${current.verificationLevel} → V2 (independently reported), as two outlets now report it.`)
    said.push('marked it independently reported (V2)')
  }

  if (changes.length) {
    const line = `Lead ${input.leadId} (${input.article.url}): ${changes.join(' ')}`
    if (draft.editorNotes.length + line.length < 19_000) draft.editorNotes = draft.editorNotes ? `${draft.editorNotes}\n${line}` : line
  }
  const publicNote = said.length ? `${ucfirst(listOf(said))}.`.slice(0, 300) : ''
  return { draft, changes, skipped, publicNote, citesArticle: false, statusChanged: draft.legalStatus !== current.legalStatus }
}

// ---------------------------------------------------------------------------
// Which of the three to propose
// ---------------------------------------------------------------------------

/** A record that may be the incident the article reports, or the case it updates. */
export type RecordMatch = {
  id: string
  title: string
  dateStart: string
  datePrecision: DatePrecision
  city: string | null
  stateFips: string
  incidentTypes: IncidentType[]
  workflowStatus: WorkflowStatus
  /** On the public site, in some revision. */
  live: boolean
  /** Its public version was published by the news scan, with no editor's review. */
  autoPublished: boolean
  /** It cites the lead's article already. */
  citesArticle: boolean
  /** Similarity of its title and summary to the reading's text, 0 to 1 (trigram). */
  textScore: number
}

export type Suggestion =
  | { kind: 'record'; nearby: RecordMatch[] }
  | { kind: 'attach'; decision: 'update' | 'duplicate'; match: RecordMatch; why: string; nearby: RecordMatch[] }
  | { kind: 'close'; reason: string }

function sameCity(a: StoredAssessment, m: RecordMatch): boolean {
  return !!a.city && !!m.city && fold(a.city) === fold(m.city) && stateByCode(a.state_code ?? '')?.fips === m.stateFips
}

const sameType = (a: StoredAssessment, m: RecordMatch) => a.incident_types.some((t) => m.incidentTypes.includes(t))
const daysApart = (a: StoredAssessment, m: RecordMatch) => (validIso(a.incident_date) ? Math.abs(daysBetween(a.incident_date!, m.dateStart)) : null)

/** Best first: cites the article, same city, same type, similar text, nearest in time. */
export function rankMatches(a: StoredAssessment, matches: readonly RecordMatch[]): RecordMatch[] {
  const key = (m: RecordMatch) => [m.citesArticle ? 1 : 0, sameCity(a, m) ? 1 : 0, sameType(a, m) ? 1 : 0, Math.round(m.textScore * 100), -(daysApart(a, m) ?? 9999)]
  return [...matches].sort((x, y) => {
    const kx = key(x)
    const ky = key(y)
    for (let i = 0; i < kx.length; i++) if (kx[i] !== ky[i]) return ky[i]! - kx[i]!
    return x.id.localeCompare(y.id)
  })
}

/** Close enough to be the same incident: same city and type within three days, or nearly the same words in the same state within a week. */
export function sameIncident(a: StoredAssessment, m: RecordMatch): boolean {
  if (m.citesArticle) return true
  const days = daysApart(a, m)
  if (days === null) return false
  if (sameCity(a, m) && sameType(a, m) && days <= 3) return true
  return stateByCode(a.state_code ?? '')?.fips === m.stateFips && m.textScore >= 0.45 && days <= 7
}

/** Why a record was matched, in a few words. */
export function matchWhy(a: StoredAssessment, m: RecordMatch): string {
  if (m.citesArticle) return 'It already cites this article.'
  const days = daysApart(a, m)
  const bits = [sameCity(a, m) ? 'same city' : null, sameType(a, m) ? 'same type of incident' : null, days === null ? null : days === 0 ? 'same day' : `${days} day${days === 1 ? '' : 's'} apart`, m.textScore >= 0.3 ? 'similar wording' : null].filter(Boolean)
  return bits.length ? `${ucfirst(bits.join(', '))}.` : 'Same state.'
}

/**
 * What to put to the reviewer. Not relevant: close it. A record that cites the
 * article: a duplicate. A case update: added to the best-matching record, or a
 * new record of the incident when none matches. A new incident: added to a
 * record that is the same incident, or a new record.
 */
export function suggest(a: StoredAssessment, matches: readonly RecordMatch[]): Suggestion {
  if (a.relevance === 'not_relevant') return { kind: 'close', reason: a.reason }
  const ranked = rankMatches(a, matches)
  const others = (m: RecordMatch) => ranked.filter((r) => r.id !== m.id)
  const cited = ranked.find((m) => m.citesArticle)
  if (cited) return { kind: 'attach', decision: 'duplicate', match: cited, why: matchWhy(a, cited), nearby: others(cited) }
  if (a.relevance === 'case_update') {
    const best = ranked[0]
    return best ? { kind: 'attach', decision: 'update', match: best, why: matchWhy(a, best), nearby: others(best) } : { kind: 'record', nearby: [] }
  }
  const same = ranked.find((m) => sameIncident(a, m))
  return same ? { kind: 'attach', decision: 'duplicate', match: same, why: matchWhy(a, same), nearby: others(same) } : { kind: 'record', nearby: ranked }
}

// ---------------------------------------------------------------------------
// What the reviewer read
// ---------------------------------------------------------------------------

/** A draft's content without its random ids, today's date or private notes: two builds that say the same thing match. */
export function draftContent(d: IncidentDraftInput) {
  const n = new Map(d.sources.map((s, i) => [s.id, i + 1]))
  const { editorNotes: _notes, sources, legalEvents, statements, ...rest } = d
  return {
    ...rest,
    sources: sources.map(({ id: _id, accessedDate: _accessed, ...s }) => s),
    legalEvents: legalEvents.map(({ id: _id, sourceId, ...e }) => ({ ...e, source: n.get(sourceId) ?? null })),
    statements: statements.map(({ id: _id, sourceId, ...s }) => ({ ...s, source: n.get(sourceId) ?? null })),
  }
}

/** A short fingerprint of what the reviewer was shown, so a vote applies only to what they read. */
export function fingerprint(content: unknown): string {
  return createHash('sha256').update(JSON.stringify(content)).digest('hex').slice(0, 32)
}

/** The reason a rejected lead is closed with when the editor writes none: the scan's, if it judged the article not relevant. */
export function defaultRejectReason(a: Pick<StoredAssessment, 'relevance' | 'reason'>): string {
  if (a.relevance === 'not_relevant') return a.reason
  return `Rejected in the leads inbox; the scan had read it as ${a.relevance === 'case_update' ? 'an update on a known case' : 'a possible new incident'}.`
}

/** A lead the news scan closed by itself: out of scope, by its account, with its reason. */
export function isAutoClosed(lead: { status: string; triagedBy: string | null; triageReason: string | null }, newsScanActorId: string): boolean {
  return lead.status === 'out_of_scope' && lead.triagedBy === newsScanActorId && !!lead.triageReason?.startsWith(AUTO_CLOSED_REASON_PREFIX)
}
