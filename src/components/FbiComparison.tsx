import Link from 'next/link'
import { FBI_DATABASE_AS_OF, FBI_LAST_YEAR, FBI_READ_ON, FBI_SOURCES, FBI_YEARS, type FbiYear } from '@/lib/fbi-hate-crime'
import { explorePath } from '@/lib/filters'
import { formatDate, formatNumber, plural } from '@/lib/format'

/** Records per year in this record, as countsByYear() gives them. */
export type YearCount = { year: number; n: number }

/** A figure that could not be read: a dash to the eye, words to a screen reader. */
function NotRead() {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">not available</span>
    </>
  )
}

/** A revised figure, with the first release under it. */
function Revised({ value, first }: { value: number; first: number }) {
  return (
    <>
      {formatNumber(value)}
      <span className="block t-small text-muted">first report {formatNumber(first)}</span>
    </>
  )
}

function OurCount({ year, n }: { year: number; n: number }) {
  if (n === 0) return <span className="text-muted">0</span>
  return (
    <Link href={explorePath({ from: `${year}-01-01`, to: `${year}-12-31` })} prefetch={false} aria-label={`${plural(n, 'record')}: ${year}`}>
      {formatNumber(n)}
    </Link>
  )
}

function Row({ fbi, n }: { fbi: FbiYear; n: number }) {
  return (
    <tr>
      <th scope="row" className="tabular">
        {fbi.year}
      </th>
      <td className="num">
        <OurCount year={fbi.year} n={n} />
      </td>
      <td className="num">
        {fbi.report === null ? <NotRead /> : fbi.firstRelease ? <Revised value={fbi.report} first={fbi.firstRelease.report} /> : formatNumber(fbi.report)}
      </td>
      <td className="num">{formatNumber(fbi.database)}</td>
      <td className="num">
        {fbi.agencies === null ? <NotRead /> : fbi.firstRelease ? <Revised value={fbi.agencies} first={fbi.firstRelease.agencies} /> : formatNumber(fbi.agencies)}
      </td>
    </tr>
  )
}

/**
 * The FBI's yearly counts of anti-Muslim hate crime next to this record's
 * (DECISIONS.md, item 109), newest year first, with what each column counts
 * and where every FBI figure comes from.
 */
export function FbiComparison({ records }: { records: readonly YearCount[] }) {
  const ours = new Map(records.map((r) => [r.year, r.n]))
  const latest = FBI_YEARS[FBI_YEARS.length - 1]!
  const revised = FBI_YEARS.find((y) => y.firstRelease)
  const caption = `Anti-Muslim incidents by year, ${FBI_YEARS[0]!.year} to ${FBI_LAST_YEAR}: this record and the FBI`
  return (
    <div className="flex flex-col gap-4">
      {/* Relative, so the screen-reader-only text in its cells is clipped by the scroll box rather than widening the page. */}
      <div className="table-scroll relative" role="region" aria-label={caption} tabIndex={0}>
        <table className="data-table">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col">Year</th>
              <th scope="col" className="num">
                This record
              </th>
              <th scope="col" className="num">
                FBI report
              </th>
              <th scope="col" className="num">
                FBI database
              </th>
              <th scope="col" className="num">
                Agencies reporting
              </th>
            </tr>
          </thead>
          <tbody>
            {[...FBI_YEARS].reverse().map((y) => (
              <Row key={y.year} fbi={y} n={ours.get(y.year) ?? 0} />
            ))}
          </tbody>
        </table>
      </div>
      <ul className="doc-list">
        <li>
          <strong>This record</strong>: published records whose dates fall in the year, counted as the Incidents & data page counts them; each number opens them. Before
          2020 the record holds only a labelled backfill of incidents found in published sources, so those years are far from complete.
        </li>
        <li>
          <strong>FBI report</strong>: hate crime incidents whose one bias was anti-Islamic (Muslim), the FBI’s category for{' '}
          <span className="whitespace-nowrap">anti-Muslim</span> bias, in Table 1 of its yearly Hate Crime Statistics. For 2010 to 2019 they are as the
          Bureau of Justice Statistics republished them. The FBI’s copies of its reports for 2000 to 2009 could not be read, so those years show only the
          database figure.
        </li>
        {revised?.firstRelease ? (
          <li>
            <strong>{revised.year}</strong>: the FBI’s first report took only reports sent through its newer system, NIBRS, from{' '}
            {formatNumber(revised.firstRelease.agencies)} agencies, and counted {formatNumber(revised.firstRelease.report)}. Many agencies, large ones among
            them, had not finished moving to it, so a supplemental report in March 2023 added those that still used the older system:{' '}
            {formatNumber(revised.agencies ?? 0)} agencies in all, and {formatNumber(revised.report ?? 0)} incidents. The table shows the supplemental
            figures.
          </li>
        ) : null}
        <li>
          <strong>FBI database</strong>: the same count in the FBI’s Crime Data Explorer, as of its data refresh of{' '}
          {formatDate(FBI_DATABASE_AS_OF, 'day', 'long')}. The FBI says the two differ because of their methods: figures must pass its data quality
          reviews to appear in the report’s tables.
        </li>
        <li>
          Neither FBI count includes incidents with more than one bias, for example <span className="whitespace-nowrap">anti-Islamic</span> and{' '}
          <span className="whitespace-nowrap">anti-Arab</span> together. The FBI’s database lists {formatNumber(latest.databaseMultiBias)} such incidents
          in {latest.year}.
        </li>
        <li>
          <strong>Agencies reporting</strong>: law enforcement agencies counted as taking part in the FBI’s hate crime count that year, including those
          that reported none. Taking part is voluntary and changes from year to year, and the FBI does not estimate for agencies that did not report. It
          warns that its figures “may not be comparable to those in prior editions of Hate Crime Statistics because of differing levels of participation
          from year to year.”
        </li>
      </ul>
      <div>
        <p className="t-small text-muted">Sources, all read {formatDate(FBI_READ_ON, 'day', 'long')}:</p>
        <ul className="doc-list t-small">
          {(['fbi', 'fbi-revised', 'bjs', 'database'] as const).map((k) => (
            <li key={k}>
              <a href={FBI_SOURCES[k].url}>{FBI_SOURCES[k].name}</a>, {FBI_SOURCES[k].detail}.
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
