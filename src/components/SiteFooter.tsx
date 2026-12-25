import Link from 'next/link'
import { METHODOLOGY_VERSION } from '@/db/enums'
import { formatTimestamp } from '@/lib/format'
import { SITE } from '@/lib/site'
import { Logo } from './Logo'
import { ThemeToggle } from './ThemeToggle'

const RECORD_LINKS = [
  { href: '/incidents', label: 'Incidents & data' },
  { href: '/methodology', label: 'Methodology' },
  { href: '/methodology#data-dictionary', label: 'Data dictionary' },
]

const PROJECT_LINKS = [
  { href: '/about', label: 'About' },
  { href: '/help', label: 'How can I help' },
  { href: '/report?mode=correction', label: 'Request a correction' },
  { href: '/about#privacy', label: 'Privacy' },
]

export function SiteFooter({ lastUpdated }: { lastUpdated: string | null }) {
  return (
    <footer className="site-footer">
      <div className="wrap footer-inner">
        <div className="grid-row footer-top">
          <div className="col footer-brand">
            <Logo />
            <p>A public record of anti-Muslim incidents in the United States. Allegations are never presented as convictions.</p>
          </div>
          <nav aria-label="The record" className="col footer-nav">
            {RECORD_LINKS.map((l) => (
              <Link key={l.href} href={l.href}>
                {l.label}
              </Link>
            ))}
          </nav>
          <nav aria-label="The project" className="col footer-nav">
            {PROJECT_LINKS.map((l) => (
              <Link key={l.href} href={l.href}>
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="footer-bottom">
          <p className="tabular">
            Data{' '}
            <a href={SITE.dataLicense.url} rel="license noopener">
              {SITE.dataLicense.name}
            </a>
            . Code{' '}
            <a href={SITE.codeLicense.url} rel="license noopener">
              {SITE.codeLicense.name}
            </a>
            . Methodology {METHODOLOGY_VERSION}.{lastUpdated ? ` Last updated ${formatTimestamp(lastUpdated)}.` : ''}{' '}
            {/* For the editors: as quiet as the license links beside it. */}
            <Link href="/admin" prefetch={false}>
              Editor sign-in
            </Link>
          </p>
          <ThemeToggle />
        </div>
      </div>
    </footer>
  )
}
