/**
 * What the leads inbox puts to the reviewer (DECISIONS.md, item 90): the
 * complete record built from the scan's reading, with every gap filled; the
 * article added to the record it reports on; or closing the lead. The vote
 * itself, against the database, is in tests/db/lead-votes.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { NEWS_SCAN_ACTOR_ID } from '@/db/schema'
import { NewsAssessmentSchema, type StoredAssessment } from '@/lib/news-assessment'
import { lintSummary } from '@/lib/summary'
import { incidentDraftInput, type IncidentDraftInput } from '@/lib/validation'
import {
  AUTO_CLOSED_REASON_PREFIX,
  attachToRecord,
  buildLeadRecord,
  completeReading,
  defaultRejectReason,
  draftContent,
  fieldTitle,
  fingerprint,
  isAutoClosed,
  placeFromRecords,
  rankMatches,
  severityFor,
  suggest,
  type LeadArticle,
  type RecordMatch,
} from '@/server/admin/lead-proposal'
import { buildAutoRecord } from '@/server/jobs/news/autopublish'

const reading = (over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...NewsAssessmentSchema.parse({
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

/** A reading stored before the scan wrote text for publishing: no severity, step date, names or public text. */
function oldReading(over: Partial<StoredAssessment> = {}): StoredAssessment {
  const { severity: _s, legal_status_date: _d, person_names: _p, public_title: _t, public_summary: _ps, ...rest } = reading()
  return { ...rest, ...over }
}

const ARTICLE: LeadArticle = {
  url: 'https://testvilledaily.example/news/mosque-vandalized',
  headline: 'Mosque vandalized with slur - Testville Daily',
  outlet: 'Testville Daily',
  publishedAt: new Date('2026-10-26T15:00:00Z'),
}
const TODAY = '2026-10-27'

/** The same ids on every build, so two builds of one reading can be compared. */
function ids() {
  let n = 0
  return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
}

const build = (a: StoredAssessment, over: Partial<Parameters<typeof buildLeadRecord>[0]> = {}) =>
  buildLeadRecord({ reading: a, model: 'claude-opus-5-5', article: ARTICLE, leadId: 'lead-1', today: TODAY, newId: ids(), ...over })

