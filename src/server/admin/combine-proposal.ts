/**
 * Combining two published records of one incident (DECISIONS.md, item 99):
 * the kept record's next revision, built from both. Pure functions, so every
 * rule is unit-tested (tests/unit/combine-proposal.test.ts); loading, the
 * model's rewrite and the votes are in ./combine.ts, and the database's own
 * rules in drizzle/0013_combine_records_rules.sql.
 *
 *  - mergeRecords(): every field. The kept record's sources keep their numbers
 *    and the retired record's are added after them, so every citation stays
 *    valid; the earlier date, the more precise place, the union of types,
 *    targets, agencies and dated legal steps (official findings among them,
 *    each with its agency), the higher severity, the furthest legal status,
 *    and verification by the shared independence rule.
 *  - fallbackSummary(): the summary when the model cannot write one: both
 *    records' sentences, the retired record's markers renumbered.
 *  - checkCombinedText(): what a title and summary must pass, whoever wrote them.
 */
import { randomUUID } from 'node:crypto'
import {
  ALLEGATION_STATUSES,
  BIAS_INDICATORS,
  BIAS_INDICATOR_META,
  CHARGED_OR_LATER,
  INCIDENT_TYPES,
  INCIDENT_TYPE_META,
  LEGAL_EVENT_META,
  LEGAL_STATUS_META,
  LOCATION_PRECISION_META,
  OFFICIAL_FINDING_META,
  PERPETRATOR_TYPE_META,
  SEVERITY_META,
  SOURCE_TYPE_META,
  TARGET_ATTRIBUTES,
  TARGET_ATTRIBUTE_META,
  TARGET_TYPE_META,
  VERIFICATION_META,
  YES_NO_UNKNOWN_META,
  type DatePrecision,
  type LegalStatus,
  type LocationPrecision,
  type VerificationLevel,
  type YesNoUnknown,
} from '@/db/enums'
import type { PublicSource } from '@/db/schema'
import { formatDate, formatDateRange, formatPlace } from '@/lib/format'
import { independentOutlets } from '@/lib/news-sources'
import { investigatingAgencies, latestFinding, officialFinding, withOfficialFinding, type TimelineEvent } from '@/lib/official-finding'
import { US_STATES, stateByFips } from '@/lib/states'
import { lintSummary, splitSentences, stripMarkers } from '@/lib/summary'
import { incidentDraftInput, type IncidentDraftInput, type LegalEventInput, type SourceInput, type StatementInput } from '@/lib/validation'
import { namesByTitle, namesIn } from '@/server/jobs/news/autopublish'

// ---------------------------------------------------------------------------
// One source, one key
// ---------------------------------------------------------------------------

/**
 * A source's address compared loosely enough that http or https, "www.", a
 * #fragment or a trailing slash do not make two sources of one: the host in
 * lower case without "www.", "amp." or "m.", the path without a trailing
 * slash, the query as it is. Mirrors record.source_key() in
 * drizzle/0013_combine_records_rules.sql, which the database checks a combination
 * with (tests/db/combine-records.test.ts keeps them in sync).
 */
export function sourceKey(url: string): string {
  const s = url.replace(/^ +| +$/g, '').replace(/#.*$/s, '')
  const m = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?]*)([^?]*)(\?.*)?$/s.exec(s)
  if (!m) return s
  return m[1]!.toLowerCase().replace(/^(www|amp|m)\./, '') + m[2]!.replace(/\/+$/, '') + (m[3] ?? '')
}

/** The sources of `retired` (a live version's) that `kept` does not cite, by key. */
export function missingSources(kept: readonly { url: string }[], retired: readonly { url: string }[]): string[] {
  const have = new Set(kept.map((s) => sourceKey(s.url)))
  return retired.filter((s) => !have.has(sourceKey(s.url))).map((s) => s.url)
}

// ---------------------------------------------------------------------------
// Which record is kept
// ---------------------------------------------------------------------------

const idNumber = (id: string) => {
  const m = /^(?:US|DEMO)-(\d{4})-(\d+)$/.exec(id)
  return m ? Number(m[1]) * 1e7 + Number(m[2]) : Number.MAX_SAFE_INTEGER
}

