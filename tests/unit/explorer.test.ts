/**
 * Explore's research tools: view parameters, the summary's SQL and table,
 * export serializers (CSV, Excel, JSON, GeoJSON), citations and the chart figure.
 */
import { inflateRawSync } from 'node:zlib'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { renderChartSvg, wrapText, type ChartSpec } from '@/lib/chart-svg'
import { bibEscape, citationFile, datasetApa, datasetBibtex, datasetRis, recordBibtex, recordRis } from '@/lib/citation-formats'
import { citations } from '@/lib/citations'
import { EMPTY_FILTERS, explorePath, parseFilters, parseViewState, serializeFilters } from '@/lib/filters'
import { narrowFilters, periodRange, periodsBetween, valueLabel } from '@/lib/grouping'
import { buildPivot, chartModel, keepForChart, tidyTable, wideTable, type SummaryRow } from '@/lib/pivot'
import { provenance, queryInWords } from '@/lib/provenance'
import { EXPORT_FIELDS } from '@/lib/dictionary'
import { FIELD_COLUMNS, KEY_FIELDS } from '@/lib/explore-params'
import { columnsSheet, recordCsv, recordGeoJson, recordJson, xlsxValue } from '@/lib/record-formats'
import { columnName, excelDate, xlsx } from '@/lib/xlsx'
import { crc32 } from '@/lib/zip'
import { summarySql } from '@/server/public/summary'

const qs = (s: string) => new URLSearchParams(s)

describe('view parameters', () => {
  it('keeps chosen columns in their order, drops unknown names and repeats', () => {
    const v = parseViewState(qs('fields=title,ID,nope,title&fields=date_start'))
    expect(v.fields).toEqual(['title', 'id', 'date_start'])
    expect(parseViewState(qs('fields=nope')).fields).toBeNull()
  })
  it('reads grouping fields and their longer names, and drops a second equal to the first', () => {
    expect(parseViewState(qs('view=summary&by=severity&by2=state'))).toMatchObject({ view: 'summary', by: 'sev', by2: 'state' })
    expect(parseViewState(qs('by=state&by2=state')).by2).toBeNull()
    expect(parseViewState(qs('by=bogus')).by).toBe('year')
  })
  it('writes grouping only for the summary and chart, pages only for lists, columns for every view', () => {
    const f = parseFilters(qs('state=MI'))
    expect(serializeFilters(f, parseViewState(qs('view=summary&by=state&by2=year&page=3&fields=id,title')))).toBe('state=MI&view=summary&by=state&by2=year&fields=id,title')
    expect(serializeFilters(f, parseViewState(qs('by=state&page=2')))).toBe('state=MI&page=2')
    // The default grouping (by year) is left out, so one view has one address.
    expect(explorePath(f, parseViewState(qs('view=chart&by=year')))).toBe('/incidents?state=MI&view=chart')
  })
})

