/**
 * The record for a lead with several reports of one incident (DECISIONS.md,
 * item 98): built from the best-informed report, every other report added as
 * a further source with what it adds; a report the scan had only the headline
 * of cited by outlet, headline, address and date and marked not read in full,
 * and not counted toward independent reporting (V2). Modelled on the attack
 * on a Milwaukee mosque, reported by a local station, the city's paper (its
 * headline only) and AFRO News (the caucus honoring the two men killed).
 */
import { describe, expect, it } from 'vitest'
import { NewsAssessmentSchema, leadTitle, type StoredAssessment } from '@/lib/news-assessment'
import { latestFinding } from '@/lib/official-finding'
import { lintSummary } from '@/lib/summary'
import { incidentDraftInput } from '@/lib/validation'
import { attachGroup, buildGroupRecord, type LeadReport } from '@/server/admin/lead-group'
import { buildLeadRecord, NO_CITY, type LeadArticle } from '@/server/admin/lead-proposal'
import { NOT_STATED } from '../fixtures/news'

const TODAY = '2026-12-22'
const LEAD = 'lead-1'

const reading = (over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'new_incident',
    confidence: 'high',
    reason: 'A gunman killed two men at a mosque; police call it a targeted attack (criteria 1–3).',
    incident_date: '2026-12-18',
    date_precision: 'day',
    city: 'Milwaukee',
    state_code: 'WI',
    incident_types: ['HOM'],
    target_type: 'mosque_islamic_center',
    bias_indicators: ['target_selection'],
    severity: 5,
    deaths: 2,
    legal_status: 'under_investigation',
    legal_status_date: '2026-12-19',
    hate_crime_charged: 'unknown',
    summary: 'Two men were shot and killed at the Islamic Society of Milwaukee while protecting worshippers.',
    person_names: [],
    public_title: 'Two men killed in shooting at the Islamic Society of Milwaukee',
    public_summary: ['Two men were shot and killed at the Islamic Society of Milwaukee while protecting worshippers, police said.', 'Police said they are investigating the shooting.'],
  }),
  possible_duplicates: [],
  ...over,
})

const article = (over: Partial<LeadArticle> & Pick<LeadArticle, 'url' | 'headline'>): LeadArticle => ({ outlet: null, publishedAt: new Date('2026-12-19T15:00:00Z'), ...over })

const WISN: LeadReport = {
  id: 'wisn',
  reading: reading(),
  model: 'claude-opus-5-5',
  article: article({ url: 'https://www.wisn.com/article/two-men-killed-milwaukee-mosque/1', headline: 'Two men killed in shooting at Islamic Society of Milwaukee', outlet: 'WISN' }),
  readInFull: true,
  foundVia: null,
}

/** The city's paper, read from its Google News headline alone: the place and type, little else. */
const JOURNAL: LeadReport = {
  id: 'journal',
  reading: reading({
    incident_date: null,
    deaths: null,
    severity: undefined,
    legal_status: null,
    legal_status_date: null,
    public_summary: [],
    summary: 'A gunman killed two people at the Islamic Society of Milwaukee.',
    match: { candidates: [], groups: [LEAD], incident_id: null, lead_id: LEAD, against: 'wisn', confidence: 'high', reason: 'The same attack.', supported_sentences: [1], new_information: false, outcome: 'grouped' },
  }),
  model: 'claude-opus-5-5',
  article: article({ url: 'https://news.google.com/rss/articles/CBMi-journal', headline: 'Gunman kills two at Islamic Society of Milwaukee mosque - Milwaukee Journal Sentinel', outlet: 'Milwaukee Journal Sentinel' }),
  readInFull: false,
  foundVia: null,
}

/** AFRO News on the caucus honoring the two men, read in full at its own address, found through GDELT. */
const AFRO: LeadReport = {
  id: 'afro',
  reading: reading({
    relevance: 'case_update',
    incident_date: null,
    summary: 'The Congressional Black Caucus honored the two men killed protecting worshippers at the Islamic Society of Milwaukee.',
    statements: [{ speaker: 'Congressional Black Caucus', speaker_role: '', organization: 'Congressional Black Caucus', statement_type: 'official', date: '2026-12-21', quote: '', paraphrase: 'The caucus honored the two men as heroes.' }],
    match: { candidates: [], groups: [LEAD], incident_id: null, lead_id: LEAD, against: 'wisn', confidence: 'high', reason: 'An honor for the victims of the attack.', supported_sentences: [1], new_information: true, outcome: 'grouped' },
  }),
  model: 'claude-opus-5-5',
  article: article({
    url: 'https://afro.com/congressional-black-caucus-honors-two-black-men-killed-while-protecting-muslim-worshippers',
    headline: 'Congressional Black Caucus honors two Black men killed while protecting muslim worshippers',
    outlet: 'AFRO News',
    publishedAt: new Date('2026-12-21T14:00:00Z'),
  }),
  readInFull: true,
  foundVia: 'https://news.google.com/rss/articles/CBMi-afro',
}

