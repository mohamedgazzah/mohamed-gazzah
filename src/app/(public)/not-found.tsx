import type { Metadata } from 'next'
import Link from 'next/link'

export const metadata: Metadata = { title: 'Page not found' }

/** Inside the public layout, so a missing page keeps the header, footer and theme switch. */
export default function NotFound() {
  return (
    <main className="wrap error-page">
      <p className="t-small">Error 404</p>
      <h1 className="t-display">There is no page at this address.</h1>
      <p className="t-lede">Check the address for a typo. If a link brought you here, the page may have moved or been removed.</p>
      <p className="actions">
        <Link href="/incidents" className="pill pill-primary">
          Explore the record
        </Link>
        <Link href="/" className="link">
          Go to the home page
        </Link>
        <Link href="/about#contact" className="link">
          Report a broken link
        </Link>
      </p>
    </main>
  )
}
