import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import type { ReactNode } from 'react'
import { Pagination } from '@/components/Pagination'
import { BarList, type BarRow } from '@/components/charts/BarList'
import { DiamondMap, DiamondScale } from '@/components/charts/DiamondMap'
import { PeriodColumns } from '@/components/charts/PeriodColumns'
import { AutoSubmitForm } from '@/components/explore/AutoSubmitForm'
import { ChartDownloads } from '@/components/explore/ChartDownloads'
import { CountTable } from '@/components/explore/CountTable'
import { DatasetSwitch } from '@/components/explore/DatasetSwitch'
import { DismissMenus } from '@/components/explore/DismissMenus'
import { AGENCY_FILES, AGENCY_FILE_CHECKS, AGENCY_FILES_READ_ON } from '@/lib/agency-hate-crime-files'
import type { ChartSpec } from '@/lib/chart-svg'
import { FBI_YEARS } from '@/lib/fbi-hate-crime'
import {
  FBI_BIAS,
  FBI_PAGE_SIZE,
  FEDERAL,
  FEDERAL_LABEL,
  fbiFiltersInWords,
  fbiPath,
  filterFbi,
  parseFbi,
  serializeFbi,
  sortFbi,
  stateCounts,
  stateLabel,
  tally,
  yearCounts,
  type FbiBias,
  type FbiFilters,
  type FbiRow,
} from '@/lib/fbi-rows'
import { formatDate, formatNumber, plural, todayIso } from '@/lib/format'
import { absoluteUrl } from '@/lib/site'
import { US_STATES } from '@/lib/states'
import { FBI_CHOICES, FBI_FILE, FBI_ROWS } from '@/server/public/fbi'
import { STATE_SHAPES, UNMAPPED_STATES } from '@/server/public/geo'

export const metadata: Metadata = {
  title: 'FBI hate crime reports',
  description: `The FBI’s incident-level reports of anti-Muslim hate crime, ${FBI_FILE.firstYear}–${FBI_FILE.lastYear}, as law enforcement agencies reported them: counts by year and state, offenses and places, every incident, and free downloads. A separate data set, never counted in this record’s figures.`,
  alternates: { canonical: '/incidents/fbi' },
}

const C = FBI_CHOICES
const SPRITE = STATE_SHAPES[0]!.href.split('#')[0]!

/** The query as it came, empty values kept, to compare with the canonical one. */
function incoming(raw: Record<string, string | string[] | undefined>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(raw)) for (const x of Array.isArray(v) ? v : [v]) if (x !== undefined) q.append(k, x)
  return q.toString()
}

/** The FBI's terms join words with slashes ("Highway/Road/Alley/Street/Sidewalk"): let them wrap after each one. */
const wrap = (s: string) => s.replaceAll('/', '/\u200b')

const download = (format: string, query: string) => `/incidents/fbi/download/${format}${query ? `?${query}` : ''}`

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="menu-group">
      <p className="menu-group-title">{title}</p>
      {children}
    </div>
  )
}

function File({ href, label, name }: { href: string; label: string; name?: string }) {
  return (
    <a href={href} className="menu-item" download aria-label={name}>
      {label}
    </a>
  )
}

