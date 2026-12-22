import { DEFAULT_VERIFICATION_LEVELS, PUBLIC_VERIFICATION_LEVELS } from '@/db/enums'
import { EMPTY_FILTERS, serializeFilters, type Filters } from '@/lib/filters'

/**
 * The word a download's file name uses for what it holds: every published
 * record ("all"), every verified one, as the home page counts ("verified"), or a
 * filtered set ("results").
 */
export function downloadScope(filters: Filters): 'all' | 'verified' | 'results' {
  if (serializeFilters({ ...filters, v: EMPTY_FILTERS.v }) !== '') return 'results'
  if (filters.v.length === PUBLIC_VERIFICATION_LEVELS.length) return 'all'
  const verifiedOnly = filters.v.length === DEFAULT_VERIFICATION_LEVELS.length && DEFAULT_VERIFICATION_LEVELS.every((x) => filters.v.includes(x))
  return verifiedOnly ? 'verified' : 'results'
}
