import type { Metadata } from 'next'
import Link from 'next/link'
import { cache, type ReactNode } from 'react'
import { CopyButton } from '@/components/CopyButton'
import { OpenOnHash } from '@/components/OpenOnHash'
import { SideNav } from '@/components/SideNav'
import * as E from '@/db/enums'
import { METHODOLOGY_VERSION } from '@/db/enums'
import { datasetCitation } from '@/lib/citations'
import { EXPORT_FIELDS, type DictionaryField } from '@/lib/dictionary'
import { formatNumber, formatTimestamp, plural, todayIso } from '@/lib/format'
import { SITE } from '@/lib/site'
import { listReleases, releaseFileName } from '@/server/public/releases'

export const revalidate = 3600

/** Read once per render: the description and the page both depend on whether a release exists. */
const getReleases = cache(() => listReleases())

export async function generateMetadata(): Promise<Metadata> {
  const [latest] = await getReleases()
  return {
    title: 'Data and downloads',
    // Promises only what exists: versioned CSV and JSON files start with the first nightly build.
    description: latest
      ? 'Every published record as CSV and JSON, rebuilt nightly and versioned, with checksums, a data dictionary and a citation.'
      : 'The verified records, or every published record, as CSV, with a data dictionary and a citation.',
  }
}

function bytes(n: number) {
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

const COLUMNS = new Set(EXPORT_FIELDS.map((f) => f.column))

/** What each coded value means, from the same definitions the site uses (src/db/enums.ts). */
const VALUE_LABELS: Partial<Record<string, Record<string, { label: string }>>> = {
  datePrecision: E.DATE_PRECISION_META,
  locationPrecision: E.LOCATION_PRECISION_META,
  incidentTypes: E.INCIDENT_TYPE_META,
  targetType: E.TARGET_TYPE_META,
  targetAttributes: E.TARGET_ATTRIBUTE_META,
  severity: E.SEVERITY_META as Record<string, { label: string }>,
  propertyDamage: E.YES_NO_UNKNOWN_META,
  perpetratorType: E.PERPETRATOR_TYPE_META,
  biasIndicators: E.BIAS_INDICATOR_META,
  verificationLevel: E.VERIFICATION_META,
  legalStatus: E.LEGAL_STATUS_META,
  hateCrimeCharged: E.YES_NO_UNKNOWN_META,
  sourceTypes: E.SOURCE_TYPE_META,
}

// Small words that never make a label say more than its code ("Mosque or Islamic center").
const FILLER = new Set(['a', 'an', 'and', 'as', 'of', 'or', 'the'])
const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/** A value's meaning, only when it says more than the code: "Homicide" for `HOM`, nothing for `unknown`. */
function meaningOf(f: DictionaryField, value: string | number): string | null {
  const label = VALUE_LABELS[f.key]?.[String(value)]?.label
  if (!label) return null
  const code = new Set(words(String(value)))
  return words(label).some((w) => !code.has(w) && !FILLER.has(w)) ? label : null
}

/** Dictionary text: `code` becomes a chip, /methodology#… a link, a known column a link to its row. */
function DescriptionText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\/methodology#[a-z0-9-]+)/g)
  return (
    <>
      {parts.map((p, i): ReactNode => {
        if (p.startsWith('`') && p.endsWith('`')) {
          const code = p.slice(1, -1)
          return COLUMNS.has(code) ? (
            <a key={i} href={`#field-${code}`} className="token">
              {code}
            </a>
          ) : (
            <code key={i} className="token">
              {code}
            </code>
          )
        }
        if (p.startsWith('/methodology#')) {
          return (
            <Link key={i} href={p}>
              the methodology
            </Link>
          )
        }
        return p
      })}
    </>
  )
}

/**
 * A field's coded values. When every code needs explaining (HOM, V1, 1–5) they are listed with their
 * meanings; otherwise they are chips, and the few whose label says more carry it inside the chip.
 */
function AllowedValues({ field }: { field: DictionaryField }) {
  const values = field.allowed ?? []
  const meanings = values.map((v) => meaningOf(field, v))
  if (meanings.every(Boolean)) {
    return (
      <dl className="dict-codes">
        {values.flatMap((v, i) => [
          <dt key={`${v}-code`}>
            <code className="token">{String(v)}</code>
          </dt>,
          <dd key={`${v}-label`}>{meanings[i]}</dd>,
        ])}
      </dl>
    )
  }
  return (
    <ul className="dict-chips">
      {values.map((v, i) => (
        <li key={String(v)} className={meanings[i] ? 'dict-pair' : undefined}>
          <code className="token">{String(v)}</code>
          {meanings[i] ? <span>{meanings[i]}</span> : null}
        </li>
      ))}
    </ul>
  )
}

