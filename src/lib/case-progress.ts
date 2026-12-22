/**
 * A record's case progress in five steps (reported, arrest, charges, court,
 * outcome), read from its dated legal events and its legal status, for the
 * record page. A step is filled only when a dated event shows it; a step not
 * reached says why: not yet, not recorded (a later step happened without
 * one), none (the case closed before it), or not known.
 */
import { FINAL_LEGAL_STATUSES, LEGAL_STATUS_META, type LegalEventType, type LegalStatus } from '@/db/enums'

export type ProgressStep = { key: 'reported' | 'arrest' | 'charged' | 'court' | 'outcome'; label: string; done: boolean; text: string }

type Event = { date: string; event_type: LegalEventType }

const MONTHS = ['Jan', 'Feb', 'March', 'April', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec']

/** "Dec 11" in the incident's year, "Dec 11, 2027" in another. */
export function stepDate(iso: string, year: string): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  const md = `${MONTHS[m! - 1]} ${d}`
  return String(y) === year ? md : `${md}, ${y}`
}

const OUTCOMES: readonly LegalEventType[] = ['convicted', 'acquitted', 'dismissed', 'plea_deal', 'deferred', 'sentenced', 'verdict']
const OUTCOME_WORDS: Partial<Record<LegalEventType, string>> = {
  convicted: LEGAL_STATUS_META.convicted.label,
  acquitted: LEGAL_STATUS_META.acquitted.label,
  dismissed: LEGAL_STATUS_META.dismissed.label,
  plea_deal: LEGAL_STATUS_META.plea_deal.label,
  deferred: LEGAL_STATUS_META.deferred.label,
  sentenced: LEGAL_STATUS_META.sentenced.label,
  verdict: 'Verdict',
}

export function caseProgress({
  events,
  status,
  dateStart,
  sourceDates = [],
}: {
  events: readonly Event[]
  status: LegalStatus | null
  dateStart: string
  /** The sources' publication dates: when the incident was first reported, if no event says. */
  sourceDates?: readonly (string | null)[]
}): ProgressStep[] {
  const year = dateStart.slice(0, 4)
  const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date))
  const first = (types: readonly LegalEventType[]) => sorted.find((e) => types.includes(e.event_type)) ?? null
  const latest = (types: readonly LegalEventType[]) => [...sorted].reverse().find((e) => types.includes(e.event_type)) ?? null
  const has = (t: LegalEventType) => sorted.some((e) => e.event_type === t) || status === t

  const reportedOn = first(['reported'])?.date ?? sorted[0]?.date ?? [...sourceDates].filter((d): d is string => !!d).sort()[0] ?? dateStart
  const arrest = first(['arrested'])
  const charged = first(['charged', 'hate_crime_charge_filed'])
  const court = first(['arraignment', 'in_court', 'plea_entered', 'trial'])
  const outcome = latest(OUTCOMES)
  const died = first(['suspect_deceased'])

  const steps: ProgressStep[] = [
    { key: 'reported', label: 'Reported', done: true, text: stepDate(reportedOn, year) },
    { key: 'arrest', label: 'Arrest made', done: !!arrest, text: arrest ? stepDate(arrest.date, year) : '' },
    { key: 'charged', label: 'Charged', done: !!charged, text: charged ? stepDate(charged.date, year) : '' },
    { key: 'court', label: 'In court', done: !!court, text: court ? stepDate(court.date, year) : '' },
    {
      key: 'outcome',
      label: 'Outcome',
      done: !!outcome || !!died,
      text: outcome ? `${OUTCOME_WORDS[outcome.event_type]}, ${stepDate(outcome.date, year)}` : died ? `Suspect died, ${stepDate(died.date, year)}` : '',
    },
  ]
  const closed = !!status && FINAL_LEGAL_STATUSES.includes(status)
  for (const [i, s] of steps.entries()) {
    if (s.done) continue
    const later = steps.slice(i + 1).some((x) => x.done)
    if (s.key === 'arrest' && has('no_arrest')) s.text = 'No arrest'
    else if (s.key === 'charged' && has('not_prosecuted')) s.text = 'Charges declined'
    else if (later) s.text = 'Not recorded'
    else if (closed) s.text = 'None'
    else if (status === 'unknown') s.text = 'Not known'
    else s.text = 'Not yet'
  }
  return steps
}
