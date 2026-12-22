/**
 * Explore's downloads, one function per kind: the matching records (CSV,
 * Excel, JSON, GeoJSON, BibTeX, RIS), the summary table (CSV, tidy CSV,
 * Excel) and a chart's numbers (CSV). Each reads the same URL parameters as
 * the page, so a download holds exactly what the page shows.
 */
import { citationFile, type CitableRecord } from '@/lib/citation-formats'
import { explorePath, isCountView, parseFilters, parseViewState, type Filters, type ViewState } from '@/lib/filters'
import { todayIso } from '@/lib/format'
import { countingNotes, GROUP_FIELDS, type GroupKey } from '@/lib/grouping'
import { chartTable, tidyTable, wideTable } from '@/lib/pivot'
import { provenance, provenanceText, type Provenance } from '@/lib/provenance'
import { csvLines, recordCsv, recordGeoJson, recordJson, recordWorkbook, aboutSheet, type ExportRow } from '@/lib/record-formats'
import { SITE } from '@/lib/site'
import { xlsx } from '@/lib/xlsx'
import type { IncidentType } from '@/db/enums'
import { datasetInfo, exportFields, recordsForDownload } from '@/server/public/downloads'
import { chartData, summaryPivot } from '@/server/public/summary'
import { fileResponse, MIME } from '@/server/shared/download'
import { downloadScope } from './scope'

type Ctx = { filters: Filters; view: ViewState; today: string; now: Date; base: string }

function context(params: URLSearchParams): Ctx {
  const filters = parseFilters(params)
  const today = todayIso()
  // Named for what it holds, as the Data page's labels are: record-verified-…, record-all-… or record-results-….
  return { filters, view: parseViewState(params), today, now: new Date(), base: `record-${downloadScope(filters)}` }
}

/** The view a download came from: the records list, the summary or the chart, with its columns and grouping. */
function viewPath(c: Ctx, view: 'records' | 'summary' | 'chart'): string {
  const v = view === 'records' ? (isCountView(c.view.view) ? 'table' : c.view.view) : view
  return explorePath(c.filters, { ...c.view, view: v, page: 1 })
}

const groupName = (by: GroupKey, by2: GroupKey | null) => `by-${by}${by2 ? `-and-${by2}` : ''}`

export async function exportCsv(params: URLSearchParams): Promise<Response> {
  const c = context(params)
  const fields = exportFields(c.view.fields)
  const rows = await recordsForDownload(c.filters, { sort: c.view.sort, fields })
  return fileResponse(
    recordCsv(
      fields.map((f) => f.column),
      rows,
    ),
    MIME.csv,
    `${c.base}-${c.today}.csv`,
  )
}

/** Columns a citation needs, whichever were chosen. */
const CITATION_COLUMNS = ['id', 'slug', 'title', 'updated_at', 'summary', 'date_start', 'city', 'state_code', 'incident_types', 'auto_published']

const citable = (r: ExportRow): CitableRecord => ({
  id: String(r.id),
  slug: String(r.slug),
  title: String(r.title),
  updatedAt: String(r.updated_at),
  summary: (r.summary as string | null) ?? null,
  dateStart: (r.date_start as string | null) ?? null,
  city: (r.city as string | null) ?? null,
  stateCode: (r.state_code as string | null) ?? null,
  incidentTypes: (r.incident_types as IncidentType[] | null) ?? null,
  autoPublished: r.auto_published === true,
})

