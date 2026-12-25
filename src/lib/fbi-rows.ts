/**
 * The FBI layer (/incidents/fbi): the FBI's own incident-level reports of
 * anti-Muslim hate crime, from src/data/fbi-anti-muslim.json (built by
 * scripts/build-fbi.mjs from the FBI's national file). A separate data set:
 * shown on its own page, labelled as the FBI's, and never counted in this
 * record's figures (DECISIONS.md, item 121).
 *
 * Pure: the data come in as an argument, so all of it is tested without the
 * file, and the file once (tests/unit/fbi-rows.test.ts).
 */
import { csvCell } from './csv'
import { stateByCode } from './states'

export type FbiValue = string | number | null

export type FbiAbout = {
  source: string
  url: string
  file: string
  fileSha256: string
  zipSha256: string
  /** The zip's date on the FBI's server. */
  modified: string
  /** hate_crime.csv's own date inside the zip. */
  fileDate: string
  /** The day the zip was downloaded. */
  readOn: string
  /** Incidents of every bias in the FBI's file. */
  rowsInFile: number
  bias: string
  /** Incidents here: those whose biases include `bias`. */
  rows: number
  firstYear: number
  lastYear: number
}

/** The committed file: text columns as indexes into `text`, numbers as numbers, the FBI's NULL as null. */
export type FbiData = {
  about: FbiAbout
  columns: string[]
  text: Record<string, string[]>
  rows: FbiValue[][]
}

/** One incident: the fields the page reads, and every value as published. */
export type FbiRow = {
  id: number
  year: number
  /** YYYY-MM-DD: every row in the FBI's file has a full date. */
  date: string
  /** Postal code: NE for the FBI's NB (Nebraska), null for federal agencies (FS), which have no state. */
  state: string | null
  agency: string
  agencyType: string
  offenses: string[]
  locations: string[]
  victimTypes: string[]
  /** The incident's other biases, besides anti-Islamic (Muslim); empty for most. */
  otherBiases: string[]
  victims: number | null
  offenders: number | null
  /** The FBI's 28 values, in its column order. */
  values: FbiValue[]
}

/** The FBI's own codes that are not postal codes. */
const FBI_STATE_CODES: Record<string, string | null> = { NB: 'NE', FS: null }

/** The state filter's value for federal agencies, which report no state. */
export const FEDERAL = 'federal'
export const FEDERAL_LABEL = 'Federal agencies (no state)'

const list = (s: string | null) => (s ? s.split(';').filter(Boolean) : [])

export function decodeFbi(data: FbiData): FbiRow[] {
  const at = (name: string) => {
    const i = data.columns.indexOf(name)
    if (i < 0) throw new Error(`The FBI file has no column ${name}`)
    return i
  }
  const text = data.text
  const cols = data.columns.map((c, i) => ({ c, i, dict: text[c] }))
  const I = {
    id: at('incident_id'),
    year: at('data_year'),
    date: at('incident_date'),
    state: at('state_abbr'),
    agency: at('pug_agency_name'),
    agencyType: at('agency_type_name'),
    offenses: at('offense_name'),
    locations: at('location_name'),
    victimTypes: at('victim_types'),
    bias: at('bias_desc'),
    victims: at('victim_count'),
    offenders: at('total_offender_count'),
  }
  return data.rows.map((raw) => {
    const values = cols.map(({ i, dict }) => {
      const v = raw[i] ?? null
      return dict && typeof v === 'number' ? dict[v]! : v
    })
    const s = (i: number) => (values[i] === null ? null : String(values[i]))
    const n = (i: number) => (typeof values[i] === 'number' ? (values[i] as number) : null)
    const code = s(I.state)
    return {
      id: n(I.id)!,
      year: n(I.year)!,
      date: s(I.date)!,
      state: code === null ? null : code in FBI_STATE_CODES ? FBI_STATE_CODES[code]! : code,
      agency: s(I.agency) ?? '',
      agencyType: s(I.agencyType) ?? '',
      offenses: list(s(I.offenses)),
      locations: list(s(I.locations)),
      victimTypes: list(s(I.victimTypes)),
      otherBiases: list(s(I.bias)).filter((b) => b !== data.about.bias),
      victims: n(I.victims),
      offenders: n(I.offenders),
      values,
    }
  })
}

// ---------- Filters ----------

export type FbiBias = 'all' | 'single' | 'multiple'
export const FBI_BIAS: Record<FbiBias, string> = {
  all: 'All incidents',
  single: 'Anti-Muslim bias only',
  multiple: 'Anti-Muslim and another bias',
}
export type FbiSort = 'newest' | 'oldest'

