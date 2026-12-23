/**
 * The sort of the inbox into incidents (src/server/jobs/news/sort.ts): what the
 * model's answer, the incident each lead reports, comes to once checked
 * (planSort), the triage reasons of the leads it sets aside, and the list the
 * model is given (sortMessage).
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

const sort = (...leads: IncidentSort['leads']): IncidentSort => ({ leads })
/** The model's answer for one lead: the incident it reports. */
const says = (l: string, incident: string, over: Partial<IncidentSort['leads'][number]> = {}) => ({ lead: l, incident, confidence: 'medium' as const, reason: 'The same shooting.', ...over })
const own = (l: string) => says(l, 'own', { confidence: 'high', reason: '' })
const aside = (l: string, why = 'no_incident', over: Partial<IncidentSort['leads'][number]> = {}) => says(l, why, { confidence: 'high', reason: 'An opinion piece.', ...over })

const A = lead('LEAD-AAAAAAAA', [reading()])
const B = lead('LEAD-BBBBBBBB', [full(), reading()])
const C = lead('LEAD-CCCCCCCC', [reading()])
const OREGON = lead('LEAD-DDDDDDDD', [full({ city: 'Portland', state_code: 'OR' })])
const NO_RECORDS = new Map<string, string | null>()

describe('planSort', () => {
  it('joins every lead tied to one incident into the best-informed, however the ties chain', () => {
    // C is A's incident, A is B's: all three are one.
    const plan = planSort(sort(says('LEAD-AAAAAAAA', 'lead-bbbbbbbb'), own('LEAD-BBBBBBBB'), says('LEAD-CCCCCCCC', 'LEAD-AAAAAAAA')), [A, B, C], NO_RECORDS)
    // B has the article read in full, with the place and the date: it keeps the others' articles.
    expect(plan.merges).toEqual([{ into: 'id-LEAD-BBBBBBBB', from: ['id-LEAD-AAAAAAAA', 'id-LEAD-CCCCCCCC'], record: null, confidence: 'medium', reason: 'The same shooting.' }])
    expect(plan).toMatchObject({ matches: [], setAside: [], suggestions: [], unanswered: [], skipped: [] })
    // Leads that are each their own incident change nothing.
    expect(planSort(sort(own('LEAD-AAAAAAAA'), own('LEAD-BBBBBBBB')), [A, B], NO_RECORDS)).toMatchObject({ merges: [], matches: [], setAside: [], skipped: [] })
  })

  it('leaves a tie the model is unsure of to the editors, and never joins leads in different states', () => {
    expect(planSort(sort(says('LEAD-AAAAAAAA', 'LEAD-BBBBBBBB', { confidence: 'low', reason: 'Perhaps the same shooting.' }), own('LEAD-BBBBBBBB')), [A, B], NO_RECORDS)).toMatchObject({
      merges: [],
      suggestions: [{ lead: 'id-LEAD-AAAAAAAA', otherLead: 'id-LEAD-BBBBBBBB', reason: 'Perhaps the same shooting.' }],
      skipped: [],
    })
    expect(planSort(sort(says('LEAD-BBBBBBBB', 'LEAD-DDDDDDDD'), own('LEAD-DDDDDDDD')), [B, OREGON], NO_RECORDS)).toMatchObject({
      merges: [],
      skipped: ['LEAD-BBBBBBBB and LEAD-DDDDDDDD: in different states, so different incidents'],
    })
    // The surest tie is made first, so a doubtful one that contradicts it does not undo it.
    const plan = planSort(sort(says('LEAD-AAAAAAAA', 'LEAD-DDDDDDDD'), own('LEAD-BBBBBBBB'), says('LEAD-CCCCCCCC', 'LEAD-AAAAAAAA'), own('LEAD-DDDDDDDD')), [A, B, C, OREGON], NO_RECORDS)
    expect(plan.merges).toEqual([{ into: 'id-LEAD-DDDDDDDD', from: ['id-LEAD-AAAAAAAA', 'id-LEAD-CCCCCCCC'], record: null, confidence: 'medium', reason: 'The same shooting.' }])
    const surest = planSort(sort(says('LEAD-AAAAAAAA', 'LEAD-BBBBBBBB', { confidence: 'high' }), own('LEAD-BBBBBBBB'), says('LEAD-CCCCCCCC', 'LEAD-DDDDDDDD'), says('LEAD-DDDDDDDD', 'LEAD-AAAAAAAA')), [A, B, C, OREGON], NO_RECORDS)
    expect(surest.merges.map((m) => [m.into, ...m.from])).toEqual([['id-LEAD-BBBBBBBB', 'id-LEAD-AAAAAAAA'], ['id-LEAD-DDDDDDDD', 'id-LEAD-CCCCCCCC']])
    expect(surest.skipped).toEqual(['LEAD-DDDDDDDD and LEAD-AAAAAAAA: in different states, so different incidents'])
    // A suggestion that could not be made is none: another state.
    expect(planSort(sort(says('LEAD-BBBBBBBB', 'LEAD-DDDDDDDD', { confidence: 'low' }), own('LEAD-DDDDDDDD')), [B, OREGON], NO_RECORDS)).toMatchObject({ suggestions: [], skipped: [] })
    // A suggestion the other ties settle is not shown.
    const settled = planSort(sort(says('LEAD-AAAAAAAA', 'LEAD-BBBBBBBB', { confidence: 'low' }), own('LEAD-BBBBBBBB'), says('LEAD-CCCCCCCC', 'LEAD-AAAAAAAA', { confidence: 'high' }), says('LEAD-CCCCCCCC', 'LEAD-BBBBBBBB')), [A, B, C], NO_RECORDS)
    expect(settled.suggestions).toEqual([{ lead: 'id-LEAD-AAAAAAAA', otherLead: 'id-LEAD-BBBBBBBB', reason: 'The same shooting.' }])
    const both = planSort(sort(says('LEAD-AAAAAAAA', 'LEAD-BBBBBBBB', { confidence: 'low' }), says('LEAD-BBBBBBBB', 'LEAD-CCCCCCCC'), says('LEAD-CCCCCCCC', 'LEAD-AAAAAAAA')), [A, B, C], NO_RECORDS)
    expect(both).toMatchObject({ suggestions: [], merges: [{ into: 'id-LEAD-BBBBBBBB', from: ['id-LEAD-AAAAAAAA', 'id-LEAD-CCCCCCCC'] }] })
  })

  it('answers only for leads listed, each once, and lists again a lead not answered for', () => {
    const plan = planSort(
      sort(says('LEAD-AAAAAAAA', 'LEAD-BBBBBBBB'), says('LEAD-AAAAAAAA', 'LEAD-CCCCCCCC'), own('LEAD-BBBBBBBB'), says('LEAD-EEEEEEEE', 'LEAD-AAAAAAAA'), says('LEAD-DDDDDDDD', 'LEAD-99999999'), says('LEAD-CCCCCCCC', 'US-2026-0099')),
      [A, B, C, OREGON, lead('LEAD-FFFFFFFF', [reading()])],
      NO_RECORDS,
    )
    expect(plan.merges).toEqual([{ into: 'id-LEAD-BBBBBBBB', from: ['id-LEAD-AAAAAAAA'], record: null, confidence: 'medium', reason: 'The same shooting.' }])
    expect(plan.unanswered).toEqual(['id-LEAD-FFFFFFFF'])
    expect(plan.skipped).toEqual([
      'LEAD-AAAAAAAA: answered twice; the first answer stands',
      'LEAD-EEEEEEEE: not an open lead listed',
      'LEAD-DDDDDDDD: LEAD-99999999 is not an open lead listed',
      'LEAD-CCCCCCCC: US-2026-0099 is not a record listed',
      '1 lead was not answered for; it is sorted again next time',
    ])
    // Two leads whose keys are the same cannot be told apart: neither is sorted.
    const twin = { ...C, leadId: 'id-other' }
    expect(planSort(sort(says('LEAD-AAAAAAAA', 'LEAD-CCCCCCCC'), own('LEAD-CCCCCCCC')), [A, C, twin], NO_RECORDS)).toMatchObject({
      merges: [],
      skipped: ['LEAD-AAAAAAAA: LEAD-CCCCCCCC is not a lead that can be told apart', 'LEAD-CCCCCCCC: two leads share this id, so neither is sorted'],
    })
  })

  it('names the record an incident is, in its state, joins the leads of that record, and never moves a lead from the record it names', () => {
    const records = new Map([
      ['US-2026-0007', '55'],
      ['US-2026-0008', '41'],
    ])
    // Two leads that report one record's incident become one, naming it.
    expect(planSort(sort(says('LEAD-AAAAAAAA', 'US-2026-0007'), says('LEAD-BBBBBBBB', 'us-2026-0007')), [A, B], records).merges).toEqual([
      { into: 'id-LEAD-BBBBBBBB', from: ['id-LEAD-AAAAAAAA'], record: 'US-2026-0007', confidence: 'medium', reason: 'The same shooting.' },
    ])
    expect(planSort(sort(says('LEAD-BBBBBBBB', 'US-2026-0007')), [B], records).matches).toEqual([{ lead: 'id-LEAD-BBBBBBBB', record: 'US-2026-0007', reason: 'The same shooting.' }])
    expect(planSort(sort(says('LEAD-BBBBBBBB', 'US-2026-0008')), [B], records)).toMatchObject({ matches: [], skipped: ['LEAD-BBBBBBBB and US-2026-0008: US-2026-0008 is in another state'] })
    // A lead tied to one record joins the leads of that incident and keeps it; never another record's.
    const tied = { ...A, matchedIncidentId: 'US-2026-0007' }
    expect(planSort(sort(own('LEAD-AAAAAAAA'), says('LEAD-CCCCCCCC', 'LEAD-AAAAAAAA')), [tied, C], records).merges).toEqual([
      { into: 'id-LEAD-AAAAAAAA', from: ['id-LEAD-CCCCCCCC'], record: 'US-2026-0007', confidence: 'medium', reason: 'The same shooting.' },
    ])
    // Of two ties as sure as each other that cannot both hold, the one answered first is made.
    expect(planSort(sort(says('LEAD-AAAAAAAA', 'LEAD-CCCCCCCC'), says('LEAD-CCCCCCCC', 'US-2026-0008')), [tied, C], records)).toMatchObject({
      merges: [{ into: 'id-LEAD-AAAAAAAA', from: ['id-LEAD-CCCCCCCC'], record: 'US-2026-0007' }],
      matches: [],
      skipped: ['LEAD-CCCCCCCC and US-2026-0008: tied to US-2026-0007 and US-2026-0008, so different incidents'],
    })
    expect(planSort(sort(says('LEAD-CCCCCCCC', 'US-2026-0008'), says('LEAD-AAAAAAAA', 'LEAD-CCCCCCCC')), [tied, C], records)).toMatchObject({
      merges: [],
      matches: [{ lead: 'id-LEAD-CCCCCCCC', record: 'US-2026-0008' }],
      skipped: ['LEAD-AAAAAAAA and LEAD-CCCCCCCC: tied to US-2026-0007 and US-2026-0008, so different incidents'],
    })
    // Leads the scan tied to the same record are one incident, whatever the model says of them; of those it answered for.
    const tiedToo = { ...C, matchedIncidentId: 'US-2026-0007' }
    expect(planSort(sort(own('LEAD-AAAAAAAA'), own('LEAD-CCCCCCCC')), [tied, tiedToo], records).merges).toEqual([
      { into: 'id-LEAD-AAAAAAAA', from: ['id-LEAD-CCCCCCCC'], record: 'US-2026-0007', confidence: 'high', reason: 'The news scan found that each reports US-2026-0007.' },
    ])
    expect(planSort(sort(own('LEAD-AAAAAAAA')), [tied, tiedToo], records)).toMatchObject({ merges: [], unanswered: ['id-LEAD-CCCCCCCC'] })
  })

  it('sets aside only what reports no specific US incident, with no doubt', () => {
    const uk = lead('LEAD-11111111', [reading({ article: { outlet: 'Westminster Labour', title: null, published_date: null, author: null, wire: null, from_page: false } })])
    const plan = planSort(
      sort(aside('LEAD-11111111', 'outside_us'), aside('LEAD-AAAAAAAA'), aside('LEAD-BBBBBBBB'), says('LEAD-CCCCCCCC', 'LEAD-AAAAAAAA'), aside('LEAD-DDDDDDDD', 'OUTSIDE_US')),
      [A, B, C, OREGON, uk],
      NO_RECORDS,
    )
    expect(plan.setAside).toEqual([{ lead: 'id-LEAD-11111111', why: 'outside_us', reason: 'An opinion piece.' }])
    expect(plan.skipped).toEqual([
      'LEAD-AAAAAAAA: another lead or a record reports its incident, so it is not set aside',
      'LEAD-BBBBBBBB: an article read in full reports an incident',
      'LEAD-DDDDDDDD: an article read in full reports an incident',
    ])
    expect(planSort(sort(aside('LEAD-CCCCCCCC', 'no_incident', { confidence: 'medium' })), [C], NO_RECORDS)).toMatchObject({
      setAside: [],
      skipped: ['LEAD-CCCCCCCC: the model was not sure it reports no specific US incident'],
    })
    expect(planSort(sort(aside('LEAD-CCCCCCCC')), [{ ...C, matchedIncidentId: 'US-2026-0007' }], NO_RECORDS).skipped).toEqual(['LEAD-CCCCCCCC: it reports US-2026-0007'])
    // A headline in a US state is not outside the United States.
    const placed = lead('LEAD-22222222', [reading({ state_code: 'TX', city: 'Plano' })])
    expect(planSort(sort(aside('LEAD-22222222', 'outside_us')), [placed], NO_RECORDS).skipped).toEqual(['LEAD-22222222: an article places it in a US state'])
    expect(planSort(sort(aside('LEAD-CCCCCCCC', 'several_incidents')), [C], NO_RECORDS).setAside).toEqual([{ lead: 'id-LEAD-CCCCCCCC', why: 'several_incidents', reason: 'An opinion piece.' }])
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
          named: [
            { id: 'LEAD-BBBBBBBB', count: 2 },
            { id: 'US-2026-0004', count: 1 },
          ],
        },
      ],
    })
    expect(text).toContain('Today is 2026-12-23.')
    expect(text).toContain('<record id="US-2026-0004">\nDate: 2026-12-20 · Place: Urbana, Illinois\nTitle: Mosque vandalized')
    expect(text).toContain('<lead id="LEAD-AAAAAAAA">\nReports: 3 (1 read in full)\nDate: 2026-12-11 · Place: Milwaukee, Wisconsin · Type: Homicide')
    expect(text).toContain('Headlines: “Gunman kills guard” (WISN); “Mayor reacts”')
    expect(text).toContain('Its articles’ readings named: LEAD-BBBBBBBB (2 articles), US-2026-0004\n</lead>')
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
