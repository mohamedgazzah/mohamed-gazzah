/**
 * An incident record. Used by the public page and by the admin editor's live
 * preview, so editors see exactly what will be published. Pure
 * presentational: no data fetching, safe in server and client trees.
 */
import Link from 'next/link'
import type { ReactNode } from 'react'
import {
  ALLEGATION_STATUSES,
  BIAS_INDICATOR_META,
  CONVICTION_STATUSES,
  INCIDENT_TYPE_META,
  INCLUSION_START_DATE,
  LEGAL_EVENT_META,
  LEGAL_EVENT_TYPES,
  LOCATION_PRECISION_META,
  OFFICIAL_FINDING_META,
  PERPETRATOR_TYPE_META,
  SEVERITY_META,
  SOURCE_TYPE_META,
  STATEMENT_TYPE_META,
  STATEMENT_TYPES,
  TARGET_ATTRIBUTE_META,
  TARGET_TYPE_META,
  VERIFICATION_META,
  YES_NO_UNKNOWN_META,
  type BiasIndicator,
  type DatePrecision,
  type IncidentType,
  type LegalStatus,
  type LocationPrecision,
  type PerpetratorType,
  type Severity,
  type SourceType,
  type TargetAttribute,
  type TargetType,
  type VerificationLevel,
  type YesNoUnknown,
} from '@/db/enums'
import type { PublicCase, PublicChange, PublicLegalEvent, PublicSource, PublicStatement } from '@/db/schema'
import { autoPublishedLabel } from '@/lib/auto-publish'
import { caseProgress } from '@/lib/case-progress'
import { formatDate, formatDateRange, formatPlace, formatTimestamp, plural } from '@/lib/format'
import { BACKFILL_NOTE } from '@/lib/inclusion'
import { investigatingAgencies, officialFinding } from '@/lib/official-finding'
import { SINGLE_EDITOR_LABEL } from '@/lib/single-editor'
import { stateName } from '@/lib/states'
import { legalLabel } from './Badges'
import { Diamond, VERIFICATION_DIAMOND } from './Diamond'
import { verificationWords } from './RecordList'
import { SourceRef } from './SourceRef'
import { Summary } from './Summary'

export type IncidentViewData = {
  id: string
  title: string
  summary: string
  dateStart: string
  dateEnd: string | null
  datePrecision: DatePrecision
  city: string | null
  stateCode: string
  locationPrecision: LocationPrecision
  incidentTypes: IncidentType[]
  targetType: TargetType
  targetAttributes: TargetAttribute[]
  severity: Severity
  deaths: number | null
  injuries: number | null
  propertyDamage: YesNoUnknown
  perpetratorType: PerpetratorType
  perpetratorCount: number | null
  perpetratorNames: string[]
  biasIndicators: BiasIndicator[]
  verificationLevel: VerificationLevel
  legalStatus: LegalStatus | null
  hateCrimeCharged: YesNoUnknown
  /** The agencies the record lists; those its legal events name are added from them (src/lib/official-finding.ts). */
  agenciesInvolved: string[]
  sourceTypes: SourceType[]
  sources: PublicSource[]
  legalEvents: PublicLegalEvent[]
  statements: PublicStatement[]
  cases: PublicCase[]
  changeLog: PublicChange[]
  isDemo: boolean
  autoPublished?: boolean
  /** Approved and published by one editor alone (one-editor mode, src/lib/single-editor.ts). */
  singleEditorReview?: boolean
  /** Records combined into this one because they described the same incident, and when (DECISIONS.md, item 99). */
  combined?: { id: string; date: string }[]
  updatedAt: string | null
}

