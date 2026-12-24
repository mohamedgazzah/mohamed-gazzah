import type { Metadata } from 'next'
import Link from 'next/link'
import { legalLabel } from '@/components/Badges'
import { verificationWords } from '@/components/RecordList'
import { Logo } from '@/components/Logo'
import { PrintButton } from '@/components/PrintButton'
import { DiamondMap, DiamondScale } from '@/components/charts/DiamondMap'
import { StateMap } from '@/components/charts/StateMap'
import { INCIDENT_TYPES, INCIDENT_TYPE_META, type IncidentType } from '@/db/enums'
import { autoPublishedLabel } from '@/lib/auto-publish'
import { chips, describeDates, explorePath, parseFilters, parseViewState, serializeFilters } from '@/lib/filters'
import { formatDate, formatDateRange, formatNumber, formatPlace, plural, todayIso } from '@/lib/format'
import { SITE, absoluteUrl } from '@/lib/site'
import { incidentPath } from '@/lib/slug'
import { stateByCode } from '@/lib/states'
import { stateShape } from '@/server/public/geo'
import { searchIncidents } from '@/server/public/incidents'
import { countsByCity, countsByState, countsByType } from '@/server/public/stats'

export const metadata: Metadata = {
  title: 'Printable report',
  robots: { index: false, follow: false },
}

/** Rows a printed report lists before pointing to the CSV. */
const MAX_ROWS = 2000
/** More places than this, and the map takes the full width with the places in two columns under it. */
const SIDE_BY_SIDE_PLACES = 12

/** What the headline calls a record of each type: "1 verified threat", "No verified homicides". */
const TYPE_NOUNS: Record<IncidentType, string> = {
  HOM: 'homicide',
  ASLT: 'physical assault',
  THRT: 'threat',
  HARS: 'harassment incident',
  VAND: 'vandalism incident',
  ARSN: 'arson or explosive incident',
  DESC: 'desecration',
  MASS: 'mass-casualty attack',
  PLOT: 'disrupted plot',
  OFCL: 'official misconduct incident',
  SCHL: 'school or campus bullying incident',
  EMPL: 'workplace incident',
}

/** "a", "a or b", "a, b or c" (and the same with "and"). */
function list(words: string[], joiner: 'or' | 'and'): string {
  return words.length <= 2 ? words.join(` ${joiner} `) : `${words.slice(0, -1).join(', ')} ${joiner} ${words.at(-1)}`
}

/** A date that wraps, if it must, only before its year: "Sept 14," then "2026". */
function DateText({ text }: { text: string }) {
  const cut = text.lastIndexOf(', ')
  if (cut < 0) return <span className="whitespace-nowrap">{text}</span>
  return (
    <>
      <span className="whitespace-nowrap">{text.slice(0, cut + 1)}</span> <span className="whitespace-nowrap">{text.slice(cut + 2)}</span>
    </>
  )
}

/**
 * The current Explore filters as a report to print or save as PDF: the map,
 * the totals, and every matching record rather than one page of them.
 */
