import Link from 'next/link'
import { RecordList } from '@/components/RecordList'
import { DiamondMap, DiamondScale } from '@/components/charts/DiamondMap'
import { CHARGED_OR_LATER, DEFAULT_VERIFICATION_LEVELS, INCLUSION_START_DATE } from '@/db/enums'
import { EMPTY_FILTERS, explorePath, type Filters } from '@/lib/filters'
import { formatNumber, plural, todayIso } from '@/lib/format'
import { stateByCode } from '@/lib/states'
import { countIncidents, latestIncidents, severeIncidents, type IncidentListItem } from '@/server/public/incidents'
import { countsByState } from '@/server/public/stats'

export const revalidate = 3600

const PRINCIPLES = [
  {
    title: 'Sourced and archived',
    text: 'Every record cites public sources: news reports, police statements, court filings. A copy of each is archived.',
  },
  {
    // Drawn as "Checked twice: nothing is published until an editor who did not write the record has reviewed it." While the
    // project has one editor, that editor reviews and publishes alone, and the news scan can publish labelled records itself.
    title: 'Reviewed by an editor',
    text: 'Verified records are published only after an editor reviews them: one who did not write them whenever the project has two or more editors. A record one editor reviewed alone says so, and so do records taken straight from news reports until an editor has reviewed them. The database enforces the rule.',
  },
  {
    title: 'Allegations stay allegations',
    text: 'Anyone charged is presumed innocent until a court rules, and the wording says so.',
  },
]