/** What is known comes first: "1 person injured; deaths not stated". */
function casualties(deaths: number | null, injuries: number | null): string {
  if (deaths === null && injuries === null) return 'Not stated in sources'
  const d = deaths === null ? 'deaths not stated' : deaths === 0 ? 'no deaths reported' : plural(deaths, 'death')
  const inj = injuries === null ? 'injuries not stated' : injuries === 0 ? 'no injuries reported' : plural(injuries, 'person injured', 'people injured')
  const parts = deaths === null && injuries !== null ? [inj, d] : [d, inj]
  const text = parts.join('; ')
  return text[0]!.toUpperCase() + text.slice(1)
}

/** Statuses before any charge: a hate-crime charge cannot be "unknown" when no charge is known. */
const PRE_CHARGE: readonly LegalStatus[] = ['reported', 'under_investigation', 'suspect_identified', 'no_arrest', 'not_prosecuted']

/** "Unknown" reads as a finding; the sources simply do not say. */
const yesNo = (v: YesNoUnknown) => (v === 'unknown' ? 'Not stated in sources' : YES_NO_UNKNOWN_META[v].label)

/** "Stated motive, hate-crime charge": a list of labels as one phrase. */
const phrase = (labels: string[]) => labels.map((l, i) => (i ? l[0]!.toLowerCase() + l.slice(1) : l)).join(', ')

