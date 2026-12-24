/**
 * A prepared update of a published record (DECISIONS.md, item 100): the
 * articles it reads (given ones first, none already a source, none twice),
 * the searches it asks, the sorting of the reports that match (copies and
 * reprints cited but not counted; harassment never added), the numbering of
 * the sources, the verification level, the checks the rewritten record must
 * pass and the second try they lead to, the update with the new sources alone
 * when it cannot be written, and the fingerprint the vote checks. Modelled on
 * a fictional record: a Muslim community in "Testburg", Georgia, confronted
 * and then threatened, first known from a civil rights group's press release.
 */
import { describe, expect, it } from 'vitest'
import { NewsAssessmentSchema, type StoredAssessment } from '@/lib/news-assessment'
import type { Candidate } from '@/lib/prepared-update'
import { stripMarkers, splitSentences } from '@/lib/summary'
import { incidentDraftInput, type IncidentDraftInput } from '@/lib/validation'
import {
  addedReports,
  applyClasses,
  candidatesFrom,
  changesNothing,
  cleanQueries,
  draftBlockers,
  fallbackQueries,
  knownFor,
  levelOf,
  matchOutcome,
  namingSources,
  numberedSources,
  parseGivenUrls,
  proposedFrom,
  recordLines,
  searchWindowOf,
  sourcesOnly,
  updateFingerprint,
  updateRows,
} from '@/server/admin/update-proposal'
import { DEFAULT_SCAN_MODEL, type ScanClient } from '@/server/jobs/news/assess'
import { hasListPrices, listPriceCost, listPricesName } from '@/server/jobs/news/cost'
import { fetchFeeds, gdeltQueryOf, querySources, sourceUrl, type FeedItem } from '@/server/jobs/news/feeds'
import {
  CLASSIFY_PROMPT,
  QUERIES_PROMPT,
  UPDATE_PROMPT,
  UpdatedRecordSchema,
  classifyUpdateSources,
  proposeUpdateQueries,
  updateMessage,
  writeUpdatedRecord,
  type UpdatedRecord,
} from '@/server/jobs/news/update-calls'
import { NOT_STATED } from '../fixtures/news'
import { emptyDraftForTest } from './fixtures'

const TODAY = '2026-12-23'
const RECORD = 'US-2026-0040'
let n = 0
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

const RELEASE_URL = 'https://www.civilrights.example/press/testburg-threats/'
const HERALD_URL = 'https://testburgherald.example/news/sheriff-investigating-threats'
const REPRINT_URL = 'https://atlanta-paper.example/2026/12/22/group-calls-for-probe-testburg/'
const VIDEO_URL = 'https://videos.example/watch?v=abc123'

function record(): IncidentDraftInput {
  return {
    ...emptyDraftForTest(),
    id: RECORD,
    title: 'Muslim community in Testburg, Georgia, confronted and threatened',
    summary:
      'Members of a Muslim community in Testburg, Georgia, were confronted on their land and later received death threats, according to a civil rights group.[1] The group called for a law enforcement investigation.[1]',
    dateStart: '2026-12-13',
    stateFips: '13',
    countyFips: '13157',
    city: 'Testburg',
    lat: 34.2,
    lng: -83.4,
    locationPrecision: 'city',
    incidentTypes: ['THRT', 'HARS'],
    targetType: 'multiple_individuals',
    severity: 3,
    biasIndicators: ['target_selection'],
    verificationLevel: 'V1',
    legalStatus: 'unknown',
    tags: ['community'],
    editorNotes: 'Published from the leads inbox.',
    sources: [
      {
        id: id(),
        url: RELEASE_URL,
        outlet: 'Civil Rights Group',
        title: 'Group calls for probe of threats against Testburg Muslim community',
        author: null,
        publishedDate: '2026-12-21',
        accessedDate: '2026-12-21',
        sourceType: 'advocacy_org',
        claimAttribution: null,
      },
    ],
    legalEvents: [],
    statements: [],
  }
}

const RELEASE_TEXT =
  'The Civil Rights Group joined residents of Testburg, Georgia, on Saturday, December 19, in calling for a thorough law enforcement investigation and protection for residents after members of the Muslim community were confronted on their land on December 13 and later received death threats.'
const HERALD_TEXT =
  'The Testburg County Sheriff’s Office said on December 18 that it is investigating threats made against members of a Muslim community in Testburg after a confrontation on December 13. No arrests have been made.'

