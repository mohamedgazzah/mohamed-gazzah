import type { Metadata } from 'next'
import Link from 'next/link'
import { SLA } from '@/db/enums'
import { todayIso } from '@/lib/format'
import { SITE } from '@/lib/site'
import { ReportForm } from './ReportForm'

export async function generateMetadata(props: PageProps<'/report'>): Promise<Metadata> {
  const sp = await props.searchParams
  const correction = sp.mode === 'correction'
  return {
    title: correction ? 'Request a correction' : 'Report an incident',
    description: correction
      ? 'Point out an error in a published record, or ask for details that identify you to be removed.'
      : 'Send an incident to the editors. Submissions are reviewed and never published automatically.',
  }
}

export default async function ReportPage(props: PageProps<'/report'>) {
  const sp = await props.searchParams
  const mode = sp.mode === 'correction' ? 'correction' : 'report'
  const recordId = typeof sp.record === 'string' ? sp.record.slice(0, 40) : ''
  const siteKey = process.env.TURNSTILE_DISABLED === 'true' ? null : (process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? null)
  const isCorrection = mode === 'correction'
  const title = isCorrection ? 'Request a correction' : 'Report an incident'

  return (
    <main>
      <div className="notice-band">
        <p className="wrap">If someone is in danger, call 911.</p>
      </div>
      <div className="wrap page">
        <div className="page-head">
          <h1 className="t-display">
            {/* Once the form is sent the title says so (globals.css swaps them). */}
            <span className="when-editing">{title}</span>
            <span className="when-done">{isCorrection ? 'Request received' : 'Report received'}</span>
          </h1>
          <p className="t-lede">
            {isCorrection
              ? 'Point out an error in a published record, or ask us to remove details that identify you.'
              : 'Two questions are required. You don’t have to give your name.'}
          </p>
        </div>
        <div className="grid-row form-body">
          <ReportForm key={mode} mode={mode} recordId={recordId} siteKey={siteKey} today={todayIso()} />
          <aside aria-label="About this form" className="col form-aside report-rail boxed box-side">
            <div className="side-note">
              <h2 className="t-panel">It stays private</h2>
              {/* The design said the whole report is encrypted; the contact details, address and files are (src/server/public/submissions.ts). */}
              <p id="report-notice">
                Your contact details, address and files are encrypted, and only editors see what you send. A published record never includes your name,
                contact details or exact address. <Link href="/about#privacy">Privacy policy</Link>
              </p>
            </div>
            {isCorrection ? (
              <>
                <div className="side-note">
                  <h2 className="t-panel">What happens next</h2>
                  <p>
                    If you leave an email, an editor replies within {SLA.correctionResponseHours} hours. Material errors are fixed within{' '}
                    {SLA.correctionFixDays} days, with a note in the record’s change log. Requests to remove identifying details are handled within{' '}
                    {SLA.privacyRemovalHours} hours.
                  </p>
                </div>
                <div className="side-note">
                  <h2 className="t-panel">You can also write</h2>
                  <p>
                    Send the correction to <a href={`mailto:${SITE.emails.corrections}`}>{SITE.emails.corrections}</a>. Want to report an incident instead?{' '}
                    <Link href="/report">Report an incident</Link>
                  </p>
                </div>
              </>
            ) : (
              <>
                <div className="side-note">
                  <h2 className="t-panel">It is checked first</h2>
                  {/* Drawn as "…then a second editor reviews the record…": while the project has one editor, that editor reviews alone. */}
                  <p>
                    Editors look for public sources. An editor reviews a record before it is published (a second editor, whenever the project has more than
                    one). Nothing you send is published automatically.
                  </p>
                </div>
                <div className="side-note">
                  <h2 className="t-panel">It is not a police report</h2>
                  <p>
                    To report a crime, contact your local police or the FBI at{' '}
                    {/* A new tab, so the form and what is typed in it stay open. */}
                    <a href="https://tips.fbi.gov" target="_blank" rel="noopener noreferrer">
                      tips.fbi.gov<span className="sr-only"> (opens in a new tab)</span>
                    </a>
                    .
                  </p>
                </div>
                <div className="side-note">
                  <h2 className="t-panel">Found a mistake?</h2>
                  <p>
                    <Link href={`/report?mode=correction${recordId ? `&record=${encodeURIComponent(recordId)}` : ''}`}>Request a correction</Link> to a
                    published record.
                  </p>
                </div>
              </>
            )}
          </aside>
        </div>
      </div>
    </main>
  )
}