export default async function PrintPage(props: PageProps<'/incidents/print'>) {
  const sp = await props.searchParams
  const filters = parseFilters(sp)
  const vs = parseViewState(sp)
  const today = todayIso()
  const qs = serializeFilters(filters)
  const focusCode = filters.state.length === 1 && stateShape(filters.state[0]!) ? filters.state[0]! : null

  const [result, byState, byType, focusData] = await Promise.all([
    searchIncidents(filters, { sort: vs.sort, page: 1, pageSize: MAX_ROWS }),
    countsByState(filters),
    countsByType(filters),
    focusCode ? countsByCity({ ...filters, city: null }) : null,
  ])
  const includesV1 = filters.v.includes('V1')
  const focusName = focusCode ? (stateByCode(focusCode)?.name ?? focusCode) : null
  const active = chips(filters)
  const states = Object.entries(byState).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const types = INCIDENT_TYPES.filter((t) => byType[t] > 0).sort((a, b) => byType[b] - byType[a])
  const exploreUrl = absoluteUrl(explorePath(filters, vs))
  const places = focusName
    ? (focusData?.cities ?? []).map((c) => ({ key: c.city, name: c.city, n: c.count }))
    : states.map(([code, n]) => ({ key: code, name: stateByCode(code)?.name ?? code, n }))
  const wide = places.length > SIDE_BY_SIDE_PLACES
  const half = Math.ceil(places.length / 2)
  const placeTables = wide ? [places.slice(0, half), places.slice(half)] : [places]

  // The headline says what was counted, so read or copied on its own it never overstates the record:
  // "1 verified threat matching “mosque” in 1 state, all dates".
  const one = result.total === 1
  const things = filters.type.length ? list(filters.type.map((t) => `${TYPE_NOUNS[t]}${one ? '' : 's'}`), 'or') : one ? 'incident' : 'incidents'
  const counted = `${result.total ? formatNumber(result.total) : 'No'} ${includesV1 ? '' : 'verified '}${things}`
  const where = focusName
    ? `${filters.city ? `${filters.city}, ` : ''}${focusName}`
    : result.total
      ? plural(states.length, 'state')
      : filters.state.length > 3
        ? `${filters.state.length} chosen states`
        : filters.state.length
          ? list(filters.state.map((s) => stateByCode(s)?.name ?? s), 'or')
          : null
  // Filters the sentence cannot name in a word: it says the count is narrowed by them, and the list below gives their values.
  const others = Object.entries({
    target: filters.target.length,
    severity: filters.severity.length,
    'verification level': filters.v.length < (includesV1 ? 3 : 2),
    'legal status': filters.status.length,
    perpetrator: filters.perp.length,
    'source type': filters.source.length,
    'hate-crime charge': filters.hc.length,
    'official bias finding': filters.finding.length,
  })
    .filter(([, on]) => on)
    .map(([word]) => word)
  const title = [
    counted,
    filters.q ? ` matching “${filters.q}”` : '',
    where ? ` in ${where}` : '',
    `, ${describeDates(filters, today)}`,
    others.length ? `, filtered by ${list(others, 'and')}` : '',
  ].join('')

  return (
    <main className="wrap page print-report">
      <div className="no-print print-toolbar">
        <PrintButton className="pill pill-primary" />
        <Link href={explorePath(filters, vs)} className="link link-sm">
          Back to Incidents & data
        </Link>
        <p className="t-small">The printout lists every matching record. Use “Save as PDF” in the print dialog for a file.</p>
      </div>

      {/* On screen the report is shown as the sheet it prints on, in the light theme. */}
      <div className="paper print-sheet">
      <header className="print-head">
        <p className="print-brand">
          {/* The logo is drawn, so it prints even without background graphics. */}
          <Logo className="logo logo-print" title={SITE.name} />
          <span className="t-small">{SITE.fullName} · Report</span>
        </p>
        <h1 className="t-block">{title}</h1>
        <p className="t-small">
          Printed {formatDate(today)} from {exploreUrl}
        </p>
        <p className="t-note">
          Filters: {active.length ? active.map((c) => c.label).join(' · ') : 'none (all published records, verification levels V1, V2 and V3)'}
        </p>
      </header>

      {result.total === 0 ? (
        <p className="t-lead">No published records match these filters as of {formatDate(today)}.</p>
      ) : (
      <>
      <div className={`print-summary mt-6 ${wide ? 'print-summary-wide' : ''}`}>
      <section aria-labelledby="print-map" className="break-inside-avoid">
        <h2 id="print-map" className="t-panel print-h2">
          {focusName ? `${focusName}, by city` : 'By state'}
        </h2>
        {focusCode ? (
        <StateMap
          counts={byState}
          stateHref={(code) => explorePath({ ...filters, state: [code], city: null }, vs)}
          focus={
            focusCode
              ? {
                  code: focusCode,
                  name: focusName!,
                  cities: focusData?.cities ?? [],
                  cityHref: (city) => explorePath({ ...filters, city }, vs),
                  selectedCity: filters.city,
                }
              : null
          }
          noun={includesV1 ? 'incident' : 'record'}
        />
        ) : (
          <>
            <DiamondMap counts={byState} label="Map of records by state" />
            <div className="legend">
              <DiamondScale />
            </div>
          </>
        )}
      </section>

      <div className="print-totals">
        {/* A long list of places may run on to the next page (a row never splits); the map and the types stay whole. */}
        <section aria-labelledby="print-states">
          <h2 id="print-states" className="t-panel print-h2">
            {focusName ? 'Records by city' : 'Records by state'}
          </h2>
          {/* Many places: two tables side by side, each with its column names. */}
          <div className={wide ? 'print-places-columns' : undefined}>
            {placeTables.map((rows, i) => (
              <table key={i} className="data-table print-table">
                <thead>
                  <tr>
                    <th scope="col">{focusName ? 'City' : 'State'}</th>
                    <th scope="col" className="num">
                      Records
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.key}>
                      <td>{p.name}</td>
                      <td className="num">{formatNumber(p.n)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
          </div>
        </section>
        <section aria-labelledby="print-types" className="break-inside-avoid">
          <h2 id="print-types" className="t-panel print-h2">
            Records by incident type
          </h2>
          <table className="data-table print-table">
            <thead>
              <tr>
                <th scope="col">Type</th>
                <th scope="col" className="num">
                  Records
                </th>
              </tr>
            </thead>
            <tbody>
              {types.map((t) => (
                <tr key={t}>
                  <td>{INCIDENT_TYPE_META[t].label}</td>
                  <td className="num">{formatNumber(byType[t])}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="t-small">A record can have more than one type, so these can add up to more than the total.</p>
        </section>
      </div>
      </div>

      <section aria-labelledby="print-records" className="print-records">
        <h2 id="print-records" className="t-panel print-h2">
          The records
        </h2>
        <div className="table-scroll">
        <table className="data-table print-table">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Place</th>
              <th scope="col">Incident</th>
              <th scope="col">Verification</th>
              <th scope="col">Legal status</th>
              <th scope="col" className="num">
                Sources
              </th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r) => (
              <tr key={r.id} data-record-id={r.id}>
                {/* One line on paper and on a sheet as wide as paper; a narrower sheet lets them wrap, so every column still fits. */}
                <td className="min-[54rem]:whitespace-nowrap print:whitespace-nowrap">
                  <DateText text={formatDateRange(r.dateStart, r.dateEnd, r.datePrecision)} />
                </td>
                <td className="min-[54rem]:whitespace-nowrap print:whitespace-nowrap">{formatPlace(r.city, r.stateCode)}</td>
                <td>
                  <Link href={incidentPath(r.id, r.slug)} className="text-text">
                    {r.title}
                  </Link>
                  <span className="block t-small">
                    {r.id} · {r.incidentTypes.map((t) => INCIDENT_TYPE_META[t].label).join(', ')}
                  </span>
                </td>
                <td>
                  {verificationWords(r.verificationLevel, r.sourceTypes)}
                  {r.autoPublished ? <span className="block text-muted">{autoPublishedLabel(r.sourceTypes)}</span> : null}
                </td>
                <td>{legalLabel(r.legalStatus, r.hateCrimeCharged)}</td>
                <td className="num">{formatNumber(r.sourceCount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        {result.total > MAX_ROWS ? (
          <p className="mt-3">
            The first {formatNumber(MAX_ROWS)} of {formatNumber(result.total)} records are listed. The{' '}
            <a href={qs ? `/incidents/download?${qs}` : '/incidents/download'}>CSV download</a> has all of them.
          </p>
        ) : null}
      </section>
      </>
      )}

      <p className="t-small print-source">
        Source: {SITE.fullName}, {absoluteUrl('/')}. Data licensed {SITE.dataLicense.name}. Allegations are not convictions; each record shows its
        legal status. Records and counts change as cases develop.
      </p>
      </div>
    </main>
  )
}