export type FbiFilters = {
  from: number
  to: number
  /** A postal code, or FEDERAL. */
  state: string | null
  offense: string | null
  location: string | null
  agencyType: string | null
  bias: FbiBias
}
export type FbiView = { sort: FbiSort; page: number }

/** What the filters can hold: the file's years and its values. */
export type FbiChoices = {
  firstYear: number
  lastYear: number
  /** The years the page opens on, from FBI_DEFAULT_FROM (this record's first year) to the file's last. */
  defaultFrom: number
  states: string[]
  offenses: string[]
  locations: string[]
  agencyTypes: string[]
}

/** The record's own scope starts in 2000; the FBI's earlier years are a filter away. */
export const FBI_DEFAULT_FROM = 2000
export const FBI_PAGE_SIZE = 50

const sorted = (values: Iterable<string>) => [...new Set(values)].sort((a, b) => a.localeCompare(b))

export function fbiChoices(rows: readonly FbiRow[], about: Pick<FbiAbout, 'firstYear' | 'lastYear'>): FbiChoices {
  return {
    firstYear: about.firstYear,
    lastYear: about.lastYear,
    defaultFrom: Math.min(Math.max(FBI_DEFAULT_FROM, about.firstYear), about.lastYear),
    states: sorted(rows.flatMap((r) => (r.state ? [r.state] : []))),
    offenses: sorted(rows.flatMap((r) => r.offenses)),
    locations: sorted(rows.flatMap((r) => r.locations)),
    agencyTypes: sorted(rows.map((r) => r.agencyType).filter(Boolean)),
  }
}

type Params = URLSearchParams | Record<string, string | string[] | undefined>
const first = (p: Params, k: string): string | null => {
  const v = p instanceof URLSearchParams ? p.get(k) : p[k]
  const s = Array.isArray(v) ? v[0] : v
  return s?.trim() ? s.trim() : null
}
const year = (s: string | null, c: FbiChoices, fallback: number) => {
  const n = s && /^\d{4}$/.test(s) ? Number(s) : NaN
  return Number.isFinite(n) ? Math.min(Math.max(n, c.firstYear), c.lastYear) : fallback
}
const oneOf = (s: string | null, values: readonly string[]) => (s !== null && values.includes(s) ? s : null)

/** The filters and view in a query; values the file does not have are dropped, and years are kept within its range. */
export function parseFbi(p: Params, c: FbiChoices): { filters: FbiFilters; view: FbiView } {
  let from = year(first(p, 'from'), c, c.defaultFrom)
  let to = year(first(p, 'to'), c, c.lastYear)
  if (from > to) [from, to] = [to, from]
  const state = first(p, 'state')
  const bias = first(p, 'bias')
  const page = Number(first(p, 'page'))
  return {
    filters: {
      from,
      to,
      state: state === FEDERAL ? FEDERAL : oneOf(state?.toUpperCase() ?? null, c.states),
      offense: oneOf(first(p, 'offense'), c.offenses),
      location: oneOf(first(p, 'location'), c.locations),
      agencyType: oneOf(first(p, 'agency'), c.agencyTypes),
      bias: bias === 'single' || bias === 'multiple' ? bias : 'all',
    },
    view: { sort: first(p, 'sort') === 'oldest' ? 'oldest' : 'newest', page: Number.isInteger(page) && page > 1 ? page : 1 },
  }
}

/** The canonical query, defaults left out: one view, one URL. */
export function serializeFbi(f: FbiFilters, c: FbiChoices, view?: FbiView): string {
  const q = new URLSearchParams()
  if (f.from !== c.defaultFrom) q.set('from', String(f.from))
  if (f.to !== c.lastYear) q.set('to', String(f.to))
  if (f.state) q.set('state', f.state)
  if (f.offense) q.set('offense', f.offense)
  if (f.location) q.set('location', f.location)
  if (f.agencyType) q.set('agency', f.agencyType)
  if (f.bias !== 'all') q.set('bias', f.bias)
  if (view?.sort === 'oldest') q.set('sort', 'oldest')
  if (view && view.page > 1) q.set('page', String(view.page))
  return q.toString()
}

export const fbiPath = (f: FbiFilters, c: FbiChoices, view?: FbiView) => {
  const q = serializeFbi(f, c, view)
  return q ? `/incidents/fbi?${q}` : '/incidents/fbi'
}

export function stateLabel(code: string): string {
  return code === FEDERAL ? FEDERAL_LABEL : (stateByCode(code)?.name ?? code)
}