/** The coded keys of a JSON field's entries, with their values, or a link to the column that shares them. */
function KeyValues({ field }: { field: DictionaryField }) {
  return Object.entries(field.keyValues ?? {}).map(([key, values]) => {
    const same = EXPORT_FIELDS.find((g) => g.allowed && g.allowed.join() === values.join())
    return (
      <p key={key} className="dict-inline">
        <code className="code-id">{key}</code>{' '}
        {same ? (
          <>
            takes the{' '}
            <a href={`#field-${same.column}`} className="token">
              {same.column}
            </a>{' '}
            values.
          </>
        ) : (
          <>
            is one of:{' '}
            {values.map((v) => (
              <code key={v} className="token">
                {v}
              </code>
            ))}
          </>
        )}
      </p>
    )
  })
}

/** "3 added, 2 updated, 0 removed". */
function ChangeCounts({ c }: { c: { added: unknown[]; updated: unknown[]; removed: unknown[] } }) {
  return (
    <span className="tabular">
      {formatNumber(c.added.length)} added, {formatNumber(c.updated.length)} updated, {formatNumber(c.removed.length)} removed
    </span>
  )
}

/** The four fields the page shows before "See all fields", in the design's words. */
const SAMPLE: { column: string; text: string }[] = [
  { column: 'date_start', text: 'Date of the incident, or its first day' },
  { column: 'incident_types', text: `One or more of the ${E.INCIDENT_TYPES.length} types` },
  { column: 'verification_level', text: 'V1, V2 or V3' },
  { column: 'legal_status', text: 'Where the case stands' },
]

const SECTIONS = [
  { id: 'download', title: 'Download' },
  { id: 'cite', title: 'How to cite' },
  { id: 'never', title: 'What is left out' },
  { id: 'dictionary', title: 'Data dictionary' },
]

function Row({ name, desc, children }: { name: string; desc: ReactNode; children: ReactNode }) {
  return (
    <li>
      <span className="download-text">
        <span className="download-name">{name}</span>
        <span className="download-desc">{desc}</span>
      </span>
      <span className="download-actions">{children}</span>
    </li>
  )
}

