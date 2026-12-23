/**
 * The web and Claude, stood in for, for a prepared update of a fictional
 * record (DECISIONS.md, item 100): used by tests/db/prepared-updates.test.ts
 * and the end-to-end fixture, tests/e2e/fixtures/prepared-update.ts. A Muslim
 * community in a fictional town, confronted on its land and then threatened,
 * first known from an advocacy group's press release. The searches find a
 * local paper's report of the sheriff's investigation, a video by the men who
 * confronted the community (part of the harassment), an unrelated story and a
 * page that cannot be read; the editor or the job gives a reprint of the
 * press release. Nothing here reaches the network.
 */
import { APIError } from '@anthropic-ai/sdk'
import { NewsAssessmentSchema } from '@/lib/news-assessment'
import type { IncidentDraftInput } from '@/lib/validation'
import { MATCH_PROMPT, SYSTEM_PROMPT, type ScanClient } from '@/server/jobs/news/assess'
import { CLASSIFY_PROMPT, QUERIES_PROMPT, UPDATE_PROMPT, type UpdatedRecord } from '@/server/jobs/news/update-calls'
import { NOT_STATED, messageText, type MessageContent } from './news'

export const PUBLIC_NOTE = 'Added the sheriff’s investigation and further reporting.'

export type World = ReturnType<typeof world>

const page = (site: string, title: string, published: string, paragraphs: readonly string[]) =>
  `<html><head><title>${title}</title><meta property="og:title" content="${title}"><meta property="og:site_name" content="${site}"><meta property="article:published_time" content="${published}T10:00:00Z"></head><body><article>${paragraphs.map((p) => `<p>${p}</p>`).join('')}</article></body></html>`

/**
 * One record's world: `host(kind)` makes each outlet's address (each its own
 * publisher, for the count of independent outlets), `prefix` starts each
 * outlet's name ("Demo " for the demonstration records).
 */
export function world(opts: { town: string; state: string; stateCode: string; sheriff: string; host: (kind: string) => string; prefix?: string }) {
  const { town, state, sheriff } = opts
  const outlet = (name: string) => `${opts.prefix ?? ''}${name}`
  const urls = {
    release: `${opts.host('advocacy')}/press/threats/`,
    herald: `${opts.host('herald')}/news/sheriff-investigating-threats`,
    reprint: `${opts.host('dailyworld')}/2026/12/22/group-calls-for-probe/`,
    video: `${opts.host('videos')}/watch/what-happened`,
    unrelated: `${opts.host('elsewhere')}/news/school-board`,
    gone: `${opts.host('gone')}/story`,
  }
  const outlets = { release: outlet('Advocacy Group'), herald: outlet('Prairie Herald'), reprint: outlet('Daily World') }
  const release = [
    `The ${outlets.release} joined residents of ${town}, ${state}, on Saturday, December 19, in calling for a thorough law enforcement investigation and protection for residents.`,
    `Members of the Muslim community in ${town} were confronted on their land on December 13 and later received death threats, the group said.`,
  ]
  const pages: Record<string, string> = {
    [urls.release]: page(outlets.release, 'Group calls for probe', '2026-12-21', release),
    [urls.herald]: page(outlets.herald, 'Sheriff investigating threats', '2026-12-18', [
      `The ${sheriff} said on December 18 that it is investigating threats made against members of a Muslim community in ${town} after a confrontation on December 13.`,
      'No arrests have been made, the sheriff’s office said, and it asked anyone with information to come forward.',
    ]),
    [urls.reprint]: page(outlets.reprint, 'Group calls for probe', '2026-12-22', release),
    [urls.video]: page('Videos', 'What happened', '2026-12-15', [
      'A video posted by the men who confronted the residents, repeating their claims about the community and the land.',
      'Their claims about the residents, which no authority has supported, are repeated here at length for the video’s viewers.',
    ]),
    [urls.unrelated]: page('Elsewhere News', 'School board meets', '2026-12-20', [
      'The school board in another town met on Tuesday to discuss the budget for next year and the new bus routes.',
      'Members voted to approve the budget after a long discussion of the transportation costs for the district.',
    ]),
  }
  const domain = (url: string) => new URL(url).hostname
  const found = [
    { url: urls.herald, title: `Sheriff investigating threats in ${town}`, domain: domain(urls.herald), seendate: '20261218T120000Z' },
    { url: urls.video, title: `What really happened in ${town}`, domain: domain(urls.video), seendate: '20261215T120000Z' },
    { url: urls.unrelated, title: 'School board meets on the budget', domain: domain(urls.unrelated), seendate: '20261220T120000Z' },
    { url: urls.gone, title: `${town} story`, domain: domain(urls.gone), seendate: '20261220T120000Z' },
  ]
  const asked: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input)
    asked.push(url)
    if (url.includes('news.google.com')) return new Response('<rss><channel></channel></rss>', { headers: { 'content-type': 'application/rss+xml' } })
    if (url.includes('api.gdeltproject.org')) return Response.json({ articles: found })
    const html = pages[url] ?? pages[`${url}/`] ?? pages[url.replace(/\/$/, '')]
    if (html) return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    return new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } })
  }) as typeof fetch
  return { ...opts, urls, outlets, fetchImpl, asked }
}

