/**
 * More coverage for records from news reports (DECISIONS.md, items 93–95), the
 * parts with no database: counting independent outlets, the gate and the
 * source for an added report, readings closed without an editor, the complete
 * reading and its limits, article pages' details, Bluesky's feeds, and the
 * backfill's searches and settings. The database side is in
 * tests/db/news-coverage.test.ts.
 */
import { APIError } from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { describe, expect, it } from 'vitest'
import { autoUpdatedChangeNote } from '@/lib/auto-publish'
import {
  AUTO_CLOSED_REASON_PREFIX,
  NewsAssessmentSchema,
  autoCloseReason,
  autoClosedTriageReason,
  isAutoClosedLead,
  type StoredAssessment,
} from '@/lib/news-assessment'
import { DEFAULT_BACKFILL_MAX_ARTICLES, DEFAULT_BACKFILL_MAX_PUBLISH, backfillSettings } from '@/lib/news-backfill'
import { independentOutlets, levelFromNews, registeredDomain, sourcePublisher, wireNamed, wireServiceOf } from '@/lib/news-sources'
import { lintSummary } from '@/lib/summary'
import { MATCH_PROMPT, SYSTEM_PROMPT, SameIncidentSchema, assessArticle, compareWithRecords, jsonFromAnswer, matchMessage, plainJsonInstruction, type ScanClient } from '@/server/jobs/news/assess'
import { MAX_AUTO_SOURCES, attachGate, citeSentences, newSource, sourceTitle, type AttachInput } from '@/server/jobs/news/autopublish'
import { BLUESKY_APPVIEW, blueskyAccounts, fetchBlueskyPosts, handleDomain, parseAuthorFeed, postToItem, type BlueskyPost } from '@/server/jobs/news/bluesky'
import { GDELT_MAX_RECORDS, fetchFeeds, gdeltDateTime, readArticleText, sourceUrl, sources, windowSources } from '@/server/jobs/news/feeds'
import { articleMeta, isBlueskyPostUrl, keywordMatch } from '@/server/jobs/news/parse'
import { keywordMatch as keywordMatchFromScan } from '@/server/jobs/news/scan'
import { NOT_STATED } from '../fixtures/news'

const env = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv

