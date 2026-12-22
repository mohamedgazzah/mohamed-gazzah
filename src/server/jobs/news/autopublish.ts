/**
 * Publishing straight from a news report (NEWS_AUTOPUBLISH=on; DECISIONS.md,
 * item 84). Pure functions, so every rule is unit-tested:
 *
 *  - autopublishGate(): everything a Claude reading must meet. A reading that
 *    fails any of it stays a lead, exactly as it would with the setting off.
 *  - buildAutoRecord(): the record, built from the reading and the article
 *    alone. Its public text names no one, and the article is its only source.
 *
 * The scan (./scan.ts) then has the news scan's own account publish it through
 * record.autopublish_incident(), which the database allows only for a record
 * that account drafted and no person has edited, as a single-source (V1)
 * report labelled "From news reports; not yet reviewed by an editor."
 *
 * Later reports of the same incident are added to such a record as sources
 * (./coverage.ts; DECISIONS.md, item 93): attachGate() is what each must meet,
 * newSource() the source it becomes, and citeSentences() adds its number to
 * the summary sentences it also reports. With two or more independent news
 * outlets the record becomes V2 (src/lib/news-sources.ts).
 */
import { randomUUID } from 'node:crypto'
import {
  ALLEGATION_STATUSES,
  BIAS_INDICATORS,
  INCIDENT_TYPES,
  INCLUSION_START_DATE,
  LEGAL_EVENT_META,
  LEGAL_STATUS_EVIDENCE,
  SEVERITIES,
  type LeadSource,
  type LegalEventType,
  type LegalStatus,
} from '@/db/enums'
import { AUTO_PUBLISHED_VERIFICATION_LEVEL } from '@/lib/auto-publish'
import { todayIso } from '@/lib/format'
import type { StoredAssessment } from '@/lib/news-assessment'
import { stateByCode } from '@/lib/states'
import { lintSummary, splitSentences } from '@/lib/summary'
import { incidentDraftInput, sourceInput, type IncidentDraftInput } from '@/lib/validation'

export type GateInput = {
  assessment: StoredAssessment
  /** The model that wrote the reading. Null for the keyword rule, which never publishes. */
  model: string | null
  article: {
    url: string | null
    headline: string
    leadSource: LeadSource
    /** The article page itself was read, not only the feed's snippet. */
    fromPage: boolean
  }
  today: string
  /** Records the scan published in the last 24 hours, and the cap (NEWS_AUTOPUBLISH_MAX_PER_DAY); for a backfill, its own total and cap. */
  publishedLast24h: number
  maxPerDay: number
  /** How a reached cap is described (default "daily limit reached"). */
  limitReason?: string
}

export type GateResult = { ok: boolean; reasons: string[] }

function isoDate(v: string | null | undefined): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null
}

function isWebAddress(v: string | null): v is string {
  if (!v) return false
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || u.protocol === 'http:'
  } catch {
    return false
  }
}