const reading = (over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'case_update',
    confidence: 'high',
    reason: 'Threats against a Muslim community in Testburg; the sheriff is investigating.',
    incident_date: '2026-12-13',
    date_precision: 'day',
    city: 'Testburg',
    state_code: 'GA',
    incident_types: ['THRT'],
    target_type: 'multiple_individuals',
    bias_indicators: ['target_selection'],
    severity: 3,
    legal_status: 'under_investigation',
    legal_status_date: '2026-12-18',
    hate_crime_charged: 'unknown',
    agencies_involved: ['Testburg County Sheriff’s Office'],
    summary: 'The sheriff is investigating threats against members of a Muslim community in Testburg.',
    person_names: [],
    public_title: 'Sheriff investigating threats against Muslim community in Testburg, Georgia',
    public_summary: ['The sheriff’s office is investigating threats against members of a Muslim community in Testburg, Georgia.', 'No arrests have been made.'],
  }),
  possible_duplicates: [],
  match: { candidates: [RECORD], incident_id: RECORD, confidence: 'high', reason: 'Same community, place and threats.', supported_sentences: [1], new_information: true, outcome: 'attached' },
  ...over,
})

/** The reports that match, as the preparation keeps them once read and compared. */
function matches(): Candidate[] {
  return [
    {
      key: 'A',
      url: REPRINT_URL,
      readUrl: REPRINT_URL,
      headline: 'Group calls for probe, protection following threats in Testburg',
      outlet: 'Atlanta Paper',
      publishedAt: '2026-12-22T14:00:00Z',
      snippet: null,
      via: 'editor',
      read: true,
      text: RELEASE_TEXT,
      fromPage: true,
      compared: true,
      outcome: 'match',
      reading: reading(),
    },
    {
      key: 'B',
      url: 'https://news.google.com/rss/articles/CBMiTestburg?oc=5',
      readUrl: HERALD_URL,
      headline: 'Sheriff investigating threats in Testburg',
      outlet: 'Testburg Herald',
      publishedAt: '2026-12-19T12:00:00Z',
      snippet: null,
      via: 'google',
      read: true,
      text: HERALD_TEXT,
      fromPage: true,
      compared: true,
      outcome: 'match',
      reading: reading(),
    },
    {
      key: 'C',
      url: VIDEO_URL,
      readUrl: VIDEO_URL,
      headline: 'What really happened at the Testburg land',
      outlet: 'Videos',
      publishedAt: '2026-12-15T12:00:00Z',
      snippet: null,
      via: 'google',
      read: true,
      text: 'A video by the men who confronted the residents, with their claims about them.',
      fromPage: true,
      compared: true,
      outcome: 'match',
      reading: reading(),
    },
  ]
}

const CLASSES = [
  { key: 'A', source_type: 'news', copy_of: '[1]', copy_reason: 'It runs the group’s press release word for word.', harassment: false, harassment_reason: '' },
  { key: 'B', source_type: 'news', copy_of: '', copy_reason: '', harassment: false, harassment_reason: '' },
  { key: 'C', source_type: 'social_media', copy_of: '', copy_reason: '', harassment: true, harassment_reason: 'A video by the men who confronted the community, repeating their claims about the residents.' },
]

/** A rewrite that passes every check: what the sources say, cited, naming no one. */
function written(over: Partial<UpdatedRecord> = {}): UpdatedRecord {
  return {
    title: 'Muslim community in Testburg, Georgia, confronted and threatened',
    summary: [
      { text: 'Members of a Muslim community in Testburg, Georgia, were confronted on their land on December 13 and later received death threats, according to a civil rights group.', sources: [1, 3] },
      { text: 'The sheriff’s office said it is investigating the threats, and no arrests have been made.', sources: [2] },
      { text: 'The group called for a law enforcement investigation and protection for residents.', sources: [1, 3] },
    ],
    date_start: '2026-12-13',
    date_end: '',
    date_precision: 'day',
    city: 'Testburg',
    state_code: 'GA',
    location_precision: 'city',
    incident_types: ['THRT', 'HARS'],
    target_type: 'multiple_individuals',
    target_attributes: [],
    severity: 3,
    deaths: -1,
    injuries: -1,
    property_damage: 'unknown',
    perpetrator_type: 'unknown',
    perpetrator_count: -1,
    bias_indicators: ['target_selection'],
    legal_status: 'under_investigation',
    hate_crime_charged: 'unknown',
    official_finding: 'no_statement',
    agencies: ['Testburg County Sheriff’s Office'],
    legal_steps: [{ event_type: 'under_investigation', date: '2026-12-18', description: 'The sheriff’s office said it is investigating the threats.', agency: 'Testburg County Sheriff’s Office', source: 2 }],
    statements: [],
    tags: ['threats'],
    person_names: ['Jane Roe'],
    changes: [{ text: 'Adds that the sheriff’s office is investigating, as of December 18, with no arrests.', sources: [2] }],
    editor_notes: ['No source names the county.'],
    public_note: 'Added the sheriff’s investigation and further reporting.',
    ...over,
  }
}

