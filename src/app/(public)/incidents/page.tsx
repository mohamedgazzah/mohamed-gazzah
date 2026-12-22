import { ArrowLeft, ArrowRight, SearchX, Table2, X } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { IncidentCard } from '@/components/IncidentCard'
import { IncidentTable } from '@/components/IncidentTable'
import { PageHeader } from '@/components/PageHeader'
import { Pagination } from '@/components/Pagination'
import { BarList } from '@/components/charts/BarList'
import { StateMap } from '@/components/charts/StateMap'
import { DismissMenus } from '@/components/explore/DismissMenus'
import { ExploreToolbar } from '@/components/explore/ExploreToolbar'
import { FilterDrawer, FilterSheet } from '@/components/explore/FilterDrawer'
import { FilterRail } from '@/components/explore/FilterRail'
import { ResultsBar } from '@/components/explore/ResultsBar'
import { ChartPanel } from '@/components/explore/ChartPanel'
import { ColumnsChooser } from '@/components/explore/ColumnsChooser'
import { RecordGrid } from '@/components/explore/RecordGrid'
import { ResultsActions } from '@/components/explore/ResultsActions'
import { SummaryPanel } from '@/components/explore/SummaryPanel'
import { ViewTabs } from '@/components/explore/ViewTabs'
import { chartSpec } from '@/lib/chart-spec'
import { datasetApa } from '@/lib/citation-formats'
import { viewUrl } from '@/lib/explore-links'
import { queryInWords } from '@/lib/provenance'
import { STATE_SHAPES, UNMAPPED_STATES } from '@/server/public/geo'
import { exportFields, recordsForDownload } from '@/server/public/downloads'
import { listReleases } from '@/server/public/releases'
import { chartData, summaryPivot } from '@/server/public/summary'
import { DEFAULT_EXPLORE_LEVELS } from '@/db/enums'
import {
  PAGE_SIZE,
  SORTS,
  SORT_LABELS,
  chips,
  describeScope,
  explorePath,
  isCountView,
  normalizeIncomingQuery,
  parseFilters,
  parseViewState,
  serializeFilters,
  type View,
} from '@/lib/filters'
import { formatDate, formatNumber, plural, todayIso } from '@/lib/format'
import { absoluteUrl } from '@/lib/site'
import { stateByCode } from '@/lib/states'
import { stateShape } from '@/server/public/geo'
import { searchIncidents } from '@/server/public/incidents'
import { countsByCity, countsByState, countsByType } from '@/server/public/stats'

export const metadata: Metadata = {
  title: 'Explore incidents',
  description: 'A map and list of every published record, filtered by date, place and type. Filters are kept in the URL, so any view can be shared, printed and downloaded.',
}

const VIEW_LABELS: Record<View, string> = { table: 'Table', cards: 'Cards', summary: 'Summary', chart: 'Chart' }