describe('independent outlets', () => {
  it('takes the registered domain of an address, as the database does', () => {
    expect(registeredDomain('https://www.washingtonpost.com/dc-md-va/2026/12/01/x/')).toBe('washingtonpost.com')
    expect(registeredDomain('https://edition.cnn.com/2026/x')).toBe('cnn.com')
    expect(registeredDomain('https://news.bbc.co.uk/x')).toBe('bbc.co.uk')
    expect(registeredDomain('https://www.abc.net.au/news/x')).toBe('abc.net.au')
    expect(registeredDomain('https://m.example.org/x')).toBe('example.org')
    expect(registeredDomain('https://WWW.Example.COM.:443/x')).toBe('example.com')
    expect(registeredDomain('https://user:pw@amp.example.org/x')).toBe('example.org')
    for (const none of ['http://localhost/x', 'not a url', '', null]) expect(registeredDomain(none)).toBeNull()
  })

  it('counts a wire story by its agency, and the agency’s own sites as one', () => {
    expect(sourcePublisher('https://wtop.com/a', 'Associated Press')).toBe('apnews.com')
    expect(sourcePublisher('https://wtop.com/a', ' the associated press ')).toBe('apnews.com')
    expect(sourcePublisher('https://www.ap.org/a', null)).toBe('apnews.com')
    expect(sourcePublisher('https://www.reuters.com/world/us/a', null)).toBe('reuters.com')
    expect(sourcePublisher('https://local.example/a', 'Reuters')).toBe('reuters.com')
    // An editor's claim attribution that names no agency leaves the outlet as it is.
    expect(sourcePublisher('https://local.example/a', 'CAIR-Chicago, citing court records')).toBe('local.example')
  })

  it('counts news outlets only, each once, and makes a record V2 from two', () => {
    const wtopAp = { url: 'https://wtop.com/a', source_type: 'news', claim_attribution: 'Associated Press' }
    const ap = { url: 'https://apnews.com/article/b', source_type: 'news' }
    const post = { url: 'https://www.washingtonpost.com/c', source_type: 'news' }
    const cair = { url: 'https://www.cair.com/press/d', source_type: 'advocacy_org' }
    const bsky = { url: 'https://bsky.app/profile/did:plc:x/post/1', sourceType: 'social_media' }
    expect(independentOutlets([wtopAp, ap])).toBe(1)
    expect(levelFromNews([wtopAp, ap, cair, bsky])).toBe('V1')
    expect(independentOutlets([wtopAp, ap, post, cair])).toBe(2)
    expect(levelFromNews([wtopAp, post])).toBe('V2')
    // The same outlet twice is still one.
    expect(levelFromNews([post, { ...post, url: 'https://www.washingtonpost.com/later' }])).toBe('V1')
  })

  it('recognizes a wire story another outlet carries, by its dateline, credit or byline', () => {
    expect(wireServiceOf({ url: 'https://wtop.com/a', text: 'FALLS CHURCH, Va. (AP) — A mosque was vandalized overnight.' })).toBe('Associated Press')
    expect(wireServiceOf({ url: 'https://local.example/a', text: 'A long story.\n\nCopyright 2026 The Associated Press. All rights reserved.' })).toBe('Associated Press')
    expect(wireServiceOf({ url: 'https://local.example/a', text: 'WASHINGTON (Reuters) - Police said a fire was set.' })).toBe('Reuters')
    expect(wireServiceOf({ url: 'https://local.example/a', text: 'Police said.', author: 'By The Associated Press' })).toBe('Associated Press')
    // On the agency's own site its domain already says so; and an ordinary story is no wire story.
    expect(wireServiceOf({ url: 'https://apnews.com/article/a', text: 'WASHINGTON (AP) — Police said.' })).toBeNull()
    expect(wireServiceOf({ url: 'https://local.example/a', text: 'Police in the town said the mosque was spray-painted. AP reporters were not there.' })).toBeNull()
  })

  it('finds a wire story in CBS News’s credit line and in an agency writer’s byline, as the agency’s', () => {
    // CBS News puts its credit under the date: "/ AP", or "/ CBS/AP" for a story written with the agency's.
    expect(wireServiceOf({ url: 'https://www.cbsnews.com/news/a/', text: 'December 14, 2015 / 1:05 PM EST\n/ AP\n\nHAWTHORNE, Calif. -- Vandals spray-painted graffiti.' })).toBe('Associated Press')
    expect(wireServiceOf({ url: 'https://www.cbsnews.com/news/b/', text: 'August 28, 2010 / 5:25 PM EDT\n/ CBS/AP\n\nUpdated at 9:25 p.m. ET\n\nFederal officials are investigating.' })).toBe('Associated Press')
    expect(wireServiceOf({ url: 'https://www.cbsnews.com/news/c/', text: 'June 1, 2020 / 9:00 AM EDT\n/ CBS/Reuters\n\nPolice said.' })).toBe('Reuters')
    expect(wireServiceOf({ url: 'https://www.nbcnews.com/id/1', text: 'Federal investigators said the fire was arson.\n\nBy TRAVIS LOLLER, Associated Press Writer\n\nMore text.' })).toBe('Associated Press')
    // CBS's own story, or another news service's, is not an agency's.
    expect(wireServiceOf({ url: 'https://www.cbsnews.com/sacramento/news/d/', text: 'February 1, 2017 / 11:41 AM PST\n/ CBS Sacramento\n\nPolice said.' })).toBeNull()
    expect(wireServiceOf({ url: 'https://www.cbsnews.com/sanfrancisco/news/e/', text: 'April 12, 2024 / 6:30 AM PDT\n/ CBS/Bay City News Service\n\nA man was charged.' })).toBeNull()
  })

  it('takes a wire story research noted: in the outlet’s name, the byline or what its reading says', () => {
    expect(wireNamed({ url: 'https://vindyarchives.com/news/2005/a', outlet: 'The Vindicator (AP)' })).toBe('Associated Press')
    expect(wireNamed({ url: 'https://www.yahoo.com/news/a', outlet: 'Reuters (via Yahoo News)' })).toBe('Reuters')
    expect(wireNamed({ url: 'https://www.yahoo.com/news/b', outlet: 'Yahoo News (Reuters)' })).toBe('Reuters')
    expect(wireNamed({ url: 'https://www.capradio.org/a', outlet: 'CapRadio', author: 'Associated Press' })).toBe('Associated Press')
    expect(wireNamed({ url: 'https://www.cbsnews.com/news/a/', outlet: 'CBS News', reason: 'CBS News (AP) reports that a fire at the mosque was ruled arson.' })).toBe('Associated Press')
    // On the agency's own site, and when nothing says so: none.
    expect(wireNamed({ url: 'https://apnews.com/article/a', outlet: 'Associated Press' })).toBeNull()
    expect(wireNamed({ url: 'https://www.nbcnews.com/a', outlet: 'NBC News', author: 'Phil Helsel', reason: 'NBC News reports the plea.' })).toBeNull()
    expect(wireNamed({ url: 'https://www.nbcbayarea.com/a', outlet: 'NBC Bay Area (Bay City News)' })).toBeNull()
  })
})

const reading = (over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'new_incident',
    confidence: 'high',
    reason: 'A mosque was vandalized with a slur.',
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
    summary: 'Imam Jane Doe found the mosque spray-painted.',
    person_names: ['Imam Jane Doe', 'Chief John Roe'],
    public_title: 'Mosque in Testville, Michigan, spray-painted with an anti-Muslim slur',
    public_summary: ['A mosque in Testville was spray-painted overnight with an anti-Muslim slur, police said.', 'Police said they are investigating.'],
  }),
  possible_duplicates: ['US-2026-0001'],
  ...over,
})