export async function exportRecords(params: URLSearchParams, format: 'xlsx' | 'json' | 'geojson' | 'bib' | 'ris'): Promise<Response> {
  const c = context(params)
  const fields = exportFields(c.view.fields)
  const columns = fields.map((f) => f.column)
  // auto_published is always read: the provenance counts the records not yet reviewed, whichever columns were chosen.
  const extra = [...(format === 'geojson' ? ['id', 'lat', 'lng'] : format === 'bib' || format === 'ris' ? CITATION_COLUMNS : []), 'auto_published']
  const [rows, info] = await Promise.all([recordsForDownload(c.filters, { sort: c.view.sort, fields, extra }), datasetInfo()])
  const cite = format === 'bib' || format === 'ris'
  const meta: Provenance = provenance({
    filters: c.filters,
    path: viewPath(c, 'records'),
    now: c.now,
    today: c.today,
    version: info.version,
    updatedAt: info.updatedAt,
    count: rows.length,
    unreviewed: rows.filter((r) => r.auto_published === true).length,
    description: cite
      ? 'Citations: the data set, with the query that selected these records, then each matching record.'
      : format === 'geojson'
        ? 'Published records matching the query, one feature per record, at each record’s latitude and longitude (lat, lng) at its location precision. Records without coordinates have a null geometry.'
        : 'Published records matching the query, one per row, in the order the list shows them.',
    sort: c.view.sort,
    fields: cite ? undefined : columns,
  })
  const name = `${c.base}-${c.today}`
  switch (format) {
    case 'json':
      return fileResponse(recordJson(meta, columns, rows), MIME.json, `${name}.json`)
    case 'geojson':
      return fileResponse(recordGeoJson(meta, columns, rows), MIME.geojson, `${name}.geojson`)
    case 'xlsx':
      return fileResponse(xlsx(recordWorkbook(meta, fields, rows), { title: SITE.fullName, creator: SITE.publisher, created: c.now }), MIME.xlsx, `${name}.xlsx`)
    default: {
      const dataset = { version: info.version, accessed: c.today, url: meta.query_url, query: meta.query }
      const body = citationFile(format, dataset, rows.map(citable), provenanceText(meta))
      return fileResponse(body, MIME[format], `${name}-citations.${format}`)
    }
  }
}

export async function exportSummary(params: URLSearchParams, format: 'csv' | 'tidy-csv' | 'xlsx'): Promise<Response> {
  const c = context(params)
  const { by, by2 } = c.view
  const [pivot, info] = await Promise.all([summaryPivot(c.filters, by, by2, c.today), datasetInfo()])
  const name = `${c.base}-summary-${groupName(by, by2)}-${c.today}`
  if (format === 'csv') {
    const t = wideTable(pivot)
    return fileResponse(csvLines(t.header, t.rows), MIME.csv, `${name}.csv`)
  }
  if (format === 'tidy-csv') {
    const t = tidyTable(pivot)
    return fileResponse(csvLines(t.header, t.rows), MIME.csv, `${name}-tidy.csv`)
  }
  const meta = provenance({
    filters: c.filters,
    path: viewPath(c, 'summary'),
    now: c.now,
    today: c.today,
    version: info.version,
    updatedAt: info.updatedAt,
    count: pivot.total,
    description: by2
      ? `Records counted by ${GROUP_FIELDS[by].noun} and ${GROUP_FIELDS[by2].noun}: the table as shown (Summary) and one row per combination (Tidy).`
      : `Records counted by ${GROUP_FIELDS[by].noun}: the table as shown (Summary) and in tidy form (Tidy).`,
    by,
    by2,
    notes: countingNotes(by, by2),
  })
  const wide = wideTable(pivot)
  const tidy = tidyTable(pivot)
  const book = xlsx(
    [
      { name: 'Summary', header: true, rows: [wide.header, ...wide.rows] },
      { name: 'Tidy', header: true, rows: [tidy.header, ...tidy.rows] },
      aboutSheet(meta),
    ],
    { title: SITE.fullName, creator: SITE.publisher, created: c.now },
  )
  return fileResponse(book, MIME.xlsx, `${name}.xlsx`)
}

export async function exportChartNumbers(params: URLSearchParams): Promise<Response> {
  const c = context(params)
  const { by, by2 } = c.view
  const { model } = await chartData(c.filters, by, by2, c.today)
  const t = chartTable(model)
  return fileResponse(csvLines(t.header, t.rows), MIME.csv, `${c.base}-chart-${groupName(by, by2)}-${c.today}.csv`)
}