/** The three matches sorted, the harassment video left out: the reports added, numbered. */
function prepared() {
  const current = record()
  const sorted = applyClasses(matches(), CLASSES, current.sources.length)
  const added = addedReports(sorted)
  const numbered = numberedSources(current, added, TODAY, id)
  const known = knownFor(current, [RELEASE_TEXT, HERALD_TEXT, RELEASE_TEXT], numbered.sources.slice(current.sources.length))
  return { current, sorted, added, numbered, ctx: { recordId: RECORD, today: TODAY, numbered, known, names: [], newId: id } }
}

const item = (over: Partial<FeedItem> & Pick<FeedItem, 'url' | 'headline'>): FeedItem => ({ outlet: null, publishedAt: '2026-12-19T12:00:00Z', snippet: null, feed: 'query-google-1', leadSource: 'news_monitor', matchedTerms: ['"Testburg" Muslim threats'], ...over })

describe('the articles a prepared update reads', () => {
  it('takes up to five public web addresses, one per line or separated by commas', () => {
    const ok = parseGivenUrls(`${REPRINT_URL}\n${HERALD_URL}, ${REPRINT_URL}`)
    expect(ok).toEqual({ urls: [REPRINT_URL, HERALD_URL], problems: [] })
    const bad = parseGivenUrls('http://localhost:3000/a file:///etc/passwd https://10.0.0.1/x not-a-url')
    expect(bad.urls).toEqual([])
    expect(bad.problems).toHaveLength(4)
    const many = parseGivenUrls(Array.from({ length: 7 }, (_, i) => `https://news${i}.example/story`).join(','))
    expect(many.urls).toHaveLength(5)
    expect(many.problems).toEqual(['Give at most 5 addresses; 7 were given.'])
    expect(parseGivenUrls(null)).toEqual({ urls: [], problems: [] })
  })

  it('searches from three days before the incident to now', () => {
    const now = new Date('2026-12-23T10:00:00Z')
    expect(searchWindowOf('2026-12-13', now)).toEqual({ start: new Date('2026-12-10T00:00:00Z'), end: now })
  })

  it('keeps at most three searches, without operators or a second of the same', () => {
    expect(cleanQueries(['"Testburg" Muslim threats site:example.com', '"testburg" muslim THREATS', 'Testburg -video OR sheriff', 'a', 'Georgia Muslim community land', 'one more'])).toEqual([
      '"Testburg" Muslim threats',
      'Testburg sheriff',
      'Georgia Muslim community land',
    ])
    expect(fallbackQueries(record())).toEqual(['"Testburg" Georgia Muslim', 'Muslim community in Testburg Georgia confronted and threatened'])
  })

  it('reads the given addresses first, never one of the record’s sources, never a story twice, and at most as many as it may', () => {
    const { candidates, dropped } = candidatesFrom({
      given: [
        { url: REPRINT_URL, via: 'editor' },
        { url: 'https://civilrights.example/press/testburg-threats?utm_source=newsletter', via: 'editor' },
      ],
      found: [
        // The press release itself, through Google News: already source [1], by its headline.
        item({ url: 'https://news.google.com/rss/articles/CBMiRelease?oc=5', headline: 'Group calls for probe of threats against Testburg Muslim community - Civil Rights Group', outlet: 'Civil Rights Group' }),
        item({ url: 'https://news.google.com/rss/articles/CBMiTestburg?oc=5', headline: 'Sheriff investigating threats in Testburg - Testburg Herald', outlet: 'Testburg Herald' }),
        // The same story from GDELT: its own address replaces the Google link, so it need not be found from it.
        item({ url: HERALD_URL, headline: 'Sheriff investigating threats in Testburg', outlet: 'testburgherald.example', feed: 'query-gdelt-1' }),
        item({ url: `${REPRINT_URL}?utm_campaign=x`, headline: 'Group calls for probe, protection', outlet: 'Atlanta Paper' }),
        item({ url: 'https://elsewhere.example/a', headline: 'Another story', outlet: 'Elsewhere' }),
      ],
      sources: record().sources,
      max: 2,
    })
    expect(candidates.map((c) => [c.key, c.url, c.readUrl, c.via])).toEqual([
      ['A', REPRINT_URL, REPRINT_URL, 'editor'],
      ['B', HERALD_URL, HERALD_URL, 'gdelt'],
    ])
    expect(dropped.map((d) => d.why)).toEqual([
      'already one of the record’s sources ([1])',
      'already one of the record’s sources ([1])',
      'not read: a preparation reads at most 2 articles',
    ])
  })

  it('counts a report only when Claude names this record with high confidence', () => {
    expect(matchOutcome({ same_incident_as: RECORD, confidence: 'high' }, RECORD)).toBe('match')
    expect(matchOutcome({ same_incident_as: RECORD, confidence: 'medium' }, RECORD)).toBe('unclear')
    expect(matchOutcome({ same_incident_as: 'none', confidence: 'high' }, RECORD)).toBe('not_same')
  })
})