/** The record kept by default: the one published first, else the lower number. Returns [kept, retired]. */
export function defaultKeep<T extends { id: string; firstPublishedAt: Date | string | null }>(a: T, b: T): [T, T] {
  const at = (r: T) => (r.firstPublishedAt ? new Date(r.firstPublishedAt).getTime() : Number.MAX_SAFE_INTEGER)
  if (at(a) !== at(b)) return at(a) < at(b) ? [a, b] : [b, a]
  return idNumber(a.id) <= idNumber(b.id) ? [a, b] : [b, a]
}

// ---------------------------------------------------------------------------
// The merge
// ---------------------------------------------------------------------------

export type CombineSide = {
  id: string
  /** The working copy: what an editor would edit next. */
  draft: IncidentDraftInput
  /** The live version's sources, as published: the database checks the combination against these. */
  liveSources: readonly PublicSource[]
}

export type Merged = {
  /** The kept record's next revision. Its title and summary are the kept record's until the text is chosen (withText()). */
  draft: IncidentDraftInput
  /** A source number of the retired record → its number in the combined record. */
  renumber: Map<number, number>
  /** Sources added after the kept record's: the new source's id, and the retired record's source it copies (null for one only its live version had). */
  added: { id: string; fromId: string | null; url: string }[]
  /** Decisions worth saying, in plain words, for the page. */
  notes: string[]
  /** What stops the combination as it is. */
  problems: string[]
}

const fold = (s: string | null | undefined) => (s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase()
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000)

/** Legal events as the official-finding rules read them (src/lib/official-finding.ts). */
const timeline = (d: IncidentDraftInput): TimelineEvent[] => {
  const n = new Map(d.sources.map((s, i) => [s.id, i + 1]))
  return d.legalEvents.map((e) => ({ date: e.date, event_type: e.eventType, agency: e.agency, source_n: n.get(e.sourceId) ?? null }))
}
const agencyKey = (a: string | null | undefined) => fold(a) || null
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x))

/**
 * Whether two legal events are one step both records give: the same type,
 * dated within three days of each other (a report a day or two after the
 * step), and the same agency, or one of them names none. Two agencies'
 * findings stay two steps.
 */
export function sameStep(a: LegalEventInput, b: LegalEventInput): boolean {
  if (a.eventType !== b.eventType || Math.abs(daysBetween(a.date, b.date)) > 3) return false
  const x = agencyKey(a.agency)
  const y = agencyKey(b.agency)
  return !x || !y || x === y
}

/**
 * Of one step both records give, the one listed, taken whole so its date,
 * words, agency and case stay with the source that reports them: the one that
 * names the agency, then the one linked to a court case, then the earlier;
 * the kept record's when they are alike.
 */
function listedStep(k: LegalEventInput, r: LegalEventInput): 'keep' | 'retire' {
  if (!agencyKey(k.agency) !== !agencyKey(r.agency)) return agencyKey(r.agency) ? 'retire' : 'keep'
  if (!k.caseId !== !r.caseId) return r.caseId ? 'retire' : 'keep'
  return r.date < k.date ? 'retire' : 'keep'
}

const LOCATION_RANK: Record<LocationPrecision, number> = {
  exact_public_place: 3,
  neighborhood: 2,
  city: 1,
  state: 0,
}
const DATE_RANK: Record<DatePrecision, number> = { day: 2, month: 1, year: 0 }
const LEVEL_RANK: Record<VerificationLevel, number> = {
  V0: 0,
  V1: 1,
  V2: 2,
  V3: 3,
}
const YES_RANK: Record<YesNoUnknown, number> = { unknown: 0, no: 1, yes: 2 }
/**
 * How far along the legal path a status is, to keep the furthest. Outcomes
 * rank above court, court above charges, charges above an arrest. Equal ranks
 * keep the kept record's.
 */
export const LEGAL_RANK: Record<LegalStatus, number> = {
  unknown: 0,
  reported: 1,
  under_investigation: 2,
  suspect_identified: 3,
  no_arrest: 3,
  arrested: 4,
  charged: 5,
  not_prosecuted: 5,
  in_court: 6,
  suspect_deceased: 6,
  dismissed: 7,
  deferred: 7,
  plea_deal: 7,
  acquitted: 7,
  convicted: 7,
  sentenced: 8,
}

