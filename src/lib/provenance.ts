/**
 * Where an export came from, carried inside it: the query (its permanent
 * address and in words), when it was made, the data set's version, how to
 * cite it, and the license. An "About" sheet in Excel, a `meta` object in
 * JSON and GeoJSON, a comment in BibTeX; CSV stays plain data.
 */
import { DEFAULT_EXPLORE_LEVELS, DEFAULT_VERIFICATION_LEVELS, METHODOLOGY_VERSION } from '@/db/enums'
import { AUTO_PUBLISHED_LABEL, AUTO_PUBLISHED_SOURCES_LABEL } from './auto-publish'
import { datasetApa } from './citation-formats'
import { chips, type Filters, type Sort } from './filters'
import { GROUP_FIELDS, type GroupKey } from './grouping'
import { absoluteUrl, SITE } from './site'

/** What a query selects, in words that stay true later (dates are absolute, never "last 30 days"). */
export function queryInWords(f: Filters): string {
  const same = (levels: readonly string[]) => f.v.length === levels.length && levels.every((v) => f.v.includes(v as never))
  const scope = same(DEFAULT_EXPLORE_LEVELS)
    ? 'Published records (V1, V2 and V3)'
    : same(DEFAULT_VERIFICATION_LEVELS)
      ? 'Verified incidents (V2 and V3)'
      : `Incidents at verification level ${[...f.v].sort().reverse().join(', ')}`
  const parts = chips(f)
    .filter((c) => !c.key.startsWith('v-'))
    .map((c) => c.label)
  return parts.length ? `${scope}: ${parts.join(' · ')}` : `${scope}, all dates and places`
}

export type Provenance = {
  title: string
  description: string
  query: string
  query_url: string
  exported_at: string
  /** The latest nightly release when this was made; the file itself comes from the live records. */
  dataset_version: string | null
  records_updated_at: string | null
  methodology_version: string
  record_count: number
  /** Records published by the news scan from one report, not yet reviewed by an editor (auto_published). */
  unreviewed_count?: number
  sort?: Sort
  fields?: string[]
  grouped_by?: string[]
  citation: string
  dataset_citation: string
  license: string
  license_url: string
  data_dictionary: string
  notes: string[]
}

export function provenance(input: {
  filters: Filters
  /** The view's path and query, e.g. /incidents?state=MI&view=summary&by=state. */
  path: string
  now: Date
  /** YYYY-MM-DD, US Eastern (the site's calendar). */
  today: string
  version: string | null
  updatedAt: string | null
  count: number
  /** How many of the records are auto-published, when the file holds records. */
  unreviewed?: number
  description: string
  sort?: Sort
  fields?: string[]
  by?: GroupKey
  by2?: GroupKey | null
  notes?: string[]
}): Provenance {
  const url = absoluteUrl(input.path)
  const query = queryInWords(input.filters)
  return {
    title: SITE.fullName,
    description: input.description,
    query,
    query_url: url,
    exported_at: input.now.toISOString(),
    dataset_version: input.version,
    records_updated_at: input.updatedAt,
    methodology_version: METHODOLOGY_VERSION,
    record_count: input.count,
    ...(input.unreviewed !== undefined ? { unreviewed_count: input.unreviewed } : {}),
    ...(input.sort ? { sort: input.sort } : {}),
    ...(input.fields ? { fields: input.fields } : {}),
    ...(input.by ? { grouped_by: [GROUP_FIELDS[input.by].label, ...(input.by2 ? [GROUP_FIELDS[input.by2].label] : [])] } : {}),
    citation: datasetApa({ version: input.version, accessed: input.today, url, query }),
    dataset_citation: datasetApa({ version: input.version, accessed: input.today }),
    license: SITE.dataLicense.name,
    license_url: SITE.dataLicense.url,
    data_dictionary: absoluteUrl('/methodology#data-dictionary'),
    notes: [
      'Built from the live published records when downloaded. dataset_version names the latest nightly release; the records can include changes made since.',
      'Lists, summaries and charts include every verification level unless the query says otherwise; single-source (V1) reports are labelled. The home page counts all three levels and says how many are verified. Coded values are explained in the data dictionary.',
      ...(input.unreviewed
        ? [
            `${input.unreviewed === 1 ? '1 of these records was' : `${input.unreviewed} of these records were`} published automatically, by the news scan from news reports or by research from published sources, and ${input.unreviewed === 1 ? 'is' : 'are'} not yet reviewed by an editor (auto_published = true; “${AUTO_PUBLISHED_LABEL}” or “${AUTO_PUBLISHED_SOURCES_LABEL}”).`,
          ]
        : []),
      ...(input.notes ?? []),
    ],
  }
}

/** Two columns for an "About" sheet: what each item is, and its value. */
export function aboutRows(p: Provenance): [string, string][] {
  const rows: [string, string | number | null | undefined][] = [
    ['Data set', p.title],
    ['What this file holds', p.description],
    ['Query', p.query],
    ['Query address (permalink)', p.query_url],
    ['Exported at (UTC)', p.exported_at],
    ['Data set version (latest release)', p.dataset_version ?? 'No release yet'],
    ['Records last updated (UTC)', p.records_updated_at ?? ''],
    ['Methodology version', p.methodology_version],
    ['Records', p.record_count],
    ['Not yet reviewed (auto_published)', p.unreviewed_count],
    ['Sort', p.sort ?? ''],
    ['Columns', p.fields ? p.fields.join(', ') : ''],
    ['Grouped by', p.grouped_by ? p.grouped_by.join(', then ') : ''],
    ['Cite this view (APA)', p.citation],
    ['Cite the data set (APA)', p.dataset_citation],
    ['License', `${p.license} (${p.license_url}). Credit ${SITE.publisher} and link to the query address.`],
    ['Data dictionary', p.data_dictionary],
    ...p.notes.map((n, i): [string, string] => [i ? '' : 'Notes', n]),
  ]
  return rows.filter(([, v]) => v !== '' && v !== null && v !== undefined).map(([k, v]) => [k, String(v)])
}

/** The same, as plain lines (a BibTeX comment). */
export function provenanceText(p: Provenance): string {
  return aboutRows(p)
    .map(([k, v]) => (k ? `${k}: ${v}` : `  ${v}`))
    .join('\n')
}
