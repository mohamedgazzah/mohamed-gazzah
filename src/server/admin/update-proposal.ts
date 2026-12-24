/**
 * A prepared update of a published record (DECISIONS.md, item 100): its
 * sources read again, the coverage found since, and the whole record written
 * again from all of them, for an editor to read and vote on. The rules, as
 * pure functions, unit-tested (tests/unit/prepared-update.test.ts); loading,
 * the model's calls and the vote are in ./prepared-updates.ts, and the
 * database's own rules in drizzle/0015_prepared_updates_rules.sql.
 *
 *  - parseGivenUrls(), candidatesFrom(): the articles to read, given ones
 *    first, none already a source, at most MAX_CANDIDATES.
 *  - applyClasses(): Claude's sorting of the reports that match (their kind,
 *    a copy of another, part of the harassment), checked.
 *  - numberedSources(), levelOf(): the record's sources keep their numbers
 *    and the new ones follow, oldest first; verification by the shared
 *    independence rule (src/lib/news-sources.ts), with copies not counted.
 *  - proposedFrom(): the written record as the draft Approve saves, and every
 *    check it must pass (the record's validation, the public-text checks of a
 *    combination, the publish blockers, the official finding).
 *  - sourcesOnly(): when it cannot be written: the new sources added and
 *    cited as the leads inbox adds them (./lead-group.ts), nothing rewritten.
 *  - updateFingerprint(): what the page showed, for the vote.
 */
import { randomUUID } from 'node:crypto'
import {
  BIAS_INDICATORS,
  CHARGED_OR_LATER,
  DATE_PRECISIONS,
  INCIDENT_TYPES,
  INCLUSION_START_DATE,
  LEGAL_EVENT_META,
  LEGAL_EVENT_TYPES,
  LEGAL_STATUSES,
  LEGAL_STATUS_EVIDENCE,
  LOCATION_PRECISIONS,
  OFFICIAL_FINDINGS,
  PERPETRATOR_TYPES,
  SOURCE_TYPES,
  SOURCE_TYPE_META,
  STATEMENT_TYPES,
  TARGET_ATTRIBUTES,
  TARGET_TYPES,
  YES_NO_UNKNOWN,
  type LegalEventType,
  type SourceType,
  type VerificationLevel,
} from '@/db/enums'
import { formatDate, plural } from '@/lib/format'
import { BACKFILL_TAG } from '@/lib/inclusion'
import { independentOutlets } from '@/lib/news-sources'
import { officialFinding, withOfficialFinding } from '@/lib/official-finding'
import { MAX_CANDIDATES, MAX_GIVEN_URLS, MAX_QUERIES, PUBLIC_NOTE_CHARS, type Candidate, type CandidateVia, type ChangeLine } from '@/lib/prepared-update'
import { stateByCode, stateByFips } from '@/lib/states'
import { splitSentences, stripMarkers } from '@/lib/summary'
import { incidentDraftInput, legalEventInput, statementInput, wordCount, type IncidentDraftInput, type LegalEventInput, type SourceInput, type StatementInput } from '@/lib/validation'
import { agencyName, namesIn } from '@/server/jobs/news/autopublish'
import type { SameIncident } from '@/server/jobs/news/assess'
import type { FeedItem } from '@/server/jobs/news/feeds'
import { headlineKey, isGoogleNewsLink, isPublicWebAddress, normalizeUrl } from '@/server/jobs/news/parse'
import type { UpdatedRecord } from '@/server/jobs/news/update-calls'
import { checkCombinedText, comparisonRows, knownTexts, namedPeople, renderSentences, sourceKey, type FieldRow } from './combine-proposal'
import { attachGroup, type LeadReport } from './lead-group'
import { articleSource, draftContent, fingerprint, type LeadArticle } from './lead-proposal'