function ids() {
  let n = 0
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
}

const group = (reports: LeadReport[]) => buildGroupRecord({ reports, leadId: LEAD, today: TODAY, newId: ids() })

describe('what a lead is called', () => {
  // The incident, not what one article said of it: the lead of the Milwaukee attack is not "Officials react to ...".
  it('is its incident, as the reading of its best-informed report titles it', () => {
    const reading = { public_title: 'Shooting at the Islamic Dawah Center in Milwaukee, Wisconsin, during Friday prayers' }
    expect(leadTitle('Officials react to shooting at Milwaukee Islamic Dawah Center', reading)).toBe(reading.public_title)
    expect(leadTitle('Officials react', { public_title: '  Mosque in Plano, Texas, damaged by a thrown brick ' })).toBe('Mosque in Plano, Texas, damaged by a thrown brick')
  })

  it('is the headline it shows when no reading titles the incident (an update, a submission, a lead added by hand)', () => {
    expect(leadTitle('Arrest made in threats against Coachella mosque', { public_title: '' })).toBe('Arrest made in threats against Coachella mosque')
    expect(leadTitle('Arrest made in threats against Coachella mosque', { public_title: '   ' })).toBe('Arrest made in threats against Coachella mosque')
    expect(leadTitle('Report from the public form', null)).toBe('Report from the public form')
    expect(leadTitle('Report from the public form', undefined)).toBe('Report from the public form')
  })
})

