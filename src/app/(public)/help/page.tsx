import type { Metadata } from 'next'
import Link from 'next/link'
import { SideNav } from '@/components/SideNav'
import { formatDate } from '@/lib/format'
import { HELP_LINKS_CHECKED, HELP_SECTIONS, type HelpLink } from '@/lib/help-links'

export const metadata: Metadata = {
  title: 'How can I help',
  description: 'Report an anti-Muslim incident, find legal help and counseling after an attack, and give to people in Gaza, Sudan and Yemen.',
}

/** A link on this site, a phone number, or another organization's site (opened in this tab, without a referrer). */
function Out({ link }: { link: HelpLink }) {
  if (link.href.startsWith('/')) {
    return (
      <Link href={link.href} aria-label={link.name}>
        {link.label}
      </Link>
    )
  }
  return (
    <a href={link.href} aria-label={link.name} rel={link.href.startsWith('tel:') ? undefined : 'noopener noreferrer'}>
      {link.label}
    </a>
  )
}

/** "How can I help" (DECISIONS.md, item 120): where to report, where to find help, and where to give. */
export default function HelpPage() {
  return (
    <main className="wrap page">
      <div className="page-head">
        <h1 className="t-display">How can I help</h1>
        <p className="t-lede">Report what happened, find help after an attack, and give to people in Gaza, Sudan and Yemen.</p>
      </div>
      <div className="grid-row page-body">
        <SideNav items={HELP_SECTIONS.map(({ id, title }) => ({ id, title }))} />
        <div className="col page-main">
          <p className="t-body help-note">
            These links go to other organizations’ own sites. This record has no tie to them and is not paid to list them. Each was opened and read on{' '}
            {formatDate(HELP_LINKS_CHECKED, 'day', 'long')}; check an organization yourself before you give.
          </p>
          {HELP_SECTIONS.map((section) => (
            <section key={section.id} id={section.id} aria-labelledby={`${section.id}-h`} className="doc-section">
              <h2 id={`${section.id}-h`} className="t-doc">
                {section.title}
              </h2>
              <p className="t-body">{section.lead}</p>
              <ul className="ruled-list help-list">
                {section.entries.map((entry) => (
                  <li key={entry.name}>
                    <span className="item-text">
                      <span className="item-name">{entry.name}</span>
                      <span className="item-body">{entry.what}</span>
                    </span>
                    <span className="item-links">
                      {entry.links.map((link) => (
                        <Out key={link.href} link={link} />
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </main>
  )
}
