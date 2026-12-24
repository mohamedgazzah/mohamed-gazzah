/**
 * The fields Explore's summary, chart and API can count records by
 * (`by=` and `by2=` in the URL): their names, the values each can take, how a
 * value reads, and the Explore filters that select exactly the records
 * counted under it, so every number links to its records.
 *
 * Counting rules, the same as the rest of the site (DECISIONS.md, item 55):
 * a record counts in every period its dates touch, and under each of its
 * values of a list field (incident types, source types, bias indicators,
 * target attributes). Totals count each record once.
 */
import {
  BIAS_INDICATORS,
  BIAS_INDICATOR_META,
  INCIDENT_TYPES,
  INCIDENT_TYPE_META,
  LEGAL_STATUSES,
  LEGAL_STATUS_META,
  OFFICIAL_FINDINGS,
  OFFICIAL_FINDING_META,
  PERPETRATOR_TYPES,
  PERPETRATOR_TYPE_META,
  SEVERITIES,
  SEVERITY_META,
  SOURCE_TYPES,
  SOURCE_TYPE_META,
  TARGET_ATTRIBUTES,
  TARGET_ATTRIBUTE_META,
  TARGET_TYPES,
  TARGET_TYPE_META,
  VERIFICATION_META,
  YES_NO_UNKNOWN,
  YES_NO_UNKNOWN_META,
  type IncidentType,
  type LegalStatus,
  type OfficialFinding,
  type PerpetratorType,
  type PublicVerificationLevel,
  type Severity,
  type SourceType,
  type TargetType,
  type YesNoUnknown,
} from '@/db/enums'
import type { Filters } from './filters'
import { US_STATES, stateByCode } from './states'

export const GROUP_KEYS = [
  'year',
  'quarter',
  'month',
  'state',
  'city',
  'type',
  'target',
  'attr',
  'sev',
  'damage',
  'bias',
  'v',
  'status',
  'hc',
  'finding',
  'perp',
  'src',
] as const
export type GroupKey = (typeof GROUP_KEYS)[number]
export type Grain = 'year' | 'quarter' | 'month'

/** A summary or chart without `by` counts by year. */
export const DEFAULT_GROUP: GroupKey = 'year'

/** Longer names people may type for a field, mapped to its key (`by=severity` is `by=sev`). */
export const GROUP_ALIASES: Record<string, GroupKey> = {
  date: 'year',
  state_code: 'state',
  incident_type: 'type',
  incident_types: 'type',
  target_type: 'target',
  target_attribute: 'attr',
  target_attributes: 'attr',
  attribute: 'attr',
  severity: 'sev',
  property_damage: 'damage',
  bias_indicator: 'bias',
  bias_indicators: 'bias',
  verification: 'v',
  verification_level: 'v',
  legal_status: 'status',
  hate_crime: 'hc',
  hate_crime_charged: 'hc',
  official_finding: 'finding',
  bias_finding: 'finding',
  perpetrator: 'perp',
  perpetrator_type: 'perp',
  source: 'src',
  source_type: 'src',
  source_types: 'src',
}

/** The key of records that have no value for a field (no city, no target attribute stated). */
export const NONE_KEY = '__none__'
/** The key of the values a chart folds together ("Other"). */
export const OTHER_KEY = '__other__'

export type GroupField = {
  key: GroupKey
  /** Control and column label: "Incident type". */
  label: string
  /** In a sentence: "incident type". */
  noun: string
  /** The data-dictionary column it counts. */
  column: string
  /** Periods of the date; one value per record; or a list, where a record counts under each of its values. */
  kind: 'period' | 'single' | 'multi'
  /** Rows in time order, in the taxonomy's order, or largest first (places). */
  order: 'time' | 'domain' | 'count'
  /** The values it can take, in display order (places and dates have none fixed). */
  domain?: readonly string[]
  /** What records with no value are called. */
  none?: string
}

