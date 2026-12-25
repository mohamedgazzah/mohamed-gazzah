/**
 * The FBI layer's downloads, each reading the page's own parameters, so a
 * file holds exactly the incidents the page shows, in its order:
 *   csv | xlsx | json    the incidents, with the FBI's 28 columns as published
 *   years-csv            incidents by year
 *   states-csv           incidents by state
 * Every file says where it came from: the FBI's file, its dates and checksum,
 * the page's address, and that the FBI's reports are not this record's.
 */
import 'server-only'
import { toCsv } from '@/lib/csv'
import { FBI_YEARS } from '@/lib/fbi-hate-crime'
import {
  FBI_BIAS,
  FEDERAL,
  FEDERAL_LABEL,
  fbiAboutLines,
  fbiCsv,
  fbiFiltersInWords,
  fbiPath,
  fbiRecord,
  filterFbi,
  parseFbi,
  sortFbi,
  stateCounts,
  yearCounts,
  type FbiFilters,
  type FbiRow,
  type FbiView,
} from '@/lib/fbi-rows'
import { absoluteUrl } from '@/lib/site'
import { US_STATES } from '@/lib/states'
import { xlsx, type XlsxCell } from '@/lib/xlsx'
import { fileResponse, MIME } from '@/server/shared/download'
import { FBI_CHOICES, FBI_COLUMNS, FBI_FILE, FBI_ROWS } from './fbi'

type Ctx = { filters: FbiFilters; view: FbiView; rows: FbiRow[]; base: string; url: string; now: Date }

const isDefault = (f: FbiFilters) => !f.state && !f.offense && !f.location && !f.agencyType && f.bias === 'all'

function context(params: URLSearchParams): Ctx {
  const { filters, view } = parseFbi(params, FBI_CHOICES)
  const rows = sortFbi(filterFbi(FBI_ROWS, filters), view.sort)
  // Named for what it holds: fbi-anti-muslim-2000-2025.csv, …-filtered when other filters are set.
  const base = `fbi-anti-muslim-${filters.from === filters.to ? filters.from : `${filters.from}-${filters.to}`}${isDefault(filters) ? '' : '-filtered'}`
  return { filters, view, rows, base, url: absoluteUrl(fbiPath(filters, FBI_CHOICES, { ...view, page: 1 })), now: new Date() }
}

/** What a file holds and where it came from, as label and text. */
function aboutEntries(c: Ctx): [string, string][] {
  const a = FBI_FILE
  return [
    ['Data set', 'FBI hate crime reports: anti-Muslim incidents (the FBI’s data, not this record’s)'],
    ['What this file holds', `${c.rows.length.toLocaleString('en-US')} incidents reported to the FBI: ${fbiFiltersInWords(c.filters)}`],
    ['Bias', c.filters.bias === 'all' ? `Every incident whose biases include ${a.bias}` : FBI_BIAS[c.filters.bias]],
    ['Order', c.view.sort === 'oldest' ? 'Oldest first' : 'Newest first'],
    ['Page address (permalink)', c.url],
    ['Exported at (UTC)', c.now.toISOString()],
    ['Source', `${a.source}, ${a.url}`],
    ['FBI file', `${a.file}, dated ${a.fileDate}, in a zip dated ${a.modified} on the FBI’s server`],
    ['Zip SHA-256', a.zipSha256],
    ['Downloaded from the FBI', a.readOn],
    ['License', 'A work of the U.S. federal government: in the public domain in the United States'],
    ...fbiAboutLines(a).map((n, i): [string, string] => [i ? '' : 'Notes', n]),
  ]
}

export function fbiDownload(params: URLSearchParams, format: string): Response | null {
  const c = context(params)
  switch (format) {
    case 'csv':
      return fileResponse(fbiCsv(FBI_COLUMNS, c.rows), MIME.csv, `${c.base}.csv`)
    case 'json': {
      const about = Object.fromEntries(aboutEntries(c).filter(([k]) => k))
      const body = {
        about: { ...about, Notes: fbiAboutLines(FBI_FILE) },
        columns: FBI_COLUMNS,
        incidents: c.rows.map((r) => fbiRecord(FBI_COLUMNS, r)),
      }
      return fileResponse(`${JSON.stringify(body, null, 1)}\n`, MIME.json, `${c.base}.json`)
    }
    case 'xlsx': {
      const date = FBI_COLUMNS.indexOf('incident_date')
      const cells = (r: FbiRow): XlsxCell[] => r.values.map((v, i) => (i === date && typeof v === 'string' ? { date: v } : v))
      const book = xlsx(
        [
          { name: 'FBI incidents', header: true, rows: [FBI_COLUMNS, ...c.rows.map(cells)] },
          { name: 'About', header: true, wrap: [1], rows: [['About this file', ''], ...aboutEntries(c)] },
        ],
        { title: 'FBI hate crime reports: anti-Muslim incidents', creator: 'The Record (from the FBI’s data)', created: c.now },
      )
      return fileResponse(book, MIME.xlsx, `${c.base}.xlsx`)
    }
    case 'years-csv': {
      const agencies = new Map(FBI_YEARS.map((y) => [y.year, y.agencies]))
      const rows = yearCounts(c.rows, c.filters.from, c.filters.to).map((y) => [y.year, y.count, y.single, y.multiple, agencies.get(y.year) ?? null])
      return fileResponse(
        toCsv(['year', 'incidents', 'anti_muslim_bias_only', 'with_another_bias', 'agencies_sending_the_fbi_hate_crime_data'], rows),
        MIME.csv,
        `${c.base}-by-year.csv`,
      )
    }
    case 'states-csv': {
      const { counts, federal } = stateCounts(c.rows)
      const rows = [...US_STATES.map((s) => [s.code, s.name, counts[s.code] ?? 0]), [FEDERAL, FEDERAL_LABEL, federal]]
      return fileResponse(toCsv(['state_code', 'state', 'incidents'], rows), MIME.csv, `${c.base}-by-state.csv`)
    }
    default:
      return null
  }
}
