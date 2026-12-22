import Link from 'next/link'
import { formatNumber, plural } from '@/lib/format'
import type { Grain } from '@/lib/grouping'
import { ChartTips } from './ChartTips'

/** Up to four round ticks from zero that cover the maximum. */
export function columnTicks(max: number): number[] {
  if (max <= 0) return [0, 1]
  const raw = max / 3
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag)
  const ticks = [0]
  while (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + step)
  return ticks
}

export type PeriodBar = {
  key: string
  /** Full name, for the tooltip: "March 2026", "Q1 2026". */
  label: string
  count: number
  /** Explore for this period, opened by a click (keyboards use the table that goes with the chart). */
  href: string | null
  /** The date range starts or ends inside it, or it is still running. */
  partial: boolean
}

const MONTH_LETTERS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D']
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec']

/**
 * The label under each column, thinned so they never crowd: every period
 * when there are few, otherwise one per year (January, or the first quarter).
 */
function axisLabels(bars: readonly PeriodBar[], grain: Grain): { top: string; year: string | null }[] {
  const n = bars.length
  if (grain === 'year') {
    const every = Math.max(1, Math.ceil(n / 12))
    return bars.map((b, i) => ({ top: i % every === 0 || i === n - 1 ? b.key.slice(0, 4) : '', year: null }))
  }
  const startsYear = (b: PeriodBar) => (grain === 'month' ? b.key.endsWith('-01') : b.key.endsWith('Q1'))
  if (n <= (grain === 'month' ? 18 : 12)) {
    return bars.map((b, i) => ({
      top: grain === 'month' ? MONTH_SHORT[Number(b.key.slice(5, 7)) - 1]! : b.key.slice(5),
      year: startsYear(b) || i === 0 ? b.key.slice(0, 4) : null,
    }))
  }
  // Many periods: the year under its first period, and under the first column unless a year starts soon after.
  const firstYearAt = bars.findIndex(startsYear)
  const room = grain === 'month' ? 6 : 2
  return bars.map((b, i) => ({
    top: '',
    year: startsYear(b) || (i === 0 && (firstYearAt < 0 || firstYearAt > room)) ? b.key.slice(0, 4) : null,
  }))
}

/**
 * Records per month, quarter or year as columns on a zero baseline with round
 * ticks, in the style of the home page's monthly chart (MonthColumns): the
 * tallest and the latest columns carry their value, a period cut short is
 * drawn lighter with an outline, and hovering a column names it. The columns
 * are a picture for pointers; the table under the chart has every number.
 */
export function PeriodColumns({
  bars,
  grain,
  noun = 'record',
  scaleMax,
  compact = false,
  labelLatest = true,
}: {
  bars: PeriodBar[]
  grain: Grain
  noun?: string
  /** The top of the scale when several charts share one. */
  scaleMax?: number
  /** A small multiple: a shorter plot, and month letters instead of names. */
  compact?: boolean
  labelLatest?: boolean
}) {
  const max = Math.max(0, scaleMax ?? 0, ...bars.map((b) => b.count))
  const ticks = columnTicks(max)
  const top = ticks[ticks.length - 1]!
  const peak = Math.max(0, ...bars.map((b) => b.count))
  const labels = axisLabels(bars, grain)
  return (
    <ChartTips>
      <div className={compact ? 'cols cols-compact' : 'cols'} style={{ ['--cols' as string]: bars.length }} aria-hidden="true">
        <div className="cols-plot">
          {(compact ? [0, top] : ticks).map((t) => (
            <span key={t} className="cols-grid" style={{ insetBlockEnd: `${(t / top) * 100}%` }}>
              <span className="tabular">{formatNumber(t)}</span>
            </span>
          ))}
        </div>
        <ol className="cols-bars">
          {bars.map((b, i) => {
            const bar = (
              <span className={b.partial ? 'col-bar col-bar-partial' : 'col-bar'} style={{ blockSize: `${(b.count / top) * 100}%` }}>
                {b.count > 0 && (b.count === peak || (labelLatest && i === bars.length - 1)) ? <span className="col-value tabular">{formatNumber(b.count)}</span> : null}
              </span>
            )
            const tip = { 'data-tip': `${b.label}${b.partial ? ' (part of the period)' : ''}`, 'data-tip-value': plural(b.count, noun) }
            const { top: text, year } = labels[i]!
            const short = compact && grain === 'month' && text ? MONTH_LETTERS[Number(b.key.slice(5, 7)) - 1] : text
            return (
              <li key={b.key}>
                {b.href ? (
                  <Link href={b.href} prefetch={false} tabIndex={-1} className="col-link" {...tip}>
                    {bar}
                  </Link>
                ) : (
                  <span className="col-link" {...tip}>
                    {bar}
                  </span>
                )}
                <span className="col-axis">
                  {short}
                  {b.partial && short ? '*' : ''}
                  {year ? <span className="block text-muted">{year}</span> : null}
                </span>
              </li>
            )
          })}
        </ol>
      </div>
    </ChartTips>
  )
}
