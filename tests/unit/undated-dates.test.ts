/**
 * Dates no source gives (DECISIONS.md, item 108). When a report does not say
 * when a legal step was taken or when authorities made a finding, the record
 * builder dates it the day the article was published (else the incident's
 * date) and says so; it now also marks it, so that a further report that
 * states the date gives it, a finding another report dates already is not
 * added twice, and a record with a date still guessed is never published
 * without an editor (src/server/jobs/research/publish.ts). Modelled on a
 * sentencing reported by a local station days after a prosecutor's release.
 */
import { describe, expect, it } from 'vitest'
import { NewsAssessmentSchema, type StoredAssessment } from '@/lib/news-assessment'
import { buildGroupRecord, type LeadReport } from '@/server/admin/lead-group'
import { attachToRecord, buildLeadRecord, type LeadArticle } from '@/server/admin/lead-proposal'
import { NOT_STATED } from '../fixtures/news'

const TODAY = '2026-12-23'
const LEAD = 'lead-1'

function ids() {
  let n = 0
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
}

const reading = (over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'new_incident',
    confidence: 'high',
    reason: 'A man attacked worshippers leaving a mosque, shouting anti-Muslim slurs (criteria 1–3).',
    incident_date: '2023-03-10',
    date_precision: 'day',
    city: 'Tampa',
    state_code: 'FL',
    incident_types: ['ASLT'],
    target_type: 'mosque_islamic_center',
    bias_indicators: ['slur'],
    severity: 3,
    legal_status: 'sentenced',
    legal_status_date: null,
    official_finding: 'hate_crime',
    hate_crime_charged: 'unknown',
    summary: 'A man who attacked worshippers outside a Tampa mosque was sentenced.',
    person_names: [],
    public_title: 'Worshippers attacked outside a mosque in Tampa, Florida',
    public_summary: ['A man attacked worshippers leaving a mosque in Tampa, shouting anti-Muslim slurs, prosecutors said.', 'He was sentenced in federal court.'],
  }),
  possible_duplicates: [],
  ...over,
})

const article = (over: Partial<LeadArticle> & Pick<LeadArticle, 'url' | 'headline'>): LeadArticle => ({ outlet: null, publishedAt: new Date('2024-08-14T15:00:00Z'), ...over })

/** The local station, days later: the sentencing and the hate-crime finding, neither dated. */
const STATION: LeadReport = {
  id: 'station',
  reading: reading(),
  model: 'claude-opus-5-5',
  article: article({ url: 'https://www.example-station.com/news/tampa-mosque-attack-sentenced', headline: 'Man sentenced for attack outside Tampa mosque', outlet: 'Example Station' }),
  readInFull: true,
  foundVia: null,
}

const report = (id: string, over: Partial<StoredAssessment>, art: Partial<LeadArticle> & Pick<LeadArticle, 'url' | 'headline'>, readInFull = true): LeadReport => ({
  id,
  reading: reading({ ...over, match: { candidates: [], groups: [LEAD], incident_id: null, lead_id: LEAD, against: 'station', confidence: 'high', reason: 'The same attack.', supported_sentences: [1], new_information: true, outcome: 'grouped' } }),
  model: 'claude-opus-5-5',
  article: article(art),
  readInFull,
  foundVia: null,
})

/** The U.S. Attorney's release: the day of the sentencing, and the hate-crime charge with its date. */
const RELEASE = report(
  'release',
  {
    legal_status_date: '2024-08-09',
    legal_steps: [{ event_type: 'sentenced', date: '2024-08-09', description: '', agency: 'U.S. Attorney’s Office for the Middle District of Florida' }],
  },
  {
    url: 'https://www.justice.gov/usao-mdfl/pr/tampa-man-sentenced-hate-crime-mosque',
    headline: 'Tampa man sentenced for hate crime at mosque',
    outlet: 'U.S. Attorney’s Office, Middle District of Florida',
    publishedAt: new Date('2024-08-09T16:00:00Z'),
    sourceType: 'prosecutor',
  },
)

