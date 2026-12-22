import Link from 'next/link'
import { DiamondMap, DiamondScale, OFF_DIAMOND_MAP } from '@/components/charts/DiamondMap'
import { describeClasses, diamondClasses } from '@/lib/diamonds'
import { StateMap } from '@/components/charts/StateMap'
import { explorePath, type Filters, type ViewState } from '@/lib/filters'
import { formatNumber, plural } from '@/lib/format'
import { stateByCode } from '@/lib/states'
import type { CityCount } from '@/server/public/stats'

type Row = { key: string; label: string; value: number; href: string }

/** The places with the most records, a ruled list with the count at the end of each line. */
function CountList({ rows, label, current }: { rows: Row[]; label: string; current?: string | null }) {
  return (
    <ul className="count-list" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <Link href={r.href} scroll={false} prefetch={false} aria-current={current === r.key ? 'true' : undefined}>
            {r.label}
          </Link>
          <span className="tabular">{formatNumber(r.value)}</span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Explore's map: the states drawn in diamonds, shaded by their records, and
 * the states with the most beside it. Zoomed into one state (a state filter),
 * the state's map shows its cities as circles and the list names its cities.
 */
export function MapView({
  filters,
  view,
  byState,
  mapCounts,
  focus,
}: {
  filters: Filters
  view: ViewState
  byState: Record<string, number>
  /** Counts the map is drawn from (zoomed in: every state's own, the chosen one with the page's). */
  mapCounts: Record<string, number>
  focus: { code: string; name: string; drawn: boolean; cities: CityCount[]; stateOnly: number; sizeMax: number } | null
}) {
  const base = { ...view, page: 1 }
  const stateHref = (code: string) => explorePath({ ...filters, state: [code], city: null }, base)
  const ranked: Row[] = Object.entries(byState)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([code, n]) => ({ key: code, label: stateByCode(code)?.name ?? code, value: n, href: stateHref(code) }))
  const cityRows: Row[] = (focus?.cities ?? []).map((c) => ({ key: c.city, label: c.city, value: c.count, href: explorePath({ ...filters, city: c.city }, base) }))
  const rows = focus ? cityRows : ranked
  const top = [...rows.slice(0, 10), ...rows.slice(10).filter((r) => r.key === filters.city)]
  const listLabel = focus ? `Records by city in ${focus.name}` : 'Records by state'
  const offMap = OFF_DIAMOND_MAP.filter((s) => (byState[s.code] ?? 0) > 0)
  const classes = diamondClasses(Math.max(0, ...Object.values(mapCounts)))

  return (
    <section id="map" aria-label={focus ? `${focus.name}, by city` : 'Records by state'} className="map-view">
      <div className="col map-main">
        {focus ? (
          focus.drawn ? (
            <StateMap
              counts={mapCounts}
              stateHref={stateHref}
              noun="record"
              focus={{
                code: focus.code,
                name: focus.name,
                cities: focus.cities,
                cityHref: (city) => explorePath({ ...filters, city }, base),
                selectedCity: filters.city,
                stateOnly: focus.stateOnly,
                sizeMax: focus.sizeMax,
              }}
            />
          ) : (
            <p className="t-body">{focus.name} is not drawn on this map. Its records are in the list.</p>
          )
        ) : (
          <>
            <DiamondMap counts={mapCounts} label="Map of records by state" stateHref={stateHref} />
            <div className="legend">
              <DiamondScale />
            </div>
            <p className="sr-only">{describeClasses(classes)} The list beside the map gives every state with records.</p>
          </>
        )}
      </div>
      <div className="col map-side">
        <h3 className="t-panel">{focus ? `Most records in ${focus.name}` : 'Most records'}</h3>
        {top.length ? <CountList rows={top} label={listLabel} current={filters.city} /> : <p className="t-body">None for these filters.</p>}
        <p className="t-small">
          {focus
            ? focus.stateOnly
              ? `${plural(focus.stateOnly, 'record')} with no city, not on the map.`
              : 'Select a city to see its records.'
            : 'Select a state to see its cities and records.'}
        </p>
        {offMap.length && !focus ? (
          <p className="t-small">
            Not on the map:{' '}
            {offMap.map((s, i) => (
              <span key={s.code}>
                {i ? ', ' : ''}
                <Link href={stateHref(s.code)}>
                  {s.name} ({formatNumber(byState[s.code]!)})
                </Link>
              </span>
            ))}
          </p>
        ) : null}
        {rows.length > 10 ? (
          <details className="table-toggle">
            <summary className="link link-sm">
              All {formatNumber(rows.length)} {focus ? `cities in ${focus.name}` : 'states'} as a table
            </summary>
            <div className="table-scroll" role="region" aria-label={listLabel} tabIndex={0}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">{focus ? 'City' : 'State'}</th>
                    <th scope="col" className="num">
                      Records
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.key}>
                      <td>
                        <Link href={r.href} aria-current={filters.city === r.key ? 'true' : undefined}>
                          {r.label}
                        </Link>
                      </td>
                      <td className="num">{formatNumber(r.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        ) : null}
        {focus ? (
          <p className="map-back">
            <Link href={explorePath({ ...filters, state: [], city: null }, base)} className="link link-sm" scroll={false}>
              All states
            </Link>
            {filters.city ? (
              <Link href={explorePath({ ...filters, city: null }, base)} className="link link-sm" scroll={false}>
                All of {focus.name}
              </Link>
            ) : null}
          </p>
        ) : null}
      </div>
    </section>
  )
}