/** "31 states", "30 states and D.C.", "12 states, D.C. and Puerto Rico": the places a count covers, in words. */
function placesInWords(codes: string[]): string {
  const states = codes.filter((c) => c !== 'DC' && !stateByCode(c)?.territory).length
  const others = codes.filter((c) => c === 'DC' || stateByCode(c)?.territory).map((c) => (c === 'DC' ? 'D.C.' : (stateByCode(c)?.name ?? c)))
  const parts = [states ? plural(states, 'state') : null, ...others].filter((p): p is string => !!p)
  return parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

function HowItIsKept() {
  return (
    <section aria-labelledby="method" className="wrap home-section">
      <div className="section-head ruled">
        <h2 id="method" className="t-section">
          How the record is kept
        </h2>
        <Link href="/methodology" className="link">
          Read the methodology
        </Link>
      </div>
      <div className="grid-row box-row">
        {PRINCIPLES.map((p) => (
          <div key={p.title} className="col principle boxed">
            <h3 className="t-sub">{p.title}</h3>
            <p className="t-body">{p.text}</p>
          </div>
        ))}
      </div>
    </section>
  )
}

/** The same day a year earlier: the severe-incidents box looks back twelve months. */
function yearBefore(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCFullYear(d.getUTCFullYear() - 1)
  return d.toISOString().slice(0, 10)
}

/**
 * Recent severe incidents, in a pale red box above everything else: killings and
 * mass-casualty attacks in the past twelve months (DECISIONS.md, item 119). Each row
 * says how it is verified, like every list; nothing shows when there are none.
 */
function SevereIncidents({ items }: { items: IncidentListItem[] }) {
  return (
    <section aria-labelledby="severe" className="wrap home-section">
      <div className="boxed severe-box">
        <div className="section-head">
          <h2 id="severe" className="t-section">
            Recent severe incidents
          </h2>
          <Link href={explorePath({}, { sort: 'severity' })} className="link">
            See the most severe records
          </Link>
        </div>
        <p className="t-body severe-note">Attacks in the past twelve months in which someone was killed, and mass-casualty attacks.</p>
        <RecordList items={items} label="Recent severe incidents" />
      </div>
    </section>
  )
}

/** How many of the year's records are verified (V2 or V3); the rest are single-source reports. */
function verificationNote(total: number, verified: number): string {
  if (total === 0) return 'Single-source reports are labelled on each record.'
  if (verified === total) return total === 1 ? 'Independently verified.' : 'All independently verified.'
  if (verified === 0) return total === 1 ? 'A single-source report, labelled on its record.' : 'All single-source reports so far, labelled on each record.'
  return `${formatNumber(verified)} independently verified; ${formatNumber(total - verified)} single-source, labelled on each record.`
}

export default async function HomePage() {
  const asOf = todayIso()
  const year = Number(asOf.slice(0, 4))
  // The sentence counts every published record, like the map and the list, and says how many are
  // verified (V2 or V3); single-source reports (V1) are labelled on each record (DECISIONS item 85).
  const thisYear: Filters = { ...EMPTY_FILTERS, from: `${year}-01-01`, to: asOf }
  const verifiedYear: Filters = { ...thisYear, v: [...DEFAULT_VERIFICATION_LEVELS] }
  const charged: Filters = { ...thisYear, status: [...CHARGED_OR_LATER] }
  const sinceStart: Filters = { ...EMPTY_FILTERS, from: INCLUSION_START_DATE }

  const [yearCount, verifiedCount, chargedCount, yearStates, latest, severe, byState] = await Promise.all([
    countIncidents(thisYear),
    countIncidents(verifiedYear),
    countIncidents(charged),
    countsByState(thisYear),
    latestIncidents(EMPTY_FILTERS, 4),
    severeIncidents({ ...EMPTY_FILTERS, from: yearBefore(asOf), to: asOf }, 4),
    // The map is of the record's regular coverage, since 2020, as its legend says; records before it are a labelled backfill (Methodology).
    countsByState(sinceStart),
  ])
  const total = Object.values(byState).reduce((a, b) => a + b, 0)
  const hasRecords = total > 0

  const n = yearCount.incidents
  const c = chargedCount.incidents
  const sentence =
    n === 0
      ? `No incidents recorded yet in ${year}.`
      : `${formatNumber(n)} ${n === 1 ? 'incident' : 'incidents'} recorded in ${year}, across ${placesInWords(Object.keys(yearStates))}. ${
          c === 0 ? 'None have' : `${formatNumber(c)} ${c === 1 ? 'has' : 'have'}`
        } led to charges.`

  return (
    <main>
      <section aria-labelledby="intro" className="hero">
        <div className="wrap hero-inner">
          <div className="col hero-copy">
            <h1 id="intro" className="hero-title">
              Anti-Muslim incidents in the United States, documented and sourced.
            </h1>
            <p className="hero-lede">
              Download any part of the record for free, in the format, columns and order you choose: CSV, Excel, JSON or GeoJSON. Make charts and export
              them too. A tool that makes tracking anti-Muslim incidents easier.
            </p>
            <div className="hero-actions">
              <Link href="/incidents" className="pill pill-inverse">
                Search and download the record
              </Link>
              <Link href="/report" className="hero-link">
                Report an incident
              </Link>
            </div>
          </div>
          <div className="col hero-map">
            {hasRecords ? (
              <>
                <DiamondMap
                  counts={byState}
                  tone="brand"
                  label="Map of the United States drawn in diamonds, with states that have more records shown brighter."
                  stateHref={(code) => explorePath({ ...sinceStart, state: [code] }, { view: 'map' })}
                />
                <div className="legend">
                  <DiamondScale tone="brand" />
                  <p>All records since 2020, by state</p>
                </div>
              </>
            ) : (
              <DiamondMap empty tone="brand" label="Map of the United States drawn in diamonds" />
            )}
          </div>
        </div>
      </section>

      {severe.length ? <SevereIncidents items={severe} /> : null}

      {hasRecords ? (
        <>
          <section aria-label={`Verified incidents in ${year}`} className="wrap home-section">
            <div className="boxed stat-box">
              <p className="stat-sentence">{sentence}</p>
              <div className="split-row">
                <Link href={explorePath(thisYear, { view: 'trends' })} className="link">
                  See the trends
                </Link>
                <p className="t-small">{verificationNote(n, verifiedCount.incidents)}</p>
              </div>
            </div>
          </section>

          <section aria-labelledby="latest" className="wrap home-section home-latest">
            <div className="section-head ruled">
              <h2 id="latest" className="t-section">
                Latest records
              </h2>
              <Link href="/incidents" className="link">
                See all records
              </Link>
            </div>
            <div className="boxed list-box">
              <RecordList items={latest} />
            </div>
          </section>
        </>
      ) : (
        <section aria-labelledby="empty" className="wrap home-section">
          <div className="boxed empty-box">
            <div className="grid-row empty-lead">
              <div className="col empty-title">
                <h2 id="empty">No records have been published yet.</h2>
              </div>
              <div className="col empty-text">
                {/* Drawn as "Every record is reviewed by a second editor before it appears here." True only with two or more editors and the news scan's publishing off. */}
                <p>Every record is reviewed by an editor before it appears here, or labelled until it is. An empty record is not evidence that nothing happened.</p>
                <Link href="/report" className="link">
                  Know of an incident? Report it
                </Link>
              </div>
            </div>
          </div>
        </section>
      )}

      <HowItIsKept />
    </main>
  )
}