const news = (id: string, sentenced: string, readInFull = true, publishedAt = new Date('2024-08-12T12:00:00Z')) =>
  report(
    id,
    { legal_status_date: sentenced, legal_steps: [{ event_type: 'sentenced', date: sentenced, description: '', agency: '' }] },
    { url: `https://www.${id}.example/tampa-mosque-sentencing`, headline: 'Man sentenced in Tampa mosque attack', outlet: id, publishedAt },
    readInFull,
  )

const group = (reports: LeadReport[]) => buildGroupRecord({ reports, leadId: LEAD, today: TODAY, newId: ids() })

describe('a date the report does not give', () => {
  it('is the day the article was published, said so, and marked as dated by default', () => {
    const built = buildLeadRecord({ reading: STATION.reading, model: STATION.model, article: STATION.article, leadId: LEAD, today: TODAY, newId: ids() })
    const d = built.draft!
    expect(built.undated.map(({ kind, eventType, date, how, by }) => ({ kind, eventType, date, how, by }))).toEqual([
      { kind: 'step', eventType: 'sentenced', date: '2024-08-14', how: 'article', by: '2024-08-14' },
      { kind: 'finding', eventType: 'finding_hate_crime', date: '2024-08-14', how: 'article', by: '2024-08-14' },
    ])
    for (const u of built.undated) expect(d.legalEvents.find((e) => e.id === u.id)).toMatchObject({ eventType: u.eventType, date: u.date })
    expect(built.filled).toContain('Date of the legal step (sentenced): Aug 14, 2024, the day the article was published; the article does not say when.')
    expect(built.dateGuessed).toBe(false)
  })

  it('is taken from a further report that states it, which is then cited for it', () => {
    const g = group([STATION, RELEASE])
    const d = g.draft!
    const sentenced = d.legalEvents.find((e) => e.eventType === 'sentenced')!
    expect(sentenced.date).toBe('2024-08-09')
    expect(sentenced.sourceId).toBe(d.sources[1]!.id)
    expect(d.sources[1]!.sourceType).toBe('prosecutor')
    const line = 'Date of the legal step (sentenced): Aug 9, 2024, as source [2] (U.S. Attorney’s Office, Middle District of Florida) reports; the first report does not say when.'
    expect(g.filled).toContain(line)
    expect(g.filled.join(' ')).not.toContain('Date of the legal step (sentenced): Aug 14, 2024')
    expect(d.editorNotes).toContain(line)
    expect(d.editorNotes).not.toContain('Date of the legal step (sentenced): Aug 14, 2024')
    // The release is the prosecutors saying it was a hate crime, on its own date: the finding is dated by it.
    const finding = d.legalEvents.find((e) => e.eventType === 'finding_hate_crime')!
    expect(finding).toMatchObject({ date: '2024-08-09', sourceId: d.sources[1]!.id })
    expect(g.filled).toContain(
      'Date of the official finding (hate crime): Aug 9, 2024, the date of source [2] (U.S. Attorney’s Office, Middle District of Florida), the prosecutor’s release that states it; the first report does not say when authorities said it.',
    )
    expect(g.undated).toEqual([])
  })

  it('is an official source’s over a news report’s', () => {
    const g = group([STATION, news('wire-news', '2024-08-08'), RELEASE])
    expect(g.draft!.legalEvents.find((e) => e.eventType === 'sentenced')!.date).toBe('2024-08-09')
  })

  it('stays as it is when news reports give different dates, and the editor is told', () => {
    const g = group([STATION, news('first-news', '2024-08-09'), news('second-news', '2024-08-08')])
    expect(g.draft!.legalEvents.find((e) => e.eventType === 'sentenced')!.date).toBe('2024-08-14')
    expect(g.undated.map((u) => u.eventType)).toContain('sentenced')
    const note = 'The sources give different dates for the legal step (sentenced): Aug 8, 2024, Aug 9, 2024; it stays dated Aug 14, 2024 until an editor checks which is right.'
    expect(g.empty).toContain(note)
    expect(g.draft!.editorNotes).toContain(note)
  })

  it('is taken only from a report read in full, and only by the day the first report says it had happened', () => {
    expect(group([STATION, news('headline-news', '2024-08-09', false)]).undated.map((u) => u.eventType)).toContain('sentenced')
    // A sentencing after the station reported one is another step (another defendant, a resentencing), not this one.
    const later = group([STATION, news('later-news', '2024-09-03', true, new Date('2024-09-04T12:00:00Z'))])
    expect(later.draft!.legalEvents.find((e) => e.eventType === 'sentenced')!.date).toBe('2024-08-14')
    expect(later.undated.map((u) => u.eventType)).toContain('sentenced')
  })
})