/** The record as it stands before the update: the press release its only source. */
export function recordFields(w: World, sourceId: string): Partial<IncidentDraftInput> {
  return {
    title: `Muslim community in ${w.town}, ${w.state}, confronted and threatened`,
    summary: `Members of a Muslim community in ${w.town}, ${w.state}, were confronted on their land and later received death threats, according to an advocacy group.[1] The group called for a law enforcement investigation.[1]`,
    dateStart: '2026-12-13',
    city: w.town,
    locationPrecision: 'city',
    incidentTypes: ['THRT', 'HARS'],
    targetType: 'multiple_individuals',
    severity: 3,
    biasIndicators: ['target_selection'],
    verificationLevel: 'V1',
    legalStatus: 'unknown',
    legalEvents: [],
    sources: [
      {
        id: sourceId,
        url: w.urls.release,
        outlet: w.outlets.release,
        title: 'Group calls for probe of threats against a Muslim community',
        author: null,
        publishedDate: '2026-12-21',
        accessedDate: '2026-12-21',
        sourceType: 'advocacy_org',
        claimAttribution: null,
      },
    ],
  }
}

/** The source numbers the writer was given, by address. */
export function sourceNumbers(message: string): Map<string, number> {
  return new Map([...message.matchAll(/<source n="(\d+)"[^>]*>\nOutlet: [^\n]*\nTitle: [^\n]*\nAddress: (\S+)/g)].map(([, n, url]) => [url!, Number(n)]))
}

/** A rewrite that passes every check: what the sources say, cited, naming no one. */
export function rewrite(w: World, message: string, over: Partial<UpdatedRecord> = {}): UpdatedRecord {
  const n = sourceNumbers(message)
  const herald = n.get(w.urls.herald)!
  const reprint = n.get(w.urls.reprint)!
  // The title as the record has it: nothing in the sources changes it.
  const title = /<record>[\s\S]*?\nTitle: ([^\n]*)/.exec(message)?.[1] ?? `Muslim community in ${w.town}, ${w.state}, confronted and threatened`
  return {
    title,
    summary: [
      { text: `Members of a Muslim community in ${w.town}, ${w.state}, were confronted on their land on December 13 and later received death threats, according to an advocacy group.`, sources: [1, reprint] },
      { text: 'The sheriff’s office said it is investigating the threats, and no arrests have been made.', sources: [herald] },
      { text: 'The group called for a law enforcement investigation and protection for residents.', sources: [1, reprint] },
    ],
    date_start: '2026-12-13',
    date_end: '',
    date_precision: 'day',
    city: w.town,
    state_code: w.stateCode,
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
    agencies: [w.sheriff],
    legal_steps: [{ event_type: 'under_investigation', date: '2026-12-18', description: 'The sheriff’s office said it is investigating the threats.', agency: w.sheriff, source: herald }],
    statements: [],
    tags: [],
    person_names: ['Jane Roe'],
    changes: [{ text: 'Adds that the sheriff’s office is investigating, as of December 18, with no arrests.', sources: [herald] }],
    editor_notes: ['No source names the county.'],
    public_note: PUBLIC_NOTE,
    ...over,
  }
}

