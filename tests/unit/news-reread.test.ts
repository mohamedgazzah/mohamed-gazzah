/**
 * Which articles are read again in full, and in what order
 * (src/server/jobs/news/reread.ts): those of the open leads read from their
 * headline only, the leads with fewest reports read in full first, one article
 * of each in turn, until a lead has enough read in full or has had enough
 * looked up; one GDELT did not answer for, only once due again.
 */
import { describe, expect, it } from 'vitest'
import type { RereadMark, StoredAssessment } from '@/lib/news-assessment'
import type { Member } from '@/server/jobs/news/groups'
import { FULL_PER_LEAD, MAX_TRIES, RETRY_AFTER_MS, TRIES_PER_LEAD, lookupDue, rereadQueue, type RereadLead } from '@/server/jobs/news/reread'
import { NOT_STATED } from '../fixtures/news'

const NOW = new Date('2026-12-23T12:00:00Z')

const reading = (over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...NOT_STATED,
  relevance: 'new_incident',
  confidence: 'low',
  reason: 'Headline only.',
  incident_date: null,
  date_precision: null,
  city: null,
  state_code: null,
  incident_types: [],
  target_type: null,
  bias_indicators: [],
  severity: null,
  legal_status: null,
  legal_status_date: null,
  hate_crime_charged: 'unknown',
  summary: 'A headline about an attack.',
  person_names: [],
  public_title: '',
  public_summary: [],
  possible_duplicates: [],
  article: { outlet: 'Fictional Wire', title: null, published_date: null, author: null, wire: null, from_page: false },
  ...over,
})

let n = 0
/** An article of a lead: from its headline only, unless `full`. */
function article(o: { outlet?: string; full?: boolean; day?: number; reread?: RereadMark } = {}): Member {
  n += 1
  const outlet = o.outlet ?? `Outlet ${n}`
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    url: o.full ? `https://example.com/${n}` : `https://news.google.com/rss/articles/item-${n}`,
    headline: `Headline ${n} - ${outlet}`,
    outlet,
    publishedAt: new Date(Date.UTC(2026, 11, o.day ?? 10, 12)),
    createdAt: new Date(Date.UTC(2026, 11, 20, 12, 0, n)),
    status: 'lead',
    assessment: reading({
      article: { outlet, title: o.full ? `Headline ${n}` : null, published_date: null, author: null, wire: null, from_page: !!o.full },
      ...(o.reread ? { reread: o.reread } : {}),
    }),
  } as Member
}

const lead = (name: string, members: Member[], made = 20): RereadLead => ({ leadId: name, createdAt: new Date(Date.UTC(2026, 11, made, 9)), members })

const mark = (outcome: RereadMark['outcome'], minutesAgo: number, tries = 1): RereadMark => ({ at: new Date(NOW.getTime() - minutesAgo * 60_000).toISOString(), outcome, tries })

describe('the articles read again in full', () => {
  it('come one of each lead in turn, the leads with fewest read in full, then fewest reports, then the newest first', () => {
    const a1 = article()
    const a2 = article()
    const solo = article()
    const older = article()
    const b1 = article({ full: true })
    const b2 = article()
    const queue = rereadQueue([lead('two', [a1, a2]), lead('solo', [solo]), lead('older', [older], 12), lead('one in full', [b1, b2])], NOW)
    // None read in full first: one report before two, and the newer of two leads alike first; then each lead's second.
    expect(queue.map((m) => m.id)).toEqual([solo.id, older.id, a1.id, b2.id, a2.id])
  })

  it('leave out a lead with enough read in full, and those read in full', () => {
    const done = Array.from({ length: FULL_PER_LEAD }, () => article({ full: true }))
    const rest = article()
    expect(rereadQueue([lead('done', [...done, rest])], NOW)).toEqual([])
  })

  it('take an outlet not read in full yet first, one article of each, then the earliest published', () => {
    const wisn = article({ outlet: 'WISN', full: true })
    const wisnAgain = article({ outlet: 'WISN', day: 9 })
    const late = article({ outlet: 'AFRO', day: 14 })
    const early = article({ outlet: 'AOL', day: 11 })
    const aolAgain = article({ outlet: 'AOL', day: 12 })
    const queue = rereadQueue([lead('L', [wisn, wisnAgain, late, early, aolAgain])], NOW)
    expect(queue.map((m) => m.outlet)).toEqual(['AOL', 'AFRO', 'WISN', 'AOL'])
    expect(queue[0]!.id).toBe(early.id)
  })

  it('stop at TRIES_PER_LEAD looked up in a lead, found or not', () => {
    const tried = Array.from({ length: TRIES_PER_LEAD - 2 }, () => article({ reread: mark('not_found', 5) }))
    const fresh = Array.from({ length: 5 }, () => article())
    expect(rereadQueue([lead('L', [...tried, ...fresh])], NOW)).toHaveLength(2)
  })

  it('look up again an article GDELT did not answer for only once due, MAX_TRIES times in all', () => {
    const due = article({ reread: mark('no_answer', RETRY_AFTER_MS / 60_000 + 1) })
    const soon = article({ reread: mark('no_answer', 5) })
    const failed = article({ reread: mark('failed', RETRY_AFTER_MS / 60_000 + 1) })
    const spent = article({ reread: mark('no_answer', 600, MAX_TRIES) })
    const missing = article({ reread: mark('not_found', 600) })
    const same = article({ reread: mark('same_article', 600) })
    expect([due, soon, failed, spent, missing, same].map((m) => lookupDue(m, NOW))).toEqual([true, false, true, false, false, false])
    expect(rereadQueue([lead('L', [due, soon, failed, spent, missing, same])], NOW).map((m) => m.id)).toEqual([due.id, failed.id])
    // Read again in full: never looked up again.
    expect(lookupDue(article({ full: true, reread: mark('read', 600) }), NOW)).toBe(false)
  })
})