describe('searching Google News and GDELT with searches of its own', () => {
  it('asks GDELT in the words it takes', () => {
    expect(gdeltQueryOf('"Testburg" Muslim threats')).toBe('Testburg Muslim threats sourcelang:english')
    expect(gdeltQueryOf('"Islamic Center of Testburg" OR site:x.com -video')).toBe('"Islamic Center of Testburg" sourcelang:english')
    expect(gdeltQueryOf('a OR b')).toBeNull()
    expect(querySources(['"Testburg" Muslim threats', 'a b']).map((s) => s.id)).toEqual(['query-google-1', 'query-gdelt-1', 'query-google-2'])
  })

  it('asks each search over the window, GDELT only over the part of it within its three months', async () => {
    const now = new Date('2026-12-23T10:00:00Z')
    const window = { start: new Date('2026-08-01T00:00:00Z'), end: now }
    const asked: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      asked.push(url)
      if (url.includes('api.gdeltproject.org')) return Response.json({ articles: [{ url: HERALD_URL, title: 'Sheriff investigating threats in Testburg', domain: 'testburgherald.example', seendate: '20261219T120000Z' }] })
      return new Response('<rss><channel></channel></rss>')
    }) as typeof fetch
    const res = await fetchFeeds(fetchImpl, { NEWS_SCAN_BING: 'on' } as unknown as NodeJS.ProcessEnv, { now, window, queries: ['"Testburg" Muslim threats'], gdelt: { waits: [0, 0, 0], gapMs: 0 } })
    expect(res.errors).toEqual([])
    expect(res.items).toEqual([expect.objectContaining({ url: HERALD_URL, feed: 'query-gdelt-1', matchedTerms: ['Testburg Muslim threats sourcelang:english'] })])
    expect(asked).toHaveLength(2)
    const google = new URL(asked.find((u) => u.includes('news.google.com'))!)
    expect(google.searchParams.get('q')).toBe('"Testburg" Muslim threats after:2026-08-01 before:2026-12-24')
    const gdelt = new URL(asked.find((u) => u.includes('api.gdeltproject.org'))!)
    expect(gdelt.searchParams.get('startdatetime')).toBe('20260924100000')
    expect(sourceUrl(querySources(['x y z'])[0]!, window)).toContain('news.google.com')

    // A window GDELT cannot reach at all: Google News alone, and it says why.
    asked.length = 0
    const old = await fetchFeeds(fetchImpl, {} as NodeJS.ProcessEnv, { now, window: { start: new Date('2026-01-01T00:00:00Z'), end: new Date('2026-02-01T00:00:00Z') }, queries: ['"Testburg" Muslim threats'], gdelt: { waits: [0, 0, 0], gapMs: 0 } })
    expect(asked.every((u) => u.includes('news.google.com'))).toBe(true)
    expect(old.errors).toEqual([{ feed: 'query-gdelt-1', error: 'Not asked: GDELT searches only the last three months' }])
  })
})

describe('the reports that match, sorted', () => {
  it('lists the harassment and never adds it; cites a reprint but does not count it; leaves an unsorted one out', () => {
    const current = record()
    const unsorted: Candidate = { ...matches()[1]!, key: 'D', url: 'https://other.example/d', readUrl: 'https://other.example/d' }
    const sorted = applyClasses([...matches(), unsorted, { ...matches()[1]!, key: 'E', outcome: 'not_same' }], CLASSES, current.sources.length)
    const byKey = Object.fromEntries(sorted.map((c) => [c.key, c]))
    expect(byKey.A).toMatchObject({ outcome: 'match', sourceType: 'news', copyOf: '[1]', copyReason: 'It runs the group’s press release word for word.', harassment: false })
    expect(byKey.B).toMatchObject({ outcome: 'match', sourceType: 'news', copyOf: null, harassment: false })
    expect(byKey.C).toMatchObject({ outcome: 'harassment', harassment: true, sourceType: 'social_media', harassmentReason: 'A video by the men who confronted the community, repeating their claims about the residents.' })
    expect(byKey.D).toMatchObject({ outcome: 'failed' })
    expect(byKey.E).toMatchObject({ outcome: 'not_same' })
    expect(addedReports(sorted).map((c) => c.key)).toEqual(['B', 'A'])
  })

  it('takes a kind it knows, else news, and a copy only of a source or another match', () => {
    const sorted = applyClasses(matches().slice(0, 2), [
      { key: 'a', source_type: 'press_release', copy_of: '[7]', copy_reason: 'x', harassment: false, harassment_reason: '' },
      { key: 'B', source_type: 'police', copy_of: 'A', copy_reason: 'Runs A’s story.', harassment: false, harassment_reason: '' },
    ], 1)
    expect(sorted[0]).toMatchObject({ sourceType: 'news', copyOf: null, copyReason: '' })
    expect(sorted[0]!.reason).toContain('not one the record knows')
    expect(sorted[1]).toMatchObject({ sourceType: 'police', copyOf: 'A' })
  })

  it('adds no report read only from its snippet', () => {
    const sorted = applyClasses(matches(), CLASSES, 1).map((c) => (c.key === 'B' ? { ...c, fromPage: false } : c))
    expect(addedReports(sorted).map((c) => c.key)).toEqual(['A'])
  })
})

