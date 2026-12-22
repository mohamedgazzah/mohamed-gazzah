import { ChevronDown, Columns3 } from 'lucide-react'
import Link from 'next/link'
import { EXPORT_FIELDS } from '@/lib/dictionary'
import { KEY_FIELDS } from '@/lib/explore-params'
import { explorePath, serializeFilters, type Filters, type ViewState } from '@/lib/filters'

/** Columns in groups, by name; a column added to the dictionary later lands in "Other". */
const GROUPS: { label: string; columns: string[] }[] = [
  { label: 'Record', columns: ['id', 'slug', 'title', 'summary', 'methodology_version', 'is_demo'] },
  { label: 'Date', columns: ['date_start', 'date_end', 'date_precision'] },
  { label: 'Place', columns: ['state_code', 'state_fips', 'county_fips', 'city', 'lat', 'lng', 'map_lat', 'map_lng', 'location_precision'] },
  { label: 'Incident', columns: ['incident_types', 'target_type', 'target_attributes', 'severity', 'deaths', 'injuries', 'property_damage', 'bias_indicators', 'tags'] },
  { label: 'Perpetrator', columns: ['perpetrator_type', 'perpetrator_count', 'perpetrator_names'] },
  {
    label: 'Verification and legal',
    columns: [
      'verification_level',
      'auto_published',
      'single_editor_review',
      'legal_status',
      'hate_crime_charged',
      'agencies_involved',
      'case_ids',
      'legal_events',
      'cases',
      'statements',
    ],
  },
  { label: 'Sources', columns: ['source_types', 'source_count', 'sources', 'related_incident_ids'] },
  { label: 'Publication', columns: ['change_log', 'created_at', 'published_at', 'updated_at'] },
]

function grouped(): { label: string; columns: string[] }[] {
  const all = EXPORT_FIELDS.map((f) => f.column)
  const placed = new Set(GROUPS.flatMap((g) => g.columns))
  const groups = GROUPS.map((g) => ({ ...g, columns: g.columns.filter((c) => all.includes(c)) }))
  const other = all.filter((c) => !placed.has(c))
  return [...groups, ...(other.length ? [{ label: 'Other', columns: other }] : [])].filter((g) => g.columns.length)
}

/**
 * Which columns the table shows and every records download carries
 * (`fields=`). A GET form of checkboxes, so it works without JavaScript; with
 * none ticked the table keeps its usual layout and downloads carry every
 * column.
 */
export function ColumnsChooser({ filters, view }: { filters: Filters; view: ViewState }) {
  // Choosing columns shows them: the form opens the table view, whatever list it was sent from.
  const carry = [...new URLSearchParams(serializeFilters(filters, { ...view, page: 1 })).entries()].filter(([k]) => k !== 'fields' && k !== 'view')
  const chosen = new Set(view.fields ?? [])
  const keyHref = explorePath(filters, { ...view, view: 'table', fields: [...KEY_FIELDS], page: 1 })
  const usualHref = explorePath(filters, { ...view, fields: null, page: 1 })
  return (
    <details className="no-print results-menu columns-menu relative">
      <summary className="btn btn-secondary btn-sm list-none">
        <Columns3 aria-hidden="true" />
        Columns{view.fields ? ` (${view.fields.length})` : ''}
        <ChevronDown aria-hidden="true" />
      </summary>
      <div className="glass-strong results-menu-sheet columns-sheet">
        <p className="text-sm">The table’s columns, and every download’s. Column names and values are those of the data dictionary.</p>
        <p className="mt-2 flex flex-wrap gap-2">
          <Link href={keyHref} className="btn btn-secondary btn-sm" scroll={false}>
            Key columns
          </Link>
          <Link href={usualHref} className="btn btn-quiet btn-sm" scroll={false}>
            Usual table, every column
          </Link>
        </p>
        <form method="get" action="/incidents" className="mt-3">
          {carry.map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          {grouped().map((g) => (
            <fieldset key={g.label} className="columns-group">
              <legend className="label">{g.label}</legend>
              {g.columns.map((c) => (
                <label key={c} className="columns-choice">
                  <input type="checkbox" name="fields" value={c} defaultChecked={chosen.has(c)} />
                  <code>{c}</code>
                </label>
              ))}
            </fieldset>
          ))}
          <button type="submit" className="btn btn-sm mt-3">
            Show these columns
          </button>
        </form>
      </div>
    </details>
  )
}