describe('the record built from a reading', () => {
  it('is the record the news scan would publish, with notes saying where it came from', () => {
    const built = build(reading())
    const auto = buildAutoRecord({ assessment: reading(), model: 'claude-opus-5-5', article: ARTICLE, leadId: 'lead-1', today: TODAY, newId: ids() })
    expect({ ...built.draft!, editorNotes: '' }).toEqual({ ...auto, editorNotes: '' })
    expect(built.filled).toEqual([])
    expect(built.missing).toEqual([])
    expect(built.draft!.editorNotes).toContain('Drafted from lead lead-1')
    expect(built.draft!.editorNotes).toContain(`Article: ${ARTICLE.url}`)
    expect(built.draft!.editorNotes).not.toContain('Published automatically')
    // Every field a record needs, and the article as its only source, citing every sentence.
    expect(built.draft).toMatchObject({ verificationLevel: 'V1', legalStatus: 'under_investigation', severity: 2, stateFips: '26', city: 'Testville' })
    expect(built.draft!.sources).toEqual([expect.objectContaining({ url: ARTICLE.url, outlet: 'Testville Daily', title: 'Mosque vandalized with slur', sourceType: 'news' })])
    expect(built.draft!.legalEvents).toEqual([expect.objectContaining({ date: '2026-10-26', eventType: 'under_investigation', sourceId: built.draft!.sources[0]!.id })])
    expect(lintSummary(built.draft!.summary, 1)).toEqual([])
    // Without other records of the city, the map position and county stay empty, and it says so.
    expect(built.empty).toEqual([expect.stringContaining('Map position: none'), expect.stringContaining('County: none')])
  })

  it('takes the map position and county from the project’s records of the same city', () => {
    const place = placeFromRecords([
      { id: 'US-2026-0009', lat: 42.25, lng: -83.21, countyFips: '26163', locationPrecision: 'city' },
      { id: 'US-2026-0005', lat: 42.25, lng: -83.21, countyFips: '26163', locationPrecision: 'city' },
      { id: 'US-2026-0002', lat: 42.2611, lng: -83.2004, countyFips: null, locationPrecision: 'exact_public_place' },
    ])
    const built = build(reading(), { place })
    expect(built.draft).toMatchObject({ lat: 42.25, lng: -83.21, countyFips: '26163', locationPrecision: 'city' })
    expect(built.filled).toEqual(['Map position: the center of Testville, as in US-2026-0009.', 'County: 26163 (FIPS), as in US-2026-0009.'])
    expect(built.empty).toEqual([])
    expect(incidentDraftInput.safeParse(built.draft).success).toBe(true)
  })

  it('fills what an older reading lacks: severity, the date of the legal step, and a name-free title and summary', () => {
    const built = build(oldReading())
    expect(built.missing).toEqual([])
    const d = built.draft!
    expect(d.title).toBe('Vandalism at a mosque or Islamic center in Testville, Michigan')
    expect(d.summary).toBe(
      'Vandalism at a mosque or Islamic center in Testville, Michigan, on October 25, 2026, was reported by Testville Daily.[1] Authorities said they were investigating.[1]',
    )
    expect(lintSummary(d.summary, d.sources.length)).toEqual([])
    expect(d.severity).toBe(2)
    expect(d.legalEvents).toEqual([expect.objectContaining({ date: '2026-10-26', eventType: 'under_investigation' })])
    expect(built.filled).toEqual([
      'Severity: 2 (property), the usual level for vandalism; the reading gives none.',
      'Date of the legal step (under investigation): Oct. 26, 2026, the day the article was published; the article does not say when.',
      'Title: written from the record’s fields; the reading has none to publish.',
      'Summary: written from the record’s fields; the reading has none to publish.',
    ])
    // Not the editors' summary, which names the imam.
    expect(d.summary).not.toContain('Jane')
  })

  it('writes the public text from the fields when the scan’s text names a person', () => {
    const built = build(reading({ public_summary: ['Imam Jane Doe found the mosque spray-painted.', 'Police are investigating.'] }))
    expect(built.draft!.title).toBe('Vandalism at a mosque or Islamic center in Testville, Michigan')
    expect(built.draft!.summary).not.toContain('Jane')
    expect(built.filled).toContain('Title and summary: written from the record’s fields, as the scan’s text for publishing named a person.')
  })

  it('dates an undated incident by the article, and says so', () => {
    const c = completeReading(reading({ incident_date: null, date_precision: null, legal_status: null, legal_status_date: null }), { article: ARTICLE, today: TODAY })
    expect(c.reading).toMatchObject({ incident_date: '2026-10-26', date_precision: 'day' })
    expect(c.filled[0]).toBe('Date: Oct. 26, 2026, the day the article was published; it does not say when the incident happened.')
    // A summary written from the fields does not give the article's date as the incident's.
    const old = build(oldReading({ incident_date: null, date_precision: null }))
    expect(old.draft!.summary).toMatch(/^Vandalism at a mosque or Islamic center in Testville, Michigan, was reported by Testville Daily\.\[1\]/)
  })

  it('names the bias indicator a mosque target is by itself, and nothing else', () => {
    expect(build(reading({ bias_indicators: [] })).draft!.biasIndicators).toEqual(['target_selection'])
    const person = build(reading({ bias_indicators: [], target_type: 'individual' }))
    expect(person.missing).toEqual(['The article states no anti-Muslim element (inclusion criterion 2).'])
    // Still a record that can be drafted and edited, just not approved as it is.
    expect(person.draft).not.toBeNull()
  })

  it('cannot make a record without a state or an incident type', () => {
    expect(build(reading({ state_code: null }))).toMatchObject({ draft: null, missing: ['The article does not say where in the United States it happened.'] })
    expect(build(reading({ incident_types: [] }))).toMatchObject({ draft: null, missing: ['The article does not say what happened: no incident type.'] })
  })

  it('will not approve an incident before the inclusion window', () => {
    expect(build(reading({ incident_date: '2019-12-31', legal_status_date: '2020-01-02' })).missing).toEqual(['It happened before January 1, 2020, outside the inclusion window.'])
  })

  it('keeps titles within 110 characters', () => {
    const city = 'Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch'
    const t = fieldTitle({ types: ['ASLT'], target: 'multiple_individuals', city, stateName: 'Pennsylvania' })
    expect(t).toBe(`Physical assault in ${city}, Pennsylvania`)
    expect(fieldTitle({ types: ['ASLT'], target: 'multiple_individuals', city: `${city}-on-the-Long-River-Bank`, stateName: 'Pennsylvania' })).toBe('Physical assault in Pennsylvania')
  })

  it('takes the severity from the most serious incident type', () => {
    expect(severityFor(['HARS'])).toBe(1)
    expect(severityFor(['VAND', 'THRT'])).toBe(2)
    expect(severityFor(['ASLT'])).toBe(3)
    expect(severityFor(['VAND', 'HOM'])).toBe(5)
  })
})