describe('numbering and verification', () => {
  it('keeps the record’s sources and their numbers, and adds the new ones after them, oldest first, of the kind Claude gave', () => {
    const { current, numbered } = prepared()
    expect(numbered.sources[0]).toEqual(current.sources[0])
    expect(numbered.sources.map((s) => [s.url, s.sourceType])).toEqual([
      [RELEASE_URL, 'advocacy_org'],
      [HERALD_URL, 'news'],
      [REPRINT_URL, 'news'],
    ])
    expect([...numbered.numberOf]).toEqual([
      ['B', 2],
      ['A', 3],
    ])
    expect([...numbered.copies]).toEqual([3])
  })

  it('raises to V2 on two independent news outlets, not counting a reprint, and never lowers', () => {
    const { current, numbered } = prepared()
    expect(levelOf(current, numbered.sources, numbered.copies)).toEqual({ level: 'V1', line: 'Verification stays V1: a reprint or copy of another source does not count as independent reporting.' })
    expect(levelOf(current, numbered.sources, new Set())).toEqual({ level: 'V2', line: 'Verification: V1 → V2 (independently reported): two independent news outlets report it.' })
    expect(levelOf({ verificationLevel: 'V3' }, numbered.sources.slice(0, 1), new Set()).level).toBe('V3')
  })
})

