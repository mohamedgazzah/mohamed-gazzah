/**
 * The investigating agency and the official bias finding (DECISIONS.md, item
 * 97), the parts with no database: the finding read from the legal timeline,
 * the agencies, what the news scan fills in and adds by itself, what the
 * leads inbox proposes, and Explore's filter and grouping. The database side
 * (the public view, the rules for the scan's own updates) is in
 * tests/db/agency-finding.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { FINDING_AUTHORITIES, LEGAL_EVENT_META, LEGAL_EVENT_TYPES, OFFICIAL_FINDINGS, OFFICIAL_FINDING_META } from '@/db/enums'
import { autoUpdatedChangeNote } from '@/lib/auto-publish'
import { EMPTY_FILTERS, chips, parseFilters, serializeFilters } from '@/lib/filters'
import { GROUP_FIELDS, domainFor, narrowFilters, parseGroupKey, valueLabel } from '@/lib/grouping'
import { NewsAssessmentSchema, type StoredAssessment } from '@/lib/news-assessment'
import { agencyNames, investigatingAgencies, latestFinding, officialFinding, withOfficialFinding } from '@/lib/official-finding'
import { incidentDraftInput, legalEventInput, type IncidentDraftInput } from '@/lib/validation'
import { attachToRecord, type LeadArticle } from '@/server/admin/lead-proposal'
import { SYSTEM_PROMPT } from '@/server/jobs/news/assess'
import {
  agencyList,
  agencyName,
  attachGate,
  autopublishGate,
  buildAutoRecord,
  findingUpdate,
  readingFindings,
  type AttachInput,
  type FindingRecord,
} from '@/server/jobs/news/autopublish'
import { NOT_STATED } from '../fixtures/news'

type Step = NonNullable<StoredAssessment['legal_steps']>[number]
const step = (event_type: Step['event_type'], date: string, agency = '', description = ''): Step => ({ event_type, date, agency, description })

const reading = (over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'new_incident',
    confidence: 'high',
    reason: 'A mosque was vandalized with a slur (criteria 1–3).',
    incident_date: '2026-10-25',
    date_precision: 'day',
    city: 'Testville',
    state_code: 'MI',
    incident_types: ['VAND'],
    target_type: 'mosque_islamic_center',
    bias_indicators: ['slur'],
    severity: 2,
    legal_status: 'under_investigation',
    legal_status_date: '2026-10-26',
    hate_crime_charged: 'unknown',
    summary: 'Imam Jane Doe found the Testville mosque spray-painted with a slur.',
    person_names: ['Imam Jane Doe', 'Chief John Roe'],
    public_title: 'Mosque in Testville, Michigan, spray-painted with an anti-Muslim slur',
    public_summary: ['A mosque in Testville was spray-painted overnight with an anti-Muslim slur, police said.', 'Police said they are investigating.'],
  }),
  possible_duplicates: [],
  ...over,
})

const ARTICLE: LeadArticle = {
  url: 'https://testvilledaily.example/news/mosque-vandalized',
  headline: 'Mosque vandalized with slur - Testville Daily',
  outlet: 'Testville Daily',
  publishedAt: new Date('2026-10-26T15:00:00Z'),
}
const TODAY = '2026-10-27'

function ids() {
  let n = 0
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
}

const autoRecord = (a: StoredAssessment) => buildAutoRecord({ assessment: a, model: 'claude-opus-5-5', article: ARTICLE, leadId: 'lead-1', today: TODAY, newId: ids() })

const timeline = (d: IncidentDraftInput) => d.legalEvents.map((e) => ({ date: e.date, event_type: e.eventType, agency: e.agency }))

describe('the official finding, read from the legal timeline', () => {
  it('is that of the latest event that states one, a hate-crime charge among them', () => {
    const events = [
      { date: '2026-10-26', event_type: 'under_investigation' as const, source_n: 1, agency: 'Testville Police Department' },
      { date: '2026-10-27', event_type: 'finding_under_review' as const, source_n: 1, agency: 'Testville Police Department' },
      { date: '2026-11-02', event_type: 'finding_hate_crime' as const, source_n: 2, agency: ' Testville  Police Department ' },
    ]
    expect(latestFinding(events)).toEqual({ finding: 'hate_crime', date: '2026-11-02', sourceN: 2, agency: 'Testville Police Department' })
    // By date, however they are listed.
    expect(latestFinding([...events].reverse()).finding).toBe('hate_crime')
    // A later statement is the finding; the earlier ones stay on the timeline.
    expect(latestFinding([...events, { date: '2026-12-01', event_type: 'finding_not_hate_crime', source_n: 3, agency: 'FBI' }])).toMatchObject({
      finding: 'not_hate_crime',
      date: '2026-12-01',
      agency: 'FBI',
    })
    // Prosecutors who charge a hate crime say it was one.
    expect(latestFinding([...events, { date: '2026-12-05', event_type: 'hate_crime_charge_filed', source_n: 4, agency: null }])).toMatchObject({ finding: 'hate_crime', date: '2026-12-05' })
    // On one date, the one the timeline shows last, however they were added: it orders a date's events by type.
    expect(latestFinding([{ date: '2026-10-27', event_type: 'finding_hate_crime' }, { date: '2026-10-27', event_type: 'finding_under_review' }]).finding).toBe('hate_crime')
    expect(latestFinding([{ date: '2026-10-27', event_type: 'hate_crime_charge_filed' }, { date: '2026-10-27', event_type: 'finding_not_hate_crime' }]).finding).toBe('hate_crime')
    // The order record.latest_finding() writes out (drizzle/0011_agency_finding_rules.sql).
    const rank = ['finding_under_review', 'finding_hate_crime', 'finding_not_hate_crime', 'hate_crime_charge_filed'].map((t) => LEGAL_EVENT_TYPES.indexOf(t as never))
    expect(rank).toEqual([...rank].sort((a, b) => a - b))
    // Other steps state none.
    expect(latestFinding([{ date: '2026-10-26', event_type: 'charged' }])).toEqual({ finding: 'no_statement', date: null, sourceN: null, agency: null })
  })

  it('is a hate crime without a date on a record published before findings were dated, else no statement', () => {
    const old = { biasIndicators: ['slur', 'official_finding'], hateCrimeCharged: 'unknown' }
    expect(officialFinding([], old)).toEqual({ finding: 'hate_crime', date: null, sourceN: null, agency: null })
    expect(officialFinding([], { biasIndicators: ['slur'], hateCrimeCharged: 'yes' })).toMatchObject({ finding: 'hate_crime', date: null })
    expect(officialFinding([], { biasIndicators: ['slur'], hateCrimeCharged: 'unknown' }).finding).toBe('no_statement')
    // A dated statement is the finding, whatever the indicators say.
    expect(officialFinding([{ date: '2026-11-02', event_type: 'finding_not_hate_crime' }], old)).toMatchObject({ finding: 'not_hate_crime', date: '2026-11-02' })
  })

  it('keeps the "official finding" bias indicator in step with it', () => {
    expect(withOfficialFinding(['slur', 'hate_crime_charge'], 'hate_crime')).toEqual(['slur', 'official_finding', 'hate_crime_charge'])
    expect(withOfficialFinding(['slur', 'official_finding'], 'not_hate_crime')).toEqual(['slur'])
    expect(withOfficialFinding(['slur', 'official_finding'], 'under_review')).toEqual(['slur'])
    expect(withOfficialFinding(['slur', 'official_finding'], 'no_statement')).toEqual(['slur', 'official_finding'])
  })
})

describe('the investigating agencies', () => {
  it('are those the record lists, then those its legal events name, each once', () => {
    const events = [
      { date: '2026-10-27', event_type: 'finding_hate_crime' as const, source_n: 2, agency: 'FBI' },
      { date: '2026-10-26', event_type: 'charged' as const, source_n: 1, agency: 'Wayne  County Prosecutor’s Office' },
      { date: '2026-10-28', event_type: 'arraignment' as const, source_n: 3, agency: 'testville police department' },
      { date: '2026-10-29', event_type: 'in_court' as const, source_n: 3, agency: null },
    ]
    expect(investigatingAgencies(['Testville Police Department', 'fbi'], events)).toEqual([
      { name: 'Testville Police Department', date: '2026-10-28', sourceN: 3 },
      { name: 'fbi', date: '2026-10-27', sourceN: 2 },
      { name: 'Wayne County Prosecutor’s Office', date: '2026-10-26', sourceN: 1 },
    ])
    expect(agencyNames([], events)).toEqual(['Wayne County Prosecutor’s Office', 'FBI', 'testville police department'])
  })

  it('are names of agencies, never of people', () => {
    expect(agencyName('  Testville   Police Department ', [])).toBe('Testville Police Department')
    expect(agencyName('Wayne County Sheriff Office', [])).toBe('Wayne County Sheriff Office')
    expect(agencyName('Detective Bureau', [])).toBe('Detective Bureau')
    expect(agencyName('Sheriff Ann Smith', [])).toBeNull()
    expect(agencyName('Chief John Roe', ['Chief John Roe'])).toBeNull()
    expect(agencyName('', [])).toBeNull()
    expect(agencyName('x'.repeat(201), [])).toBeNull()
    expect(agencyList(['FBI', 'fbi', 'Chief John Roe', 'Testville Police Department'], ['Chief John Roe'])).toEqual(['FBI', 'Testville Police Department'])
  })

  it('are kept with each legal event an editor saves, tidied', () => {
    const e = { id: '00000000-0000-4000-8000-000000000001', date: '2026-10-26', eventType: 'charged', description: '', sourceId: '00000000-0000-4000-8000-000000000002', caseId: null }
    expect(legalEventInput.parse({ ...e, agency: '  Wayne   County Prosecutor ' }).agency).toBe('Wayne County Prosecutor')
    expect(legalEventInput.parse({ ...e, agency: '  ' }).agency).toBeNull()
    expect(legalEventInput.parse({ ...e, agency: null }).agency).toBeNull()
    expect(legalEventInput.safeParse({ ...e, agency: 'x'.repeat(201) }).success).toBe(false)
  })
})

describe('filled in by the news scan', () => {
  const full = () =>
    reading({
      agencies_involved: ['Testville Police Department', 'FBI', 'fbi', 'Chief John Roe'],
      official_finding: 'hate_crime',
      legal_steps: [
        step('under_investigation', '2026-10-26', 'Testville Police Department'),
        step('finding_under_review', '2026-10-26', 'Testville Police Department'),
        step('finding_hate_crime', '2026-10-27', 'FBI'),
      ],
    })

  it('publishes the agencies and each dated finding, with the agency that stated it, citing the article', () => {
    const d = autoRecord(full())
    const sid = d.sources[0]!.id
    expect(d.agenciesInvolved).toEqual(['Testville Police Department', 'FBI'])
    expect(d.legalEvents.map((e) => [e.eventType, e.date, e.agency, e.sourceId, e.description])).toEqual([
      ['under_investigation', '2026-10-26', 'Testville Police Department', sid, LEGAL_EVENT_META.under_investigation.description],
      ['finding_under_review', '2026-10-26', 'Testville Police Department', sid, LEGAL_EVENT_META.finding_under_review.description],
      ['finding_hate_crime', '2026-10-27', 'FBI', sid, LEGAL_EVENT_META.finding_hate_crime.description],
    ])
    expect(d.biasIndicators).toEqual(['slur', 'official_finding'])
    expect(officialFinding(timeline(d), d)).toMatchObject({ finding: 'hate_crime', date: '2026-10-27', agency: 'FBI' })
    expect(incidentDraftInput.safeParse(d).success).toBe(true)
  })

  it('adds a finding only where it changes what the record says, dated between the incident and today', () => {
    const a = reading({
      legal_steps: [
        step('finding_under_review', '2026-10-26', 'Testville Police Department'),
        step('finding_under_review', '2026-10-27', 'Testville Police Department'),
        step('finding_hate_crime', '2026-10-28', 'FBI'),
        step('finding_hate_crime', ''),
        step('finding_not_hate_crime', '2026-10-01'),
      ],
    })
    expect(readingFindings(a, { from: '2026-10-25', today: TODAY })).toEqual([{ event_type: 'finding_under_review', date: '2026-10-26', agency: 'Testville Police Department' }])
    expect(readingFindings(a, { from: '2026-10-25', today: TODAY, have: [{ date: '2026-10-20', event_type: 'finding_under_review' }] })).toEqual([])
  })

  describe('publishes by itself only a finding that is dated, agrees with the reading and names no one', () => {
    const gate = (over: Partial<StoredAssessment>) =>
      autopublishGate({
        assessment: reading(over),
        model: 'claude-opus-5-5',
        article: { url: ARTICLE.url, headline: ARTICLE.headline, leadSource: 'news_monitor', fromPage: true },
        today: TODAY,
        publishedLast24h: 0,
        maxPerDay: 10,
      })
    it('passes a dated finding', () => {
      expect(gate({ official_finding: 'hate_crime', legal_steps: [step('finding_hate_crime', '2026-10-27', 'FBI')] })).toEqual({ ok: true, reasons: [] })
      // A dated hate-crime charge states the finding by itself.
      expect(gate({ hate_crime_charged: 'yes', legal_steps: [step('hate_crime_charge_filed', '2026-10-26')] }).reasons.join(' | ')).not.toContain('official finding')
    })
    it.each([
      ['an undated finding', { official_finding: 'hate_crime' as const }, 'official finding without a date'],
      ['a finding dated before the incident', { official_finding: 'hate_crime' as const, legal_steps: [step('finding_hate_crime', '2026-10-01')] }, 'official finding without a date'],
      ['steps that say otherwise', { official_finding: 'not_hate_crime' as const, legal_steps: [step('finding_hate_crime', '2026-10-26')] }, 'disagree'],
      ['steps with no finding stated', { legal_steps: [step('finding_hate_crime', '2026-10-26')] }, 'disagree'],
      ['a listed agency naming a person', { agencies_involved: ['Chief John Roe'] }, 'an agency name names a person'],
      ['a step’s agency naming a person', { legal_steps: [step('under_investigation', '2026-10-26', 'Officer Ann Smith')] }, 'an agency name names a person'],
    ])('leaves a lead instead: %s', (_name, over, reason) => {
      const res = gate(over)
      expect(res.ok).toBe(false)
      expect(res.reasons.join(' | ')).toContain(reason)
    })
  })
})

describe('a later report of a record the news scan published', () => {
  const rec: FindingRecord = {
    dateStart: '2026-10-25',
    legalStatus: 'under_investigation',
    hateCrimeCharged: 'unknown',
    biasIndicators: ['slur'],
    events: [{ date: '2026-10-26', event_type: 'under_investigation' }],
  }
  const later = (over: Partial<StoredAssessment> = {}) =>
    reading({ relevance: 'case_update', official_finding: 'hate_crime', legal_steps: [step('finding_hate_crime', '2026-11-02', 'FBI')], ...over })
  const opts = { today: '2026-11-03', sourceType: 'news' }

  it('adds the finding it dates, with the indicator, when that is all it adds', () => {
    const found = findingUpdate(later(), rec, opts)
    expect(found).toEqual({ ok: true, update: { steps: [{ event_type: 'finding_hate_crime', date: '2026-11-02', agency: 'FBI' }], finding: 'hate_crime', addIndicator: true } })
    // The case update may then be added by the scan.
    const article = { url: 'https://wtop.com/news/2026/11/mosque', headline: 'FBI calls mosque vandalism a hate crime', outlet: 'WTOP News', title: 'FBI calls mosque vandalism a hate crime', leadSource: 'news_monitor' as const, fullText: true }
    const input: AttachInput = { assessment: later(), model: 'claude-opus-5-5', article, match: { confidence: 'high', sameRecord: true }, sourceCount: 1 }
    expect(attachGate({ ...input, findings: found })).toEqual({ ok: true, reasons: [] })
    expect(attachGate(input).reasons.join(' | ')).toContain('new development in the case')
    // A finding the indicator already shows adds no indicator.
    expect(findingUpdate(later(), { ...rec, biasIndicators: ['slur', 'official_finding'] }, opts)).toMatchObject({ ok: true, update: { addIndicator: false } })
  })

  it('is nothing new when the record says it already, or the report states none', () => {
    expect(findingUpdate(later(), { ...rec, events: [...rec.events, { date: '2026-10-30', event_type: 'finding_hate_crime' }] }, opts)).toBeNull()
    expect(findingUpdate(reading({ relevance: 'case_update' }), rec, opts)).toBeNull()
  })

  it.each([
    ['an undated finding', later({ official_finding: 'not_hate_crime', legal_steps: [] }), rec, 'news', 'without a date'],
    ['a release, not a news report', later(), rec, 'advocacy_org', 'only a news report adds an official finding by itself'],
    ['a new legal step', later({ legal_status: 'charged', legal_status_date: '2026-11-02' }), rec, 'news', 'it reports a new legal step'],
    ['a new hate-crime charge', later({ hate_crime_charged: 'yes' }), rec, 'news', 'it reports a hate-crime charge'],
    ['an agency naming a person', later({ legal_steps: [step('finding_hate_crime', '2026-11-02', 'Chief John Roe')] }), rec, 'news', 'an agency name names a person'],
    [
      'a reversal of an official finding of bias',
      later({ official_finding: 'not_hate_crime', legal_steps: [step('finding_not_hate_crime', '2026-11-02', 'FBI')] }),
      { ...rec, biasIndicators: ['slur', 'official_finding'] as FindingRecord['biasIndicators'] },
      'news',
      'it reverses an official finding of bias',
    ],
  ])('leaves an update lead instead: %s', (_name, a, r, sourceType, reason) => {
    const found = findingUpdate(a, r, { today: opts.today, sourceType })
    expect(found).toMatchObject({ ok: false })
    expect(found && !found.ok && found.reasons.join(' | ')).toContain(reason)
  })
})

describe('in the leads inbox', () => {
  // A record first reported by another outlet.
  const first = { url: 'https://first-outlet.example/story?id=7', headline: 'First report', outlet: 'First Outlet', publishedAt: new Date('2026-10-25T12:00:00Z') }
  const record = (over: Partial<IncidentDraftInput> = {}) =>
    incidentDraftInput.parse({
      ...buildAutoRecord({ assessment: reading(), model: 'claude-opus-5-5', article: first, leadId: 'lead-0', today: TODAY, newId: ids() }),
      id: 'US-2026-0042',
      ...over,
    })

  it('proposes the finding a case update reports, dated, with its agency, and keeps the indicator in step', () => {
    const update = reading({
      relevance: 'case_update',
      official_finding: 'not_hate_crime',
      legal_steps: [step('finding_not_hate_crime', '2026-10-27', 'Testville Police Department', 'Police said they found no evidence of bias.')],
    })
    const att = attachToRecord(record({ biasIndicators: ['slur', 'official_finding'] }), { reading: update, model: 'm', article: ARTICLE, leadId: 'l', today: TODAY, newId: ids() })
    expect(att.draft.legalEvents.at(-1)).toMatchObject({
      eventType: 'finding_not_hate_crime',
      date: '2026-10-27',
      agency: 'Testville Police Department',
      description: 'Police said they found no evidence of bias.',
      sourceId: att.draft.sources[1]!.id,
    })
    expect(att.draft.biasIndicators).toEqual(['slur'])
    expect(att.changes).toEqual(
      expect.arrayContaining([
        'Adds the official finding (not a hate crime), Oct 27, 2026, Testville Police Department, citing the article.',
        'Official bias finding: Hate crime → Not a hate crime.',
        'Bias indicator: removes official finding, as authorities no longer say it was a hate crime.',
      ]),
    )
    expect(att.publicNote).toContain('recorded the official finding (not a hate crime)')
    expect(incidentDraftInput.safeParse(att.draft).success).toBe(true)
  })

  it('dates a finding the article does not date by the day it was published, and says so', () => {
    const att = attachToRecord(record(), { reading: reading({ relevance: 'case_update', official_finding: 'under_review' }), model: 'm', article: ARTICLE, leadId: 'l', today: TODAY, newId: ids() })
    expect(att.draft.legalEvents.at(-1)).toMatchObject({ eventType: 'finding_under_review', date: '2026-10-26', agency: null })
    expect(att.changes).toContain(
      'Adds the official finding (under review), Oct 26, 2026 (the day the article was published; it does not say when authorities said it), citing the article.',
    )
    // Said again, it adds nothing.
    const again = attachToRecord(att.draft, { reading: reading({ relevance: 'case_update', official_finding: 'under_review' }), model: 'm', article: { ...ARTICLE, url: 'https://other.example/x' }, leadId: 'l2', today: TODAY, newId: ids() })
    expect(again.draft.legalEvents.filter((e) => e.eventType === 'finding_under_review')).toHaveLength(1)
  })

  it('keeps the indicator when it is the record’s only one, for an editor to decide', () => {
    const update = reading({ relevance: 'case_update', official_finding: 'not_hate_crime', legal_steps: [step('finding_not_hate_crime', '2026-10-27', 'FBI')] })
    const att = attachToRecord(record({ biasIndicators: ['official_finding'] }), { reading: update, model: 'm', article: ARTICLE, leadId: 'l', today: TODAY, newId: ids() })
    expect(att.draft.biasIndicators).toEqual(['official_finding'])
    expect(att.skipped).toContain('The bias indicator “official finding” stays, as it is the record’s only one, though authorities now say otherwise; an editor decides.')
  })
})

describe('Explore', () => {
  it('filters by the finding, in one canonical form', () => {
    const f = parseFilters({ finding: 'under_review,hate_crime,maybe' })
    expect(f.finding).toEqual(['hate_crime', 'under_review'])
    expect(serializeFilters(f)).toBe('finding=hate_crime,under_review')
    expect(serializeFilters(EMPTY_FILTERS)).toBe('')
    expect(chips(f).map((c) => [c.label, c.removeHref])).toEqual([
      ['Official finding: Hate crime', '/incidents?finding=under_review'],
      ['Official finding: Under review', '/incidents?finding=hate_crime'],
    ])
  })

  it('counts records by the finding, each number linking to its records', () => {
    expect(parseGroupKey('official_finding')).toBe('finding')
    expect(parseGroupKey('bias_finding')).toBe('finding')
    expect(GROUP_FIELDS.finding).toMatchObject({ column: 'official_finding', kind: 'single', domain: OFFICIAL_FINDINGS })
    expect(valueLabel('finding', 'not_hate_crime')).toBe('Not a hate crime')
    expect(domainFor('finding', { ...EMPTY_FILTERS, finding: ['no_statement'] })).toEqual(['no_statement'])
    expect(narrowFilters('finding', 'under_review', EMPTY_FILTERS)).toEqual({ ...EMPTY_FILTERS, finding: ['under_review'] })
  })
})

describe('the scan’s instructions and the change log', () => {
  it('tell the model who counts as an authority, and every finding code', () => {
    expect(SYSTEM_PROMPT).toContain(FINDING_AUTHORITIES)
    for (const f of OFFICIAL_FINDINGS) expect(SYSTEM_PROMPT).toContain(f)
  })

  it('read an investigation "as a hate crime" as under review: only a statement that it was one, or a charge, is a finding of one', () => {
    expect(SYSTEM_PROMPT).toContain(
      'Only saying that it was a hate crime or bias-motivated, or charging a hate crime (a hate-crime charge or enhancement), is hate_crime. Investigating it "as a hate crime", "as a possible hate crime" or "as bias-motivated", or looking into whether it was one, is under_review',
    )
    // The definitions the methodology page and the data dictionary show say the same.
    expect(OFFICIAL_FINDING_META.under_review.description).toContain('investigating it as a hate crime, as a possible hate crime or as bias-motivated')
    expect(OFFICIAL_FINDING_META.hate_crime.description).not.toMatch(/investigat/i)
  })

  it('say when an automatic update adds a finding', () => {
    expect(autoUpdatedChangeNote({ sourceType: 'news', nowV2: false, finding: 'hate_crime' })).toBe(
      'Updated automatically: A further news report was added as a source, with the official bias finding it reports (hate crime). Not yet reviewed by an editor.',
    )
    expect(autoUpdatedChangeNote({ sourceType: 'news', nowV2: false })).toBe('Updated automatically: A further news report was added as a source. Not yet reviewed by an editor.')
  })
})
