/**
 * Counts for Explore's summary, chart and API: records matching the filters,
 * grouped by one field or by two, in one statement on the public view, with
 * the same WHERE clause as every other public number.
 *
 * Each record is expanded into the values it counts under (lateral joins):
 * every period its dates touch (clipped to the date filter), each value of a
 * list field, or its one value. GROUPING SETS return the cells, the row and
 * column totals and the grand total together, each a count of distinct
 * records, so a total counts a record once however many values it has.
 */
import 'server-only'
import { sql, type SQL } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { publicDb } from '@/db/public'
import { publicIncidents as pi } from '@/db/schema'
import type { Filters } from '@/lib/filters'
import { GROUP_FIELDS, NONE_KEY, OTHER_KEY, type Grain, type GroupKey } from '@/lib/grouping'
import { buildPivot, chartKind, chartModel, keepForChart, type ChartModel, type Pivot, type SummaryRow } from '@/lib/pivot'
import { whereClause } from './incidents'

/** A chart splits into at most this many series, plus "Other". */
export const MAX_SERIES = 6
/** A bar chart of cities shows this many, plus "All other cities". */
export const MAX_BARS = 15

const GRAINS: Record<Grain, { unit: string; step: string; format: string }> = {
  year: { unit: 'year', step: '1 year', format: 'YYYY' },
  quarter: { unit: 'quarter', step: '3 months', format: 'YYYY-"Q"Q' },
  month: { unit: 'month', step: '1 month', format: 'YYYY-MM' },
}

/** The one value of a single-valued field, as text. */
function valueOf(key: GroupKey): SQL {
  switch (key) {
    case 'state':
      return sql`${pi.stateCode}::text`
    case 'city':
      // One city per state, matched case-insensitively as Explore's city filter does.
      return sql`${pi.stateCode}::text || '|' || lower(${pi.city})`
    case 'target':
      return sql`${pi.targetType}`
    case 'sev':
      return sql`${pi.severity}::text`
    case 'damage':
      return sql`${pi.propertyDamage}`
    case 'v':
      return sql`${pi.verificationLevel}`
    case 'status':
      return sql`${pi.legalStatus}`
    case 'hc':
      return sql`${pi.hateCrimeCharged}`
    case 'finding':
      return sql`${pi.officialFinding}`
    case 'perp':
      return sql`${pi.perpetratorType}`
    default:
      throw new Error(`${key} is not a single-valued field`)
  }
}

/** The list a list field counts under. */
function listOf(key: GroupKey): SQL {
  switch (key) {
    case 'type':
      return sql`${pi.incidentTypes}`
    case 'attr':
      return sql`${pi.targetAttributes}`
    case 'bias':
      return sql`${pi.biasIndicators}`
    case 'src':
      return sql`${pi.sourceTypes}`
    default:
      throw new Error(`${key} is not a list field`)
  }
}

/**
 * A lateral subquery giving the values one record counts under, as `k` (and a
 * display label `l` for cities). With `keep`, every other value becomes
 * OTHER_KEY, which a chart draws as "Other".
 */
export function expansion(key: GroupKey, f: Filters, keep: readonly string[] | null = null): SQL {
  const fold = (k: SQL) => (keep ? sql`CASE WHEN ${k} = ANY(${sql.param([...keep])}::text[]) THEN ${k} ELSE ${OTHER_KEY} END` : k)
  const field = GROUP_FIELDS[key]
  if (field.kind === 'period') {
    const g = GRAINS[key as Grain]
    const start = sql`date_trunc(${g.unit}, greatest(${pi.dateStart}, ${f.from}::date)::timestamp)`
    const end = sql`date_trunc(${g.unit}, least(coalesce(${pi.dateEnd}, ${pi.dateStart}), ${f.to}::date)::timestamp)`
    return sql`(SELECT ${fold(sql`to_char(p, ${g.format})`)} AS k, NULL::text AS l FROM generate_series(${start}, ${end}, ${g.step}::interval) AS p)`
  }
  if (field.kind === 'multi') {
    const list = listOf(key)
    // A record with an empty list still counts once, under NONE_KEY.
    return sql`(SELECT ${fold(sql`coalesce(u, ${NONE_KEY})`)} AS k, NULL::text AS l FROM unnest(CASE WHEN cardinality(${list}) = 0 THEN ARRAY[NULL]::text[] ELSE ${list}::text[] END) AS u)`
  }
  const label = key === 'city' ? sql`${pi.city}` : sql`NULL::text`
  return sql`(SELECT ${fold(sql`coalesce(${valueOf(key)}, ${NONE_KEY})`)} AS k, ${label} AS l)`
}