const META_LABELS = {
  type: INCIDENT_TYPE_META,
  target: TARGET_TYPE_META,
  attr: TARGET_ATTRIBUTE_META,
  status: LEGAL_STATUS_META,
  perp: PERPETRATOR_TYPE_META,
  src: SOURCE_TYPE_META,
  bias: BIAS_INDICATOR_META,
  hc: YES_NO_UNKNOWN_META,
  finding: OFFICIAL_FINDING_META,
  damage: YES_NO_UNKNOWN_META,
} as const satisfies Partial<Record<GroupKey, Record<string, { label: string }>>>

/** Verification levels from the strongest, as the filter rail lists them. */
const V_ORDER: readonly PublicVerificationLevel[] = ['V3', 'V2', 'V1']

export const GROUP_FIELDS: Record<GroupKey, GroupField> = {
  year: { key: 'year', label: 'Year', noun: 'year', column: 'date_start', kind: 'period', order: 'time' },
  quarter: { key: 'quarter', label: 'Quarter', noun: 'quarter', column: 'date_start', kind: 'period', order: 'time' },
  month: { key: 'month', label: 'Month', noun: 'month', column: 'date_start', kind: 'period', order: 'time' },
  state: { key: 'state', label: 'State', noun: 'state', column: 'state_code', kind: 'single', order: 'count', domain: US_STATES.map((s) => s.code) },
  city: { key: 'city', label: 'City', noun: 'city', column: 'city', kind: 'single', order: 'count', none: 'No city (state only)' },
  type: { key: 'type', label: 'Incident type', noun: 'incident type', column: 'incident_types', kind: 'multi', order: 'domain', domain: INCIDENT_TYPES },
  target: { key: 'target', label: 'Target', noun: 'target', column: 'target_type', kind: 'single', order: 'domain', domain: TARGET_TYPES },
  attr: {
    key: 'attr',
    label: 'Target attribute',
    noun: 'target attribute',
    column: 'target_attributes',
    kind: 'multi',
    order: 'domain',
    domain: TARGET_ATTRIBUTES,
    none: 'None stated',
  },
  sev: { key: 'sev', label: 'Severity', noun: 'severity', column: 'severity', kind: 'single', order: 'domain', domain: SEVERITIES.map(String) },
  damage: { key: 'damage', label: 'Property damage', noun: 'property damage', column: 'property_damage', kind: 'single', order: 'domain', domain: YES_NO_UNKNOWN },
  bias: { key: 'bias', label: 'Bias indicator', noun: 'bias indicator', column: 'bias_indicators', kind: 'multi', order: 'domain', domain: BIAS_INDICATORS },
  v: { key: 'v', label: 'Verification level', noun: 'verification level', column: 'verification_level', kind: 'single', order: 'domain', domain: V_ORDER },
  status: { key: 'status', label: 'Legal status', noun: 'legal status', column: 'legal_status', kind: 'single', order: 'domain', domain: LEGAL_STATUSES },
  hc: { key: 'hc', label: 'Hate-crime charge', noun: 'hate-crime charge', column: 'hate_crime_charged', kind: 'single', order: 'domain', domain: YES_NO_UNKNOWN },
  finding: {
    key: 'finding',
    label: 'Official bias finding',
    noun: 'official bias finding',
    column: 'official_finding',
    kind: 'single',
    order: 'domain',
    domain: OFFICIAL_FINDINGS,
  },
  perp: { key: 'perp', label: 'Perpetrator type', noun: 'perpetrator type', column: 'perpetrator_type', kind: 'single', order: 'domain', domain: PERPETRATOR_TYPES },
  src: { key: 'src', label: 'Source type', noun: 'source type', column: 'source_types', kind: 'multi', order: 'domain', domain: SOURCE_TYPES },
}

/** The choices in the summary and chart controls, in groups. */
export const GROUP_CHOICES: { label: string; keys: GroupKey[] }[] = [
  { label: 'Time', keys: ['year', 'quarter', 'month'] },
  { label: 'Place', keys: ['state', 'city'] },
  { label: 'Incident', keys: ['type', 'target', 'attr', 'sev', 'damage', 'bias'] },
  { label: 'Verification and legal status', keys: ['v', 'status', 'hc', 'finding', 'perp', 'src'] },
]

export function isGroupKey(value: string): value is GroupKey {
  return (GROUP_KEYS as readonly string[]).includes(value)
}

