import Link from 'next/link'
import type { ReactNode } from 'react'
import {
  LEGAL_STATUSES,
  LEGAL_STATUS_META,
  OFFICIAL_FINDINGS,
  OFFICIAL_FINDING_META,
  PERPETRATOR_TYPES,
  PERPETRATOR_TYPE_META,
  SEVERITIES,
  SEVERITY_META,
  SOURCE_TYPES,
  SOURCE_TYPE_META,
  TARGET_TYPES,
  TARGET_TYPE_META,
  YES_NO_UNKNOWN,
  YES_NO_UNKNOWN_META,
} from '@/db/enums'
import { EMPTY_FILTERS, explorePath, serializeFilters, type Filters, type ViewState } from '@/lib/filters'

function Group({ legend, open, children }: { legend: string; open: boolean; children: ReactNode }) {
  return (
    <details open={open} className="disclosure">
      <summary>{legend}</summary>
      <fieldset className="choices disclosure-body sheet-group">
        <legend className="sr-only">{legend}</legend>
        {children}
      </fieldset>
    </details>
  )
}

function Checks<T extends string | number>({ name, values, checked, label }: { name: string; values: readonly T[]; checked: readonly T[]; label: (v: T) => string }) {
  return (
    <div>
      {values.map((v) => {
        const id = `f-${name}-${v}`
        return (
          <label key={String(v)} htmlFor={id} className="option top">
            <input id={id} type="checkbox" name={name} value={String(v)} defaultChecked={checked.includes(v)} />
            <span>{label(v)}</span>
          </label>
        )
      })}
    </div>
  )
}

/**
 * The rest of Explore's filters, in the "More filters" sheet: a plain GET
 * form, so it works without JavaScript and every result has an address.
 * Search, dates, places and types are set in the row above the results; this
 * form carries them along.
 */
export function FilterRail({ filters, view }: { filters: Filters; view: ViewState }) {
  return (
    <form method="get" action="/incidents" aria-label="More filters" className="sheet-form">
      {/* The view as it is: sort, list or counts, grouping and chosen columns. */}
      {[...new URLSearchParams(serializeFilters(EMPTY_FILTERS, { ...view, page: 1 })).entries()].map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      {filters.q ? <input type="hidden" name="q" value={filters.q} /> : null}
      {filters.from ? <input type="hidden" name="from" value={filters.from} /> : null}
      {filters.to ? <input type="hidden" name="to" value={filters.to} /> : null}
      {filters.state.length ? <input type="hidden" name="state" value={filters.state.join(',')} /> : null}
      {filters.type.length ? <input type="hidden" name="type" value={filters.type.join(',')} /> : null}

      <div className="sheet-groups">
        <Group legend="City" open={!!filters.city}>
          <div className="field">
            <label htmlFor="f-city" className="field-label">
              City or town
            </label>
            <p id="f-city-hint" className="field-hint">
              Choose the state under Where first, then type a city in it.
            </p>
            <input id="f-city" name="city" type="text" defaultValue={filters.city ?? ''} className="box" autoComplete="address-level2" aria-describedby="f-city-hint" />
          </div>
        </Group>

        <Group legend="Target" open={filters.target.length > 0}>
          <Checks name="target" values={TARGET_TYPES} checked={filters.target} label={(t) => TARGET_TYPE_META[t].label} />
        </Group>

        <Group legend="Severity" open={filters.severity.length > 0}>
          <Checks name="sev" values={SEVERITIES} checked={filters.severity} label={(s) => `${s}, ${SEVERITY_META[s].label.toLowerCase()}`} />
        </Group>

        <Group legend="Verification" open={true}>
          <p className="field-hint">
            All three levels are included unless you choose otherwise; single-source reports are labelled.{' '}
            <Link href="/methodology#verification">How records are verified</Link>
          </p>
          <Checks
            name="v"
            values={['3', '2', '1'] as const}
            checked={filters.v.map((v) => v.slice(1) as '1' | '2' | '3')}
            label={(v) => (v === '3' ? 'Confirmed by authorities (V3)' : v === '2' ? 'Independently reported (V2)' : 'Single source (V1)')}
          />
        </Group>

        <Group legend="Legal status" open={filters.status.length > 0 || filters.hc.length > 0 || filters.finding.length > 0}>
          <Checks name="status" values={LEGAL_STATUSES} checked={filters.status} label={(s) => LEGAL_STATUS_META[s].label} />
          <p className="field-label sheet-sublabel">Hate-crime charge filed</p>
          <Checks name="hc" values={YES_NO_UNKNOWN} checked={filters.hc} label={(h) => YES_NO_UNKNOWN_META[h].label} />
          <p className="field-label sheet-sublabel">Official bias finding</p>
          <Checks name="finding" values={OFFICIAL_FINDINGS} checked={filters.finding} label={(x) => OFFICIAL_FINDING_META[x].label} />
        </Group>

        <Group legend="Perpetrator" open={filters.perp.length > 0}>
          <Checks name="perp" values={PERPETRATOR_TYPES} checked={filters.perp} label={(p) => PERPETRATOR_TYPE_META[p].label} />
        </Group>

        <Group legend="Source type" open={filters.source.length > 0}>
          <Checks name="src" values={SOURCE_TYPES} checked={filters.source} label={(s) => SOURCE_TYPE_META[s].label} />
        </Group>
      </div>

      <div className="sheet-actions">
        <button type="submit" className="pill pill-primary">
          Apply filters
        </button>
        {/* Resets only what is set here: search, dates, places and types belong to the row above the results. */}
        <Link href={explorePath({ q: filters.q, from: filters.from, to: filters.to, state: filters.state, type: filters.type }, { ...view, page: 1 })} className="link link-sm">
          Reset<span className="sr-only"> these filters</span>
        </Link>
      </div>
    </form>
  )
}
