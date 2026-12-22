import type { Metadata } from 'next'
import { BookOpenText } from 'lucide-react'
import Link from 'next/link'
import { AUTO_PUBLISHED_LABEL } from '@/lib/auto-publish'
import { INCLUSION_CRITERIA, INCLUSION_EXCLUSIONS, INCLUSION_POLICY_NOTE } from '@/lib/inclusion'
import type { ReactNode } from 'react'
import {
  INCIDENT_TYPES,
  INCIDENT_TYPE_META,
  LEGAL_STATUSES,
  LEGAL_STATUS_META,
  METHODOLOGY_EFFECTIVE_DATE,
  METHODOLOGY_VERSION,
  REVIEW_CHECKLIST,
  SEVERITIES,
  SEVERITY_META,
  SLA,
  SOURCE_AUTHORITY_ORDER,
  SOURCE_TYPE_META,
  VERIFICATION_META,
  BIAS_INDICATORS,
  BIAS_INDICATOR_META,
  type LegalStatus,
} from '@/db/enums'
import { PageHeader } from '@/components/PageHeader'
import { ReadingLayout, ReadingSection } from '@/components/ReadingLayout'
import { VerificationMark } from '@/components/VerificationMark'
import { formatDate } from '@/lib/format'

export const metadata: Metadata = {
  title: 'Methodology',
  description: 'Inclusion rules, taxonomy, verification levels, legal status, editorial standards, corrections, and how these counts compare with others.',
}

const SECTIONS = [
  ['inclusion', 'What is included'],
  ['taxonomy', 'Incident types'],
  ['severity', 'Severity'],
  ['verification', 'Verification levels'],
  ['legal', 'Legal status'],
  ['language', 'Language and naming'],
  ['standards', 'Editorial standards'],
  ['process', 'How a record is made'],
  ['corrections', 'Corrections and takedowns'],
  ['privacy-standards', 'Privacy'],
  ['comparison', 'Comparison with other counts', 'Other counts'],
  ['limits', 'Limits'],
  ['urls', 'Stable links'],
  ['versions', 'Version history'],
] as const

/** The lifecycle in stages, matching the definitions below; side states leave it early and are not drawn. */
const LIFECYCLE: readonly { label: string; steps: readonly LegalStatus[]; choice?: boolean }[] = [
  { label: 'Investigation', steps: ['reported', 'under_investigation', 'suspect_identified', 'arrested'] },
  { label: 'Charges and court', steps: ['charged', 'in_court'] },
  { label: 'Outcome, one of', steps: ['convicted', 'acquitted', 'dismissed', 'plea_deal', 'deferred'], choice: true },
  { label: 'After a conviction or plea agreement', steps: ['sentenced'] },
]

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const n = SECTIONS.findIndex(([sid]) => sid === id) + 1
  return (
    <ReadingSection id={id} n={n || undefined} title={title}>
      {children}
    </ReadingSection>
  )
}

