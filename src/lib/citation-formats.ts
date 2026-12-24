/**
 * Citations as files reference managers import: BibTeX (.bib) and RIS (.ris),
 * for one record, for the data set, and for an Explore view (the data set
 * with the query that selected it and the date it was accessed). The APA and
 * Chicago text on record pages is in ./citations.ts.
 */
import { INCIDENT_TYPE_META, type IncidentType, type SourceType } from '@/db/enums'
import { autoPublishedLabel } from './auto-publish'
import { formatDate } from './format'
import { absoluteUrl, SITE } from './site'
import { incidentPath } from './slug'
import { stripMarkers } from './summary'

const MONTH_MACROS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

const BIB_ESCAPES: Record<string, string> = {
  '\\': '\\textbackslash{}',
  '{': '\\{',
  '}': '\\}',
  '&': '\\&',
  '%': '\\%',
  $: '\\$',
  '#': '\\#',
  _: '\\_',
  '~': '\\textasciitilde{}',
  '^': '\\textasciicircum{}',
}

/** Text for a BibTeX field: LaTeX's special characters escaped, on one line. */
export function bibEscape(s: string): string {
  return s
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\{}&%$#_~^]/g, (c) => BIB_ESCAPES[c]!)
}

/** One BibTeX entry, fields aligned. Values are written as given (already escaped or braced). */
function bibEntry(type: string, key: string, fields: [string, string | null][]): string {
  const present = fields.filter((f): f is [string, string] => f[1] !== null)
  const width = Math.max(...present.map(([k]) => k.length))
  return [`@${type}{${key},`, ...present.map(([k, v], i) => `  ${k.padEnd(width)} = ${v}${i < present.length - 1 ? ',' : ''}`), '}'].join('\n')
}

/** A RIS line: the tag, two spaces, a hyphen, a space, and the value on one line. */
function risLine(tag: string, value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null
  return `${tag}  - ${String(value).replace(/\s+/g, ' ').trim()}`
}
function risRecord(lines: (string | null)[]): string {
  return [...lines.filter((l): l is string => l !== null), 'ER  - '].join('\r\n')
}

const ymd = (iso: string) => iso.slice(0, 10).split('-').map(Number) as [number, number, number]
const risDate = (iso: string) => iso.slice(0, 10).replace(/-/g, '/')
const corporate = `{${bibEscape(SITE.publisher)}}`

export type CitableRecord = {
  id: string
  slug: string
  title: string
  /** When the published record last changed: its version, for the citation's date. */
  updatedAt: string
  summary?: string | null
  dateStart?: string | null
  city?: string | null
  stateCode?: string | null
  incidentTypes?: readonly IncidentType[] | null
  /** Published without an editor (by the news scan, or by research), not yet reviewed by one. */
  autoPublished?: boolean | null
  /** The kinds of source it cites, for that label. */
  sourceTypes?: readonly SourceType[] | null
}

export const recordKey = (id: string) => `record_${id.replace(/[^A-Za-z0-9]/g, '')}`
const recordUrl = (r: CitableRecord) => absoluteUrl(incidentPath(r.id, r.slug))

/** BibTeX for one record (`accessed` is the reader's date, YYYY-MM-DD). */
export function recordBibtex(r: CitableRecord, accessed: string): string {
  const [y, m] = ymd(r.updatedAt)
  return bibEntry('misc', recordKey(r.id), [
    ['author', `{${corporate}}`],
    ['title', `{{${bibEscape(r.title)}}}`],
    ['howpublished', `{${bibEscape(`${SITE.fullName}, record ${r.id}`)}}`],
    ['year', `{${y}}`],
    ['month', MONTH_MACROS[m - 1]!],
    ['url', `{${recordUrl(r)}}`],
    ['urldate', `{${accessed}}`],
    ['note', `{${bibEscape(`${r.autoPublished ? `${autoPublishedLabel(r.sourceTypes)} ` : ''}Accessed ${formatDate(accessed, 'day', 'long')}`)}}`],
  ])
}

