/**
 * Publishing from news reports (NEWS_AUTOPUBLISH=on): the gate every reading
 * must pass, and the record built from one that does. The database side is in
 * tests/db/news-autopublish.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { AUTO_PUBLISHED_LABEL, autopublishSettings } from '@/lib/auto-publish'
import { NewsAssessmentSchema, type StoredAssessment } from '@/lib/news-assessment'
import { lintSummary } from '@/lib/summary'
import { incidentDraftInput } from '@/lib/validation'
import { SYSTEM_PROMPT } from '@/server/jobs/news/assess'
import { autopublishGate, buildAutoRecord, namesByTitle, namesIn, publicSentences, type GateInput } from '@/server/jobs/news/autopublish'
import { NOT_STATED } from '../fixtures/news'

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

const ARTICLE = { url: 'https://testvilledaily.example/news/mosque-vandalized', headline: 'Mosque vandalized with slur - Testville Daily', leadSource: 'news_monitor' as const, fromPage: true }

function gate(over: { a?: Partial<StoredAssessment>; article?: Partial<GateInput['article']>; model?: string | null; publishedLast24h?: number; maxPerDay?: number } = {}) {
  return autopublishGate({
    assessment: reading(over.a),
    model: over.model === undefined ? 'claude-opus-5-5' : over.model,
    article: { ...ARTICLE, ...over.article },
    today: '2026-10-27',
    publishedLast24h: over.publishedLast24h ?? 0,
    maxPerDay: over.maxPerDay ?? 10,
  })
}

describe('the gate for publishing without an editor', () => {
  it('passes a complete, high-confidence reading of a news article', () => {
    expect(gate()).toEqual({ ok: true, reasons: [] })
  })

  it.each([
    ['the keyword rule (no model)', { model: null }, 'not read by the model'],
    ['an organization feed', { article: { leadSource: 'org_feed' as const } }, 'not from a news search'],
    ['a snippet only', { article: { fromPage: false } }, 'only the feed snippet'],
    ['no article address', { article: { url: null } }, 'no article address'],
    ['a case update (never applied automatically)', { a: { relevance: 'case_update' as const } }, 'relevance is case_update'],
    ['not relevant', { a: { relevance: 'not_relevant' as const } }, 'relevance is not_relevant'],
    ['medium confidence', { a: { confidence: 'medium' as const } }, 'confidence is medium'],
    ['low confidence', { a: { confidence: 'low' as const } }, 'confidence is low'],
    ['no incident date', { a: { incident_date: null } }, 'no incident date'],
    ['an impossible date', { a: { incident_date: '2026-02-30' } }, 'no incident date'],
    ['a date before 2020', { a: { incident_date: '2019-12-31' } }, 'before the inclusion window'],
    ['a date after today', { a: { incident_date: '2026-10-28' } }, 'in the future'],
    ['no date precision', { a: { date_precision: null } }, 'no date precision'],
    ['no state', { a: { state_code: null } }, 'no state'],
    ['no incident type', { a: { incident_types: [] } }, 'no incident type'],
    ['no target', { a: { target_type: null } }, 'no target'],
    ['no bias indicator', { a: { bias_indicators: [] } }, 'no anti-Muslim element'],
    ['no severity', { a: { severity: null } }, 'no severity'],
    ['a possible duplicate', { a: { possible_duplicates: ['US-2026-0007'] } }, 'possible duplicate of US-2026-0007'],
    ['the daily cap reached', { publishedLast24h: 10 }, 'daily limit reached'],
    ['a cap of zero', { maxPerDay: 0 }, 'daily limit reached'],
    ['a legal step with no date', { a: { legal_status: 'arrested' as const, legal_status_date: null } }, 'legal step without a date'],
    ['a legal step before the incident', { a: { legal_status_date: '2026-10-01' } }, 'legal step date out of range'],
    ['no public title', { a: { public_title: '  ' } }, 'no public title'],
    ['a title over 110 characters', { a: { public_title: 'x'.repeat(111) } }, 'over 110 characters'],
    ['a one-sentence summary', { a: { public_summary: ['A mosque was vandalized.'] } }, 'not two to four sentences'],
    ['a five-sentence summary', { a: { public_summary: ['One.', 'Two.', 'Three.', 'Four.', 'Five.'] } }, 'not two to four sentences'],
    ['a name in the public summary', { a: { public_summary: ['Doe found the mosque spray-painted.', 'Police are investigating.'] } }, 'the public text names a person'],
    ['a name in the public title', { a: { public_title: 'Mosque led by Jane Doe vandalized in Testville' } }, 'the public text names a person'],
    ['a name in the headline', { article: { headline: 'Police: John Roe sprayed slur on mosque' } }, 'the headline names a person'],
    ['a name in the address', { article: { url: 'https://testvilledaily.example/news/john-roe-mosque' } }, 'the article address names a person'],
    ['someone named by title', { a: { public_summary: ['Mayor Smith condemned the vandalism at a mosque.', 'Police are investigating.'] } }, 'names someone by title'],
    ['an accusation without "allegedly"', { a: { legal_status: 'charged' as const, public_summary: ['A man was charged after a mosque was spray-painted.', 'He damaged the doors.'] } }, 'does not say "allegedly"'],
    ['a reading stored before these checks existed', { a: { person_names: undefined, public_title: undefined, public_summary: undefined, severity: undefined } }, 'no list of the people'],
  ])('keeps it a lead: %s', (_name, over, reason) => {
    const res = gate(over)
    expect(res.ok).toBe(false)
    expect(res.reasons.join(' | ')).toContain(reason)
  })

  it('lists every reason at once, for the editors', () => {
    expect(gate({ a: { confidence: 'medium', bias_indicators: [], severity: null } }).reasons).toEqual(['confidence is medium', 'no anti-Muslim element', 'no severity'])
  })

  it('accepts an accusation worded as one', () => {
    const res = gate({
      a: { legal_status: 'charged', public_summary: ['A man was charged after he allegedly spray-painted a slur on a mosque in Testville.', 'He is presumed innocent.'] },
    })
    expect(res).toEqual({ ok: true, reasons: [] })
  })
})

describe('finding names', () => {
  it('ignores titles and roles, and finds a name by any distinctive part', () => {
    expect(namesIn(['The imam said the police chief and the mayor came.'], ['Imam Jane Doe', 'Police Chief John Roe', 'Mayor Ann Lee'])).toEqual([])
    expect(namesIn(["Doe's car was damaged."], ['Jane Doe'])).toEqual(['Jane Doe'])
    expect(namesIn(['https://x.example/jose-nunez-charged'], ['José Núñez'])).toEqual(['José Núñez'])
    // Short parts (initials, particles) say nothing on their own.
    expect(namesIn(['An Al-Noor mosque.'], ['Al B'])).toEqual([])
  })

  it('finds someone named by title in one field, never across two, and not in an office’s name', () => {
    expect(namesByTitle(['The mosque was vandalized.', 'Mayor Smith condemned it.'])).toBe(true)
    // A name does not run from one field into the next: an agency, then a legal step's description.
    expect(namesByTitle(['Jacksonville Sheriff', 'Charges were filed.'])).toBe(false)
    expect(namesByTitle(['Jacksonville Sheriff Charges were filed.'])).toBe(true)
    // An office whose name begins with a title is not a person.
    expect(namesByTitle(['The 103rd Precinct Detective Squad is investigating.'])).toBe(false)
    expect(namesByTitle(['Detective Jones is investigating.'])).toBe(true)
  })

  it('does not read a title-case headline’s next word as a name', () => {
    // Headlines of sources held as naming someone: none of them does.
    expect(namesByTitle(['Police: Man Threatened Imam With Pipe In Hate Crime At Staten Island Mosque'])).toBe(false)
    expect(namesByTitle(['Daviess County Sheriff Releases Photo of Car Possibly Related to Islamic Center Vandalism'])).toBe(false)
    expect(namesByTitle(["New Jersey Mayor Wants State Worker Fired After Woman's Hijab Is Yanked Off"])).toBe(false)
    expect(namesByTitle(['Off-Duty Police Officer Arraigned on Indictment Charging Him With Assault and Menacing'])).toBe(false)
    expect(namesByTitle(["Man Attacks Imam During Passaic Co. Mosque's Services, Faces Bias Charges: Prosecutor"])).toBe(false)
    // A name after a title is still found, in the same headline or when the word is also a name.
    expect(namesByTitle(['Mayor Wants Officer Smith Fired'])).toBe(true)
    expect(namesByTitle(['Imam Said Shaker Speaks at Vigil'])).toBe(true)
    expect(namesByTitle(['Mayor Will Jones Condemns Vandalism'])).toBe(true)
    expect(namesByTitle(['Imam Withers Speaks'])).toBe(true)
  })

  it('cleans the summary sentences and gives each one its full stop', () => {
    expect(publicSentences([' One sentence [1] ', '', 'Two "quoted."'])).toEqual(['One sentence.', 'Two "quoted."'])
    // An item holding two sentences gives two, so each gets its source marker.
    expect(publicSentences(['The ATF and the FBI opened a joint investigation. A sign at the site had been torn up.', 'No one was hurt on Sept. 11.'])).toEqual([
      'The ATF and the FBI opened a joint investigation.',
      'A sign at the site had been torn up.',
      'No one was hurt on Sept. 11.',
    ])
  })
})

describe('the record built from a reading', () => {
  const ids = () => {
    let n = 0
    return () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
  }
  const build = (over: Partial<StoredAssessment> = {}, article: Partial<Parameters<typeof buildAutoRecord>[0]['article']> = {}) =>
    buildAutoRecord({
      assessment: reading(over),
      model: 'claude-opus-5-5',
      article: { url: ARTICLE.url, headline: ARTICLE.headline, outlet: 'Testville Daily', publishedAt: new Date('2026-10-26T14:00:00Z'), ...article },
      leadId: 'lead-1',
      today: '2026-10-27',
      newId: ids(),
    })

  it('uses only the public text, cites the article for every sentence, and names no one', () => {
    const d = build()
    expect(d.title).toBe('Mosque in Testville, Michigan, spray-painted with an anti-Muslim slur')
    expect(d.summary).toBe('A mosque in Testville was spray-painted overnight with an anti-Muslim slur, police said.[1] Police said they are investigating.[1]')
    expect(lintSummary(d.summary, 1)).toEqual([])
    expect(d.summary).not.toContain('Doe')
    expect(d.editorNotes).toContain('lead lead-1')
    expect(d.editorNotes).toContain('No editor has reviewed it yet')
    expect(d).toMatchObject({
      id: null,
      dateStart: '2026-10-25',
      datePrecision: 'day',
      stateFips: '26',
      city: 'Testville',
      lat: null,
      lng: null,
      locationPrecision: 'city',
      incidentTypes: ['VAND'],
      targetType: 'mosque_islamic_center',
      severity: 2,
      biasIndicators: ['slur'],
      verificationLevel: 'V1',
      legalStatus: 'under_investigation',
      perpetratorNames: [],
      perpetratorType: 'unknown',
      statements: [],
      caseIds: [],
      tags: [],
    })
  })

  it('attaches the article as its only source, and backs the legal status with a dated event from it', () => {
    const d = build()
    expect(d.sources).toEqual([
      {
        id: '00000000-0000-4000-8000-000000000001',
        url: ARTICLE.url,
        outlet: 'Testville Daily',
        title: 'Mosque vandalized with slur',
        author: null,
        publishedDate: '2026-10-26',
        accessedDate: '2026-10-27',
        sourceType: 'news',
        claimAttribution: null,
      },
    ])
    expect(d.legalEvents).toEqual([
      {
        id: '00000000-0000-4000-8000-000000000002',
        date: '2026-10-26',
        eventType: 'under_investigation',
        description: 'An agency opened an investigation.',
        sourceId: d.sources[0]!.id,
        caseId: null,
        agency: null,
      },
    ])
    expect(build({ legal_status: 'in_court', legal_status_date: '2026-10-26' }).legalEvents[0]?.eventType).toBe('in_court')
  })

  it('says "unknown" with no legal step, maps a state-only place, and names the outlet by its address when the feed did not', () => {
    const d = build({ legal_status: null, legal_status_date: null, city: null }, { outlet: null })
    expect(d.legalStatus).toBe('unknown')
    expect(d.legalEvents).toEqual([])
    expect(d.locationPrecision).toBe('state')
    expect(d.sources[0]?.outlet).toBe('testvilledaily.example')
  })

  it('passes the same validation as an editor’s draft, and refuses one that would not', () => {
    expect(incidentDraftInput.safeParse(build()).success).toBe(true)
    expect(() => build({ public_title: 'x'.repeat(111) })).toThrow()
    expect(() => build({ incident_types: [] })).toThrow()
  })
})

describe('settings', () => {
  const env = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv
  it('is off unless NEWS_AUTOPUBLISH=on, with a cap of 10 a day by default', () => {
    expect(autopublishSettings(env({}))).toEqual({ enabled: false, maxPerDay: 10 })
    expect(autopublishSettings(env({ NEWS_AUTOPUBLISH: 'true' })).enabled).toBe(false)
    expect(autopublishSettings(env({ NEWS_AUTOPUBLISH: 'on' }))).toEqual({ enabled: true, maxPerDay: 10 })
    expect(autopublishSettings(env({ NEWS_AUTOPUBLISH: ' ON ' })).enabled).toBe(true)
  })
  it('reads the cap, and publishes nothing when it cannot', () => {
    expect(autopublishSettings(env({ NEWS_AUTOPUBLISH_MAX_PER_DAY: '3' })).maxPerDay).toBe(3)
    expect(autopublishSettings(env({ NEWS_AUTOPUBLISH_MAX_PER_DAY: '' })).maxPerDay).toBe(10)
    expect(autopublishSettings(env({ NEWS_AUTOPUBLISH_MAX_PER_DAY: 'ten' })).maxPerDay).toBe(0)
    expect(autopublishSettings(env({ NEWS_AUTOPUBLISH_MAX_PER_DAY: '-1' })).maxPerDay).toBe(0)
    expect(autopublishSettings(env({ NEWS_AUTOPUBLISH_MAX_PER_DAY: '2.5' })).maxPerDay).toBe(0)
  })
  it('labels every such record the same way', () => {
    expect(AUTO_PUBLISHED_LABEL).toBe('From news reports; not yet reviewed by an editor.')
  })
})

describe('the model prompt', () => {
  it('no longer says nothing is published, and says what may be', () => {
    expect(SYSTEM_PROMPT).not.toContain('nothing you say is published')
    expect(SYSTEM_PROMPT).toContain('labelled as not yet reviewed by an editor')
    expect(SYSTEM_PROMPT).toContain('Name no person at all')
    expect(SYSTEM_PROMPT).toContain('"allegedly"')
    expect(SYSTEM_PROMPT).toContain('Severity codes')
  })
})
