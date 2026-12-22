import { BookMarked, ChevronDown, Copy, Download, FileJson, FileSpreadsheet, FileText, Link2, MapPin, Printer, Quote, Sheet } from 'lucide-react'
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
    <div role="group" aria-label={title} className="grid gap-1">
      <p className="kicker px-3 pt-2">{title}</p>
      {children}
    </div>
  )
}

/** A download whose full name starts with its visible words, so speech input can say what it sees. */
function File({ href, icon, label, name }: { href: string; icon: ReactNode; label: string; name?: string }) {
  return (
    <a href={href} className="menu-item" download aria-label={name}>
      {icon}
      {label}
    </a>
  )
}

/**
 * The results bar's actions: one Export menu for exactly what the view shows
 * (the records with the chosen columns, in the list's order; the summary; the
 * chart), a Cite menu and Copy link. Menus are <details>, so they open
 * without JavaScript; Copy and the chart images need it and are hidden without.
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
  const icon = (I: typeof Download) => <I aria-hidden="true" size={16} />
  return (
    <div className="no-print flex flex-wrap items-center gap-1.5">
      <details className="results-menu relative">
        <summary className="btn btn-secondary btn-sm list-none">
          <Download aria-hidden="true" />
          Export
          <ChevronDown aria-hidden="true" />
        </summary>
        <div className="glass-strong results-menu-sheet max-h-[75dvh] overflow-y-auto">
          {view.view === 'summary' ? (
            <Group title="This summary">
              <File href={href('summary-csv')} icon={icon(FileText)} label="Table as shown (CSV)" />
              <File href={href('summary-tidy-csv')} icon={icon(FileText)} label="Tidy, one row per group (CSV)" />
              <File href={href('summary-xlsx')} icon={icon(Sheet)} label="Excel (.xlsx)" name="Excel (.xlsx) file of this summary" />
            </Group>
          ) : null}
          {view.view === 'chart' && chart ? (
            <Group title="This chart">
              <ChartDownloads spec={chart.spec} sprite={chart.sprite} fileName={chart.fileName} />
              <File href={href('chart-csv')} icon={icon(FileText)} label="Its numbers (CSV)" />
            </Group>
          ) : null}
          <Group title={`${plural(total, 'record')}, ${view.fields ? plural(columns, 'column') : 'every column'}`}>
            <File href={href(null)} icon={icon(FileText)} label="CSV" name="CSV file of these incidents" />
            <File href={href('xlsx')} icon={icon(Sheet)} label="Excel (.xlsx)" name="Excel (.xlsx) file of these incidents" />
            <File href={href('json')} icon={icon(FileJson)} label="JSON" name="JSON file of these incidents" />
            <File href={href('geojson')} icon={icon(MapPin)} label="GeoJSON (map points)" />
            <File href={href('bib')} icon={icon(BookMarked)} label="Citations (BibTeX)" />
            <File href={href('ris')} icon={icon(BookMarked)} label="Citations (RIS)" />
          </Group>
          <Group title="More">
            <File href={qs ? `/incidents/download/states?${qs}` : '/incidents/download/states'} icon={icon(FileSpreadsheet)} label="Totals by state (CSV)" />
            {isCountView(view.view) ? (
              <PrintButton className="menu-item js-only" label="Print this page or save as PDF" />
            ) : (
              <Link href={qs ? `/incidents/print?${qs}` : '/incidents/print'} className="menu-item">
                <Printer aria-hidden="true" size={16} /> Print or save as PDF
              </Link>
            )}
          </Group>
          <p className="px-3 pt-2 pb-1 text-xs text-muted">
            Excel, JSON, GeoJSON and citation files carry where they came from: this view’s link, the date, the data set’s version and the license.
          </p>
        </div>
      </details>

      <details className="results-menu relative">
        <summary className="btn btn-secondary btn-sm list-none">
          <Quote aria-hidden="true" />
          Cite
          <ChevronDown aria-hidden="true" />
        </summary>
        <div className="glass-strong results-menu-sheet p-3">
          <p className="kicker">Cite this view</p>
          <p className="mt-2 text-sm [overflow-wrap:anywhere]">{citation}</p>
          <p className="mt-2 flex flex-wrap items-center gap-2">
            <CopyButton text={citation} label="Copy citation" className="btn btn-secondary btn-sm" icon={<Copy aria-hidden="true" />} />
            <a href={citationHref('bib', filters, view)} className="btn btn-quiet btn-sm" download>
              BibTeX
            </a>
            <a href={citationHref('ris', filters, view)} className="btn btn-quiet btn-sm" download>
              RIS
            </a>
          </p>
          <label htmlFor="view-link" className="label mt-3">
            Link to this view
          </label>
          <input id="view-link" readOnly value={link} className="control text-sm" />
        </div>
      </details>

      <CopyButton text={link} label="Copy link" className="btn btn-secondary btn-sm" icon={<Link2 aria-hidden="true" />} />
    </div>
  )
}