describe('the rewritten record, checked', () => {
  it('becomes the draft Approve saves: every field filled, sources kept and added, steps dated as the source dates them', () => {
    const { current, ctx } = prepared()
    const out = proposedFrom(current, written(), ctx)
    expect(out.problems).toEqual([])
    const d = out.draft
    expect(incidentDraftInput.safeParse(d).success).toBe(true)
    expect(draftBlockers(d)).toEqual([])
    expect(d.id).toBe(RECORD)
    expect(d.summary).toBe(
      'Members of a Muslim community in Testburg, Georgia, were confronted on their land on December 13 and later received death threats, according to a civil rights group.[1][3] The sheriff’s office said it is investigating the threats, and no arrests have been made.[2] The group called for a law enforcement investigation and protection for residents.[1][3]',
    )
    expect(d.sources.map((s) => s.url)).toEqual([RELEASE_URL, HERALD_URL, REPRINT_URL])
    expect(d.legalStatus).toBe('under_investigation')
    expect(d.legalEvents).toEqual([expect.objectContaining({ eventType: 'under_investigation', date: '2026-12-18', sourceId: d.sources[1]!.id, agency: 'Testburg County Sheriff’s Office' })])
    expect(d.agenciesInvolved).toEqual(['Testburg County Sheriff’s Office'])
    // The same place: its coordinates and county stay.
    expect([d.countyFips, d.lat, d.lng]).toEqual(['13157', 34.2, -83.4])
    expect(d.deaths).toBeNull()
    expect(d.tags).toEqual(['community', 'threats'])
    expect(d.verificationLevel).toBe('V1')
    // What changes, each naming its sources; the reprint, which no change named, said as added.
    expect(out.changes).toEqual([
      { text: 'Adds that the sheriff’s office is investigating, as of December 18, with no arrests.', sources: [2] },
      { text: 'Adds Atlanta Paper, “Group calls for probe, protection following threats in Testburg”, as source [3] (news outlet).', sources: [3] },
    ])
    expect(out.notes).toEqual([
      'No source names the county.',
      'Verification stays V1: a reprint or copy of another source does not count as independent reporting.',
      'Source [3] (Atlanta Paper) is a copy or reprint of another source: it is cited but does not count as independent reporting.',
    ])
    expect(d.editorNotes).toBe(`Published from the leads inbox.\nPrepared update, Dec 23, 2026:\n${out.notes.map((l) => `- ${l}`).join('\n')}`)
    expect(out.publicNote).toBe('Added the sheriff’s investigation and further reporting.')
  })

  it('refuses what breaks the public text’s rules, and says each problem', () => {
    const { current, ctx } = prepared()
    const out = proposedFrom(
      current,
      written({
        title: 'Jane Roe threatened in Testburg [2]',
        summary: [
          { text: 'Jane Roe and her neighbors in Testburg, Georgia, were threatened, according to a civil rights group.', sources: [1] },
          { text: 'The residents had trespassed, the men said.', sources: [] },
        ],
        incident_types: ['THREAT'],
        official_finding: 'hate_crime',
        legal_steps: [{ event_type: 'under_investigation', date: '2026-12-01', description: 'Investigating.', agency: '', source: 9 }],
        public_note: 'Added the investigation [2].',
      }),
      ctx,
    )
    expect(out.problems).toEqual(
      expect.arrayContaining([
        'incident_types: “THREAT” is not one of the codes given.',
        'legal_steps 1: dated 2026-12-01, before the incident (2026-12-13).',
        'official_finding: you give hate_crime, but the legal steps give no_statement. Record the finding as a dated legal step, or give the finding the steps give.',
        'public_note: no source numbers.',
        'title or summary: a source marker in the title',
        'title or summary: it names a person the records name',
        'it could not be published: the legal status has no legal step of a type that establishes it',
      ]),
    )
    expect(out.problems.some((p) => p.startsWith('title or summary:') && /source|marker|cite/i.test(p) && p !== 'title or summary: a source marker in the title')).toBe(true)
    // Told on its second try.
    const message = updateMessage({ record: recordLines(current, 'published (revision 3)'), sources: [], notUsed: [], today: TODAY, problems: out.problems })
    expect(message).toContain('<last_attempt_failed>')
    for (const p of out.problems) expect(message).toContain(`- ${p}`)
  })

  it('clears the county and coordinates when the place changes, and says so', () => {
    const { current, ctx } = prepared()
    const out = proposedFrom(current, written({ city: 'Testburg Springs' }), { ...ctx, known: [...ctx.known, 'Testburg Springs'], counties: ['Testburg County'] })
    expect([out.draft.countyFips, out.draft.lat, out.draft.lng]).toEqual([null, null, null])
    expect(out.notes).toContain('The place changes, so the county code (13157) is cleared; the county, as a source names it: Testburg County. Set it in the editor if it is known.')
  })

  it('leaves the county to the editor: never written, only noted from what the new reports name', () => {
    // The writer is not asked for a county, so it cannot claim one in its changes or the public note.
    expect(Object.keys(UpdatedRecordSchema.shape)).not.toContain('county')
    expect(UPDATE_PROMPT).toContain('The county is not part of what you write: an editor sets it, so leave it out of changes and the public note.')
    const { current, ctx } = prepared()
    const noCode = { ...current, countyFips: null }
    const out = proposedFrom(noCode, written(), { ...ctx, counties: ['', 'Franklin County'] })
    expect(out.problems).toEqual([])
    expect(out.draft.countyFips).toBeNull()
    expect(out.notes).toContain('County, as a source names it: Franklin County. The record has no code for it; set it in the editor.')
    // None named: no note.
    expect(proposedFrom(noCode, written(), ctx).notes.filter((n) => n.startsWith('County'))).toEqual([])
  })

  it('asks for every field to be checked against the sources, the target as the sources describe it, and a public note of what changes only', () => {
    expect(UPDATE_PROMPT).toContain('Check each field of the record as it stands against the sources: keep what they support, and correct what a source shows is wrong or out of date and what no source supports')
    expect(UPDATE_PROMPT).toContain("People confronted or threatened at their homes, or on a community's residential land, are multiple_individuals (home for one residence)")
    expect(UPDATE_PROMPT).toContain('saying only what this update changes in the record, naming no person')
  })

  it('keeps the ids of the record’s own legal steps and statements, and says what the update drops', () => {
    const { current, ctx } = prepared()
    const release = current.sources[0]!.id
    const withStep: IncidentDraftInput = {
      ...current,
      legalStatus: 'reported',
      legalEvents: [{ id: id(), date: '2026-12-14', eventType: 'reported', description: 'The threats were reported to the sheriff’s office.', sourceId: release, caseId: null, agency: null }],
    }
    const keep = proposedFrom(withStep, written({ legal_steps: [...written().legal_steps, { event_type: 'reported', date: '2026-12-14', description: 'The threats were reported.', agency: '', source: 1 }] }), ctx)
    expect(keep.problems).toEqual([])
    expect(keep.draft.legalEvents.find((e) => e.eventType === 'reported')!.id).toBe(withStep.legalEvents[0]!.id)
    const drop = proposedFrom(withStep, written(), ctx)
    expect(drop.notes).toContain('The record’s legal step “Reported”, dated Dec 14, 2026, is not in the update.')
  })
})