/** A source's kind as a reader says it: "Police statement", "Court filing", "News report". */
const SOURCE_KIND: Record<SourceType, string> = {
  news: 'News report',
  police: 'Police statement',
  prosecutor: 'Prosecutor’s statement',
  court_record: 'Court filing',
  government: 'Government statement',
  advocacy_org: 'Advocacy group release',
  academic: 'Research publication',
  social_media: 'Social media post',
  victim_statement: 'Statement by the person targeted',
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function Block({ id, title, className = 'record-block', children }: { id: string; title: string; className?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={className}>
      <h2 id={id} className="t-block">
        {title}
      </h2>
      {children}
    </section>
  )
}

export function IncidentView({
  data,
  preview = false,
  actions,
  side,
  children,
}: {
  data: IncidentViewData
  preview?: boolean
  /** Cite, copy and correct: the links under the facts. */
  actions?: ReactNode
  /** A line under the links (when the record was last updated). */
  side?: ReactNode
  /** More of the record's column after its change log: the citation, related records. */
  children?: ReactNode
}) {
  const idPrefix = `rec-${data.id || 'draft'}`
  const publicLevel = data.verificationLevel === 'V0' ? null : data.verificationLevel
  const convicted = data.legalStatus ? CONVICTION_STATUSES.includes(data.legalStatus) : false
  const alleged = data.legalStatus ? ALLEGATION_STATUSES.includes(data.legalStatus) : false
  const statementsByType = STATEMENT_TYPES.map((t) => ({ type: t, items: data.statements.filter((s) => s.statement_type === t) })).filter((g) => g.items.length)
  const nextDate = data.cases.map((c) => c.next_date).filter((d): d is string => !!d).sort()[0] ?? null
  const order = (t: (typeof LEGAL_EVENT_TYPES)[number]) => LEGAL_EVENT_TYPES.indexOf(t)
  const events = [...data.legalEvents].sort((a, b) => a.date.localeCompare(b.date) || order(a.event_type) - order(b.event_type))
  const steps = caseProgress({ events, status: data.legalStatus, dateStart: data.dateStart, sourceDates: data.sources.map((s) => s.published_date) })
  const place = formatPlace(data.city, data.stateCode) || stateName(data.stateCode)
  const agencies = investigatingAgencies(data.agenciesInvolved, data.legalEvents)
  const finding = officialFinding(data.legalEvents, data)
  const ref = (n: number | null) =>
    n ? (
      <>
        {'\u2060'}
        <SourceRef n={n} href={`#${idPrefix}-source-${n}`} />
      </>
    ) : null

  return (
    <article aria-labelledby={`${idPrefix}-title`} className="record">
      <div className="record-head">
        <h1 id={`${idPrefix}-title`} className="t-display">
          {data.title || 'Untitled draft'}
        </h1>
        <section aria-label="Record status" className="record-status">
          <div className="record-verification">
            {publicLevel ? (
              <>
                <Diamond kind={VERIFICATION_DIAMOND[publicLevel]} />
                {verificationWords(publicLevel, data.sourceTypes)}
              </>
            ) : (
              'V0: unverified, cannot be published'
            )}
          </div>
          {data.singleEditorReview ? <p className="record-review">{SINGLE_EDITOR_LABEL}</p> : null}
        </section>
        {data.autoPublished ? (
          <p className="record-flag" role="note">
            {autoPublishedLabel(data.sourceTypes)} It was published automatically from the {data.sources.length > 1 ? 'sources it cites' : 'source it cites'},
            which an AI model judged to meet the inclusion criteria. It names no one. <Link href="/methodology#news-records">How these records are made</Link>
          </p>
        ) : null}
        {data.isDemo ? (
          <p className="record-flag" role="note">
            This is a fictional demonstration record used for development. It describes no real event.
          </p>
        ) : null}
        {data.dateStart < INCLUSION_START_DATE ? (
          <p className="record-flag" role="note">
            <span className="font-semibold">Backfill.</span> {BACKFILL_NOTE} <Link href="/methodology#inclusion">What is included</Link>
          </p>
        ) : null}
        {data.combined?.map((c) => (
          <p key={c.id} className="record-flag" role="note">
            {c.id} was combined into this record on {formatDate(c.date, 'day', 'long')}, because both described the same incident.{' '}
            <Link href="/methodology#corrections">How records are corrected</Link>
          </p>
        ))}
      </div>

      <div className="grid-row record-body">
        <div className="col record-main">
          <section aria-labelledby={`${idPrefix}-summary`}>
            <h2 id={`${idPrefix}-summary`} className="sr-only">
              Summary
            </h2>
            <p className="record-summary">
              {data.summary ? <Summary text={data.summary} idPrefix={`${idPrefix}-source`} /> : preview ? <em>No summary yet.</em> : null}
            </p>
          </section>

          <Block id={`${idPrefix}-progress`} title="Case progress" className="record-block case">
            <ol className="steps">
              {steps.map((s) => (
                <li key={s.key} className={s.done ? 'step-done' : 'step-open'}>
                  <Diamond kind={s.done ? 'full' : 'outline'} />
                  <span className="step-text">
                    <span className="step-label">{s.label}</span>
                    <span className="step-date">{s.text}</span>
                  </span>
                </li>
              ))}
            </ol>
            <p className="t-note">
              {alleged ? 'Not convicted. ' : ''}
              Anyone charged is presumed innocent until a court rules.
              {nextDate ? ` Next court date: ${formatDate(nextDate)}.` : ''}
            </p>
          </Block>

          <Block id={`${idPrefix}-sources`} title="Sources">
            {data.sources.length ? (
              <ol className="ruled-list">
                {data.sources.map((s) => (
                  <li key={s.n} id={`${idPrefix}-source-${s.n}`}>
                    <span className="item-text">
                      <span className="item-name">
                        <span className="src-num tabular">{s.n}. </span>
                        {SOURCE_KIND[s.source_type]}
                      </span>
                      <span className="item-meta">
                        {s.outlet}
                        {s.published_date ? `, ${formatDate(s.published_date)}` : ''}
                      </span>
                    </span>
                    <span className="item-links">
                      <a
                        href={s.url}
                        rel="noopener noreferrer nofollow"
                        target="_blank"
                        className="source-link"
                        aria-label={`Open “${s.title}”${s.author ? ` by ${s.author}` : ''} (${s.outlet}, opens in a new tab)`}
                      >
                        Open
                      </a>
                      {s.archived_url ? (
                        <a href={s.archived_url} rel="noopener noreferrer nofollow" target="_blank" aria-label={`Archived copy of “${s.title}” (opens in a new tab)`}>
                          Archived copy
                        </a>
                      ) : (
                        <span className="item-pending">Archive pending</span>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="field-error">No sources. A record cannot be published without at least one source.</p>
            )}
          </Block>

          {events.length || data.cases.length ? (
            <Block id={`${idPrefix}-legal`} title="Legal timeline">
              <ol className="ruled-list">
                {events.map((e, i) => (
                  <li key={i}>
                    <span className="item-text">
                      <span className="item-name">
                        {LEGAL_EVENT_META[e.event_type].label}
                        {e.source_n ? (
                          <>
                            {'\u2060'}
                            <SourceRef n={e.source_n} href={`#${idPrefix}-source-${e.source_n}`} />
                          </>
                        ) : null}
                      </span>
                      <span className="item-meta">
                        {e.agency ? `${e.agency}, ` : ''}
                        <time dateTime={e.date}>{formatDate(e.date)}</time>
                        {data.cases.length > 1 && e.case_id ? `, case ${e.case_id}` : ''}
                      </span>
                      {e.description ? <span className="item-body">{e.description}</span> : null}
                    </span>
                  </li>
                ))}
                {data.cases.map((c) => (
                  <li key={c.id}>
                    <span className="item-text">
                      <span className="item-name">{c.name}</span>
                      <span className="item-meta">
                        {[c.court, c.docket_number ? `Docket ${c.docket_number}` : null, c.next_date ? `Next court date ${formatDate(c.next_date)}` : null]
                          .filter(Boolean)
                          .join(', ') || 'Court case'}
                      </span>
                    </span>
                    {c.courtlistener_url ? (
                      <span className="item-links">
                        <a href={c.courtlistener_url} rel="noopener noreferrer nofollow">
                          Docket on CourtListener
                        </a>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ol>
            </Block>
          ) : null}

          {statementsByType.length ? (
            <Block id={`${idPrefix}-statements`} title="Statements">
              <ul className="ruled-list">
                {statementsByType.flatMap((g) =>
                  g.items.map((s, i) => (
                    <li key={`${g.type}-${i}`}>
                      <span className="item-text">
                        <span className="item-name">{s.quote ? `“${s.quote}”` : s.paraphrase}</span>
                        <span className="item-meta">
                          {s.quote ? '' : 'Paraphrase. '}
                          {s.speaker}
                          {[s.speaker_role, s.organization].filter(Boolean).length ? `, ${[s.speaker_role, s.organization].filter(Boolean).join(', ')}` : ''}
                          {s.date ? `, ${formatDate(s.date)}` : ''}. {STATEMENT_TYPE_META[g.type].label}
                          {s.source_n ? (
                            <>
                              {'\u2060'}
                              <SourceRef n={s.source_n} href={`#${idPrefix}-source-${s.source_n}`} />
                            </>
                          ) : null}
                        </span>
                      </span>
                    </li>
                  )),
                )}
              </ul>
            </Block>
          ) : null}

          <Block id={`${idPrefix}-changes`} title="Change log">
            {data.changeLog.length ? (
              <ol className="ruled-list">
                {data.changeLog.map((c, i) => (
                  <li key={i}>
                    <span className="item-text">
                      <span className="item-name">{c.note}</span>
                      <span className="item-meta">
                        <time dateTime={c.date}>{formatTimestamp(c.date)}</time>
                        {c.changed_fields.length ? `. Changed: ${c.changed_fields.join(', ').replaceAll('_', ' ')}` : ''}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="t-body">{preview ? 'The first entry will read “Published.”' : 'No changes recorded.'}</p>
            )}
          </Block>

          {children}
        </div>

        <div className="col record-side">
          <div className="boxed box-side facts-box">
            <h2 id={`${idPrefix}-facts`} className="sr-only">
              Key facts
            </h2>
            <dl className="facts">
              <Fact term="Date">
                {formatDateRange(data.dateStart, data.dateEnd, data.datePrecision)}
                {data.datePrecision !== 'day' ? ` (only the ${data.datePrecision} is known)` : ''}
              </Fact>
              <Fact term="Place">{place}</Fact>
              <Fact term="Mapped at">{LOCATION_PRECISION_META[data.locationPrecision].label}</Fact>
              <Fact term="Type">{data.incidentTypes.map((t) => INCIDENT_TYPE_META[t].label).join(', ') || 'Not set'}</Fact>
              <Fact term="Target">
                {TARGET_TYPE_META[data.targetType].label}
                {data.targetAttributes.length ? `: ${data.targetAttributes.map((a) => TARGET_ATTRIBUTE_META[a].label).join(', ')}` : ''}
              </Fact>
              <Fact term="Severity">
                {data.severity} of 5, {SEVERITY_META[data.severity].label.toLowerCase()}
              </Fact>
              <Fact term="Legal status">{data.legalStatus ? legalLabel(data.legalStatus, data.hateCrimeCharged) : 'Not set'}</Fact>
              <Fact term="Hate-crime charge">
                {data.hateCrimeCharged === 'unknown' && data.legalStatus && PRE_CHARGE.includes(data.legalStatus) ? 'No charges known' : yesNo(data.hateCrimeCharged)}
              </Fact>
              <Fact term="Investigating agency">
                {agencies.length
                  ? agencies.map((a) => (
                      <span key={a.name} className="fact-line">
                        {a.name}
                        {ref(a.sourceN)}
                      </span>
                    ))
                  : 'None named in sources'}
              </Fact>
              <Fact term="Official bias finding">
                <span className="fact-line">
                  {OFFICIAL_FINDING_META[finding.finding].label}
                  {ref(finding.sourceN)}
                </span>
                {/* Who stated it and when, a line each, so neither breaks in the narrow column. */}
                {finding.agency ? <span className="fact-meta">{finding.agency}</span> : null}
                {finding.date ? (
                  <span className="fact-meta">
                    <time dateTime={finding.date}>{formatDate(finding.date)}</time>
                  </span>
                ) : finding.finding !== 'no_statement' ? (
                  <span className="fact-meta">Date not recorded</span>
                ) : null}
              </Fact>
              <Fact term="Perpetrator">
                {/* "Unknown" reads as a finding; the sources simply do not say. */}
                {data.perpetratorType === 'unknown' ? 'Not identified in sources' : PERPETRATOR_TYPE_META[data.perpetratorType].label}
                {data.perpetratorCount ? `, ${plural(data.perpetratorCount, 'person', 'people')}` : ''}
                {data.perpetratorNames.length ? `. ${convicted ? 'Convicted' : 'Charged, not convicted'}: ${data.perpetratorNames.join(', ')}` : ''}
              </Fact>
              <Fact term="Injuries and deaths">{casualties(data.deaths, data.injuries)}</Fact>
              <Fact term="Property damage">{yesNo(data.propertyDamage)}</Fact>
              <Fact term="Bias indicators">{data.biasIndicators.length ? phrase(data.biasIndicators.map((b) => BIAS_INDICATOR_META[b].label)) : 'None recorded'}</Fact>
              {publicLevel ? (
                <Fact term="Verification">
                  {VERIFICATION_META[publicLevel].description}{' '}
                  <Link href={`/methodology#verification-${publicLevel.toLowerCase()}`}>How we verify</Link>
                </Fact>
              ) : null}
              {data.combined?.length ? <Fact term="Combined from">{data.combined.map((c) => c.id).join(', ')}</Fact> : null}
              <Fact term="Record">{data.id || 'New draft'}</Fact>
            </dl>
          </div>
          {actions ? <div className="record-actions no-print">{actions}</div> : null}
          {side ? <p className="t-small">{side}</p> : null}
        </div>
      </div>
    </article>
  )
}
