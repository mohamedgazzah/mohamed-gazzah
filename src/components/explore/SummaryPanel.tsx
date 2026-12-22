import { recordsHref } from '@/lib/explore-links'
import type { Filters, ViewState } from '@/lib/filters'
import { formatDate, formatNumber } from '@/lib/format'
import { countingNotes, GROUP_FIELDS, narrowFilters } from '@/lib/grouping'
import { shownOnScreen, type Axis, type Pivot } from '@/lib/pivot'
import { CountTable, type CountCell } from './CountTable'
import { GroupControls } from './GroupControls'

/** More than this many rows or columns, and the screen shows the first ones; the downloads have all. */
const MAX_ROWS = 200
const MAX_COLS = 40

/** The records behind a cell: both values' filters, or null when either cannot be said as a filter. */
export function cellHref(p: Pivot, row: Axis, col: Axis | null, view: ViewState): string | null {
  if (!row.filters) return null
  if (!col) return recordsHref(row.filters, view)
  if (!col.filters || !p.by2) return null
  const both = narrowFilters(p.by2, col.key, row.filters, col.label)
  return both ? recordsHref(both, view) : null
}

export function partialNote(p: Pivot): string | null {
  if (!p.range || ![...p.rows, ...p.cols].some((a) => a.partial)) return null
  return `* Only part of this period is counted: the dates run from ${formatDate(p.range.from)} to ${formatDate(p.range.to)}.`
}

/**
 * Records counted by one field, or a cross-tab of two, with totals. Every
 * count links to its records. Grouped in SQL on the public view
 * (src/server/public/summary.ts), so the numbers match Explore's.
 */
export function SummaryPanel({ pivot, filters, view, noun }: { pivot: Pivot; filters: Filters; view: ViewState; noun: string }) {
  const by = GROUP_FIELDS[pivot.by]
  const by2 = pivot.by2 ? GROUP_FIELDS[pivot.by2] : null
  const allRows = shownOnScreen(pivot.by, pivot.rows)
  const allCols = pivot.by2 ? shownOnScreen(pivot.by2, pivot.cols) : []
  const rows = allRows.slice(0, MAX_ROWS)
  const cols = allCols.slice(0, MAX_COLS)
  const rowIndex = new Map(pivot.rows.map((r, i) => [r.key, i]))
  const colIndex = new Map(pivot.cols.map((c, j) => [c.key, j]))
  const Noun = noun[0]!.toUpperCase() + noun.slice(1)
  const title = by2 ? `${Noun}s by ${by.noun} and ${by2.noun}` : `${Noun}s by ${by.noun}`

  const cells = (r: Axis): CountCell[] => [
    ...cols.map((c) => ({ n: pivot.cells[rowIndex.get(r.key)!]![colIndex.get(c.key)!]!, href: cellHref(pivot, r, c, view) })),
    { n: r.total, href: cellHref(pivot, r, null, view) },
  ]
  const totals: CountCell[] = [
    ...cols.map((c) => ({ n: c.total, href: c.filters ? recordsHref(c.filters, view) : null })),
    { n: pivot.total, href: recordsHref(filters, view) },
  ]
  const columns = [...cols.map((c) => ({ key: c.key, label: c.label, partial: c.partial })), { key: '__total', label: by2 ? 'Total' : 'Records' }]

  const notes = [
    ...countingNotes(pivot.by, pivot.by2),
    partialNote(pivot),
    allRows.length < pivot.rows.length || allCols.length < pivot.cols.length
      ? `${pivot.by === 'state' || pivot.by2 === 'state' ? 'States and territories' : 'Places'} with no records are left out here; the downloads list every one.`
      : null,
    allRows.length > rows.length ? `Showing the first ${formatNumber(rows.length)} of ${formatNumber(allRows.length)} rows; the downloads have all of them.` : null,
    allCols.length > cols.length ? `Showing the first ${formatNumber(cols.length)} of ${formatNumber(allCols.length)} columns; the downloads have all of them.` : null,
  ].filter((n): n is string => !!n)

  return (
    <section id="summary" aria-labelledby="summary-heading" className="count-card mt-6">
      <h3 id="summary-heading" className="text-xl leading-tight">
        {title}
      </h3>
      <GroupControls key={`${view.by}-${view.by2}`} filters={filters} view={view} mode="summary" />
      <p className="no-print mt-3 mb-3 max-w-[72ch] text-sm text-muted">
        Select a count to see its records{by2 ? '; the arrow keys move between counts' : ''}. Export has this table as CSV or Excel.
      </p>
      <CountTable
        caption={`${title}${by2 ? `: a row per ${by.noun}, a column per ${by2.noun}, with totals` : ', with the total'}`}
        corner={by2 ? `${by.label} \\ ${by2.label}` : by.label}
        columns={columns}
        rows={rows.map((r) => ({ key: r.key, label: r.label, partial: r.partial, cells: cells(r) }))}
        total={{ key: '__total', label: 'Total', cells: totals }}
        tabColumn={columns.length - 1}
        totalColumn={by2 ? columns.length - 1 : undefined}
        noun={noun}
      />
      {notes.length ? (
        <ul className="mt-3 max-w-[80ch] space-y-1 text-sm text-muted">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