/** A field key from loose input (any case, or a longer alias), or null. */
export function parseGroupKey(value: string | null | undefined): GroupKey | null {
  const v = value?.trim().toLowerCase()
  if (!v) return null
  return isGroupKey(v) ? v : (GROUP_ALIASES[v] ?? null)
}

export const isPeriod = (key: GroupKey): key is Grain => GROUP_FIELDS[key].kind === 'period'

// ---------------------------------------------------------------------------
// Periods. Keys sort as text: "2026", "2026-Q1", "2026-01".
// ---------------------------------------------------------------------------
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec']

const pad = (n: number) => String(n).padStart(2, '0')
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate()

/** The period a date (YYYY-MM-DD) falls in. */
export function periodOf(date: string, grain: Grain): string {
  const y = date.slice(0, 4)
  const m = Number(date.slice(5, 7))
  if (grain === 'year') return y
  if (grain === 'quarter') return `${y}-Q${Math.ceil(m / 3)}`
  return date.slice(0, 7)
}

/** First and last day of a period. */
export function periodRange(key: string, grain: Grain): { from: string; to: string } {
  const y = Number(key.slice(0, 4))
  if (grain === 'year') return { from: `${y}-01-01`, to: `${y}-12-31` }
  const first = grain === 'quarter' ? (Number(key.slice(6)) - 1) * 3 + 1 : Number(key.slice(5, 7))
  const last = grain === 'quarter' ? first + 2 : first
  return { from: `${y}-${pad(first)}-01`, to: `${y}-${pad(last)}-${pad(lastDay(y, last))}` }
}

/** Every period from the one holding `from` through the one holding `to`. */
export function periodsBetween(from: string, to: string, grain: Grain): string[] {
  if (from > to) return []
  const out: string[] = []
  let y = Number(from.slice(0, 4))
  let m = Number(from.slice(5, 7))
  if (grain === 'quarter') m = Math.floor((m - 1) / 3) * 3 + 1
  if (grain === 'year') m = 1
  const end = periodOf(to, grain)
  const step = grain === 'year' ? 12 : grain === 'quarter' ? 3 : 1
  for (let guard = 0; guard < 5000; guard++) {
    const key = periodOf(`${y}-${pad(m)}-01`, grain)
    if (key > end) break
    out.push(key)
    m += step
    while (m > 12) {
      m -= 12
      y += 1
    }
  }
  return out
}

/** "2026", "Q1 2026", "January 2026" (or "Jan 2026" with `short`). */
export function periodLabel(key: string, grain: Grain, short = false): string {
  if (grain === 'year') return key
  if (grain === 'quarter') return `${key.slice(5)} ${key.slice(0, 4)}`
  const m = Number(key.slice(5, 7)) - 1
  return `${(short ? MONTH_SHORT : MONTH_NAMES)[m]} ${key.slice(0, 4)}`
}

// ---------------------------------------------------------------------------
// Values: labels, and the filters that select them.
// ---------------------------------------------------------------------------

/** How a value reads: "Vandalism", "Michigan", "V3 — Confirmed by authorities", "Riverside, CA". */
export function valueLabel(key: GroupKey, value: string, cityLabel?: string | null): string {
  const field = GROUP_FIELDS[key]
  if (value === OTHER_KEY) return key === 'state' ? 'All other states' : key === 'city' ? 'All other cities' : field.kind === 'period' ? 'Earlier' : 'Other'
  if (value === NONE_KEY) return field.none ?? 'Not stated'
  if (field.kind === 'period') return periodLabel(value, key as Grain)
  switch (key) {
    case 'state':
      return stateByCode(value)?.name ?? value
    case 'city': {
      const [code] = value.split('|')
      return `${cityLabel ?? value.slice(3)}, ${code}`
    }
    case 'sev':
      return `${value} — ${SEVERITY_META[Number(value) as Severity]?.label ?? value}`
    case 'v':
      return `${value} — ${VERIFICATION_META[value as PublicVerificationLevel]?.label ?? value}`
    default: {
      const meta = META_LABELS[key as keyof typeof META_LABELS] as Record<string, { label: string }>
      return meta[value]?.label ?? value
    }
  }
}

