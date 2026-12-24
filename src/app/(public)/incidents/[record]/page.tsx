import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, permanentRedirect } from 'next/navigation'
import { CopyButton } from '@/components/CopyButton'
import { IncidentView } from '@/components/IncidentView'
import { OpenOnHash } from '@/components/OpenOnHash'
import { RecordList } from '@/components/RecordList'
import { citations } from '@/lib/citations'
import { formatTimestamp, isoTimestamp, todayIso } from '@/lib/format'
import { incidentPath, parseRecordParam } from '@/lib/slug'
import { stripMarkers } from '@/lib/summary'
import { allRecordPaths, combinedInto, getCombination, getIncident, getRelated, type IncidentListItem } from '@/server/public/incidents'

// Statically generated at build time and refreshed in the background. If the
// database is unreachable, the last good copy keeps being served.
export const revalidate = 3600
export const dynamicParams = true

export async function generateStaticParams() {
  try {
    const rows = await allRecordPaths()
    return rows.map((r) => ({ record: `${r.id}-${r.slug}` }))
  } catch (err) {
    console.warn('[incident] could not list records at build time; pages will render on first request:', (err as Error).message)
    return []
  }
}

export async function generateMetadata(props: PageProps<'/incidents/[record]'>): Promise<Metadata> {
  const { record } = await props.params
  const parsed = parseRecordParam(record)
  // A missing record keeps a title of its own, not the site's.
  const missing: Metadata = { title: 'Record not found', robots: { index: false } }
  if (!parsed) return missing
  const inc = await getIncident(parsed.id)
  if (!inc) return missing
  return {
    title: inc.title,
    description: stripMarkers(inc.summary).slice(0, 300),
    alternates: { canonical: incidentPath(inc.id, inc.slug) },
    openGraph: { type: 'article', title: inc.title, description: stripMarkers(inc.summary).slice(0, 300) },
    // A record no editor has reviewed yet stays out of search engines, whose results would drop its label.
    robots: inc.isDemo ? { index: false, follow: false } : inc.autoPublished ? { index: false, follow: true } : undefined,
  }
}

function Related({ title, items }: { title: string; items: IncidentListItem[] }) {
  if (!items.length) return null
  return (
    <div className="related-group">
      <h3 className="t-panel">{title}</h3>
      <RecordList items={items} />
    </div>
  )
}

export default async function IncidentPage(props: PageProps<'/incidents/[record]'>) {
  const { record } = await props.params
  const parsed = parseRecordParam(record)
  if (!parsed) notFound()
  const inc = await getIncident(parsed.id)
  if (!inc) {
    // A record combined into another (DECISIONS.md, item 99): its address, with or without the slug, leads to the record kept.
    const kept = await getCombination(parsed.id)
    if (kept) permanentRedirect(incidentPath(kept.id, kept.slug))
    notFound()
  }
  if (parsed.slug !== inc.slug) permanentRedirect(incidentPath(inc.id, inc.slug))

  const [related, combined] = await Promise.all([getRelated(inc), inc.combinedIds.length ? combinedInto(inc.id) : []])
  const cite = citations({ id: inc.id, slug: inc.slug, title: inc.title, updatedAt: isoTimestamp(inc.updatedAt), autoPublished: inc.autoPublished, sourceTypes: inc.sourceTypes }, todayIso())
  const hasRelated = related.sameCity.length + related.samePerpetrator.length + related.sameCase.length > 0
  const path = incidentPath(inc.id, inc.slug)
  const correction = `/report?mode=correction&record=${encodeURIComponent(inc.id)}`

  return (
    <main className="wrap page record-page">
      {/* On paper the header is gone, so the first line says where this came from. */}
      <p className="print-only t-small">
        The Record · Incident record {inc.id} · {cite.url}
      </p>
      <div className="no-print">
        <Link href="/incidents" className="link link-sm">
          Back to all records
        </Link>
      </div>
      <IncidentView
        data={{ ...inc, updatedAt: inc.updatedAt, combined }}
        actions={
          <>
            <a href="#cite" className="link link-sm">
              Cite
            </a>
            <CopyButton text={cite.url} label="Copy link" className="link link-sm" />
            <Link href={correction} className="link link-sm">
              Request a correction
            </Link>
          </>
        }
        side={inc.updatedAt ? `Updated ${formatTimestamp(inc.updatedAt)}.` : null}
      >
        <section id="cite" aria-labelledby="cite-heading" className="record-block">
          <h2 id="cite-heading" className="t-block">
            Cite this record
          </h2>
          <div className="cite-box">
            <p>{cite.apa}</p>
            <CopyButton text={cite.apa} label="Copy citation" className="link link-sm no-print" />
          </div>
          <OpenOnHash id="cite-formats" />
          <details id="cite-formats" className="table-toggle no-print">
            <summary className="link link-sm">Chicago and BibTeX</summary>
            <div className="cite-formats">
              {(
                [
                  ['Chicago', cite.chicago],
                  ['BibTeX', cite.bibtex],
                ] as const
              ).map(([label, text]) => (
                <div key={label} className="cite-box">
                  <p className="t-small">{label}</p>
                  {label === 'BibTeX' ? <pre>{text}</pre> : <p>{text}</p>}
                  <CopyButton text={text} label={`Copy ${label}`} className="link link-sm" />
                </div>
              ))}
              <p className="menu-links">
                <a href={`${path}/citation.bib`} className="link link-sm" download>
                  BibTeX file
                </a>
                <a href={`${path}/citation.ris`} className="link link-sm" download>
                  RIS file
                </a>
              </p>
            </div>
          </details>
          <p className="t-note">
            Found a mistake? <Link href={correction}>Request a correction</Link>.
          </p>
        </section>

        {hasRelated ? (
          <section aria-labelledby="related-heading" className="record-block">
            <h2 id="related-heading" className="t-block">
              Related records
            </h2>
            <Related title="Same case" items={related.sameCase} />
            <Related title="Same perpetrator or series" items={related.samePerpetrator} />
            <Related title={`Also in ${inc.city ?? 'this city'}`} items={related.sameCity} />
          </section>
        ) : null}
      </IncidentView>
    </main>
  )
}