function union<T extends string>(order: readonly T[], a: readonly T[], b: readonly T[]): T[] {
  const set = new Set<T>([...a, ...b])
  return order.filter((x) => set.has(x))
}

function unionText(a: readonly string[], b: readonly string[], max: number): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const s of [...a, ...b]) {
    const k = fold(s)
    if (!k || seen.has(k)) continue
    seen.add(k)
    out.push(s.trim())
  }
  return out.slice(0, max)
}

const maxOf = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b))

/** A coarser date (a month, a year) that contains the finer one is less precise, not earlier. */
function contains(coarse: IncidentDraftInput, fine: IncidentDraftInput): boolean {
  if (coarse.datePrecision === 'year') return coarse.dateStart.slice(0, 4) === fine.dateStart.slice(0, 4)
  if (coarse.datePrecision === 'month') return coarse.dateStart.slice(0, 7) === fine.dateStart.slice(0, 7)
  return false
}

function pickDate(k: IncidentDraftInput, r: IncidentDraftInput): 'keep' | 'retire' {
  if (DATE_RANK[k.datePrecision] > DATE_RANK[r.datePrecision] && contains(r, k)) return 'keep'
  if (DATE_RANK[r.datePrecision] > DATE_RANK[k.datePrecision] && contains(k, r)) return 'retire'
  return r.dateStart < k.dateStart ? 'retire' : 'keep'
}

/** Where the record says it happened: the more precise place, taken whole. Equal precision keeps the kept record's. */
function pickPlace(k: IncidentDraftInput, r: IncidentDraftInput): 'keep' | 'retire' {
  return LOCATION_RANK[r.locationPrecision] > LOCATION_RANK[k.locationPrecision] ? 'retire' : 'keep'
}

const stateCode = (fips: string) => stateByFips(fips)?.code ?? fips
const placeText = (d: IncidentDraftInput) => formatPlace(d.city, stateCode(d.stateFips)) || stateCode(d.stateFips)

const MAX_NOTES = 19_000