describe('an official finding an official source states', () => {
  it('is dated by that source, as the authorities saying it that day', () => {
    const built = buildLeadRecord({ reading: RELEASE.reading, model: RELEASE.model, article: RELEASE.article, leadId: LEAD, today: TODAY, newId: ids() })
    expect(built.draft!.legalEvents.find((e) => e.eventType === 'finding_hate_crime')).toMatchObject({ date: '2024-08-09' })
    expect(built.undated).toEqual([])
    expect(built.filled).toContain('Date of the official finding (hate crime): Aug 9, 2024, the date of the prosecutor’s release, which states it.')
  })

  it('is dated by it when it is added to a record, and a news report’s is not', () => {
    const base = buildLeadRecord({
      reading: reading({ official_finding: 'no_statement', legal_status: 'under_investigation', legal_status_date: '2023-03-11' }),
      model: null,
      article: article({ url: 'https://www.base-news.example/tampa-mosque-attack', headline: 'Worshippers attacked outside Tampa mosque', outlet: 'Base News', publishedAt: new Date('2023-03-12T12:00:00Z') }),
      leadId: LEAD,
      today: TODAY,
      newId: ids(),
    }).draft!
    const fromRelease = attachToRecord(base, { reading: RELEASE.reading, model: null, article: RELEASE.article, leadId: LEAD, today: TODAY, newId: ids() })
    expect(fromRelease.undated ?? []).toEqual([])
    expect(fromRelease.changes).toContain('Adds the official finding (hate crime), Aug 9, 2024 (the date of the prosecutor’s release, which states it), citing the article.')
    const fromStation = attachToRecord(base, { reading: STATION.reading, model: null, article: STATION.article, leadId: LEAD, today: TODAY, newId: ids() })
    expect(fromStation.undated).toEqual([expect.objectContaining({ kind: 'finding', date: '2024-08-14', how: 'article' })])
  })
})

describe('a hate-crime charge a further report dates', () => {
  it('is added to a record charged already: it is a step of its own, and dates the finding', () => {
    const charged = buildLeadRecord({
      reading: reading({
        legal_status: 'charged',
        legal_status_date: '2023-03-11',
        official_finding: 'no_statement',
        legal_steps: [{ event_type: 'charged', date: '2023-03-11', description: '', agency: '' }],
      }),
      model: null,
      article: article({ url: 'https://www.base-news.example/tampa-arrest', headline: 'Man charged in Tampa mosque attack', outlet: 'Base News', publishedAt: new Date('2023-03-12T12:00:00Z') }),
      leadId: LEAD,
      today: TODAY,
      newId: ids(),
    }).draft!
    const att = attachToRecord(charged, {
      reading: reading({ legal_status: 'charged', legal_status_date: null, hate_crime_charged: 'yes', legal_steps: [{ event_type: 'hate_crime_charge_filed', date: '2023-04-20', description: '', agency: '' }] }),
      model: null,
      article: article({ url: 'https://www.charge-news.example/tampa-hate-crime-charge', headline: 'Hate crime charge in Tampa mosque attack', outlet: 'Charge News', publishedAt: new Date('2023-04-21T12:00:00Z') }),
      leadId: LEAD,
      today: TODAY,
      newId: ids(),
    })
    expect(att.draft.legalEvents.map((e) => [e.eventType, e.date])).toEqual(
      expect.arrayContaining([
        ['charged', '2023-03-11'],
        ['hate_crime_charge_filed', '2023-04-20'],
      ]),
    )
    expect(att.changes).toContain('Adds the legal step “Hate-crime charge filed”, April 20, 2023, citing the article.')
  })
})

