import Link from 'next/link'
import { explorePath, isListView, type Filters, type ViewState } from '@/lib/filters'

/**
 * The same filtered records as a list, on the map, as trends, as a summary
 * table or as a chart. Plain links, so each view is an address; the summary
 * and chart share their grouping (`by`, `by2`), so switching between them
 * keeps it.
 */
export function ViewTabs({ filters, view }: { filters: Filters; view: ViewState }) {
  const list = view.view === 'cards' ? 'cards' : 'table'
  const tabs = [
    { key: 'list', label: 'List', href: explorePath(filters, { ...view, view: list, page: 1 }), current: isListView(view.view) },
    { key: 'map', label: 'Map', href: explorePath(filters, { ...view, view: 'map', page: 1 }), current: view.view === 'map' },
    { key: 'trends', label: 'Trends', href: explorePath(filters, { ...view, view: 'trends', page: 1 }), current: view.view === 'trends' },
    { key: 'summary', label: 'Summary', href: explorePath(filters, { ...view, view: 'summary', page: 1 }), current: view.view === 'summary' },
    { key: 'chart', label: 'Chart', href: explorePath(filters, { ...view, view: 'chart', page: 1 }), current: view.view === 'chart' },
  ]
  return (
    <nav aria-label="View" className="no-print view-tabs">
      {tabs.map(({ key, label, href, current }) => (
        <Link key={key} href={href} aria-current={current ? 'page' : undefined} scroll={false}>
          {label}
        </Link>
      ))}
    </nav>
  )
}