export default async function ExplorePage(props: PageProps<'/incidents'>) {
  const sp = await props.searchParams
  const filters = parseFilters(sp)
  const vs = parseViewState(sp)

  // One view, one URL: redirect loose or repeated parameters to the canonical form.
  const canonical = serializeFilters(filters, vs)
  if (canonical !== normalizeIncomingQuery(sp)) redirect(canonical ? `/incidents?${canonical}` : '/incidents')

  const today = todayIso()
  const focusCode = filters.state.length === 1 ? filters.state[0]! : null
  const counting = isCountView(vs.view)
  const gridFields = vs.fields && vs.view === 'table' ? exportFields(vs.fields) : null
  const [result, byState, typeCounts, focusData, everyCity, everyState, summary, chart, gridRows, releases] = await Promise.all([
    searchIncidents(filters, { sort: vs.sort, page: vs.page }),
    countsByState(filters),
    countsByType({ ...filters, type: [] }),
    // Zoomed into one state: every city in it, so another city is one click away.
    focusCode ? countsByCity({ ...filters, city: null }) : null,
    // …and the largest city anywhere for the same filters, so circle sizes compare across states.
    focusCode ? countsByCity({ ...filters, state: [], city: null }) : null,
    // …and every state's own count, so the states around it give the number their link would show.
    focusCode ? countsByState({ ...filters, state: [], city: null }) : null,
    // Counts instead of records: the summary table or the chart (src/server/public/summary.ts).
    vs.view === 'summary' ? summaryPivot(filters, vs.by, vs.by2, today) : null,
    vs.view === 'chart' ? chartData(filters, vs.by, vs.by2, today) : null,
    // The table with chosen columns: this page of records, with exactly the downloads' values.
    gridFields ? recordsForDownload(filters, { sort: vs.sort, fields: gridFields, extra: ['id', 'slug', 'auto_published'], limit: PAGE_SIZE, offset: (vs.page - 1) * PAGE_SIZE }) : null,
    listReleases(1),
  ])
  if (result.page !== vs.page && result.total > 0) redirect(explorePath(filters, { ...vs, page: result.page }))

  const base = { ...vs, page: 1 }
  const active = chips(filters, vs, today)
  // The phone's "Filters" button counts only what is set inside its sheet.
  const railCount = active.filter((c) => !c.key.startsWith('type-') && c.key !== 'dates' && c.key !== 'q').length
  const includesV1 = filters.v.includes('V1')
  const noun = includesV1 ? 'incident' : 'verified incident'
  const first = result.total ? (result.page - 1) * result.pageSize + 1 : 0
  const last = Math.min(result.page * result.pageSize, result.total)
  const dateDesc = vs.sort === 'newest'

  const stateCount = Object.keys(byState).length
  const focusName = focusCode ? (stateByCode(focusCode)?.name ?? focusCode) : null
  const stateHref = (code: string) => explorePath({ ...filters, state: [code], city: null }, base)
  const allStatesHref = explorePath({ ...filters, state: [], city: null }, base)
  // Zoomed in, the chosen state keeps the page's own count (its city included); the others give theirs.
  const mapCounts = focusCode && everyState ? { ...everyState, [focusCode]: byState[focusCode] ?? 0 } : byState
  const ranked = Object.entries(byState)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([code, n]) => ({ key: code, label: stateByCode(code)?.name ?? code, value: n, href: stateHref(code) }))
  const cities = focusData
  const cityRows = (cities?.cities ?? []).map((c) => ({ key: c.city, label: c.city, value: c.count, href: explorePath({ ...filters, city: c.city }, base) }))
  const sizeMax = Math.max(0, ...(everyCity?.cities ?? []).map((c) => c.count))
  // "Matching “mosque” · Threat or vandalism · 2 states · all dates": what the count covers. An empty
  // result names only the place and dates; the panel under it names the search and what to change.
  const place = focusName ? `${filters.city ? `${filters.city}, ` : ''}${focusName}` : plural(stateCount, 'state')
  const scope = describeScope(result.total ? filters : { ...filters, q: null, type: [] }, today, result.total || focusName ? place : null)

  const listRows = focusName ? cityRows : ranked
  const listLabel = focusName ? `Records by city in ${focusName}` : 'Records by state'
  // A few rows, or all the same, read better as a sentence than as bars of equal length.
  const asSentence = listRows.length > 0 && (listRows.length <= 3 || listRows.every((r) => r.value === listRows[0]!.value))
  const zoomedEmpty = result.total === 0 && !!focusCode
  // The empty panel's heading says what to change; the count above it already says there is nothing.
  const datesSet = !!(filters.from || filters.to)
  const othersSet = active.some((c) => c.key !== 'dates')
  // With no filter set, the list holds every published record, single-source (V1) reports included.
  const tryInstead = datesSet ? (othersSet ? 'Try other dates or fewer filters' : 'Try other dates') : othersSet ? 'Try fewer filters' : 'No records yet'

  // Cite this view, the copy link and the chart's figure (src/lib/chart-spec.ts).
  const citeUrl = viewUrl(filters, vs, false)
  const citation = datasetApa({ version: releases[0]?.version ?? null, accessed: today, url: citeUrl, query: queryInWords(filters) })
  const exportColumns = exportFields(vs.fields).length
  const chartFile = chart
    ? {
        spec: chartSpec(chart.model, { noun, subtitle: queryInWords(filters), url: citeUrl, today, range: chart.pivot.range, unmapped: new Set(UNMAPPED_STATES.map((s) => s.code)) }),
        sprite: STATE_SHAPES[0]!.href.split('#')[0]!,
        fileName: `record-chart-by-${vs.by}${vs.by2 ? `-and-${vs.by2}` : ''}-${today}`,
      }
    : null


  return (
    <main className="wrap pt-6 md:pt-8">
      <a href="#results-heading" className="sr-only-focusable rounded-full bg-surface px-4 py-2 font-semibold text-accent shadow">
        Skip to results
      </a>
      <PageHeader compact title="Explore incidents">
        Every published record, by date, place and type. <Link href="/methodology#inclusion">What is included</Link>.
      </PageHeader>

      <DismissMenus />
      <FilterSheet>
        <div className="no-print mt-5">
          <ExploreToolbar key={canonical} filters={filters} view={vs} today={today} typeCounts={typeCounts} sheetCount={railCount} />
        </div>

        {/* The active filters sit with the controls, so the count below is always the same distance from the map. */}
        {active.length ? (
          <ul aria-label="Active filters" className="no-print mt-4 flex min-h-9 flex-wrap items-center gap-2">
            {active.map((c) => (
              <li key={c.key}>
                <Link href={c.removeHref} className="chip" aria-label={`Remove filter: ${c.label}`}>
                  {c.label}
                  <X aria-hidden="true" />
                </Link>
              </li>
            ))}
            {active.length > 1 ? (
              <li>
                <Link href="/incidents" className="ms-1 text-sm font-semibold text-accent">
                  Clear all
                </Link>
              </li>
            ) : null}
          </ul>
        ) : (
          // Holds the chips' place, so zooming into a state does not push the map down mid-zoom.
          <div aria-hidden="true" className="no-print mt-4 hidden min-h-9 lg:block" />
        )}

        {/* Below 64rem the rail is a sheet, so its empty grid row must not add a gap. */}
        <div className="explore-grid mt-6 grid gap-8 max-lg:gap-y-0 lg:grid-cols-[17rem_minmax(0,1fr)]">
          <aside aria-label="More filters" className="no-print lg:sticky lg:top-[var(--sticky-top)] lg:self-start">
            <FilterDrawer>
              {/* Keyed by the filters, so after a link changes them the form shows the new values. */}
              <FilterRail key={canonical} filters={filters} view={vs} />
            </FilterDrawer>
          </aside>

          <div className="min-w-0">
            <ResultsBar>
              <h2 id="results-heading" tabIndex={-1} className="results-heading outline-none" aria-live="polite">
                <span className="results-count">{result.total ? plural(result.total, noun) : `No ${noun}s`}</span>
                {/* Cut short with an ellipsis when the bar sticks on wide screens; the tooltip has it all. */}
                <span className="results-scope" title={scope.full}>
                  {scope.short}
                </span>
              </h2>
              {result.total ? (
                <ResultsActions filters={filters} view={vs} total={result.total} columns={exportColumns} citation={citation} link={viewUrl(filters, vs)} chart={chartFile} />
              ) : null}
            </ResultsBar>
            <ViewTabs filters={filters} view={vs} />

            <p className="print-only mt-3 text-xs">
              <strong>Filters:</strong> {active.length ? active.map((c) => c.label).join(' · ') : 'none (all published records)'}
            </p>
            {/* The page's own header and footer replace the browser's, which would carry the address and date. */}
            <p className="print-only mt-1 text-xs text-muted">
              Printed {formatDate(today)} from {absoluteUrl(canonical ? `/incidents?${canonical}` : '/incidents')}
            </p>

            {counting && result.total === 0 ? (
              <section aria-labelledby="empty-heading" className="panel mt-6">
                <EmptyResult />
              </section>
            ) : summary ? (
              <SummaryPanel pivot={summary} filters={filters} view={vs} noun={noun} />
            ) : chart && chartFile ? (
              <ChartPanel model={chart.model} range={chart.pivot.range} spec={chartFile.spec} sprite={chartFile.sprite} fileName={chartFile.fileName} filters={filters} view={vs} noun={noun} />
            ) : result.total === 0 && !focusCode ? (
              <section aria-labelledby="empty-heading" className="panel mt-6">
                <EmptyResult />
              </section>
            ) : (
              <section id="map" aria-labelledby="map-heading" className="map-card mt-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
                  <h3 id="map-heading" tabIndex={-1} className="text-xl leading-tight outline-none">
                    {focusName ? (zoomedEmpty ? focusName : `${focusName}, by city`) : 'By state'}
                  </h3>
                  {focusName ? (
                    <nav aria-label="Map level" className="no-print map-crumbs text-sm">
                      <Link href={allStatesHref} className="btn btn-secondary btn-sm" scroll={false}>
                        <ArrowLeft aria-hidden="true" className="nudge-back" />
                        All states
                      </Link>
                      {filters.city ? (
                        <Link href={explorePath({ ...filters, city: null }, base)} className="btn btn-quiet btn-sm" scroll={false}>
                          All of {focusName}
                        </Link>
                      ) : null}
                    </nav>
                  ) : (
                    <p className="no-print text-sm text-muted">Select a state on the map or in the list to zoom in.</p>
                  )}
                </div>
                <p className="sr-only">
                  {zoomedEmpty
                    ? `Map of ${focusName}. No records for these filters.`
                    : focusName
                      ? `Map of ${focusName} with a circle for each city, sized by the number of records. The list gives each city's count.`
                      : 'Map of the United States with each state shaded by its number of records. The list gives every state with records.'}
                </p>
                <div className="min-w-0">
                  {focusCode && !stateShape(focusCode) ? (
                    <p className="text-muted">{focusName} is not drawn on this map. Its records are listed below.</p>
                  ) : (
                    <StateMap
                      counts={mapCounts}
                      stateHref={stateHref}
                      focus={
                        focusCode && stateShape(focusCode)
                          ? {
                              code: focusCode,
                              name: focusName!,
                              cities: cities?.cities ?? [],
                              cityHref: (city) => explorePath({ ...filters, city }, base),
                              selectedCity: filters.city,
                              stateOnly: cities?.stateOnly ?? 0,
                              sizeMax,
                            }
                          : null
                      }
                      // One noun for the map, its list and the sentences under it, with or without V1.
                      noun="record"
                    />
                  )}
                </div>
                <div className="mt-6 border-t border-rule pt-5">
                  {zoomedEmpty ? (
                    <EmptyResult />
                  ) : (
                    <>
                      <h4 className="mb-2 text-base font-semibold">
                        {asSentence ? 'Where they happened' : focusName ? 'Cities with the most records' : 'States with the most records'}
                      </h4>
                      {listRows.length ? (
                        asSentence ? (
                          <ListSentence rows={listRows} selected={filters.city} />
                        ) : (
                          <BarList
                            // The top ten, and the chosen city wherever it ranks.
                            rows={[...listRows.slice(0, 10), ...listRows.slice(10).filter((r) => r.key === filters.city)]}
                            label={listLabel}
                            noun="records"
                            scroll={false}
                            current={filters.city}
                          />
                        )
                      ) : (
                        <p className="text-muted">None for these filters.</p>
                      )}
                      {focusName && cities?.stateOnly ? (
                        <p className="mt-2 text-sm text-muted">{plural(cities.stateOnly, 'record')} with no city, not on the map.</p>
                      ) : null}
                      {listRows.length > 10 ? (
                        <details className="mt-3">
                          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-semibold text-accent">
                            <Table2 aria-hidden="true" size={16} />
                            All {formatNumber(listRows.length)} {focusName ? `cities in ${focusName}` : 'states'} as a table
                          </summary>
                          <div className="table-scroll mt-2" role="region" aria-label={listLabel} tabIndex={0}>
                            <table className="data-table">
                              <thead>
                                <tr>
                                  <th scope="col">{focusName ? 'City' : 'State'}</th>
                                  <th scope="col" className="num">
                                    Records
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {listRows.map((r) => (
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
                    </>
                  )}
                </div>
              </section>
            )}

            {result.total && !counting ? (
              <section aria-labelledby="list-heading" className="mt-12">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 id="list-heading" className="text-xl leading-tight">
                    The records
                    {result.total > result.pageSize ? (
                      <span className="mono ms-3 align-middle text-sm font-normal text-muted">
                        {formatNumber(first)}–{formatNumber(last)} of {formatNumber(result.total)}
                      </span>
                    ) : null}
                  </h3>
                  <div className="no-print flex flex-wrap items-center gap-3">
                    <nav aria-label="Sort order" className="flex flex-wrap items-center gap-2">
                      <span className="kicker max-sm:sr-only">Sort</span>
                      <span className="segmented">
                        {/* On phones "first" is for screen readers only, so the three fit one row. */}
                        {SORTS.map((s) => (
                          <Link key={s} href={explorePath(filters, { ...vs, sort: s, page: 1 })} aria-current={vs.sort === s ? 'true' : undefined} scroll={false}>
                            <span>
                              {SORT_LABELS[s].replace(/ first$/, '')}
                              <span className="max-sm:sr-only"> first</span>
                            </span>
                          </Link>
                        ))}
                      </span>
                    </nav>
                    <ColumnsChooser filters={filters} view={vs} />
                    <nav aria-label="View" className="flex items-center gap-2">
                      <span className="kicker max-sm:sr-only">View</span>
                      <span className="segmented">
                        {(['table', 'cards'] as const).map((v) => (
                          <Link key={v} href={explorePath(filters, { ...vs, view: v, page: 1 })} aria-current={vs.view === v ? 'page' : undefined} scroll={false}>
                            {VIEW_LABELS[v]}
                          </Link>
                        ))}
                      </span>
                    </nav>
                  </div>
                </div>

                <div className="mt-5">
                  {gridFields && gridRows ? (
                    <RecordGrid fields={gridFields} rows={gridRows} caption={`Incidents ${formatNumber(first)} to ${formatNumber(last)} of ${formatNumber(result.total)}, with the chosen columns`} />
                  ) : vs.view === 'cards' ? (
                    <ul className="ledger">
                      {result.rows.map((r) => (
                        <li key={r.id}>
                          <IncidentCard item={r} query={filters.q} headingLevel={3} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <IncidentTable
                      rows={result.rows}
                      query={filters.q}
                      sticky
                      caption={`Incidents ${formatNumber(first)} to ${formatNumber(last)} of ${formatNumber(result.total)}`}
                      dateSort={{
                        label: 'Date',
                        href: explorePath(filters, { ...vs, sort: dateDesc ? 'oldest' : 'newest', page: 1 }),
                        active: vs.sort !== 'severity',
                        direction: vs.sort === 'oldest' ? 'ascending' : 'descending',
                      }}
                    />
                  )}
                </div>

                <Pagination page={result.page} pages={result.pages} hrefFor={(n) => explorePath(filters, { ...vs, page: n })} />
                <p className="mt-8 max-w-[80ch] text-sm text-muted">
                  {PAGE_SIZE} records per page, in a stable order, so a page number can be cited. Counts include single-source (V1) reports, each
                  labelled, unless V1 is switched off. The CSV and the printable version include every matching record, not just this page.
                </p>
              </section>
            ) : null}
          </div>
        </div>
      </FilterSheet>
    </main>
  )

  /**
   * No records: say so plainly, why that is not evidence, and offer only the ways out that apply.
   * Zoomed into a state it sits in the map card, under its heading, and the card's "All states" is the way back.
   */
  function EmptyResult() {
    const Heading = zoomedEmpty && !counting ? 'h4' : 'h3'
    return (
      <div className="empty-result">
        <span className="icon-chip" aria-hidden="true">
          <SearchX />
        </span>
        <div>
          <Heading id="empty-heading" className={zoomedEmpty ? 'text-lg' : 'text-xl'}>
            {focusName && !filters.q
              ? `No records in ${filters.city ? `${filters.city}, ` : ''}${focusName} for these filters`
              : filters.q
                ? `Nothing matches “${filters.q}”`
                : tryInstead}
          </Heading>
          <p className="mt-2 max-w-[62ch] text-muted">
            {filters.q ? 'Search looks in titles, summaries, places and case names. Check the spelling, or try a city or case name. ' : ''}
            The Record lists only incidents with published sources, so an empty result is not evidence that nothing happened.
          </p>
          <ul className="mt-4 flex flex-wrap gap-2">
            {filters.q ? (
              <li>
                <Link href={explorePath({ ...filters, q: null }, base)} className="btn btn-secondary btn-sm">
                  Clear search
                </Link>
              </li>
            ) : null}
            {filters.from || filters.to ? (
              <li>
                <Link href={explorePath({ ...filters, from: null, to: null }, base)} className="btn btn-secondary btn-sm">
                  Show all dates
                </Link>
              </li>
            ) : null}
            {!includesV1 ? (
              <li>
                <Link href={explorePath({ ...filters, v: [...DEFAULT_EXPLORE_LEVELS] }, base)} className="btn btn-secondary btn-sm">
                  Include single-source (V1) reports
                </Link>
              </li>
            ) : null}
            {active.length > 1 ? (
              <li>
                <Link href="/incidents" className="btn btn-quiet btn-sm">
                  Clear all filters
                </Link>
              </li>
            ) : null}
            <li>
              <Link href="/report" className="btn btn-quiet btn-sm">
                Report an incident <ArrowRight aria-hidden="true" className="nudge" />
              </Link>
            </li>
          </ul>
        </div>
      </div>
    )
  }
}

/** "One record each in California, Illinois and Texas." or "3 records in Riverside; 1 in Fresno." */
function ListSentence({ rows, selected }: { rows: { key: string; label: string; value: number; href: string }[]; selected?: string | null }) {
  const same = rows.every((r) => r.value === rows[0]!.value)
  const link = (r: (typeof rows)[number]) => (
    <Link href={r.href} scroll={false} aria-current={selected === r.key ? 'true' : undefined} data-count={r.value}>
      {r.label}
    </Link>
  )
  const list = (items: typeof rows) =>
    items.map((r, i) => (
      <span key={r.key}>
        {i === 0 ? '' : i === items.length - 1 ? ' and ' : ', '}
        {link(r)}
      </span>
    ))
  if (same && rows.length > 1) {
    const n = rows[0]!.value
    return (
      <p className="list-sentence text-base">
        {n === 1 ? 'One record' : `${formatNumber(n)} records`} each in {list(rows)}.
      </p>
    )
  }
  return (
    <p className="list-sentence text-base">
      {rows.map((r, i) => (
        <span key={r.key}>
          {i ? '; ' : ''}
          {i ? formatNumber(r.value) : plural(r.value, 'record')} in {link(r)}
        </span>
      ))}
      .
    </p>
  )
}
