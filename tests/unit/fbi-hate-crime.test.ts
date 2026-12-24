/**
 * The FBI's yearly counts of anti-Muslim hate crime on /methodology
 * (DECISIONS.md, item 109): every year from 2000 to the latest, each report
 * figure with its source and none where no report could be read, the figures
 * as read from the FBI's and the Bureau of Justice Statistics' files, and the
 * table that sets them next to this record's counts.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { FbiComparison } from '@/components/FbiComparison'
import { FBI_FIRST_YEAR, FBI_LAST_YEAR, FBI_LATEST, FBI_SOURCES, FBI_YEARS, type FbiReportSource } from '@/lib/fbi-hate-crime'
import { explorePath } from '@/lib/filters'

const fbi = (year: number) => FBI_YEARS.find((y) => y.year === year)!
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)

describe('the FBI figures', () => {
  it('cover every year from 2000 to the latest, oldest first', () => {
    expect(FBI_FIRST_YEAR).toBe(2000)
    expect(FBI_YEARS.map((y) => y.year)).toEqual(range(2000, FBI_LAST_YEAR))
  })

  it('give each report figure its source, and none where no report could be read', () => {
    for (const y of FBI_YEARS) {
      expect(y.reportSource === null, String(y.year)).toBe(y.report === null)
      expect(y.agencies === null, String(y.year)).toBe(y.report === null)
      for (const n of [y.report ?? 0, y.agencies ?? 0, y.database, y.databaseMultiBias]) expect(Number.isInteger(n) && n >= 0, String(y.year)).toBe(true)
    }
    const from = (s: FbiReportSource | null) => FBI_YEARS.filter((y) => y.reportSource === s).map((y) => y.year)
    expect(from(null)).toEqual(range(2000, 2009))
    expect(from('bjs')).toEqual(range(2010, 2019))
    expect(from('fbi-revised')).toEqual([2021])
    expect(from('fbi')).toEqual([2020, ...range(2022, FBI_LAST_YEAR)])
    expect(FBI_YEARS.filter((y) => y.firstRelease).map((y) => y.year)).toEqual([2021])
  })

  it('are the figures read from the files', () => {
    // Some from each source, so a slip in editing them shows here.
    expect(fbi(2001).database).toBe(499)
    expect(fbi(2010)).toMatchObject({ report: 160, agencies: 14_977, database: 160 })
    expect(fbi(2016)).toMatchObject({ report: 307, agencies: 15_254, database: 310, databaseMultiBias: 5 })
    expect(fbi(2020)).toMatchObject({ report: 110, agencies: 15_138, database: 133 })
    expect(fbi(2021)).toMatchObject({ report: 152, agencies: 14_859, firstRelease: { report: 95, agencies: 11_834 }, database: 154 })
    expect(fbi(2023)).toMatchObject({ report: 236, agencies: 16_009, database: 252, databaseMultiBias: 32 })
    expect(FBI_LATEST).toMatchObject({ year: 2025, report: 205, agencies: 16_791, database: 209, databaseMultiBias: 23 })
  })
})

describe('the table', () => {
  const html = renderToStaticMarkup(
    createElement(FbiComparison, {
      records: [
        { year: 2016, n: 3 },
        { year: 2025, n: 1 },
      ],
    }),
  )
  const row = (year: number) => html.match(new RegExp(`<tr><th scope="row" class="tabular">${year}</th>.*?</tr>`))?.[0] ?? ''

  it('lists every year, newest first', () => {
    const years = [...html.matchAll(/<th scope="row" class="tabular">(\d{4})<\/th>/g)].map((m) => Number(m[1]))
    expect(years).toEqual(range(2000, FBI_LAST_YEAR).reverse())
  })

  it('opens Explore at the year from this record’s counts, and shows a zero without a link', () => {
    const href = explorePath({ from: '2016-01-01', to: '2016-12-31' }).replace(/&/g, '&amp;')
    expect(row(2016)).toMatch(new RegExp(`<a (?=[^>]*href="${href.replace(/[?]/g, '\\?')}")(?=[^>]*aria-label="3 records: 2016")[^>]*>3</a>`))
    expect(row(2025)).toContain('aria-label="1 record: 2025"')
    expect(row(2017)).toContain('<td class="num"><span class="text-muted">0</span></td>')
  })

  it('shows each year’s FBI figures, marking what could not be read and the revised year', () => {
    expect(row(2023)).toContain('<td class="num">236</td><td class="num">252</td><td class="num">16,009</td>')
    expect(row(2001)).toContain('<td class="num">499</td>')
    for (const y of range(2000, 2009)) expect(row(y).match(/not available/g), String(y)).toHaveLength(2)
    expect(html.match(/not available/g)).toHaveLength(20)
    expect(row(2021)).toContain('152<span class="block t-small text-muted">first report 95</span>')
    expect(row(2021)).toContain('14,859<span class="block t-small text-muted">first report 11,834</span>')
  })

  it('says what each column counts and names every source with its address', () => {
    expect(html).toContain('labelled backfill')
    expect(html).toContain('the FBI’s first report took only reports sent through its newer system, NIBRS, from 11,834 agencies, and counted 95.')
    expect(html).toContain('as of its data refresh of December 15, 2026')
    expect(html).toContain('lists 23 such incidents in 2025')
    expect(html).toContain('Sources, all read December 24, 2026:')
    for (const s of Object.values(FBI_SOURCES)) expect(html).toContain(`<a href="${s.url}">${s.name}</a>`)
  })
})