/** The filters in words, for headings, files and figures: "2000–2025 · Michigan · Intimidation". */
export function fbiFiltersInWords(f: FbiFilters): string {
  return [
    f.from === f.to ? String(f.from) : `${f.from}–${f.to}`,
    f.state ? stateLabel(f.state) : null,
    f.offense,
    f.location,
    f.agencyType ? `${f.agencyType} agencies` : null,
    f.bias === 'all' ? null : FBI_BIAS[f.bias],
  ]
    .filter(Boolean)
    .join(' · ')
}

export function filterFbi(rows: readonly FbiRow[], f: FbiFilters): FbiRow[] {
  return rows.filter(
    (r) =>
      r.year >= f.from &&
      r.year <= f.to &&
      (!f.state || (f.state === FEDERAL ? r.state === null : r.state === f.state)) &&
      (!f.offense || r.offenses.includes(f.offense)) &&
      (!f.location || r.locations.includes(f.location)) &&
      (!f.agencyType || r.agencyType === f.agencyType) &&
      (f.bias === 'all' || (f.bias === 'single' ? r.otherBiases.length === 0 : r.otherBiases.length > 0)),
  )
}

/** Newest first by default: by the incident's date, then the FBI's incident number. */
export function sortFbi(rows: readonly FbiRow[], sort: FbiSort): FbiRow[] {
  const s = [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
  return sort === 'newest' ? s.reverse() : s
}

// ---------- Counts ----------

/** Incidents in each of the FBI's years (data_year), every year from `from` to `to`, none left out. */
export function yearCounts(rows: readonly FbiRow[], from: number, to: number): { year: number; count: number; single: number; multiple: number }[] {
  const out = new Map<number, { year: number; count: number; single: number; multiple: number }>()
  for (let y = from; y <= to; y++) out.set(y, { year: y, count: 0, single: 0, multiple: 0 })
  for (const r of rows) {
    const c = out.get(r.year)
    if (!c) continue
    c.count++
    if (r.otherBiases.length) c.multiple++
    else c.single++
  }
  return [...out.values()]
}

export function stateCounts(rows: readonly FbiRow[]): { counts: Record<string, number>; federal: number } {
  const counts: Record<string, number> = {}
  let federal = 0
  for (const r of rows) {
    if (r.state === null) federal++
    else counts[r.state] = (counts[r.state] ?? 0) + 1
  }
  return { counts, federal }
}

/** Incidents under each value, most first; an incident with two values counts under each. */
export function tally(rows: readonly FbiRow[], pick: (r: FbiRow) => string | readonly string[]): { key: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const r of rows) {
    const v = pick(r)
    for (const k of new Set(typeof v === 'string' ? [v] : v)) if (k) counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  return [...counts].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
}

// ---------- Files ----------

/** The FBI's columns as published; NULL is an empty cell. */
export function fbiCsv(columns: readonly string[], rows: readonly FbiRow[]): string[] {
  const lines = [`${columns.map((c) => csvCell(c)).join(',')}\r\n`]
  for (const r of rows) lines.push(`${r.values.map((v) => csvCell(v)).join(',')}\r\n`)
  return lines
}

export function fbiRecord(columns: readonly string[], r: FbiRow): Record<string, FbiValue> {
  return Object.fromEntries(columns.map((c, i) => [c, r.values[i] ?? null]))
}

/** What every FBI file and figure says about itself. */
export function fbiAboutLines(about: FbiAbout): string[] {
  return [
    `The FBI’s reports, not this record’s: incidents of hate crime with an ${about.bias} bias that law enforcement agencies reported to the FBI, ${about.firstYear}–${about.lastYear}. They are never counted in this record’s figures.`,
    `Source: ${about.source}, ${about.url}. File ${about.file}, dated ${about.fileDate}, in a zip dated ${about.modified} on the FBI’s server (SHA-256 ${about.zipSha256}), downloaded ${about.readOn}. ${about.rows.toLocaleString('en-US')} of the file’s ${about.rowsInFile.toLocaleString('en-US')} incidents have the bias.`,
    'An incident is here only if a police or other law enforcement agency reported it to the FBI. Agencies take part voluntarily, and how many do changes from year to year. The FBI’s file has no names, addresses or accounts of what happened.',
    `Incidents with more than one bias are included when one of them is ${about.bias}. The FBI’s annual tables count them apart from single-bias incidents.`,
    'Lists (offenses, locations, victim types, biases) are separated by semicolons, as in the FBI’s file. Empty cells are NULL in the FBI’s file. The FBI codes Nebraska’s agencies NB and federal agencies FS, with no state.',
    'A work of the U.S. federal government: in the public domain in the United States.',
  ]
}