const squash = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
const fold = (s: string | null | undefined) => squash(s).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
const isIso = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
const oneOf = <T extends string>(values: readonly T[], v: string): v is T => (values as readonly string[]).includes(v)
const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const inWords = (n: number) => NUMBER_WORDS[n] ?? String(n)
const decodedUrl = (url: string) => {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

// ---------------------------------------------------------------------------
// The articles to read
// ---------------------------------------------------------------------------

/** The article addresses an editor or the job gives: one per line, or separated by commas or spaces; public web pages only. */
export function parseGivenUrls(raw: string | readonly string[] | null | undefined): { urls: string[]; problems: string[] } {
  const parts = (typeof raw === 'string' ? [raw] : (raw ?? [])).flatMap((r) => r.split(/[\s,]+/)).map((s) => s.trim()).filter(Boolean)
  const urls: string[] = []
  const problems: string[] = []
  const seen = new Set<string>()
  for (const p of parts) {
    let ok = false
    try {
      const u = new URL(p)
      ok = (u.protocol === 'https:' || u.protocol === 'http:') && p.length <= 2000 && isPublicWebAddress(p)
    } catch {
      ok = false
    }
    if (!ok) {
      problems.push(`“${p.slice(0, 120)}” is not the address of a public web page.`)
      continue
    }
    const key = sourceKey(p)
    if (seen.has(key)) continue
    seen.add(key)
    urls.push(p)
  }
  if (urls.length > MAX_GIVEN_URLS) problems.push(`Give at most ${MAX_GIVEN_URLS} addresses; ${urls.length} were given.`)
  return { urls: urls.slice(0, MAX_GIVEN_URLS), problems }
}

/** The searches' window: from three days before the incident to now. */
export function searchWindowOf(dateStart: string, now: Date): { start: Date; end: Date } {
  const start = new Date(Date.parse(`${dateStart}T00:00:00Z`) - 3 * 86_400_000)
  return { start: start < now ? start : new Date(now.getTime() - 86_400_000), end: now }
}

/** Claude's searches, cleaned: at most MAX_QUERIES, each a line of at most 150 characters, without operators, no two alike. */
export function cleanQueries(raw: readonly string[]): string[] {
  const out: string[] = []
  for (const q of raw) {
    const clean = squash(q.replace(/[\u0000-\u001f]/g, ' '))
      .split(' ')
      .filter((w) => !/^(OR|AND|NOT)$/.test(w) && !/^-|^[a-z]+:/i.test(w))
      .join(' ')
      .slice(0, 150)
    if (clean.replace(/"/g, '').trim().length >= 3 && !out.some((o) => fold(o) === fold(clean))) out.push(clean)
    if (out.length === MAX_QUERIES) break
  }
  return out
}

/** Searches from the record itself, when Claude's cannot be had: the place with what happened, and the title's words. */
export function fallbackQueries(d: Pick<IncidentDraftInput, 'title' | 'city' | 'stateFips'>): string[] {
  const state = stateByFips(d.stateFips)?.name ?? ''
  const title = d.title.replace(/[^\p{L}\p{N}' -]+/gu, ' ').split(/\s+/).filter(Boolean).slice(0, 9).join(' ')
  return cleanQueries([...(d.city ? [`"${d.city}" ${state} Muslim`] : []), title])
}

const KEYS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

/**
 * The articles to read: the given addresses first, then those the searches
 * found (in the order found), none that is already one of the record's
 * sources (by address, or by headline for a Google News link), none twice,
 * at most MAX_CANDIDATES. Each one left out is said.
 */
export function candidatesFrom(input: {
  given: readonly { url: string; via: Extract<CandidateVia, 'editor' | 'job'> }[]
  found: readonly FeedItem[]
  sources: readonly Pick<SourceInput, 'url' | 'title'>[]
  max?: number
}): { candidates: Candidate[]; dropped: { url: string; headline: string; why: string }[] } {
  const max = input.max ?? MAX_CANDIDATES
  const byUrl = new Map<string, number>()
  const byHeadline = new Map<string, number>()
  input.sources.forEach((s, i) => {
    byUrl.set(sourceKey(s.url), i + 1)
    const n = normalizeUrl(s.url)
    if (n) byUrl.set(sourceKey(n), i + 1)
    if (s.title) byHeadline.set(fold(headlineKey(s.title)), i + 1)
  })
  const candidates: Candidate[] = []
  const dropped: { url: string; headline: string; why: string }[] = []
  const seenUrl = new Set<string>()
  const byStory = new Map<string, Candidate>()
  const consider = (c: Omit<Candidate, 'key' | 'readUrl'>) => {
    const keyed = isGoogleNewsLink(c.url) ? null : sourceKey(normalizeUrl(c.url) ?? c.url)
    const headline = c.headline ? fold(headlineKey(c.headline, c.outlet)) : ''
    const asSource = (keyed && byUrl.get(keyed)) || (headline && byHeadline.get(headline)) || null
    if (asSource) {
      dropped.push({ url: c.url, headline: c.headline, why: `already one of the record’s sources ([${asSource}])` })
      return
    }
    if (keyed && seenUrl.has(keyed)) return
    const earlier = headline ? byStory.get(headline) : undefined
    if (earlier) {
      // One story from Google News and from GDELT: the publisher's own address spares finding it from the Google link.
      if (earlier.readUrl === null && keyed) {
        Object.assign(earlier, { url: c.url, readUrl: c.url, via: c.via, publishedAt: earlier.publishedAt ?? c.publishedAt })
        seenUrl.add(keyed)
      }
      return
    }
    if (keyed) seenUrl.add(keyed)
    if (candidates.length >= max) {
      dropped.push({ url: c.url, headline: c.headline, why: `not read: a preparation reads at most ${max} articles` })
      return
    }
    const added: Candidate = { ...c, key: KEYS[candidates.length] ?? String(candidates.length + 1), readUrl: isGoogleNewsLink(c.url) ? null : c.url }
    candidates.push(added)
    if (headline) byStory.set(headline, added)
  }
  for (const g of input.given) consider({ url: g.url, headline: '', outlet: null, publishedAt: null, snippet: null, via: g.via })
  for (const f of input.found) {
    const via: CandidateVia = f.feed.includes('gdelt') ? 'gdelt' : 'google'
    consider({ url: f.url, headline: squash(f.headline), outlet: f.outlet, ...(f.site ? { site: f.site } : {}), publishedAt: f.publishedAt, snippet: f.snippet, via, query: f.matchedTerms[0] })
  }
  return { candidates, dropped }
}

/** Only a clear match counts: the model names this record, with high confidence. */
export function matchOutcome(m: Pick<SameIncident, 'same_incident_as' | 'confidence'>, recordId: string): 'match' | 'unclear' | 'not_same' {
  if (m.same_incident_as.trim() !== recordId) return 'not_same'
  return m.confidence === 'high' ? 'match' : 'unclear'
}

// ---------------------------------------------------------------------------
// What each report that matches is
// ---------------------------------------------------------------------------

/**
 * Claude's sorting applied to the reports that match, checked: a source type
 * it knows (else news, said); a copy of one of the record's sources ("[n]")
 * or of another report that matches (its key), else none; part of the
 * harassment or not. A report it did not sort is left out, to be safe.
 */
export function applyClasses(
  candidates: readonly Candidate[],
  classes: readonly { key: string; source_type: string; copy_of: string; copy_reason: string; harassment: boolean; harassment_reason: string }[],
  sourceCount: number,
): Candidate[] {
  const matches = new Set(candidates.filter((c) => c.outcome === 'match').map((c) => c.key))
  const byKey = new Map(classes.map((c) => [c.key.trim().toUpperCase(), c]))
  return candidates.map((c) => {
    if (c.outcome !== 'match') return c
    const k = byKey.get(c.key)
    if (!k) return { ...c, outcome: 'failed', reason: 'Claude did not say what kind of report it is, or whether it is part of the harassment: left out to be safe. Add it by hand if it belongs.' }
    const type = k.source_type.trim()
    if (k.harassment) {
      return {
        ...c,
        outcome: 'harassment',
        harassment: true,
        // Its kind is shown where it is listed; it is never a source.
        ...(oneOf(SOURCE_TYPES, type) ? { sourceType: type } : {}),
        harassmentReason: squash(k.harassment_reason) || 'Claude judged it part of the harassment.',
        reason: 'Part of the harassment: listed, never added, and nothing in it is used.',
      }
    }
    const sourceType: SourceType = oneOf(SOURCE_TYPES, type) ? type : 'news'
    const raw = k.copy_of.trim().toUpperCase()
    const n = /^\[?(\d{1,3})\]?$/.exec(raw)?.[1]
    const copyOf = n && Number(n) >= 1 && Number(n) <= sourceCount ? `[${Number(n)}]` : raw && raw !== c.key && matches.has(raw) ? raw : null
    return {
      ...c,
      sourceType,
      copyOf,
      copyReason: copyOf ? squash(k.copy_reason) || 'Claude judged it a copy.' : '',
      harassment: false,
      harassmentReason: '',
      reason: oneOf(SOURCE_TYPES, type) ? c.reason : `${c.reason ?? ''} Claude gave the kind “${type.slice(0, 40)}”, not one the record knows: listed as news.`.trim(),
    }
  })
}

// ---------------------------------------------------------------------------
// Sources and verification
// ---------------------------------------------------------------------------

const dateOf = (iso: string | null | undefined) => (iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso) : null)

/** A report that matches, as the article the leads inbox adds (articleSource()). */
export function articleOf(c: Candidate): LeadArticle {
  return {
    url: c.readUrl ?? c.url,
    headline: c.headline || c.readUrl || c.url,
    outlet: c.outlet,
    publishedAt: dateOf(c.publishedAt),
    leadSource: c.sourceType === 'news' ? 'news_monitor' : 'org_feed',
    wire: c.wire ?? null,
    author: c.author ?? null,
  }
}

/** The reports added: those that match, read in full, sorted, not part of the harassment; oldest first. */
export function addedReports(candidates: readonly Candidate[]): Candidate[] {
  return candidates
    .filter((c) => c.outcome === 'match' && c.fromPage && c.harassment === false && c.sourceType)
    .sort((a, b) => (dateOf(a.publishedAt)?.getTime() ?? Infinity) - (dateOf(b.publishedAt)?.getTime() ?? Infinity) || a.key.localeCompare(b.key))
}

/**
 * The added reports whose source would name someone the readings or the record name, in its
 * address, title or outlet, each with a note for the editor. A source is published as it is, so
 * such a report is left out before the record is written and nothing in it is used, as the scan
 * and the research publish hold a record with such a source for an editor (DECISIONS.md, item 113).
 */
export function namingSources(added: readonly Candidate[], names: readonly string[], today: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const c of added) {
    const s = articleSource(articleOf(c), today)
    const parts: [string, string][] = [
      ['address', decodedUrl(s.url)],
      ['title', s.title],
      ['outlet', s.outlet],
    ]
    const hits = parts.flatMap(([part, text]) => {
      const who = namesIn([text], names)
      return who.length ? [{ part, who }] : []
    })
    if (!hits.length) continue
    const who = [...new Set(hits.flatMap((h) => h.who))]
    out.set(
      c.key,
      `Not added: ${s.outlet} (${s.url}). Its ${hits.map((h) => h.part).join(' and ')} ${hits.length === 1 ? 'names' : 'name'} ${who.join(', ')}, and a source is published as it is, so nothing in it is used.`,
    )
  }
  return out
}

export type Numbered = {
  /** The record's sources, then the new ones. */
  sources: SourceInput[]
  /** Each added report's number, by its key. */
  numberOf: Map<string, number>
  /** Sources ([n]) that copy another: not independent reporting. */
  copies: Set<number>
}

/** The record's sources keep their numbers; the new ones follow, oldest first, each of the kind Claude gave. */
export function numberedSources(current: IncidentDraftInput, added: readonly Candidate[], today: string, newId: () => string = randomUUID): Numbered {
  const sources = [...current.sources]
  const numberOf = new Map<string, number>()
  for (const c of added) {
    if (sources.length >= 50) break
    const s = articleSource(articleOf(c), today, newId())
    sources.push({ ...s, sourceType: c.sourceType ?? s.sourceType })
    numberOf.set(c.key, sources.length)
  }
  const copies = new Set<number>()
  for (const c of added) {
    const n = numberOf.get(c.key)
    if (n && c.copyOf) copies.add(n)
  }
  return { sources, numberOf, copies }
}

/**
 * Verification by the shared rule (two independent news outlets: V2), never
 * lowered, with copies and reprints not counted; and the line saying why.
 */
export function levelOf(current: Pick<IncidentDraftInput, 'verificationLevel'>, sources: readonly SourceInput[], copies: ReadonlySet<number>): { level: VerificationLevel; line: string | null } {
  const was = current.verificationLevel
  const counted = sources.filter((_, i) => !copies.has(i + 1))
  const outlets = independentOutlets(counted)
  if ((was === 'V0' || was === 'V1') && outlets >= 2) {
    return { level: 'V2', line: `Verification: ${was} → V2 (independently reported): ${inWords(outlets)} independent news outlets report it.` }
  }
  if ((was === 'V0' || was === 'V1') && copies.size && independentOutlets(sources) >= 2) {
    return { level: was, line: `Verification stays ${was}: a reprint or copy of another source does not count as independent reporting.` }
  }
  return { level: was, line: null }
}

// ---------------------------------------------------------------------------
// The record as it stands, for the model
// ---------------------------------------------------------------------------

/** The record, a line per field, with its codes, for the writer. Names of people charged are left out: they stay as they are. */
export function recordLines(d: IncidentDraftInput, status: string): string[] {
  const n = new Map(d.sources.map((s, i) => [s.id, i + 1]))
  const state = stateByFips(d.stateFips)
  const none = (items: readonly string[]) => (items.length ? items.join(', ') : 'none')
  const count = (v: number | null) => (v === null ? 'not stated' : String(v))
  return [
    `Id: ${d.id ?? 'new'}`,
    `Status: ${status}`,
    `Title: ${d.title}`,
    'Summary:',
    ...splitSentences(d.summary).map((s, i) => `  ${i + 1}. ${s}`),
    `Date: ${d.dateStart}${d.dateEnd ? ` to ${d.dateEnd}` : ''} (precision ${d.datePrecision})`,
    `Place: ${d.city ?? '(no city)'}, ${state?.code ?? d.stateFips} (location precision ${d.locationPrecision}${d.countyFips ? `; county FIPS ${d.countyFips}` : ''})`,
    `Incident types: ${none(d.incidentTypes)}`,
    `Target type: ${d.targetType}; attributes: ${none(d.targetAttributes)}`,
    `Severity: ${d.severity}`,
    `Deaths: ${count(d.deaths)}; injuries: ${count(d.injuries)}; property damage: ${d.propertyDamage}`,
    `Perpetrator type: ${d.perpetratorType}; count: ${count(d.perpetratorCount)}${d.perpetratorNames.length ? `; ${plural(d.perpetratorNames.length, 'person')} named once charged (kept as they are)` : ''}`,
    `Bias indicators: ${none(d.biasIndicators)}`,
    `Verification: ${d.verificationLevel}`,
    `Legal status: ${d.legalStatus ?? 'not set'}`,
    `Hate-crime charge: ${d.hateCrimeCharged}`,
    `Official finding: ${officialFinding(d.legalEvents.map((e) => ({ date: e.date, event_type: e.eventType, agency: e.agency })), d).finding}`,
    `Agencies: ${none(d.agenciesInvolved)}`,
    'Legal steps:',
    ...(d.legalEvents.length ? d.legalEvents.map((e) => `  - ${e.eventType}, ${e.date}${e.agency ? `, ${e.agency}` : ''}: ${e.description} [${n.get(e.sourceId) ?? '?'}]`) : ['  none']),
    'Statements:',
    ...(d.statements.length
      ? d.statements.map(
          (s) =>
            `  - ${s.statementType}: ${s.speaker}${s.speakerRole ? `, ${s.speakerRole}` : ''}${s.organization ? `, ${s.organization}` : ''}${s.date ? `, ${s.date}` : ''}: ${s.quote ? `“${s.quote}”` : ''}${s.quote && s.paraphrase ? ' / ' : ''}${s.paraphrase ?? ''} [${n.get(s.sourceId) ?? '?'}]`,
        )
      : ['  none']),
    `Tags: ${none(d.tags)}`,
  ]
}

// ---------------------------------------------------------------------------
// The written record, checked
// ---------------------------------------------------------------------------

export type WriteContext = {
  recordId: string
  today: string
  /** The proposed record's sources, numbered (numberedSources()). */
  numbered: Numbered
  /** Words the public text may use: the record's own text and the texts of the sources read in full (knownTexts() and more). */
  known: readonly string[]
  /** The people the readings of the new reports name, besides those the writer lists. */
  names: readonly string[]
  /** The counties the readings of the new reports name, for the editor (the county is not part of the rewrite: an editor sets it). */
  counties?: readonly string[]
  /** Notes for the editor from before the writing: the reports left out (namingSources()). */
  notes?: readonly string[]
  newId?: () => string
}

export type Proposed = {
  draft: IncidentDraftInput
  changes: ChangeLine[]
  notes: string[]
  publicNote: string
  /** The checks it fails; empty when it can be put to the editor. */
  problems: string[]
}

const MAX_NOTES = 19_000

/** The record's private notes with the update's notes added, as long as they fit. */
function notesWith(existing: string, heading: string, lines: readonly string[]): string {
  let out = existing
  for (const line of [heading, ...lines.map((l) => `- ${l}`)]) if (out.length + line.length + 1 < MAX_NOTES) out = out ? `${out}\n${line}` : line
  return out
}

/** The rules of publish_blockers() in drizzle/0002_rules.sql, for a draft not saved yet; names in its words. */
export function draftBlockers(d: IncidentDraftInput): string[] {
  const b: string[] = []
  if (!d.sources.length) b.push('no_source')
  if (d.verificationLevel === 'V0') b.push('verification_level_v0')
  if (!d.legalStatus) b.push('legal_status_missing')
  else if (d.legalStatus !== 'unknown' && !d.legalEvents.some((e) => LEGAL_STATUS_EVIDENCE[d.legalStatus!].includes(e.eventType))) b.push('legal_status_without_event')
  if (!d.summary.trim()) b.push('summary_missing')
  if (!d.biasIndicators.length) b.push('bias_indicator_missing')
  if (d.perpetratorNames.length && !(d.legalStatus && CHARGED_OR_LATER.includes(d.legalStatus))) b.push('names_require_charge')
  if (d.dateStart < INCLUSION_START_DATE && !d.tags.includes(BACKFILL_TAG)) b.push('before_inclusion_window')
  return b
}

const BLOCKER_WORDS: Record<string, string> = {
  no_source: 'the record has no source',
  verification_level_v0: 'the verification level is V0',
  legal_status_missing: 'no legal status',
  legal_status_without_event: 'the legal status has no legal step of a type that establishes it',
  summary_missing: 'no summary',
  bias_indicator_missing: 'no bias indicator',
  names_require_charge: 'people are named while no one is charged',
  before_inclusion_window: 'the incident is before January 1, 2020',
}

const sameStepKey = (type: string, date: string, n: number) => `${type}|${date}|${n}`
const statementKey = (speaker: string, said: string | null) => `${fold(speaker)}|${fold(said)}`

/**
 * The written record as the draft Approve saves: every field from the model's
 * answer, checked against the codes the record knows; the record's sources
 * with the new ones after them; the legal steps and statements keeping the
 * ids of those the record has; the place's coordinates and county kept while
 * the place is the same; the people named once charged, the court cases and
 * the related records as they are. Then every check it must pass.
 */
export function proposedFrom(current: IncidentDraftInput, w: UpdatedRecord, ctx: WriteContext): Proposed {
  const newId = ctx.newId ?? randomUUID
  const problems: string[] = []
  const notes: string[] = [...(ctx.notes ?? [])]
  const { sources, copies } = ctx.numbered
  const count = sources.length
  const idOf = (n: number) => sources[n - 1]?.id ?? null
  const names = [...new Set([...w.person_names.map(squash).filter(Boolean), ...ctx.names, ...namedPeople(current)])]

  const code = <T extends string>(values: readonly T[], v: string, field: string, fallback: T): T => {
    const t = v.trim()
    if (oneOf(values, t)) return t
    problems.push(`${field}: “${t.slice(0, 60)}” is not one of the codes given.`)
    return fallback
  }
  const codesOf = <T extends string>(values: readonly T[], list: readonly string[], field: string): T[] => {
    const out: T[] = []
    for (const v of list) {
      const t = v.trim()
      if (!oneOf(values, t)) problems.push(`${field}: “${t.slice(0, 60)}” is not one of the codes given.`)
      else if (!out.includes(t)) out.push(t)
    }
    return out
  }
  const severity = (v: number): number => {
    if (Number.isInteger(v) && v >= 1 && v <= 5) return v
    problems.push('severity: give a whole number from 1 to 5.')
    return current.severity
  }
  const number = (v: number, field: string): number | null => {
    if (v === -1) return null
    if (Number.isInteger(v) && v >= 0) return v
    problems.push(`${field}: give a whole number, or -1 when no source says.`)
    return null
  }

  // When and where.
  const dateStart = w.date_start.trim()
  if (!isIso(dateStart)) problems.push(`date_start: “${dateStart}” is not a date as YYYY-MM-DD.`)
  const dateEnd = w.date_end.trim()
  if (dateEnd && !isIso(dateEnd)) problems.push(`date_end: “${dateEnd}” is not a date as YYYY-MM-DD, or "" for one day.`)
  const state = stateByCode(w.state_code.trim().toUpperCase())
  if (!state) problems.push(`state_code: “${w.state_code}” is not a state’s two letters.`)
  const stateFips = state?.fips ?? current.stateFips
  const city = squash(w.city).slice(0, 100) || null
  const samePlace = stateFips === current.stateFips && fold(city) === fold(current.city)
  const county = (ctx.counties ?? []).map(squash).find(Boolean) ?? ''
  if (!samePlace && current.countyFips) notes.push(`The place changes, so the county code (${current.countyFips}) is cleared${county ? `; the county, as a source names it: ${county}` : ''}. Set it in the editor if it is known.`)
  else if (county && !current.countyFips) notes.push(`County, as a source names it: ${county}. The record has no code for it; set it in the editor.`)

  // Legal steps, keeping the record's own ids where they are the same step.
  const existingSteps = new Map(current.legalEvents.map((e) => [sameStepKey(e.eventType, e.date, current.sources.findIndex((s) => s.id === e.sourceId) + 1), e]))
  const legalEvents: LegalEventInput[] = []
  const stepKeys = new Set<string>()
  const lastDay = ctx.today
  w.legal_steps.forEach((s, i) => {
    const label = `legal_steps ${i + 1}`
    const type = s.event_type.trim()
    if (!oneOf(LEGAL_EVENT_TYPES, type)) return void problems.push(`${label}: “${type.slice(0, 60)}” is not one of the legal step codes.`)
    const date = s.date.trim()
    if (!isIso(date)) return void problems.push(`${label}: “${date}” is not a date as YYYY-MM-DD.`)
    if (isIso(dateStart) && date < dateStart) return void problems.push(`${label}: dated ${date}, before the incident (${dateStart}).`)
    if (date > lastDay) return void problems.push(`${label}: dated ${date}, after today.`)
    if (!Number.isInteger(s.source) || s.source < 1 || s.source > count) return void problems.push(`${label}: cites [${s.source}], which is not one of the sources.`)
    const key = sameStepKey(type, date, s.source)
    if (stepKeys.has(key)) return
    stepKeys.add(key)
    const own = squash(s.description).slice(0, 1000)
    const description = own && !namesIn([own], names).length ? own : LEGAL_EVENT_META[type].description
    const kept = existingSteps.get(key)
    const ev = legalEventInput.safeParse({ id: kept?.id ?? newId(), date, eventType: type, description, sourceId: idOf(s.source), caseId: kept?.caseId ?? null, agency: agencyName(s.agency, names) })
    if (!ev.success) return void problems.push(`${label}: ${ev.error.issues[0]?.message ?? 'not valid'}`)
    legalEvents.push(ev.data)
  })
  for (const [key, e] of existingSteps) {
    if (!stepKeys.has(key)) notes.push(`The record’s legal step “${LEGAL_EVENT_META[e.eventType].label}”, dated ${formatDate(e.date)}, is not in the update.`)
  }

  // Statements, by the rules the leads inbox adds them with.
  const status = code(LEGAL_STATUSES, w.legal_status, 'legal_status', current.legalStatus ?? 'unknown')
  const charged = CHARGED_OR_LATER.includes(status)
  const existingStatements = new Map(current.statements.map((s) => [statementKey(s.speaker, s.quote || s.paraphrase), s]))
  const statements: StatementInput[] = []
  const saidKeys = new Set<string>()
  w.statements.forEach((s, i) => {
    const label = `statements ${i + 1}`
    const speaker = squash(s.speaker).slice(0, 200)
    const type = s.statement_type.trim()
    if (!speaker) return void problems.push(`${label}: no speaker.`)
    if (!oneOf(STATEMENT_TYPES, type)) return void problems.push(`${label}: “${type.slice(0, 40)}” is not one of the statement codes.`)
    if (!Number.isInteger(s.source) || s.source < 1 || s.source > count) return void problems.push(`${label}: cites [${s.source}], which is not one of the sources.`)
    const organization = squash(s.organization).slice(0, 200)
    if (type === 'community' && !organization) return void notes.push(`A statement by a community member who speaks for no organization is left out: a private person is not named without their consent or a court record.`)
    if (type === 'defense' && !charged) return void notes.push('A statement by the defense is left out until someone is charged.')
    const words = squash(s.quote)
    const quote = words && wordCount(words) <= 25 ? words : ''
    if (words && !quote) notes.push(`The quote by ${speaker} is over 25 words: only its paraphrase is kept.`)
    const paraphrase = squash(s.paraphrase).slice(0, 1000)
    if (!quote && !paraphrase) return void problems.push(`${label}: give a quote of at most 25 words or a paraphrase.`)
    const date = s.date.trim()
    const key = statementKey(speaker, quote || paraphrase)
    if (saidKeys.has(key)) return
    saidKeys.add(key)
    const kept = existingStatements.get(key)
    const st = statementInput.safeParse({
      id: kept?.id ?? newId(),
      speaker,
      speakerRole: squash(s.speaker_role).slice(0, 200) || null,
      organization: organization || null,
      statementType: type,
      date: isIso(date) && date <= lastDay ? date : null,
      quote: quote || null,
      paraphrase: paraphrase || null,
      sourceId: idOf(s.source),
    })
    if (!st.success) return void problems.push(`${label}: ${st.error.issues[0]?.message ?? 'not valid'}`)
    statements.push(st.data)
  })
  for (const [key, s] of existingStatements) if (!saidKeys.has(key)) notes.push(`The record’s statement by ${s.speaker} is not in the update.`)

  // The rest of the fields.
  const timeline = legalEvents.map((e) => ({ date: e.date, event_type: e.eventType, agency: e.agency }))
  const hateCrimeCharged = code(YES_NO_UNKNOWN, w.hate_crime_charged, 'hate_crime_charged', current.hateCrimeCharged)
  const writtenBias = codesOf(BIAS_INDICATORS, w.bias_indicators, 'bias_indicators')
  const finding = officialFinding(timeline, { biasIndicators: writtenBias, hateCrimeCharged })
  const stated = code(OFFICIAL_FINDINGS, w.official_finding, 'official_finding', finding.finding)
  if (stated !== finding.finding) problems.push(`official_finding: you give ${stated}, but the legal steps give ${finding.finding}. Record the finding as a dated legal step, or give the finding the steps give.`)
  const level = levelOf(current, sources, copies)
  const tags = [...new Set([...current.tags, ...w.tags.map((t) => t.trim().toLowerCase())])].filter((t) => /^[a-z0-9][a-z0-9-]*$/.test(t)).slice(0, 20)
  const agencies: string[] = []
  for (const a of w.agencies) {
    const name = agencyName(a, names)
    if (name && !agencies.some((x) => fold(x) === fold(name))) agencies.push(name)
  }

  const summary = renderSentences(w.summary)
  const draft: IncidentDraftInput = {
    ...current,
    id: ctx.recordId,
    title: squash(w.title),
    summary,
    dateStart: isIso(dateStart) ? dateStart : current.dateStart,
    dateEnd: dateEnd && isIso(dateEnd) ? dateEnd : null,
    datePrecision: code(DATE_PRECISIONS, w.date_precision, 'date_precision', current.datePrecision),
    stateFips,
    countyFips: samePlace ? current.countyFips : null,
    city,
    lat: samePlace ? current.lat : null,
    lng: samePlace ? current.lng : null,
    locationPrecision: code(LOCATION_PRECISIONS, w.location_precision, 'location_precision', current.locationPrecision),
    incidentTypes: codesOf(INCIDENT_TYPES, w.incident_types, 'incident_types'),
    targetType: code(TARGET_TYPES, w.target_type, 'target_type', current.targetType),
    targetAttributes: codesOf(TARGET_ATTRIBUTES, w.target_attributes, 'target_attributes'),
    severity: severity(w.severity),
    deaths: number(w.deaths, 'deaths'),
    injuries: number(w.injuries, 'injuries'),
    propertyDamage: code(YES_NO_UNKNOWN, w.property_damage, 'property_damage', current.propertyDamage),
    perpetratorType: code(PERPETRATOR_TYPES, w.perpetrator_type, 'perpetrator_type', current.perpetratorType),
    perpetratorCount: number(w.perpetrator_count, 'perpetrator_count'),
    biasIndicators: withOfficialFinding(writtenBias, finding.finding),
    verificationLevel: level.level,
    legalStatus: status,
    hateCrimeCharged,
    agenciesInvolved: agencies.slice(0, 20),
    tags,
    sources,
    legalEvents,
    statements,
  }
  if (level.line) notes.push(level.line)
  for (const [i, s] of sources.entries()) if (copies.has(i + 1)) notes.push(`Source [${i + 1}] (${s.outlet}) is a copy or reprint of another source: it is cited but does not count as independent reporting.`)

  // What changes and why, each naming its sources.
  const changes: ChangeLine[] = []
  w.changes.forEach((c, i) => {
    const text = squash(c.text)
    const cites = [...new Set(c.sources)].filter((n) => Number.isInteger(n))
    if (!text) return
    if (!cites.length) problems.push(`changes ${i + 1}: name the sources that support it.`)
    else if (cites.some((n) => n < 1 || n > count)) problems.push(`changes ${i + 1}: cites a source that is not one of the sources.`)
    changes.push({ text, sources: cites.sort((a, b) => a - b) })
  })
  for (let n = current.sources.length + 1; n <= count; n++) {
    const s = sources[n - 1]!
    if (!changes.some((c) => c.sources.includes(n))) changes.push({ text: `Adds ${s.outlet}, “${s.title}”, as source [${n}] (${SOURCE_TYPE_META[s.sourceType].label.toLowerCase()}).`, sources: [n] })
  }
  if (level.level !== current.verificationLevel) changes.push({ text: level.line!, sources: sources.map((_, i) => i + 1).filter((n) => !copies.has(n) && sources[n - 1]!.sourceType === 'news') })

  const publicNote = squash(w.public_note)
  if (!publicNote) problems.push('public_note: write the one-line public note.')
  else if (publicNote.length > PUBLIC_NOTE_CHARS) problems.push(`public_note: ${publicNote.length} characters; keep it to ${PUBLIC_NOTE_CHARS}.`)
  if (/\[\d/.test(publicNote)) problems.push('public_note: no source numbers.')
  if (namesIn([publicNote], names).length) problems.push('public_note: it names a person the sources name.')

  // Every check the record must pass, whoever wrote it.
  const parsed = incidentDraftInput.safeParse(draft)
  if (!parsed.success) for (const issue of parsed.error.issues.slice(0, 8)) problems.push(`${issue.path.join('.') || 'record'}: ${issue.message}`)
  for (const p of checkCombinedText({ title: draft.title, summary }, { sourceCount: count, status, known: ctx.known, names })) problems.push(`title or summary: ${p}`)
  for (const b of draftBlockers(draft)) problems.push(`it could not be published: ${BLOCKER_WORDS[b] ?? b}`)

  const writtenNotes = w.editor_notes.map(squash).filter(Boolean)
  const allNotes = [...writtenNotes, ...notes]
  draft.editorNotes = notesWith(current.editorNotes, `Prepared update, ${formatDate(ctx.today)}:`, allNotes)
  return { draft: parsed.success ? { ...parsed.data, editorNotes: draft.editorNotes } : draft, changes, notes: allNotes, publicNote, problems: [...new Set(problems)] }
}

/** The words the public text may use: the record's own, and the texts of the sources read in full that may supply facts. */
export function knownFor(current: IncidentDraftInput, texts: readonly string[], added: readonly SourceInput[]): string[] {
  return [...knownTexts(current), ...texts, ...added.flatMap((s) => [s.outlet, s.title])]
}

// ---------------------------------------------------------------------------
// When it cannot be written: the new sources added, nothing rewritten
// ---------------------------------------------------------------------------

/**
 * The update as the leads inbox adds further reports of an incident
 * (attachGroup()): each new source added and cited on the summary's sentences
 * it reports, with the legal steps, agencies and statements it gives; copies
 * not counted as independent reporting. The title and summary are not
 * rewritten. `why` says why, for the page and the notes.
 */
export function sourcesOnly(
  current: IncidentDraftInput,
  added: readonly Candidate[],
  ctx: { recordId: string; today: string; why: string; notes?: readonly string[]; newId?: () => string },
): Omit<Proposed, 'problems'> {
  const reports: LeadReport[] = added
    .filter((c) => c.reading)
    .map((c) => ({ id: c.key, reading: c.reading!, model: null, article: articleOf(c), readInFull: !!c.fromPage, foundVia: c.readUrl && c.readUrl !== c.url ? c.url : null }))
  const att = attachGroup(current, { reports, recordId: ctx.recordId, leadId: 'prepared update', today: ctx.today, newId: ctx.newId, notCounted: added.filter((c) => c.copyOf).map((c) => c.key), noteLabel: 'Prepared update' })
  const draft = structuredClone(att.draft)
  // The kind Claude gave each new source (attachGroup() knows only news and an organization's own).
  const byUrl = new Map(added.map((c) => [sourceKey(articleOf(c).url), c]))
  draft.sources = draft.sources.map((s, i) => (i < current.sources.length ? s : { ...s, sourceType: byUrl.get(sourceKey(s.url))?.sourceType ?? s.sourceType }))
  const copies = new Set(draft.sources.map((s, i) => (i >= current.sources.length && byUrl.get(sourceKey(s.url))?.copyOf ? i + 1 : 0)).filter(Boolean))
  const notes = [
    `Not rewritten: ${ctx.why} The new sources are added and cited, and the title and summary are as they were.`,
    ...(ctx.notes ?? []),
    ...att.skipped,
    ...[...copies].map((n) => `Source [${n}] (${draft.sources[n - 1]!.outlet}) is a copy or reprint of another source: it is cited but does not count as independent reporting.`),
  ]
  const changes: ChangeLine[] = att.reports.flatMap((r) => (r.source ? [{ text: r.changes.join(' ') || `Adds source [${r.source}].`, sources: [r.source] }] : []))
  draft.editorNotes = notesWith(current.editorNotes, `Prepared update, ${formatDate(ctx.today)} (sources only):`, notes)
  return { draft, changes, notes, publicNote: (att.publicNote || 'Added further reporting as sources.').slice(0, PUBLIC_NOTE_CHARS) }
}

// ---------------------------------------------------------------------------
// What the page showed
// ---------------------------------------------------------------------------

/** A fingerprint of everything the vote applies: the proposal, the revision it was prepared from, the record, what changes and the public note. */
export function updateFingerprint(p: { id: string; baseRevision: number; proposed: IncidentDraftInput; changes: readonly ChangeLine[]; editorNotes: readonly string[]; publicNote: string | null }): string {
  return fingerprint({ id: p.id, base: p.baseRevision, draft: draftContent(p.proposed), changes: p.changes, notes: p.editorNotes, note: p.publicNote ?? '' })
}

/** Each field now and as proposed, in the order the record page shows them. */
export function updateRows(current: IncidentDraftInput, proposed: IncidentDraftInput): FieldRow[] {
  return comparisonRows(current, current, proposed)
}

/** Whether the proposed record says exactly what the record says now. */
export function changesNothing(current: IncidentDraftInput, proposed: IncidentDraftInput): boolean {
  return JSON.stringify(draftContent(current)) === JSON.stringify(draftContent(proposed))
}

/** The public text without markers, as sentences, for a search's or a comparison's input. */
export const plainSentences = (summary: string) => splitSentences(summary).map((s) => stripMarkers(s).trim())
