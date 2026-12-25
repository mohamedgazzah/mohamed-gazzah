import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { DataDocs } from '@/components/DataDocs'
import { Diamond } from '@/components/Diamond'
import { FbiComparison } from '@/components/FbiComparison'
import { SideNav } from '@/components/SideNav'
import {
  BIAS_INDICATORS,
  BIAS_INDICATOR_META,
  FINDING_AUTHORITIES,
  INCIDENT_TYPES,
  INCIDENT_TYPE_META,
  LEGAL_STATUSES,
  LEGAL_STATUS_META,
  METHODOLOGY_EFFECTIVE_DATE,
  METHODOLOGY_VERSION,
  OFFICIAL_FINDINGS,
  OFFICIAL_FINDING_META,
  REVIEW_CHECKLIST,
  SEVERITIES,
  SEVERITY_META,
  SLA,
  SOURCE_AUTHORITY_ORDER,
  SOURCE_TYPE_META,
  VERIFICATION_META,
} from '@/db/enums'
import { AUTO_PUBLISHED_LABEL, AUTO_PUBLISHED_SOURCES_LABEL } from '@/lib/auto-publish'
import { FBI_FIRST_YEAR, FBI_LAST_YEAR, FBI_LATEST } from '@/lib/fbi-hate-crime'
import { formatDate, formatNumber, plural } from '@/lib/format'
import { INCLUSION_CRITERIA, INCLUSION_EXCLUSIONS, INCLUSION_POLICY_NOTE } from '@/lib/inclusion'
import { countsByYear } from '@/server/public/stats'

// This record's yearly counts, set next to the FBI's under "Other counts", are read from the database once an hour.
export const revalidate = 3600

export const metadata: Metadata = {
  title: 'Methodology',
  description:
    'Inclusion rules, taxonomy, verification levels, legal status, official findings, editorial standards, corrections, how these counts compare with others, and the data: downloads, citation and data dictionary.',
}

const SECTIONS = [
  { id: 'inclusion', title: 'What is included' },
  { id: 'taxonomy', title: 'Incident types' },
  { id: 'severity', title: 'Severity' },
  { id: 'verification', title: 'Verification' },
  { id: 'legal', title: 'Legal status' },
  { id: 'findings', title: 'Official findings' },
  { id: 'corrections', title: 'Corrections' },
  { id: 'language', title: 'Language and naming' },
  { id: 'standards', title: 'Editorial standards' },
  { id: 'process', title: 'How a record is made' },
  { id: 'privacy-standards', title: 'Privacy' },
  { id: 'comparison', title: 'Other counts' },
  { id: 'limits', title: 'Limits' },
  { id: 'data', title: 'The data' },
  { id: 'urls', title: 'Stable links' },
  { id: 'versions', title: 'Version history' },
] as const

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

/** More detail under a section, folded so the page reads as drawn. */
function More({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <details id={id} className="disclosure doc-more">
      <summary>{title}</summary>
      <div className="disclosure-body">{children}</div>
    </details>
  )
}

const LIFECYCLE = [
  { term: 'Investigation', steps: ['reported', 'under_investigation', 'suspect_identified', 'arrested'] },
  { term: 'Charges and court', steps: ['charged', 'in_court'] },
  { term: 'Outcome', steps: ['convicted', 'acquitted', 'dismissed', 'plea_deal', 'deferred', 'sentenced'] },
] as const

const sentence = (labels: string[]) => {
  const words = labels.map((l, i) => (i ? l[0]!.toLowerCase() + l.slice(1) : l))
  return words.join(', ')
}