describe('the record built from every report of the incident', () => {
  it('cites each report: the best-informed first, then each other with what it adds', () => {
    const built = group([WISN, JOURNAL, AFRO])
    const draft = built.draft!
    expect(built.missing).toEqual([])
    expect(draft.sources.map((s) => [s.outlet, s.title, s.url, s.publishedDate])).toEqual([
      ['WISN', 'Two men killed in shooting at Islamic Society of Milwaukee', WISN.article.url, '2026-12-19'],
      ['Milwaukee Journal Sentinel', 'Gunman kills two at Islamic Society of Milwaukee mosque', JOURNAL.article.url, '2026-12-19'],
      ['AFRO News', AFRO.article.headline, AFRO.article.url, '2026-12-21'],
    ])
    expect(built.reports).toEqual([
      { id: 'wisn', source: 1, readInFull: true, changes: [] },
      expect.objectContaining({ id: 'journal', source: 2, readInFull: false }),
      expect.objectContaining({ id: 'afro', source: 3, readInFull: true }),
    ])
    // Each cited on the sentence the scan found it reports, when it compared it with this lead's incident.
    expect(draft.summary).toBe('Two men were shot and killed at the Islamic Society of Milwaukee while protecting worshippers, police said.[1][2][3] Police said they are investigating the shooting.[1]')
    // What AFRO adds: the caucus's statement, citing it.
    expect(draft.statements).toEqual([expect.objectContaining({ speaker: 'Congressional Black Caucus', sourceId: draft.sources[2]!.id })])
    expect(built.filled).toContain('Sources: two other reports of this incident, each added with what it reports ([2], from its headline only; [3]).')
    expect(incidentDraftInput.safeParse(draft).success).toBe(true)
    expect(lintSummary(draft.summary, draft.sources.length)).toEqual([])
  })

  it('marks a report the scan had only the headline of, and counts only reports read in full toward V2', () => {
    const built = group([WISN, JOURNAL, AFRO])
    expect(built.draft!.editorNotes).toContain(
      'Source [2] (Milwaukee Journal Sentinel, “Gunman kills two at Islamic Society of Milwaukee mosque”, 2026-12-19) was not read in full: the scan had only its headline.',
    )
    expect(built.draft!.editorNotes).not.toContain('Source [3]')
    // WISN and AFRO, both read in full: two independent outlets.
    expect(built.draft!.verificationLevel).toBe('V2')
    expect(built.filled).toContain('Verification: V1 → V2 (independently reported), as two independent news outlets read in full report it.')

    // With the headline alone beside one article read in full, it stays V1, and says why.
    const one = group([WISN, JOURNAL])
    expect(one.draft!.verificationLevel).toBe('V1')
    expect(one.empty).toContain('Verification stays V1: a report the scan had only the headline of does not count as independent reporting.')
  })

  it('is the single report’s record when there is one', () => {
    const alone = group([WISN])
    const single = buildLeadRecord({ reading: WISN.reading, model: WISN.model, article: WISN.article, leadId: LEAD, today: TODAY, newId: ids() })
    expect(alone.draft).toEqual(single.draft)
    expect(alone.reports).toEqual([{ id: 'wisn', source: 1, readInFull: true, changes: [] }])
  })

  it('is confirmed by authorities (V3) when a prosecutor’s release, a court record or a police statement read in full reports it', () => {
    // Research's sources (src/server/jobs/research/import.ts): the kind of source is the research's.
    const release: LeadReport = {
      ...WISN,
      id: 'doj',
      model: 'Claude Code research',
      article: article({ url: 'https://www.justice.gov/opa/pr/man-charged-milwaukee-mosque-shooting', headline: 'Man charged with hate crimes in Milwaukee mosque shooting', outlet: 'U.S. Department of Justice', leadSource: 'research', sourceType: 'prosecutor' }),
    }
    const alone = group([release])
    expect(alone.draft!.verificationLevel).toBe('V3')
    expect(alone.draft!.sources[0]!.sourceType).toBe('prosecutor')
    const line = 'Verification: V1 → V3 (confirmed by authorities), as a prosecutor’s release read in full (U.S. Department of Justice) reports it.'
    expect(alone.filled).toContain(line)
    expect(alone.draft!.editorNotes).toContain(line)
    // With a news report too, the release still settles it.
    const both = group([release, AFRO])
    expect(both.draft!.verificationLevel).toBe('V3')
    expect(both.draft!.sources.map((s) => s.sourceType)).toEqual(['prosecutor', 'news'])
    // An advocacy group's release does not confirm it, nor does an official source read only from its headline.
    expect(group([{ ...release, article: { ...release.article, sourceType: 'advocacy_org' } }]).draft!.verificationLevel).toBe('V1')
    expect(group([{ ...release, readInFull: false }]).draft!.verificationLevel).toBe('V1')
  })

  it('is built from the first report that makes a record, when the best-ranked does not', () => {
    // A report with no type makes no record; the next one does, and the first is added to it.
    const vague: LeadReport = { ...JOURNAL, id: 'vague', reading: reading({ incident_types: [], match: undefined }) }
    const built = group([vague, WISN])
    expect(built.draft!.sources.map((s) => s.url)).toEqual([WISN.article.url, JOURNAL.article.url])
    expect(built.reports.map((r) => [r.id, r.source])).toEqual([
      ['wisn', 1],
      ['vague', 2],
    ])
  })

  it('takes the city from a later report when the best-informed names only the state, and only from a report of that state', () => {
    const stateOnly: LeadReport = { ...WISN, id: 'state-only', reading: reading({ city: null }) }
    const built = group([stateOnly, AFRO])
    expect(built.draft!.city).toBe('Milwaukee')
    expect(built.draft!.locationPrecision).toBe('city')
    expect(built.reports.find((r) => r.id === 'afro')!.changes).toContain('Fills in what the record leaves unstated, as the article reports: city: Milwaukee.')
    expect(built.empty).not.toContain(NO_CITY)
    expect(built.empty).toContain('Map position: none, so the map shows it by state; the city, Milwaukee, is from a later report.')
    expect(incidentDraftInput.safeParse(built.draft).success).toBe(true)
    // A report that places it in another state gives no city of this one.
    const elsewhere: LeadReport = { ...AFRO, id: 'elsewhere', reading: { ...AFRO.reading, city: 'Chicago', state_code: 'IL' } }
    const kept = group([stateOnly, elsewhere])
    expect(kept.draft!.city).toBeNull()
    expect(kept.draft!.locationPrecision).toBe('state')
    expect(kept.empty).toContain(NO_CITY)
  })

  it('takes the day from a later report when the best-informed gives only the month or the year, and only a day within it', () => {
    const month: LeadReport = { ...WISN, id: 'month', reading: reading({ incident_date: '2026-12-01', date_precision: 'month' }) }
    const day: LeadReport = { ...AFRO, id: 'day', reading: { ...AFRO.reading, incident_date: '2026-12-18', date_precision: 'day' } }
    const built = group([month, day])
    expect([built.draft!.dateStart, built.draft!.datePrecision]).toEqual(['2026-12-18', 'day'])
    expect(built.reports.find((r) => r.id === 'day')!.changes).toContain('Fills in what the record leaves unstated, as the article reports: date: Dec 18, 2026.')
    expect(incidentDraftInput.safeParse(built.draft).success).toBe(true)
    // Only the year: the month a report gives, within it.
    const year: LeadReport = { ...WISN, id: 'year', reading: reading({ incident_date: '2026-01-01', date_precision: 'year' }) }
    const inMonth: LeadReport = { ...AFRO, id: 'in-month', reading: { ...AFRO.reading, incident_date: '2026-12-01', date_precision: 'month' } }
    expect([group([year, inMonth]).draft!.dateStart, group([year, inMonth]).draft!.datePrecision]).toEqual(['2026-12-01', 'month'])
    // A day in another month is another account of when, not a closer one: the record keeps its own.
    const otherMonth: LeadReport = { ...AFRO, id: 'other-month', reading: { ...AFRO.reading, incident_date: '2026-11-28', date_precision: 'day' } }
    const kept = group([month, otherMonth])
    expect([kept.draft!.dateStart, kept.draft!.datePrecision]).toEqual(['2026-12-01', 'month'])
    expect(kept.reports.find((r) => r.id === 'other-month')!.changes.join(' ')).not.toMatch(/date:/)
    // A record dated to the day keeps its day.
    expect(group([WISN, { ...day, reading: { ...day.reading, incident_date: '2026-12-17' } }]).draft!.dateStart).toBe('2026-12-18')
  })
})

