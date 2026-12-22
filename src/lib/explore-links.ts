/** Addresses of Explore's downloads and citations for a view: the same parameters as the page. */
import { explorePath, serializeFilters, type Filters, type ViewState } from './filters'
import { absoluteUrl } from './site'

const withQuery = (path: string, qs: string) => (qs ? `${path}?${qs}` : path)

/** A download of this view: /incidents/download (the records CSV) or /incidents/download/<format>. */
export function downloadHref(format: string | null, f: Filters, vs: ViewState): string {
  return withQuery(format ? `/incidents/download/${format}` : '/incidents/download', serializeFilters(f, { ...vs, page: 1 }))
}

/** This view's citation as a file. */
export function citationHref(ext: 'bib' | 'ris', f: Filters, vs: ViewState): string {
  return withQuery(`/incidents/citation.${ext}`, serializeFilters(f, { ...vs, page: 1 }))
}

/** The records behind a count: the list, with the view's sort and columns. */
export function recordsHref(f: Filters, vs: ViewState): string {
  return explorePath(f, { sort: vs.sort, fields: vs.fields })
}

/** The view's permanent address, page included ("Copy link"), or the query it cites (every page). */
export function viewUrl(f: Filters, vs: ViewState, withPage = true): string {
  return absoluteUrl(explorePath(f, withPage ? vs : { ...vs, page: 1 }))
}
