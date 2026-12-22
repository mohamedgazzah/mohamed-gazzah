import { describe, expect, it } from 'vitest'
import {
  EMPTY_FILTERS,
  activePreset,
  chips,
  datePresets,
  describeDates,
  describeScope,
  explorePath,
  normalizeIncomingQuery,
  parseFilters,
  parseViewState,
  serializeFilters,
  applyFormParams,
} from '@/lib/filters'

const parse = (qs: string) => parseFilters(new URLSearchParams(qs))

describe('URL filters', () => {
  it('parses the example URL from the specification', () => {
    const f = parse('state=MI&type=VAND,THRT&from=2026-01-01&v=2,3')
    expect(f.state).toEqual(['MI'])
    expect(f.type).toEqual(['THRT', 'VAND'])
    expect(f.from).toBe('2026-01-01')
    expect(f.v).toEqual(['V2', 'V3'])
  })

  it('writes one canonical form: fixed key order, taxonomy order, defaults omitted', () => {
    const a = serializeFilters(parse('v=3,2,1&type=VAND&type=THRT&from=2026-01-01&state=mi'))
    const b = serializeFilters(parse('state=MI&from=2026-01-01&type=THRT,VAND'))
    expect(a).toBe('from=2026-01-01&state=MI&type=THRT,VAND')
    expect(b).toBe(a)
  })

  it('round-trips every filter', () => {
    const qs = 'q=mosque%20fire&from=2025-01-01&to=2026-06-30&state=CA,MI&city=Dearborn&type=ARSN&target=mosque_islamic_center&sev=4,5&v=2,3&status=charged,in_court&perp=individual&src=police&hc=yes'
    const f = parse(qs)
    expect(serializeFilters(f)).toBe(qs)
    expect(parse(serializeFilters(f))).toEqual(f)
  })

  it('drops unknown values instead of failing', () => {
    const f = parse('type=XXX,VAND&state=ZZ&sev=9&v=7&status=nope&from=2026-13-40')
    expect(f).toEqual({ ...EMPTY_FILTERS, type: ['VAND'] })
  })

  it('swaps a reversed date range', () => {
    const f = parse('from=2026-05-01&to=2026-01-01')
    expect([f.from, f.to]).toEqual(['2026-01-01', '2026-05-01'])
  })

  it('keeps commas in free-text search', () => {
    expect(parse('q=Springfield,%20IL').q).toBe('Springfield, IL')
  })

  it('omits view defaults and keeps others', () => {
    expect(serializeFilters(EMPTY_FILTERS, { sort: 'newest', page: 1, view: 'table' })).toBe('')
    expect(serializeFilters(EMPTY_FILTERS, { sort: 'oldest', page: 3, view: 'cards' })).toBe('sort=oldest&view=cards&page=3')
    expect(parseViewState(new URLSearchParams('page=-2&sort=bogus&view=cards'))).toEqual({ sort: 'newest', page: 1, view: 'cards', fields: null, by: 'year', by2: null })
    // The map and the trends are views of their own; pages belong to the lists only.
    expect(parseViewState(new URLSearchParams('view=map')).view).toBe('map')
    expect(parseViewState(new URLSearchParams('view=trends')).view).toBe('trends')
    expect(serializeFilters(EMPTY_FILTERS, { view: 'map', page: 3 })).toBe('view=map')
    expect(serializeFilters(EMPTY_FILTERS, { view: 'trends', page: 2 })).toBe('view=trends')
  })

  it('turns the filter form into canonical filters', () => {
    const today = '2026-10-26'
    // A preset sets its dates, whatever the date fields held; "All dates" clears them.
    expect(applyFormParams({ when: '12m', from: '2020-01-01', to: '2020-02-01' }, today)).toEqual({ from: '2025-10-27', to: '2026-10-26' })
    expect(applyFormParams({ when: 'all', from: '2026-01-01' }, today)).toEqual({ from: undefined, to: undefined })
    expect(applyFormParams({ when: 'year' }, today)).toEqual({ from: '2026-01-01', to: '2026-10-26' })
    // A custom range keeps the dates typed in.
    expect(applyFormParams({ when: 'custom', from: '2026-03-01', to: '2026-03-31' }, today)).toEqual({ from: '2026-03-01', to: '2026-03-31' })
    // A new state drops the city, which belonged to the old one; the same state keeps it.
    expect(applyFormParams({ state: 'OH', was_state: 'MI', city: 'Dearborn' }, today)).toEqual({ state: 'OH' })
    expect(applyFormParams({ state: 'MI', was_state: 'mi', city: 'Dearborn' }, today)).toEqual({ state: 'MI', city: 'Dearborn' })
    // Without the form's parameters nothing changes.
    expect(applyFormParams({ state: 'MI', city: 'Dearborn' }, today)).toEqual({ state: 'MI', city: 'Dearborn' })
  })

  it('offers date presets that end today and recognizes them', () => {
    const presets = datePresets('2026-10-26')
    expect(presets.map((p) => [p.key, p.from, p.to])).toEqual([
      ['all', null, null],
      ['year', '2026-01-01', '2026-10-26'],
      ['12m', '2025-10-27', '2026-10-26'],
      ['30d', '2026-09-27', '2026-10-26'],
    ])
    expect(activePreset({ from: '2026-09-27', to: '2026-10-26' }, '2026-10-26')?.key).toBe('30d')
    expect(activePreset({ from: null, to: null }, '2026-10-26')?.key).toBe('all')
    expect(activePreset({ from: '2026-02-01', to: null }, '2026-10-26')).toBeNull()
    expect(describeDates({ from: '2026-09-27', to: '2026-10-26' }, '2026-10-26')).toBe('the last 30 days')
    expect(describeDates({ from: '2026-02-01', to: null }, '2026-10-26')).toBe('Feb 1, 2026 to today')
    expect(describeDates({ from: '2026-06-01', to: '2026-08-31' }, '2026-10-26')).toBe('June 1 – Aug 31, 2026')
  })

  it('detects non-canonical incoming queries', () => {
    const sp = { type: ['VAND', 'THRT'], v: '2,3' }
    expect(normalizeIncomingQuery(sp)).not.toBe(serializeFilters(parseFilters(sp)))
    const canonical = new URLSearchParams(serializeFilters(parseFilters(sp)))
    expect(normalizeIncomingQuery(canonical)).toBe(serializeFilters(parseFilters(canonical)))
  })

  it('says what a count covers: the search first, then types, place and dates', () => {
    const today = '2026-10-26'
    expect(describeScope(parse(''), today, '4 states')).toEqual({ short: '4 states · all dates', full: '4 states · all dates' })
    expect(describeScope(parse('q=mosque'), today, '1 state').short).toBe('Matching “mosque” · 1 state · all dates')
    expect(describeScope(parse('type=VAND,THRT&from=2026-09-27&to=2026-10-26'), today, '2 states').short).toBe('Threat or vandalism · 2 states · the last 30 days')
    // Three or more types are counted, so the dates still fit the bar; the full line names them.
    const many = describeScope(parse('type=ASLT,THRT,VAND&from=2025-01-01&to=2026-10-01'), today, '3 states')
    expect(many.short).toBe('3 types · 3 states · Jan 1, 2025 – Oct 1, 2026')
    expect(many.full).toBe('Physical assault, threat or vandalism · 3 states · Jan 1, 2025 – Oct 1, 2026')
    expect(describeScope(parse('from=2026-02-01'), today, null).short).toBe('Feb 1, 2026 to today')
  })

  it('gives each active filter a chip that removes only that value', () => {
    const f = parse('type=VAND,THRT&state=MI')
    const list = chips(f)
    expect(list.map((c) => c.label)).toEqual(['Michigan', 'Threat', 'Vandalism'])
    expect(list.find((c) => c.label === 'Threat')?.removeHref).toBe('/incidents?state=MI&type=VAND')
    expect(explorePath()).toBe('/incidents')
  })
})