describe('periods', () => {
  it('lists every period between two dates and gives each its range', () => {
    expect(periodsBetween('2025-11-18', '2026-02-01', 'month')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02'])
    expect(periodsBetween('2025-05-01', '2026-01-01', 'quarter')).toEqual(['2025-Q2', '2025-Q3', '2025-Q4', '2026-Q1'])
    expect(periodRange('2024-Q1', 'quarter')).toEqual({ from: '2024-01-01', to: '2024-03-31' })
    expect(periodRange('2024-02', 'month')).toEqual({ from: '2024-02-01', to: '2024-02-29' })
  })
  it('narrows a period to the dates already filtered, so a link opens the same count', () => {
    const f = { ...EMPTY_FILTERS, from: '2026-03-15', to: null }
    expect(narrowFilters('month', '2026-03', f)).toMatchObject({ from: '2026-03-15', to: '2026-03-31' })
    expect(narrowFilters('type', 'VAND', { ...EMPTY_FILTERS, type: ['THRT'] })).toBeNull()
    expect(narrowFilters('bias', 'slur', EMPTY_FILTERS)).toBeNull()
    expect(valueLabel('city', 'CA|riverside', 'Riverside')).toBe('Riverside, CA')
  })
})

describe('summary SQL', () => {
  const render = (s: Parameters<typeof summarySql>[1], f = EMPTY_FILTERS) => new PgDialect().sqlToQuery(summarySql(f, s))
  it('groups on the public view with grouping sets for cells and totals', () => {
    const q = render({ by: 'state', by2: 'type' })
    expect(q.sql).toContain('FROM "record_public"."incidents" CROSS JOIN LATERAL')
    expect(q.sql).toContain('GROUPING SETS ((a.k, b.k), (a.k), (b.k), ())')
    expect(q.sql).toContain('count(DISTINCT "incidents"."id")')
    expect(q.sql).toContain('unnest(CASE WHEN cardinality("incidents"."incident_types") = 0')
    // The same WHERE clause as every public number: verification levels as a parameter (all three by default).
    expect(q.params).toContainEqual(['V1', 'V2', 'V3'])
  })
  it('expands dates into every period they touch, clipped to the date filter', () => {
    const q = render({ by: 'quarter', by2: null }, { ...EMPTY_FILTERS, from: '2026-01-01' })
    expect(q.sql).toContain('generate_series(date_trunc(')
    expect(q.sql).toContain('GROUPING SETS ((a.k), ())')
    expect(q.params).toContain('YYYY-"Q"Q')
    expect(q.params).toContain('2026-01-01')
  })
  it('folds values a chart leaves out into "Other"', () => {
    const q = render({ by: 'year', by2: 'target', keep2: ['home', 'school'] })
    expect(q.sql).toContain('= ANY(')
    expect(q.params).toContainEqual(['home', 'school'])
    expect(q.params).toContain('__other__')
  })
})

const rows: SummaryRow[] = [
  { k1: '2025', l1: null, k2: 'V3', l2: null, n: 1, g1: 0, g2: 0, first: null, last: null },
  { k1: '2026', l1: null, k2: 'V2', l2: null, n: 2, g1: 0, g2: 0, first: null, last: null },
  { k1: '2025', l1: null, k2: null, l2: null, n: 1, g1: 0, g2: 1, first: null, last: null },
  { k1: '2026', l1: null, k2: null, l2: null, n: 2, g1: 0, g2: 1, first: null, last: null },
  { k1: null, l1: null, k2: 'V3', l2: null, n: 1, g1: 1, g2: 0, first: null, last: null },
  { k1: null, l1: null, k2: 'V2', l2: null, n: 2, g1: 1, g2: 0, first: null, last: null },
  { k1: null, l1: null, k2: null, l2: null, n: 3, g1: 1, g2: 1, first: '2025-11-18', last: '2026-08-02' },
]

describe('summary table', () => {
  const p = buildPivot(rows, { by: 'year', by2: 'v', filters: EMPTY_FILTERS, today: '2026-12-22' })
  it('fills every period and selected value, with totals', () => {
    expect(p.rows.map((r) => [r.key, r.total, r.partial])).toEqual([
      ['2025', 1, false],
      ['2026', 2, true],
    ])
    // Every level the filters allow, single-source (V1) reports included by default.
    expect(p.cols.map((c) => c.key)).toEqual(['V3', 'V2', 'V1'])
    expect(p.cells).toEqual([
      [1, 0, 0],
      [0, 2, 0],
    ])
    expect(p.total).toBe(3)
  })
  it('writes the table as shown and in tidy form', () => {
    expect(wideTable(p).header).toEqual(['Year \\ Verification level', 'V3 — Confirmed by authorities', 'V2 — Independently reported', 'V1 — Single-source report', 'Total'])
    expect(wideTable(p).rows.at(-1)).toEqual(['Total', 1, 2, 0, 3])
    expect(tidyTable(p).rows).toHaveLength(6)
    expect(tidyTable(p).header).toEqual(['year', 'year_label', 'v', 'v_label', 'records'])
  })
  it('gives a chart the periods and one series per value with records', () => {
    const m = chartModel(p)
    expect(m.kind).toBe('time')
    expect(m.series.map((s) => [s.key, s.values])).toEqual([
      ['V3', [1, 0]],
      ['V2', [0, 2]],
    ])
    expect(keepForChart('type', p.cols, 6)).toBeNull()
  })
  it('works with no records at all', () => {
    const empty = buildPivot([{ k1: null, l1: null, k2: null, l2: null, n: 0, g1: 1, g2: 1, first: null, last: null }], { by: 'year', by2: null, filters: EMPTY_FILTERS, today: '2026-12-22' })
    expect(empty.rows).toEqual([])
    expect(empty.total).toBe(0)
    expect(wideTable(empty).rows).toEqual([['Total', 0]])
  })
})

const meta = provenance({
  filters: parseFilters(qs('state=MI&from=2026-01-01')),
  path: '/incidents?state=MI&from=2026-01-01',
  now: new Date('2026-12-22T16:00:00Z'),
  today: '2026-12-22',
  version: '2026.12.21',
  updatedAt: '2026-12-21T03:00:00.000Z',
  count: 1,
  unreviewed: 1,
  description: 'Test',
})
const record = { id: 'US-2026-0001', slug: 'a-b', title: 'Fire & graffiti at 100% of #1_mosque', date_start: '2026-03-09', lat: 42.3, lng: -83.2, incident_types: ['VAND', 'ARSN'], is_demo: false }

describe('exports', () => {
  it('provenance names the query, its address, the version, the citation and the license', () => {
    expect(meta.query).toBe('Published records (V1, V2 and V3): Jan 1, 2026 to today · Michigan')
    expect(meta.query_url).toMatch(/\/incidents\?state=MI&from=2026-01-01$/)
    expect(meta.citation).toContain('(Version 2026.12.21) [Data set]. Query: Published records')
    expect(meta.license).toBe('CC BY 4.0')
    expect(meta.unreviewed_count).toBe(1)
    expect(meta.notes.some((n) => n.startsWith('1 of these records was published automatically'))).toBe(true)
    expect(queryInWords(EMPTY_FILTERS)).toBe('Published records (V1, V2 and V3), all dates and places')
    expect(queryInWords(parseFilters(qs('v=2,3')))).toBe('Verified incidents (V2 and V3), all dates and places')
  })
  it('every records download and the column chooser carry auto_published and single_editor_review, with their documentation', () => {
    // Columns are added to the end of the view; the official finding came after these (DECISIONS.md, item 97), then combined_ids (item 99).
    expect(FIELD_COLUMNS.slice(-5)).toEqual(['auto_published', 'single_editor_review', 'official_finding', 'official_finding_date', 'combined_ids'])
    expect(KEY_FIELDS).toContain('auto_published')
    expect(KEY_FIELDS).toContain('single_editor_review')
    const doc = columnsSheet(EXPORT_FIELDS).rows.find((r) => r[0] === 'auto_published')
    expect(doc?.[1]).toBe('boolean')
    expect(String(doc?.[2])).toContain('published automatically by the news scan')
    const single = columnsSheet(EXPORT_FIELDS).rows.find((r) => r[0] === 'single_editor_review')
    expect(single?.[1]).toBe('boolean')
    expect(String(single?.[2])).toContain('Reviewed and published by one editor.')
  })
  it('CSV is plain data with the chosen columns in order', () => {
    expect([...recordCsv(['title', 'id'], [record])].join('')).toBe('title,id\r\nFire & graffiti at 100% of #1_mosque,US-2026-0001\r\n')
  })
  it('JSON and GeoJSON carry meta and the records', () => {
    const json = JSON.parse([...recordJson(meta, ['id', 'incident_types'], [record])].join(''))
    expect(json.meta.dataset_version).toBe('2026.12.21')
    expect(json.records).toEqual([{ id: 'US-2026-0001', incident_types: ['VAND', 'ARSN'] }])
    const geo = JSON.parse([...recordGeoJson(meta, ['id'], [record, { ...record, id: 'US-2026-0002', lat: null }])].join(''))
    expect(geo.type).toBe('FeatureCollection')
    expect(geo.features[0].geometry).toEqual({ type: 'Point', coordinates: [-83.2, 42.3] })
    expect(geo.features[1].geometry).toBeNull()
    expect(JSON.parse([...recordJson(meta, ['id'], [])].join('')).records).toEqual([])
  })
  it('Excel cells keep dates as dates, lists as text, and a valid ZIP', () => {
    expect(xlsxValue({ type: 'date (YYYY-MM-DD)' }, '2026-03-09')).toEqual({ date: '2026-03-09' })
    expect(xlsxValue({ type: 'enum[]' }, ['VAND', 'ARSN'])).toBe('VAND; ARSN')
    expect(excelDate('2026-03-09')).toBe(46090)
    expect(columnName(28)).toBe('AB')
    const bytes = xlsx([{ name: 'Records', header: true, rows: [['id', 'when'], ['=1+1', { date: '2026-03-09' }]] }], { title: 'T', creator: 'C', created: new Date('2026-12-22T00:00:00Z') })
    // Every entry inflates and matches its CRC; the formula-looking text is an inline string, never a formula.
    const view = new DataView(bytes.buffer, bytes.byteOffset)
    const parts: Record<string, string> = {}
    for (let at = 0; view.getUint32(at, true) === 0x04034b50; ) {
      const size = view.getUint32(at + 18, true)
      const nameLen = view.getUint16(at + 26, true)
      const name = new TextDecoder().decode(bytes.subarray(at + 30, at + 30 + nameLen))
      const data = inflateRawSync(bytes.subarray(at + 30 + nameLen, at + 30 + nameLen + size))
      expect(crc32(new Uint8Array(data))).toBe(view.getUint32(at + 14, true))
      parts[name] = data.toString('utf8')
      at += 30 + nameLen + size
    }
    expect(Object.keys(parts)).toContain('xl/worksheets/sheet1.xml')
    expect(parts['xl/worksheets/sheet1.xml']).toContain('t="inlineStr"><is><t xml:space="preserve">=1+1</t>')
    expect(parts['xl/worksheets/sheet1.xml']).toContain('<c r="B2" s="2"><v>46090</v></c>')
    expect(parts['xl/worksheets/sheet1.xml']).toContain('<pane ySplit="1"')
  })
})

describe('citations', () => {
  const rec = { id: 'US-2026-0001', slug: 'a-b', title: 'Fire & graffiti at 100% of #1_mosque', updatedAt: '2026-10-27T03:00:00Z', summary: 'A sentence.[1]', incidentTypes: ['VAND' as const] }
  it('BibTeX escapes LaTeX specials, and the record page uses the same entry', () => {
    expect(bibEscape('A & B 100% #1 a_b {x}')).toBe('A \\& B 100\\% \\#1 a\\_b \\{x\\}')
    const bib = recordBibtex(rec, '2026-12-22')
    expect(bib).toContain('@misc{record_US20260001,')
    expect(bib).toContain('title        = {{Fire \\& graffiti at 100\\% of \\#1\\_mosque}}')
    expect(bib).toContain('month        = oct')
    expect(citations(rec, '2026-12-22').bibtex).toBe(bib)
  })
  it('RIS has a type, tags on one line each, and an end', () => {
    expect(recordRis({ ...rec, autoPublished: true }, '2026-12-22')).toContain('not yet reviewed by an editor.')
    expect(recordBibtex({ ...rec, autoPublished: true }, '2026-12-22')).toContain('note         = {From news reports; not yet reviewed by an editor. Accessed')
    const ris = recordRis(rec, '2026-12-22')
    expect(ris.split('\r\n')[0]).toBe('TY  - ELEC')
    expect(ris).toContain('Y2  - 2026/12/22')
    expect(ris).toContain('AB  - A sentence.')
    expect(ris).toContain('KW  - Vandalism')
    expect(ris.endsWith('ER  - ')).toBe(true)
  })
  it('cites the data set and a view, with the access date, before the first release too', () => {
    expect(datasetApa({ version: null, accessed: '2026-12-22' })).toMatch(/^The Record\. \(n\.d\.\)\. .* \[Data set\]\. Retrieved December 22, 2026, from .*\/incidents$/)
    expect(datasetBibtex({ version: '2026.12.21', accessed: '2026-12-22', url: 'https://x.org/incidents?state=MI', query: 'Michigan' })).toContain('howpublished = {Data set, version 2026.12.21; query: Michigan}')
    expect(datasetRis({ version: '2026.12.21', accessed: '2026-12-22' })).toContain('TY  - DATA')
    const file = citationFile('ris', { version: null, accessed: '2026-12-22' }, [rec])
    expect(file.match(/^TY {2}- /gm)).toHaveLength(2)
  })
})

describe('chart figure', () => {
  const theme = { surface: 'S', text: 'T', muted: 'M', rule: 'R', axis: 'A', accent: 'C', seq: ['1', '2', '3', '4', '5'], empty: 'E', font: 'F' }
  const spec: ChartSpec = {
    kind: 'time',
    title: 'Verified incidents per year',
    subtitle: 'Verified incidents (V2 and V3), all dates and places',
    source: 'Source: The Record <test> & co.',
    notes: ['A note.'],
    noun: 'record',
    grain: 'year',
    x: [
      { key: '2025', label: '2025', short: '2025', partial: false },
      { key: '2026', label: '2026', short: '2026', partial: true },
    ],
    totals: [1, 4],
    total: 5,
    series: [],
  }
  it('draws a stand-alone SVG with its title, source line and escaped text', () => {
    const svg = renderChartSvg(spec, theme)
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true)
    expect(svg).toContain('<title id="chart-title">Verified incidents per year</title>')
    expect(svg).toContain('Source: The Record &lt;test&gt; &amp; co.')
    expect(svg.match(/<path /g)).toHaveLength(2)
    expect(svg).toContain('fill-opacity="0.3"')
  })
  it('splits into one panel per series, and draws maps from the shapes given', () => {
    const split = renderChartSvg({ ...spec, series: [{ label: 'Vandalism', total: 3, values: [1, 2] }] }, theme)
    expect(split).toContain('All records')
    expect(split).toContain('Vandalism')
    const map = renderChartSvg({ ...spec, kind: 'map', grain: null, x: [{ key: 'MI', label: 'Michigan', short: 'Michigan', partial: false }], totals: [3], total: 3 }, theme, { shapes: { MI: 'M0 0h10v10z', OH: 'M0 0h5v5z' } })
    expect(map.match(/<path d="M0 0/g)).toHaveLength(2)
    expect(map).toContain('Records per state')
  })
  it('wraps long lines', () => {
    expect(wrapText('one two three four', 10, 60, (t) => t.length * 5)).toEqual(['one two', 'three four'])
  })
})