describe('the agencies, findings and legal steps of every report', () => {
  const MPD = 'Milwaukee Police Department'
  // The station, read first: the investigation and, that day, the police reviewing whether it was a hate crime.
  const station: LeadReport = {
    ...WISN,
    reading: reading({
      agencies_involved: [MPD],
      official_finding: 'under_review',
      legal_steps: [
        { event_type: 'under_investigation', date: '2026-12-19', description: 'Police opened an investigation.', agency: MPD },
        { event_type: 'finding_under_review', date: '2026-12-19', description: 'Police said they are reviewing whether the attack was a hate crime.', agency: MPD },
      ],
    }),
  }
  // A report published the evening of the attack: it was reported to police (before the station's latest step), and the state's justice department is helping.
  const evening: LeadReport = {
    id: 'evening',
    reading: reading({
      legal_status: 'reported',
      legal_status_date: '2026-12-18',
      agencies_involved: ['Wisconsin Department of Justice'],
      legal_steps: [{ event_type: 'reported', date: '2026-12-18', description: 'The shooting was reported to police.', agency: MPD }],
      match: { ...JOURNAL.reading.match!, supported_sentences: [] },
    }),
    model: 'claude-opus-5-5',
    article: article({ url: 'https://www.tmj4.com/news/local-news/milwaukee-mosque-shooting', headline: 'Shooting reported at Milwaukee mosque', outlet: 'TMJ4', publishedAt: new Date('2026-12-18T23:00:00Z') }),
    readInFull: true,
    foundVia: null,
  }
  // AFRO, read in full: the FBI said it was a hate crime (named only on that step).
  const afro: LeadReport = {
    ...AFRO,
    reading: {
      ...AFRO.reading,
      official_finding: 'hate_crime',
      agencies_involved: [],
      legal_steps: [{ event_type: 'finding_hate_crime', date: '2026-12-20', description: 'The FBI said the attack was a hate crime.', agency: 'FBI' }],
    },
  }
  // The paper's headline, the same day as AFRO: "under review", with no date.
  const paper: LeadReport = { ...JOURNAL, reading: { ...JOURNAL.reading, official_finding: 'under_review' }, article: { ...JOURNAL.article, publishedAt: new Date('2026-12-21T12:00:00Z') } }

  it('carries each one’s agencies and dated findings, and its steps from the incident on, in the order they were published', () => {
    const built = group([station, afro, paper, evening])
    const draft = built.draft!
    expect(incidentDraftInput.safeParse(draft).success).toBe(true)
    // Sources: the station first, then as published (the paper's headline before AFRO, the same day).
    expect(built.reports.map((r) => [r.id, r.source])).toEqual([
      ['wisn', 1],
      ['evening', 2],
      ['journal', 3],
      ['afro', 4],
    ])
    expect(draft.agenciesInvolved).toEqual([MPD, 'Wisconsin Department of Justice', 'FBI'])
    const n = (id: string) => draft.sources.findIndex((x) => x.id === id) + 1
    expect(draft.legalEvents.map((e) => [e.eventType, e.date, e.agency, n(e.sourceId!)]).sort((x, y) => String(x[1]).localeCompare(String(y[1])))).toEqual([
      ['reported', '2026-12-18', MPD, 2],
      ['under_investigation', '2026-12-19', MPD, 1],
      ['finding_under_review', '2026-12-19', MPD, 1],
      ['finding_hate_crime', '2026-12-20', 'FBI', 4],
    ])
    // The latest finding is the FBI's, dated: the paper's undated headline does not undo it.
    expect(latestFinding(draft.legalEvents.map((e) => ({ date: e.date, event_type: e.eventType })))).toMatchObject({ finding: 'hate_crime', date: '2026-12-20' })
    expect(draft.biasIndicators).toContain('official_finding')
    // A step older than the record's latest does not move its status back.
    expect(draft.legalStatus).toBe('under_investigation')
    const evening2 = built.reports.find((r) => r.id === 'evening')!
    expect(evening2.changes).toContain('Adds the legal step “Reported”, Dec 18, 2026, citing the article.')
    expect(evening2.changes).toContain('Investigating agency: adds Wisconsin Department of Justice.')
    expect(built.reports.find((r) => r.id === 'afro')!.changes).toEqual(expect.arrayContaining(['Investigating agency: adds FBI.', expect.stringMatching(/^Adds the official finding \(.*hate crime.*\), Dec 20, 2026, FBI, citing the article\.$/)]))
  })

  it('gives every report added to a record the record’s window, as when each is added alone', () => {
    const current = buildLeadRecord({ reading: station.reading, model: 'claude-opus-5-5', article: station.article, leadId: 'lead-0', today: TODAY, newId: ids() }).draft!
    const att = attachGroup(current, { reports: [afro, evening], recordId: 'US-2026-0900', leadId: LEAD, today: TODAY, newId: ids() })
    // The evening report's step predates the record's latest: left out, and said; its agency is still added.
    expect(att.draft.legalEvents.some((e) => e.eventType === 'reported')).toBe(false)
    expect(att.skipped.some((x) => x.includes('before the record’s latest legal event'))).toBe(true)
    expect(att.draft.agenciesInvolved).toEqual([MPD, 'Wisconsin Department of Justice', 'FBI'])
    expect(att.draft.legalEvents.filter((e) => e.eventType === 'finding_hate_crime').map((e) => [e.date, e.agency])).toEqual([['2026-12-20', 'FBI']])
  })
})