export type SummaryQuery = {
  by: GroupKey
  by2: GroupKey | null
  /** Values of `by` (or `by2`) to keep; the rest are folded into OTHER_KEY. */
  keep1?: readonly string[] | null
  keep2?: readonly string[] | null
}

/** The statement: one row per cell, row total, column total and the grand total (marked by g1 and g2). */
export function summarySql(f: Filters, q: SummaryQuery): SQL {
  const a = expansion(q.by, f, q.keep1 ?? null)
  const b = q.by2 ? expansion(q.by2, f, q.keep2 ?? null) : null
  const sets = b ? sql`GROUPING SETS ((a.k, b.k), (a.k), (b.k), ())` : sql`GROUPING SETS ((a.k), ())`
  return sql`SELECT a.k AS k1, min(a.l) AS l1, ${b ? sql`b.k` : sql`NULL::text`} AS k2, ${b ? sql`min(b.l)` : sql`NULL::text`} AS l2,
count(DISTINCT ${pi.id})::int AS n, GROUPING(a.k)::int AS g1, ${b ? sql`GROUPING(b.k)::int` : sql`1`} AS g2,
to_char(min(${pi.dateStart}), 'YYYY-MM-DD') AS first, to_char(max(coalesce(${pi.dateEnd}, ${pi.dateStart})), 'YYYY-MM-DD') AS last
FROM ${pi} CROSS JOIN LATERAL ${a} AS a${b ? sql` CROSS JOIN LATERAL ${b} AS b` : sql``}
WHERE ${whereClause(f)}
GROUP BY ${sets}`
}

const text = (v: unknown) => (v === null || v === undefined ? null : String(v))

/** The summary table for a view. */
export async function summaryPivot(f: Filters, by: GroupKey, by2: GroupKey | null, today: string): Promise<Pivot> {
  return buildPivot(await summarize(f, { by, by2 }), { by, by2, filters: f, today })
}

/**
 * What a chart draws. When a split has more than seven series, or a bar chart
 * of cities more than sixteen bars, the counts are taken again with the rest
 * folded into "Other", so a record in two folded values still counts once.
 */
export async function chartData(f: Filters, by: GroupKey, by2: GroupKey | null, today: string): Promise<{ pivot: Pivot; model: ChartModel }> {
  let pivot = await summaryPivot(f, by, by2, today)
  const keep1 = chartKind(by) === 'bars' ? keepForChart(by, pivot.rows, MAX_BARS) : null
  const keep2 = by2 ? keepForChart(by2, pivot.cols, MAX_SERIES) : null
  if (keep1 || keep2) pivot = buildPivot(await summarize(f, { by, by2, keep1, keep2 }), { by, by2, filters: f, today })
  return { pivot, model: chartModel(pivot) }
}

export async function summarize(f: Filters, q: SummaryQuery, db: NodePgDatabase = publicDb()): Promise<SummaryRow[]> {
  const res = await db.execute(summarySql(f, q))
  return res.rows.map((r) => ({
    k1: text(r.k1),
    l1: text(r.l1),
    k2: text(r.k2),
    l2: text(r.l2),
    n: Number(r.n),
    g1: Number(r.g1),
    g2: Number(r.g2),
    first: text(r.first),
    last: text(r.last),
  }))
}
