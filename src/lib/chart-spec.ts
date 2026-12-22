/**
 * The words around a chart (its title, notes and source line) and the
 * figure the downloads draw (src/lib/chart-svg.ts), from a chart model.
 */
import type { ChartSpec } from './chart-svg'
import { formatDate } from './format'
import { countingNotes, GROUP_FIELDS, OTHER_KEY } from './grouping'
import type { ChartModel, Pivot } from './pivot'
import { SITE } from './site'

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1)

/** "Verified incidents per year", "Incidents by target, split by verification level". */
export function chartTitle(m: Pick<ChartModel, 'kind' | 'by' | 'by2'>, noun: string): string {
  const by = GROUP_FIELDS[m.by]
  const base = m.kind === 'time' ? `${cap(noun)}s per ${by.noun}` : `${cap(noun)}s by ${by.noun}`
  return m.by2 ? `${base}, split by ${GROUP_FIELDS[m.by2].noun}` : base
}

/** Notes that explain what the chart counts: periods, lists, folded values and partial periods. */
export function chartNotes(m: ChartModel, range: Pivot['range']): string[] {
  const notes = countingNotes(m.by, m.by2)
  if (m.x.some((x) => x.partial) && range) notes.push(`* Part of the period only: the dates run from ${formatDate(range.from)} to ${formatDate(range.to)}.`)
  if (m.series.some((s) => s.key === OTHER_KEY) || m.x.some((x) => x.key === OTHER_KEY))
    notes.push(
      m.by2 && GROUP_FIELDS[m.by2].kind === 'period'
        ? '“Earlier” combines the earlier periods.'
        : '“Other” combines the remaining values; a record under several of them counts once.',
    )
  if (m.series.length) notes.push('Each panel after “All records” is one value of the split, all on one scale.')
  return notes
}

/** "Source: The Record: … https://…/incidents?… Accessed Dec. 22, 2026. Data: CC BY 4.0." */
export function sourceLine(url: string, today: string): string {
  return `Source: ${SITE.fullName}, ${url}. Accessed ${formatDate(today)}. Data: ${SITE.dataLicense.name}.`
}

export function chartSpec(
  m: ChartModel,
  ctx: { noun: string; subtitle: string; url: string; today: string; range: Pivot['range']; unmapped?: ReadonlySet<string> },
): ChartSpec {
  const offMap = m.kind === 'map' && ctx.unmapped ? m.x.filter((x) => ctx.unmapped!.has(x.key) && x.total > 0).map((x) => `${x.label} (${x.total})`) : []
  return {
    kind: m.kind,
    title: chartTitle(m, ctx.noun),
    subtitle: ctx.subtitle,
    source: sourceLine(ctx.url, ctx.today),
    notes: chartNotes(m, ctx.range),
    noun: 'record',
    grain: GROUP_FIELDS[m.by].kind === 'period' ? (m.by as ChartSpec['grain']) : null,
    x: m.x.map((x) => ({ key: x.key, label: x.label, short: x.short, partial: x.partial })),
    totals: m.x.map((x) => x.total),
    total: m.total,
    series: m.series.map((s) => ({ label: s.short, total: s.total, values: s.values })),
    ...(offMap.length ? { offMap } : {}),
  }
}
