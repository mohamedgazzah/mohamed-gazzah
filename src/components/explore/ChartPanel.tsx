import { FileSpreadsheet } from 'lucide-react'
import { BarList } from '@/components/charts/BarList'
import { ChartTips } from '@/components/charts/ChartTips'
import { MiniMap } from '@/components/charts/MiniMap'
import { PeriodColumns } from '@/components/charts/PeriodColumns'
import { StateMap } from '@/components/charts/StateMap'
import { mapClasses } from '@/lib/choropleth'
import type { ChartSpec } from '@/lib/chart-svg'
import { chartNotes, chartTitle } from '@/lib/chart-spec'
import { downloadHref, recordsHref } from '@/lib/explore-links'
import type { Filters, ViewState } from '@/lib/filters'
import { plural } from '@/lib/format'
import { GROUP_FIELDS, narrowFilters, type Grain } from '@/lib/grouping'
import type { Axis, ChartModel, Pivot } from '@/lib/pivot'
import { ChartDownloads } from './ChartDownloads'
import { CountTable } from './CountTable'
import { GroupControls } from './GroupControls'

/** The records behind one bar or column of one series. */
function seriesHref(m: ChartModel, x: Axis, seriesKey: string, seriesLabel: string, view: ViewState): string | null {
  if (!x.filters || !m.by2) return null
  const both = narrowFilters(m.by2, seriesKey, x.filters, seriesLabel)
  return both ? recordsHref(both, view) : null
}

/**
 * A chart of the filtered records: over time (month, quarter or year), by
 * category, or by state on the map, drawn on the server from the URL. A
 * split shows one small panel per value of the second field (six at most,
 * then "Other"), all on one scale, after a panel of all records. The numbers
 * are in a table under it; PNG and SVG downloads are drawn in the browser.
 */
