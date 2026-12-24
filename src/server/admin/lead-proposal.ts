/**
 * What the leads inbox puts to the reviewer for a lead the morning news scan
 * has read (DECISIONS.md, item 92: "everything must be filled in, and the
 * reviewer's job at most is to read through it and vote on it"). One of:
 *
 *  - a complete record, built from the reading exactly as the scan builds the
 *    records it publishes (buildAutoRecord() in src/server/jobs/news/autopublish.ts),
 *    then given the rest of what the reading holds that an editor's record
 *    carries (item 94: the end date, casualties, damage, who did it, the
 *    people charged, the investigating agencies, the official findings of
 *    bias as dated events (item 97), every dated legal step and the
 *    statements), after any field the reading lacks is
 *    filled in here: from the reading itself, from the article, or from the
 *    project's own records of the same city;
 *  - the article added to the record it reports on (the one the scan matched
 *    it to, leads.matched_incident_id, else the closest): another report of a
 *    recorded incident (duplicate), or a new development in a recorded case
 *    (update), with what it adds; independently reported (V2) by the same
 *    count of outlets the scan uses for its own additions (item 93,
 *    src/lib/news-sources.ts: one per registered domain, a wire story once);
 *  - closing the lead, with the scan's reason.
 *
 * Pure functions, unit-tested (tests/unit/lead-proposal.test.ts). The data
 * comes from, and the vote is carried out by, src/server/admin/leads.ts.
 */
import { createHash, randomUUID } from 'node:crypto'
import {
  CHARGED_OR_LATER,
  EVENT_FINDING,
  FINDING_EVENTS,
  INCIDENT_TYPE_META,
  INCLUSION_START_DATE,
  LEGAL_EVENT_META,
  LEGAL_STATUS_EVIDENCE,
  LEGAL_STATUS_META,
  OFFICIAL_FINDING_META,
  PERPETRATOR_TYPE_META,
  SEVERITY_META,
  TARGET_ATTRIBUTES,
  TARGET_ATTRIBUTE_META,
  isFindingEvent,
  type DatePrecision,
  type IncidentType,
  type LeadSource,
  type LegalEventType,
  type LegalStatus,
  type LocationPrecision,
  type Severity,
  type SourceType,
  type TargetType,
  type VerificationLevel,
  type WorkflowStatus,
} from '@/db/enums'
import { formatDate, plural, todayIso } from '@/lib/format'
import { BACKFILL_TAG } from '@/lib/inclusion'
import { AUTO_CLOSED_REASON_PREFIX, autoCloseReason, autoClosedTriageReason, type StoredAssessment } from '@/lib/news-assessment'
import { independentOutlets } from '@/lib/news-sources'
import { latestFinding, officialFinding, withOfficialFinding } from '@/lib/official-finding'
import { stateByCode, stateByFips } from '@/lib/states'
import {
  incidentDraftInput,
  legalEventInput,
  statementInput,
  wordCount,
  type IncidentDraftInput,
  type LegalEventInput,
  type SourceInput,
  type StatementInput,
} from '@/lib/validation'
import { splitSentences } from '@/lib/summary'
import {
  agencyList,
  agencyName,
  buildAutoRecord,
  chargeSteps,
  citeSentences,
  eventFor,
  namesIn,
  namesPerson,
  newSource,
  publicSentences,
  readingFindings,
} from '@/server/jobs/news/autopublish'
import { normalizeUrl } from '@/server/jobs/news/parse'

/** The article behind a lead, as the scan found it and its page gives it. */
export type LeadArticle = {
  url: string
  headline: string
  /** The outlet as the article's page names it, else the feed's. */
  outlet: string | null
  /** The date the page gives, else the feed's. */
  publishedAt: Date | null
  /** How the scan found it: a news search, or an organization's or account's own feed (a release, a post). */
  leadSource?: LeadSource
  /** The news agency of a wire story another outlet carries ("Associated Press"): it counts as the agency's. */
  wire?: string | null
  /** The byline the page gives. */
  author?: string | null
  /** The kind of source, for one research found (a prosecutor's release, a court record): otherwise as `leadSource` implies. */
  sourceType?: SourceType | null
}

/**
 * The sources that confirm an incident occurred, as the methodology defines
 * confirmed by authorities (V3, VERIFICATION_META): a police statement, a
 * prosecutor's release, a court record, each in the words a change line uses.
 * Only research finds them (src/server/jobs/research/import.ts), each read in
 * full; the scan's own sources are news, or an organization's release.
 */
export const AUTHORITY_SOURCES: Partial<Record<SourceType, string>> = { police: 'a police statement', prosecutor: 'a prosecutor’s release', court_record: 'a court record' }

/** "a prosecutor’s release" → "the prosecutor’s release". */
export const theSource = (authority: string) => authority.replace(/^an? /, 'the ')

/** The line saying a record is now confirmed by authorities, from the official source given. */
export function confirmedLine(was: VerificationLevel, source: Pick<SourceInput, 'sourceType' | 'outlet'>): string {
  return `Verification: ${was} → V3 (confirmed by authorities), as ${AUTHORITY_SOURCES[source.sourceType]} read in full (${source.outlet}) reports it.`
}

export function validIso(v: string | null | undefined): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null
}

