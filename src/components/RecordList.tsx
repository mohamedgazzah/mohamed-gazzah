import Link from 'next/link'
import type { ReactNode } from 'react'
import { INCIDENT_TYPE_META, INCLUSION_START_DATE, type PublicVerificationLevel, type SourceType } from '@/db/enums'
import { autoPublishedLabel } from '@/lib/auto-publish'
import { formatDateRange, formatPlace } from '@/lib/format'
import { BACKFILL_LABEL } from '@/lib/inclusion'
import { incidentPath } from '@/lib/slug'
import type { IncidentListItem } from '@/server/public/incidents'
import { legalLabel, verificationLabel } from './Badges'
import { Diamond, VERIFICATION_DIAMOND } from './Diamond'
import { Highlight } from './Highlight'
import { TableKeyboardNav } from './TableKeyboardNav'

/** A level as the lists and keys say it: the authority for V3 when sources name it, "Single source" for V1. */
export function verificationWords(level: PublicVerificationLevel, sourceTypes: readonly SourceType[] = []): string {
  return level === 'V1' ? 'Single source' : verificationLabel(level, sourceTypes)
}

/** The verification mark and its words, as one line. */
export function VerificationLine({ level, sourceTypes, className = 'vline' }: { level: PublicVerificationLevel; sourceTypes?: readonly SourceType[]; className?: string }) {
  return (
    <span className={className}>
      <Diamond kind={VERIFICATION_DIAMOND[level]} />
      {verificationWords(level, sourceTypes)}
    </span>
  )
}

/**
 * One record in a list: its date, title, place and type, how it is verified
 * and where the case stands. The whole row opens the record. On phones the
 * date and status share the first line, and the type is left to the record.
 */
export function RecordRow({ item, query }: { item: IncidentListItem; query?: string | null }) {
  const types = item.incidentTypes.map((t) => INCIDENT_TYPE_META[t].label).join(', ')
  return (
    <Link href={incidentPath(item.id, item.slug)} className="record-row" data-record-id={item.id}>
      <span className="col rr-date tabular">{formatDateRange(item.dateStart, item.dateEnd, item.datePrecision)}</span>
      <span className="col rr-main">
        <span className="rr-title">
          <Highlight text={item.title} query={query} />
        </span>
        <span className="rr-sub">
          {formatPlace(item.city, item.stateCode)}
          <span className="rr-type">. {types}</span>
          {item.isDemo ? '. Demo record, fictional' : ''}
        </span>
      </span>
      <span className="col rr-verification">
        <VerificationLine level={item.verificationLevel} sourceTypes={item.sourceTypes} />
        {item.autoPublished ? <span className="rr-label">{autoPublishedLabel(item.sourceTypes)}</span> : null}
        {item.dateStart < INCLUSION_START_DATE ? <span className="rr-label">{BACKFILL_LABEL}</span> : null}
      </span>
      <span className="col rr-status">{legalLabel(item.legalStatus, item.hateCrimeCharged)}</span>
    </Link>
  )
}

export function RecordList({ items, query, label }: { items: IncidentListItem[]; query?: string | null; label?: string }) {
  return (
    <TableKeyboardNav>
      <ul className="record-list" aria-label={label}>
        {items.map((i) => (
          <li key={i.id}>
            <RecordRow item={i} query={query} />
          </li>
        ))}
      </ul>
    </TableKeyboardNav>
  )
}

/** What the three marks mean, with a note at the other end of the line. */
export function VerificationKey({ children }: { children?: ReactNode }) {
  return (
    <div className="verification-key">
      <div>
        {(['V3', 'V2', 'V1'] as const).map((v) => (
          <span key={v}>
            <Diamond kind={VERIFICATION_DIAMOND[v]} />
            {v === 'V3' ? 'Confirmed by authorities' : verificationWords(v)}
          </span>
        ))}
      </div>
      {children ? <span>{children}</span> : null}
    </div>
  )
}
