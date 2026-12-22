/**
 * A summary table from the rows src/server/public/summary.ts returns: the
 * values of one field as rows (and of a second as columns), every count with
 * the Explore filters that list its records, and the totals. Pure, so the
 * page, the downloads and the API build the same table.
 */
import type { Filters } from './filters'
import {
  GROUP_FIELDS,
  NONE_KEY,
  OTHER_KEY,
  domainFor,
  isPeriod,
  narrowFilters,
  periodRange,
  periodsBetween,
  shortLabel,
  valueLabel,
  type Grain,
  type GroupKey,
} from './grouping'

/** One row of the statement: a cell (g1 = g2 = 0), a row total (g2 = 1), a column total (g1 = 1) or the grand total. */
export type SummaryRow = {
  k1: string | null
  l1: string | null
  k2: string | null
  l2: string | null
  n: number
  g1: number
  g2: number
  /** Earliest start and latest end date of the records counted (in the grand total). */
  first: string | null
  last: string | null
}

export type Axis = {
  key: string
  label: string
  /** For chart axes and panel titles. */
  short: string
  /** Records under this value, each counted once. */
  total: number
  /** Explore filters that list exactly these records, or null when no filter can. */
  filters: Filters | null
  /** A period cut short by the date range (or by today). */
  partial: boolean
}

export type Pivot = {
  by: GroupKey
  by2: GroupKey | null
  rows: Axis[]
  /** Empty without a second field. */
  cols: Axis[]
  /** cells[row][col]; without a second field, one cell per row (its total). */
  cells: number[][]
  total: number
  /** The period range shown, for date fields. */
  range: { from: string; to: string } | null
}

/** A table cell in a download: a label or a count. */
export type Cell = string | number

const cellKey = (a: string, b: string) => `${a}\u0000${b}`

/** Where a date field's rows start and end: the date filter, else the records' own dates, through today. */
function periodSpan(f: Filters, first: string | null, last: string | null, today: string): { from: string; to: string } | null {
  const from = f.from ?? first
  if (!from) return null
  const to = f.to ?? (last && last > today ? last : today)
  return from <= to ? { from, to } : null
}

function axis(key: GroupKey, f: Filters, observed: Map<string, { n: number; label: string | null }>, span: { from: string; to: string } | null): Axis[] {
  const field = GROUP_FIELDS[key]
  let keys: string[]
  if (field.kind === 'period') {
    keys = span ? periodsBetween(span.from, span.to, key as Grain) : []
    // Folded periods ("Earlier") come first, and stand for the periods they replace.
    const folded = observed.has(OTHER_KEY)
    if (folded) keys = keys.filter((k) => observed.has(k))
    for (const k of observed.keys()) if (!keys.includes(k) && k !== OTHER_KEY) keys.push(k)
    keys.sort()
    if (folded) keys.unshift(OTHER_KEY)
  } else {
    const domain = domainFor(key, f)
    const extra = [...observed.keys()].filter((k) => !domain.includes(k))
    const special = (k: string) => (k === NONE_KEY ? 1 : k === OTHER_KEY ? 2 : 0)
    keys = [...domain, ...extra]
    const count = (k: string) => observed.get(k)?.n ?? 0
    keys.sort((a, b) => {
      // "None" and "Other" always come last; places rank largest first; the rest keep the taxonomy's order.
      const s = special(a) - special(b)
      if (s) return s
      if (field.order === 'count') return count(b) - count(a) || valueLabel(key, a, observed.get(a)?.label).localeCompare(valueLabel(key, b, observed.get(b)?.label))
      const ia = domain.indexOf(a)
      const ib = domain.indexOf(b)
      return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib) || count(b) - count(a)
    })
  }
  return keys.map((k) => {
    const label = observed.get(k)?.label ?? null
    const range = field.kind === 'period' ? periodRange(k, key as Grain) : null
    return {
      key: k,
      label: valueLabel(key, k, label),
      short: shortLabel(key, k, label),
      total: observed.get(k)?.n ?? 0,
      filters: narrowFilters(key, k, f, label),
      // Cut short by the date filter, or still running today; not just where the records happen to start.
      partial: !!range && ((!!f.from && range.from < f.from) || (!!span && range.to > span.to)),
    }
  })
}

export function buildPivot(rows: readonly SummaryRow[], opts: { by: GroupKey; by2: GroupKey | null; filters: Filters; today: string }): Pivot {
  const { by, by2, filters, today } = opts
  const grand = rows.find((r) => r.g1 === 1 && r.g2 === 1)
  const rowTotals = new Map<string, { n: number; label: string | null }>()
  const colTotals = new Map<string, { n: number; label: string | null }>()
  const cells = new Map<string, number>()
  for (const r of rows) {
    if (r.g1 === 0 && r.g2 === 1 && r.k1 !== null) rowTotals.set(r.k1, { n: r.n, label: r.l1 })
    else if (r.g1 === 1 && r.g2 === 0 && r.k2 !== null) colTotals.set(r.k2, { n: r.n, label: r.l2 })
    else if (r.g1 === 0 && r.g2 === 0 && r.k1 !== null && r.k2 !== null) cells.set(cellKey(r.k1, r.k2), r.n)
  }
  const span = isPeriod(by) || (by2 && isPeriod(by2)) ? periodSpan(filters, grand?.first ?? null, grand?.last ?? null, today) : null
  const rowAxis = axis(by, filters, rowTotals, span)
  const colAxis = by2 ? axis(by2, filters, colTotals, span) : []
  return {
    by,
    by2,
    rows: rowAxis,
    cols: colAxis,
    cells: rowAxis.map((r) => (by2 ? colAxis.map((c) => cells.get(cellKey(r.key, c.key)) ?? 0) : [r.total])),
    total: grand?.n ?? 0,
    range: span,
  }
}