/** RIS for one record: a web page in an online database, with its summary and incident types as keywords. */
export function recordRis(r: CitableRecord, accessed: string): string {
  const place = [r.city, r.stateCode].filter(Boolean).join(', ')
  const note = [`Record ${r.id}.`, r.dateStart ? `Incident date: ${r.dateStart}.` : null, place ? `Place: ${place}.` : null, r.autoPublished ? autoPublishedLabel(r.sourceTypes) : null]
    .filter(Boolean)
    .join(' ')
  return risRecord([
    risLine('TY', 'ELEC'),
    risLine('AU', SITE.publisher),
    risLine('TI', r.title),
    risLine('T2', SITE.fullName),
    risLine('PB', SITE.publisher),
    risLine('PY', ymd(r.updatedAt)[0]),
    risLine('DA', risDate(r.updatedAt)),
    risLine('Y2', risDate(accessed)),
    risLine('UR', recordUrl(r)),
    risLine('ID', r.id),
    risLine('AB', r.summary ? stripMarkers(r.summary) : null),
    ...(r.incidentTypes ?? []).map((t) => risLine('KW', INCIDENT_TYPE_META[t]?.label ?? t)),
    risLine('N1', note),
  ])
}

/** The data set, or an Explore view of it: the version (latest nightly release), and the query when there is one. */
export type DatasetCite = {
  /** Latest release, e.g. "2026.12.21"; null before the first one. */
  version: string | null
  /** The reader's access date, YYYY-MM-DD. */
  accessed: string
  /** The view's permanent address; the Data page when citing the whole data set. */
  url?: string
  /** What the view selects, in words ("Verified incidents · Michigan · all dates"). */
  query?: string | null
}

const releaseYear = (version: string | null) => (version && /^\d{4}/.test(version) ? Number(version.slice(0, 4)) : null)

/** APA 7 for the data set or a view of it. Data that change are cited with the date they were retrieved. */
export function datasetApa(c: DatasetCite): string {
  const url = c.url ?? absoluteUrl('/incidents')
  const year = releaseYear(c.version)
  const version = c.version ? ` (Version ${c.version})` : ''
  const query = c.query ? ` Query: ${c.query.replace(/\.$/, '')}.` : ''
  return `${SITE.publisher}. (${year ?? 'n.d.'}). ${SITE.fullName}${version} [Data set].${query} Retrieved ${formatDate(c.accessed, 'day', 'long')}, from ${url}`
}

export function datasetBibtex(c: DatasetCite): string {
  const url = c.url ?? absoluteUrl('/incidents')
  const year = releaseYear(c.version)
  const published = ['Data set', c.version ? `version ${c.version}` : null].filter(Boolean).join(', ')
  return bibEntry('misc', c.query ? `therecord_query_${c.accessed.replace(/-/g, '')}` : 'therecord_dataset', [
    ['author', `{${corporate}}`],
    ['title', `{{${bibEscape(SITE.fullName)}}}`],
    ['howpublished', `{${bibEscape(c.query ? `${published}; query: ${c.query}` : published)}}`],
    ['year', year ? `{${year}}` : null],
    ['version', c.version ? `{${bibEscape(c.version)}}` : null],
    ['url', `{${url}}`],
    ['urldate', `{${c.accessed}}`],
    ['note', `{${bibEscape(`Accessed ${formatDate(c.accessed, 'day', 'long')}. License: ${SITE.dataLicense.name}`)}}`],
  ])
}

export function datasetRis(c: DatasetCite): string {
  const url = c.url ?? absoluteUrl('/incidents')
  const year = releaseYear(c.version)
  return risRecord([
    risLine('TY', 'DATA'),
    risLine('AU', SITE.publisher),
    risLine('TI', SITE.fullName),
    risLine('PB', SITE.publisher),
    risLine('PY', year),
    risLine('ET', c.version ? `Version ${c.version}` : null),
    risLine('Y2', risDate(c.accessed)),
    risLine('UR', url),
    risLine('N1', [c.query ? `Query: ${c.query}.` : null, `License: ${SITE.dataLicense.name} (${SITE.dataLicense.url}).`].filter(Boolean).join(' ')),
  ])
}

/** A file of citations: the data set (or view) first, then one entry per record, as BibTeX or RIS. */
export function citationFile(format: 'bib' | 'ris', dataset: DatasetCite, records: readonly CitableRecord[], header?: string): string {
  if (format === 'ris') return `${[datasetRis(dataset), ...records.map((r) => recordRis(r, dataset.accessed))].join('\r\n\r\n')}\r\n`
  const comment = header ? `@comment{${header.replace(/[{}]/g, '')}}\n\n` : ''
  return `${comment}${[datasetBibtex(dataset), ...records.map((r) => recordBibtex(r, dataset.accessed))].join('\n\n')}\n`
}
