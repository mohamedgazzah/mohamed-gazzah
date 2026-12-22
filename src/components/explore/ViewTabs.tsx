import { ChartColumn, List, Sigma } from 'lucide-react'
import Link from 'next/link'
import { explorePath, isCountView, type Filters, type ViewState } from '@/lib/filters'

/**
 * Records, a summary table or a chart of the same filtered records. Plain
 * links, so each is a URL; the summary and chart share their grouping
 * (`by`, `by2`), so switching between them keeps it.
 */
export function ViewTabs({ filters, view }: { filters: Filters; view: ViewState }) {
  const records = view.view === 'cards' ? 'cards' : 'table'
  const tabs = [
    { key: 'records', label: 'Records', Icon: List, href: explorePath(filters, { ...view, view: records, page: 1 }), current: !isCountView(view.view) },
    { key: 'summary', label: 'Summary', Icon: Sigma, href: explorePath(filters, { ...view, view: 'summary', page: 1 }), current: view.view === 'summary' },
    { key: 'chart', label: 'Chart', Icon: ChartColumn, href: explorePath(filters, { ...view, view: 'chart', page: 1 }), current: view.view === 'chart' },
  ]
  return (
    <nav aria-label="Show the results as" className="no-print view-tabs mt-4">
      <span className="segmented">
        {tabs.map(({ key, label, Icon, href, current }) => (
          <Link key={key} href={href} aria-current={current ? 'page' : undefined} scroll={false}>
            <Icon aria-hidden="true" />
            {label}
          </Link>
        ))}
      </span>
    </nav>
  )
}