export default function MethodologyPage() {
  return (
    <main className="wrap pt-6 md:pt-8">
      <PageHeader
        kicker={`Version ${METHODOLOGY_VERSION} · in effect since ${formatDate(METHODOLOGY_EFFECTIVE_DATE)}`}
        icon={<BookOpenText aria-hidden="true" />}
        title="Methodology"
      >
        The rules every record follows: what counts as an incident, how it is classified and verified, how legal outcomes are tracked, and how
        mistakes are corrected. Every dataset release and every published record states the version it was produced under.
      </PageHeader>
      <ReadingLayout contents={SECTIONS}>
        <div>
          <Section id="inclusion" title="What is included">
            <p>
              The unit of this record is one <strong>incident</strong>: a single event, at one time and place, that targets a person, a group or
              a property because the victim is, or is perceived to be, Muslim. One incident can have many sources, legal events and statements.
              Several incidents can belong to one court case or one perpetrator.
            </p>
            <h3>Criteria</h3>
            <p>An incident is included when all three of these are true (inclusion criteria, version {METHODOLOGY_VERSION}):</p>
            <ol className="list-decimal space-y-2 ps-6">
              {INCLUSION_CRITERIA.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ol>
            <h3>Excluded</h3>
            <ul className="list-disc space-y-1 ps-6">
              {INCLUSION_EXCLUSIONS.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <p>{INCLUSION_POLICY_NOTE}</p>
            <h3>Bias indicators</h3>
            <p>
              The <span className="whitespace-nowrap">anti-Muslim</span> elements a source can state are recorded as bias indicators:
            </p>
            <dl className="defs">
              {BIAS_INDICATORS.map((b) => (
                <div key={b}>
                  <dt>{BIAS_INDICATOR_META[b].label}</dt>
                  <dd>{BIAS_INDICATOR_META[b].description}</dd>
                </div>
              ))}
            </dl>
          </Section>

          <Section id="taxonomy" title="Incident types">
            <p>Each record has one or more of these types.</p>
            {/* Two columns that always fit, so no scroller and no extra tab stop. */}
            <div className="table-scroll">
              <table className="data-table data-table-static">
                <caption className="sr-only">Incident types, their codes and what each covers</caption>
                <thead>
                  <tr>
                    <th scope="col">Type</th>
                    <th scope="col">What it covers</th>
                  </tr>
                </thead>
                <tbody>
                  {INCIDENT_TYPES.map((t) => (
                    <tr key={t} id={`type-${t}`}>
                      <th scope="row" className="min-w-40 text-start align-top font-semibold">
                        {INCIDENT_TYPE_META[t].label}
                        <span className="mt-1 block">
                          <code className="token">{t}</code>
                        </span>
                      </th>
                      <td>{INCIDENT_TYPE_META[t].description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>

          <Section id="severity" title="Severity">
            <p>Severity records the most serious harm a source reports. Death and injury counts are shown as numbers, and are left empty when unknown rather than shown as zero.</p>
            <dl className="defs">
              {SEVERITIES.map((s) => (
                <div key={s} id={`severity-${s}`}>
                  <dt className="flex items-baseline gap-2.5">
                    <span className="tabular inline-grid h-7 min-w-7 place-items-center rounded-[8px] bg-accent-tint text-sm font-semibold text-accent">{s}</span>
                    {SEVERITY_META[s].label}
                  </dt>
                  <dd>{SEVERITY_META[s].description}</dd>
                </div>
              ))}
            </dl>
          </Section>

          <Section id="verification" title="Verification levels">
            <p>Every record shows how well it is confirmed. Public counts include V3 and V2 by default; V1 records appear only when you choose to include them.</p>
            <dl className="defs">
              {(['V3', 'V2', 'V1', 'V0'] as const).map((v) => (
                <div key={v} id={`verification-${v.toLowerCase()}`}>
                  <dt>
                    {v === 'V0' ? (
                      <span className="badge border-dashed text-muted">{VERIFICATION_META[v].label}</span>
                    ) : (
                      <span className={`badge ${v === 'V3' ? 'text-confirmed' : 'text-reported'}`}>
                        <VerificationMark level={v} />
                        {VERIFICATION_META[v].label}
                      </span>
                    )}
                    <span className="mt-1 block text-xs font-normal text-muted">Level {v}</span>
                  </dt>
                  <dd>{VERIFICATION_META[v].rule}</dd>
                </div>
              ))}
            </dl>
            <p>
              A V3 badge names the authority when sources say which: “Confirmed by police”, “Confirmed by prosecutors” or “Confirmed by court record”.
              Badges carry text and a shape — solid <VerificationMark level="V3" /> for V3, half <VerificationMark level="V2" /> for V2, ring{' '}
              <VerificationMark level="V1" /> for V1 — never color alone.
            </p>
          </Section>

          <Section id="legal" title="Legal status">
            <p>Each record follows a lifecycle, stage by stage:</p>
            {/* Each step links to its definition below. The outcomes are alternatives, and a sentence follows only a conviction or a plea. */}
            <ol className="lifecycle" aria-label="Legal lifecycle, in order">
              {LIFECYCLE.map((stage, i) => {
                const List = stage.choice ? 'ul' : 'ol'
                return (
                  <li key={stage.label}>
                    <p id={`lifecycle-${i}`} className="lifecycle-label">
                      {stage.label}
                    </p>
                    <List className={`flow ${stage.choice ? 'flow-choice' : ''}`} aria-labelledby={`lifecycle-${i}`}>
                      {stage.steps.map((s) => (
                        <li key={s}>
                          <a href={`#legal-${s}`} className="flow-pill">
                            {LEGAL_STATUS_META[s].label}
                          </a>
                        </li>
                      ))}
                    </List>
                  </li>
                )
              })}
            </ol>
            <p>
              Some cases leave this path early; they are listed below as side states. Whether a hate-crime or bias charge was filed is recorded
              separately. Every status is supported by a dated legal event with a source, shown on the record’s legal timeline.
            </p>
            {(
              [
                ['Investigation and charges', LEGAL_STATUSES.slice(0, 6)],
                ['Outcomes', LEGAL_STATUSES.slice(6, 12)],
                ['Side states', LEGAL_STATUSES.slice(12)],
              ] as const
            ).map(([group, statuses]) => (
              <div key={group}>
                <h3 className="defs-group">{group}</h3>
                <dl className="defs">
                  {statuses.map((s) => (
                    <div key={s} id={`legal-${s}`}>
                      <dt>{LEGAL_STATUS_META[s].label}</dt>
                      <dd>{LEGAL_STATUS_META[s].description}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </Section>

          <Section id="language" title="Language and naming">
            <ul className="list-disc space-y-2 ps-6">
              <li>“Alleged” is used for anyone who has not been convicted. “Reported” is used for accounts that have not been independently confirmed.</li>
              <li>Allegations are never presented as convictions.</li>
              <li>Records use no adjectives about motive beyond what sources state, and never speculate about motive.</li>
              <li>
                A suspect is named only if authorities or court records have named them publicly and they have been charged. If charges are
                dropped or the defendant is acquitted, the record is updated within {SLA.acquittalUpdateDays} days; on request the person’s name
                is removed and the incident kept.
              </li>
              <li>
                Private individuals who were targeted are not named unless they named themselves publicly or are named in court records. Minors
                are never named. There are no home addresses and no photos of victims.
              </li>
              <li>Quotes are short (25 words or fewer) and always attributed.</li>
            </ul>
          </Section>

          <Section id="standards" title="Editorial standards">
            <ul className="list-disc space-y-2 ps-6">
              <li>No incident is published without at least one public, linkable source. Each claim states who made it.</li>
              <li>
                The most authoritative source available is used for each fact, ranked from most to least authoritative:
                <ol className="tabular mt-2 list-decimal ps-6 sm:columns-2 sm:gap-x-12 [&>li]:break-inside-avoid" aria-label="Sources, most authoritative first">
                  {SOURCE_AUTHORITY_ORDER.map((t) => (
                    <li key={t}>{SOURCE_TYPE_META[t].label}</li>
                  ))}
                </ol>
              </li>
              <li>When sources conflict, the record shows both and says which source says what.</li>
              <li>Summaries are two to four neutral sentences; each ends with a marker pointing to its source.</li>
              <li>Every source is archived (Internet Archive) when it is saved, so it survives link rot. Archived copies are for verification; articles are never republished.</li>
              <li>The data pages carry no calls to action, donation prompts or political endorsements.</li>
            </ul>
          </Section>

          <Section id="process" title="How a record is made">
            <p>
              Every record an editor publishes is approved first. Whenever the project has two or more editors, the approval comes from a second
              editor who did not write or edit that version; while it has only one, that editor approves and publishes alone, and the record says
              “Reviewed and published by one editor.” The database itself refuses to publish a record without an approval that meets these rules. Automation finds leads and keeps cases
              current; the only records it publishes itself are the labelled records from news reports described{' '}
              <a href="#news-records">below</a>.
            </p>
            <ol className="steps" role="list">
              <li>
                Leads come from public submissions, news monitoring, organization and agency press releases, and court dockets. Every morning an
                automated scan reads news searches (Google News and the GDELT news index, including searches of Reuters and the Associated Press)
                and press releases, and an AI model (Claude, by Anthropic) checks each article against the
                inclusion criteria above. It suggests leads, and an editor reads every article it passes on. Articles it judges outside the
                criteria, roundups of headlines and incidents outside the United States are set aside without an editor, kept so its judgment
                can be checked.
              </li>
              <li>An editor triages each lead: new incident, update to an existing record, duplicate, or out of scope (with a reason). Possible duplicates are suggested by date (within three days), city and similar text.</li>
              <li>The editor drafts the record, attaches every source and writes the summary, then sets the verification level. For single-source reports the editor tries to reach a second source.</li>
              <li>
                The reviewing editor (a second editor, whenever the project has more than one) checks a fixed list before approving:
                <ul className="mt-1 list-disc space-y-1 ps-6">
                  {REVIEW_CHECKLIST.map((c) => (
                    <li key={c.key}>{c.label}</li>
                  ))}
                </ul>
              </li>
              <li>A senior editor publishes. The first change-log entry reads “Published.”</li>
              <li>Records whose legal status is not final get a review reminder every {SLA.openCaseReviewDays} days. Any later change goes back through drafting and review before it appears.</li>
            </ol>
            <h3 id="news-records">Records from news reports</h3>
            <p>
              When the project turns it on, the scan can also publish a record itself, before an editor has seen it, but only when the model is
              highly confident that a news article reports a new incident meeting all three criteria, and the article states the date, the state,
              the type of incident, what was targeted and an <span className="whitespace-nowrap">anti-Muslim</span> element, with no similar record
              already here. Such a record first cites only that article, names no one (not victims, witnesses, suspects or officials), says
              “allegedly” for anyone not convicted, and is a single-source (V1) report, left out of the verified counts. When the model clearly
              judges that a later news report, or an organization’s public statement, describes the same incident, the scan adds it to the record
              as a further source; once two or more independent news outlets have reported it (a wire story carried by several outlets counts
              once), the record is independently reported (V2), as any record would be. Only a few are published a day.
              Each is labelled “{AUTO_PUBLISHED_LABEL.replace(/\.$/, '')}” until an editor has checked it against the article and it has been
              approved: by a second editor, or, while the project has only one editor, by that editor, and then the record says “Reviewed and
              published by one editor.”
              Editors can correct or remove it at any time, and its change log shows that it was first published automatically.
            </p>
          </Section>

          <Section id="corrections" title="Corrections and takedowns">
            <ul className="list-disc space-y-2 ps-6">
              <li>
                Anyone can request a correction from any record (<Link href="/report?mode=correction">correction form</Link>). Editors respond
                within {SLA.correctionResponseHours} hours and fix material errors within {SLA.correctionFixDays} days, with a public note in the
                record’s change log.
              </li>
              <li>People described in a record can ask for identifying details to be removed at any time. They are removed within {SLA.privacyRemovalHours} hours, no questions asked.</li>
              <li>Legal demands go to counsel. Records are not removed because of pressure alone, only on a legal or factual basis.</li>
              <li>Every change to a published record is listed in its change log, with the date and a one-line reason.</li>
            </ul>
          </Section>

          <Section id="privacy-standards" title="Privacy">
            <p>
              Locations are shown no more precisely than needed: usually the city, with map markers offset slightly so they do not point to a
              specific address. Exact locations are used only for public places such as a mosque, a school or a park, never for a private home.
              Submissions, contact details and files are encrypted, seen only by editors, and never published. See the{' '}
              <Link href="/about#privacy">privacy policy</Link>.
            </p>
          </Section>

          <Section id="comparison" title="Comparison with other counts">
            <p>
              No single source counts every <span className="whitespace-nowrap">anti-Muslim</span> incident, and each measures something
              different:
            </p>
            <ul className="list-disc space-y-2 ps-6">
              <li>
                <strong>FBI hate crime statistics</strong> count crimes reported by participating police agencies. Participation is voluntary
                and uneven, and many incidents are never reported to police, so these figures are known to undercount.
              </li>
              <li>
                <strong>CAIR</strong> counts complaints made to it, including civil-rights complaints that are not crimes and that may not be
                public.
              </li>
              <li>
                <strong>ISPU</strong> and other surveys measure attitudes and experiences across a sample of people, not individual events.
              </li>
              <li>
                <strong>State attorneys general</strong> publish counts using their own definitions and methods.
              </li>
            </ul>
            <p>
              This record lists individual incidents that have at least one public source, with their legal outcome. Its totals will differ from
              all of the above: it misses incidents never made public, and it includes non-criminal targeted acts that police data does not.
              Each year the project compares its counts with FBI and state figures and publishes the differences here, starting with the first
              annual reconciliation.
            </p>
          </Section>

          <Section id="limits" title="Limits">
            <ul className="list-disc space-y-2 ps-6">
              <li>The record depends on public sources. Incidents that were never reported publicly are missing, and some places get more news coverage than others.</li>
              <li>Changes in how leads are found (for example, the start of automated news monitoring) can create breaks in trends. Charts mark these changes.</li>
              <li>Legal outcomes lag: a case may take years to resolve, and recent records are more likely to show early stages.</li>
              <li>Rates per Muslim resident are shown only where a credible population estimate exists, and always name the estimate used.</li>
            </ul>
          </Section>

          <Section id="urls" title="Stable links">
            <p>
              Every filtered view of the record has its own address. For example:
            </p>
            {/* Breaks only at its delimiters, so a phone shows all of it without a scroller. */}
            <code className="block rounded-[var(--radius-sm)] px-3.5 py-2.5 [overflow-wrap:anywhere]">
              /incidents?
              <wbr />
              state=MI&amp;
              <wbr />
              type=VAND,THRT&amp;
              <wbr />
              from=2026-01-01
            </code>
            <p>
              An address without a <code>v</code> parameter means verification levels V1, V2 and V3 (since 22 December 2026, before any record
              was published); without <code>sort</code>, newest first. These defaults will not change again, so a cited address keeps its meaning. Lists are paginated in a stable order rather than scrolled endlessly,
              so page numbers can be cited too.
            </p>
            <p>Record ids such as <code>US-2026-0412</code> are permanent. If a record’s title changes, its old address redirects to the new one.</p>
          </Section>

          <Section id="versions" title="Version history">
            <div className="table-scroll">
            <table className="data-table data-table-static">
              <caption className="sr-only">Methodology version history</caption>
              <thead>
                <tr>
                  <th scope="col">Version</th>
                  <th scope="col">Effective</th>
                  <th scope="col">Changes</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="tabular">1.0</td>
                  <td className="tabular whitespace-nowrap">{formatDate(METHODOLOGY_EFFECTIVE_DATE)}</td>
                  <td>First published version.</td>
                </tr>
              </tbody>
            </table>
            </div>
          </Section>
        </div>
      </ReadingLayout>
    </main>
  )
}
