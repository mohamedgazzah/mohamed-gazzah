/**
 * The sort of the inbox into incidents (src/server/jobs/news/sort.ts): what the
 * model's answer comes to once checked (planSort), the triage reasons of the
 * leads it sets aside, and the list the model is given (sortMessage).
 */
import { describe, expect, it } from 'vitest'
import { AUTO_CLOSED_REASON_PREFIX, type StoredAssessment } from '@/lib/news-assessment'
import { sortMessage, type IncidentSort } from '@/server/jobs/news/assess'
import type { Member } from '@/server/jobs/news/groups'
import { namedTheSame } from '@/server/jobs/news/groups'
import { planSort, setAsideReason, varied, type PlanLead } from '@/server/jobs/news/sort'
import { NOT_STATED } from '../fixtures/news'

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

/** A full report: read from its page, with the place, the date and what happened. */
const full = (over: Partial<StoredAssessment> = {}) =>
  reading({
    confidence: 'high',
    incident_date: '2026-12-11',
    date_precision: 'day',
    city: 'Milwaukee',
    state_code: 'WI',
    incident_types: ['HOM'],
    target_type: 'mosque_islamic_center',
    bias_indicators: ['target_selection'],
    severity: 5,
    deaths: 1,
    article: { outlet: 'WISN', title: 'Gunman kills guard at mosque', published_date: '2026-12-11', author: null, wire: null, from_page: true },
    ...over,
  })

let n = 0
function lead(key: string, assessments: StoredAssessment[], over: Partial<PlanLead> = {}): PlanLead {
  const members = assessments.map(
    (a) =>
      ({
        id: `c-${key}-${n++}`,
        url: `https://example.com/${key}/${n}`,
        headline: `A headline ${key}`,
        outlet: 'Fictional Wire',
        assessment: a,
        createdAt: new Date(Date.UTC(2026, 11, 12, 0, n)),
      }) as unknown as Member,
  )
  const state = assessments.find((a) => a.state_code)?.state_code
  return { key, leadId: `id-${key}`, stateFips: state === 'WI' ? '55' : state === 'OR' ? '41' : null, matchedIncidentId: null, members, ...over }
}

const sort = (over: Partial<IncidentSort> = {}): IncidentSort => ({ incidents: [], set_aside: [], ...over })
const inc = (leads: string[], over: Partial<IncidentSort['incidents'][number]> = {}) => ({ leads, record: 'none', confidence: 'medium' as const, reason: 'The same shooting.', ...over })
const aside = (l: string, over: Partial<IncidentSort['set_aside'][number]> = {}) => ({ lead: l, why: 'no_incident' as const, confidence: 'high' as const, reason: 'An opinion piece.', ...over })

const A = lead('LEAD-AAAAAAAA', [reading()])
const B = lead('LEAD-BBBBBBBB', [full(), reading()])
const C = lead('LEAD-CCCCCCCC', [reading()])
const OREGON = lead('LEAD-DDDDDDDD', [full({ city: 'Portland', state_code: 'OR' })])
const NO_RECORDS = new Map<string, string | null>()

