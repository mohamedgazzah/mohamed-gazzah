import type { SourceType } from '@/db/enums'
import { absoluteUrl, SITE } from './site'
import { formatDate } from './format'
import { incidentPath } from './slug'
import { recordBibtex } from './citation-formats'

export type CitableRecord = { id: string; slug: string; title: string; updatedAt: string; autoPublished?: boolean; sourceTypes?: readonly SourceType[] | null }

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

function ymd(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return { y: y!, m: m!, d: d! }
}

/** Citations for one record. `accessed` is the reader's access date (YYYY-MM-DD). */
export function citations(rec: CitableRecord, accessed: string) {
  const url = absoluteUrl(incidentPath(rec.id, rec.slug))
  const u = ymd(rec.updatedAt)
  const a = ymd(accessed)
  const apa = `${SITE.publisher}. (${u.y}, ${MONTHS[u.m - 1]} ${u.d}). ${rec.title} (Record ${rec.id}). ${SITE.fullName}. ${url}`
  const chicago = `${SITE.publisher}. “${rec.title}.” Record ${rec.id}. ${SITE.fullName}. Last updated ${MONTHS[u.m - 1]} ${u.d}, ${u.y}. Accessed ${MONTHS[a.m - 1]} ${a.d}, ${a.y}. ${url}.`
  // The same entry as the record's .bib download (src/lib/citation-formats.ts).
  const bibtex = recordBibtex(rec, accessed)
  return { url, apa, chicago, bibtex }
}

/**
 * APA 7 for a data set. Before the first release there is no version or
 * year: "n.d." and the date it was retrieved instead.
 */
export function datasetCitation(version: string | null, today?: string) {
  const url = absoluteUrl('/incidents')
  if (version && /^\d{4}/.test(version)) return `${SITE.publisher}. (${version.slice(0, 4)}). ${SITE.fullName} (Version ${version}) [Data set]. ${url}`
  const retrieved = today ? `Retrieved ${formatDate(today, 'day', 'long')}, from ` : ''
  return `${SITE.publisher}. (n.d.). ${SITE.fullName} [Data set]. ${retrieved}${url}`
}