export default async function DataPage() {
  const releases = await getReleases()
  const latest = releases[0]
  const today = todayIso()
  const citation = datasetCitation(latest?.version ?? null, today)
  const shown = SAMPLE.filter((x) => COLUMNS.has(x.column))

  return (
    <main className="wrap page data-page">
      <div className="page-head">
        <h1 className="t-display">Data</h1>
        <p className="t-lede">The full record, free to download and reuse with a citation.</p>
      </div>
      <div className="grid-row page-body">
        <SideNav items={SECTIONS} />
        <div className="col page-main">
          <section id="download" aria-labelledby="download-h" className="doc-section">
            <h2 id="download-h" className="t-doc">
              Download
            </h2>
            <ul className="download-list">
              {/* V2 and V3 only; the home page and Explore count all three levels, each labelled. */}
              <Row name="Verified records" desc="Independently reported or confirmed by authorities (V2 and V3).">
                <a href="/incidents/download?v=2,3" className="pill pill-primary" download aria-label="Download CSV of the verified records">
                  Download CSV
                </a>
              </Row>
              <Row name="Totals by state" desc="One row for each state and territory, verified records only.">
                <a href="/incidents/download/states?v=2,3" className="pill pill-primary" download aria-label="Download CSV of the totals by state">
                  Download CSV
                </a>
              </Row>
              <Row name="All records" desc="Adds single-source reports.">
                <a href="/incidents/download?v=1,2,3" className="pill pill-primary" download aria-label="Download CSV of all records">
                  Download CSV
                </a>
              </Row>
              {latest ? (
                <Row
                  name={`Release ${latest.version}`}
                  desc={`Every published record, versioned and checksummed: ${plural(latest.recordCount, 'record')}, methodology ${latest.methodologyVersion}, built ${formatTimestamp(latest.createdAt)}.`}
                >
                  {(['csv', 'json'] as const).map((ext) => (
                    <a
                      key={ext}
                      href={`/data/downloads/${releaseFileName(latest.version, ext)}`}
                      className="pill pill-outline"
                      download
                      aria-label={`Download ${ext.toUpperCase()} of release ${latest.version}, ${bytes(ext === 'csv' ? latest.csvBytes : latest.jsonBytes)}`}
                    >
                      Download {ext.toUpperCase()}
                    </a>
                  ))}
                </Row>
              ) : null}
            </ul>
            {latest ? (
              <>
                <p className="t-body">
                  Changes since {latest.previousVersion ? `version ${latest.previousVersion}` : 'the start'}: <ChangeCounts c={latest.changelog} />.
                </p>
                <details className="table-toggle">
                  <summary className="link link-sm">Verify your download (SHA-256)</summary>
                  <div className="toggle-body">
                    {(['csv', 'json'] as const).map((ext) => (
                      <p key={ext} className="t-small">
                        {ext.toUpperCase()} <code className="code-id">{ext === 'csv' ? latest.csvSha256 : latest.jsonSha256}</code>{' '}
                        <a href={`/data/downloads/${releaseFileName(latest.version, ext)}.sha256`}>{ext.toUpperCase()} checksum file</a>
                      </p>
                    ))}
                    <p className="t-small">
                      To check a file, run <code className="code-id">shasum -a 256 {releaseFileName(latest.version, 'csv')}</code> (macOS, Linux) or{' '}
                      <code className="code-id">Get-FileHash {releaseFileName(latest.version, 'csv')}</code> (Windows PowerShell) and compare the result with the
                      checksum above.
                    </p>
                  </div>
                </details>
                {releases.length > 1 ? (
                  <details className="table-toggle">
                    <summary className="link link-sm">Earlier releases</summary>
                    <ul className="download-list">
                      {releases.slice(1).map((r) => (
                        <Row key={r.version} name={`Version ${r.version}`} desc={<ChangeCounts c={r.changelog} />}>
                          {(['csv', 'json'] as const).map((ext) => (
                            <a key={ext} href={`/data/downloads/${releaseFileName(r.version, ext)}`} className="pill pill-outline" download>
                              {ext.toUpperCase()}
                              <span className="sr-only">, version {r.version}</span>
                            </a>
                          ))}
                        </Row>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </>
            ) : (
              <p className="t-body">
                Each file is made when you download it, so it is always up to date. Versioned nightly releases in CSV and JSON, with checksums, start after the
                first build.
              </p>
            )}
            <p className="t-small">
              Any <Link href="/incidents">Explore</Link> view can also be downloaded, as CSV, Excel, JSON or GeoJSON. No API yet: a read-only API at{' '}
              <code className="token">/api/v1/</code> is planned.
            </p>
          </section>

          <section id="cite" aria-labelledby="cite-h" className="doc-section">
            <h2 id="cite-h" className="t-doc">
              How to cite
            </h2>
            <div className="cite-box">
              <p>{citation}</p>
              {/* It needs JavaScript, so it is hidden without it and on paper. */}
              <CopyButton text={citation} label="Copy citation" className="link link-sm no-print" />
            </div>
            <p className="t-body">
              Data is licensed <a href={SITE.dataLicense.url}>{SITE.dataLicense.name}</a>. Each record also has its own citation.
            </p>
          </section>

          <section id="never" aria-labelledby="never-h" className="doc-section">
            <h2 id="never-h" className="t-doc">
              What is left out
            </h2>
            <p className="t-lead">Editors’ private notes, contact details, exact private addresses, uploaded files, and anything unpublished or unverified (V0).</p>
            <p className="t-body">None of it is in any download, page or feed: the public site reads from a database role that cannot see it.</p>
          </section>

          <section id="dictionary" aria-labelledby="dict-h" className="doc-section">
            <h2 id="dict-h" className="t-doc">
              Data dictionary
            </h2>
            <p className="t-body">All {formatNumber(EXPORT_FIELDS.length)} fields, explained. A few of them:</p>
            <dl className="defs">
              {shown.map((x) => (
                <div key={x.column}>
                  <dt>
                    <code>{x.column}</code>
                  </dt>
                  <dd>{x.text}</dd>
                </div>
              ))}
            </dl>
            <OpenOnHash id="all-fields" prefix="field-" />
            <details id="all-fields" className="table-toggle">
              <summary className="link">See all fields</summary>
              <div className="toggle-body">
                <p className="t-body">
                  Every column in the CSV and JSON files, generated from the database schema (methodology {METHODOLOGY_VERSION}). CSV files are UTF-8 and
                  comma-separated; in Excel, open them with Data › From Text/CSV. List fields are separated by a semicolon and a space (
                  <code className="token">; </code>); nested fields are JSON. <a href="/data/dictionary.json">Download this dictionary as JSON</a>.
                </p>
                <dl className="defs dict">
                  {EXPORT_FIELDS.map((f) => (
                    <div key={f.column} id={`field-${f.column}`}>
                      <dt>
                        <a href={`#field-${f.column}`} className="dict-name">
                          <code>{f.column}</code>
                        </a>
                      </dt>
                      <dd>
                        <span className="dict-type">
                          {f.type}
                          {f.nullable ? ', may be empty' : ''}
                        </span>
                        <span className="dict-def">
                          <DescriptionText text={f.description} />
                        </span>
                        {f.keys ? (
                          <span className="dict-inline">
                            Each entry has:{' '}
                            {f.keys.map((k) => (
                              <code key={k} className="token">
                                {k}
                              </code>
                            ))}
                          </span>
                        ) : null}
                        {f.allowed ? <AllowedValues field={f} /> : null}
                        {f.keyValues ? <KeyValues field={f} /> : null}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            </details>
          </section>
        </div>
      </div>
    </main>
  )
}
