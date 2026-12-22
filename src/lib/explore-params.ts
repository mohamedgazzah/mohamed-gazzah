/**
 * Explore's parameters beyond the filters, parsed loosely like the filters
 * (src/lib/filters.ts writes them back in one canonical form):
 *
 *   fields=id,date_start,state_code   the columns of the table view and of every records download,
 *                                     in this order (names from the data dictionary). Without it the
 *                                     table keeps its usual two columns and downloads carry every column.
 *   view=summary|chart                counts instead of records,
 *   by=state&by2=year                 grouped by one field, or by two (a cross-tab; a chart split).
 */
import { EXPORT_FIELDS } from './dictionary'
import { parseGroupKey, type GroupKey } from './grouping'

/** Every column a download can carry, in the data dictionary's order. */
export const FIELD_COLUMNS: readonly string[] = EXPORT_FIELDS.map((f) => f.column)
const COLUMN_SET = new Set(FIELD_COLUMNS)

/** At most this many columns, which is every one: a longer list can only repeat. */
const MAX_FIELDS = FIELD_COLUMNS.length

/** Chosen columns in the order given, without unknown names or repeats; null when none is valid (every column). */
export function parseFields(values: readonly string[]): string[] | null {
  const out: string[] = []
  for (const raw of values) {
    const c = raw.trim().toLowerCase()
    if (COLUMN_SET.has(c) && !out.includes(c)) out.push(c)
    if (out.length === MAX_FIELDS) break
  }
  return out.length ? out : null
}

/** The grouping fields from `by` and `by2`: a second field equal to the first means none. */
export function parseGrouping(by: string | null, by2: string | null, fallback: GroupKey): { by: GroupKey; by2: GroupKey | null } {
  const first = parseGroupKey(by) ?? fallback
  const second = parseGroupKey(by2)
  return { by: first, by2: second && second !== first ? second : null }
}

/** A few columns for a quick spreadsheet: what happened, when, where, and its status. */
export const KEY_FIELDS: readonly string[] = [
  'id',
  'title',
  'date_start',
  'date_end',
  'city',
  'state_code',
  'incident_types',
  'target_type',
  'severity',
  'verification_level',
  'auto_published',
  'single_editor_review',
  'legal_status',
  'hate_crime_charged',
  'official_finding',
  'source_count',
].filter((c) => COLUMN_SET.has(c))
