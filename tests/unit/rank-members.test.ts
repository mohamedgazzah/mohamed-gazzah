/**
 * Which report of an incident its record is built from (rankMembers): the
 * best-informed, and of reports that inform it equally well, the more
 * authoritative kind of source, then the one with the more exact date
 * (DECISIONS.md, item 107). Research files every source of an incident at the
 * same moment, so without these the choice fell to the reports' random ids.
 */
import { describe, expect, it } from 'vitest'
import type { SourceType } from '@/db/enums'
import { NewsAssessmentSchema, type StoredAssessment } from '@/lib/news-assessment'
import { rankMembers, type Member } from '@/server/jobs/news/groups'
import { NOT_STATED } from '../fixtures/news'

/** A source's reading of the 2001 graffiti at a worship center in Sterling, Virginia. */
const reading = (over: Partial<StoredAssessment> = {}, kind?: SourceType): StoredAssessment => ({
  ...NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'new_incident',
    confidence: 'high',
    reason: 'Anti-Muslim graffiti at a Muslim worship center (criteria 1–3).',
    incident_date: '2001-09-12',
    date_precision: 'day',
    city: 'Sterling',
    state_code: 'VA',
    incident_types: ['VAND'],
    target_type: 'mosque_islamic_center',
    bias_indicators: ['slur'],
    severity: 2,
    legal_status: null,
    legal_status_date: null,
    hate_crime_charged: 'unknown',
    summary: 'The worship center was spray-painted with insults to Muslims.',
    person_names: [],
    public_title: 'Worship center in Sterling, Virginia, spray-painted with insults to Muslims',
    public_summary: ['The worship center was spray-painted with insults to Muslims, the source says.'],
  }),
  possible_duplicates: [],
  article: { outlet: 'A source', title: 'A page', published_date: '2002-01-01', author: null, wire: null, from_page: true, ...(kind ? { source_type: kind } : {}) },
  ...over,
})

/** One report, all filed at the same moment, as research files an incident's sources; ids in the order given. */
const at = new Date('2026-12-23T21:00:00Z')
const member = (id: string, a: StoredAssessment) => ({ id, url: `https://example.org/${id}`, assessment: a, createdAt: at }) as unknown as Member
const first = (...ms: Member[]) => rankMembers(ms)[0]!.id
/** Every order of the reports picks the same one. */
const firstInAnyOrder = (ms: Member[]) => new Set([first(...ms), first(...[...ms].reverse())])

describe('the report a record is built from', () => {
  it('of sources of one kind informing it equally, has the exact date: a day before a month before a year, whatever the ids', () => {
    const day = member('z-day', reading())
    const month = member('a-month', reading({ incident_date: '2001-09-01', date_precision: 'month' }))
    const year = member('b-year', reading({ incident_date: '2001-01-01', date_precision: 'year' }))
    expect(rankMembers([year, month, day]).map((m) => m.id)).toEqual(['z-day', 'a-month', 'b-year'])
    // A reading stored before the precision was kept counts as to the day.
    const older = member('y-older', reading({ date_precision: undefined }))
    expect(firstInAnyOrder([month, older])).toEqual(new Set(['y-older']))
  })

  it('of sources read equally well, is the more authoritative kind: an official record, a government report, the news, a study, an advocate', () => {
    const cair = member('a-cair', reading({}, 'advocacy_org'))
    const usccr = member('z-usccr', reading({}, 'government'))
    // The graffiti in Sterling: the Civil Rights Commission's committees' report, not the council's, whatever the ids.
    expect(firstInAnyOrder([cair, usccr])).toEqual(new Set(['z-usccr']))
    const court = member('y-court', reading({}, 'court_record'))
    const news = member('x-news', reading({}, 'news'))
    const study = member('w-study', reading({}, 'academic'))
    expect(rankMembers([cair, study, news, usccr, court]).map((m) => m.id)).toEqual(['y-court', 'z-usccr', 'x-news', 'w-study', 'a-cair'])
    // The scan's own articles have no kind, and count as news.
    const scan = member('v-scan', reading())
    expect(firstInAnyOrder([cair, scan])).toEqual(new Set(['v-scan']))
  })

  it('weighs the kind of source and the date only among equals: a surer or fuller reading comes first', () => {
    // Equally informed: the prosecutor's release, though it gives only the month; the record takes the day from the news (attachToRecord).
    const prosecutorMonth = member('a-prosecutor', reading({ incident_date: '2001-09-01', date_precision: 'month' }, 'prosecutor'))
    const newsDay = member('z-news', reading({}, 'news'))
    expect(firstInAnyOrder([prosecutorMonth, newsDay])).toEqual(new Set(['a-prosecutor']))
    // A surer reading, or one that states more, comes before a more authoritative kind.
    const unsure = member('b-court', reading({ confidence: 'medium' }, 'court_record'))
    const sure = member('y-cair', reading({}, 'advocacy_org'))
    expect(firstInAnyOrder([unsure, sure])).toEqual(new Set(['y-cair']))
    const fuller = member('x-cair', reading({ public_summary: ['The worship center was spray-painted with insults to Muslims.', 'Members found it before a blood drive.'] }, 'advocacy_org'))
    const court = member('c-court', reading({}, 'court_record'))
    expect(firstInAnyOrder([court, fuller])).toEqual(new Set(['x-cair']))
  })

  it('is one with a title and summary to publish, before a source that is surer or states more but has none', () => {
    // The 2012 fire at the Joplin mosque: a network's report of the fire, and a wire report of the sentence with no text of its own.
    const steps: StoredAssessment['legal_steps'] = [
      { event_type: 'charged', date: '2013-01-01', description: 'Charged with the fire.', agency: 'U.S. Attorney' },
      { event_type: 'plea_entered', date: '2013-09-01', description: 'Pleaded guilty.', agency: 'U.S. Attorney' },
      { event_type: 'sentenced', date: '2014-01-01', description: 'Sentenced.', agency: 'U.S. District Court' },
    ]
    const said: StoredAssessment['statements'] = [{ speaker: 'The U.S. Attorney', speaker_role: 'prosecutor', organization: 'U.S. Attorney', statement_type: 'official', date: '', quote: '', paraphrase: 'Called it a crime of hate.' }]
    const sentence = member('a-wire', reading({ public_title: '', public_summary: [], legal_steps: steps, statements: said }, 'news'))
    const fire = member('z-station', reading({}, 'news'))
    expect(firstInAnyOrder([sentence, fire])).toEqual(new Set(['z-station']))
    // The report of the fire is less sure the fire was anti-Muslim than the report of the sentence: the record still takes its text
    // from the report of the fire, and its relevance from all of them.
    const unsure = member('y-network', reading({ confidence: 'medium' }, 'news'))
    expect(firstInAnyOrder([sentence, unsure])).toEqual(new Set(['y-network']))
    // Of two with text, the surer, as before.
    expect(firstInAnyOrder([unsure, fire])).toEqual(new Set(['z-station']))
  })
})