describe('closing readings without an editor', () => {
  it('closes what is not relevant at any confidence, roundups, and incidents outside the US', () => {
    for (const confidence of ['high', 'medium', 'low'] as const) expect(autoCloseReason(reading({ relevance: 'not_relevant', confidence }))).toBe('not_relevant')
    expect(autoCloseReason(reading({ roundup: true }))).toBe('roundup')
    expect(autoCloseReason(reading({ outside_us: true, state_code: null }))).toBe('outside_us')
    // A US article that names no state, and one the model wrongly flags while naming a state, stay open.
    expect(autoCloseReason(reading({ outside_us: false, state_code: null }))).toBeNull()
    expect(autoCloseReason(reading({ outside_us: true, state_code: 'MI' }))).toBeNull()
    expect(autoCloseReason(reading())).toBeNull()
    expect(autoCloseReason(reading({ relevance: 'case_update' }))).toBeNull()
  })

  it('reads older readings, without the new questions, by their reason when cleaning up', () => {
    const old = reading({ relevance: 'new_incident', state_code: null, outside_us: undefined, reason: 'An attack in Serbia, outside the United States.' })
    expect(autoCloseReason(old)).toBeNull()
    expect(autoCloseReason(old, { legacy: true })).toBe('outside_us')
    expect(autoCloseReason({ ...old, reason: 'Outside the U.S.; not covered.' }, { legacy: true })).toBe('outside_us')
    expect(autoCloseReason({ ...old, reason: 'A US incident; the state is not named.' }, { legacy: true })).toBeNull()
    // A newer reading's own answer wins over its wording.
    expect(autoCloseReason({ ...old, outside_us: false }, { legacy: true })).toBeNull()
  })

  it('gives the closed lead the marker the inbox filters on, the reason and why', () => {
    expect(autoClosedTriageReason('not_relevant', 'No anti-Muslim element is stated.')).toBe(`${AUTO_CLOSED_REASON_PREFIX}No anti-Muslim element is stated.`)
    expect(autoClosedTriageReason('outside_us', 'Reports an attack in Serbia.')).toBe(`${AUTO_CLOSED_REASON_PREFIX}The incident took place outside the United States. Reports an attack in Serbia.`)
    expect(autoClosedTriageReason('roundup', '')).toMatch(/^Closed automatically by the news scan: A roundup of several stories/)
    const scan = '00000000-0000-4000-8000-000000000001'
    expect(isAutoClosedLead({ status: 'out_of_scope', triagedBy: scan, triageReason: `${AUTO_CLOSED_REASON_PREFIX}x` }, scan)).toBe(true)
    expect(isAutoClosedLead({ status: 'out_of_scope', triagedBy: 'someone-else', triageReason: `${AUTO_CLOSED_REASON_PREFIX}x` }, scan)).toBe(false)
    expect(isAutoClosedLead({ status: 'out_of_scope', triagedBy: scan, triageReason: 'Outside the criteria.' }, scan)).toBe(false)
    expect(isAutoClosedLead({ status: 'duplicate', triagedBy: scan, triageReason: `${AUTO_CLOSED_REASON_PREFIX}Reports US-2026-0001, already on the site.` }, scan)).toBe(true)
    expect(isAutoClosedLead({ status: 'new', triagedBy: null, triageReason: null }, scan)).toBe(false)
  })
})

/** Every property with a union type (a nullable field is one) and every optional one, across the schema and its definitions. */
function complexity(schema: Record<string, unknown>) {
  type J = Record<string, unknown>
  const defs = (schema.$defs as J) ?? {}
  const out = { unions: [] as string[], optional: [] as string[] }
  const walk = (s: J, path: string) => {
    if (s.$ref) return walk(defs[String(s.$ref).split('/').pop()!] as J, path)
    if (s.type === 'object' && s.properties) {
      const required = new Set((s.required as string[]) ?? [])
      for (const [k, v] of Object.entries(s.properties as J)) {
        const p = v as J
        if (!required.has(k)) out.optional.push(`${path}.${k}`)
        if (p.anyOf || Array.isArray(p.type)) out.unions.push(`${path}.${k}`)
        walk(p, `${path}.${k}`)
      }
    }
    if (s.type === 'array' && s.items) walk(s.items as J, `${path}[]`)
    for (const alt of (s.anyOf as J[]) ?? []) walk(alt, path)
  }
  walk(schema, '')
  return out
}