export function ChartPanel({
  model,
  range,
  spec,
  sprite,
  fileName,
  filters,
  view,
  noun,
}: {
  model: ChartModel
  range: Pivot['range']
  spec: ChartSpec
  sprite: string
  fileName: string
  filters: Filters
  view: ViewState
  noun: string
}) {
  const title = chartTitle(model, noun)
  const by = GROUP_FIELDS[model.by]
  const split = model.series.length > 0
  const seriesMax = Math.max(0, ...model.series.flatMap((s) => s.values))
  const xHref = (x: Axis) => (x.filters ? recordsHref(x.filters, view) : null)
  const grain = model.kind === 'time' ? (model.by as Grain) : null

  const columns = (values: number[], hrefs: (string | null)[], opts: { scaleMax?: number; compact?: boolean; labelLatest?: boolean } = {}) => (
    <PeriodColumns
      grain={grain!}
      bars={model.x.map((x, i) => ({ key: x.key, label: x.label, count: values[i]!, href: hrefs[i]!, partial: x.partial }))}
      {...opts}
    />
  )
  const bars = (values: number[], hrefs: (string | null)[], label: string, scaleMax?: number) => (
    <BarList rows={model.x.map((x, i) => ({ key: x.key, label: x.short, value: values[i]!, href: hrefs[i] ?? undefined }))} label={label} noun="records" scaleMax={scaleMax} scroll={false} />
  )
  const counts = (values: number[]) => Object.fromEntries(model.x.map((x, i) => [x.key, values[i]!]))
  const shared = mapClasses(seriesMax)

  const all =
    model.kind === 'time' ? (
      columns(
        model.x.map((x) => x.total),
        model.x.map(xHref),
      )
    ) : model.kind === 'bars' ? (
      bars(model.x.map((x) => x.total), model.x.map(xHref), `${title}: all records`)
    ) : (
      <StateMap counts={counts(model.x.map((x) => x.total))} stateHref={(code) => recordsHref({ ...filters, state: [code], city: null }, view)} noun="record" />
    )

  const notes = chartNotes(model, range)
  return (
    <section id="chart" aria-labelledby="chart-heading" className="count-card mt-6">
      <h3 id="chart-heading" className="text-xl leading-tight">
        {title}
      </h3>
      <GroupControls key={`${view.by}-${view.by2}`} filters={filters} view={view} mode="chart" />
      <figure className="mt-5" aria-labelledby="chart-heading">
        <p className="sr-only">
          {model.kind === 'map' ? 'A map of the United States shaded by the number of records in each state.' : `A chart of records by ${by.noun}.`}
          {split ? ` One panel for all records, then one for each ${GROUP_FIELDS[model.by2!].noun}.` : ''} The numbers are in the table after the chart.
        </p>
        {split ? <h4 className="chart-panel-title">All records <span className="text-muted">{plural(model.total, 'record')}</span></h4> : null}
        {all}
        {split ? (
          <>
            {model.kind === 'map' ? <MapLegend classes={shared} /> : null}
            <ul className="chart-panels" aria-label={`By ${GROUP_FIELDS[model.by2!].noun}, on one scale`}>
              {model.series.map((s) => {
                const hrefs = model.x.map((x) => seriesHref(model, x, s.key, s.label, view))
                return (
                  <li key={s.key} className="chart-panel">
                    <h4 className="chart-panel-title">
                      {s.short} <span className="text-muted">{plural(s.total, 'record')}</span>
                    </h4>
                    {model.kind === 'time'
                      ? columns(s.values, hrefs, { scaleMax: seriesMax, compact: true, labelLatest: false })
                      : model.kind === 'bars'
                        ? bars(s.values, model.x.map(() => null), `${s.short}`, seriesMax)
                        : (
                          <ChartTips>
                            <MiniMap counts={counts(s.values)} classes={shared} />
                          </ChartTips>
                        )}
                  </li>
                )
              })}
            </ul>
          </>
        ) : null}
      </figure>

      <p className="no-print chart-downloads mt-4">
        <span className="text-sm font-semibold">Download this chart:</span>
        <ChartDownloads spec={spec} sprite={sprite} fileName={fileName} className="btn btn-quiet btn-sm" />
        <a href={downloadHref('chart-csv', filters, view)} className="btn btn-quiet btn-sm" download>
          <FileSpreadsheet aria-hidden="true" size={16} />
          Its numbers (CSV)
        </a>
      </p>

      {notes.length ? (
        <ul className="mt-3 max-w-[80ch] space-y-1 text-sm text-muted">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}

      <details className="mt-4">
        <summary className="chart-table-summary">The numbers in this chart, as a table</summary>
        <div className="mt-3">
          <CountTable
            caption={`${title}: the numbers`}
            corner={by.label}
            columns={[{ key: '__all', label: 'All records' }, ...model.series.map((s) => ({ key: s.key, label: s.short }))]}
            rows={model.x.map((x, i) => ({
              key: x.key,
              label: x.label,
              partial: x.partial,
              cells: [{ n: x.total, href: xHref(x) }, ...model.series.map((s) => ({ n: s.values[i]!, href: seriesHref(model, x, s.key, s.label, view) }))],
            }))}
            total={{ key: '__total', label: 'Total', cells: [{ n: model.total, href: recordsHref(filters, view) }, ...model.series.map((s) => ({ n: s.total, href: s.filters ? recordsHref(s.filters, view) : null }))] }}
            tabColumn={0}
            totalColumn={0}
          />
        </div>
      </details>
    </section>
  )
}

/** The key for split maps: the classes every series panel shares. */
function MapLegend({ classes }: { classes: ReturnType<typeof mapClasses> }) {
  return (
    <p className="map-legend mt-4">
      <span className="font-semibold">Each panel below, records per state</span>
      <span className="legend-key">
        <span className="swatch map-fill-0" aria-hidden="true" />
        None
      </span>
      {classes.map((c) => (
        <span key={c.label} className="legend-key tabular">
          <span className={`swatch map-fill-${c.step}`} aria-hidden="true" />
          {c.label}
        </span>
      ))}
    </p>
  )
}
