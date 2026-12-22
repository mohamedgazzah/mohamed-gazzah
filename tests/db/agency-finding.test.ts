/**
 * The investigating agency and the official bias finding (DECISIONS.md, item
 * 97), against the database: the public view derives the finding, its date
 * and the agencies from the legal timeline exactly as the app and
 * record.latest_finding() do; Explore filters and counts by the finding; every
 * download carries both; the public role reads them but nothing else. The
 * news scan's own updates (a finding a later report dates) are in
 * tests/db/news-coverage.test.ts.
 */
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { adminDb } from '@/db/admin'
import { legalEvents } from '@/db/schema'
import { FINDING_EVENT_TYPES, LEGAL_EVENT_META, type LegalEventType } from '@/db/enums'
import { EMPTY_FILTERS } from '@/lib/filters'
import { agencyNames, latestFinding, officialFinding } from '@/lib/official-finding'
import type { IncidentDraftInput } from '@/lib/validation'
import * as wf from '@/server/admin/incidents'
import { exportFields, recordsForDownload } from '@/server/public/downloads'
import { exportRows, rowsToCsv } from '@/server/public/export'
import { getIncident, searchIncidents } from '@/server/public/incidents'
import { summarize } from '@/server/public/summary'
import { CHECKLIST_ALL, asApp, asPublic, completeDraft, team } from './helpers'

// A city no other test uses, so this file's records can be listed on their own.
const CITY = `Findingville ${randomUUID().slice(0, 6)}`

type Team = Awaited<ReturnType<typeof team>>
const event = (sourceId: string, eventType: LegalEventType, date: string, agency: string | null = null) => ({
  id: randomUUID(),
  date,
  eventType,
  description: LEGAL_EVENT_META[eventType].description,
  sourceId,
  caseId: null,
  agency,
})

/** A record published through review, its draft changed by `over` (given the id of its one source). */
async function published(t: Team, over: (sourceId: string) => Partial<IncidentDraftInput>) {
  const d = completeDraft({ city: CITY })
  const { id } = await wf.saveIncident(t.author, { ...d, ...over(d.sources[0]!.id) }, 'x')
  await wf.submitForReview(t.author, id)
  await wf.reviewIncident(t.reviewer, id, 'approved', CHECKLIST_ALL, '')
  await wf.publishIncident(t.senior, id, 'x')
  return id
}

/** What record.latest_finding() makes of a record's published legal events. */
const sqlFinding = async (id: string) =>
  (await asApp((c) => c.query<{ f: string }>('select record.latest_finding(legal_events) as f from record.published_incidents where id = $1', [id]))).rows[0]!.f