export default async function MethodologyPage() {
  const byYear = await countsByYear(FBI_FIRST_YEAR, FBI_LAST_YEAR)
  const latestOurs = byYear.find((y) => y.year === FBI_LATEST.year)?.n ?? 0
  return (
    <main className="wrap page">
      <div className="page-head">
        <h1 className="t-display">Methodology</h1>
        <p className="t-lede">
          The rules every record follows before it appears here. Version {METHODOLOGY_VERSION}, in effect since {formatDate(METHODOLOGY_EFFECTIVE_DATE, 'day', 'long')}.
        </p>
      </div>
      <div className="grid-row page-body">
        <SideNav items={SECTIONS} />
        <div className="col page-main">
          <Section id="inclusion" title="What is included">
            {/* Drawn as "targets someone for being Muslim… in the United States": the criteria also cover property, people perceived as Muslim, and the territories. */}
            <p className="t-lead">
              One event, at one time and place, that targets a person, a group or a property for being Muslim, or for being seen as Muslim. It happened in
              the United States or its territories on or after January 1, 2020, and a public source shows the <span className="whitespace-nowrap">anti-Muslim</span>{' '}
              element.
            </p>
            <p className="t-body">General online speech, opinion and policy disputes are left out.</p>
            <p className="t-body">
              Incidents before 2020 are added as a labelled backfill, from published sources such as prosecutors’ releases, court records, reports and news
              archives, and each is labelled Backfill. The record of those years is not complete, so their counts are not comparable with later years.
            </p>
            <More title="The full criteria">
              <p className="t-body">An incident is included when all three of these are true (inclusion criteria, version {METHODOLOGY_VERSION}):</p>
              <ol className="doc-list">
                {INCLUSION_CRITERIA.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ol>
              <h3>Left out</h3>
              <ul className="doc-list">
                {INCLUSION_EXCLUSIONS.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              <p className="t-body">{INCLUSION_POLICY_NOTE}</p>
              <h3>Bias indicators</h3>
              <p className="t-body">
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
            </More>
          </Section>

          <Section id="taxonomy" title="Incident types">
            <ul className="grid-row type-grid">
              {INCIDENT_TYPES.map((t) => (
                <li key={t} className="col">
                  <Diamond />
                  {INCIDENT_TYPE_META[t].label}
                </li>
              ))}
            </ul>
            <More title="What each type covers">
              <dl className="defs">
                {INCIDENT_TYPES.map((t) => (
                  <div key={t} id={`type-${t}`}>
                    <dt>
                      {INCIDENT_TYPE_META[t].label} <code className="token">{t}</code>
                    </dt>
                    <dd>{INCIDENT_TYPE_META[t].description}</dd>
                  </div>
                ))}
              </dl>
              <p className="t-body">Each record has one or more of these types.</p>
            </More>
          </Section>

          <Section id="severity" title="Severity">
            <p className="t-body">The most serious harm reported, on a scale of one to five.</p>
            <dl className="defs">
              {SEVERITIES.map((s) => (
                <div key={s} id={`severity-${s}`}>
                  <dt className="tabular">{s}</dt>
                  <dd>{SEVERITY_META[s].label}</dd>
                </div>
              ))}
            </dl>
          </Section>

          <Section id="verification" title="Verification">
            {/* Drawn as "The site counts the first two levels unless you choose otherwise." Lists include all three since Dec 22, 2026. */}
            <p className="t-body">
              How strong the sourcing is. The home page, lists, maps, charts and downloads include all three levels, each labelled, unless you choose
              otherwise; the home page also says how many of its records are verified (V2 or V3).
            </p>
            <dl className="defs">
              <div id="verification-v3">
                <dt>
                  <Diamond kind="full" />
                  Confirmed
                </dt>
                <dd>Confirmed by authorities (V3)</dd>
              </div>
              <div id="verification-v2">
                <dt>
                  <Diamond kind="half" />
                  Reported
                </dt>
                <dd>Independently reported (V2)</dd>
              </div>
              <div id="verification-v1">
                <dt>
                  <Diamond kind="outline" />
                  Single source
                </dt>
                {/* Drawn as "shown on request": single-source reports are shown by default, labelled. */}
                <dd>One source only, labelled (V1)</dd>
              </div>
            </dl>
            <More id="verification-v0" title="What each level requires">
              <dl className="defs">
                {(['V3', 'V2', 'V1', 'V0'] as const).map((v) => (
                  <div key={v}>
                    <dt>{v}</dt>
                    <dd>
                      {VERIFICATION_META[v].label}: {VERIFICATION_META[v].rule}
                    </dd>
                  </div>
                ))}
              </dl>
              <p className="t-body">
                A V3 record names the authority when sources say which: “Confirmed by police”, “Confirmed by prosecutors” or “Confirmed by court record”. Every
                level has its own shape (full, half and outlined diamonds), so a level never depends on color alone.
              </p>
            </More>
          </Section>

          <Section id="legal" title="Legal status">
            <p className="t-body">Tracked separately from verification, from first report to sentencing.</p>
            <dl className="defs">
              {LIFECYCLE.map((stage) => (
                <div key={stage.term}>
                  <dt>{stage.term}</dt>
                  <dd>{sentence(stage.steps.map((s) => LEGAL_STATUS_META[s].label))}</dd>
                </div>
              ))}
            </dl>
            <More title="What each status means">
              <p className="t-body">
                Some cases leave this path early: no arrest, the suspect’s death, or charges declined. Whether a hate-crime or bias charge was filed is
                recorded separately. Every status is supported by a dated legal event with a source, shown on the record’s legal timeline.
              </p>
              <dl className="defs">
                {LEGAL_STATUSES.map((s) => (
                  <div key={s} id={`legal-${s}`}>
                    <dt>{LEGAL_STATUS_META[s].label}</dt>
                    <dd>{LEGAL_STATUS_META[s].description}</dd>
                  </div>
                ))}
              </dl>
            </More>
          </Section>

          <Section id="findings" title="Official findings">
            <p className="t-body">
              What authorities say about a bias motive, recorded as they state it, apart from the legal status. Every record shows one of four findings and the
              agency investigating it.
            </p>
            <dl className="defs">
              {OFFICIAL_FINDINGS.map((f) => (
                <div key={f} id={`finding-${f}`}>
                  <dt>{OFFICIAL_FINDING_META[f].label}</dt>
                  <dd>{OFFICIAL_FINDING_META[f].description}</dd>
                </div>
              ))}
            </dl>
            <p className="t-body">
              An authority is one of the {FINDING_AUTHORITIES}. What a victim, an advocacy group or anyone else says about a motive is not an official finding.
            </p>
            <p className="t-body">
              Only a statement that it was a hate crime or bias-motivated, or a hate-crime charge, is a finding that it was one. Authorities who say they are
              investigating it as a hate crime, or as a possible one, have not found it: that is under review.
            </p>
            <p className="t-body">
              A finding is reported as stated, not judged: the record gives what the authority said, when, and the source that reports it. A record is included on
              its own bias indicators, so it can stand while authorities say nothing, or say it was not a hate crime.
            </p>
            <More title="How findings and agencies are recorded">
              <p className="t-body">
                Each statement is a dated event on the record’s legal timeline, with the agency that made it and its source. The latest is the record’s finding; a
                later statement does not erase an earlier one. A hate-crime charge or bias enhancement counts as a finding that it was a hate crime, dated by the
                charge. A record published before findings were dated, whose bias indicators include an official finding or that records a hate-crime charge, shows
                that finding without a date.
              </p>
              <p className="t-body">
                The investigating agency is each police department, sheriff, prosecutor’s office, the FBI or other agency the sources say is investigating or
                prosecuting the incident, under the name they give it. A legal event names the agency that took the step.
              </p>
              <p className="t-body">
                The news scan fills both from the articles it reads, each event dated and citing its article; editors correct them. The Incidents & data page filters and counts
                records by finding, and every download carries it, with its date.
              </p>
            </More>
          </Section>

          <Section id="corrections" title="Corrections">
            <p className="t-body">
              Correction requests get a reply within {SLA.correctionResponseHours} hours, and material errors are fixed within {SLA.correctionFixDays} days. People
              described in a record can ask for identifying details to be removed, which happens within {SLA.privacyRemovalHours} hours.
            </p>
            <p className="t-body">
              Every change to a published record is listed in its change log, with the date and a one-line reason. Legal demands go to counsel: records are
              removed only on a legal or factual basis, never because of pressure alone.
            </p>
            <p className="t-body">
              When two records turn out to describe the same incident, a senior editor combines them: the record kept cites every source of both, the other
              record’s address leads to it, and its page says which record was combined into it and when.
            </p>
            <div>
              <Link href="/report?mode=correction" className="link">
                Request a correction
              </Link>
            </div>
          </Section>

          <Section id="language" title="Language and naming">
            <ul className="doc-list">
              <li>“Alleged” is used for anyone who has not been convicted. “Reported” is used for accounts that have not been independently confirmed.</li>
              <li>Allegations are never presented as convictions.</li>
              <li>Records use no adjectives about motive beyond what sources state, and never speculate about motive.</li>
              <li>
                A suspect is named only if authorities or court records have named them publicly and they have been charged. If charges are dropped or the
                defendant is acquitted, the record is updated within {SLA.acquittalUpdateDays} days; on request the person’s name is removed and the incident
                kept.
              </li>
              <li>
                Private individuals who were targeted are not named unless they named themselves publicly or are named in court records. Minors are never
                named. There are no home addresses and no photos of victims.
              </li>
              <li>Quotes are short (25 words or fewer) and always attributed.</li>
            </ul>
          </Section>

          <Section id="standards" title="Editorial standards">
            <div className="boxed">
              <ul className="doc-list">
                <li>No incident is published without at least one public, linkable source. Each claim states who made it.</li>
                <li>
                  The most authoritative source available is used for each fact, ranked from most to least authoritative:{' '}
                  {SOURCE_AUTHORITY_ORDER.map((t) => SOURCE_TYPE_META[t].label.toLowerCase()).join(', ')}.
                </li>
                <li>When sources conflict, the record shows both and says which source says what.</li>
                <li>Summaries are two to four neutral sentences; each ends with a marker pointing to its source.</li>
                <li>
                  Every source is archived (Internet Archive) when it is saved, so it survives link rot. Archived copies are for verification; articles are never
                  republished.
                </li>
                <li>The data pages carry no calls to action, donation prompts or political endorsements.</li>
              </ul>
            </div>
          </Section>

          <Section id="process" title="How a record is made">
            <p className="t-body">
              Every record an editor publishes is approved first. Whenever the project has two or more editors, the approval comes from a second editor who
              did not write or edit that version; while it has only one, that editor approves and publishes alone, and the record says “Reviewed and
              published by one editor.” The database itself refuses to publish a record without an approval that meets these rules. Automation finds leads
              and keeps cases current; the only records it publishes itself are the labelled records from news reports described{' '}
              <a href="#news-records">below</a>.
            </p>
            <ol className="doc-list">
              <li>
                Leads come from public submissions, news monitoring, organization and agency press releases, and court dockets. Every morning an automated
                scan reads news searches (Google News and the GDELT news index, including searches of Reuters and the Associated Press) and press releases,
                and an AI model (Claude, by Anthropic) checks each article against the inclusion criteria above. It suggests leads, and an editor reads every
                article it passes on. Articles it judges outside the criteria, roundups of headlines and incidents outside the United States are set aside
                without an editor, kept so its judgment can be checked.
              </li>
              <li>
                An editor triages each lead: new incident, update to an existing record, duplicate, or out of scope (with a reason). Possible duplicates are
                suggested by date (within three days), city and similar text.
              </li>
              <li>
                The editor drafts the record, attaches every source and writes the summary, then sets the verification level. For single-source reports the
                editor tries to reach a second source.
              </li>
              <li>
                The reviewing editor (a second editor, whenever the project has more than one) checks a fixed list before approving:
                <ul>
                  {REVIEW_CHECKLIST.map((c) => (
                    <li key={c.key}>{c.label}</li>
                  ))}
                </ul>
              </li>
              <li>A senior editor publishes. The first change-log entry reads “Published.”</li>
              <li>
                Records whose legal status is not final get a review reminder every {SLA.openCaseReviewDays} days. Any later change goes back through drafting
                and review before it appears.
              </li>
            </ol>
            {/* Its own group, boxed as the redesign separates groups of words (item 90), with the anchor on the box so its top line shows. */}
            <div id="news-records" className="boxed flex scroll-mt-6 flex-col gap-3">
              <h3 className="mt-0">Records published automatically</h3>
              <p className="t-body">
                When the project turns it on, the scan can also publish a record itself, before an editor has seen it, but only when the model is highly
                confident that a news article reports a new incident meeting all three criteria, and the article states the date, the state, the type of
                incident, what was targeted and an <span className="whitespace-nowrap">anti-Muslim</span> element, with no similar record already here. Such a
                record first cites only that article, names no one (not victims, witnesses, suspects or officials), says “allegedly” for anyone not convicted,
                and is a single-source (V1) report, left out of the verified counts. When the model clearly judges that a later news report, or an
                organization’s public statement, describes the same incident, the scan adds it to the record as a further source; once two or more independent
                news outlets have reported it (a wire story carried by several outlets counts once), the record is independently reported (V2), as any record
                would be. Only a few are published a day. Each is labelled “
                {AUTO_PUBLISHED_LABEL.replace(/\.$/, '')}” until an editor has checked it against the article and it has been approved: by a second editor, or,
                while the project has only one editor, by that editor, and then the record says “Reviewed and published by one editor.” Editors can correct or
                remove it at any time, and its change log shows that it was first published automatically.
              </p>
              <p className="t-body">
                Research into published sources (prosecutors’ releases, court records, government and research reports, news archives) finds incidents too,
                earlier ones among them, each source read in full. Such a record is published by itself only when it is independently reported (V2: two or
                more independent news outlets) or confirmed by authorities (V3: a police statement, a prosecutor’s release or a court record), every date in
                it is stated by a source, its title and summary are written from the sources with a source cited for every sentence, it names no one (the
                people charged and the statements are left for an editor to add), and no record already here may be the same incident. Anything
                less waits for an editor. Each is labelled “{AUTO_PUBLISHED_SOURCES_LABEL.replace(/\.$/, '')}”, or “
                {AUTO_PUBLISHED_LABEL.replace(/\.$/, '')}” when all its sources are news reports, until an editor has checked it against its sources and it
                has been approved, as above.
              </p>
            </div>
          </Section>

          <Section id="privacy-standards" title="Privacy">
            <p className="t-body">
              Locations are shown no more precisely than needed: usually the city, with map markers offset slightly so they do not point to a specific
              address. Exact locations are used only for public places such as a mosque, a school or a park, never for a private home. Contact details,
              addresses and files sent with reports are encrypted, seen only by editors, and never published. See the{' '}
              <Link href="/about#privacy">privacy policy</Link>.
            </p>
          </Section>

          <Section id="comparison" title="Comparison with other counts">
            <p className="t-body">
              No single source counts every <span className="whitespace-nowrap">anti-Muslim</span> incident, and each measures something different:
            </p>
            <dl className="defs">
              <div>
                <dt>FBI</dt>
                <dd>
                  Hate crime statistics count crimes reported by participating police agencies. Participation is voluntary and uneven, and many incidents are
                  never reported to police, so these figures are known to undercount.
                </dd>
              </div>
              <div>
                <dt>CAIR</dt>
                <dd>Counts complaints made to it, including civil-rights complaints that are not crimes and that may not be public.</dd>
              </div>
              <div>
                <dt>Surveys</dt>
                <dd>ISPU and other surveys measure attitudes and experiences across a sample of people, not individual events.</dd>
              </div>
              <div>
                <dt>Attorneys general</dt>
                <dd>State attorneys general publish counts using their own definitions and methods.</dd>
              </div>
              <div>
                <dt>This record</dt>
                <dd>Individual incidents that have at least one public source, with their legal outcome.</dd>
              </div>
            </dl>
            <p className="t-body">
              Its totals will differ from all of the above: it misses incidents never made public, and it includes non-criminal targeted acts that police data
              does not. Its yearly counts are set next to the FBI’s below, back to {FBI_FIRST_YEAR}; state figures will be added the same way.
            </p>
            <p className="t-body">
              In {FBI_LATEST.year}, the latest year the FBI has published, it counted {formatNumber(FBI_LATEST.report)} hate crime incidents whose one bias
              was <span className="whitespace-nowrap">anti-Islamic</span> (Muslim), reported by {formatNumber(FBI_LATEST.agencies)} law enforcement agencies.
              This record holds {plural(latestOurs, 'incident')} from that year.
            </p>
            <More id="fbi-by-year" title="The FBI and this record, year by year">
              <FbiComparison records={byYear} />
            </More>
            <p className="t-body">
              The FBI also publishes each incident it counts. Its anti-Muslim incidents since 1991, when its hate crime counts began, are on their own page,{' '}
              <Link href="/incidents/fbi">FBI hate crime reports</Link>, with counts by year and state, every incident and free downloads. They are a separate
              data set and are never added to this record’s counts.
            </p>
          </Section>

          <Section id="limits" title="Limits">
            <ul className="doc-list">
              <li>
                The record depends on public sources. Incidents that were never reported publicly are missing, and some places get more news coverage than
                others.
              </li>
              <li>Changes in how leads are found (for example, the start of automated news monitoring) can create breaks in trends. Charts mark these changes.</li>
              <li>Legal outcomes lag: a case may take years to resolve, and recent records are more likely to show early stages.</li>
              <li>Rates per Muslim resident are shown only where a credible population estimate exists, and always name the estimate used.</li>
            </ul>
          </Section>

          <Section id="data" title="The data">
            <DataDocs />
          </Section>

          <Section id="urls" title="Stable links">
            <p className="t-body">Every filtered view of the record has its own address. For example:</p>
            {/* Breaks only at its delimiters, so a phone shows all of it without a scroller. */}
            <p className="cite-box">
              <code className="url-sample">
                /incidents?
                <wbr />
                state=MI&amp;
                <wbr />
                type=VAND,THRT&amp;
                <wbr />
                from=2026-01-01
              </code>
            </p>
            <p className="t-body">
              An address without a <code className="token">v</code> parameter means verification levels V1, V2 and V3 (since December 22, 2026, before any record
              was published); without <code className="token">sort</code>, newest first. These defaults will not change again, so a cited address keeps its
              meaning. Lists are paginated in a stable order rather than scrolled endlessly, so page numbers can be cited too.
            </p>
            <p className="t-body">
              Record ids such as <code className="token">US-2026-0412</code> are permanent. If a record’s title changes, its old address redirects to the new
              one.
            </p>
          </Section>

          <Section id="versions" title="Version history">
            <dl className="defs">
              <div>
                <dt className="tabular">{METHODOLOGY_VERSION}</dt>
                <dd>In effect since {formatDate(METHODOLOGY_EFFECTIVE_DATE)}. First published version.</dd>
              </div>
            </dl>
          </Section>
        </div>
      </div>
    </main>
  )
}
