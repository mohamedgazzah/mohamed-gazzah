import Link from 'next/link'
import { recordsHref } from '@/lib/explore-links'
import type { ViewState } from '@/lib/filters'
import { formatNumber, plural } from '@/lib/format'
import type { Axis } from '@/lib/pivot'

/** The tallest column's height, as drawn: 15 records to 225px. */
const PLOT = 225
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec']
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export type TypeRow = { key: string; label: string; value: number; href: string }

/** "Jan" (and "J" on phones) for a month, "2026" for a year. */
function axisLabel(key: string, grain: 'month' | 'year') {
  if (grain === 'year') return { long: key.slice(0, 4), short: key.slice(2, 4), name: key.slice(0, 4) }
  const m = Number(key.slice(5, 7)) - 1
  return { long: MONTHS[m]!, short: MONTHS[m]!.slice(0, 1), name: `${MONTH_NAMES[m]} ${key.slice(0, 4)}` }
}

/**
 * Trends: records per month (or per year, over a long range) as columns, the
 * latest period lighter while it is still running, and the most common
 * incident types as bars. Every column and bar opens its records; the
 * numbers are printed on them.
 */
export function TrendsView({
  title,
  grain,
  periods,
  types,
  period,
  view,
}: {
  title: string
  grain: 'month' | 'year'
  periods: Axis[]
  types: TypeRow[]
  /** The dates both panels count: "In 2026", "Jan 1 – June 30, 2026". */
  period: string
  view: ViewState
}) {
  const max = Math.max(1, ...periods.map((p) => p.total))
  const typeMax = Math.max(1, ...types.map((t) => t.value))
  const partial = periods.filter((p) => p.partial)
  return (
    <section aria-label="Trends" className="trends">
      <div className="col trend-main">
        <h3 className="t-panel">{title}</h3>
        {periods.length ? (
          <ol className="bars" aria-label={title}>
            {periods.map((p) => {
              const label = axisLabel(p.key, grain)
              const href = p.filters ? recordsHref(p.filters, view) : null
              const name = `${label.name}${p.partial ? ', so far' : ''}: ${plural(p.total, 'record')}`
              const bar = { className: p.partial ? 'bar bar-partial' : 'bar', style: { height: `${Math.round((p.total / max) * PLOT)}px` } }
              // The column's number and month are drawn outside the link, which carries the full name
              // ("January 2026: 3 records"); the link still covers the whole column (.bar-link::after).
              return (
                <li key={p.key} className="bar-col">
                  <span className="tabular" aria-hidden="true">
                    {formatNumber(p.total)}
                  </span>
                  {href ? (
                    <Link href={href} className="bar-link" aria-label={name} scroll={false} prefetch={false}>
                      <span {...bar} />
                    </Link>
                  ) : (
                    <span {...bar} role="img" aria-label={name} />
                  )}
                  <span aria-hidden="true">
                    <span className="bar-long">{label.long}</span>
                    <span className="bar-short">{label.short}</span>
                  </span>
                </li>
              )
            })}
          </ol>
        ) : (
          <p className="t-body">No records in these dates.</p>
        )}
        {partial.length ? (
          <p className="t-small">
            {partial.map((p) => axisLabel(p.key, grain).name).join(' and ')} {partial.length === 1 ? 'is' : 'are'} counted only in part (lighter), up to
            the dates chosen or today. A record whose dates span two {grain === 'month' ? 'months' : 'years'} counts in both.
          </p>
        ) : (
          <p className="t-small">A record whose dates span two {grain === 'month' ? 'months' : 'years'} counts in both.</p>
        )}
      </div>
      <div className="col trend-side">
        <h3 className="t-panel">Most common types</h3>
        {types.length ? (
          <ul className="hbars" aria-label="Most common types">
            {types.map((t) => (
              <li key={t.key}>
                <Link href={t.href} className="hbar-row" scroll={false} prefetch={false} aria-label={`${t.label}: ${plural(t.value, 'record')}`}>
                  <span className="hbar-label">{t.label}</span>
                  {/* A space, so the name and number read as two words and the label ("Vandalism: 2 records") contains them. */}{' '}
                  <span className="hbar-track" aria-hidden="true">
                    <span className="hbar" style={{ width: `${(t.value / typeMax) * 78}%` }} />
                    <span className="hbar-value tabular">{formatNumber(t.value)}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="t-body">No records for these filters.</p>
        )}
        <p className="t-small">{period}. A record can have more than one type.</p>
      </div>
    </section>
  )
}