describe('the official finding and the investigating agencies, as published', () => {
  it('derive from the legal timeline, in the view exactly as in the app and in record.latest_finding()', async () => {
    const t = await team()
    const cases: { name: string; over: (s: string) => Partial<IncidentDraftInput>; finding: string; date: string | null }[] = [
      { name: 'no statement', over: () => ({}), finding: 'no_statement', date: null },
      {
        name: 'a record published before findings were dated',
        over: () => ({ biasIndicators: ['target_selection', 'official_finding'] }),
        finding: 'hate_crime',
        date: null,
      },
      {
        name: 'a hate-crime charge',
        over: (s) => ({
          legalStatus: 'charged',
          hateCrimeCharged: 'yes',
          biasIndicators: ['target_selection', 'hate_crime_charge'],
          legalEvents: [
            event(s, 'reported', '2026-05-01'),
            event(s, 'charged', '2026-05-03', 'Testville County Prosecutor'),
            event(s, 'hate_crime_charge_filed', '2026-05-03', 'Testville County Prosecutor'),
          ],
        }),
        finding: 'hate_crime',
        date: '2026-05-03',
      },
      {
        name: 'under review, then a hate crime',
        over: (s) => ({
          agenciesInvolved: ['Testville Police Department'],
          legalEvents: [
            event(s, 'reported', '2026-05-01', 'Testville  Police Department'),
            event(s, 'finding_under_review', '2026-05-02', 'Testville Police Department'),
            event(s, 'finding_hate_crime', '2026-05-04', 'FBI'),
          ],
        }),
        finding: 'hate_crime',
        date: '2026-05-04',
      },
      {
        name: 'a hate crime, then not',
        over: (s) => ({
          biasIndicators: ['target_selection', 'official_finding'],
          legalEvents: [event(s, 'reported', '2026-05-01'), event(s, 'finding_hate_crime', '2026-05-02'), event(s, 'finding_not_hate_crime', '2026-05-06', 'FBI')],
        }),
        finding: 'not_hate_crime',
        date: '2026-05-06',
      },
      {
        // Inserted together, the two have no order of their own: the type gives it, as on the timeline.
        name: 'two findings on one date',
        over: (s) => ({ legalEvents: [event(s, 'reported', '2026-05-01'), event(s, 'finding_hate_crime', '2026-05-02'), event(s, 'finding_under_review', '2026-05-02')] }),
        finding: 'hate_crime',
        date: '2026-05-02',
      },
      {
        name: 'a hate-crime charge, then a finding that it was not one',
        over: (s) => ({
          legalStatus: 'charged',
          hateCrimeCharged: 'yes',
          legalEvents: [
            event(s, 'reported', '2026-05-01'),
            event(s, 'charged', '2026-05-02'),
            event(s, 'hate_crime_charge_filed', '2026-05-02'),
            event(s, 'finding_not_hate_crime', '2026-05-05', 'Testville Police Department'),
          ],
        }),
        finding: 'not_hate_crime',
        date: '2026-05-05',
      },
    ]
    const ids: Record<string, string> = {}
    for (const c of cases) {
      const id = await published(t, c.over)
      ids[c.name] = id
      const pub = (await getIncident(id))!
      expect([c.name, pub.officialFinding, pub.officialFindingDate]).toEqual([c.name, c.finding, c.date])
      // The app reads the same from the published record.
      const app = officialFinding(pub.legalEvents, pub)
      expect([c.name, app.finding, app.date]).toEqual([c.name, pub.officialFinding, pub.officialFindingDate])
      expect([c.name, await sqlFinding(id)]).toEqual([c.name, latestFinding(pub.legalEvents).finding])
      // Every event says which agency took it, if any.
      expect(pub.legalEvents.every((e) => 'agency' in e)).toBe(true)
    }

    // The agencies: those the record lists, then those its events name, each once.
    const reviewed = (await getIncident(ids['under review, then a hate crime']!))!
    expect(reviewed.agenciesInvolved).toEqual(['Testville Police Department', 'FBI'])
    expect(agencyNames(['Testville Police Department'], reviewed.legalEvents)).toEqual(reviewed.agenciesInvolved)
    expect(reviewed.legalEvents.map((e) => [e.event_type, e.agency])).toEqual([
      ['reported', 'Testville Police Department'],
      ['finding_under_review', 'Testville Police Department'],
      ['finding_hate_crime', 'FBI'],
    ])
    // An editor sees each event's agency in the record editor.
    const { draft } = (await wf.loadDraft(ids['under review, then a hate crime']!))!
    expect(draft.legalEvents.map((e) => e.agency)).toEqual(['Testville Police Department', 'Testville Police Department', 'FBI'])

    // Explore filters and counts by the finding.
    const listed = await searchIncidents({ ...EMPTY_FILTERS, city: CITY, finding: ['not_hate_crime'] }, { sort: 'oldest', page: 1 })
    expect(listed.rows.map((r) => r.id).sort()).toEqual([ids['a hate crime, then not'], ids['a hate-crime charge, then a finding that it was not one']].sort())
    const counts = await summarize({ ...EMPTY_FILTERS, city: CITY }, { by: 'finding', by2: null })
    expect(Object.fromEntries(counts.filter((r) => r.g1 === 0).map((r) => [r.k1, r.n]))).toEqual({ hate_crime: 4, not_hate_crime: 2, no_statement: 1 })

    // Every download carries both, after every other column.
    const rows = await recordsForDownload({ ...EMPTY_FILTERS, city: CITY }, { sort: 'oldest', fields: exportFields(['id', 'official_finding', 'official_finding_date', 'agencies_involved']) })
    // The record lists no agency; its events name the prosecutor.
    expect(rows.find((r) => r.id === ids['a hate-crime charge'])).toMatchObject({
      official_finding: 'hate_crime',
      official_finding_date: '2026-05-03',
      agencies_involved: ['Testville County Prosecutor'],
    })
    const nightly = await exportRows({ ...EMPTY_FILTERS, city: CITY })
    expect(nightly.find((r) => r.id === ids['under review, then a hate crime'])).toMatchObject({ official_finding: 'hate_crime', official_finding_date: '2026-05-04' })
    // The last columns but one: combined_ids came after them (DECISIONS.md, item 99).
    expect(rowsToCsv(nightly).split('\r\n')[0]!.split(',').slice(-3)).toEqual(['official_finding', 'official_finding_date', 'combined_ids'])
  })

  it('are readable by the public role, which cannot call the record schema’s functions', async () => {
    const res = await asPublic((c) => c.query('select official_finding, official_finding_date, agencies_involved from record_public.incidents limit 1'))
    expect(res.fields.map((f) => f.name)).toEqual(['official_finding', 'official_finding_date', 'agencies_involved'])
    await expect(asPublic((c) => c.query(`select record.latest_finding('[]'::jsonb)`))).rejects.toThrow(/permission denied/)
  })

  it('word each official finding as the news scan does, so its own updates pass the database’s check', async () => {
    for (const type of FINDING_EVENT_TYPES) {
      const res = await asApp((c) => c.query<{ d: string }>('select record.finding_event_description($1) as d', [type]))
      expect([type, res.rows[0]!.d]).toEqual([type, LEGAL_EVENT_META[type].description])
    }
  })

  it('keep an agency’s name to real text', async () => {
    const t = await team()
    const id = await published(t, () => ({}))
    const { draft } = (await wf.loadDraft(id))!
    const insert = (agency: string) =>
      adminDb()
        .insert(legalEvents)
        .values({ incidentId: id, date: '2026-05-02', eventType: 'under_investigation', description: '', sourceId: draft.sources[0]!.id, agency })
        .then(
          () => 'inserted',
          (e: { cause?: { constraint?: string }; constraint?: string }) => (e.cause ?? e).constraint,
        )
    expect(await insert('  ')).toBe('legal_events_agency_text')
    expect(await insert('x'.repeat(201))).toBe('legal_events_agency_text')
  })
})