describe('the update with the new sources alone', () => {
  it('adds and cites the new sources as the leads inbox does, rewrites nothing, and does not count the reprint', () => {
    const { current, added } = prepared()
    const out = sourcesOnly(current, added, { recordId: RECORD, today: TODAY, why: 'the rewritten record failed the checks twice.', newId: id })
    expect(out.draft.title).toBe(current.title)
    expect(splitSentences(out.draft.summary).map(stripMarkers)).toEqual(splitSentences(current.summary).map(stripMarkers))
    expect(out.draft.sources.map((s) => [s.url, s.sourceType])).toEqual([
      [RELEASE_URL, 'advocacy_org'],
      [HERALD_URL, 'news'],
      [REPRINT_URL, 'news'],
    ])
    expect(out.draft.summary).toContain('[2]')
    expect(out.draft.verificationLevel).toBe('V1')
    expect(out.notes[0]).toBe('Not rewritten: the rewritten record failed the checks twice. The new sources are added and cited, and the title and summary are as they were.')
    expect(out.notes).toContain('Source [3] (Atlanta Paper) is a copy or reprint of another source: it is cited but does not count as independent reporting.')
    expect(out.publicNote.length).toBeGreaterThan(0)
    expect(incidentDraftInput.safeParse(out.draft).success).toBe(true)
  })
})

describe('a source that would name someone', () => {
  const NAMED_URL = 'https://testburgherald.example/news/john-doe-charged-with-threats'

  it('is left out when its address, title or outlet names a person the readings or the record name, and the editor is told', () => {
    const { sorted } = prepared()
    const added = addedReports(sorted.map((c) => (c.key === 'B' ? { ...c, readUrl: NAMED_URL } : c)))
    const naming = namingSources(added, ['John Doe'], TODAY)
    expect([...naming.keys()]).toEqual(['B'])
    expect(naming.get('B')).toBe(
      `Not added: Testburg Herald (${NAMED_URL}). Its address names John Doe, and a source is published as it is, so nothing in it is used.`,
    )
    // A title is published too; a name none of them gives is no reason.
    const titled = added.map((c) => ({ ...c, headline: `${c.headline}: John Doe arrested` }))
    expect(namingSources(titled, ['John Doe'], TODAY).get('A')).toContain('Its title names John Doe')
    expect(namingSources(added, ['Jane Roe'], TODAY).size).toBe(0)
  })

  it('reaches the update’s notes, whether it is rewritten or has the new sources alone', () => {
    const { current, added, ctx } = prepared()
    const note = `Not added: Testburg Herald (${NAMED_URL}). Its address names John Doe, and a source is published as it is, so nothing in it is used.`
    const out = proposedFrom(current, written(), { ...ctx, notes: [note] })
    expect(out.notes).toContain(note)
    expect(out.draft.editorNotes).toContain(note)
    const only = sourcesOnly(current, added, { recordId: RECORD, today: TODAY, why: 'the rewritten record failed the checks twice.', notes: [note], newId: id })
    expect(only.notes).toContain(note)
    expect(only.draft.editorNotes).toContain(note)
  })
})

describe('what the vote checks', () => {
  it('fingerprints every part of what the page showed', () => {
    const { current, ctx } = prepared()
    const out = proposedFrom(current, written(), ctx)
    const base = { id: 'p1', baseRevision: 3, proposed: out.draft, changes: out.changes, editorNotes: out.notes, publicNote: out.publicNote }
    const fp = updateFingerprint(base)
    expect(fp).toMatch(/^[0-9a-f]{32}$/)
    expect(updateFingerprint(structuredClone(base))).toBe(fp)
    expect(updateFingerprint({ ...base, baseRevision: 4 })).not.toBe(fp)
    expect(updateFingerprint({ ...base, publicNote: 'Other.' })).not.toBe(fp)
    expect(updateFingerprint({ ...base, proposed: { ...out.draft, severity: 4 } })).not.toBe(fp)
    expect(updateFingerprint({ ...base, changes: [] })).not.toBe(fp)
  })

  it('marks the fields that change, and knows an update that changes nothing', () => {
    const { current, ctx } = prepared()
    const out = proposedFrom(current, written(), ctx)
    const rows = updateRows(current, out.draft)
    expect(rows.filter((r) => r.changed).map((r) => r.label)).toEqual(expect.arrayContaining(['Summary', 'Legal status', 'Sources']))
    expect(rows.find((r) => r.label === 'Title')!.changed).toBe(false)
    expect(changesNothing(current, { ...current, editorNotes: 'Other notes.' })).toBe(true)
    expect(changesNothing(current, out.draft)).toBe(false)
  })
})

