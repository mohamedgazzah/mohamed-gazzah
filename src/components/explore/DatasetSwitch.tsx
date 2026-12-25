import Link from 'next/link'

/**
 * The two data sets of Incidents & data, one at a time: this record's own
 * incidents (/incidents) and the FBI's reports (/incidents/fbi). They are
 * never mixed: the FBI's are not counted in the record's figures
 * (DECISIONS.md, item 121).
 */
export function DatasetSwitch({ current }: { current: 'record' | 'fbi' }) {
  return (
    <nav aria-label="Data set" className="no-print dataset-switch">
      <Link href="/incidents" aria-current={current === 'record' ? 'page' : undefined}>
        This record
      </Link>
      <Link href="/incidents/fbi" aria-current={current === 'fbi' ? 'page' : undefined}>
        FBI reports
      </Link>
    </nav>
  )
}