/** The earliest legal step the reading dates, its status's included, on or before `latest` (the article's date). */
export function earliestStep(a: Pick<StoredAssessment, 'legal_steps' | 'legal_status' | 'legal_status_date'>, latest: string): { date: string; type: LegalEventType } | null {
  const steps = (a.legal_steps ?? []).map((s) => ({ date: validIso(s.date), type: s.event_type }))
  if (a.legal_status && a.legal_status !== 'unknown') steps.push({ date: validIso(a.legal_status_date), type: eventFor(a.legal_status) })
  let first: { date: string; type: LegalEventType } | null = null
  for (const s of steps) if (s.date && s.date <= latest && (!first || s.date < first.date)) first = { date: s.date, type: s.type }
  return first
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

/** The article as a complete source: outlet, title, byline, address and date, and the news agency of a wire story. */
export function articleSource(article: LeadArticle, today: string, id: string = randomUUID()): SourceInput {
  const s = newSource({ url: article.url, headline: article.headline, outlet: article.outlet, publishedAt: article.publishedAt, wire: article.wire ?? null, leadSource: article.leadSource ?? 'news_monitor', sourceType: article.sourceType, today, id })
  const author = article.author?.trim()
  return author ? { ...s, author: author.slice(0, 200) } : s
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
/** Ends the text with one full stop, unless it already ends a sentence ("…as heroes." stays as it is). */
const asSentence = (s: string) => (/[.!?…]["”’)]*$/.test(s.trimEnd()) ? s.trimEnd() : `${s.trimEnd()}.`)

function listOf(items: string[]): string {
  return items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const inWords = (n: number) => NUMBER_WORDS[n] ?? String(n)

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
  /** The legal step and the official finding dated here because the reading does not say when (each has its line in `filled`). */
  undated: Undated[]
  /** The incident's date is the day the article was published, or was read, as it gives none. */
  dateGuessed: boolean
}

/**
 * A legal step, or an official finding, the article does not date: dated the
 * day the article was published, else the date of the incident, as its
 * `filled` line says (undatedLine()). A further source that dates it takes its
 * place (./lead-group.ts), and a record published without an editor has none
 * (src/server/jobs/research/publish.ts).
 */
export type Undated = {
  kind: 'step' | 'finding'
  eventType: LegalEventType
  label: string
  /** Dated the day the article was published, the date of the incident, or the day the article was read. */
  how: 'article' | 'incident' | 'read'
  date: string
  /** The day the article that reports it was published, when it gives one: it happened by then. */
  by: string | null
}

/** The line saying how an undated step or finding was dated. */
export function undatedLine(u: Pick<Undated, 'kind' | 'label' | 'how' | 'date'>): string {
  const how = u.how === 'article' ? 'the day the article was published' : u.how === 'incident' ? 'the date of the incident' : 'the day it was read'
  return u.kind === 'step'
    ? `Date of the legal step (${u.label}): ${formatDate(u.date)}, ${how}; the article does not say when.`
    : `Date of the official finding (${u.label}): ${formatDate(u.date)}, ${how}; the article does not say when authorities said it.`
}

/**
 * The reading, with every field a record needs. A field the reading lacks is
 * filled from the reading itself (severity from the incident type, the
 * "target selection" indicator from a mosque target, the date of the legal
 * step from its dated steps), from the article (its date), or written from
 * the fields (a title and summary that name no one). `fallback` gives the
 * state and types of the record an article is added to.
 */
export function completeReading(a: StoredAssessment, ctx: { article: LeadArticle; today: string; fallback?: { stateFips: string; incidentTypes: IncidentType[] } }): Completion {
  const filled: string[] = []
  const missing: string[] = []
  const undated: Undated[] = []
  const articleDate = ctx.article.publishedAt ? todayIso(ctx.article.publishedAt) : null
  const by = articleDate && articleDate <= ctx.today ? articleDate : null
  const outlet = outletName(ctx.article)

  // When. An undated incident happened by its earliest legal step the article dates (it was reported, or investigated, by
  // then), so that step's date, never a later one: else the article's date, else the day it was read.
  const stated = validIso(a.incident_date)
  let date = stated && stated <= ctx.today ? stated : null
  let precision: DatePrecision = (date && a.date_precision) || 'day'
  const dated = !!date
  if (!date) {
    // A step on the article's own date is most often dated by it: then the article's date, said as such.
    const first = earliestStep(a, by ?? ctx.today)
    const step = first && first.date < (by ?? ctx.today) ? first : null
    date = step?.date ?? (articleDate && articleDate <= ctx.today ? articleDate : ctx.today)
    precision = 'day'
    filled.push(
      step
        ? `Date: ${formatDate(date)}, the date of the earliest legal step the article gives (${LEGAL_EVENT_META[step.type].label.toLowerCase()}); it does not say when the incident happened.`
        : articleDate && date === articleDate
          ? `Date: ${formatDate(date)}, the day the article was published; it does not say when the incident happened.`
          : `Date: ${formatDate(date)}, the day it was read; the article gives no date.`,
    )
  } else if (!a.date_precision) filled.push('Date precision: the exact day, as the reading gives none.')
  // Before the inclusion window, a record only as a labelled backfill (inclusion criterion 1): tagged so (buildLeadRecord()), and labelled so on the public pages.
  if (date < INCLUSION_START_DATE)
    filled.push(`Tag: backfill, as it happened before ${formatDate(INCLUSION_START_DATE, 'day', 'long')}; inclusion criterion 1 allows an earlier record only as a labelled backfill.`)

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
  let bias = withOfficialFinding(a.bias_indicators, a.official_finding)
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

  // The legal status, and the date of the step behind it: as stated, else its dated step, else the article's date.
  const status = a.legal_status
  let stepDate = a.legal_status_date ?? null
  if (status && status !== 'unknown') {
    const inRange = (d: string | null) => !!d && d >= date && d <= ctx.today
    const given = validIso(stepDate)
    const step = (a.legal_steps ?? []).map((s) => ({ type: s.event_type, date: validIso(s.date) })).find((s) => LEGAL_STATUS_EVIDENCE[status].includes(s.type) && inRange(s.date))
    if (!inRange(given) && step) stepDate = step.date
    else if (!inRange(given)) {
      stepDate = articleDate && articleDate >= date && articleDate <= ctx.today ? articleDate : date
      const u: Undated = { kind: 'step', eventType: eventFor(status), label: LEGAL_STATUS_META[status].label.toLowerCase(), how: stepDate === articleDate ? 'article' : 'incident', date: stepDate, by }
      undated.push(u)
      filled.push(undatedLine(u))
    }
  }

  // The official finding is a dated event: its dated step, else the article's date. A police statement,
  // a prosecutor's release or a court record that states the finding is the authorities saying it, on its own date.
  let legalSteps = a.legal_steps ?? []
  const finding = a.official_finding && a.official_finding !== 'no_statement' ? a.official_finding : null
  if (finding && latestFinding([...readingFindings(a, { from: date, today: ctx.today }), ...chargeSteps(a, { from: date, today: ctx.today })]).finding !== finding) {
    const on = articleDate && articleDate >= date && articleDate <= ctx.today ? articleDate : date
    legalSteps = [...legalSteps, { event_type: FINDING_EVENTS[finding], date: on, description: '', agency: '' }]
    const label = OFFICIAL_FINDING_META[finding].label.toLowerCase()
    const authority = ctx.article.sourceType ? AUTHORITY_SOURCES[ctx.article.sourceType] : undefined
    if (authority && on === articleDate) filled.push(`Date of the official finding (${label}): ${formatDate(on)}, the date of ${theSource(authority)}, which states it.`)
    else {
      const u: Undated = { kind: 'finding', eventType: FINDING_EVENTS[finding], label, how: on === articleDate ? 'article' : 'incident', date: on, by }
      undated.push(u)
      filled.push(undatedLine(u))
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
  if (!state || !types.length) return { reading: null, filled, missing, undated, dateGuessed: !dated }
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
      legal_steps: legalSteps,
      person_names: a.person_names ?? [],
      public_title: title,
      public_summary: sentences,
    },
    filled,
    missing,
    undated,
    dateGuessed: !dated,
  }
}

// ---------------------------------------------------------------------------
// The rest of the reading: what an editor's record carries besides
// ---------------------------------------------------------------------------

const uniqueText = (items: readonly string[] | undefined, max: number) => {
  const out: string[] = []
  for (const raw of items ?? []) {
    const v = squash(raw).slice(0, max)
    if (v && !out.some((o) => fold(o) === fold(v))) out.push(v)
  }
  return out
}

const count = (n: number | null | undefined) => (typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null)

const chargedOrLater = (s: LegalStatus | null | undefined) => !!s && CHARGED_OR_LATER.includes(s)

type Step = { event_type: LegalEventType; date: string; description: string; agency?: string }

/** A step's own words, unless they name someone: then its standard wording. */
function stepDescription(s: Step, names: readonly string[]): string {
  const own = squash(s.description ?? '')
  return own && !namesIn([own], names).length ? own.slice(0, 1000) : LEGAL_EVENT_META[s.event_type].description
}

/**
 * The article's dated legal steps as legal events citing it: one per type the
 * record does not have yet, dated no earlier than `from` and no later than
 * today, each with the agency that took it. Each step left out is said. A
 * description that names someone gives way to the step's standard wording.
 * Official findings are added by findingEvents(), as changes.
 */
function legalSteps(steps: readonly Step[], ctx: { sourceId: string; from: string; fromWhat: string; today: string; have: readonly LegalEventType[]; names: readonly string[]; newId: () => string }) {
  const events: LegalEventInput[] = []
  const left: string[] = []
  const seen = new Set<LegalEventType>(ctx.have)
  for (const s of steps) {
    if (seen.has(s.event_type) || isFindingEvent(s.event_type)) continue
    const meta = LEGAL_EVENT_META[s.event_type]
    const step = `The article’s legal step, “${meta.label}”, is not added`
    const date = validIso(s.date)
    if (!date || date > ctx.today) {
      left.push(`${step}: the article does not say when it happened.`)
      continue
    }
    if (date < ctx.from) {
      left.push(`${step}: it is dated ${formatDate(date)}, before ${ctx.fromWhat}.`)
      continue
    }
    const ev = legalEventInput.safeParse({
      id: ctx.newId(),
      date,
      eventType: s.event_type,
      description: stepDescription(s, ctx.names),
      sourceId: ctx.sourceId,
      caseId: null,
      agency: agencyName(s.agency, ctx.names),
    })
    if (!ev.success) {
      left.push(`${step}: ${ev.error.issues[0]?.message ?? 'it is not valid'}.`)
      continue
    }
    events.push(ev.data)
    seen.add(s.event_type)
  }
  return { events, left }
}

/**
 * The statements the article reports, citing it: officials' always; a
 * community member's only when they speak for an organization (a private
 * person is not named without their consent or a court record); the
 * defense's once someone is charged. Each one left out is said.
 */
function statementsFrom(a: StoredAssessment, ctx: { sourceId: string; today: string; charged: boolean; have: readonly StatementInput[]; newId: () => string }) {
  const statements: StatementInput[] = []
  const left: string[] = []
  const said = (s: { quote: string | null; paraphrase: string | null }) => fold(s.quote || s.paraphrase)
  const have = new Set(ctx.have.map(said))
  for (const s of (a.statements ?? []).slice(0, 3)) {
    const speaker = squash(s.speaker ?? '')
    const organization = squash(s.organization ?? '')
    if (!speaker) continue
    if (s.statement_type === 'community' && !organization) {
      left.push('A statement by a community member who speaks for no organization is left out: a private person is not named without their consent or a court record.')
      continue
    }
    if (s.statement_type === 'defense' && !ctx.charged) {
      left.push('A statement by the defense is left out until someone is charged.')
      continue
    }
    const words = squash(s.quote ?? '')
    const quote = words && wordCount(words) <= 25 ? words : ''
    const paraphrase = squash(s.paraphrase ?? '')
    if (!quote && !paraphrase) {
      left.push(`A statement by ${speaker} is left out: its quote is over 25 words and the reading gives no paraphrase.`)
      continue
    }
    const date = validIso(s.date)
    const st = statementInput.safeParse({
      id: ctx.newId(),
      speaker: speaker.slice(0, 200),
      speakerRole: squash(s.speaker_role ?? '').slice(0, 200) || null,
      organization: organization.slice(0, 200) || null,
      statementType: s.statement_type,
      date: date && date <= ctx.today ? date : null,
      quote: quote || null,
      paraphrase: paraphrase.slice(0, 1000) || null,
      sourceId: ctx.sourceId,
    })
    if (!st.success) {
      left.push(`A statement by ${speaker} is left out: ${st.error.issues[0]?.message ?? 'it is not valid'}`)
      continue
    }
    if (have.has(said(st.data))) continue
    have.add(said(st.data))
    statements.push(st.data)
  }
  return { statements, left }
}

/**
 * The article's official findings as legal events citing it, each a change
 * in what the record says (readingFindings()), dated between the incident
 * and today, with the agency that stated it. When the article gives a finding
 * it does not date, and it changes what the record says, it is dated the day
 * the article was published (`dateIfUndated`), and that is said.
 */
function findingEvents(a: StoredAssessment, ctx: { sourceId: string; from: string; today: string; have: readonly { date: string; event_type: LegalEventType }[]; dateIfUndated: string | null; newId: () => string }) {
  const names = a.person_names ?? []
  const steps: { event_type: LegalEventType; date: string; agency: string | null; description: string; undated?: true }[] = readingFindings(a, ctx).map((f) => ({
    ...f,
    description: stepDescription((a.legal_steps ?? []).find((s) => s.event_type === f.event_type && s.date === f.date) ?? { event_type: f.event_type, date: f.date, description: '' }, names),
  }))
  const stated = a.official_finding && a.official_finding !== 'no_statement' ? a.official_finding : null
  const on = ctx.dateIfUndated
  if (stated && on && latestFinding([...ctx.have, ...steps]).finding !== stated) {
    const extra = { event_type: FINDING_EVENTS[stated], date: on, agency: null, description: LEGAL_EVENT_META[FINDING_EVENTS[stated]].description, undated: true as const }
    if (latestFinding([...ctx.have, ...steps, extra]).finding === stated) steps.push(extra)
  }
  const events: (LegalEventInput & { undated?: true })[] = []
  for (const s of steps) {
    const ev = legalEventInput.safeParse({ id: ctx.newId(), date: s.date, eventType: s.event_type, description: s.description, sourceId: ctx.sourceId, caseId: null, agency: s.agency })
    if (ev.success) events.push(s.undated ? { ...ev.data, undated: true } : ev.data)
  }
  return events
}

/** Notes for editors on what the record has no field for: the county as the article names it. */
function readingNotes(a: StoredAssessment, countyCoded: boolean): string[] {
  const notes: string[] = []
  if (a.county?.trim() && !countyCoded) notes.push(`County, as the article names it: ${squash(a.county)}.`)
  return notes
}

type Enriched = { draft: IncidentDraftInput; filled: string[]; left: string[] }

/**
 * The record built from a reading, with the rest of what the reading holds
 * (DECISIONS.md, item 94), each part citing the article: the end date, the
 * attributes of the person targeted, deaths and injuries, property damage,
 * who did it and how many, the people charged (only once charged, as the
 * methodology allows), every dated legal step with the agency that took it,
 * and the statements. The investigating agencies and the official findings
 * come with the record (buildAutoRecord()). Nothing an editor's record could
 * not hold; what is left out is said.
 */
function withRestOfReading(base: IncidentDraftInput, a: StoredAssessment, ctx: { today: string; newId: () => string }): Enriched {
  const d = structuredClone(base)
  const filled: string[] = []
  const left: string[] = []
  const sourceId = d.sources[0]!.id
  const end = validIso(a.incident_end_date)
  if (end && end > d.dateStart && end <= ctx.today) d.dateEnd = end
  d.targetAttributes = TARGET_ATTRIBUTES.filter((t) => a.target_attributes?.includes(t))
  d.deaths = count(a.deaths)
  d.injuries = count(a.injuries)
  // Severity 5 is a death; a reading that says both is not taken at its word on the count.
  if (d.severity === 5 && d.deaths === 0) d.deaths = null
  d.propertyDamage = a.property_damage ?? d.propertyDamage
  d.perpetratorType = a.perpetrator_type ?? d.perpetratorType
  d.perpetratorCount = count(a.perpetrator_count) || null

  const names = a.person_names ?? []
  // The investigating agencies are the record's already (buildAutoRecord()); one that names a person is not.
  if ((a.agencies_involved ?? []).some((x) => namesPerson(x, names))) left.push('An agency the reading lists is left out: its name names a person.')
  const steps = legalSteps(a.legal_steps ?? [], { sourceId, from: d.dateStart, fromWhat: 'the incident', today: ctx.today, have: d.legalEvents.map((e) => e.eventType), names, newId: ctx.newId })
  d.legalEvents = [...d.legalEvents, ...steps.events].sort((x, y) => x.date.localeCompare(y.date))
  left.push(...steps.left)

  const charged = uniqueText(a.charged_names, 120).slice(0, 20)
  if (charged.length && chargedOrLater(d.legalStatus)) {
    d.perpetratorNames = charged
    filled.push(
      `Named as charged: ${charged.join(', ')}, as the article reports. A suspect is named only once charged and named by authorities or in court records; check that the article says so.`,
    )
  } else if (charged.length) left.push('The people the article names as charged are left out: the record’s legal status is not charged or later.')

  const st = statementsFrom(a, { sourceId, today: ctx.today, charged: chargedOrLater(d.legalStatus), have: d.statements, newId: ctx.newId })
  d.statements = [...d.statements, ...st.statements]
  left.push(...st.left)
  return { draft: d, filled, left }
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
  /** Fields left empty, and parts of the reading left out, each with why, so the reviewer knows. */
  empty: string[]
  /** The draft's legal events dated by default, as no source says when (completeReading()), each with its id. */
  undated: UndatedEvent[]
  /** The incident's date is the day the article was published, or was read, as no source gives one. */
  dateGuessed?: boolean
}

/** An undated step or finding (Undated) as the draft holds it: the legal event's id. */
export type UndatedEvent = Undated & { id: string }

/** What the record leaves empty when its reading names only the state (a further report can fill the city: attachToRecord). */
export const NO_CITY = 'City and map position: none, as the article names only the state.'

/**
 * The complete record for a lead, built by buildAutoRecord() from the reading
 * completed above, with the rest of the reading, placed from the project's
 * records of the same city, with editor notes saying where it came from.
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
  const newId = input.newId ?? randomUUID
  const c = completeReading(input.reading, { article: input.article, today: input.today })
  if (!c.reading) return { draft: null, filled: c.filled, missing: c.missing, empty: [], undated: [] }
  let auto: IncidentDraftInput
  try {
    auto = buildAutoRecord({ assessment: c.reading, model: input.model ?? 'the model', article: input.article, leadId: input.leadId, today: input.today, newId })
    // The article as a complete source, under the same id its legal event cites: a release or a post is not a news report.
    auto = { ...auto, sources: [articleSource(input.article, input.today, auto.sources[0]!.id)] }
  } catch (err) {
    const issue = (err as { issues?: { path: PropertyKey[]; message: string }[] }).issues?.[0]
    const why = issue ? `${issue.path.join('.')}: ${issue.message}` : (err as Error).message
    return { draft: null, filled: c.filled, missing: [...c.missing, `The record would not pass validation (${why}).`], empty: [], undated: [] }
  }
  const rest = withRestOfReading(auto, c.reading, { today: input.today, newId })
  // Whatever the rest of the reading holds, the record stands without it.
  const built = incidentDraftInput.safeParse(rest.draft).success ? rest.draft : auto
  const filled = [...c.filled, ...(built === auto ? [] : rest.filled)]
  const empty: string[] = built === auto ? ['The rest of the reading (casualties, agencies, legal steps, statements) could not be added; the editor can add it.'] : [...rest.left]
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
    } else
      empty.push(
        input.reading.county?.trim()
          ? `County: none; the article names ${squash(input.reading.county)}, but no other record of ${built.city} gives its code (it is in the editor notes).`
          : `County: none; no other record of ${built.city} gives it.`,
      )
  } else empty.push(NO_CITY)
  const research = input.article.leadSource === 'research'
  const notes = [
    research
      ? `Drafted from lead ${input.leadId}, from research’s reading (${input.model ?? 'the model'}) of the source, read in full with the passages it quotes checked against it, for an editor to read and vote on in the leads inbox.`
      : `Drafted from lead ${input.leadId}, from the news scan’s reading (${input.model ?? 'the model'}) of the article, for an editor to read and vote on in the leads inbox.`,
    `${research ? 'Source' : 'Article'}: ${input.article.url}`,
    `${research ? 'The reading' : 'The scan’s reading'}, for editors: ${input.reading.summary} Why: ${input.reading.reason}`,
    ...readingNotes(input.reading, !!countyFips),
    filled.length ? `Filled in automatically: ${filled.join(' ')}` : null,
  ]
  // An incident before the inclusion window is a labelled backfill (completeReading()).
  const tags = built.dateStart < INCLUSION_START_DATE && !built.tags.includes(BACKFILL_TAG) ? [...built.tags, BACKFILL_TAG] : built.tags
  const draft = incidentDraftInput.parse({ ...built, lat, lng, countyFips, tags, editorNotes: notes.filter(Boolean).join('\n') })
  // The events dated by default, found by their type and the date given them.
  const taken = new Set<string>()
  const undated: UndatedEvent[] = []
  for (const u of c.undated) {
    const e = draft.legalEvents.find((x) => !taken.has(x.id) && x.eventType === u.eventType && x.date === u.date)
    if (!e) continue
    taken.add(e.id)
    undated.push({ ...u, id: e.id })
  }
  return { draft, filled, missing: c.missing, empty, undated, dateGuessed: c.dateGuessed }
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
  /** Undated legal events (`undated` in the input) that moved with the incident's date when the article dated it more exactly. */
  moved?: { id: string; to: string }[]
  /** The official findings added dated by default, as the article does not say when authorities said it, each with its line in `changes`. */
  undated?: (UndatedEvent & { line: string })[]
}

/** A draft's legal events as the timeline rules read them (src/lib/official-finding.ts). */
const timelineOf = (events: readonly LegalEventInput[]) => events.map((e) => ({ date: e.date, event_type: e.eventType, agency: e.agency }))

const SOURCE_WORDS: Record<SourceInput['sourceType'], string> = {
  news: 'a report from',
  police: 'a statement from',
  prosecutor: 'a statement from',
  court_record: 'a court record from',
  government: 'a statement from',
  advocacy_org: 'a statement from',
  academic: 'a report from',
  social_media: 'a post by',
  victim_statement: 'an account from',
}

/**
 * The record with the article as a further source (unless it cites it
 * already, when nothing changes: it was written from it), cited on the
 * summary's sentences the scan found it reports (`supportedSentences`); with
 * the dated legal steps the article reports that the record lacks, no
 * earlier than its latest; a hate-crime charge; each official finding that
 * changes what the record says, dated (the day the article was published
 * when it does not say), with the "official finding" bias indicator kept in
 * step; the investigating agencies, the people charged, the statements, and the facts the record
 * leaves unstated, as the article reports them; and independently reported
 * (V2) once two independent news outlets report it, counted as the scan
 * counts them (src/lib/news-sources.ts), as the owner decided for the scan's
 * own additions.
 */
/** How exact a date is: a day is finer than a month, a month than a year. */
const FINER: Record<DatePrecision, number> = { year: 0, month: 1, day: 2 }
/** The date falls in the month, or the year, the record gives. */
const within = (date: string, start: string, precision: DatePrecision) => (precision === 'year' ? date.slice(0, 4) === start.slice(0, 4) : precision === 'month' ? date.slice(0, 7) === start.slice(0, 7) : date === start)

export function attachToRecord(
  current: IncidentDraftInput,
  input: {
    reading: StoredAssessment
    model: string | null
    article: LeadArticle
    leadId: string
    today: string
    newId?: () => string
    /** The summary's sentences (1 = the first) the scan found the article also reports, when it compared them. */
    supportedSentences?: readonly number[]
    /** Only the source and what follows from it: the rest of the reading did not make a valid record. */
    bare?: boolean
    /** The verification level is left to the caller, which counts only the reports read in full (./lead-group.ts). */
    keepLevel?: boolean
    /** Legal steps are added from this date on (default: the record's latest legal event, else the incident): reports of one incident added together share one window (./lead-group.ts). */
    stepsFrom?: { date: string; what: string }
    /** How the editor notes name where the article came from (default: "Lead" and the lead's id). */
    noteLabel?: string
    /** The ids of the record's legal events dated by default on the incident's date (BuiltRecord.undated), which move with it. */
    undated?: readonly string[]
  },
): Attachment {
  const newId = input.newId ?? randomUUID
  const a = input.reading
  const draft: IncidentDraftInput = structuredClone(current)
  const changes: string[] = []
  const skipped: string[] = []
  const said: string[] = []
  // A record that cites the article already was written from it: it is a duplicate, and nothing changes.
  const key = normalizeUrl(input.article.url) ?? input.article.url
  if (current.sources.some((s) => (normalizeUrl(s.url) ?? s.url) === key)) return { draft, changes, skipped, publicNote: '', citesArticle: true, statusChanged: false }
  let source: SourceInput
  try {
    source = articleSource(input.article, input.today, newId())
  } catch {
    return { draft, changes, skipped: ['The article could not be made into a source.'], publicNote: '', citesArticle: false, statusChanged: false }
  }
  if (draft.sources.length >= 50) return { draft, changes, skipped: ['The record has 50 sources, the most it can hold.'], publicNote: '', citesArticle: false, statusChanged: false }

  draft.sources = [...draft.sources, source]
  const n = draft.sources.length
  changes.push(`Adds the article as source [${n}]: ${source.outlet}, “${source.title}”.`)
  said.push(`added ${SOURCE_WORDS[source.sourceType]} ${source.outlet}`)

  // Cited where the scan found the article reports what the summary says; the words do not change.
  const cited = input.supportedSentences?.length ? citeSentences(draft.summary, input.supportedSentences, n, n) : null
  if (cited && cited !== draft.summary) {
    const total = splitSentences(draft.summary).length
    const which = [...new Set(input.supportedSentences)].filter((i) => Number.isInteger(i) && i >= 1 && i <= total).sort((x, y) => x - y)
    draft.summary = cited
    changes.push(`Cites it in the summary, on ${which.length === 1 ? `sentence ${which[0]}` : `sentences ${listOf(which.map(String))}`}, which it also reports.`)
  }

  // Legal steps the record lacks, dated and no earlier than its latest, each citing the article.
  const status = a.legal_status && a.legal_status !== 'unknown' ? a.legal_status : null
  const steps: Step[] = [...(a.legal_steps ?? [])]
  if (status && !steps.some((s) => LEGAL_STATUS_EVIDENCE[status].includes(s.event_type))) steps.push({ event_type: eventFor(status), date: a.legal_status_date ?? '', description: '' })
  // Official findings are dated statements, not steps in the case: they do not move the window for new steps.
  const latest = current.legalEvents.filter((e) => !isFindingEvent(e.eventType)).reduce<string | null>((m, e) => (!m || e.date > m ? e.date : m), null)
  const since = input.stepsFrom ?? (latest ? { date: latest, what: 'the record’s latest legal event' } : { date: current.dateStart, what: 'the incident' })
  // The record's own status needs nothing new from the article: its step is there already. A hate-crime
  // charge is a step of its own, and states the official finding: it is added to a record charged already.
  const added = legalSteps(
    status && status === current.legalStatus ? steps.filter((s) => s.event_type === 'hate_crime_charge_filed' || !LEGAL_STATUS_EVIDENCE[status].includes(s.event_type)) : steps,
    {
      sourceId: source.id,
      from: since.date,
      fromWhat: since.what,
      today: input.today,
      have: current.legalEvents.map((e) => e.eventType),
      names: a.person_names ?? [],
      newId,
    },
  )
  skipped.push(...added.left)
  if (added.events.length) {
    draft.legalEvents = [...draft.legalEvents, ...added.events]
    const backing = status ? added.events.find((e) => LEGAL_STATUS_EVIDENCE[status].includes(e.eventType)) : undefined
    for (const e of added.events) {
      // A step older than the record's latest does not move its legal status back.
      if (e === backing && status && status !== current.legalStatus && (!latest || e.date >= latest)) {
        draft.legalStatus = status
        const label = LEGAL_STATUS_META[status].label
        changes.push(`Legal status: ${LEGAL_STATUS_META[current.legalStatus ?? 'unknown'].label} → ${label}, ${formatDate(e.date)}, citing the article.`)
        said.push(`updated the legal status to ${label.toLowerCase()}`)
      } else changes.push(`Adds the legal step “${LEGAL_EVENT_META[e.eventType].label}”, ${formatDate(e.date)}, citing the article.`)
    }
    if (added.events.some((e) => e !== backing)) said.push('added the legal steps it reports')
  }

  if (a.hate_crime_charged === 'yes' && current.hateCrimeCharged !== 'yes') {
    draft.hateCrimeCharged = 'yes'
    if (!draft.biasIndicators.includes('hate_crime_charge')) draft.biasIndicators = [...draft.biasIndicators, 'hate_crime_charge']
    changes.push('Hate-crime charge: yes, as the article reports.')
    said.push('recorded the hate-crime charge')
  }
  // Official findings: each change in what authorities say, dated, with the agency that said it, citing the article.
  const before = officialFinding(timelineOf(current.legalEvents), current)
  const articleDate = input.article.publishedAt ? todayIso(input.article.publishedAt) : null
  const published = !!articleDate && articleDate >= current.dateStart && articleDate <= input.today
  const findings = findingEvents(a, {
    sourceId: source.id,
    from: current.dateStart,
    today: input.today,
    have: timelineOf(draft.legalEvents),
    dateIfUndated: published ? articleDate : input.today,
    newId,
  })
  const undatedFindings: (UndatedEvent & { line: string })[] = []
  // A police statement, a prosecutor's release or a court record that states the finding is the authorities saying it, on its own date.
  const authority = input.article.sourceType ? AUTHORITY_SOURCES[input.article.sourceType] : undefined
  for (const { undated: dateless, ...e } of findings) {
    draft.legalEvents = [...draft.legalEvents, e]
    const own = !!dateless && published && !!authority
    const undated = dateless && !own
    const when = own
      ? ` (the date of ${theSource(authority!)}, which states it)`
      : undated
        ? ` (${published ? 'the day the article was published' : 'the day it was read'}; it does not say when authorities said it)`
        : ''
    const what = isFindingEvent(e.eventType) ? OFFICIAL_FINDING_META[EVENT_FINDING[e.eventType]].label.toLowerCase() : e.eventType
    const line = `Adds the official finding (${what}), ${formatDate(e.date)}${when}${e.agency ? `, ${e.agency}` : ''}, citing the article.`
    changes.push(line)
    if (undated) undatedFindings.push({ id: e.id, kind: 'finding', eventType: e.eventType, label: what, how: published ? 'article' : 'read', date: e.date, by: published ? articleDate : null, line })
  }
  const after = officialFinding(timelineOf(draft.legalEvents), draft)
  if (after.finding !== before.finding) {
    changes.push(`Official bias finding: ${OFFICIAL_FINDING_META[before.finding].label} → ${OFFICIAL_FINDING_META[after.finding].label}.`)
    if (findings.length) said.push(`recorded the official finding (${OFFICIAL_FINDING_META[after.finding].label.toLowerCase()})`)
  }
  // The "official finding" bias indicator follows a finding the article adds: added for a hate crime, removed once authorities say otherwise.
  const bias = findings.length ? withOfficialFinding(draft.biasIndicators, after.finding) : draft.biasIndicators
  if (!bias.length) skipped.push('The bias indicator “official finding” stays, as it is the record’s only one, though authorities now say otherwise; an editor decides.')
  else if (bias.join() !== draft.biasIndicators.join()) {
    changes.push(
      bias.includes('official_finding')
        ? 'Bias indicator: adds official finding, as authorities say it was a hate crime.'
        : 'Bias indicator: removes official finding, as authorities no longer say it was a hate crime.',
    )
    draft.biasIndicators = bias
  }

  const agencies = agencyList(a.agencies_involved, a.person_names ?? []).filter((x) => !draft.agenciesInvolved.some((h) => fold(h) === fold(x)))
  if (agencies.length && draft.agenciesInvolved.length < 20) {
    const add = agencies.slice(0, 20 - draft.agenciesInvolved.length)
    draft.agenciesInvolved = [...draft.agenciesInvolved, ...add]
    changes.push(`Investigating agency: adds ${listOf(add)}.`)
  }

  const charged = uniqueText(a.charged_names, 120).slice(0, 20)
  if (charged.length && !current.perpetratorNames.length && chargedOrLater(draft.legalStatus)) {
    draft.perpetratorNames = charged
    changes.push(`Names as charged: ${charged.join(', ')}, as the article reports. A suspect is named only once charged and named by authorities or in court records; check that the article says so.`)
    said.push('named the person charged')
  }

  const st = statementsFrom(a, { sourceId: source.id, today: input.today, charged: chargedOrLater(draft.legalStatus), have: draft.statements, newId })
  if (st.statements.length) {
    draft.statements = [...draft.statements, ...st.statements]
    for (const s of st.statements) changes.push(`Adds a statement: ${s.speaker}${s.speakerRole ? ` (${s.speakerRole})` : ''}, ${s.quote ? `“${s.quote}”` : s.paraphrase}.`)
    said.push(st.statements.length === 1 ? 'added a statement' : 'added statements')
  }
  skipped.push(...st.left)

  // What the record leaves unstated, as the article states it; nothing the record states is changed.
  const facts: string[] = []
  // The city, when the record names only the state and the article places the incident in a city of that state.
  const city = a.city?.trim()
  if (!current.city && city && city.length <= 100 && stateByCode(a.state_code ?? '')?.fips === current.stateFips) {
    draft.city = city
    if (draft.locationPrecision === 'state') draft.locationPrecision = 'city'
    facts.push(`city: ${city}`)
  }
  // The day (or the month), when the record gives only the month or the year and the article dates the incident within it.
  // A step or finding dated by default on the incident's date moves with it; one a source dates earlier than the day
  // given, or a statement made before it, means the sources disagree, and the record's date stays as it is.
  const on = validIso(a.incident_date)
  const precision = a.date_precision ?? 'day'
  let moved: { id: string; to: string }[] | undefined
  if (on && FINER[precision] > FINER[current.datePrecision] && within(on, current.dateStart, current.datePrecision) && on <= input.today && (!current.dateEnd || on <= current.dateEnd)) {
    const follows = (e: LegalEventInput) => e.date === current.dateStart && !!input.undated?.includes(e.id)
    const before = draft.legalEvents.find((e) => e.date < on && !follows(e))
    const said = draft.statements.find((s) => s.date && s.date < on)
    if (before || said) {
      const what = before ? `its legal step “${LEGAL_EVENT_META[before.eventType].label}”, ${formatDate(before.date)}` : `a statement made ${formatDate(said!.date!)}`
      skipped.push(`The article dates the incident ${formatDate(on, precision)}, after ${what}; the record’s date stays ${formatDate(current.dateStart, current.datePrecision)}.`)
    } else {
      draft.dateStart = on
      draft.datePrecision = precision
      facts.push(`date: ${formatDate(on, precision)}`)
      const moving = draft.legalEvents.filter((e) => e.date < on)
      if (moving.length) {
        moved = moving.map((e) => ({ id: e.id, to: on }))
        draft.legalEvents = draft.legalEvents.map((e) => (e.date < on ? { ...e, date: on } : e))
        changes.push(
          `Moves ${moving.map((e) => `“${LEGAL_EVENT_META[e.eventType].label}”`).join(' and ')}, dated on the incident’s date as no source says when, to ${formatDate(on)} with it.`,
        )
      }
    }
  }
  const deaths = count(a.deaths)
  const injuries = count(a.injuries)
  if (current.deaths === null && deaths !== null && !(draft.severity === 5 && deaths === 0)) {
    draft.deaths = deaths
    facts.push(plural(deaths, 'death'))
  }
  if (current.injuries === null && injuries !== null) {
    draft.injuries = injuries
    facts.push(plural(injuries, 'person injured', 'people injured'))
  }
  if (current.propertyDamage === 'unknown' && a.property_damage && a.property_damage !== 'unknown') {
    draft.propertyDamage = a.property_damage
    facts.push(`property damage: ${a.property_damage}`)
  }
  if (current.perpetratorType === 'unknown' && a.perpetrator_type && a.perpetrator_type !== 'unknown') {
    draft.perpetratorType = a.perpetrator_type
    facts.push(`perpetrator: ${PERPETRATOR_TYPE_META[a.perpetrator_type].label.toLowerCase()}`)
  }
  const people = count(a.perpetrator_count)
  if (current.perpetratorCount === null && people) {
    draft.perpetratorCount = people
    facts.push(plural(people, 'perpetrator'))
  }
  const attributes = TARGET_ATTRIBUTES.filter((t) => a.target_attributes?.includes(t))
  if (!current.targetAttributes.length && attributes.length) {
    draft.targetAttributes = attributes
    facts.push(`targeted: ${listOf(attributes.map((t) => TARGET_ATTRIBUTE_META[t].label.toLowerCase()))}`)
  }
  const end = validIso(a.incident_end_date)
  if (!current.dateEnd && end && end > current.dateStart && end <= input.today) {
    draft.dateEnd = end
    facts.push(`ended ${formatDate(end)}`)
  }
  if (facts.length) {
    changes.push(`Fills in what the record leaves unstated, as the article reports: ${listOf(facts)}.`)
    said.push('added details it reports')
  }

  const outlets = independentOutlets(draft.sources)
  if (!input.keepLevel && current.verificationLevel !== 'V3' && AUTHORITY_SOURCES[source.sourceType]) {
    draft.verificationLevel = 'V3'
    changes.push(confirmedLine(current.verificationLevel, source))
    said.push('marked it confirmed by authorities (V3)')
  } else if (!input.keepLevel && (current.verificationLevel === 'V0' || current.verificationLevel === 'V1') && outlets >= 2) {
    draft.verificationLevel = 'V2'
    changes.push(`Verification: ${current.verificationLevel} → V2 (independently reported), as ${inWords(outlets)} independent news outlets now report it.`)
    said.push('marked it independently reported (V2)')
  } else if (!input.keepLevel && current.verificationLevel === 'V1' && source.sourceType === 'news' && outlets === independentOutlets(current.sources)) {
    skipped.push('Verification stays V1: the article is from an outlet the record cites already (a wire story carried by several outlets counts once).')
  }

  // Whatever else the article holds, the article as a source stands without it.
  if (!input.bare && !incidentDraftInput.safeParse(draft).success) {
    const bare = attachToRecord(current, { ...input, bare: true, reading: { ...a, legal_steps: [], statements: [], charged_names: [], agencies_involved: [], legal_status: null, official_finding: 'no_statement' } })
    return { ...bare, skipped: [...bare.skipped, 'The rest of what the article reports (legal steps, statements, agencies) could not be added; the editor can add it.'] }
  }

  const label = input.noteLabel ?? `Lead ${input.leadId}`
  const notes = [
    changes.length ? `${label} (${input.article.url}): ${changes.join(' ')}` : null,
    ...readingNotes(a, true).map((l) => `${label}: ${l}`),
  ].filter((l): l is string => !!l)
  for (const line of notes) if (draft.editorNotes.length + line.length < 19_000) draft.editorNotes = draft.editorNotes ? `${draft.editorNotes}\n${line}` : line
  const publicNote = said.length ? asSentence(ucfirst(listOf(said))).slice(0, 300) : ''
  return {
    draft,
    changes,
    skipped,
    publicNote,
    citesArticle: false,
    statusChanged: draft.legalStatus !== current.legalStatus,
    ...(moved ? { moved } : {}),
    ...(undatedFindings.length ? { undated: undatedFindings } : {}),
  }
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
  | { kind: 'attach'; decision: 'update' | 'duplicate'; match: RecordMatch; why: string; nearby: RecordMatch[]; byScan: boolean }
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

/** Why the scan's comparison chose this record, and why it did not add the article by itself. */
function scanWhy(a: StoredAssessment): string {
  const m = a.match
  if (!m) return ''
  const reason = squash(m.reason ?? '')
  return squash(
    `Claude compared the article with the record (${m.confidence} confidence)${reason ? `: ${reason.replace(/[.\s]+$/, '')}.` : '.'}${m.why ? ` It was not added by itself: ${squash(m.why).replace(/[.\s]+$/, '')}.` : ''}`,
  )
}

/** The words a closed reading is closed with: why, then the scan's reason. */
function closeText(a: Pick<StoredAssessment, 'relevance' | 'state_code' | 'reason' | 'outside_us' | 'roundup'>): string | null {
  const why = autoCloseReason(a, { legacy: true })
  return why ? autoClosedTriageReason(why, a.reason).slice(AUTO_CLOSED_REASON_PREFIX.length) : null
}

/**
 * What to put to the reviewer. A reading the scan closes (not relevant, a
 * roundup, outside the United States): close it. A record that cites the
 * article: a duplicate. The record the scan's comparison matched it to
 * (`matchedId`, leads.matched_incident_id): the article added to it. A case
 * update: added to the best-matching record, or a new record of the incident
 * when none matches. A new incident: added to a record that is the same
 * incident (not one the scan's comparison ruled out), or a new record.
 */
export function suggest(a: StoredAssessment, matches: readonly RecordMatch[], opts: { matchedId?: string | null } = {}): Suggestion {
  const close = closeText(a)
  if (close) return { kind: 'close', reason: close }
  const ranked = rankMatches(a, matches)
  const others = (m: RecordMatch) => ranked.filter((r) => r.id !== m.id)
  const decision = a.relevance === 'case_update' ? 'update' : 'duplicate'
  const cited = ranked.find((m) => m.citesArticle)
  if (cited) return { kind: 'attach', decision: 'duplicate', match: cited, why: matchWhy(a, cited), nearby: others(cited), byScan: false }
  const matchedId = opts.matchedId ?? a.match?.incident_id ?? null
  const byScan = matchedId ? ranked.find((m) => m.id === matchedId) : undefined
  if (byScan) return { kind: 'attach', decision, match: byScan, why: scanWhy(a) || matchWhy(a, byScan), nearby: others(byScan), byScan: true }
  if (a.relevance === 'case_update') {
    const best = ranked[0]
    return best ? { kind: 'attach', decision: 'update', match: best, why: matchWhy(a, best), nearby: others(best), byScan: false } : { kind: 'record', nearby: [] }
  }
  // Records the model read against the article and judged another incident are listed, not merged.
  const ruledOut = new Set(a.match && !a.match.incident_id && a.match.confidence !== 'low' ? a.match.candidates : [])
  const same = ranked.find((m) => !ruledOut.has(m.id) && sameIncident(a, m))
  return same ? { kind: 'attach', decision: 'duplicate', match: same, why: matchWhy(a, same), nearby: others(same), byScan: false } : { kind: 'record', nearby: ranked }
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

/** The reason a rejected lead is closed with when the editor writes none: the scan's, when it reads as one the scan closes. */
export function defaultRejectReason(a: Pick<StoredAssessment, 'relevance' | 'reason' | 'state_code' | 'outside_us' | 'roundup'>): string {
  const close = closeText(a)
  if (close) return close
  return `Rejected in the leads inbox; the scan had read it as ${a.relevance === 'case_update' ? 'an update on a known case' : 'a possible new incident'}.`
}