/** A short label for chart axes and panel titles: "Jan 2026", "V3", "Severity 4". */
export function shortLabel(key: GroupKey, value: string, cityLabel?: string | null): string {
  if (GROUP_FIELDS[key].kind === 'period') return periodLabel(value, key as Grain, true)
  if (value === OTHER_KEY || value === NONE_KEY) return valueLabel(key, value)
  if (key === 'v') return `${value} ${VERIFICATION_META[value as PublicVerificationLevel]?.label.toLowerCase() ?? ''}`.trim()
  if (key === 'sev') return `Severity ${value}`
  return valueLabel(key, value, cityLabel)
}

/**
 * The values a field shows as rows or columns, before the counts are known:
 * what a filter on the same field allows, or the whole taxonomy. Places and
 * dates take theirs from the records.
 */
export function domainFor(key: GroupKey, f: Filters): string[] {
  const field = GROUP_FIELDS[key]
  if (!field.domain) return []
  const chosen: readonly string[] | null =
    key === 'state' ? f.state : key === 'target' ? f.target : key === 'sev' ? f.severity.map(String) : key === 'v' ? f.v
      : key === 'status' ? f.status : key === 'hc' ? f.hc : key === 'finding' ? f.finding : key === 'perp' ? f.perp : null
  // A list field keeps its whole taxonomy: a record with a chosen type can have others too.
  return chosen && chosen.length ? field.domain.filter((d) => chosen.includes(d)) : [...field.domain]
}

/**
 * Explore filters that select exactly the records counted under one value, or
 * null when no filter can say it (target attributes, bias indicators, property
 * damage, "none" and "other"). Periods are clipped to the dates already set.
 */
export function narrowFilters(key: GroupKey, value: string, f: Filters, cityLabel?: string | null): Filters | null {
  if (value === OTHER_KEY || value === NONE_KEY) return null
  const field = GROUP_FIELDS[key]
  if (field.kind === 'period') {
    const r = periodRange(value, key as Grain)
    const from = f.from && f.from > r.from ? f.from : r.from
    const to = f.to && f.to < r.to ? f.to : r.to
    return from > to ? null : { ...f, from, to }
  }
  // A list filter means "any of these": narrowing it to another of a record's values would drop the first condition.
  const listNarrow = <T extends string>(current: readonly T[], v: T): T[] | null => (current.length && !current.includes(v) ? null : [v])
  switch (key) {
    case 'state':
      return { ...f, state: [value] }
    case 'city': {
      const [code] = value.split('|')
      return code && cityLabel ? { ...f, state: [code], city: cityLabel } : null
    }
    case 'type': {
      const type = listNarrow(f.type, value as IncidentType)
      return type ? { ...f, type } : null
    }
    case 'src': {
      const source = listNarrow(f.source, value as SourceType)
      return source ? { ...f, source } : null
    }
    case 'target':
      return { ...f, target: [value as TargetType] }
    case 'sev':
      return { ...f, severity: [Number(value) as Severity] }
    case 'v':
      return { ...f, v: [value as PublicVerificationLevel] }
    case 'status':
      return { ...f, status: [value as LegalStatus] }
    case 'hc':
      return { ...f, hc: [value as YesNoUnknown] }
    case 'finding':
      return { ...f, finding: [value as OfficialFinding] }
    case 'perp':
      return { ...f, perp: [value as PerpetratorType] }
    default:
      return null
  }
}

/** A short line on how records are counted for a pair of fields, for the notes under a summary or chart. */
export function countingNotes(by: GroupKey, by2: GroupKey | null): string[] {
  const notes: string[] = []
  const keys = by2 ? [by, by2] : [by]
  if (keys.some((k) => GROUP_FIELDS[k].kind === 'period'))
    notes.push(
      'A record counts in every period its dates touch, as the Incidents & data page’s date filter selects it. Dates known only to the month or year count from the first day of that month or year (see date_precision).',
    )
  const lists = keys.filter((k) => GROUP_FIELDS[k].kind === 'multi')
  if (lists.length)
    notes.push(
      `A record with several ${lists.map((k) => `${GROUP_FIELDS[k].noun}s`).join(' or ')} counts under each of them, so the counts can add up to more than the total. Totals count each record once.`,
    )
  return notes
}
