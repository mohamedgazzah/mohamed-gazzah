/**
 * Which source a research lead's record is built from, whatever ids the
 * database gives its sources (DECISIONS.md, item 107). Research files an
 * incident's sources at one moment, in one transaction, so they share their
 * time of filing; of sources that inform the record equally well, the choice
 * fell to their random ids, and the same line imported into two fresh
 * databases could be built from either source, its record held by one dry run
 * of the publish job and published by the other. Among those, the source
 * published first now comes first, then the one whose address comes first.
 * Modelled on two local reports of a charge, only the later of which dates it.
 */
import { describe, expect, it } from 'vitest'
import type { leads, newsCandidates } from '@/db/schema'
import { NewsAssessmentSchema, type NewsAssessment } from '@/lib/news-assessment'
import { buildGroupRecord, type LeadReport } from '@/server/admin/lead-group'
import { suggest } from '@/server/admin/lead-proposal'
import { reportsOf, type Proposal } from '@/server/admin/leads'
import { rankMembers, type Member } from '@/server/jobs/news/groups'
import { ResearchIncidentSchema, candidateValues, storedUrl, type ResearchSource } from '@/server/jobs/research/import'
import { researchGate } from '@/server/jobs/research/publish'
import { NOT_STATED } from '../fixtures/news'

const TODAY = '2026-12-23'
const KEY = 'test-0001'
const LEAD_ID = '11111111-1111-4111-8111-111111111111'
/** The moment the import filed the line: every source of it shares it, as one transaction's now(). */
const FILED = new Date('2026-12-23T20:00:00Z')
const CHECKED = { at: '2026-12-23T19:00:00Z', words: 700 }
/** Two ids the database may give the two sources, in either order. */
const LOW = '00000000-0000-4000-8000-000000000001'
const HIGH = 'ffffffff-ffff-4fff-bfff-ffffffffffff'

const reading = (over: Partial<NewsAssessment> = {}): NewsAssessment =>
  NewsAssessmentSchema.parse({
    ...NOT_STATED,
    relevance: 'new_incident',
    confidence: 'high',
    reason: 'A man attacked a worshipper outside a mosque, shouting anti-Muslim slurs (criteria 1–3).',
    incident_date: '2024-08-01',
    date_precision: 'day',
    city: 'Tampa',
    state_code: 'FL',
    incident_types: ['ASLT'],
    target_type: 'mosque_islamic_center',
    bias_indicators: ['slur'],
    severity: 3,
    legal_status: 'charged',
    legal_status_date: null,
    hate_crime_charged: 'unknown',
    summary: 'A man was charged with attacking a worshipper outside a Tampa mosque while shouting anti-Muslim slurs.',
    person_names: [],
    charged_names: [],
    public_title: 'Worshipper attacked outside a mosque in Tampa, Florida',
    public_summary: ['A man allegedly attacked a worshipper leaving a mosque in Tampa, shouting anti-Muslim slurs, police said.', 'He was charged with battery.'],
    complete: true,
    ...over,
  })

const source = (host: string, published: string, over: Partial<NewsAssessment> = {}): ResearchSource => ({
  url: `https://www.${host}/news/tampa-mosque-attack`,
  source_type: 'news',
  publisher: host,
  title: 'Man charged in attack outside Tampa mosque',
  published_date: published,
  author: null,
  passage: null,
  quotes: ['allegedly attacked a worshipper leaving a mosque'],
  reading: reading(over),
  checked: CHECKED,
})

/** A station's report a few days on, which says he was charged but not when; a paper's a week later, which dates the charge. */
const LINE = ResearchIncidentSchema.parse({
  key: KEY,
  sources: [source('station.example', '2024-08-05'), source('paper.example', '2024-08-12', { legal_status_date: '2024-08-09' })],
})
const [STATION, PAPER] = LINE.sources.map(storedUrl) as [string, string]

const lead: typeof leads.$inferSelect = {
  id: LEAD_ID,
  source: 'research',
  status: 'new',
  headline: LINE.sources[0]!.title,
  url: STATION,
  outlet: LINE.sources[0]!.publisher,
  publishedDate: LINE.sources[0]!.published_date,
  matchedTerms: [],
  submissionId: null,
  incidentId: null,
  matchedIncidentId: null,
  triageReason: null,
  triagedBy: null,
  triagedAt: null,
  createdAt: FILED,
}