describe('every report added to the record it reports', () => {
  // A record already here, from Wisconsin Public Radio.
  const current = buildLeadRecord({
    reading: reading(),
    model: 'claude-opus-5-5',
    article: article({ url: 'https://www.wpr.org/news/milwaukee-mosque-shooting', headline: 'Two killed at Milwaukee mosque', outlet: 'Wisconsin Public Radio' }),
    leadId: 'lead-0',
    today: TODAY,
    newId: ids(),
  }).draft!
  const onRecord = (r: LeadReport): LeadReport => ({ ...r, reading: { ...r.reading, match: { ...r.reading.match!, lead_id: null, incident_id: 'US-2026-0900', supported_sentences: [1] } } })

  it('adds each as a source, the headline marked, V2 from the reports read in full', () => {
    const att = attachGroup(current, { reports: [onRecord(JOURNAL), onRecord(AFRO)], recordId: 'US-2026-0900', leadId: LEAD, today: TODAY, newId: ids() })
    expect(att.draft.sources.map((s) => s.outlet)).toEqual(['Wisconsin Public Radio', 'Milwaukee Journal Sentinel', 'AFRO News'])
    expect(att.changes).toContain('Adds the article as source [2]: Milwaukee Journal Sentinel, “Gunman kills two at Islamic Society of Milwaukee mosque”.')
    expect(att.changes).toContain(`Adds the article as source [3]: AFRO News, “${AFRO.article.headline}”.`)
    expect(att.changes).toContain('Verification: V1 → V2 (independently reported), as two independent news outlets read in full report it.')
    expect(att.draft.verificationLevel).toBe('V2')
    expect(att.draft.editorNotes).toContain('Source [2] (Milwaukee Journal Sentinel, “Gunman kills two at Islamic Society of Milwaukee mosque”, 2026-12-19) was not read in full')
    expect(att.publicNote).toContain('Marked it independently reported (V2)')
    expect(att.reports.map((r) => [r.id, r.source])).toEqual([
      ['journal', 2],
      ['afro', 3],
    ])
  })

  it('marks it confirmed by authorities (V3) when the lead brings a prosecutor’s release read in full, alone or with others, and says so publicly', () => {
    const release: LeadReport = onRecord({
      ...AFRO,
      id: 'doj',
      model: 'Claude Code research',
      article: article({ url: 'https://www.justice.gov/opa/pr/man-charged-milwaukee-mosque-shooting', headline: 'Man charged with hate crimes in Milwaukee mosque shooting', outlet: 'U.S. Department of Justice', leadSource: 'research', sourceType: 'prosecutor' }),
    })
    const line = 'Verification: V1 → V3 (confirmed by authorities), as a prosecutor’s release read in full (U.S. Department of Justice) reports it.'
    const alone = attachGroup(current, { reports: [release], recordId: 'US-2026-0900', leadId: LEAD, today: TODAY, newId: ids() })
    expect(alone.draft.verificationLevel).toBe('V3')
    expect(alone.changes).toContain(line)
    expect(alone.publicNote).toContain('marked it confirmed by authorities (V3)')
    const both = attachGroup(current, { reports: [onRecord(JOURNAL), release], recordId: 'US-2026-0900', leadId: LEAD, today: TODAY, newId: ids() })
    expect(both.draft.verificationLevel).toBe('V3')
    expect(both.changes).toContain(line)
    expect(both.publicNote).toContain('Marked it confirmed by authorities (V3)')
    expect(both.publicNote).not.toContain('V2')
  })

  it('leaves the level of a record that cites an official source already to its editors, when news is added', () => {
    // The editors kept this record at V2 though it cites a court record: adding news does not judge that source again.
    const cited = { ...current, verificationLevel: 'V2' as const, sources: [{ ...current.sources[0]!, sourceType: 'court_record' as const }] }
    const att = attachGroup(cited, { reports: [onRecord(JOURNAL), onRecord(AFRO)], recordId: 'US-2026-0900', leadId: LEAD, today: TODAY, newId: ids() })
    expect(att.draft.verificationLevel).toBe('V2')
    expect(att.changes.some((c) => c.startsWith('Verification'))).toBe(false)
    const one = attachGroup(cited, { reports: [onRecord(AFRO)], recordId: 'US-2026-0900', leadId: LEAD, today: TODAY, newId: ids() })
    expect(one.draft.verificationLevel).toBe('V2')
  })

  it('fills in the city of a record that names only the state, from a report of that state', () => {
    const stateOnly = buildLeadRecord({
      reading: reading({ city: null }),
      model: 'claude-opus-5-5',
      article: article({ url: 'https://www.wpr.org/news/wisconsin-mosque-shooting', headline: 'Two killed at a Wisconsin mosque', outlet: 'Wisconsin Public Radio' }),
      leadId: 'lead-0',
      today: TODAY,
      newId: ids(),
    }).draft!
    expect([stateOnly.city, stateOnly.locationPrecision]).toEqual([null, 'state'])
    const att = attachGroup(stateOnly, { reports: [onRecord(WISN)], recordId: 'US-2026-0900', leadId: LEAD, today: TODAY, newId: ids() })
    expect([att.draft.city, att.draft.locationPrecision]).toEqual(['Milwaukee', 'city'])
    expect(att.changes).toContain('Fills in what the record leaves unstated, as the article reports: city: Milwaukee.')
    expect(incidentDraftInput.safeParse(att.draft).success).toBe(true)
  })

  it('does not count a headline toward V2', () => {
    const att = attachGroup(current, { reports: [onRecord(JOURNAL), { ...onRecord(JOURNAL), id: 'again', article: { ...JOURNAL.article, url: 'https://news.google.com/rss/articles/CBMi-other', outlet: 'Fox6 Milwaukee' } }], recordId: 'US-2026-0900', leadId: LEAD, today: TODAY, newId: ids() })
    expect(att.draft.sources).toHaveLength(3)
    expect(att.draft.verificationLevel).toBe('V1')
    expect(att.changes.some((c) => c.startsWith('Verification'))).toBe(false)
    expect(att.skipped).toContain('Verification stays V1: a report the scan had only the headline of does not count as independent reporting.')
  })
})
