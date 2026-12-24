/**
 * Citation files for reference managers (Zotero, EndNote, Mendeley, BibTeX):
 * an Explore view (the data set, its query and the access date), one record,
 * or the whole data set.
 */
import 'server-only'
import { datasetBibtex, datasetRis, recordBibtex, recordRis } from '@/lib/citation-formats'
import { explorePath, parseFilters, parseViewState } from '@/lib/filters'
import { isoTimestamp, todayIso } from '@/lib/format'
import { queryInWords } from '@/lib/provenance'
import { absoluteUrl } from '@/lib/site'
import { incidentPath, parseRecordParam } from '@/lib/slug'
import { fileResponse, MIME } from '@/server/shared/download'
import { getCombination, getIncident } from './incidents'
import { listReleases } from './releases'

export type CitationFormat = 'bib' | 'ris'

const CACHE = 'public, max-age=3600, s-maxage=3600'

async function latestVersion(): Promise<string | null> {
  const [latest] = await listReleases(1)
  return latest?.version ?? null
}

/** The view in the URL: its permanent address (without a page number) and what it selects. */
export async function viewCitation(params: URLSearchParams, format: CitationFormat): Promise<Response> {
  const filters = parseFilters(params)
  const view = parseViewState(params)
  const today = todayIso()
  const path = explorePath(filters, { ...view, page: 1 })
  const cite = { version: await latestVersion(), accessed: today, url: absoluteUrl(path), query: queryInWords(filters) }
  const body = format === 'bib' ? `${datasetBibtex(cite)}\n` : `${datasetRis(cite)}\r\n`
  return fileResponse(body, MIME[format], `record-view-citation-${today}.${format}`, CACHE)
}

export async function datasetCitationFile(format: CitationFormat): Promise<Response> {
  const today = todayIso()
  const cite = { version: await latestVersion(), accessed: today }
  const body = format === 'bib' ? `${datasetBibtex(cite)}\n` : `${datasetRis(cite)}\r\n`
  return fileResponse(body, MIME[format], `record-dataset-citation.${format}`, CACHE)
}

export async function recordCitation(param: string, format: CitationFormat): Promise<Response> {
  const parsed = parseRecordParam(param)
  const inc = parsed ? await getIncident(parsed.id) : null
  if (!inc) {
    // A record combined into another: its citation is the kept record's.
    const kept = parsed ? await getCombination(parsed.id) : null
    if (kept) return new Response(null, { status: 308, headers: { Location: absoluteUrl(`${incidentPath(kept.id, kept.slug)}/citation.${format}`) } })
    return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }
  const today = todayIso()
  const rec = {
    id: inc.id,
    slug: inc.slug,
    title: inc.title,
    updatedAt: isoTimestamp(inc.updatedAt),
    summary: inc.summary,
    dateStart: inc.dateStart,
    city: inc.city,
    stateCode: inc.stateCode,
    incidentTypes: inc.incidentTypes,
    autoPublished: inc.autoPublished,
    sourceTypes: inc.sourceTypes,
  }
  const body = format === 'bib' ? `${recordBibtex(rec, today)}\n` : `${recordRis(rec, today)}\r\n`
  return fileResponse(body, MIME[format], `${inc.id}.${format}`, CACHE)
}