/** The API's answer when it will not compile an output schema (as tests/unit/news-coverage.test.ts has it). */
const TOO_LARGE = 'The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools.'

/**
 * Claude as each step asks it: searches, a reading, the comparison, the
 * sorting, and the rewrite (`write`, by attempt). With `schemasRefused`, the
 * API refuses to compile every output schema, as it did the scan's reading,
 * and answers the plain-JSON request that parseWith() makes instead.
 */
export function fakeClaude(
  w: World,
  recordId: () => string,
  write: (attempt: number, message: string) => UpdatedRecord = (_, m) => rewrite(w, m),
  opts: { schemasRefused?: boolean } = {},
) {
  const calls: { system: string; message: string; compiled: boolean }[] = []
  let writes = 0
  const usage = { input_tokens: 1000, output_tokens: 300, cache_read_input_tokens: 200, cache_creation_input_tokens: 0 }
  const reading = NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'case_update',
    confidence: 'high',
    reason: 'Threats against a Muslim community; the sheriff is investigating.',
    incident_date: '2026-12-13',
    date_precision: 'day',
    city: w.town,
    state_code: w.stateCode,
    incident_types: ['THRT'],
    target_type: 'multiple_individuals',
    bias_indicators: ['target_selection'],
    severity: 3,
    legal_status: 'under_investigation',
    legal_status_date: '2026-12-18',
    hate_crime_charged: 'unknown',
    agencies_involved: [w.sheriff],
    summary: 'The sheriff is investigating threats against a Muslim community.',
    person_names: ['Jane Roe'],
    public_title: 'Sheriff investigating threats against a Muslim community',
    public_summary: ['The sheriff’s office is investigating threats against members of a Muslim community.', 'No arrests have been made.'],
  })
  const client: ScanClient = {
    beta: {
      messages: {
        parse: (async (p: { model: string; system: { text: string }[]; messages: { content: MessageContent }[]; output_config?: { format?: unknown } }) => {
          const system = p.system[0]!.text
          const message = messageText(p.messages[0]!.content)
          const compiled = !!p.output_config?.format
          calls.push({ system, message, compiled })
          if (opts.schemasRefused && compiled) throw APIError.generate(400, { type: 'error', error: { type: 'invalid_request_error', message: TOO_LARGE } }, undefined, new Headers())
          let output: unknown
          if (system === QUERIES_PROMPT) output = { queries: [`"${w.town}" Muslim threats`, 'sheriff threats Muslim community'] }
          else if (system === SYSTEM_PROMPT) output = message.includes(w.urls.unrelated) ? { ...reading, relevance: 'not_relevant', reason: 'A school board meeting.' } : reading
          else if (system === MATCH_PROMPT)
            output = message.includes(w.urls.unrelated)
              ? { same_incident_as: 'none', confidence: 'high', reason: 'A school board meeting.', supported_sentences: [], new_information: false }
              : { same_incident_as: recordId(), confidence: 'high', reason: 'The same community, place and threats.', supported_sentences: [1], new_information: true }
          else if (system === CLASSIFY_PROMPT) {
            const reports = [...message.matchAll(/<report key="(\w+)">\nOutlet: [^\n]*\nAddress: (\S+)/g)]
            output = {
              articles: reports.map(([, key, url]) => ({
                key,
                source_type: url === w.urls.video ? 'social_media' : 'news',
                copy_of: url === w.urls.reprint ? '[1]' : '',
                copy_reason: url === w.urls.reprint ? 'It runs the group’s press release word for word.' : '',
                harassment: url === w.urls.video,
                harassment_reason: url === w.urls.video ? 'A video by the men who confronted the community, repeating their claims about the residents.' : '',
              })),
            }
          } else if (system === UPDATE_PROMPT) output = write(++writes, message)
          else throw new Error('An unexpected call to Claude.')
          if (!compiled) return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(output) }], parsed_output: null, model: p.model, usage }
          return { stop_reason: 'end_turn', parsed_output: output, model: p.model, usage }
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
  return { client, calls, writes: () => writes }
}
