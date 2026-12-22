import Link from 'next/link'
import type { ReactNode } from 'react'
import { CopyButton } from '@/components/CopyButton'
import { PrintButton } from '@/components/PrintButton'
import type { ChartSpec } from '@/lib/chart-svg'
import { citationHref, downloadHref } from '@/lib/explore-links'
import { isCountView, serializeFilters, type Filters, type ViewState } from '@/lib/filters'
import { plural } from '@/lib/format'
import { ChartDownloads } from './ChartDownloads'

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="menu-group">
      <p className="menu-group-title">{title}</p>
      {children}
    </div>
  )
}

/** A download whose full name starts with its visible words, so speech input can say what it sees. */
function File({ href, label, name }: { href: string; label: string; name?: string }) {
  return (
    <a href={href} className="menu-item" download aria-label={name}>
      {label}
    </a>
  )
}

/**
 * The research tools over the results: one Export menu for exactly what the
 * view shows (the records with the chosen columns, in the list's order; the
 * summary; the chart), Cite this view and Copy link. Menus are <details>, so
 * they open without JavaScript; Copy and the chart images need it and are
 * hidden without.
 */
export function ResultsActions({
  filters,
  view,
  total,
  columns,
  citation,
  link,
  chart,
}: {
  filters: Filters
  view: ViewState
  total: number
  columns: number
  citation: string
  link: string
  chart?: { spec: ChartSpec; sprite: string; fileName: string } | null
}) {
  const href = (format: string | null) => downloadHref(format, filters, view)
  const qs = serializeFilters(filters)
  return (
    <>
      <details className="tool-menu">
        <summary className="link link-sm">Export</summary>
        <div className="menu-panel">
          {view.view === 'summary' ? (
            <Group title="This summary">
              <File href={href('summary-csv')} label="Table as shown (CSV)" />
              <File href={href('summary-tidy-csv')} label="Tidy, one row per group (CSV)" />
              <File href={href('summary-xlsx')} label="Excel (.xlsx)" name="Excel (.xlsx) file of this summary" />
            </Group>
          ) : null}
          {view.view === 'chart' && chart ? (
            <Group title="This chart">
              <ChartDownloads spec={chart.spec} sprite={chart.sprite} fileName={chart.fileName} />
              <File href={href('chart-csv')} label="Its numbers (CSV)" />
            </Group>
          ) : null}
          <Group title={`${plural(total, 'record')}, ${view.fields ? plural(columns, 'column') : 'every column'}`}>
            <File href={href(null)} label="CSV" name="CSV file of these incidents" />
            <File href={href('xlsx')} label="Excel (.xlsx)" name="Excel (.xlsx) file of these incidents" />
            <File href={href('json')} label="JSON" name="JSON file of these incidents" />
            <File href={href('geojson')} label="GeoJSON (map points)" />
            <File href={href('bib')} label="Citations (BibTeX)" />
            <File href={href('ris')} label="Citations (RIS)" />
          </Group>
          <Group title="More">
            <File href={qs ? `/incidents/download/states?${qs}` : '/incidents/download/states'} label="Totals by state (CSV)" />
            {isCountView(view.view) ? (
              <PrintButton className="menu-item js-only" label="Print this page or save as PDF" />
            ) : (
              <Link href={qs ? `/incidents/print?${qs}` : '/incidents/print'} className="menu-item">
                Print or save as PDF
              </Link>
            )}
          </Group>
          <p className="menu-note">
            Excel, JSON, GeoJSON and citation files carry where they came from: this view’s link, the date, the data set’s version and the license.
          </p>
        </div>
      </details>

      <details className="tool-menu">
        <summary className="link link-sm">Cite this view</summary>
        <div className="menu-panel">
          <p className="menu-citation">{citation}</p>
          <p className="menu-links">
            <CopyButton text={citation} label="Copy citation" className="link link-sm" />
            <a href={citationHref('bib', filters, view)} className="link link-sm" download>
              BibTeX
            </a>
            <a href={citationHref('ris', filters, view)} className="link link-sm" download>
              RIS
            </a>
          </p>
          <label htmlFor="view-link" className="f-line">
            Link to this view
            <input id="view-link" readOnly value={link} className="line-input" />
          </label>
        </div>
      </details>

      <CopyButton text={link} label="Copy link" className="link link-sm" />
    </>
  )
}
