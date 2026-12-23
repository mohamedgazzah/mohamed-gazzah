/**
 * A record of an incident before 2020 is a labelled backfill (inclusion
 * criterion 1; DECISIONS.md, item 107): its page and every list say so, as
 * the record of those years is not complete. Records from 2020 on carry no
 * such label.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { IncidentView, type IncidentViewData } from '@/components/IncidentView'
import { RecordRow } from '@/components/RecordList'
import { BACKFILL_LABEL, BACKFILL_NOTE } from '@/lib/inclusion'
import type { IncidentListItem } from '@/server/public/incidents'

const record: IncidentViewData = {
  id: 'US-2016-0001',
  title: 'Arson at a mosque',
  summary: 'A man set fire to a mosque, prosecutors said.[1]',
  dateStart: '2016-11-04',
  dateEnd: null,
  datePrecision: 'day',
  city: 'Testville',
  stateCode: 'MT',
  locationPrecision: 'city',
  incidentTypes: ['ARSN'],
  targetType: 'mosque_islamic_center',
  targetAttributes: [],
  severity: 3,
  deaths: null,
  injuries: null,
  propertyDamage: 'yes',
  perpetratorType: 'individual',
  perpetratorCount: 1,
  perpetratorNames: [],
  biasIndicators: ['hate_crime_charge'],
  verificationLevel: 'V3',
  legalStatus: 'sentenced',
  hateCrimeCharged: 'yes',
  agenciesInvolved: [],
  sourceTypes: ['prosecutor'],
  sources: [],
  legalEvents: [],
  statements: [],
  cases: [],
  changeLog: [],
  isDemo: false,
  updatedAt: '2026-12-23T12:00:00.000Z',
}

const item = (dateStart: string): IncidentListItem => ({
  id: record.id,
  slug: 'arson-at-a-mosque',
  title: record.title,
  summary: record.summary,
  dateStart,
  dateEnd: null,
  datePrecision: 'day',
  city: 'Testville',
  stateCode: 'MT',
  incidentTypes: ['ARSN'],
  targetType: 'mosque_islamic_center',
  severity: 3,
  deaths: null,
  injuries: null,
  verificationLevel: 'V3',
  legalStatus: 'sentenced',
  hateCrimeCharged: 'yes',
  perpetratorType: 'individual',
  sourceCount: 1,
  sourceTypes: ['prosecutor'],
  isDemo: false,
  autoPublished: false,
})

const page = (dateStart: string) => renderToStaticMarkup(createElement(IncidentView, { data: { ...record, dateStart } }))
const row = (dateStart: string) => renderToStaticMarkup(createElement(RecordRow, { item: item(dateStart) }))

describe('a backfill record', () => {
  it('says on its page that it is a backfill, with a link to what is included', () => {
    const html = page('2019-12-31')
    expect(html).toContain('Backfill.')
    expect(html).toContain(BACKFILL_NOTE)
    expect(html).toContain('href="/methodology#inclusion"')
  })

  it('is labelled in lists', () => {
    expect(row('2016-11-04')).toContain(BACKFILL_LABEL)
  })

  it('is not one from January 1, 2020 on', () => {
    expect(page('2020-01-01')).not.toContain('Backfill.')
    expect(row('2020-01-01')).not.toContain(BACKFILL_LABEL)
  })
})