function decoded(url: string): string {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

/** The public summary's sentences: trimmed, without source markers, each ending in punctuation. */
export function publicSentences(items: readonly string[] | undefined): string[] {
  return (items ?? [])
    .map((s) => s.replace(/\[\d{1,3}\]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((s) => (/[.!?]["”’)]?$/.test(s) ? s : `${s}.`))
}

// Titles, roles and name particles: words in a name that say nothing about who it is.
const NAME_STOPWORDS = new Set(
  (
    'mr mrs ms miss mx dr prof professor sir dame rev reverend father pastor imam sheikh shaykh rabbi bishop sister brother ' +
    'mayor governor gov senator sen representative rep congressman congresswoman councilman councilwoman councilmember council member ' +
    'commissioner judge justice magistrate attorney prosecutor president vice chief police officer detective det sgt sergeant lieutenant ' +
    'captain capt deputy sheriff trooper agent special director spokesperson spokesman spokeswoman superintendent principal dean ' +
    'chancellor jr sr ii iii iv the and van von der del bin ibn abu umm'
  ).split(' '),
)

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
const wordsOf = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** The names, of those listed, that appear by any distinctive part in any of the texts. */
export function namesIn(texts: readonly string[], names: readonly string[]): string[] {
  const words = new Set(texts.flatMap(wordsOf))
  return names.filter((n) => wordsOf(n).some((w) => w.length >= 3 && !NAME_STOPWORDS.has(w) && words.has(w)))
}

/** "Dr. Smith", "Mayor Jones": someone named by title, whether or not the model listed them. */
export const TITLED_NAME =
  /\b(?:Mr|Mrs|Ms|Mx|Dr|Prof|Rev|Sgt|Det|Lt|Capt|Gov|Sen|Rep)\.?\s+[A-Z][a-z]|\b(?:Mayor|Governor|Senator|Judge|Imam|Sheikh|Officer|Detective|Sheriff|Pastor|Rabbi|Councilman|Councilwoman|Councilmember|Commissioner|Superintendent)\s+[A-Z][a-z]/

/**
 * Whether a reading may be published without an editor. Every condition must
 * hold; the reasons a reading fails are kept with the lead for the editors.
 */
export function autopublishGate(g: GateInput): GateResult {
  const a = g.assessment
  const why: string[] = []

  // Who read it, and what was read.
  if (!g.model) why.push('not read by the model')
  if (g.article.leadSource !== 'news_monitor') why.push('not from a news search')
  if (!g.article.fromPage) why.push('only the feed snippet could be read, not the article')
  if (!isWebAddress(g.article.url)) why.push('no article address')

  // The reading.
  if (a.relevance !== 'new_incident') why.push(`relevance is ${a.relevance}`)
  if (a.confidence !== 'high') why.push(`confidence is ${a.confidence}`)
  const date = isoDate(a.incident_date)
  if (!date) why.push('no incident date')
  else if (date < INCLUSION_START_DATE) why.push('incident before the inclusion window')
  else if (date > g.today) why.push('incident date in the future')
  if (!a.date_precision) why.push('no date precision')
  if (!a.state_code || !stateByCode(a.state_code)) why.push('no state')
  if (!a.incident_types.length) why.push('no incident type')
  if (!a.target_type) why.push('no target')
  if (!a.bias_indicators.length) why.push('no anti-Muslim element')
  if (a.severity === undefined || a.severity === null || !SEVERITIES.includes(a.severity)) why.push('no severity')
  if (a.possible_duplicates.length) why.push(`possible duplicate of ${a.possible_duplicates.join(', ')}`)
  const status = a.legal_status
  if (status && status !== 'unknown') {
    // Every legal status is backed by a dated event; the date must come from the article.
    const stepDate = isoDate(a.legal_status_date)
    if (!stepDate) why.push('legal step without a date')
    else if ((date && stepDate < date) || stepDate > g.today) why.push('legal step date out of range')
  }

  // The text that would be published.
  const title = a.public_title?.trim() ?? ''
  const sentences = publicSentences(a.public_summary)
  if (!title) why.push('no public title')
  else if (title.length > 110) why.push('public title over 110 characters')
  if (sentences.length < 2 || sentences.length > 4) why.push('public summary is not two to four sentences')
  const publicText = [title, ...sentences, a.city ?? '']
  if (!a.person_names) why.push('no list of the people the article names')
  else {
    if (namesIn(publicText, a.person_names).length) why.push('the public text names a person')
    if (namesIn([g.article.headline], a.person_names).length) why.push('the headline names a person')
    if (g.article.url && namesIn([decoded(g.article.url)], a.person_names).length) why.push('the article address names a person')
  }
  if (TITLED_NAME.test(publicText.join(' '))) why.push('the public text names someone by title')
  if (status && ALLEGATION_STATUSES.includes(status) && !/\ballege(?:d|dly)\b/i.test(sentences.join(' '))) {
    why.push('the public summary does not say "allegedly" about the accused')
  }

  if (g.publishedLast24h >= g.maxPerDay) why.push(g.limitReason ?? 'daily limit reached')
  return { ok: why.length === 0, reasons: why }
}

function hostOf(url: string): string {
  return new URL(url).hostname.replace(/^www\./, '')
}

/** A Google News title ends with " - Outlet", and many pages' with " | Outlet"; the source's title is the article's own. */
export function sourceTitle(headline: string, outlet: string): string {
  const h = headline.trim()
  for (const sep of [' - ', ' | ', ' – ', ' — ']) {
    const suffix = `${sep}${outlet}`
    if (h.length > suffix.length && h.toLowerCase().endsWith(suffix.toLowerCase())) return h.slice(0, -suffix.length).trim()
  }
  return h
}

/** The legal event that backs a status: the one of the same name, which every status but "unknown" has. */
export function eventFor(status: Exclude<LegalStatus, 'unknown'>): LegalEventType {
  const evidence = LEGAL_STATUS_EVIDENCE[status]
  return evidence.includes(status as LegalEventType) ? (status as LegalEventType) : evidence[0]!
}

export type AutoRecordInput = {
  /** A reading that passed autopublishGate(). */
  assessment: StoredAssessment
  model: string
  /** `outlet` and `publishedAt` as the page gives them where it does; `wire` the news agency of a wire story another outlet carries. */
  article: { url: string; headline: string; outlet: string | null; publishedAt: Date | null; wire?: string | null }
  leadId: string
  today: string
  newId?: () => string
}

/**
 * The record for a reading that passed the gate, checked with the same
 * validation as an editor's draft (it throws if anything fails). Public text
 * comes only from public_title and public_summary; no names, no statements,
 * no case links; the article is source [1] and backs every sentence.
 */
export function buildAutoRecord(input: AutoRecordInput): IncidentDraftInput {
  const { assessment: a, article, model } = input
  const newId = input.newId ?? randomUUID
  const sourceId = newId()
  const outlet = article.outlet?.trim() || hostOf(article.url)
  const status: LegalStatus = a.legal_status ?? 'unknown'
  const eventType = status === 'unknown' ? null : eventFor(status)
  const city = a.city?.trim() || null
  return incidentDraftInput.parse({
    id: null,
    title: a.public_title?.trim() ?? '',
    summary: publicSentences(a.public_summary)
      .map((s) => `${s}[1]`)
      .join(' '),
    dateStart: a.incident_date,
    dateEnd: null,
    datePrecision: a.date_precision,
    stateFips: stateByCode(a.state_code ?? '')?.fips ?? '',
    countyFips: null,
    city,
    // No coordinates: the scan does not geocode, so the record is mapped by state until an editor places it.
    lat: null,
    lng: null,
    locationPrecision: city ? 'city' : 'state',
    incidentTypes: INCIDENT_TYPES.filter((t) => a.incident_types.includes(t)),
    targetType: a.target_type,
    targetAttributes: [],
    severity: a.severity,
    deaths: null,
    injuries: null,
    propertyDamage: 'unknown',
    perpetratorType: 'unknown',
    perpetratorCount: null,
    perpetratorNames: [],
    biasIndicators: BIAS_INDICATORS.filter((b) => a.bias_indicators.includes(b)),
    verificationLevel: AUTO_PUBLISHED_VERIFICATION_LEVEL,
    legalStatus: status,
    hateCrimeCharged: a.hate_crime_charged,
    agenciesInvolved: [],
    relatedIncidentIds: [],
    tags: [],
    caseIds: [],
    editorNotes: [
      `Published automatically by the news scan (${model}) from lead ${input.leadId}. No editor has reviewed it yet.`,
      `Article: ${article.url}`,
      `The scan's reading, unverified: ${a.summary} Why: ${a.reason}`,
      'To confirm it: check every fact against the article, fix what needs fixing (the map position at least), save, and submit it for review.',
    ].join('\n'),
    sources: [
      {
        id: sourceId,
        url: article.url,
        outlet: outlet.slice(0, 200),
        title: sourceTitle(article.headline, outlet).slice(0, 500),
        author: null,
        publishedDate: article.publishedAt ? todayIso(article.publishedAt) : null,
        accessedDate: input.today,
        sourceType: 'news',
        // A wire story carried by another outlet counts as the agency's (src/lib/news-sources.ts).
        claimAttribution: article.wire ?? null,
      },
    ],
    legalEvents: eventType
      ? [{ id: newId(), date: a.legal_status_date, eventType, description: LEGAL_EVENT_META[eventType].description, sourceId, caseId: null }]
      : [],
    statements: [],
  })
}

// ---------------------------------------------------------------------------
// Adding a further report to a record the scan published (./coverage.ts)
// ---------------------------------------------------------------------------

/** Sources a record from news reports may gather this way; past it, further reports wait for an editor. */
export const MAX_AUTO_SOURCES = 20

export type AttachInput = {
  /** The reading of the new article. */
  assessment: StoredAssessment
  model: string | null
  article: {
    url: string
    /** Its headline, and the outlet and title the source would show. */
    headline: string
    outlet: string
    title: string
    leadSource: LeadSource
    /** The page itself was read (or, for a Bluesky post, its whole text). */
    fullText: boolean
  }
  match: { confidence: string; sameRecord: boolean }
  /** The record's sources so far. */
  sourceCount: number
}

/**
 * Whether an article may be added to a record the scan published, by itself.
 * Anything else becomes an update lead for the editors, with the record named.
 */
export function attachGate(g: AttachInput): GateResult {
  const a = g.assessment
  const why: string[] = []
  if (!g.model) why.push('not read by the model')
  if (!g.match.sameRecord) why.push('not matched to the record')
  else if (g.match.confidence !== 'high') why.push(`the match is ${g.match.confidence} confidence`)
  if (a.relevance !== 'new_incident') why.push(a.relevance === 'case_update' ? 'it reports a new development in the case, for an editor to add' : `relevance is ${a.relevance}`)
  if (!g.article.fullText) why.push('only the feed snippet could be read, not the article')
  if (!isWebAddress(g.article.url) || /^https:\/\/news\.google\.com\//.test(g.article.url)) why.push('no article address')
  // The source's outlet, title and address are published: they must name no one either.
  if (!a.person_names) why.push('no list of the people the article names')
  else {
    if (namesIn([g.article.headline, g.article.title, g.article.outlet], a.person_names).length) why.push('the headline or outlet names a person')
    if (namesIn([decoded(g.article.url)], a.person_names).length) why.push('the article address names a person')
  }
  if (TITLED_NAME.test(`${g.article.title} ${g.article.outlet}`)) why.push('the source names someone by title')
  if (g.sourceCount >= MAX_AUTO_SOURCES) why.push(`the record has ${MAX_AUTO_SOURCES} sources already`)
  return { ok: why.length === 0, reasons: why }
}

/** The source type of an article the scan found: a news report, an organization's release, or a social-media post. */
export function sourceTypeFor(leadSource: LeadSource, url: string): 'news' | 'advocacy_org' | 'social_media' {
  if (/^https:\/\/bsky\.app\//.test(url)) return 'social_media'
  return leadSource === 'news_monitor' ? 'news' : 'advocacy_org'
}

export type NewSourceInput = {
  url: string
  headline: string
  /** The outlet as the page names it, else the feed's, else the address's host. */
  outlet: string | null
  publishedAt: Date | null
  wire: string | null
  leadSource: LeadSource
  today: string
  id?: string
}

/** A complete source for an article: outlet, title, address and date, as an editor's draft would hold it. */
export function newSource(n: NewSourceInput) {
  const outlet = (n.outlet?.trim() || hostOf(n.url)).slice(0, 200)
  return sourceInput.parse({
    id: n.id ?? randomUUID(),
    url: n.url,
    outlet,
    title: (sourceTitle(n.headline, outlet) || n.url).slice(0, 500),
    author: null,
    publishedDate: n.publishedAt ? todayIso(n.publishedAt) : null,
    accessedDate: n.today,
    sourceType: sourceTypeFor(n.leadSource, n.url),
    claimAttribution: n.wire ?? null,
  })
}

/**
 * The summary with source [n] cited on the sentences the new article also
 * reports (1 = the first sentence), after the markers already there. The
 * words do not change; null if the result would not pass the summary check.
 */
export function citeSentences(summary: string, sentences: readonly number[], n: number, sourceCount: number): string | null {
  const parts = splitSentences(summary)
  const wanted = new Set(sentences.filter((i) => Number.isInteger(i) && i >= 1 && i <= parts.length))
  // Each marker goes in right after its sentence, in the summary as written, so nothing else moves.
  let out = ''
  let from = 0
  for (const [i, part] of parts.entries()) {
    const at = summary.indexOf(part, from)
    if (at < 0) return null
    const end = at + part.length
    out += summary.slice(from, end) + (wanted.has(i + 1) && !part.endsWith(`[${n}]`) ? `[${n}]` : '')
    from = end
  }
  out += summary.slice(from)
  return lintSummary(out, sourceCount).length ? null : out
}
