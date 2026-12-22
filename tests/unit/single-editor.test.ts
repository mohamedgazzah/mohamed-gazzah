/**
 * One-editor mode on the public side (DECISIONS.md, item 86): the record page
 * says "Reviewed and published by one editor." when, and only when, the
 * record's single_editor_review is true, and the downloads, the data
 * dictionary and the column chooser carry the field. The database rules are
 * proved in tests/db/single-editor.test.ts.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { IncidentView, type IncidentViewData } from '@/components/IncidentView'
import { ColumnsChooser } from '@/components/explore/ColumnsChooser'
import { PUBLIC_FIELD_DOCS } from '@/db/schema'
import { EXPORT_FIELDS, dictionaryMarkdown } from '@/lib/dictionary'
import { EMPTY_FILTERS, parseViewState } from '@/lib/filters'
import { columnsSheet, recordCsv, recordJson } from '@/lib/record-formats'
import { provenance } from '@/lib/provenance'
import { SINGLE_EDITOR_LABEL } from '@/lib/single-editor'

const record: IncidentViewData = {
  id: 'US-2026-0001',
  title: 'Mosque wall spray-painted',
  summary: 'A mosque wall was spray-painted with a slur, police said.[1]',
  dateStart: '2026-03-09',
  dateEnd: null,
  datePrecision: 'day',
  city: 'Testville',
  stateCode: 'MI',
  locationPrecision: 'city',
  incidentTypes: ['VAND'],
  targetType: 'mosque_islamic_center',
  targetAttributes: [],
  severity: 2,
  deaths: null,
  injuries: null,
  propertyDamage: 'yes',
  perpetratorType: 'unknown',
  perpetratorCount: null,
  perpetratorNames: [],
  biasIndicators: ['slur'],
  verificationLevel: 'V2',
  legalStatus: 'under_investigation',
  hateCrimeCharged: 'unknown',
  agenciesInvolved: [],
  sourceTypes: ['news'],
  sources: [],
  legalEvents: [],
  statements: [],
  cases: [],
  changeLog: [],
  isDemo: false,
  updatedAt: '2026-03-10T12:00:00.000Z',
}

const render = (over: Partial<IncidentViewData>) => renderToStaticMarkup(createElement(IncidentView, { data: { ...record, ...over } }))

/** The record's status panel: verification and legal status. */
function statusPanel(html: string): string {
  const start = html.indexOf('aria-label="Record status"')
  return html.slice(start, html.indexOf('</section>', start))
}

describe('the record page', () => {
  it('says once, in the status panel beside the verification, that one editor reviewed and published it', () => {
    expect(SINGLE_EDITOR_LABEL).toBe('Reviewed and published by one editor.')
    const html = render({ singleEditorReview: true })
    expect(html.split(SINGLE_EDITOR_LABEL)).toHaveLength(2)
    expect(statusPanel(html)).toContain(SINGLE_EDITOR_LABEL)
  })

  it('says nothing of the kind after two-person review, or when the field is absent (the editors’ preview)', () => {
    expect(render({ singleEditorReview: false })).not.toContain(SINGLE_EDITOR_LABEL)
    expect(render({})).not.toContain(SINGLE_EDITOR_LABEL)
  })
})

describe('downloads and the data dictionary', () => {
  it('document single_editor_review as a column every download carries, before the official finding and combined_ids added after it', () => {
    expect(EXPORT_FIELDS.at(-4)?.column).toBe('single_editor_review')
    expect(PUBLIC_FIELD_DOCS.singleEditorReview).toMatchObject({ type: 'boolean', exported: true })
    expect(PUBLIC_FIELD_DOCS.singleEditorReview.description).toContain(SINGLE_EDITOR_LABEL)
    expect(dictionaryMarkdown()).toContain('| `single_editor_review` | boolean |')
    expect(columnsSheet(EXPORT_FIELDS).rows.at(-4)?.[0]).toBe('single_editor_review')
  })

  it('write it like any other column', () => {
    const row = { id: 'US-2026-0001', single_editor_review: true }
    expect([...recordCsv(['id', 'single_editor_review'], [row])].join('')).toBe('id,single_editor_review\r\nUS-2026-0001,true\r\n')
    const meta = provenance({
      filters: EMPTY_FILTERS,
      path: '/incidents',
      now: new Date('2026-12-22T12:00:00Z'),
      today: '2026-12-22',
      version: null,
      updatedAt: null,
      count: 1,
      description: 'Test',
    })
    expect(JSON.parse([...recordJson(meta, ['id', 'single_editor_review'], [row])].join('')).records).toEqual([row])
  })

  it('the column chooser lists it with the verification columns', () => {
    const html = renderToStaticMarkup(createElement(ColumnsChooser, { filters: EMPTY_FILTERS, view: parseViewState(new URLSearchParams()) }))
    const start = html.indexOf('>Verification and legal</legend>')
    expect(start).toBeGreaterThan(-1)
    expect(html.slice(start, html.indexOf('</fieldset>', start))).toContain('value="single_editor_review"')
    expect(html).not.toContain('>Other</legend>')
  })
})