/** One select of the filter row; an empty value means every one. */
function Choice({
  id,
  name,
  label,
  value,
  all,
  options,
  narrow = false,
}: {
  id: string
  name: string
  label: string
  value: string
  all: string | null
  options: { value: string; label: string }[]
  /** The two year selects: narrower, so all seven fit one row on a wide screen. */
  narrow?: boolean
}) {
  return (
    <label htmlFor={id} className={narrow ? 'col f-line f-select f-year' : 'col f-line f-select'}>
      {label}
      <select id={id} name={name} defaultValue={value} className="line-input">
        {all !== null ? <option value="">{all}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

const years = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i))

function FbiFilterForm({ filters, sort }: { filters: FbiFilters; sort: 'newest' | 'oldest' }) {
  const states = [...C.states].sort((a, b) => stateLabel(a).localeCompare(stateLabel(b)))
  return (
    <AutoSubmitForm className="filters" label="Filter the FBI’s reports" role="search" action="/incidents/fbi">
      <Choice
        id="fbi-from"
        name="from"
        label="From"
        value={String(filters.from)}
        all={null}
        narrow
        options={years(C.firstYear, C.lastYear).map((y) => ({ value: y, label: y }))}
      />
      <Choice
        id="fbi-to"
        name="to"
        label="To"
        value={String(filters.to)}
        all={null}
        narrow
        options={years(C.firstYear, C.lastYear).map((y) => ({ value: y, label: y }))}
      />
      <Choice
        id="fbi-state"
        name="state"
        label="Where"
        value={filters.state ?? ''}
        all="All states"
        options={[...states.map((s) => ({ value: s, label: stateLabel(s) })), { value: FEDERAL, label: FEDERAL_LABEL }]}
      />
      <Choice
        id="fbi-offense"
        name="offense"
        label="Offense"
        value={filters.offense ?? ''}
        all="All offenses"
        options={C.offenses.map((o) => ({ value: o, label: o }))}
      />
      <Choice
        id="fbi-location"
        name="location"
        label="Location"
        value={filters.location ?? ''}
        all="All locations"
        options={C.locations.map((o) => ({ value: o, label: o }))}
      />
      <Choice
        id="fbi-agency"
        name="agency"
        label="Reporting agency"
        value={filters.agencyType ?? ''}
        all="All agencies"
        options={C.agencyTypes.map((o) => ({ value: o, label: o }))}
      />
      <Choice
        id="fbi-bias"
        name="bias"
        label="Bias"
        value={filters.bias === 'all' ? '' : filters.bias}
        all={FBI_BIAS.all}
        options={(['single', 'multiple'] as FbiBias[]).map((b) => ({ value: b, label: FBI_BIAS[b] }))}
      />
      {/* After the selects, so the address the form makes is already in the page's canonical order. */}
      {sort === 'oldest' ? <input type="hidden" name="sort" value="oldest" /> : null}
      <noscript>
        <button type="submit" className="pill pill-outline">
          Apply
        </button>
      </noscript>
    </AutoSubmitForm>
  )
}

const joined = (xs: readonly string[]) => (xs.length ? wrap(xs.join('; ')) : '—')

function IncidentTable({ rows, caption }: { rows: readonly FbiRow[]; caption: string }) {
  return (
    <div className="table-scroll" role="region" aria-label={caption} tabIndex={0}>
      <table className="data-table fbi-table">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Reporting agency</th>
            <th scope="col">State</th>
            <th scope="col">Offenses</th>
            <th scope="col">Location</th>
            <th scope="col">Victims</th>
            <th scope="col" className="num">
              Known offenders
            </th>
            <th scope="col" className="num">
              FBI incident
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap">{formatDate(r.date)}</td>
              <td>
                {r.agency}
                <span className="block text-muted t-small">{r.agencyType}</span>
              </td>
              <td>{r.state ? stateLabel(r.state) : 'Federal'}</td>
              <td>
                {joined(r.offenses)}
                {r.otherBiases.length ? <span className="block text-muted t-small">Also {joined(r.otherBiases)}</span> : null}
              </td>
              <td>{joined(r.locations)}</td>
              <td>
                {r.victims ?? '—'}
                <span className="block text-muted t-small">{joined(r.victimTypes)}</span>
              </td>
              <td className="num">{r.offenders ?? '—'}</td>
              <td className="num">{r.id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A ranked list: the first ten, and the rest behind a toggle, on one scale. */
function Ranked({ title, rows, label, all }: { title: string; rows: BarRow[]; label: string; all: string }) {
  const scaleMax = rows[0]?.value ?? 0
  const top = rows.slice(0, 10)
  const rest = rows.slice(10)
  return (
    <div>
      <h4 className="chart-panel-title">{title}</h4>
      <BarList rows={top} label={label} scroll={false} scaleMax={scaleMax} />
      {rest.length ? (
        <details className="table-toggle fbi-more">
          <summary className="link link-sm">{all}</summary>
          <BarList rows={rest} label={`${label}, continued`} scroll={false} scaleMax={scaleMax} />
        </details>
      ) : null}
    </div>
  )
}

export default async function FbiPage(props: PageProps<'/incidents/fbi'>) {
  const raw = await props.searchParams
  const { filters, view } = parseFbi(raw, C)
  // One view, one URL: loose, repeated or empty parameters (and the filter form's defaults) go to the canonical form.
  if (serializeFbi(filters, C, view) !== incoming(raw)) redirect(fbiPath(filters, C, view))

  const matching = filterFbi(FBI_ROWS, filters)
  const pages = Math.max(1, Math.ceil(matching.length / FBI_PAGE_SIZE))
  if (view.page > pages) redirect(fbiPath(filters, C, { ...view, page: pages }))
  const shown = sortFbi(matching, view.sort).slice((view.page - 1) * FBI_PAGE_SIZE, view.page * FBI_PAGE_SIZE)

  const today = todayIso()
  const query = serializeFbi(filters, C, { sort: view.sort, page: 1 })
  const words = fbiFiltersInWords(filters)
  const filtered = !!(filters.state || filters.offense || filters.location || filters.agencyType || filters.bias !== 'all')
  const allYears = filters.from === C.defaultFrom && filters.to === C.lastYear
  const link = (f: Partial<FbiFilters>) => fbiPath({ ...filters, ...f }, C)

  const byYear = yearCounts(matching, filters.from, filters.to)
  const { counts, federal } = stateCounts(matching)
  const offenses = tally(matching, (r) => r.offenses)
  const locations = tally(matching, (r) => r.locations)
  const victims = tally(matching, (r) => r.victimTypes)
  const agencies = tally(matching, (r) => r.agencyType)
  const multiple = matching.filter((r) => r.otherBiases.length).length

  // The figures for the PNG and SVG downloads: what they show, where it came from, and that it is the FBI's.
  const source = `Source: FBI, Crime Data Explorer, incident-level hate crime data (${FBI_FILE.file}, dated ${FBI_FILE.fileDate}), as shown at ${absoluteUrl(fbiPath(filters, C))}. Accessed ${formatDate(today)}. Public domain.`
  const notes = [
    'Incidents that law enforcement agencies reported to the FBI; agencies take part voluntarily. The FBI’s data, not The Record’s.',
    ...(filters.bias === 'all' ? [`Includes incidents with more than one bias when one is the FBI’s “${FBI_FILE.bias}”.`] : []),
  ]
  const base = `fbi-anti-muslim-${filters.from === filters.to ? filters.from : `${filters.from}-${filters.to}`}${filtered ? '-filtered' : ''}`
  const yearSpec: ChartSpec = {
    kind: 'time',
    title: 'Anti-Muslim hate crime incidents reported to the FBI, by year',
    subtitle: words,
    source,
    notes,
    noun: 'incident',
    grain: 'year',
    x: byYear.map((y) => ({ key: String(y.year), label: String(y.year), short: String(y.year), partial: false })),
    totals: byYear.map((y) => y.count),
    total: matching.length,
    series: [],
  }
  const offMap = [
    ...UNMAPPED_STATES.filter((s) => counts[s.code]).map((s) => `${s.name} (${counts[s.code]})`),
    ...(federal ? [`${FEDERAL_LABEL} (${federal})`] : []),
  ]
  const mapSpec: ChartSpec = {
    kind: 'map',
    title: 'Anti-Muslim hate crime incidents reported to the FBI, by state',
    subtitle: words,
    source,
    notes,
    noun: 'incident',
    grain: null,
    x: US_STATES.map((s) => ({ key: s.code, label: s.name, short: s.code, partial: false })),
    totals: US_STATES.map((s) => counts[s.code] ?? 0),
    total: matching.length,
    series: [],
    ...(offMap.length ? { offMap } : {}),
  }
  const stateRows = [
    ...US_STATES.filter((s) => counts[s.code]).map((s) => ({ key: s.code, label: s.name, cells: [{ n: counts[s.code]!, href: link({ state: s.code }) }] })),
    ...(federal ? [{ key: FEDERAL, label: FEDERAL_LABEL, cells: [{ n: federal, href: link({ state: FEDERAL }) }] }] : []),
  ]
  const agencyRange = FBI_YEARS.filter((y) => y.agencies !== null && y.year >= filters.from && y.year <= filters.to)

  return (
    <main className="wrap page explore fbi-page">
      <a href="#results-heading" className="skip-link pill pill-primary">
        Skip to results
      </a>
      <div className="page-head">
        <DatasetSwitch current="fbi" />
        <h1 className="t-display">FBI hate crime reports</h1>
        <p className="t-lede">
          Anti-Muslim hate crimes that police and other law enforcement agencies reported to the FBI, {FBI_FILE.firstYear}–{FBI_FILE.lastYear}:{' '}
          {formatNumber(FBI_FILE.rows)} incidents, as the FBI published them. Filter, chart and download them free.
        </p>
      </div>

      <aside className="boxed fbi-notice" aria-labelledby="fbi-notice-heading">
        <h2 id="fbi-notice-heading" className="t-section">
          The FBI’s data, not this record’s
        </h2>
        <ul className="doc-list">
          <li>
            Each row is an incident a law enforcement agency reported to the FBI as a hate crime with the bias the FBI calls “{FBI_FILE.bias}”. The FBI
            publishes them; this record shows them as published and has not checked them one by one.
          </li>
          <li>
            They are never added to this record’s counts, charts or downloads, and this record’s incidents are not among them, though some are the same events.
          </li>
          <li>
            Police reports only. Agencies take part voluntarily, how many do changes from year to year, and many hate crimes are never reported to police, so
            these figures undercount.
          </li>
          <li>
            No names, addresses or accounts of what happened: the FBI gives the reporting agency, the date, the offenses, the kind of place, and counts of
            victims and offenders.
          </li>
        </ul>
        <p className="t-small">
          Source: <a href={FBI_FILE.url}>FBI, Crime Data Explorer</a>, incident-level hate crime data: the file dated{' '}
          {formatDate(FBI_FILE.fileDate, 'day', 'long')}, downloaded {formatDate(FBI_FILE.readOn, 'day', 'long')}. A work of the U.S. federal government, in the
          public domain. How it compares with this record: <Link href="/methodology#fbi-by-year">the FBI and this record, year by year</Link>.
        </p>
      </aside>

      <DismissMenus />
      <div className="no-print explore-controls">
        {/* Keyed by the filters, so after a link changes them the form shows the new values. */}
        <FbiFilterForm key={query} filters={filters} sort={view.sort} />
        {filtered || !allYears ? (
          <p className="t-small">
            <Link href="/incidents/fbi" className="link link-sm">
              Clear all filters
            </Link>
          </p>
        ) : null}
      </div>

      <div className="results">
        <div className="results-head">
          <h2 id="results-heading" tabIndex={-1} className="t-count outline-none" aria-live="polite">
            {matching.length ? plural(matching.length, 'incident') : 'No incidents'} <span className="text-muted">reported to the FBI · {wrap(words)}</span>
          </h2>
          <div className="no-print tools">
            <details className="tool-menu">
              <summary className="link link-sm">Export</summary>
              <div className="menu-panel">
                <Group title={`${plural(matching.length, 'incident')}, the FBI’s 28 columns`}>
                  <File href={download('csv', query)} label="CSV" name="CSV file of these FBI incidents" />
                  <File href={download('xlsx', query)} label="Excel (.xlsx)" name="Excel (.xlsx) file of these FBI incidents" />
                  <File href={download('json', query)} label="JSON" name="JSON file of these FBI incidents" />
                </Group>
                <Group title="Counts">
                  <File href={download('years-csv', query)} label="By year (CSV)" />
                  <File href={download('states-csv', query)} label="By state (CSV)" />
                </Group>
                <Group title={`The FBI’s whole anti-Muslim file, ${FBI_FILE.firstYear}–${FBI_FILE.lastYear}`}>
                  <File href={download('csv', `from=${C.firstYear}`)} label="CSV" name="CSV file of every FBI incident" />
                  <File href={download('xlsx', `from=${C.firstYear}`)} label="Excel (.xlsx)" name="Excel (.xlsx) file of every FBI incident" />
                  <File href={download('json', `from=${C.firstYear}`)} label="JSON" name="JSON file of every FBI incident" />
                </Group>
                <p className="menu-note">
                  Each file holds the FBI’s 28 columns as published. The Excel and JSON files also say where they came from: the FBI’s file, its date and
                  checksum, and this page’s address.
                </p>
              </div>
            </details>
          </div>
        </div>

        {matching.length === 0 ? (
          <div className="empty-result">
            <p className="t-body">No incidents in the FBI’s reports match these filters.</p>
            <Link href="/incidents/fbi" className="pill pill-outline">
              Clear all filters
            </Link>
          </div>
        ) : (
          <>
            <section id="by-year" aria-labelledby="fbi-years" className="count-panel">
              <h3 id="fbi-years" className="t-panel">
                Incidents by year
              </h3>
              <figure className="chart-figure" aria-labelledby="fbi-years">
                <p className="sr-only">A column chart of the incidents reported to the FBI each year. The numbers are in the table after the chart.</p>
                <PeriodColumns
                  grain="year"
                  noun="incident"
                  bars={byYear.map((y) => ({
                    key: String(y.year),
                    label: String(y.year),
                    count: y.count,
                    href: link({ from: y.year, to: y.year }),
                    partial: false,
                  }))}
                />
              </figure>
              <p className="no-print chart-downloads">
                <span>Download this chart:</span>
                <ChartDownloads spec={yearSpec} sprite={SPRITE} fileName={`${base}-by-year`} className="link link-sm" />
                <a href={download('years-csv', query)} className="link link-sm" download>
                  Its numbers (CSV)
                </a>
              </p>
              <ul className="count-notes">
                <li>Each incident is counted in the year of its date.</li>
                {filters.bias === 'all' && multiple ? (
                  <li>
                    {plural(multiple, 'incident')} here had more than one bias, one of them “{FBI_FILE.bias}”. The FBI’s annual tables count those apart, so its
                    yearly figures are lower; they are on the <Link href="/methodology#fbi-by-year">methodology page</Link>.
                  </li>
                ) : null}
                {agencyRange.length ? (
                  <li>
                    The number of agencies sending the FBI hate crime data changes from year to year: {formatNumber(agencyRange[0]!.agencies!)} in{' '}
                    {agencyRange[0]!.year}, {formatNumber(agencyRange[agencyRange.length - 1]!.agencies!)} in {agencyRange[agencyRange.length - 1]!.year}.
                  </li>
                ) : null}
              </ul>
              <details className="table-toggle">
                <summary className="link link-sm">The numbers in this chart, as a table</summary>
                <div>
                  <CountTable
                    caption="Incidents reported to the FBI, by year"
                    corner="Year"
                    noun="incident"
                    columns={[
                      { key: 'n', label: 'Incidents' },
                      { key: 'single', label: 'Anti-Muslim bias only' },
                      { key: 'multiple', label: 'With another bias' },
                    ]}
                    rows={byYear.map((y) => {
                      const f = { from: y.year, to: y.year }
                      return {
                        key: String(y.year),
                        label: String(y.year),
                        cells: [
                          { n: y.count, href: link(f) },
                          { n: y.single, href: link({ ...f, bias: 'single' }) },
                          { n: y.multiple, href: link({ ...f, bias: 'multiple' }) },
                        ],
                      }
                    })}
                    total={{
                      key: '__total',
                      label: 'Total',
                      cells: [
                        { n: matching.length, href: link({}) },
                        { n: matching.length - multiple, href: link({ bias: 'single' }) },
                        { n: multiple, href: link({ bias: 'multiple' }) },
                      ],
                    }}
                    tabColumn={0}
                    totalColumn={0}
                  />
                </div>
              </details>
            </section>

            <section id="by-state" aria-labelledby="fbi-states" className="count-panel">
              <h3 id="fbi-states" className="t-panel">
                Incidents by state
              </h3>
              <figure className="chart-figure" aria-labelledby="fbi-states">
                <DiamondMap
                  counts={counts}
                  noun="incident"
                  label={`A map of the incidents reported to the FBI in each state: ${words}. The numbers are in the table after the map.`}
                  stateHref={(code) => link({ state: code })}
                />
                <div className="legend">
                  <DiamondScale noun="incidents" />
                </div>
              </figure>
              {federal ? (
                <p className="t-small">
                  Not on the map: <Link href={link({ state: FEDERAL })}>{plural(federal, 'incident')}</Link> reported by federal agencies, which the FBI files
                  with no state.
                </p>
              ) : null}
              <p className="no-print chart-downloads">
                <span>Download this map:</span>
                <ChartDownloads spec={mapSpec} sprite={SPRITE} fileName={`${base}-by-state`} className="link link-sm" />
                <a href={download('states-csv', query)} className="link link-sm" download>
                  Its numbers (CSV)
                </a>
              </p>
              <details className="table-toggle">
                <summary className="link link-sm">The numbers on this map, as a table</summary>
                <div>
                  <CountTable
                    caption="Incidents reported to the FBI, by state"
                    corner="State"
                    noun="incident"
                    columns={[{ key: 'n', label: 'Incidents' }]}
                    rows={stateRows}
                    total={{ key: '__total', label: 'Total', cells: [{ n: matching.length, href: link({}) }] }}
                    tabColumn={0}
                    totalColumn={0}
                  />
                </div>
              </details>
            </section>

            <section id="what" aria-labelledby="fbi-what" className="count-panel">
              <h3 id="fbi-what" className="t-panel">
                Offenses, places and victims
              </h3>
              <div className="fbi-breakdowns">
                <Ranked
                  title="Offenses"
                  label="Incidents by offense"
                  all={`All ${offenses.length} offenses`}
                  rows={offenses.map((o) => ({ key: o.key, label: wrap(o.key), value: o.count, href: link({ offense: o.key }) }))}
                />
                <Ranked
                  title="Locations"
                  label="Incidents by location"
                  all={`All ${locations.length} locations`}
                  rows={locations.map((o) => ({ key: o.key, label: wrap(o.key), value: o.count, href: link({ location: o.key }) }))}
                />
                <Ranked
                  title="Victims"
                  label="Incidents by type of victim"
                  all={`All ${victims.length} types of victim`}
                  rows={victims.map((o) => ({ key: o.key, label: wrap(o.key), value: o.count }))}
                />
                <Ranked
                  title="Reporting agencies"
                  label="Incidents by type of reporting agency"
                  all={`All ${agencies.length} types of agency`}
                  rows={agencies.map((o) => ({ key: o.key, label: o.key, value: o.count, href: link({ agencyType: o.key }) }))}
                />
              </div>
              <ul className="count-notes">
                <li>An incident with more than one offense, location or type of victim counts under each, so these lists add up to more than the incidents.</li>
                <li>Victims are the FBI’s types: an individual, a business, a religious organization, a government, society or the public, or other.</li>
              </ul>
            </section>

            <section id="incidents" aria-labelledby="fbi-list" className="count-panel">
              <div className="results-head">
                <h3 id="fbi-list" className="t-panel">
                  The incidents
                </h3>
                <p className="no-print t-small fbi-sort">
                  {view.sort === 'newest' ? (
                    <span aria-current="true">Newest first</span>
                  ) : (
                    <Link href={fbiPath(filters, C, { sort: 'newest', page: 1 })} scroll={false}>
                      Newest first
                    </Link>
                  )}
                  {view.sort === 'oldest' ? (
                    <span aria-current="true">Oldest first</span>
                  ) : (
                    <Link href={fbiPath(filters, C, { sort: 'oldest', page: 1 })} scroll={false}>
                      Oldest first
                    </Link>
                  )}
                </p>
              </div>
              <IncidentTable rows={shown} caption={`Incidents reported to the FBI: ${words}. Page ${view.page} of ${pages}.`} />
              <p className="t-small text-muted">
                {pages > 1
                  ? `${formatNumber((view.page - 1) * FBI_PAGE_SIZE + 1)}–${formatNumber((view.page - 1) * FBI_PAGE_SIZE + shown.length)} of ${formatNumber(matching.length)}. `
                  : ''}
                Known offenders, in the FBI’s term, are offenders of whom something is known, not necessarily who they are. The downloads hold all 28 of the
                FBI’s columns.
              </p>
              <Pagination page={view.page} pages={pages} hrefFor={(p) => fbiPath(filters, C, { ...view, page: p })} />
            </section>
          </>
        )}

        <section id="other-files" aria-labelledby="fbi-others" className="boxed fbi-others">
          <h3 id="fbi-others" className="t-panel">
            Agencies’ own files
          </h3>
          <p className="t-body">
            Some police departments and state agencies publish their own incident-level hate crime files. They also send their incidents to the FBI, so most are
            already in the FBI’s reports above; they are not added to its counts here, or to this record’s. Counts as read from each file on{' '}
            {formatDate(AGENCY_FILES_READ_ON, 'day', 'long')}.
          </p>
          <ul className="doc-list">
            {AGENCY_FILES.map((a) => (
              <li key={a.url}>
                <a href={a.url}>{a.agency}</a>, {a.dataset}
                {a.dataset.includes(a.years) ? '' : ` (${a.years})`}: {formatNumber(a.count)} {a.counted}. It adds {a.adds}.
              </li>
            ))}
          </ul>
          <ul className="count-notes">
            {AGENCY_FILE_CHECKS.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  )
}