describe('planSort', () => {
  it('joins the leads of one incident into the best-informed', () => {
    const plan = planSort(sort({ incidents: [inc(['LEAD-AAAAAAAA', 'lead-bbbbbbbb', 'LEAD-CCCCCCCC'])] }), [A, B, C], NO_RECORDS)
    // B has the article read in full, with the place and the date: it keeps the others' articles.
    expect(plan.merges).toEqual([{ into: 'id-LEAD-BBBBBBBB', from: ['id-LEAD-AAAAAAAA', 'id-LEAD-CCCCCCCC'], record: null, confidence: 'medium', reason: 'The same shooting.' }])
    expect(plan.skipped).toEqual([])
  })

  it('leaves the leads apart when the model is unsure, or they are in different states', () => {
    expect(planSort(sort({ incidents: [inc(['LEAD-AAAAAAAA', 'LEAD-BBBBBBBB'], { confidence: 'low' })] }), [A, B], NO_RECORDS)).toMatchObject({
      merges: [],
      skipped: ['LEAD-AAAAAAAA, LEAD-BBBBBBBB: the model was unsure that they report one incident'],
    })
    expect(planSort(sort({ incidents: [inc(['LEAD-BBBBBBBB', 'LEAD-DDDDDDDD'])] }), [B, OREGON], NO_RECORDS)).toMatchObject({
      merges: [],
      skipped: ['LEAD-BBBBBBBB, LEAD-DDDDDDDD: in different states, so different incidents'],
    })
  })

  it('takes a lead into one incident only, and only leads listed', () => {
    const plan = planSort(sort({ incidents: [inc(['LEAD-AAAAAAAA', 'LEAD-BBBBBBBB']), inc(['LEAD-BBBBBBBB', 'LEAD-CCCCCCCC', 'LEAD-EEEEEEEE'])] }), [A, B, C], NO_RECORDS)
    expect(plan.merges).toHaveLength(1)
    expect(plan.skipped).toEqual(['LEAD-EEEEEEEE: not an open lead listed', 'LEAD-BBBBBBBB: already in another incident'])
    // Two leads whose keys are the same cannot be told apart: neither is sorted.
    const twin = { ...C, leadId: 'id-other' }
    expect(planSort(sort({ incidents: [inc(['LEAD-AAAAAAAA', 'LEAD-CCCCCCCC'])] }), [A, C, twin], NO_RECORDS).merges).toEqual([])
  })

  it('names the record an incident is, in its state, and never moves a lead from the record it names', () => {
    const records = new Map([
      ['US-2026-0007', '55'],
      ['US-2026-0008', '41'],
    ])
    expect(planSort(sort({ incidents: [inc(['LEAD-AAAAAAAA', 'LEAD-BBBBBBBB'], { record: 'US-2026-0007' })] }), [A, B], records).merges[0]).toMatchObject({ into: 'id-LEAD-BBBBBBBB', record: 'US-2026-0007' })
    expect(planSort(sort({ incidents: [inc(['LEAD-BBBBBBBB'], { record: 'US-2026-0007' })] }), [B], records).matches).toEqual([{ lead: 'id-LEAD-BBBBBBBB', record: 'US-2026-0007', reason: 'The same shooting.' }])
    expect(planSort(sort({ incidents: [inc(['LEAD-BBBBBBBB'], { record: 'US-2026-0008' })] }), [B], records)).toMatchObject({ matches: [], skipped: ['LEAD-BBBBBBBB: US-2026-0008 is in another state'] })
    expect(planSort(sort({ incidents: [inc(['LEAD-BBBBBBBB'], { record: 'US-2026-0099' })] }), [B], records).skipped).toEqual(['LEAD-BBBBBBBB: US-2026-0099 is not a record listed'])
    // A lead tied to one record joins the leads of that incident and keeps it; never another record's.
    const tied = { ...A, matchedIncidentId: 'US-2026-0007' }
    expect(planSort(sort({ incidents: [inc(['LEAD-AAAAAAAA', 'LEAD-CCCCCCCC'])] }), [tied, C], records).merges[0]).toMatchObject({ record: 'US-2026-0007' })
    expect(planSort(sort({ incidents: [inc(['LEAD-AAAAAAAA', 'LEAD-CCCCCCCC'], { record: 'US-2026-0008' })] }), [tied, C], records)).toMatchObject({
      merges: [],
      skipped: ['LEAD-AAAAAAAA, LEAD-CCCCCCCC: tied to US-2026-0007 already'],
    })
  })

  it('sets aside only what reports no specific US incident, with no doubt', () => {
    const uk = lead('LEAD-11111111', [reading({ article: { outlet: 'Westminster Labour', title: null, published_date: null, author: null, wire: null, from_page: false } })])
    const plan = planSort(
      sort({
        incidents: [inc(['LEAD-AAAAAAAA', 'LEAD-CCCCCCCC'])],
        set_aside: [aside('LEAD-11111111', { why: 'outside_us' }), aside('LEAD-AAAAAAAA'), aside('LEAD-BBBBBBBB'), aside('LEAD-DDDDDDDD', { why: 'outside_us' })],
      }),
      [A, B, C, OREGON, uk],
      NO_RECORDS,
    )
    expect(plan.setAside).toEqual([{ lead: 'id-LEAD-11111111', why: 'outside_us', reason: 'An opinion piece.' }])
    expect(plan.skipped).toEqual([
      'LEAD-AAAAAAAA: also in an incident, so not set aside',
      'LEAD-BBBBBBBB: an article read in full reports an incident',
      'LEAD-DDDDDDDD: an article read in full reports an incident',
    ])
    expect(planSort(sort({ set_aside: [aside('LEAD-CCCCCCCC', { confidence: 'medium' })] }), [C], NO_RECORDS).setAside).toEqual([])
    expect(planSort(sort({ set_aside: [aside('LEAD-CCCCCCCC')] }), [{ ...C, matchedIncidentId: 'US-2026-0007' }], NO_RECORDS).skipped).toEqual(['LEAD-CCCCCCCC: it reports US-2026-0007'])
    // A headline in a US state is not outside the United States.
    const placed = lead('LEAD-22222222', [reading({ state_code: 'TX', city: 'Plano' })])
    expect(planSort(sort({ set_aside: [aside('LEAD-22222222', { why: 'outside_us' })] }), [placed], NO_RECORDS).skipped).toEqual(['LEAD-22222222: an article places it in a US state'])
  })
})