export function mergeRecords(keep: CombineSide, retire: CombineSide, opts: { today: string; newId?: () => string }): Merged {
  const newId = opts.newId ?? randomUUID
  const k = keep.draft
  const r = retire.draft
  const notes: string[] = []
  const problems: string[] = []

  // Sources: the kept record's, in order, then the retired record's it does not cite.
  const sources: SourceInput[] = k.sources.map((s) => ({ ...s }))
  const byKey = new Map(sources.map((s, i) => [sourceKey(s.url), i]))
  const sourceIds = new Map<string, string>()
  const renumber = new Map<number, number>()
  const added: Merged['added'] = []
  r.sources.forEach((s, i) => {
    const at = byKey.get(sourceKey(s.url))
    if (at !== undefined) {
      sourceIds.set(s.id, sources[at]!.id)
      renumber.set(i + 1, at + 1)
      return
    }
    const id = newId()
    sources.push({ ...s, id })
    byKey.set(sourceKey(s.url), sources.length - 1)
    sourceIds.set(s.id, id)
    renumber.set(i + 1, sources.length)
    added.push({ id, fromId: s.id, url: s.url })
  })
  // A source only the retired record's live version cites (taken out of its working copy since): kept, so nothing published is lost.
  for (const s of retire.liveSources) {
    if (byKey.has(sourceKey(s.url))) continue
    const id = newId()
    sources.push({
      id,
      url: s.url,
      outlet: s.outlet,
      title: s.title,
      author: s.author,
      publishedDate: s.published_date,
      accessedDate: s.accessed_date,
      sourceType: s.source_type,
      claimAttribution: s.claim_attribution,
    })
    byKey.set(sourceKey(s.url), sources.length - 1)
    added.push({ id, fromId: null, url: s.url })
  }
  const shared = r.sources.length - added.filter((a) => a.fromId).length
  if (shared)
    notes.push(
      `${shared === 1 ? 'One source' : `${shared} sources`} of ${retire.id} ${shared === 1 ? 'is' : 'are'} already cited by ${keep.id}, and ${shared === 1 ? 'is' : 'are'} not added twice.`,
    )
  if (sources.length > 50) problems.push(`Together they cite ${sources.length} sources, and a record holds at most 50.`)

  // Date: the earlier, unless the other's is only a month or year that contains it.
  const dateFrom = pickDate(k, r)
  const d = dateFrom === 'keep' ? k : r
  const ends = [k.dateEnd, r.dateEnd].filter((x): x is string => !!x).sort()
  const dateEnd = ends.length && ends[ends.length - 1]! > d.dateStart ? ends[ends.length - 1]! : null
  if (k.dateStart !== r.dateStart || k.datePrecision !== r.datePrecision) {
    notes.push(
      `Date: ${formatDate(d.dateStart, d.datePrecision)}, from ${dateFrom === 'keep' ? keep.id : retire.id}${dateFrom === 'retire' && r.dateStart < k.dateStart ? ', the earlier' : ', the more precise'}.`,
    )
  }

  // Place: the more precise, taken whole; a county only the other gives is added when it is the same place.
  const placeFrom = pickPlace(k, r)
  const p = placeFrom === 'keep' ? k : r
  const other = placeFrom === 'keep' ? r : k
  let countyFips = p.countyFips
  if (!countyFips && other.countyFips && other.stateFips === p.stateFips && (!other.city || fold(other.city) === fold(p.city))) countyFips = other.countyFips
  if (placeText(k) !== placeText(r) || k.locationPrecision !== r.locationPrecision) {
    notes.push(
      `Place: ${placeText(p)}, from ${placeFrom === 'keep' ? keep.id : retire.id}${placeFrom === 'retire' || LOCATION_RANK[k.locationPrecision] > LOCATION_RANK[r.locationPrecision] ? ', the more precise' : ''}.`,
    )
  }
  if (k.stateFips !== r.stateFips) notes.push(`The two records are in different states; the combined record is in ${stateCode(p.stateFips)}.`)

  // Target: the same, or the more specific one when the kept record says only "other".
  const targetType = k.targetType === r.targetType || k.targetType !== 'other' ? k.targetType : r.targetType
  if (k.targetType !== r.targetType)
    notes.push(
      `Target: ${TARGET_TYPE_META[targetType].label}, from ${targetType === k.targetType ? keep.id : retire.id}; the other says ${TARGET_TYPE_META[targetType === k.targetType ? r.targetType : k.targetType].label.toLowerCase()}.`,
    )

  // Legal status: the furthest, with every dated legal step of both.
  const legalStatus: LegalStatus | null = !k.legalStatus
    ? r.legalStatus
    : !r.legalStatus
      ? k.legalStatus
      : LEGAL_RANK[r.legalStatus] > LEGAL_RANK[k.legalStatus]
        ? r.legalStatus
        : k.legalStatus
  // Every dated step of both. A step both give is listed once (sameStep(), listedStep()); each of the kept record's steps stands for one of the other's at most.
  const events: LegalEventInput[] = k.legalEvents.map((e) => ({ ...e }))
  const matched = new Set<number>()
  let mergedSteps = 0
  for (const e of r.legalEvents) {
    const sourceId = sourceIds.get(e.sourceId)
    if (!sourceId) continue
    let same = -1
    k.legalEvents.forEach((x, i) => {
      if (matched.has(i) || !sameStep(x, e)) return
      if (same < 0 || Math.abs(daysBetween(x.date, e.date)) < Math.abs(daysBetween(k.legalEvents[same]!.date, e.date))) same = i
    })
    if (same < 0) {
      events.push({ ...e, id: newId(), sourceId })
      continue
    }
    matched.add(same)
    mergedSteps++
    if (listedStep(k.legalEvents[same]!, e) === 'retire') events[same] = { ...e, id: k.legalEvents[same]!.id, sourceId }
  }
  events.sort((a, b) => a.date.localeCompare(b.date))
  if (mergedSteps)
    notes.push(
      `${mergedSteps === 1 ? 'One legal step' : `${mergedSteps} legal steps`} both records give ${mergedSteps === 1 ? 'is' : 'are'} listed once: as the report that names the agency gives it, or else the earlier report.`,
    )

  // Statements: every one, once.
  const statementKey = (s: StatementInput) => `${fold(s.speaker)}|${fold(s.quote ?? s.paraphrase)}`
  const statements: StatementInput[] = k.statements.map((s) => ({ ...s }))
  const haveStatements = new Set(statements.map(statementKey))
  for (const s of r.statements) {
    const sourceId = sourceIds.get(s.sourceId)
    if (!sourceId || haveStatements.has(statementKey(s))) continue
    haveStatements.add(statementKey(s))
    statements.push({ ...s, id: newId(), sourceId })
  }

  const charged = !!legalStatus && CHARGED_OR_LATER.includes(legalStatus)
  const names = charged ? unionText(k.perpetratorNames, r.perpetratorNames, 20) : []
  if (!charged && (k.perpetratorNames.length || r.perpetratorNames.length)) notes.push('Names are left out: the combined legal status is not charged or later.')

  let verificationLevel: VerificationLevel = LEVEL_RANK[r.verificationLevel] > LEVEL_RANK[k.verificationLevel] ? r.verificationLevel : k.verificationLevel
  const outlets = independentOutlets(sources)
  if (LEVEL_RANK[verificationLevel] < 2 && outlets >= 2) {
    verificationLevel = 'V2'
    notes.push(`Verification: V2 (independently reported), as ${outlets} independent news outlets now report it.`)
  } else if (k.verificationLevel !== verificationLevel) {
    notes.push(`Verification: ${verificationLevel}, from ${retire.id}.`)
  }

  // The official bias finding follows from the legal steps; the "official finding" bias indicator is kept in step with it, as in the leads inbox, if the kept record's was.
  const hateCrimeCharged = YES_RANK[r.hateCrimeCharged] > YES_RANK[k.hateCrimeCharged] ? r.hateCrimeCharged : k.hateCrimeCharged
  let biasIndicators = union(BIAS_INDICATORS, k.biasIndicators, r.biasIndicators)
  const combinedTimeline = timeline({ ...k, sources, legalEvents: events })
  const stated = latestFinding(combinedTimeline).finding
  const keptInStep = sameSet(withOfficialFinding(k.biasIndicators, latestFinding(timeline(k)).finding), k.biasIndicators)
  if (stated !== 'no_statement' && keptInStep) {
    const inStep = withOfficialFinding(biasIndicators, stated)
    if (!inStep.length) notes.push('The bias indicator “official finding” stays, as it is the only one, though the latest official finding says otherwise; an editor decides.')
    else if (!sameSet(inStep, biasIndicators)) {
      notes.push(
        inStep.includes('official_finding')
          ? 'Bias indicator: adds official finding, as authorities say it was a hate crime.'
          : 'Bias indicator: leaves out official finding, as authorities no longer say it was a hate crime.',
      )
      biasIndicators = inStep
    }
  }
  const findingBefore = officialFinding(timeline(k), k)
  const findingAfter = officialFinding(combinedTimeline, { biasIndicators, hateCrimeCharged })
  if (findingAfter.finding !== findingBefore.finding)
    notes.push(
      `Official bias finding: ${OFFICIAL_FINDING_META[findingAfter.finding].label.toLowerCase()}, as ${retire.id} records it (${keep.id} says ${OFFICIAL_FINDING_META[findingBefore.finding].label.toLowerCase()}).`,
    )

  // Editor notes: both, and what was done.
  const stamp = `Combined from ${retire.id} on ${opts.today}: both records described the same incident. ${
    added.length
      ? `Its sources not already cited were added after this record’s, as [${k.sources.length + 1}]${added.length > 1 ? `–[${k.sources.length + added.length}]` : ''}.`
      : 'This record already cited all its sources.'
  }`
  const fromRetired = r.editorNotes.trim() ? `From ${retire.id}:\n${r.editorNotes.trim()}` : ''
  const room = MAX_NOTES - k.editorNotes.length - stamp.length - 8
  const editorNotes = [k.editorNotes.trim(), fromRetired.length > room ? `${fromRetired.slice(0, Math.max(0, room - 1))}…` : fromRetired, stamp]
    .filter(Boolean)
    .join('\n\n')

  const draft: IncidentDraftInput = {
    ...k,
    id: keep.id,
    dateStart: d.dateStart,
    datePrecision: d.datePrecision,
    dateEnd,
    stateFips: p.stateFips,
    countyFips,
    city: p.city,
    lat: p.lat,
    lng: p.lng,
    locationPrecision: p.locationPrecision,
    incidentTypes: union(INCIDENT_TYPES, k.incidentTypes, r.incidentTypes),
    targetType,
    targetAttributes: union(TARGET_ATTRIBUTES, k.targetAttributes, r.targetAttributes),
    severity: Math.max(k.severity, r.severity),
    deaths: maxOf(k.deaths, r.deaths),
    injuries: maxOf(k.injuries, r.injuries),
    propertyDamage: YES_RANK[r.propertyDamage] > YES_RANK[k.propertyDamage] ? r.propertyDamage : k.propertyDamage,
    perpetratorType: k.perpetratorType === 'unknown' ? r.perpetratorType : k.perpetratorType,
    perpetratorCount: maxOf(k.perpetratorCount, r.perpetratorCount),
    perpetratorNames: names,
    biasIndicators,
    verificationLevel,
    legalStatus,
    hateCrimeCharged,
    agenciesInvolved: unionText(k.agenciesInvolved, r.agenciesInvolved, 20),
    relatedIncidentIds: unionText(k.relatedIncidentIds, r.relatedIncidentIds, 52)
      .filter((id) => id !== keep.id && id !== retire.id)
      .slice(0, 50),
    tags: unionText(k.tags, r.tags, 20),
    caseIds: unionText(k.caseIds, r.caseIds, 20),
    editorNotes,
    sources,
    legalEvents: events.slice(0, 100),
    statements: statements.slice(0, 50),
  }
  // As it will be saved (saveIncident() parses it the same way), so the page shows exactly that.
  const parsed = incidentDraftInput.safeParse(draft)
  if (!parsed.success) for (const issue of parsed.error.issues) problems.push(`${issue.path.join('.') || 'record'}: ${issue.message}`)
  return { draft: parsed.success ? parsed.data : draft, renumber, added, notes, problems }
}