describe('the complete reading', () => {
  it('asks for every field of a record an article can state, within the structured-output limits of Claude 5.5 models', () => {
    const props = Object.keys(NewsAssessmentSchema.shape)
    for (const field of ['incident_end_date', 'county', 'target_attributes', 'deaths', 'injuries', 'property_damage', 'perpetrator_type', 'perpetrator_count', 'charged_names', 'agencies_involved', 'official_finding', 'legal_steps', 'statements', 'outside_us', 'roundup'])
      expect(props, field).toContain(field)
    // At most 16 properties with a union type and 24 optional ones per request (structured outputs, schema complexity limits).
    const reading = complexity((zodOutputFormat(NewsAssessmentSchema) as unknown as { schema: Record<string, unknown> }).schema)
    expect(reading.unions.length).toBeLessThanOrEqual(16)
    expect(reading.optional).toEqual([])
    const match = complexity((zodOutputFormat(SameIncidentSchema) as unknown as { schema: Record<string, unknown> }).schema)
    expect(match).toEqual({ unions: [], optional: [] })
  })

  it('tells the model what is closed without an editor, and to fill in every field', () => {
    expect(SYSTEM_PROMPT).toContain('closed without an editor reading it, whatever the confidence')
    expect(SYSTEM_PROMPT).toContain('outside_us is true only when')
    expect(SYSTEM_PROMPT).toContain('roundup is true for')
    expect(SYSTEM_PROMPT).toContain('charged_names lists only people the article says were charged or convicted')
    expect(SYSTEM_PROMPT).toContain('Official finding codes')
    expect(SYSTEM_PROMPT).not.toContain('editors read every low-confidence article')
    // Still the same for every article, so it is cached.
    expect(SYSTEM_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/)
  })
})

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
const usage = { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const ASSESSED = reading()
const input = { headline: 'Mosque vandalized', outlet: 'Testville Daily', url: 'https://x.example/a', publishedAt: null, text: 'Police said…', today: '2026-10-27' }

describe('comparing an article with records already here', () => {
  it('sends the records with numbered sentences, under a fixed prompt, and returns the answer', async () => {
    const answer = { same_incident_as: 'US-2026-0001', confidence: 'high', reason: 'Same mosque and night.', supported_sentences: [1], new_information: false }
    const client = fakeClient(() => ({ stop_reason: 'end_turn', parsed_output: answer, model: 'claude-opus-5-5', usage }))
    const records = [{ id: 'US-2026-0001', title: 'Mosque in Testville vandalized', sentences: ['A mosque was spray-painted.', 'Police are investigating.'], date: '2026-10-25', datePrecision: 'day', place: 'Testville, Michigan', types: ['Vandalism'], target: 'Mosque' }]
    const res = await compareWithRecords(client, 'claude-opus-5-5', { article: input, reading: 'new_incident, high confidence', records })
    expect(res).toEqual({ ok: true, match: answer, usage })
    const p = client.calls[0]!
    expect((p.system as { text: string }[])[0]!.text).toBe(MATCH_PROMPT)
    expect((p.output_config as { effort: string }).effort).toBe('low')
    const msg = (p.messages as { content: string }[])[0]!.content
    expect(msg).toContain('<record id="US-2026-0001">')
    expect(msg).toContain('1. A mosque was spray-painted.\n2. Police are investigating.')
    expect(matchMessage({ article: input, reading: 'r', records })).toContain('Headline: Mosque vandalized')
    expect(MATCH_PROMPT).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(MATCH_PROMPT).toContain('Answer "none" unless')
  })

  const TOO_LARGE = 'The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools.'
  const refuseCompiled = (answer: (params: Record<string, unknown>) => string) =>
    fakeClient((params) => {
      if ((params.output_config as { format?: unknown }).format) throw APIError.generate(400, { type: 'error', error: { type: 'invalid_request_error', message: TOO_LARGE } }, undefined, new Headers())
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: answer(params) }], parsed_output: null, model: 'claude-opus-5-5', usage }
    })

  it('asks for plain JSON, checked here, if the API will not compile a schema, and keeps to it', async () => {
    const client = refuseCompiled(() => 'Here it is:\n```json\n' + JSON.stringify(ASSESSED) + '\n```')
    const res = await assessArticle(client, 'claude-opus-5-5', input)
    // The whole reading, nothing left out for editors (what the model answers: the stored extras are not asked of it).
    expect(res).toEqual({ ok: true, assessment: NewsAssessmentSchema.parse(ASSESSED), model: 'claude-opus-5-5', usage })
    expect(client.calls).toHaveLength(2)
    const plain = client.calls[1]!
    expect((plain.output_config as Record<string, unknown>).format).toBeUndefined()
    expect((plain.output_config as { effort: string }).effort).toBe('low')
    const system = plain.system as { text: string; cache_control?: unknown }[]
    expect(system).toHaveLength(2)
    expect(system[0]!.text).toBe(SYSTEM_PROMPT)
    // The stated schema is the same for every article, so it is cached with the prompt.
    expect(system[1]!.text).toBe(plainJsonInstruction(NewsAssessmentSchema))
    expect(system[1]!.text).toContain('"public_summary"')
    expect(system[1]!.cache_control).toEqual({ type: 'ephemeral' })
    // From then on, straight to plain JSON for that schema.
    await assessArticle(client, 'claude-opus-5-5', input)
    expect(client.calls).toHaveLength(3)
    expect((client.calls[2]!.output_config as Record<string, unknown>).format).toBeUndefined()
    // Another schema is tried compiled first, and falls back the same way.
    const answer = { same_incident_as: 'none', confidence: 'low', reason: 'Different city.', supported_sentences: [], new_information: false }
    const other = refuseCompiled(() => JSON.stringify(answer))
    const records = [{ id: 'US-2026-0001', title: 'Mosque in Testville vandalized', sentences: ['A mosque was spray-painted.'], date: '2026-10-25', datePrecision: 'day', place: 'Testville, Michigan', types: ['Vandalism'], target: 'Mosque' }]
    expect(await compareWithRecords(other, 'claude-opus-5-5', { article: input, reading: 'r', records })).toEqual({ ok: true, match: answer, usage })
    expect(other.calls).toHaveLength(2)
  })

  it('sends a plain answer that does not fit back once with what is wrong, then gives up for this pass', async () => {
    let n = 0
    const fixes = refuseCompiled(() => (++n === 1 ? JSON.stringify({ ...ASSESSED, relevance: 'maybe', reason: undefined }) : JSON.stringify(ASSESSED)))
    const fixed = await assessArticle(fixes, 'claude-opus-5-5', input)
    expect(fixed).toMatchObject({ ok: true, assessment: NewsAssessmentSchema.parse(ASSESSED) })
    // Both answers count toward the cost.
    expect((fixed as { usage: { input_tokens: number } }).usage.input_tokens).toBe(usage.input_tokens * 2)
    const resent = fixes.calls[2]!.messages as { role: string; content: string }[]
    expect(resent.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(resent[2]!.content).toMatch(/relevance/)
    expect(resent[2]!.content).toMatch(/reason/)
    const never = refuseCompiled(() => 'I cannot answer in JSON.')
    const res = await assessArticle(never, 'claude-opus-5-5', input)
    expect(res).toMatchObject({ ok: false, retry: true, error: 'The answer did not fit the schema: The answer held no JSON object.' })
    expect(never.calls).toHaveLength(3)
    expect(jsonFromAnswer('no object here')).toBeNull()
    expect(jsonFromAnswer('{"a": 1} trailing')).toEqual({ a: 1 })
  })

  it('stops the pass on a request format the API refuses, as on a refused key', async () => {
    const refusing = fakeClient(() => {
      throw APIError.generate(400, { type: 'error', error: { type: 'invalid_request_error', message: 'Schema is too complex for compilation.' } }, undefined, new Headers())
    })
    expect(await assessArticle(refusing, 'claude-opus-5-5', input)).toMatchObject({ ok: false, setup: true, error: 'invalid_request_error: Schema is too complex for compilation.' })
    // Any other bad request concerns the article.
    const bad = fakeClient(() => {
      throw APIError.generate(400, { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long' } }, undefined, new Headers())
    })
    const res = await assessArticle(bad, 'claude-opus-5-5', input)
    expect(res).toMatchObject({ ok: false, retry: false })
    expect((res as { setup?: true }).setup).toBeUndefined()
  })
})

describe('adding a further report to a record from news reports', () => {
  const article = { url: 'https://wtop.com/news/2026/10/mosque', headline: 'Mosque spray-painted overnight', outlet: 'WTOP News', title: 'Mosque spray-painted overnight', leadSource: 'news_monitor' as const, fullText: true }
  const gate = (over: Partial<AttachInput> = {}, art: Partial<AttachInput['article']> = {}) =>
    attachGate({ assessment: reading(), model: 'claude-opus-5-5', article: { ...article, ...art }, match: { confidence: 'high', sameRecord: true }, sourceCount: 1, ...over })

  it('adds a news article read in full that clearly reports the record and names no one', () => {
    expect(gate()).toEqual({ ok: true, reasons: [] })
    // A Bluesky statement, read from its own text.
    expect(gate({}, { url: 'https://bsky.app/profile/did:plc:abc/post/3k', outlet: 'CAIR National', title: 'Post on Bluesky', leadSource: 'org_feed' })).toEqual({ ok: true, reasons: [] })
  })

  it.each([
    ['a medium-confidence match', { match: { confidence: 'medium', sameRecord: true } }, {}, 'the match is medium confidence'],
    ['no match', { match: { confidence: 'high', sameRecord: false } }, {}, 'not matched'],
    ['a case update, for an editor to add', { assessment: reading({ relevance: 'case_update' }) }, {}, 'new development in the case'],
    ['only the snippet', {}, { fullText: false }, 'only the feed snippet'],
    ['a Google News link', {}, { url: 'https://news.google.com/rss/articles/abc' }, 'no article address'],
    ['a name in the headline', {}, { headline: 'John Roe charged after mosque vandalized', title: 'John Roe charged after mosque vandalized' }, 'names a person'],
    ['a name in the outlet', {}, { outlet: 'Jane Doe Blog' }, 'names a person'],
    ['a name in the address', {}, { url: 'https://wtop.com/news/john-roe-mosque' }, 'address names a person'],
    ['someone named by title', {}, { title: 'Mayor Smith condemns mosque vandalism' }, 'by title'],
    ['a reading without its names list', { assessment: reading({ person_names: undefined }) }, {}, 'no list of the people'],
    ['a record with its sources full', { sourceCount: MAX_AUTO_SOURCES }, {}, `${MAX_AUTO_SOURCES} sources already`],
  ])('leaves an update lead instead: %s', (_name, over, art, reason) => {
    const res = gate(over as Partial<AttachInput>, art)
    expect(res.ok).toBe(false)
    expect(res.reasons.join(' | ')).toContain(reason)
  })

  it('makes a complete source: the outlet and date the page gives, the article’s own title, its kind and its agency', () => {
    const base = { url: 'https://wtop.com/news/2026/10/mosque', headline: 'Mosque spray-painted overnight | WTOP News', outlet: 'WTOP News', publishedAt: new Date('2026-10-26T14:00:00Z'), wire: 'Associated Press', leadSource: 'news_monitor' as const, today: '2026-10-27' }
    expect(newSource({ ...base, id: '00000000-0000-4000-8000-000000000009' })).toEqual({
      id: '00000000-0000-4000-8000-000000000009',
      url: base.url,
      outlet: 'WTOP News',
      title: 'Mosque spray-painted overnight',
      author: null,
      publishedDate: '2026-10-26',
      accessedDate: '2026-10-27',
      sourceType: 'news',
      claimAttribution: 'Associated Press',
    })
    expect(newSource({ ...base, outlet: null, wire: null }).outlet).toBe('wtop.com')
    expect(newSource({ ...base, leadSource: 'org_feed', url: 'https://www.cair.com/press/x' }).sourceType).toBe('advocacy_org')
    expect(newSource({ ...base, leadSource: 'org_feed', url: 'https://bsky.app/profile/did:plc:abc/post/3k' }).sourceType).toBe('social_media')
    expect(sourceTitle('Mosque fire – The Daily', 'The Daily')).toBe('Mosque fire')
    expect(sourceTitle('Mosque fire - The Daily', 'The Daily')).toBe('Mosque fire')
  })

  it('cites the new source on the sentences it also reports, leaving the words and spacing as they are', () => {
    const summary = 'A mosque was spray-painted overnight, police said.[1] Police said they are investigating.[1]'
    expect(citeSentences(summary, [1], 2, 2)).toBe('A mosque was spray-painted overnight, police said.[1][2] Police said they are investigating.[1]')
    expect(citeSentences(summary, [1, 2], 2, 2)).toBe('A mosque was spray-painted overnight, police said.[1][2] Police said they are investigating.[1][2]')
    expect(lintSummary(citeSentences(summary, [1, 2], 2, 2)!, 2)).toEqual([])
    // Numbers that are not sentences are ignored; nothing to cite leaves it unchanged.
    expect(citeSentences(summary, [0, 3, 1.5], 2, 2)).toBe(summary)
    // A marker beyond the sources would not pass the summary check.
    expect(citeSentences(summary, [1], 3, 2)).toBeNull()
  })

  it('says in the change log what was added, and when the record is now independently reported', () => {
    expect(autoUpdatedChangeNote({ sourceType: 'news', nowV2: false })).toBe('Updated automatically: A further news report was added as a source. Not yet reviewed by an editor.')
    expect(autoUpdatedChangeNote({ sourceType: 'news', nowV2: true })).toContain('the record is now independently reported (V2)')
    expect(autoUpdatedChangeNote({ sourceType: 'social_media', nowV2: false })).toContain('A public statement on social media')
  })
})

describe('article pages', () => {
  it('reads the outlet, headline, date and byline from meta tags in either attribute order, and from JSON-LD', () => {
    const html = `<html><head>
      <meta content="WTOP News" property="og:site_name">
      <meta property='og:title' content='Mosque&#39;s door spray-painted'>
      <meta name="author" content="By The Associated Press">
      <meta property="article:published_time" content="2026-10-26T14:00:00-04:00">
      </head><body></body></html>`
    expect(articleMeta(html)).toEqual({ siteName: 'WTOP News', title: "Mosque's door spray-painted", publishedAt: '2026-10-26T18:00:00.000Z', publishedDate: '2026-10-26', author: 'By The Associated Press' })
    // The day as the publisher wrote it, not that moment's day in UTC.
    expect(articleMeta('<meta property="article:published_time" content="2026-03-03T21:00:00-05:00">')).toMatchObject({ publishedAt: '2026-03-04T02:00:00.000Z', publishedDate: '2026-03-03' })
    const ld = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"x"},{"@type":"NewsArticle","headline":"Fire at Islamic center","datePublished":"2026-12-01T09:00:00Z","author":[{"@type":"Person","name":"A. Reporter"}],"publisher":{"@type":"Organization","name":"The Daily"}}]}</script>`
    expect(articleMeta(ld)).toEqual({ siteName: 'The Daily', title: 'Fire at Islamic center', publishedAt: '2026-12-01T09:00:00.000Z', publishedDate: '2026-12-01', author: 'A. Reporter' })
    expect(articleMeta('<html></html>')).toEqual({ siteName: null, title: null, publishedAt: null, publishedDate: null, author: null })
  })

  it('gives the page’s details and its agency with the text, and never asks Bluesky for a post', async () => {
    const asked: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      asked.push(String(input))
      return new Response(
        `<html><head><meta property="og:site_name" content="WTOP News"></head><body><article><p>FALLS CHURCH, Va. (AP) — A mosque was spray-painted overnight with an anti-Muslim slur, police said on Monday morning.</p><p>Members of the congregation found the graffiti before prayers and called the police, who are reviewing camera footage.</p></article></body></html>`,
      )
    }) as typeof fetch
    const read = await readArticleText(fetchImpl, { url: 'https://wtop.com/a', snippet: null })
    expect(read).toMatchObject({ fromPage: true, wire: 'Associated Press', meta: { siteName: 'WTOP News' } })
    const post = await readArticleText(fetchImpl, { url: 'https://bsky.app/profile/did:plc:abc/post/3k', snippet: 'CAIR condemns the attack on the mosque.' })
    expect(post).toEqual({ text: 'CAIR condemns the attack on the mosque.', fromPage: false })
    expect(asked).toEqual(['https://wtop.com/a'])
    expect(isBlueskyPostUrl('https://bsky.app/profile/x/post/1')).toBe(true)
    expect(isBlueskyPostUrl('https://bsky.app.example.org/x')).toBe(false)
    expect(keywordMatchFromScan).toBe(keywordMatch)
  })
})

const post = (over: Partial<BlueskyPost> = {}): BlueskyPost => ({
  uri: 'at://did:plc:cair/app.bsky.feed.post/3kabc',
  url: 'https://bsky.app/profile/did:plc:cair/post/3kabc',
  did: 'did:plc:cair',
  handle: 'cair.com',
  displayName: 'CAIR National',
  text: 'CAIR condemns the arson attack on the Islamic Center of Testville and calls for a hate crime investigation.',
  postedAt: '2026-10-26T15:00:00.000Z',
  link: null,
  repost: false,
  pinned: false,
  ...over,
})

describe('Bluesky', () => {
  it('follows only the accounts in NEWS_SCAN_BLUESKY_ACCOUNTS, none by default', () => {
    expect(blueskyAccounts(env({}))).toEqual([])
    expect(blueskyAccounts(env({ NEWS_SCAN_BLUESKY_ACCOUNTS: ' @CAIR.com, cairny.bsky.social  did:plc:abc123,not a handle,,cair.com ' }))).toEqual(['cair.com', 'cairny.bsky.social', 'did:plc:abc123'])
    expect(sources(env({})).some((s) => s.kind === 'bluesky')).toBe(false)
    expect(sources(env({ NEWS_SCAN_BLUESKY_ACCOUNTS: 'cair.com' })).filter((s) => s.kind === 'bluesky').map((s) => s.id)).toEqual(['bluesky:@cair.com'])
    expect(handleDomain('cair.com')).toBe('cair.com')
    expect(handleDomain('cairny.bsky.social')).toBeNull()
    expect(handleDomain('did:plc:abc')).toBeNull()
  })

  it('reads posts, their links (card or text) and reposts from an author feed, and skips what is malformed', () => {
    const body = {
      cursor: 'next-1',
      feed: [
        {
          post: {
            uri: 'at://did:plc:cair/app.bsky.feed.post/3kaaa',
            author: { did: 'did:plc:cair', handle: 'cair.com', displayName: 'CAIR National' },
            record: { $type: 'app.bsky.feed.post', text: 'Read our statement', createdAt: '2026-10-26T15:00:00Z' },
            embed: { $type: 'app.bsky.embed.external#view', external: { uri: 'https://www.cair.com/press/a', title: 'CAIR condemns arson', description: 'The release.' } },
          },
        },
        {
          post: {
            uri: 'at://did:plc:cair/app.bsky.feed.post/3kbbb',
            author: { did: 'did:plc:cair', handle: 'cair.com' },
            record: { text: 'See https://local.example/story', createdAt: '2026-10-26T14:00:00Z', facets: [{ index: { byteStart: 4, byteEnd: 30 }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: 'https://local.example/story' }] }] },
          },
          reason: { $type: 'app.bsky.feed.defs#reasonRepost', by: { did: 'did:plc:cair' } },
        },
        { post: { uri: 'not an at uri', author: {}, record: {} } },
        { nothing: true },
      ],
    }
    const { posts, cursor } = parseAuthorFeed(body)
    expect(cursor).toBe('next-1')
    expect(posts).toEqual([
      expect.objectContaining({ url: 'https://bsky.app/profile/did:plc:cair/post/3kaaa', handle: 'cair.com', displayName: 'CAIR National', postedAt: '2026-10-26T15:00:00.000Z', repost: false, link: { uri: 'https://www.cair.com/press/a', title: 'CAIR condemns arson', description: 'The release.' } }),
      expect.objectContaining({ repost: true, displayName: null, link: { uri: 'https://local.example/story', title: null, description: null } }),
    ])
    expect(parseAuthorFeed(null)).toEqual({ posts: [], cursor: null })
  })

  it('makes a linked article a candidate, a release when it is an advocacy site, and a post with no link a statement', () => {
    const news = postToItem(post({ text: 'Arson attack on a mosque in Testville: our statement.', link: { uri: 'https://local.example/arson', title: 'Mosque arson investigated as hate crime', description: 'Police said.' } }))
    expect(news).toMatchObject({ url: 'https://local.example/arson', headline: 'Mosque arson investigated as hate crime', feed: 'bluesky-link', leadSource: 'news_monitor', matchedTerms: ['bluesky:@cair.com'] })
    const release = postToItem(post({ link: { uri: 'https://www.cair.com/press/arson', title: 'CAIR condemns arson at mosque', description: null } }))
    expect(release).toMatchObject({ leadSource: 'org_feed', feed: 'bluesky-link' })
    // The account's own site counts as its release too.
    expect(postToItem(post({ handle: 'cairny.org', link: { uri: 'https://cairny.org/x', title: 'Mosque attack statement', description: null } }), { accountDomains: ['cairny.org'] })).toMatchObject({ leadSource: 'org_feed' })
    const statement = postToItem(post())
    expect(statement).toMatchObject({ url: 'https://bsky.app/profile/did:plc:cair/post/3kabc', outlet: 'CAIR National', feed: 'bluesky', leadSource: 'org_feed', snippet: post().text })
    expect(statement!.headline).toMatch(/^CAIR National on Bluesky: “CAIR condemns the arson attack/)
    // Only posts the keyword rule matches; a repost gives only its link; a link back to Bluesky is not an article.
    expect(postToItem(post({ text: 'Join us for our annual banquet this Saturday.' }))).toBeNull()
    expect(postToItem(post({ repost: true }))).toBeNull()
    expect(postToItem(post({ link: { uri: 'https://bsky.app/profile/x/post/2', title: 'Mosque attack', description: null } }))).toMatchObject({ feed: 'bluesky' })
  })

  it('asks the public AppView without signing in, and pages back only as far as needed', async () => {
    const asked: string[] = []
    const page = (cursor: string | null, items: { rkey: string; at: string; reason?: string }[]) => ({
      ...(cursor ? { cursor } : {}),
      feed: items.map((i) => ({
        post: { uri: `at://did:plc:cair/app.bsky.feed.post/${i.rkey}`, author: { did: 'did:plc:cair', handle: 'cair.com' }, record: { text: `Mosque attack ${i.rkey}`, createdAt: i.at } },
        ...(i.reason ? { reason: { $type: i.reason } } : {}),
      })),
    })
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      asked.push(url.toString())
      expect(new Headers(init?.headers).get('authorization')).toBeNull()
      const cursor = url.searchParams.get('cursor')
      if (!cursor)
        return Response.json(
          page('c1', [
            { rkey: 'pin', at: '2025-01-01T00:00:00Z', reason: 'app.bsky.feed.defs#reasonPin' },
            { rkey: 'new', at: '2026-10-26T12:00:00Z' },
          ]),
        )
      if (cursor === 'c1') return Response.json(page('c2', [{ rkey: 'mid', at: '2026-10-20T12:00:00Z' }, { rkey: 'old', at: '2026-09-01T00:00:00Z' }]))
      return Response.json(page(null, [{ rkey: 'never', at: '2026-08-01T00:00:00Z' }]))
    }) as typeof fetch
    const res = await fetchBlueskyPosts(fetchImpl, 'cair.com', { since: new Date('2026-10-01T00:00:00Z'), until: new Date('2026-10-26T00:00:00Z'), maxPages: 10, userAgent: 'test' })
    // Within the window only; the old pin does not stop the paging, the first old post does, and then it is done.
    expect(res.posts.map((p) => p.url.split('/').pop())).toEqual(['mid'])
    expect(res).toMatchObject({ cursor: null, capped: false })
    expect(asked).toHaveLength(2)
    const first = new URL(asked[0]!)
    expect(`${first.origin}${first.pathname}`).toBe(`${BLUESKY_APPVIEW}/xrpc/app.bsky.feed.getAuthorFeed`)
    expect(Object.fromEntries(first.searchParams)).toEqual({ actor: 'cair.com', limit: '100', filter: 'posts_no_replies' })
    expect(new URL(asked[1]!).searchParams.get('cursor')).toBe('c1')
    const refused = (async () => new Response('Too many', { status: 429 })) as typeof fetch
    await expect(fetchBlueskyPosts(refused, 'cair.com', { since: new Date(0), userAgent: 'test' })).rejects.toThrow('HTTP 429')
    // Out of time after a page: where it stopped, to carry on from; and from there, the next page.
    asked.length = 0
    const short = await fetchBlueskyPosts(fetchImpl, 'cair.com', { since: new Date('2026-10-01T00:00:00Z'), maxPages: 10, userAgent: 'test', timeLeft: () => 1_000 })
    expect(short).toMatchObject({ cursor: 'c1', capped: false })
    const resumed = await fetchBlueskyPosts(fetchImpl, 'cair.com', { since: new Date('2026-10-01T00:00:00Z'), maxPages: 10, userAgent: 'test', cursor: short.cursor })
    expect(resumed.posts.map((p) => p.url.split('/').pop())).toEqual(['mid'])
    expect(new URL(asked[1]!).searchParams.get('cursor')).toBe('c1')
    // At its page limit: where it stopped, marked as capped.
    expect(await fetchBlueskyPosts(fetchImpl, 'cair.com', { since: new Date('2026-01-01T00:00:00Z'), maxPages: 1, userAgent: 'test' })).toMatchObject({ cursor: 'c1', capped: true })
  })

  it('collects the followed accounts with the morning sources, reporting a failing one by name', async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url.startsWith(BLUESKY_APPVIEW)) {
        const actor = new URL(url).searchParams.get('actor')
        if (actor === 'gone.example') return new Response('nope', { status: 400 })
        return Response.json({ feed: [{ post: { uri: 'at://did:plc:cair/app.bsky.feed.post/3k1', author: { did: 'did:plc:cair', handle: 'cair.com', displayName: 'CAIR' }, record: { text: 'CAIR condemns the attack on a mosque in Testville.', createdAt: new Date().toISOString() } } }] })
      }
      if (url.includes('api.gdeltproject.org')) return Response.json({ articles: [] })
      return new Response('<rss><channel></channel></rss>')
    }) as typeof fetch
    const res = await fetchFeeds(fetchImpl, env({ NEWS_SCAN_BLUESKY_ACCOUNTS: 'cair.com,gone.example' }), { gdelt: { waits: [0, 0, 0], gapMs: 0 } })
    expect(res.errors).toEqual([{ feed: 'bluesky:@gone.example', error: 'HTTP 400' }])
    expect(res.items.filter((i) => i.feed === 'bluesky')).toEqual([expect.objectContaining({ url: 'https://bsky.app/profile/did:plc:cair/post/3k1', outlet: 'CAIR', leadSource: 'org_feed' })])
  })
})

