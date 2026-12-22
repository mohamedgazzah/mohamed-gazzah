import { serializeFilters, type Filters, type ViewState } from '@/lib/filters'
import { GROUP_CHOICES, GROUP_FIELDS, type GroupKey } from '@/lib/grouping'

/** Splitting a chart by month or quarter would make dozens of panels: years at most. */
const NO_CHART_SPLIT: readonly GroupKey[] = ['month', 'quarter']

function Options({ exclude = [] }: { exclude?: readonly GroupKey[] }) {
  return GROUP_CHOICES.map((g) => (
    <optgroup key={g.label} label={g.label}>
      {g.keys
        .filter((k) => !exclude.includes(k))
        .map((k) => (
          <option key={k} value={k}>
            {GROUP_FIELDS[k].label}
          </option>
        ))}
    </optgroup>
  ))
}

/**
 * What the summary counts by (rows, and columns for a cross-tab), or what a
 * chart shows and splits by. A GET form, so it works without JavaScript and
 * every choice is a URL; the other filters and the columns ride along.
 */
export function GroupControls({ filters, view, mode }: { filters: Filters; view: ViewState; mode: 'summary' | 'chart' }) {
  const carry = [...new URLSearchParams(serializeFilters(filters, { ...view, page: 1 })).entries()].filter(([k]) => k !== 'by' && k !== 'by2')
  const id = `group-${mode}`
  return (
    <form method="get" action="/incidents" className="group-controls no-print" aria-label={mode === 'summary' ? 'Summary table settings' : 'Chart settings'}>
      {carry.map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <label htmlFor={`${id}-by`} className="f-line group-control">
        {mode === 'summary' ? 'Count by' : 'Chart by'}
        <select id={`${id}-by`} name="by" defaultValue={view.by} className="line-input">
          <Options />
        </select>
      </label>
      <label htmlFor={`${id}-by2`} className="f-line group-control">
        {mode === 'summary' ? 'Then by (columns)' : 'Split by'}
        <select id={`${id}-by2`} name="by2" defaultValue={view.by2 ?? ''} className="line-input">
          <option value="">Nothing</option>
          {/* A split already in the address stays selectable, so the control shows what the chart draws. */}
          <Options exclude={mode === 'chart' ? NO_CHART_SPLIT.filter((k) => k !== view.by2) : []} />
        </select>
      </label>
      <button type="submit" className="pill pill-outline group-apply">
        Show
      </button>
    </form>
  )
}