const record = (over: Partial<IncidentDraftInput> = {}): IncidentDraftInput => {
  const sid = '00000000-0000-4000-8000-00000000aaaa'
  return incidentDraftInput.parse({
    ...buildAutoRecord({
      assessment: reading(),
      model: 'claude-opus-5-5',
      article: { url: 'https://first-outlet.example/story?id=7', headline: 'First report', outlet: 'First Outlet', publishedAt: new Date('2026-10-25T12:00:00Z') },
      leadId: 'lead-0',
      today: TODAY,
      newId: () => sid,
    }),
    id: 'US-2026-0042',
    ...over,
  })
}

describe('the article added to a record it reports on', () => {
  it('adds it as a further source, and marks the record independently reported once two outlets report it', () => {
    const r = record()
    const att = attachToRecord(r, { reading: reading(), model: 'claude-opus-5-5', article: ARTICLE, leadId: 'lead-2', today: TODAY, newId: ids() })
    expect(att.citesArticle).toBe(false)
    expect(att.draft.sources.map((s) => s.url)).toEqual([r.sources[0]!.url, ARTICLE.url])
    expect(att.changes).toEqual([
      'Adds the article as source [2]: Testville Daily, “Mosque vandalized with slur”.',
      'Verification: V1 → V2 (independently reported), as two outlets now report it.',
    ])
    expect(att.draft.verificationLevel).toBe('V2')
    expect(att.publicNote).toBe('Added a report from Testville Daily and marked it independently reported (V2).')
    // Nothing else of the record changes.
    expect({ ...att.draft, sources: [], verificationLevel: 'V1', editorNotes: '' }).toEqual({ ...r, sources: [], editorNotes: '' })
    expect(att.draft.editorNotes).toContain('Lead lead-2')
    expect(incidentDraftInput.safeParse(att.draft).success).toBe(true)
  })

  it('adds nothing when the record cites the article already, under another form of its address', () => {
    const r = record({ sources: [{ ...record().sources[0]!, url: `${ARTICLE.url}?utm_source=newsletter` }] })
    const att = attachToRecord(r, { reading: reading(), model: 'm', article: ARTICLE, leadId: 'lead-2', today: TODAY })
    expect(att).toMatchObject({ citesArticle: true, changes: [], publicNote: '' })
    expect(att.draft).toEqual(r)
  })

  it('adds the legal step a case update reports, dated and citing the article', () => {
    const update = reading({ relevance: 'case_update', legal_status: 'charged', legal_status_date: '2026-10-27', hate_crime_charged: 'yes' })
    const att = attachToRecord(record(), { reading: update, model: 'm', article: ARTICLE, leadId: 'lead-3', today: TODAY, newId: ids() })
    const added = att.draft.sources[1]!
    expect(att.draft.legalStatus).toBe('charged')
    expect(att.draft.legalEvents.at(-1)).toMatchObject({ date: '2026-10-27', eventType: 'charged', sourceId: added.id })
    expect(att.draft).toMatchObject({ hateCrimeCharged: 'yes', biasIndicators: ['slur', 'hate_crime_charge'] })
    expect(att.changes).toContain('Legal status: Under investigation → Charged, Oct. 27, 2026, citing the article.')
    expect(att.publicNote).toBe('Added a report from Testville Daily, updated the legal status to charged, recorded the hate-crime charge and marked it independently reported (V2).')
  })

  it('leaves out a legal step that is undated, older than the record’s latest, or already recorded', () => {
    const r = record()
    const undated = attachToRecord(r, { reading: reading({ legal_status: 'arrested', legal_status_date: null }), model: 'm', article: ARTICLE, leadId: 'l', today: TODAY })
    expect(undated.draft.legalStatus).toBe('under_investigation')
    expect(undated.skipped).toEqual(['The article’s legal step, “Arrest”, is not added: the article does not say when it happened.'])
    const older = attachToRecord(r, { reading: reading({ legal_status: 'arrested', legal_status_date: '2026-10-25' }), model: 'm', article: ARTICLE, leadId: 'l', today: TODAY })
    expect(older.skipped).toEqual(['The article’s legal step, “Arrest”, is not added: it is dated Oct. 25, 2026, before the record’s latest legal event.'])
    // A step the record has already is nothing new: not added, and not mentioned.
    const same = attachToRecord({ ...r, legalStatus: 'charged' }, { reading: reading({ legal_status: 'under_investigation' }), model: 'm', article: ARTICLE, leadId: 'l', today: TODAY })
    expect(same.skipped).toEqual([])
    expect(same.draft.legalEvents).toEqual(r.legalEvents)
    expect(same.draft.legalStatus).toBe('charged')
  })
})

