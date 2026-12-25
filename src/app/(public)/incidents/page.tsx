import { X } from 'lucide-react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Pagination } from '@/components/Pagination'
import { RecordList, VerificationKey } from '@/components/RecordList'
import { ChartPanel } from '@/components/explore/ChartPanel'
import { ColumnsChooser } from '@/components/explore/ColumnsChooser'
import { DatasetSwitch } from '@/components/explore/DatasetSwitch'
import { DismissMenus } from '@/components/explore/DismissMenus'
import { ExploreFilters } from '@/components/explore/ExploreFilters'
import { FilterDrawer, FilterSheet } from '@/components/explore/FilterDrawer'
import { FilterRail } from '@/components/explore/FilterRail'
import { MapView } from '@/components/explore/MapView'
import { RecordGrid } from '@/components/explore/RecordGrid'
import { ResultsActions } from '@/components/explore/ResultsActions'
import { SortForm } from '@/components/explore/SortForm'
import { SummaryPanel } from '@/components/explore/SummaryPanel'
import { TrendsView } from '@/components/explore/TrendsView'
import { ViewTabs } from '@/components/explore/ViewTabs'
import { WholeDataset } from '@/components/explore/WholeDataset'
import { DEFAULT_EXPLORE_LEVELS, INCIDENT_TYPES, INCIDENT_TYPE_META, INCLUSION_START_DATE } from '@/db/enums'
import { chartSpec } from '@/lib/chart-spec'
import { datasetApa } from '@/lib/citation-formats'
import { viewUrl } from '@/lib/explore-links'
import {
  PAGE_SIZE,
  applyFormParams,
  chips,
  explorePath,
  isCountView,
  isListView,
  normalizeIncomingQuery,
  parseFilters,
  parseViewState,
  serializeFilters,
} from '@/lib/filters'
import { formatDate, formatDateRange, formatNumber, plural, todayIso } from '@/lib/format'
import { queryInWords } from '@/lib/provenance'
import { absoluteUrl } from '@/lib/site'
import { stateByCode } from '@/lib/states'
import { exportFields, recordsForDownload } from '@/server/public/downloads'
import { STATE_SHAPES, UNMAPPED_STATES, stateShape } from '@/server/public/geo'
import { searchIncidents } from '@/server/public/incidents'
import { listReleases } from '@/server/public/releases'
import { countsByCity, countsByState, countsByType } from '@/server/public/stats'
import { chartData, summaryPivot } from '@/server/public/summary'

export const metadata: Metadata = {
  title: 'Incidents and data',
  description:
    'Every published record, by date, place and type, as a list, a table, a map, trends, a summary or a chart. Download any view free, as CSV, Excel, JSON or GeoJSON, or the entire data set.',
}

/** Months between two dates, counting both ends. */
const monthSpan = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1

