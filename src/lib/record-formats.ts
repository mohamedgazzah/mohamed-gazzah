/**
 * The matching records in each download format, from rows keyed by column
 * name (src/server/public/downloads.ts). Text formats are produced in pieces
 * so a large download can be streamed instead of built in memory.
 */
import { csvCell, type CsvValue } from './csv'
import type { DictionaryField } from './dictionary'
import type { Provenance } from './provenance'
import { aboutRows } from './provenance'
import type { XlsxCell, XlsxSheet } from './xlsx'

export type ExportRow = Record<string, unknown>

/** CSV (RFC 4180, CRLF, formula-safe), one line at a time. */
export function* csvLines(header: readonly string[], rows: Iterable<readonly CsvValue[]>): Generator<string> {
  yield `${header.map((h) => csvCell(h)).join(',')}\r\n`
  for (const row of rows) yield `${row.map(csvCell).join(',')}\r\n`
}

export function* recordCsv(columns: readonly string[], rows: readonly ExportRow[]): Generator<string> {
  yield* csvLines(
    columns,
    rows.map((r) => columns.map((c) => r[c] as CsvValue)),
  )
}

/** `{ "meta": …, "records": [ … ] }`, one record per line. */
export function* recordJson(meta: Provenance, columns: readonly string[], rows: readonly ExportRow[]): Generator<string> {
  yield `{\n  "meta": ${JSON.stringify(meta, null, 2).replace(/\n/g, '\n  ')},\n  "records": [`
  for (const [i, r] of rows.entries()) yield `${i ? ',' : ''}\n    ${JSON.stringify(pick(r, columns))}`
  yield `${rows.length ? '\n  ' : ''}]\n}\n`
}

const coordinate = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * GeoJSON (RFC 7946): a Point at each record's longitude and latitude (`lng`,
 * `lat`, at its location precision), or a null geometry when it has none.
 * The provenance rides along as a foreign member, `meta`.
 */
export function* recordGeoJson(meta: Provenance, columns: readonly string[], rows: readonly ExportRow[]): Generator<string> {
  yield `{\n  "type": "FeatureCollection",\n  "meta": ${JSON.stringify(meta, null, 2).replace(/\n/g, '\n  ')},\n  "features": [`
  for (const [i, r] of rows.entries()) {
    const lng = coordinate(r.lng)
    const lat = coordinate(r.lat)
    const feature = {
      type: 'Feature',
      id: r.id,
      geometry: lng !== null && lat !== null ? { type: 'Point', coordinates: [lng, lat] } : null,
      properties: pick(r, columns),
    }
    yield `${i ? ',' : ''}\n    ${JSON.stringify(feature)}`
  }
  yield `${rows.length ? '\n  ' : ''}]\n}\n`
}

function pick(r: ExportRow, columns: readonly string[]): ExportRow {
  const out: ExportRow = {}
  for (const c of columns) out[c] = r[c] ?? null
  return out
}

const scalar = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v)

/** A value as an Excel cell: dates as dates, numbers and booleans as themselves, lists as in the CSV. */
export function xlsxValue(field: Pick<DictionaryField, 'type'>, v: unknown): XlsxCell {
  if (v === null || v === undefined) return null
  if (field.type.startsWith('date (') && typeof v === 'string') return { date: v }
  if (typeof v === 'number' || typeof v === 'boolean') return v
  if (Array.isArray(v)) return v.every(scalar) ? v.map((x) => String(x ?? '')).join('; ') : JSON.stringify(v)
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/** Allowed values or entry keys, as the Data page lists them. */
function allowedText(f: DictionaryField): string {
  if (f.allowed) return f.allowed.join(', ')
  if (f.keys) return `Each entry has: ${f.keys.join(', ')}`
  return ''
}

/** The data dictionary for the chosen columns, so a workbook explains itself. */
export function columnsSheet(fields: readonly DictionaryField[]): XlsxSheet {
  return {
    name: 'Columns',
    header: true,
    wrap: [2, 3],
    rows: [
      ['Column', 'Type', 'Description', 'Allowed values'],
      ...fields.map((f) => [f.column, `${f.type}${f.nullable ? ' (may be empty)' : ''}`, f.description.replace(/`/g, ''), allowedText(f)]),
    ],
  }
}

export function aboutSheet(meta: Provenance): XlsxSheet {
  return { name: 'About', header: true, wrap: [1], rows: [['About this file', ''], ...aboutRows(meta)] }
}

/** Records, About and Columns sheets. */
export function recordWorkbook(meta: Provenance, fields: readonly DictionaryField[], rows: readonly ExportRow[]): XlsxSheet[] {
  return [
    {
      name: 'Records',
      header: true,
      rows: [fields.map((f) => f.column), ...rows.map((r) => fields.map((f) => xlsxValue(f, r[f.column])))],
    },
    aboutSheet(meta),
    columnsSheet(fields),
  ]
}