describe('setAsideReason', () => {
  it('reads as the scan’s other automatic closings do', () => {
    expect(setAsideReason('outside_us', 'A British police force.')).toBe(`${AUTO_CLOSED_REASON_PREFIX}The incident took place outside the United States. A British police force.`)
    expect(setAsideReason('no_incident', 'An opinion piece.')).toBe(`${AUTO_CLOSED_REASON_PREFIX}Reports no specific incident. An opinion piece.`)
    expect(setAsideReason('several_incidents', '')).toMatch(new RegExp(`^${AUTO_CLOSED_REASON_PREFIX}About several incidents, none in particular`))
  })
})

describe('sortMessage', () => {
  it('lists the records and the leads, each line on one line', () => {
    const text = sortMessage({
      today: '2026-12-23',
      records: [{ id: 'US-2026-0004', title: 'Mosque\nvandalized', date: '2026-12-20', place: 'Urbana, Illinois', summary: 'A mosque was vandalized.' }],
      leads: [
        {
          key: 'LEAD-AAAAAAAA',
          reports: 3,
          readInFull: 1,
          date: '2026-12-11',
          place: 'Milwaukee, Wisconsin',
          types: ['Homicide'],
          title: 'Shooting at a mosque',
          headlines: [
            { headline: 'Gunman kills guard', outlet: 'WISN' },
            { headline: 'Mayor reacts', outlet: null },
          ],
          reading: 'A gunman killed a guard.',
        },
      ],
    })
    expect(text).toContain('Today is 2026-12-23.')
    expect(text).toContain('<record id="US-2026-0004">\nDate: 2026-12-20 · Place: Urbana, Illinois\nTitle: Mosque vandalized')
    expect(text).toContain('<lead id="LEAD-AAAAAAAA">\nReports: 3 (1 read in full)\nDate: 2026-12-11 · Place: Milwaukee, Wisconsin · Type: Homicide')
    expect(text).toContain('Headlines: “Gunman kills guard” (WISN); “Mayor reacts”')
  })
})

describe('varied', () => {
  const same = (t: string) => t
  it('lists the best-informed first, then what reports something else', () => {
    const headlines = [
      'Gunman kills guard at Milwaukee mosque',
      'Gunman kills volunteer guard at Milwaukee mosque',
      'Milwaukee mosque gunman kills guard, police say',
      'Jake Lang detained after Milwaukee rally',
      'Guard killed at Milwaukee mosque identified',
    ]
    expect(varied(headlines, same, 4, 2)).toEqual([headlines[0], headlines[1], 'Jake Lang detained after Milwaukee rally', 'Guard killed at Milwaukee mosque identified'])
  })

  it('lists each text once, none empty, and all of them when there are few', () => {
    expect(varied(['A mosque was vandalized', 'a mosque was vandalized ', '', 'Police seek a suspect'], same, 6, 3)).toEqual(['A mosque was vandalized', 'Police seek a suspect'])
    expect(varied([], same, 6, 3)).toEqual([])
  })
})

describe('namedTheSame', () => {
  it('is an open incident the reading named, never a record', () => {
    expect(namedTheSame({ known_incident: 'LEAD-184CE320' }, 'lead-184ce320')).toBe(true)
    expect(namedTheSame({ known_incident: 'LEAD-184CE320' }, 'LEAD-AAAAAAAA')).toBe(false)
    expect(namedTheSame({ known_incident: 'US-2026-0004' }, 'US-2026-0004')).toBe(false)
    expect(namedTheSame({ known_incident: '' }, '')).toBe(false)
    expect(namedTheSame({}, 'LEAD-184CE320')).toBe(false)
  })
})
