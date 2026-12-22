import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { OpenOnHash } from '@/components/OpenOnHash'
import { SideNav } from '@/components/SideNav'
import { SLA } from '@/db/enums'
import { SITE } from '@/lib/site'

export const metadata: Metadata = {
  title: 'About and privacy',
  description: 'Who runs this record, how it is funded, how to reach the editors, and the privacy policy.',
}

const SECTIONS = [
  { id: 'team', title: 'Who runs it' },
  { id: 'partners', title: 'Funding' },
  { id: 'contact', title: 'Contact' },
  { id: 'privacy', title: 'Privacy' },
]

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-h`} className="doc-section">
      <h2 id={`${id}-h`} className="t-doc">
        {title}
      </h2>
      {children}
    </section>
  )
}

function Mail({ address }: { address: string }) {
  return (
    <a href={`mailto:${address}`}>
      {address.split('@')[0]}
      <wbr />@{address.split('@')[1]}
    </a>
  )
}

export default function AboutPage() {
  return (
    <main className="wrap page">
      <div className="page-head">
        <h1 className="t-display">About</h1>
        <p className="t-lede">A public, searchable record of anti-Muslim incidents, each linked to its sources and its legal outcome.</p>
      </div>
      <div className="grid-row page-body">
        <SideNav items={SECTIONS} />
        <div className="col page-main">
          <Section id="team" title="Who runs it">
            {/* Content the project's people must supply. Said plainly, never filled with guesses. */}
            <p className="t-body">
              To be completed before launch: the names and roles of the editors, the senior editors and the advisory board, and the organizational home
              (fiscal sponsor or university research center).
            </p>
          </Section>

          <Section id="partners" title="Funding">
            <p className="t-lead">Partners are credited, but they do not decide what is published. No funder has a say in the record.</p>
            <p className="t-body">To be completed before launch: partner organizations and funders, with the amount and period of each grant.</p>
          </Section>

          <Section id="contact" title="Contact">
            <div className="boxed defs-box">
              <dl className="defs">
                <div>
                  <dt>Editors</dt>
                  <dd>
                    <Mail address={SITE.emails.editors} />. Questions about the record or the project.
                  </dd>
                </div>
                <div>
                  <dt>Corrections</dt>
                  <dd>
                    <Mail address={SITE.emails.corrections} />. Reply within {SLA.correctionResponseHours} hours, or use the{' '}
                    <Link href="/report?mode=correction">correction form</Link>.
                  </dd>
                </div>
                <div>
                  <dt>Privacy</dt>
                  <dd>
                    <Mail address={SITE.emails.privacy} />. Removal within {SLA.privacyRemovalHours} hours.
                  </dd>
                </div>
                <div>
                  <dt>Legal</dt>
                  <dd>
                    <Mail address={SITE.emails.legal} />. Subpoenas, takedown requests and other legal notices, handled by counsel.
                  </dd>
                </div>
              </dl>
            </div>
          </Section>

          <Section id="privacy" title="Privacy">
            {/* Drawn as "Search terms are not saved." The host's request logs keep page addresses, with any search in them, for a while. */}
            <p className="t-lead">
              Public pages set no cookies and carry no ad trackers. Search terms are not saved, though the host’s request logs keep page addresses for a limited
              time.
            </p>
            {/* Drawn as "Reports are encrypted": the contact details, addresses and files are (src/server/public/submissions.ts). */}
            <p className="t-body">
              Contact details, addresses and files sent with reports are encrypted, and only editors see reports. Personal details are deleted{' '}
              {SLA.submitterDataRetentionMonths} months after the matter is resolved, unless you ask us to keep them.
            </p>
            <OpenOnHash id="policy" prefix="deletion" />
            <details id="policy" className="table-toggle">
              <summary className="link">Read the full policy</summary>
              <div className="toggle-body">
                <p className="t-small">Covers this website and the report form.</p>
                <h3>When you browse</h3>
                <dl className="defs">
                  <div>
                    <dt>Cookies</dt>
                    <dd>Public pages set none. If you choose a light or dark theme, that choice is kept in your own browser and never sent to us.</dd>
                  </div>
                  <div>
                    <dt>Ad trackers</dt>
                    <dd>None.</dd>
                  </div>
                  <div>
                    <dt>Analytics</dt>
                    <dd>Visits are counted with a cookie-free analytics tool that does not identify you.</dd>
                  </div>
                  <div>
                    <dt>Searches</dt>
                    <dd>
                      Search terms are part of the page address. We don’t save them or link them to you, though our host’s request logs record page addresses
                      for a limited time.
                    </dd>
                  </div>
                </dl>
                <h3>When you send a report or a correction</h3>
                <dl className="defs">
                  <div>
                    <dt>What we collect</dt>
                    <dd>
                      What you tell us, the date and place, links, any files you attach, whether you were targeted or a witness, and contact details only if you
                      give them.
                    </dd>
                  </div>
                  <div>
                    <dt>Who sees it</dt>
                    <dd>
                      Only the project’s editors, after signing in with two-factor authentication. Nothing you send is published automatically. A record made
                      from what you send is published only after an editor verifies it against public sources, and it never includes your name, contact
                      details or exact address.
                    </dd>
                  </div>
                  <div>
                    <dt>How it is protected</dt>
                    <dd>
                      Contact details, exact addresses and files are encrypted and kept apart from incident data. Location data is removed from photos when
                      they arrive.
                    </dd>
                  </div>
                  <div>
                    <dt>How long we keep it</dt>
                    <dd>
                      Contact details and files are deleted {SLA.submitterDataRetentionMonths} months after the matter is resolved, unless you ask us to keep
                      them.
                    </dd>
                  </div>
                  <div id="deletion">
                    <dt>Deleting it sooner</dt>
                    <dd>
                      Write to <Mail address={SITE.emails.privacy} /> and we will delete what you sent. If a published record describes you, you can ask for
                      identifying details to be removed at any time; we do this within {SLA.privacyRemovalHours} hours.
                    </dd>
                  </div>
                  <div>
                    <dt>Preventing abuse</dt>
                    <dd>The form uses Cloudflare Turnstile and counts submissions per connection using a one-way code, not your IP address.</dd>
                  </div>
                </dl>
                <p className="t-body">
                  To be completed before launch: the legal entity responsible for the data and its address, the effective date of this policy, and review of
                  the policy by counsel (and by the host institution’s IRB, if it applies).
                </p>
              </div>
            </details>
          </Section>
        </div>
      </div>
    </main>
  )
}
