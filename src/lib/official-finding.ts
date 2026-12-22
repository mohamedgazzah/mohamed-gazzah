/**
 * A record's investigating agencies and its official bias finding, read from
 * its legal timeline (DECISIONS.md, item 97). Both follow from dated, sourced
 * legal events, the way the legal status is backed by them:
 *
 *  - The official finding is that of the latest event that states one, by
 *    date and then as the timeline shows them, with its date, source and the
 *    agency that said it: an official-finding event (finding_hate_crime,
 *    finding_not_hate_crime, finding_under_review), or a hate-crime charge,
 *    which says it was a hate crime. With none it is "no statement", unless
 *    the bias indicators say an official body stated the incident was
 *    bias-motivated or a hate-crime charge is recorded (as on a record
 *    published before findings were dated): then it is a hate-crime finding
 *    without a date, so the fields never disagree.
 *  - The investigating agencies are those the record lists, then any other
 *    agency a legal event names, each once (matched without regard to case),
 *    each with the date and source of the first event that names it.
 *
 * The public view derives the same columns in SQL (official_finding,
 * official_finding_date and agencies_involved; drizzle/0011_agency_finding_rules.sql),
 * as record.latest_finding() does for the news scan's own updates;
 * tests/db/agency-finding.test.ts keeps them in step. Pure functions, safe in
 * server and client code.
 */
import {
  BIAS_INDICATORS,
  FINDING_EVENTS,
  FINDING_OF_EVENT,
  LEGAL_EVENT_TYPES,
  type BiasIndicator,
  type LegalEventType,
  type OfficialFinding,
  type StatedFinding,
} from '@/db/enums'

/** A legal event as the public record holds it (snake_case), or as a draft does once mapped. */
export type TimelineEvent = { date: string; event_type: LegalEventType; source_n?: number | null; agency?: string | null }

export type CurrentFinding = {
  finding: OfficialFinding
  /** The date of the event that records it; null for "no statement", or a finding only the bias indicators state. */
  date: string | null
  sourceN: number | null
  agency: string | null
}

export const NO_STATEMENT: CurrentFinding = { finding: 'no_statement', date: null, sourceN: null, agency: null }

const clean = (a: string | null | undefined) => a?.replace(/\s+/g, ' ').trim() || null

const typeOrder = (t: LegalEventType) => LEGAL_EVENT_TYPES.indexOf(t)

/**
 * The events in date order; those of one date by type, as the record's
 * timeline shows them (the order of LEGAL_EVENT_TYPES), then as listed. So the
 * finding is the same however the events were added, as in record.latest_finding().
 */
function inDateOrder<T extends { date: string; event_type: LegalEventType }>(events: readonly T[]): T[] {
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.date.localeCompare(b.e.date) || typeOrder(a.e.event_type) - typeOrder(b.e.event_type) || a.i - b.i)
    .map((x) => x.e)
}

/** Whether a legal event states a finding: an official-finding event, or a hate-crime charge. */
export const statesFinding = (t: LegalEventType) => FINDING_OF_EVENT[t] !== undefined

/** The finding of the latest event that states one, or "no statement" when none does (as record.latest_finding()). */
export function latestFinding(events: readonly TimelineEvent[]): CurrentFinding {
  const latest = inDateOrder(events).filter((e) => statesFinding(e.event_type)).at(-1)
  if (!latest) return NO_STATEMENT
  return { finding: FINDING_OF_EVENT[latest.event_type]!, date: latest.date, sourceN: latest.source_n ?? null, agency: clean(latest.agency) }
}

/**
 * The record's official bias finding, as the public data's official_finding
 * holds it: that of its latest event stating one; with none, a hate-crime
 * finding without a date if the bias indicators include "official finding" or
 * a hate-crime charge is recorded; else "no statement".
 */
export function officialFinding(
  events: readonly TimelineEvent[],
  record: { biasIndicators: readonly string[]; hateCrimeCharged: string },
): CurrentFinding {
  const latest = latestFinding(events)
  if (latest.finding !== 'no_statement') return latest
  if (!record.biasIndicators.includes('official_finding') && record.hateCrimeCharged !== 'yes') return latest
  return { finding: 'hate_crime', date: null, sourceN: null, agency: null }
}

/**
 * The bias indicators with "official finding" kept in step with the finding:
 * added when authorities say it was a hate crime, removed when they say
 * otherwise; as they were when there is no statement.
 */
export function withOfficialFinding(bias: readonly BiasIndicator[], finding: OfficialFinding | null | undefined): BiasIndicator[] {
  if (finding === 'hate_crime') return BIAS_INDICATORS.filter((b) => b === 'official_finding' || bias.includes(b))
  if (finding && finding !== 'no_statement') return bias.filter((b) => b !== 'official_finding')
  return [...bias]
}

/** The legal event type that records a finding. */
export function findingEventType(finding: StatedFinding): (typeof FINDING_EVENTS)[StatedFinding] {
  return FINDING_EVENTS[finding]
}

export type Agency = {
  name: string
  /** The first legal event that names it, if any. */
  date: string | null
  sourceN: number | null
}

/**
 * The investigating agencies: those listed, as listed, then each other agency
 * a legal event names, in timeline order. One entry per agency, whatever the
 * case of its name; each with the first event that names it.
 */
export function investigatingAgencies(listed: readonly string[], events: readonly TimelineEvent[]): Agency[] {
  const ordered = inDateOrder(events)
  const firstEvent = (name: string) => ordered.find((e) => clean(e.agency)?.toLowerCase() === name.toLowerCase())
  const out: Agency[] = []
  const seen = new Set<string>()
  const add = (raw: string | null | undefined) => {
    const name = clean(raw)
    if (!name || seen.has(name.toLowerCase())) return
    seen.add(name.toLowerCase())
    const e = firstEvent(name)
    out.push({ name, date: e?.date ?? null, sourceN: e?.source_n ?? null })
  }
  for (const a of listed) add(a)
  for (const e of ordered) add(e.agency)
  return out
}

/** Just the names, as the public data's agencies_involved holds them. */
export function agencyNames(listed: readonly string[], events: readonly TimelineEvent[]): string[] {
  return investigatingAgencies(listed, events).map((a) => a.name)
}
