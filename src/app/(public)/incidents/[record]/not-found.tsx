import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = { title: 'Record not found' }

/** A record address with no published record behind it: say so specifically, and why that can happen. */
export default function RecordNotFound() {
  return (
    <main className="wrap error-page">
      <p className="t-small">Error 404</p>
      <h1 className="t-display">No published record at this address.</h1>
      <p className="t-lede">
        Check the record id in the address. A record can also be removed on a legal or factual basis; when that happens, its address stops working.
      </p>
      <p className="actions">
        <Link href="/incidents" className="pill pill-primary">
          Search the record
        </Link>
        <Link href="/" className="link">
          Go to the home page
        </Link>
        <Link href="/report?mode=correction" className="link">
          Request a correction
        </Link>
      </p>
    </main>
  )
}