/** The line's sources as the import files them in a fresh database, which gives them `ids`. */
function filed(ids: readonly string[]): (typeof newsCandidates.$inferSelect)[] {
  return LINE.sources.map((s, i) => ({
    matchedTerms: [],
    snippet: null,
    usage: null,
    attempts: 0,
    note: null,
    lookup: null,
    backfillId: null,
    claimedAt: null,
    ...candidateValues(s, storedUrl(s), KEY, { duplicates: [], groups: [] }, LEAD_ID, FILED),
    id: ids[i]!,
    createdAt: FILED,
  }))
}

/**
 * What the publish job decides for the lead in a fresh database, as
 * leadProposal() puts it: no record to match or to place it by, so a new
 * record built from the lead's reports, ranked as leadReports() ranks them.
 */
function decide(reports: readonly LeadReport[]) {
  const s = suggest(reports[0]!.reading, [], { matchedId: null })
  expect(s.kind).toBe('record')
  const proposal: Proposal = { kind: 'record', built: buildGroupRecord({ reports, leadId: LEAD_ID, today: TODAY, place: null }), nearby: [] }
  return { base: proposal.built.draft?.sources[0]?.url ?? null, reasons: researchGate({ proposal, reports, today: TODAY }) }
}

/** Both databases (the ids either way round), each read back in either order, as a query without ORDER BY may return the rows. */
const runs = () =>
  [
    [LOW, HIGH],
    [HIGH, LOW],
  ].flatMap((ids) => {
    const rows = filed(ids)
    return [rows, [...rows].reverse()].map((r) => decide(reportsOf(r, lead)))
  })

describe('the source a research record is built from', () => {
  it('is the same for sources that tie on the ranking, whatever ids the database gives them, and so are the reasons it is held', () => {
    const out = runs()
    expect(new Set(out.map((o) => o.base))).toEqual(new Set([STATION]))
    expect(new Set(out.map((o) => JSON.stringify(o.reasons))).size).toBe(1)
    // The station reported the charge before the day the paper dates it, so the record built from it leaves the charge for an editor to date.
    expect(out[0]!.reasons).toEqual(['no source says when the legal step (charged) was taken: an editor dates it'])
  })

  it('matters here: built from the other source, the same lead is held for other reasons', () => {
    const ranked = reportsOf(filed([LOW, HIGH]), lead)
    const other = decide([...ranked].reverse())
    expect(other.base).toBe(PAPER)
    expect(other.reasons).not.toEqual(decide(ranked).reasons)
  })
})

describe('among reports that inform the record equally well', () => {
  const at = new Date('2026-12-23T21:00:00Z')
  const member = (id: string, url: string, published: string | null, createdAt = at) =>
    ({ id, url, createdAt, assessment: { ...reading(), possible_duplicates: [], article: { outlet: 'A source', title: 'A page', published_date: published, author: null, wire: null, from_page: true, source_type: 'news' } } }) as unknown as Member
  const order = (ms: Member[]) => rankMembers(ms).map((m) => m.id)

  it('filed at the same moment, the one published first comes first, an undated one last, then by address, whatever the ids', () => {
    const late = member(LOW, 'https://a.example/late', '2024-08-12')
    const early = member(HIGH, 'https://z.example/early', '2024-08-05')
    const undated = member('77777777-7777-4777-8777-777777777777', 'https://m.example/undated', null)
    expect(order([late, undated, early])).toEqual([HIGH, LOW, '77777777-7777-4777-8777-777777777777'])
    expect(order([early, late, undated])).toEqual([HIGH, LOW, '77777777-7777-4777-8777-777777777777'])
    // Published the same day: by address, not by id.
    const second = member(LOW, 'https://z.example/same-day', '2024-08-05')
    const first = member(HIGH, 'https://a.example/same-day', '2024-08-05')
    expect(order([second, first])).toEqual([HIGH, LOW])
    expect(order([first, second])).toEqual([HIGH, LOW])
  })

  it('filed at different moments, the one filed first still comes first, as before', () => {
    const older = member(HIGH, 'https://z.example/older', '2024-08-12', new Date('2026-12-23T20:00:00Z'))
    const newer = member(LOW, 'https://a.example/newer', '2024-08-05', new Date('2026-12-23T21:00:00Z'))
    expect(order([newer, older])).toEqual([HIGH, LOW])
  })
})
