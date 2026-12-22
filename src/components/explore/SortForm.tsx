import { SORTS, SORT_LABELS, serializeFilters, type Filters, type ViewState } from '@/lib/filters'
import { AutoSubmitForm } from './AutoSubmitForm'

/** The list's order, newest first unless chosen otherwise. Applies at once, like the filters. */
export function SortForm({ filters, view }: { filters: Filters; view: ViewState }) {
  const carry = [...new URLSearchParams(serializeFilters(filters, { ...view, page: 1 })).entries()].filter(([k]) => k !== 'sort')
  return (
    <AutoSubmitForm className="sort-form" label="Sort the records">
      {carry.map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <label htmlFor="f-sort" className="sort-label">
        Sort
        <select id="f-sort" name="sort" defaultValue={view.sort} className="line-input sort-select">
          {SORTS.map((s) => (
            <option key={s} value={s}>
              {SORT_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      <noscript>
        <button type="submit" className="link link-sm">
          Apply
        </button>
      </noscript>
    </AutoSubmitForm>
  )
}