/** The combined record with its title and summary. */
export const withText = (m: Merged, text: { title: string; summary: string }): IncidentDraftInput => ({
  ...m.draft,
  title: text.title.trim(),
  summary: text.summary.trim(),
})

// ---------------------------------------------------------------------------
// The text
// ---------------------------------------------------------------------------

/** A summary's source markers renumbered; a marker with no new number stays as it is. */
export function renumberMarkers(summary: string, map: ReadonlyMap<number, number>): string {
  return summary.replace(/\[(\d{1,3})\]/g, (m, n: string) => {
    const to = map.get(Number(n))
    return to ? `[${to}]` : m
  })
}

const plain = (sentence: string) => fold(stripMarkers(sentence))

/**
 * The summary when the model cannot write one: the kept record's sentences,
 * then the retired record's (its markers renumbered, any it repeats word for
 * word left out), four at most, with at least one of the retired record's.
 */
export function fallbackSummary(keepSummary: string, retireSummary: string, renumber: ReadonlyMap<number, number>): string {
  const kept = splitSentences(keepSummary)
  const seen = new Set(kept.map(plain))
  const rest = splitSentences(renumberMarkers(retireSummary, renumber)).filter((s) => !seen.has(plain(s)))
  const takeRest = rest.length ? Math.max(1, Math.min(4 - kept.length, rest.length)) : 0
  return [...kept.slice(0, 4 - takeRest), ...rest.slice(0, takeRest)].join(' ')
}