describe('an official finding no report dates', () => {
  it('is not added twice when a further report dates the step that records it (a hate-crime charge filed)', () => {
    const charge = report(
      'charge',
      { hate_crime_charged: 'yes', legal_steps: [{ event_type: 'hate_crime_charge_filed', date: '2023-04-20', description: '', agency: 'U.S. Attorney’s Office' }] },
      { url: 'https://www.charge-news.example/tampa-hate-crime-charge', headline: 'Federal hate crime charge in Tampa mosque attack', outlet: 'Charge News', publishedAt: new Date('2023-04-21T12:00:00Z') },
    )
    const g = group([STATION, charge])
    const d = g.draft!
    expect(d.legalEvents.filter((e) => e.eventType === 'finding_hate_crime')).toEqual([])
    expect(d.legalEvents.find((e) => e.eventType === 'hate_crime_charge_filed')).toMatchObject({ date: '2023-04-20', sourceId: d.sources[1]!.id })
    expect(g.undated.map((u) => u.eventType)).toEqual(['sentenced'])
    expect(g.filled).toContain(
      'Official finding (hate crime): dated by the legal step “Hate-crime charge filed”, April 20, 2023, as source [2] reports; the first report does not say when authorities said it.',
    )
  })

  it('added by a further report without a date, is marked so too', () => {
    const base = report('base', { official_finding: 'no_statement', legal_status: 'under_investigation', legal_status_date: '2023-03-11' }, {
      url: 'https://www.base-news.example/tampa-mosque-attack',
      headline: 'Worshippers attacked outside Tampa mosque',
      outlet: 'Base News',
      publishedAt: new Date('2023-03-12T12:00:00Z'),
    })
    const g = group([base, STATION])
    const finding = g.draft!.legalEvents.find((e) => e.eventType === 'finding_hate_crime')!
    expect(finding.date).toBe('2024-08-14')
    expect(g.undated).toEqual([expect.objectContaining({ id: finding.id, kind: 'finding', how: 'article', by: '2024-08-14' })])
  })
})

describe('the incident dated more exactly by a further report', () => {
  const monthOnly = buildLeadRecord({
    reading: reading({ incident_date: '2023-03-01', date_precision: 'month', legal_status: 'charged', official_finding: 'no_statement' }),
    model: 'claude-opus-5-5',
    article: { ...STATION.article, publishedAt: null },
    leadId: LEAD,
    today: TODAY,
    newId: ids(),
  })
  const sharper = reading({ incident_date: '2023-03-10', date_precision: 'day', legal_status: null, official_finding: 'no_statement' })
  const art = { url: 'https://www.day-news.example/tampa', headline: 'Attack outside Tampa mosque', outlet: 'Day News', publishedAt: new Date('2023-03-12T12:00:00Z') }

  it('moves a step dated by default on the incident’s date with it', () => {
    expect(monthOnly.undated).toEqual([expect.objectContaining({ eventType: 'charged', date: '2023-03-01', how: 'incident', by: null })])
    const att = attachToRecord(monthOnly.draft!, { reading: sharper, model: null, article: art, leadId: LEAD, today: TODAY, newId: ids(), undated: monthOnly.undated.map((u) => u.id) })
    expect(att.draft).toMatchObject({ dateStart: '2023-03-10', datePrecision: 'day' })
    expect(att.draft.legalEvents.find((e) => e.eventType === 'charged')!.date).toBe('2023-03-10')
    expect(att.moved).toEqual([{ id: monthOnly.undated[0]!.id, to: '2023-03-10' }])
  })

  it('is not taken when a step a source dates comes before it', () => {
    const att = attachToRecord(monthOnly.draft!, { reading: sharper, model: null, article: art, leadId: LEAD, today: TODAY, newId: ids() })
    expect(att.draft).toMatchObject({ dateStart: '2023-03-01', datePrecision: 'month' })
    expect(att.skipped).toContain('The article dates the incident March 10, 2023, after its legal step “Charges filed”, March 1, 2023; the record’s date stays March 2023.')
  })
})