export default async function ExplorePage(props: PageProps<'/incidents'>) {
  const raw = await props.searchParams
  const today = todayIso()
  const sp = applyFormParams(raw, today)
  const filters = parseFilters(sp)
  const vs = parseViewState(sp)

  // One view, one URL: redirect loose or repeated parameters (and the filter form's) to the canonical form.
  const canonical = serializeFilters(filters, vs)
  if (canonical !== normalizeIncomingQuery(raw)) redirect(canonical ? `/incidents?${canonical}` : '/incidents')

  const focusCode = filters.state.length === 1 ? filters.state[0]! : null
  const counting = isCountView(vs.view)
  const listing = isListView(vs.view)
  const mapping = vs.view === 'map'
  const trending = vs.view === 'trends'
  const gridFields = vs.fields && listing ? exportFields(vs.fields) : null

  // Trends: this year by month unless dates are chosen; a range longer than two years by year.
  const year = today.slice(0, 4)
  const trendFrom = filters.from ?? (filters.to ? INCLUSION_START_DATE : `${year}-01-01`)
  const trendTo = filters.to ?? today
  const trendGrain = monthSpan(trendFrom, trendTo) > 24 ? 'year' : 'month'

  const [result, byState, focusData, everyCity, everyState, summary, chart, gridRows, releases, trend, trendTypes] = await Promise.all([
    searchIncidents(filters, { sort: vs.sort, page: vs.page }),
    mapping ? countsByState(filters) : null,
    // Zoomed into one state: every city in it, so another city is one click away.
    mapping && focusCode ? countsByCity({ ...filters, city: null }) : null,
    // …and the largest city anywhere for the same filters, so circle sizes compare across states.
    mapping && focusCode ? countsByCity({ ...filters, state: [], city: null }) : null,
    // …and every state's own count, so the states around it give the number their link would show.
    mapping && focusCode ? countsByState({ ...filters, state: [], city: null }) : null,
    // Counts instead of records: the summary table or the chart (src/server/public/summary.ts).
    vs.view === 'summary' ? summaryPivot(filters, vs.by, vs.by2, today) : null,
    vs.view === 'chart' ? chartData(filters, vs.by, vs.by2, today) : null,
    // The list with chosen columns: this page of records, with exactly the downloads' values.
    gridFields ? recordsForDownload(filters, { sort: vs.sort, fields: gridFields, extra: ['id', 'slug', 'auto_published', 'source_types'], limit: PAGE_SIZE, offset: (vs.page - 1) * PAGE_SIZE }) : null,
    listReleases(1),
    trending ? chartData({ ...filters, from: trendFrom, to: trendTo }, trendGrain, null, today) : null,
    // The types count the same dates as the columns beside them.
    trending ? countsByType({ ...filters, from: trendFrom, to: trendTo }) : null,
  ])
  if (listing && result.page !== vs.page && result.total > 0) redirect(explorePath(filters, { ...vs, page: result.page }))

  const base = { ...vs, page: 1 }
  const active = chips(filters, vs, today)
  // Filters set in the "More filters" sheet: its button counts them, and they show as chips under the row.
  const sheetChips = active.filter((c) => !['q', 'dates'].includes(c.key) && !c.key.startsWith('type-') && !(c.key.startsWith('state-') && filters.state.length === 1))
  const sheetCount = sheetChips.filter((c) => !c.key.startsWith('state-') && !c.key.startsWith('type-')).length
  const includesV1 = filters.v.includes('V1')
  const noun = includesV1 ? 'record' : 'verified record'
  const first = result.total ? (result.page - 1) * result.pageSize + 1 : 0
  const last = Math.min(result.page * result.pageSize, result.total)
  const focusName = focusCode ? (stateByCode(focusCode)?.name ?? focusCode) : null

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

  const trendTitle = trending
    ? trendGrain === 'year'
      ? 'Records per year'
      : !filters.from && !filters.to
        ? `Records per month, ${year}`
        : `Records per month, ${formatDateRange(trendFrom, trendTo)}`
    : ''
  const topTypes = trendTypes
    ? INCIDENT_TYPES.filter((t) => trendTypes[t] > 0)
        .sort((a, b) => trendTypes[b] - trendTypes[a])
        .slice(0, 5)
        .map((t) => ({ key: t, label: INCIDENT_TYPE_META[t].label, value: trendTypes[t], href: explorePath({ ...filters, from: trendFrom, to: trendTo, type: [t] }, { sort: vs.sort }) }))
    : []

  // The empty panel's heading says what to change; the count above it already says there is nothing.
  const datesSet = !!(filters.from || filters.to)
  const othersSet = active.some((c) => c.key !== 'dates')
  const tryInstead = datesSet ? (othersSet ? 'Try other dates or fewer filters' : 'Try other dates') : othersSet ? 'Try fewer filters' : 'No records yet'

  return (
    <main className="wrap page explore">
      <a href="#results-heading" className="skip-link pill pill-primary">
        Skip to results
      </a>
      <div className="page-head">
        <DatasetSwitch current="record" />
        <h1 className="t-display">Incidents and data</h1>
        <p className="t-lede">
          Every published record, by date, place and type. Filter, sort and chart them, and download exactly what you see, free, in the format you choose.
        </p>
        <WholeDataset />
      </div>

      <DismissMenus />
      <FilterSheet>
        <div className="no-print explore-controls">
          {/* Keyed by the filters, so after a link changes them the form shows the new values. */}
          <ExploreFilters key={canonical} filters={filters} view={vs} today={today} sheetCount={sheetCount} />
          {sheetChips.length ? (
            <ul aria-label="Active filters" className="chips">
              {sheetChips.map((c) => (
                <li key={c.key}>
                  <Link href={c.removeHref} className="chip" aria-label={`Remove filter: ${c.label}`}>
                    {c.label}
                    <X aria-hidden="true" />
                  </Link>
                </li>
              ))}
              <li>
                <Link href="/incidents" className="link link-sm">
                  Clear all filters
                </Link>
              </li>
            </ul>
          ) : null}
          <FilterDrawer>
            <FilterRail key={canonical} filters={filters} view={vs} />
          </FilterDrawer>
        </div>

        <div className="results">
          <div className="results-head">
            <h2 id="results-heading" tabIndex={-1} className="t-count outline-none" aria-live="polite">
              {result.total ? plural(result.total, noun) : `No ${noun}s`}
            </h2>
            <ViewTabs filters={filters} view={vs} />
          </div>
          {result.total ? (
            <div className="no-print tools">
              {listing ? <SortForm key={canonical} filters={filters} view={vs} /> : null}
              {listing ? <ColumnsChooser filters={filters} view={vs} /> : null}
              <ResultsActions filters={filters} view={vs} total={result.total} columns={exportColumns} citation={citation} link={viewUrl(filters, vs)} chart={chartFile} />
            </div>
          ) : null}

          <p className="print-only t-small">
            Filters: {active.length ? active.map((c) => c.label).join(' · ') : 'none (all published records)'}. Printed {formatDate(today)} from{' '}
            {absoluteUrl(canonical ? `/incidents?${canonical}` : '/incidents')}
          </p>

          {result.total === 0 && !(mapping && focusCode) ? (
            <EmptyResult />
          ) : summary ? (
            <SummaryPanel pivot={summary} filters={filters} view={vs} noun={noun} />
          ) : chart && chartFile ? (
            <ChartPanel model={chart.model} range={chart.pivot.range} spec={chartFile.spec} sprite={chartFile.sprite} fileName={chartFile.fileName} filters={filters} view={vs} noun={noun} />
          ) : mapping && byState ? (
            <MapView
              filters={filters}
              view={vs}
              byState={byState}
              mapCounts={focusCode && everyState ? { ...everyState, [focusCode]: byState[focusCode] ?? 0 } : byState}
              focus={
                focusCode && focusName
                  ? {
                      code: focusCode,
                      name: focusName,
                      drawn: !!stateShape(focusCode),
                      cities: focusData?.cities ?? [],
                      stateOnly: focusData?.stateOnly ?? 0,
                      sizeMax: Math.max(0, ...(everyCity?.cities ?? []).map((c) => c.count)),
                    }
                  : null
              }
            />
          ) : trending && trend ? (
            <TrendsView
              title={trendTitle}
              grain={trendGrain}
              periods={trend.model.x}
              types={topTypes}
              period={!filters.from && !filters.to ? `In ${year}` : formatDateRange(trendFrom, trendTo)}
              view={vs}
            />
          ) : (
            <div className="list-block">
              {gridFields && gridRows ? (
                <RecordGrid
                  fields={gridFields}
                  rows={gridRows}
                  caption={`Records ${formatNumber(first)} to ${formatNumber(last)} of ${formatNumber(result.total)}, with the chosen columns`}
                />
              ) : (
                <RecordList items={result.rows} query={filters.q} label={`Records ${formatNumber(first)} to ${formatNumber(last)} of ${formatNumber(result.total)}`} />
              )}
              <VerificationKey>
                {result.total > result.pageSize
                  ? `${formatNumber(first)}–${formatNumber(last)} of ${formatNumber(result.total)}`
                  : plural(result.total, 'record')}
                , {vs.sort === 'oldest' ? 'oldest first' : vs.sort === 'severity' ? 'most severe first' : 'newest first'}
              </VerificationKey>
              <Pagination page={result.page} pages={result.pages} hrefFor={(n) => explorePath(filters, { ...vs, page: n })} />
              <p className="t-small explore-note">
                {PAGE_SIZE} records per page, in a stable order, so a page number can be cited. Counts include single-source (V1) reports, each labelled,
                unless V1 is switched off under More filters. The downloads and the printable version include every matching record, not just this
                page.
              </p>
            </div>
          )}
        </div>
      </FilterSheet>
    </main>
  )

  /** No records: say so plainly, why that is not evidence, and offer only the ways out that apply. */
  function EmptyResult() {
    return (
      <section aria-labelledby="empty-heading" className="empty-result">
        <h3 id="empty-heading" className="t-panel">
          {focusName && !filters.q ? `No records in ${filters.city ? `${filters.city}, ` : ''}${focusName} for these filters` : filters.q ? `Nothing matches “${filters.q}”` : tryInstead}
        </h3>
        <p className="t-body">
          {filters.q ? 'Search looks in titles, summaries, places and case names. Check the spelling, or try a city or case name. ' : ''}
          The Record lists only incidents with published sources, so an empty result is not evidence that nothing happened.
        </p>
        <p className="empty-actions">
          {filters.q ? (
            <Link href={explorePath({ ...filters, q: null }, base)} className="pill pill-outline">
              Clear search
            </Link>
          ) : null}
          {filters.from || filters.to ? (
            <Link href={explorePath({ ...filters, from: null, to: null }, base)} className="pill pill-outline">
              Show all dates
            </Link>
          ) : null}
          {!includesV1 ? (
            <Link href={explorePath({ ...filters, v: [...DEFAULT_EXPLORE_LEVELS] }, base)} className="pill pill-outline">
              Include single-source (V1) reports
            </Link>
          ) : null}
          {active.length > 1 ? (
            <Link href="/incidents" className="link link-sm">
              Clear all filters
            </Link>
          ) : null}
          <Link href="/report" className="link link-sm">
            Report an incident
          </Link>
        </p>
      </section>
    )
  }
}
