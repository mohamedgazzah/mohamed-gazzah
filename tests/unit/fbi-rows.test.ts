import { describe, expect, it } from 'vitest'
import data from '@/data/fbi-anti-muslim.json'
import { FBI_YEARS } from '@/lib/fbi-hate-crime'
import {
  FEDERAL,
  decodeFbi,
  fbiChoices,
  fbiCsv,
  fbiFiltersInWords,
  fbiRecord,
  filterFbi,
  parseFbi,
  serializeFbi,
  sortFbi,
  stateCounts,
  tally,
  yearCounts,
  type FbiData,
} from '@/lib/fbi-rows'

const file = data as unknown as FbiData
const rows = decodeFbi(file)
const choices = fbiChoices(rows, file.about)
const all = parseFbi({}, choices).filters

describe('the FBI file', () => {
  it('holds every anti-Muslim incident of the FBI’s national file, with its 28 columns', () => {
    expect(file.about.bias).toBe('Anti-Islamic (Muslim)')
    expect(file.about.rowsInFile).toBe(277_135)
    expect(rows).toHaveLength(5_120)
    expect(file.about.rows).toBe(rows.length)
    expect(file.columns).toHaveLength(28)
    expect(rows.every((r) => r.values.length === 28)).toBe(true)
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length)
    expect(rows.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.date.startsWith(String(r.year)))).toBe(true)
  })

  it('counts 4,928 incidents from 2000 to 2025, by year as read from the FBI’s file', () => {
    expect(filterFbi(rows, all)).toHaveLength(4_928)
    const years = yearCounts(rows, 2000, 2025).map((y) => y.count)
    expect(years).toEqual([29, 499, 156, 149, 158, 138, 156, 115, 105, 107, 160, 163, 149, 140, 156, 258, 315, 285, 198, 217, 163, 164, 176, 283, 261, 228])
    expect(yearCounts(rows, 1991, 1999).map((y) => y.count)).toEqual([10, 15, 13, 17, 29, 27, 28, 21, 32])
  })

  it('agrees with the FBI’s online database (single and multiple bias) in all but four years', () => {
    const file = new Map(yearCounts(rows, 2000, 2025).map((y) => [y.year, y]))
    const differ = FBI_YEARS.filter((y) => y.database + y.databaseMultiBias !== file.get(y.year)!.count).map((y) => y.year)
    expect(differ).toEqual([2017, 2020, 2023, 2025])
  })

  it('maps the FBI’s own codes: NB is Nebraska and FS (federal agencies) has no state', () => {
    const { counts, federal } = stateCounts(rows)
    expect(counts.NE).toBe(30)
    expect(counts.NB).toBeUndefined()
    expect(counts.FS).toBeUndefined()
    expect(federal).toBe(31)
    expect(filterFbi(rows, { ...all, from: 1991, state: FEDERAL })).toHaveLength(31)
    // …while the downloads keep the FBI's values as published.
    const ne = rows.find((r) => r.state === 'NE')!
    expect(fbiRecord(file.columns, ne).state_abbr).toBe('NB')
  })

  it('counts multiple-bias incidents as the FBI flags them', () => {
    const multi = filterFbi(rows, { ...all, from: 1991, bias: 'multiple' })
    expect(multi.length).toBe(rows.filter((r) => r.values[file.columns.indexOf('multiple_bias')] === 'M').length)
    expect(multi.every((r) => r.otherBiases.length > 0)).toBe(true)
    expect(filterFbi(rows, { ...all, from: 1991, bias: 'single' }).length + multi.length).toBe(rows.length)
  })

  it('writes the FBI’s values back exactly as published, NULL as an empty cell', () => {
    const first = rows.find((r) => r.id === 1103)!
    const [header, line] = fbiCsv(file.columns, [first])
    expect(header).toBe(`${file.columns.join(',')}\r\n`)
    expect(line).toBe(
      '1103,1991,NJ0041500,Gloucester Township,,City,NJ,New Jersey,Middle Atlantic,Northeast,3,"Cities from 50,000 thru 99,999",1991-01-25,,,0,,,Unknown,Not Specified,1,Destruction/Damage/Vandalism of Property,1,Service/Gas Station,Anti-Islamic (Muslim),Individual,S,S\r\n',
    )
  })
})

describe('the FBI layer’s filters', () => {
  it('opens on 2000 to the latest year, newest first', () => {
    const { filters, view } = parseFbi({}, choices)
    expect(filters).toEqual({ from: 2000, to: 2025, state: null, offense: null, location: null, agencyType: null, bias: 'all' })
    expect(view).toEqual({ sort: 'newest', page: 1 })
    expect(serializeFbi(filters, choices, view)).toBe('')
  })

  it('drops values the file does not have and keeps years in its range', () => {
    const { filters } = parseFbi(new URLSearchParams('from=1980&to=2099&state=ZZ&offense=Jaywalking&agency=Navy&bias=other'), choices)
    expect(filters).toMatchObject({ from: 1991, to: 2025, state: null, offense: null, agencyType: null, bias: 'all' })
    expect(parseFbi({ from: '2020', to: '2010' }, choices).filters).toMatchObject({ from: 2010, to: 2020 })
    expect(parseFbi({ state: 'mi' }, choices).filters.state).toBe('MI')
  })

  it('has one URL per view: parsing the canonical query gives it back', () => {
    const q = 'from=2015&to=2017&state=MI&offense=Intimidation&location=Residence%2FHome&agency=City&bias=single&sort=oldest&page=3'
    const { filters, view } = parseFbi(new URLSearchParams(q), choices)
    expect(serializeFbi(filters, choices, view)).toBe(q)
    expect(fbiFiltersInWords(filters)).toBe('2015–2017 · Michigan · Intimidation · Residence/Home · City agencies · Anti-Muslim bias only')
  })

  it('filters, counts list values once per incident, and sorts by date', () => {
    const f = parseFbi({ from: '2001', to: '2001', offense: 'Intimidation' }, choices).filters
    const hits = filterFbi(rows, f)
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((r) => r.year === 2001 && r.offenses.includes('Intimidation'))).toBe(true)
    expect(tally(hits, (r) => r.offenses)[0]).toEqual({ key: 'Intimidation', count: hits.length })
    const newest = sortFbi(hits, 'newest')
    expect(newest[0]!.date >= newest[newest.length - 1]!.date).toBe(true)
    expect(sortFbi(hits, 'oldest')[0]).toBe(newest[newest.length - 1])
  })
})