/**
 * Values a chart shows when it folds the rest into "Other": the largest `max`
 * (for dates, the latest, with the rest folded into "Earlier"), or null when
 * every value with records fits.
 */
export function keepForChart(key: GroupKey, values: readonly Axis[], max: number): string[] | null {
  const shown = values.filter((v) => v.total > 0 && v.key !== OTHER_KEY)
  if (shown.length <= max + 1) return null
  if (isPeriod(key)) return shown.slice(-max).map((v) => v.key)
  return [...shown].sort((a, b) => b.total - a.total).slice(0, max).map((v) => v.key)
}

/** On screen, places with no records are left out (the downloads keep every state); periods and the taxonomy keep their zeros. */
export function shownOnScreen(key: GroupKey, values: readonly Axis[]): Axis[] {
  return GROUP_FIELDS[key].order === 'count' ? values.filter((v) => v.total > 0) : [...values]
}

// ---------------------------------------------------------------------------
// Tables for downloads
// ---------------------------------------------------------------------------

/** The table as shown: one row per value of `by`, a column per value of `by2` (or "Records"), and totals. */
export function wideTable(p: Pivot): { header: string[]; rows: Cell[][] } {
  const first = GROUP_FIELDS[p.by].label
  if (!p.by2) {
    return {
      header: [first, 'Records'],
      rows: [...p.rows.map((r) => [r.label, r.total]), ['Total', p.total]],
    }
  }
  return {
    header: [`${first} \\ ${GROUP_FIELDS[p.by2].label}`, ...p.cols.map((c) => c.label), 'Total'],
    rows: [
      ...p.rows.map((r, i) => [r.label, ...p.cells[i]!, r.total]),
      ['Total', ...p.cols.map((c) => c.total), p.total],
    ],
  }
}

/** Codes for downloads: "" for none and "other", which have no code. */
const code = (k: string) => (k === NONE_KEY || k === OTHER_KEY ? '' : k)

/**
 * Tidy form for R, pandas and pivot tables: one row per combination (zeros
 * included), with each value's code and label. No total rows, which would be
 * counted twice when summed.
 */
export function tidyTable(p: Pivot): { header: string[]; rows: Cell[][] } {
  const a = GROUP_FIELDS[p.by]
  if (!p.by2) return { header: [a.key, `${a.key}_label`, 'records'], rows: p.rows.map((r) => [code(r.key), r.label, r.total]) }
  const b = GROUP_FIELDS[p.by2]
  const rows: Cell[][] = []
  p.rows.forEach((r, i) => p.cols.forEach((c, j) => rows.push([code(r.key), r.label, code(c.key), c.label, p.cells[i]![j]!])))
  return { header: [a.key, `${a.key}_label`, b.key, `${b.key}_label`, 'records'], rows }
}

// ---------------------------------------------------------------------------
// Charts
// ---------------------------------------------------------------------------

export type ChartKind = 'time' | 'bars' | 'map'

export const chartKind = (by: GroupKey): ChartKind => (isPeriod(by) ? 'time' : by === 'state' ? 'map' : 'bars')

/** Ordered fields (severity, verification, legal status, yes/no) keep their order in a chart; the rest rank largest first. */
const RANKED: readonly GroupKey[] = ['type', 'target', 'attr', 'bias', 'perp', 'src', 'state', 'city']

export type ChartSeries = { key: string; label: string; short: string; total: number; values: number[]; filters: Filters | null }

export type ChartModel = {
  kind: ChartKind
  by: GroupKey
  by2: GroupKey | null
  /** Periods, categories or states along the axis, with each one's total. */
  x: Axis[]
  /** One panel each when split; empty for one series. */
  series: ChartSeries[]
  total: number
}

/**
 * What a chart draws: the periods in order (zeros included), or the categories
 * with records (largest first for unordered fields), and a series per value
 * of the second field with records. The pivot should already be folded to at
 * most six series and "Other" (summary.ts, `keep2`).
 */
export function chartModel(p: Pivot): ChartModel {
  const kind = chartKind(p.by)
  let x = p.rows.map((r, i) => ({ r, i }))
  if (kind !== 'time') {
    x = x.filter(({ r }) => r.total > 0)
    if (RANKED.includes(p.by)) x.sort((a, b) => (a.r.key === OTHER_KEY ? 1 : 0) - (b.r.key === OTHER_KEY ? 1 : 0) || b.r.total - a.r.total)
  }
  let cols = p.cols.map((c, j) => ({ c, j })).filter(({ c }) => c.total > 0)
  if (p.by2 && !isPeriod(p.by2) && RANKED.includes(p.by2))
    cols = cols.sort((a, b) => (a.c.key === OTHER_KEY ? 1 : 0) - (b.c.key === OTHER_KEY ? 1 : 0) || b.c.total - a.c.total)
  return {
    kind,
    by: p.by,
    by2: p.by2,
    x: x.map(({ r }) => r),
    series: cols.map(({ c, j }) => ({ key: c.key, label: c.label, short: c.short, total: c.total, filters: c.filters, values: x.map(({ i }) => p.cells[i]![j]!) })),
    total: p.total,
  }
}

/** The chart's numbers, as drawn: a row per period or category, the total, and a column per series. */
export function chartTable(m: ChartModel): { header: string[]; rows: Cell[][] } {
  const head = [GROUP_FIELDS[m.by].label, 'All records', ...m.series.map((s) => s.label)]
  return { header: head, rows: m.x.map((x, i) => [x.label, x.total, ...m.series.map((s) => s.values[i]!)]) }
}