const match = (over: Partial<RecordMatch> = {}): RecordMatch => ({
  id: 'US-2026-0042',
  title: 'Mosque in Testville vandalized',
  dateStart: '2026-10-24',
  datePrecision: 'day',
  city: 'Testville',
  stateFips: '26',
  incidentTypes: ['VAND'],
  workflowStatus: 'published',
  live: true,
  autoPublished: false,
  citesArticle: false,
  textScore: 0.2,
  ...over,
})

describe('what to propose', () => {
  it('closes what the scan judged not relevant, with its reason', () => {
    const a = reading({ relevance: 'not_relevant', reason: 'A prostitution charge against a former officer; no anti-Muslim element.' })
    expect(suggest(a, [match()])).toEqual({ kind: 'close', reason: a.reason })
    expect(defaultRejectReason(a)).toBe(a.reason)
    expect(defaultRejectReason(reading())).toBe('Rejected in the leads inbox; the scan had read it as a possible new incident.')
  })

  it('treats a record that cites the article as its duplicate', () => {
    const s = suggest(reading(), [match({ id: 'US-2026-0001' }), match({ id: 'US-2026-0007', city: 'Elsewhere', citesArticle: true })])
    expect(s).toMatchObject({ kind: 'attach', decision: 'duplicate', match: { id: 'US-2026-0007' }, why: 'It already cites this article.' })
  })

  it('adds another report of the same incident to its record: same city and type within three days', () => {
    expect(suggest(reading(), [match()])).toMatchObject({ kind: 'attach', decision: 'duplicate', why: 'Same city, same type of incident, 1 day apart.' })
    // A different kind of incident nearby is listed, not merged.
    const other = suggest(reading(), [match({ incidentTypes: ['ASLT'] })])
    expect(other).toMatchObject({ kind: 'record', nearby: [{ id: 'US-2026-0042' }] })
    expect(suggest(reading(), [match({ dateStart: '2026-10-20' })])).toMatchObject({ kind: 'record' })
    // The same city name in another state is another place.
    expect(suggest(reading(), [match({ stateFips: '39' })])).toMatchObject({ kind: 'record' })
  })

  it('adds a case update to the best-matching record, or makes a record of the incident when none matches', () => {
    const update = reading({ relevance: 'case_update', incident_date: '2026-03-01' })
    const best = match({ id: 'US-2026-0010', dateStart: '2026-03-02' })
    expect(suggest(update, [match({ id: 'US-2026-0011', city: 'Nearby', incidentTypes: ['THRT'] }), best])).toMatchObject({ kind: 'attach', decision: 'update', match: { id: 'US-2026-0010' } })
    expect(suggest(update, [])).toEqual({ kind: 'record', nearby: [] })
  })

  it('ranks matches: the article cited, then same city, same type, wording and time', () => {
    const ranked = rankMatches(reading(), [
      match({ id: 'A', city: 'Elsewhere', textScore: 0.9 }),
      match({ id: 'B', incidentTypes: ['THRT'] }),
      match({ id: 'C' }),
      match({ id: 'D', city: null, citesArticle: true }),
    ])
    expect(ranked.map((m) => m.id)).toEqual(['D', 'C', 'B', 'A'])
  })
})

describe('the vote', () => {
  it('fingerprints what the reviewer read, not the random ids or the day it was built', () => {
    const one = build(reading()).draft!
    const two = buildLeadRecord({ reading: reading(), model: 'claude-opus-5-5', article: ARTICLE, leadId: 'lead-1', today: '2026-10-28' }).draft!
    expect(two.sources[0]!.id).not.toBe(one.sources[0]!.id)
    expect(fingerprint(draftContent(two))).toBe(fingerprint(draftContent(one)))
    expect(fingerprint(draftContent({ ...one, title: 'Another title' }))).not.toBe(fingerprint(draftContent(one)))
  })

  it('knows a lead the news scan closed by itself: its account and its reason', () => {
    const closed = { status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID, triageReason: `${AUTO_CLOSED_REASON_PREFIX}The incident happened in Serbia.` }
    expect(isAutoClosed(closed, NEWS_SCAN_ACTOR_ID)).toBe(true)
    expect(isAutoClosed({ ...closed, triagedBy: '00000000-0000-4000-8000-0000000000ff' }, NEWS_SCAN_ACTOR_ID)).toBe(false)
    expect(isAutoClosed({ ...closed, triageReason: 'Outside the United States.' }, NEWS_SCAN_ACTOR_ID)).toBe(false)
    expect(isAutoClosed({ ...closed, status: 'new_incident' }, NEWS_SCAN_ACTOR_ID)).toBe(false)
  })
})
