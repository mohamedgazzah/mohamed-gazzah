/**
 * Acceptance: the summary, the chart and the downloads count exactly the
 * records Explore lists. Every count in a summary, and every cell of a
 * cross-tab, opens Explore filtered to the same number of records; totals
 * count each record once; downloads list the same records in the same order.
 */
import { randomUUID } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import { EMPTY_FILTERS, type Filters } from '@/lib/filters'
import { GROUP_KEYS, narrowFilters, OTHER_KEY, type GroupKey } from '@/lib/grouping'
import { buildPivot } from '@/lib/pivot'
import * as wf from '@/server/admin/incidents'
import { exportFields, recordsForDownload } from '@/server/public/downloads'
import { countIncidents, searchIncidents } from '@/server/public/incidents'
import { countsByYear } from '@/server/public/stats'
import { chartData, summarize, summaryPivot } from '@/server/public/summary'
import { CANARY_NOTE, CHECKLIST_ALL, completeDraft, team } from './helpers'

// A city no other test uses, so these records can be counted on their own.
const CITY = `Explorerton ${randomUUID().slice(0, 6)}`
const scope: Filters = { ...EMPTY_FILTERS, city: CITY }
const TODAY = '2026-12-22'
const count = async (f: Filters) => (await countIncidents(f)).incidents

beforeAll(async () => {
  const t = await team()
  const drafts = [
    // Spans New Year: it counts in 2025 and in 2026, and once in the total.
    completeDraft({ city: CITY, verificationLevel: 'V3', stateFips: '26', incidentTypes: ['VAND'], dateStart: '2025-12-30', dateEnd: '2026-01-02' }),
    completeDraft({ city: CITY, verificationLevel: 'V2', stateFips: '26', incidentTypes: ['THRT', 'HARS'], dateStart: '2026-03-01', targetType: 'individual' }),
    completeDraft({ city: CITY, verificationLevel: 'V1', stateFips: '17', incidentTypes: ['THRT'], dateStart: '2026-04-01', severity: 3 }),
  ]
  for (const d of drafts) {
    const { id } = await wf.saveIncident(t.author, d, 'x')
    await wf.submitForReview(t.author, id)
    await wf.reviewIncident(t.reviewer, id, 'approved', CHECKLIST_ALL, '')
    await wf.publishIncident(t.senior, id, 'Published.')
  }
})

describe('summary counts open the same records', () => {
  for (const by of GROUP_KEYS) {
    for (const by2 of [null, 'v', 'type'] as (GroupKey | null)[]) {
      if (by2 === by) continue
      it(`by ${by}${by2 ? ` and ${by2}` : ''}`, async () => {
        const p = await summaryPivot(scope, by, by2, TODAY)
        expect(p.total).toBe(await count(scope))
        for (const [i, row] of p.rows.entries()) {
          if (row.total === 0 || !row.filters) continue
          expect(await count(row.filters), `${by}=${row.key}`).toBe(row.total)
          for (const [j, col] of p.cols.entries()) {
            const n = p.cells[i]![j]!
            const both = col.filters && p.by2 ? narrowFilters(p.by2, col.key, row.filters, col.label) : null
            if (n > 0 && both) expect(await count(both), `${by}=${row.key}, ${by2}=${col.key}`).toBe(n)
          }
        }
      })
    }
  }

  it('counts a record in every year its dates touch, and once in the total', async () => {
    const p = await summaryPivot(scope, 'year', null, TODAY)
    expect(p.rows.map((r) => [r.key, r.total])).toEqual([
      ['2025', 1],
      ['2026', 3],
    ])
    expect(p.total).toBe(3)
  })

  it('folds values a chart leaves out into "Other", counting each record once', async () => {
    const p = buildPivot(await summarize(scope, { by: 'year', by2: 'type', keep2: ['THRT'] }), { by: 'year', by2: 'type', filters: scope, today: TODAY })
    const other = p.cols.find((c) => c.key === OTHER_KEY)!
    expect(other.total).toBe(await count({ ...scope, type: ['VAND', 'HARS'] }))
    expect(p.total).toBe(3)
    const { model } = await chartData(scope, 'type', 'v', TODAY)
    expect(model.total).toBe(3)
    expect(model.series.map((s) => s.key)).toEqual(['V3', 'V2', 'V1'])
  })

  it('works with no matching records', async () => {
    const p = await summaryPivot({ ...scope, city: `${CITY} nowhere` }, 'year', 'state', TODAY)
    expect(p.total).toBe(0)
    expect(p.rows).toEqual([])
  })

  // The yearly counts /methodology sets next to the FBI's (DECISIONS.md, item 109).
  it('counts records per year as Explore lists them, years without records included', async () => {
    const years = await countsByYear(2024, 2026, scope)
    expect(years).toEqual([
      { year: 2024, n: 0 },
      { year: 2025, n: 1 },
      { year: 2026, n: 3 },
    ])
    for (const { year, n } of years) expect(await count({ ...scope, from: `${year}-01-01`, to: `${year}-12-31` }), String(year)).toBe(n)
    // Across every record in the database, too.
    for (const { year, n } of await countsByYear(2024, 2026)) expect(await count({ ...EMPTY_FILTERS, from: `${year}-01-01`, to: `${year}-12-31` })).toBe(n)
    expect(await countsByYear(2026, 2025)).toEqual([])
  })
})

describe('downloads list the records Explore lists', () => {
  for (const sort of ['newest', 'oldest', 'severity'] as const) {
    it(`in the same order, sorted ${sort}`, async () => {
      const listed = await searchIncidents(scope, { sort, page: 1, pageSize: 100 })
      const rows = await recordsForDownload(scope, { sort, fields: exportFields(['id', 'title', 'updated_at']), extra: ['auto_published'] })
      expect(rows.map((r) => r.id)).toEqual(listed.rows.map((r) => r.id))
      expect(Object.keys(rows[0]!).sort()).toEqual(['auto_published', 'id', 'title', 'updated_at'])
      expect(String(rows[0]!.updated_at)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    })
  }

  it('carry every column, auto_published included, and never private notes', async () => {
    const rows = await recordsForDownload(scope, { sort: 'newest', fields: exportFields(null) })
    expect(rows).toHaveLength(3)
    expect(rows.every((r) => r.auto_published === false)).toBe(true)
    expect(JSON.stringify(rows)).not.toContain(CANARY_NOTE)
  })
})
