import { INCIDENT_TYPES, INCIDENT_TYPE_META } from '@/db/enums'
import { activePreset, datePresets, serializeFilters, type Filters, type ViewState } from '@/lib/filters'
import { BACKFILL_FROM } from '@/lib/inclusion'
import { US_STATES, stateByCode } from '@/lib/states'
import { AutoSubmitForm } from './AutoSubmitForm'
import { FilterSheetButton } from './FilterDrawer'

/** Hidden inputs that carry every filter and the view, except the ones this form sets itself. */
function Carry({ filters, view, except }: { filters: Filters; view: ViewState; except: string[] }) {
  const params = new URLSearchParams(serializeFilters(filters, { ...view, page: 1 }))
  return (
    <>
      {[...params.entries()]
        .filter(([k]) => !except.includes(k))
        .map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
    </>
  )
}

/**
 * The filters people reach for first, in one row: search, when, where and
 * the incident type, then "More filters" for the rest. Choosing applies at
 * once (AutoSubmitForm); several states or types chosen elsewhere show as one
 * choice, so the select never drops them. "Custom range" opens two date
 * fields under the row.
 */
export function ExploreFilters({ filters, view, today, sheetCount }: { filters: Filters; view: ViewState; today: string; sheetCount: number }) {
  const preset = activePreset(filters, today)
  const when = preset ? preset.key : 'custom'
  const stateValue = filters.state.join(',')
  const typeValue = filters.type.join(',')
  return (
    <AutoSubmitForm className="filters" label="Filter the records" role="search">
      <Carry filters={filters} view={view} except={['q', 'from', 'to', 'state', 'type']} />
      <input type="hidden" name="was_state" value={stateValue} />
      <label htmlFor="f-q" className="col f-line f-search">
        Search
        <input id="f-q" name="q" type="search" defaultValue={filters.q ?? ''} placeholder="Place, case or words" className="line-input" aria-describedby="f-q-hint" />
      </label>
      {/* Outside the label, so it is the field's description and not part of its name. */}
      <span id="f-q-hint" className="sr-only">
        Searches titles, summaries, places and case names. Small typos are fine.
      </span>
      <label htmlFor="f-when" className="col f-line f-select">
        When
        <select id="f-when" name="when" defaultValue={when} className="line-input">
          {datePresets(today).map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
          <option value="custom">Custom range</option>
        </select>
      </label>
      <label htmlFor="f-where" className="col f-line f-select">
        Where
        <select id="f-where" name="state" defaultValue={stateValue} className="line-input">
          <option value="">All states</option>
          {filters.state.length > 1 ? <option value={stateValue}>{filters.state.map((s) => stateByCode(s)?.name ?? s).join(', ')}</option> : null}
          {US_STATES.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label htmlFor="f-type" className="col f-line f-select">
        Type
        <select id="f-type" name="type" defaultValue={typeValue} className="line-input">
          <option value="">All types</option>
          {filters.type.length > 1 ? <option value={typeValue}>{filters.type.map((t) => INCIDENT_TYPE_META[t].label).join(', ')}</option> : null}
          {INCIDENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {INCIDENT_TYPE_META[t].label}
            </option>
          ))}
        </select>
      </label>
      <FilterSheetButton activeCount={sheetCount} />
      <noscript>
        <button type="submit" className="pill pill-outline">
          Apply
        </button>
      </noscript>
      {/* Shown while "Custom range" is chosen (CSS, so it works without JavaScript). */}
      <div className="custom-range">
        <label className="f-line">
          From
          <input name="from" type="date" min={BACKFILL_FROM} max={today} defaultValue={filters.from ?? ''} className="line-input" />
        </label>
        <label className="f-line">
          To
          <input name="to" type="date" min={BACKFILL_FROM} max={today} defaultValue={filters.to ?? ''} className="line-input" />
        </label>
        <button type="submit" className="pill pill-outline">
          Apply dates
        </button>
      </div>
    </AutoSubmitForm>
  )
}