describe('searching a past window (the backfill)', () => {
  const window = { start: new Date('2026-10-01T00:00:00Z'), end: new Date('2026-10-02T00:00:00Z') }

  it('asks GDELT with explicit start and end times and its most records, and Google News for that day', () => {
    const list = windowSources()
    expect(list.every((s) => s.kind === 'gdelt' || s.kind === 'google')).toBe(true)
    expect(list.filter((s) => s.kind === 'gdelt').map((s) => s.id)).toEqual(['gdelt', 'gdelt-reuters-ap'])
    const gdelt = new URL(sourceUrl(list.find((s) => s.id === 'gdelt')!, window))
    expect(Object.fromEntries(gdelt.searchParams)).toMatchObject({ startdatetime: '20261001000000', enddatetime: '20261002000000', maxrecords: String(GDELT_MAX_RECORDS), mode: 'artlist', format: 'json', sort: 'datedesc' })
    expect(gdelt.searchParams.has('timespan')).toBe(false)
    const google = new URL(sourceUrl(list.find((s) => s.id === 'google-1')!, window))
    expect(google.searchParams.get('q')).toBe(`"anti-Muslim" after:2026-10-01 before:2026-10-02`)
    expect(gdeltDateTime(new Date('2026-12-22T07:05:09.123Z'))).toBe('20261222070509')
  })

  it('collects only GDELT and Google News for a window, says when GDELT filled it, and can ask GDELT alone', async () => {
    const asked: string[] = []
    const full = Array.from({ length: GDELT_MAX_RECORDS }, (_, i) => ({ url: `https://local.example/${i}`, title: `Mosque story ${i}`, domain: 'local.example', seendate: '20261001T120000Z' }))
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      asked.push(url)
      if (url.includes('api.gdeltproject.org')) return Response.json({ articles: new URL(url).searchParams.get('query')!.includes('domainis:') ? [] : full })
      return new Response('<rss><channel></channel></rss>')
    }) as typeof fetch
    const res = await fetchFeeds(fetchImpl, env({ NEWS_SCAN_BING: 'on', NEWS_SCAN_BLUESKY_ACCOUNTS: 'cair.com', NEWS_SCAN_EXTRA_FEEDS: 'https://extra.example/feed' }), { window, gdelt: { waits: [0, 0, 0], gapMs: 0 } })
    expect(res.errors).toEqual([])
    expect(res.saturated).toEqual(['gdelt'])
    expect(res.items[0]).toMatchObject({ feed: 'backfill-gdelt', leadSource: 'news_monitor' })
    expect(asked.some((u) => /bing\.com|bsky\.app|cair\.com|extra\.example/.test(new URL(u).hostname))).toBe(false)
    asked.length = 0
    await fetchFeeds(fetchImpl, env({}), { window, gdelt: { waits: [0, 0, 0], gapMs: 0 }, gdeltOnly: true })
    expect(asked.every((u) => u.includes('api.gdeltproject.org'))).toBe(true)
  })

  it('reads its limits from the environment, spending nothing on a limit it cannot read', () => {
    expect(backfillSettings(env({}))).toEqual({ maxArticles: DEFAULT_BACKFILL_MAX_ARTICLES, maxPublish: DEFAULT_BACKFILL_MAX_PUBLISH })
    expect(DEFAULT_BACKFILL_MAX_ARTICLES).toBe(1500)
    expect(DEFAULT_BACKFILL_MAX_PUBLISH).toBe(200)
    expect(backfillSettings(env({ NEWS_BACKFILL_MAX_ARTICLES: '300', NEWS_BACKFILL_MAX_PUBLISH: '0' }))).toEqual({ maxArticles: 300, maxPublish: 0 })
    expect(backfillSettings(env({ NEWS_BACKFILL_MAX_ARTICLES: 'lots', NEWS_BACKFILL_MAX_PUBLISH: '-3' }))).toEqual({ maxArticles: 0, maxPublish: 0 })
  })
})