describe('the model’s calls', () => {
  const usage = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const fakeClient = (reply: (params: Record<string, unknown>) => unknown): ScanClient & { calls: Record<string, unknown>[] } => {
    const calls: Record<string, unknown>[] = []
    return {
      calls,
      beta: {
        messages: {
          parse: (async (params: Record<string, unknown>) => {
            calls.push(params)
            return reply(params)
          }) as unknown as ScanClient['beta']['messages']['parse'],
        },
      },
    }
  }

  it('makes each call as the scan does: a structured format under a fixed prompt', async () => {
    const client = fakeClient((p) => {
      const system = (p.system as { text: string }[])[0]!.text
      const output = system === QUERIES_PROMPT ? { queries: ['"Testburg" Muslim threats'] } : system === CLASSIFY_PROMPT ? { articles: CLASSES } : written()
      return { stop_reason: 'end_turn', parsed_output: output, model: p.model, usage }
    })
    const q = await proposeUpdateQueries(client, DEFAULT_SCAN_MODEL, { title: 'T', sentences: ['S.'], date: '2026-12-13', place: 'Testburg, Georgia', sources: ['[1] Civil Rights Group: Release'] })
    expect(q).toEqual({ ok: true, queries: ['"Testburg" Muslim threats'], model: DEFAULT_SCAN_MODEL, usage })
    const c = await classifyUpdateSources(client, DEFAULT_SCAN_MODEL, { record: { title: 'T', sentences: [], date: '2026-12-13', place: 'P' }, sources: [], articles: [] })
    expect(c.ok && c.classes.articles).toEqual(CLASSES)
    const w = await writeUpdatedRecord(client, DEFAULT_SCAN_MODEL, { record: ['Id: x'], sources: [], notUsed: ['Videos (https://videos.example): part of the harassment.'], today: TODAY })
    expect(w.ok && w.record.title).toBe(written().title)
    for (const p of client.calls) expect((p.output_config as { format: unknown }).format).toBeTruthy()
    // The writer's long fixed prompt is cached; none of the prompts has a date or a record in it.
    expect((client.calls[2]!.system as { cache_control?: unknown }[])[0]!.cache_control).toEqual({ type: 'ephemeral' })
    for (const prompt of [QUERIES_PROMPT, CLASSIFY_PROMPT, UPDATE_PROMPT]) expect(prompt).not.toMatch(/\d{4}-\d{2}-\d{2}|US-\d{4}/)
    expect((client.calls[2]!.messages as { content: string }[])[0]!.content).toContain('<not_used>\nVideos (https://videos.example): part of the harassment.\n</not_used>')
  })

  it('says a failure as the scan does, with no made-up text', async () => {
    const client = fakeClient(() => ({ stop_reason: 'max_tokens', parsed_output: null, model: DEFAULT_SCAN_MODEL, usage }))
    const w = await writeUpdatedRecord(client, DEFAULT_SCAN_MODEL, { record: [], sources: [], notUsed: [], today: TODAY })
    expect(w).toMatchObject({ ok: false, retry: true })
  })

  it('prices the tokens of the models whose list prices are known, and names those prices', () => {
    expect(listPriceCost(DEFAULT_SCAN_MODEL, { input: 1_000_000, output: 100_000, cacheRead: 0, cacheWrite: 0 })).toBeCloseTo(6)
    expect(listPriceCost('another-model', { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull()
    expect(listPriceCost(DEFAULT_SCAN_MODEL, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull()
    expect(listPricesName(DEFAULT_SCAN_MODEL)).toBe('Claude Opus 5.5 list prices')
    expect(listPricesName('another-model')).toBeNull()
    expect(listPricesName('constructor')).toBeNull()
    expect(hasListPrices('constructor')).toBe(false)
  })

  it('prices a call to the low-cost model by its prompt’s length, cached tokens included, and no sum of its calls', () => {
    const haiku = 'claude-haiku-5-5'
    expect(hasListPrices(haiku)).toBe(true)
    expect(listPricesName(haiku)).toBe('Claude Haiku 5.5 list prices')
    // 100,000 tokens or fewer: $0.10 in, $0.50 out, $0.01 read from the cache, $0.125 written to it, per million.
    expect(listPriceCost(haiku, { input: 50_000, output: 1_000, cacheRead: 40_000, cacheWrite: 10_000 }, { oneCall: true })).toBeCloseTo(0.005 + 0.0005 + 0.0004 + 0.00125, 6)
    // Over 100,000, the cached tokens counted: five times those prices.
    expect(listPriceCost(haiku, { input: 60_000, output: 1_000, cacheRead: 50_000, cacheWrite: 0 }, { oneCall: true })).toBeCloseTo(0.03 + 0.0025 + 0.0025, 6)
    // A sum of several calls does not tell which passed the mark.
    expect(listPriceCost(haiku, { input: 50_000, output: 1_000, cacheRead: 0, cacheWrite: 0 })).toBeNull()
  })
})