/** A sentence and the sources it cites, as the model writes it. */
export type CitedSentence = { text: string; sources: number[] }

/** The summary from cited sentences: "Text.[1][3]". Markers the model put in the text itself are moved to the end. */
export function renderSentences(sentences: readonly CitedSentence[]): string {
  return sentences
    .map((s) => {
      const inText = [...s.text.matchAll(/\[(\d{1,3})\]/g)].map((m) => Number(m[1]))
      const cited = [...new Set([...s.sources, ...inText])].filter((n) => Number.isInteger(n)).sort((a, b) => a - b)
      const words = s.text
        .replace(/\s*\[\d{1,3}\]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
      const ended = /[.!?]["”’)]?$/.test(words) ? words : `${words}.`
      return `${ended}${cited.map((n) => `[${n}]`).join('')}`
    })
    .join(' ')
}

/** Words written with a capital that need no source: months, days, states and a few others. */
const COMMON_CAPITALS = new Set(
  [
    'January February March April May June July August September October November December Jan Feb Mar Apr Aug Sept Sep Oct Nov Dec',
    'Monday Tuesday Wednesday Thursday Friday Saturday Sunday',
    'United States U.S US USA America American Americans Muslim Muslims Islam Islamic Arab Arabs Arabic Quran Koran Ramadan Eid',
    US_STATES.map((s) => s.name).join(' '),
  ]
    .join(' ')
    .split(/\s+/)
    .map((w) => fold(w)),
)

const wordsOf = (s: string) =>
  fold(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/** Words written with a capital, other than a sentence's first, that none of the known texts use: a name or a fact the records do not give. */
export function unknownCapitals(sentences: readonly string[], known: readonly string[]): string[] {
  const vocabulary = new Set(known.flatMap(wordsOf))
  const out = new Set<string>()
  for (const sentence of sentences) {
    const words = stripMarkers(sentence).split(/\s+/).slice(1)
    for (const raw of words) {
      const w = raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
      if (!/^\p{Lu}/u.test(w)) continue
      if (wordsOf(w).every((part) => vocabulary.has(part) || COMMON_CAPITALS.has(part))) continue
      out.add(w)
    }
  }
  return [...out]
}

export type TextCheck = {
  sourceCount: number
  status: LegalStatus | null
  /** The two records' own public text (knownTexts()), to tell a word the records use from one they do not. */
  known: readonly string[]
  /** The people either record names: never in the text. */
  names: readonly string[]
}

/**
 * The rules a combined title and summary must meet, as for a record the news
 * scan writes: a title of at most 110 characters; two to four sentences, each
 * citing a source the record has; no one named, by name or by title; no word
 * with a capital the records do not use; and "alleged" or "allegedly" while
 * someone is accused and not convicted. Empty when it passes.
 */
export function checkCombinedText(t: { title: string; summary: string }, ctx: TextCheck): string[] {
  const problems: string[] = []
  const title = t.title.trim()
  if (!title) problems.push('no title')
  else if (title.length > 110) problems.push('the title is over 110 characters')
  if (/\[\d/.test(title)) problems.push('a source marker in the title')
  for (const issue of lintSummary(t.summary, ctx.sourceCount)) problems.push(issue.detail)
  const sentences = [title, ...splitSentences(t.summary)]
  const text = sentences.map(stripMarkers).join(' ')
  if (namesIn([text], ctx.names).length) problems.push('it names a person the records name')
  if (namesByTitle(sentences.map(stripMarkers))) problems.push('it names someone by title')
  const unknown = unknownCapitals(sentences, ctx.known)
  if (unknown.length) problems.push(`it uses words the records do not: ${unknown.join(', ')}`)
  if (ctx.status && ALLEGATION_STATUSES.includes(ctx.status) && !/\ballege(?:d|dly)\b/i.test(t.summary)) {
    problems.push('the summary does not say “alleged” or “allegedly” about the accused')
  }
  return problems
}

/**
 * The two records' own public text, reviewed when they were published, for
 * checkCombinedText(): titles, summaries, places, agencies (listed, and named
 * by a legal step), the outlets and the legal steps. Not the sources' headlines or the statements, which can
 * name people.
 */
export function knownTexts(...drafts: IncidentDraftInput[]): string[] {
  return drafts.flatMap((d) => [
    d.title,
    stripMarkers(d.summary),
    d.city ?? '',
    stateByFips(d.stateFips)?.name ?? '',
    ...d.agenciesInvolved,
    ...d.sources.flatMap((s) => [s.outlet, s.claimAttribution ?? '']),
    ...d.legalEvents.flatMap((e) => [e.description, e.agency ?? '']),
  ])
}

/** The people the records name, whom the combined text must not: the perpetrators named once charged. */
export const namedPeople = (...drafts: IncidentDraftInput[]): string[] => drafts.flatMap((d) => d.perpetratorNames)

// ---------------------------------------------------------------------------
// Field by field, for the page
// ---------------------------------------------------------------------------

export type FieldRow = {
  label: string
  keep: string
  retire: string
  combined: string
  changed: boolean
}

const list = (items: string[], none = 'None') => (items.length ? items.join(', ') : none)
const casualties = (d: IncidentDraftInput) => `${d.deaths ?? 'not stated'} deaths, ${d.injuries ?? 'not stated'} injured`
const perpetrator = (d: IncidentDraftInput) =>
  `${PERPETRATOR_TYPE_META[d.perpetratorType].label}${d.perpetratorCount ? `, ${d.perpetratorCount}` : ''}${d.perpetratorNames.length ? `: ${d.perpetratorNames.join(', ')}` : ''}`
const steps = (d: IncidentDraftInput) => {
  const n = new Map(d.sources.map((s, i) => [s.id, i + 1]))
  return list(d.legalEvents.map((e) => `${LEGAL_EVENT_META[e.eventType].label}, ${formatDate(e.date)}${e.agency ? `, ${e.agency}` : ''} [${n.get(e.sourceId) ?? '?'}]`))
}
const finding = (d: IncidentDraftInput) => {
  const f = officialFinding(timeline(d), d)
  return `${OFFICIAL_FINDING_META[f.finding].label}${f.date ? `, ${formatDate(f.date)}` : ''}${f.agency ? `, ${f.agency}` : ''}${f.sourceN ? ` [${f.sourceN}]` : ''}`
}
const sourceList = (d: IncidentDraftInput) => list(d.sources.map((s, i) => `[${i + 1}] ${s.outlet} (${SOURCE_TYPE_META[s.sourceType].label.toLowerCase()})`))

/** Each field as each record gives it and as the combined record will, in the order the record page shows them. */
export function comparisonRows(keep: IncidentDraftInput, retire: IncidentDraftInput, combined: IncidentDraftInput): FieldRow[] {
  const fields: [string, (d: IncidentDraftInput) => string][] = [
    ['Title', (d) => d.title],
    ['Summary', (d) => d.summary],
    ['Date', (d) => `${formatDateRange(d.dateStart, d.dateEnd, d.datePrecision)}${d.datePrecision !== 'day' ? ` (${d.datePrecision})` : ''}`],
    ['Place', (d) => `${placeText(d)} (${LOCATION_PRECISION_META[d.locationPrecision].label.toLowerCase()}${d.countyFips ? `, county ${d.countyFips}` : ''})`],
    ['Type', (d) => list(d.incidentTypes.map((t) => INCIDENT_TYPE_META[t].label))],
    [
      'Target',
      (d) =>
        `${TARGET_TYPE_META[d.targetType].label}${d.targetAttributes.length ? `: ${d.targetAttributes.map((a) => TARGET_ATTRIBUTE_META[a].label).join(', ')}` : ''}`,
    ],
    ['Severity', (d) => `${d.severity}, ${SEVERITY_META[d.severity as 1 | 2 | 3 | 4 | 5].label.toLowerCase()}`],
    ['Injuries and deaths', casualties],
    ['Property damage', (d) => YES_NO_UNKNOWN_META[d.propertyDamage].label],
    ['Perpetrator', perpetrator],
    ['Bias indicators', (d) => list(d.biasIndicators.map((b) => BIAS_INDICATOR_META[b].label))],
    ['Verification', (d) => `${d.verificationLevel}, ${VERIFICATION_META[d.verificationLevel].label.toLowerCase()}`],
    ['Legal status', (d) => (d.legalStatus ? LEGAL_STATUS_META[d.legalStatus].label : 'Not set')],
    ['Hate-crime charge', (d) => YES_NO_UNKNOWN_META[d.hateCrimeCharged].label],
    ['Official bias finding', finding],
    ['Legal steps', steps],
    ['Investigating agencies', (d) => list(investigatingAgencies(d.agenciesInvolved, timeline(d)).map((a) => a.name))],
    ['Statements', (d) => list(d.statements.map((s) => s.speaker))],
    ['Sources', sourceList],
    ['Tags', (d) => list(d.tags)],
    ['Court cases', (d) => list(d.caseIds)],
  ]
  return fields.map(([label, show]) => {
    const c = show(combined)
    return {
      label,
      keep: show(keep),
      retire: show(retire),
      combined: c,
      changed: c !== show(keep),
    }
  })
}
