/**
 * The FBI's yearly counts of anti-Muslim hate crime, shown on /methodology
 * next to this record's own counts (DECISIONS.md, item 109).
 *
 * The FBI's category is "Anti-Islamic (Muslim)". It publishes two counts of
 * it a year, and both are here:
 *
 * - `report`: incidents whose one bias was anti-Islamic, in Table 1 of the
 *   FBI's annual Hate Crime Statistics, with the agencies that took part from
 *   the same report. 2020 and 2022 on come from the FBI's own files, 2021 from
 *   its supplemental report of March 2023 (the first release is kept in
 *   `firstRelease`), and 2010 to 2019 from the Bureau of Justice Statistics,
 *   which republished the FBI's figures. The FBI's copies of its 2000 to 2009
 *   reports could not be read (they refuse automated readers, and the project
 *   does not get around that), so those years have no report figure.
 * - `database`: the same count in the FBI's Crime Data Explorer as of
 *   FBI_DATABASE_AS_OF, read from
 *   https://cde.ucr.cjis.gov/LATEST/hate-crime/national/24?from=01-YYYY&to=12-YYYY&type=totals
 *   (24 is the FBI's code for the bias). The FBI says its report and its
 *   database differ because of their methods: figures must pass the FBI's data
 *   quality reviews to appear in the report's tables.
 *
 * Every figure was read from those files on FBI_READ_ON, and read a second
 * time, independently, from fresh copies; none is estimated or taken from
 * anywhere else. Incidents with more than one bias are in neither count.
 */

export type FbiReportSource = 'fbi' | 'fbi-revised' | 'bjs'

export type FbiYear = {
  year: number
  /** Incidents whose one bias was anti-Islamic (Muslim), in the annual report's Table 1; null where no official copy could be read. */
  report: number | null
  /** Where `report` and `agencies` come from. */
  reportSource: FbiReportSource | null
  /** Law enforcement agencies that sent the FBI hate crime data for the year (1 to 12 months, including agencies that reported none). */
  agencies: number | null
  /** The first release, for a year the FBI later revised. */
  firstRelease: { report: number; agencies: number } | null
  /** The `report` count in the FBI's Crime Data Explorer, as of FBI_DATABASE_AS_OF. */
  database: number
  /** Incidents with more than one bias, one of them anti-Islamic, in the same database: in neither count. */
  databaseMultiBias: number
}

/** The day the Crime Data Explorer's data were last refreshed when they were read. */
export const FBI_DATABASE_AS_OF = '2026-12-15'
/** The day every figure here was read. */
export const FBI_READ_ON = '2026-12-24'

export const FBI_SOURCES: Record<FbiReportSource | 'database', { name: string; detail: string; url: string }> = {
  fbi: {
    name: 'FBI, Hate Crime Statistics',
    detail: 'the annual reports for 2020 and 2022 to 2025: Table 1 and the table of participating agencies, from the Crime Data Explorer’s downloads',
    url: 'https://cde.ucr.cjis.gov/LATEST/webapp/#/pages/downloads',
  },
  'fbi-revised': {
    name: 'FBI, Supplemental Hate Crime Statistics, 2021',
    detail: 'March 2023: Table 1A and the agencies the report reflects, from the Crime Data Explorer’s downloads',
    url: 'https://cde.ucr.cjis.gov/LATEST/webapp/#/pages/downloads',
  },
  bjs: {
    name: 'Bureau of Justice Statistics, Hate Crime Recorded by Law Enforcement, 2010–2019',
    detail: 'NCJ 301554, September 2021: appendix table 1 and table 2, which give the FBI’s figures',
    url: 'https://bjs.ojp.gov/library/publications/hate-crime-recorded-law-enforcement-2010-2019',
  },
  database: {
    name: 'FBI, Crime Data Explorer',
    detail: 'hate crime, national, anti-Islamic (Muslim), each year from 2000',
    url: 'https://cde.ucr.cjis.gov/LATEST/webapp/#/pages/explorer/crime/hate-crime',
  },
}

const early = (year: number, database: number, databaseMultiBias: number): FbiYear => ({
  year,
  report: null,
  reportSource: null,
  agencies: null,
  firstRelease: null,
  database,
  databaseMultiBias,
})

const published = (year: number, source: FbiReportSource, report: number, agencies: number, database: number, databaseMultiBias: number): FbiYear => ({
  year,
  report,
  reportSource: source,
  agencies,
  firstRelease: null,
  database,
  databaseMultiBias,
})

/** 2000 to 2025, oldest first. */
export const FBI_YEARS: readonly FbiYear[] = [
  early(2000, 29, 0),
  early(2001, 499, 0),
  early(2002, 156, 0),
  early(2003, 148, 1),
  early(2004, 158, 0),
  early(2005, 138, 0),
  early(2006, 156, 0),
  early(2007, 115, 0),
  early(2008, 105, 0),
  early(2009, 107, 0),
  published(2010, 'bjs', 160, 14_977, 160, 0),
  published(2011, 'bjs', 157, 14_575, 162, 1),
  published(2012, 'bjs', 130, 13_022, 148, 1),
  published(2013, 'bjs', 135, 15_016, 138, 2),
  published(2014, 'bjs', 154, 15_494, 156, 0),
  published(2015, 'bjs', 257, 14_997, 258, 0),
  published(2016, 'bjs', 307, 15_254, 310, 5),
  published(2017, 'bjs', 273, 16_149, 278, 6),
  published(2018, 'bjs', 188, 16_039, 192, 6),
  published(2019, 'bjs', 176, 15_588, 185, 32),
  published(2020, 'fbi', 110, 15_138, 133, 33),
  // The first report took only reports sent through the FBI's newer system (NIBRS); the supplemental one added the rest.
  { ...published(2021, 'fbi-revised', 152, 14_859, 154, 10), firstRelease: { report: 95, agencies: 11_834 } },
  published(2022, 'fbi', 158, 14_631, 157, 19),
  published(2023, 'fbi', 236, 16_009, 252, 32),
  published(2024, 'fbi', 228, 16_419, 232, 29),
  published(2025, 'fbi', 205, 16_791, 209, 23),
]

export const FBI_FIRST_YEAR = FBI_YEARS[0]!.year
export const FBI_LAST_YEAR = FBI_YEARS[FBI_YEARS.length - 1]!.year

const last = FBI_YEARS[FBI_YEARS.length - 1]!
// A year is added from its annual report, so the latest year always has one: the methodology page quotes it.
if (last.report === null || last.agencies === null) throw new Error(`The FBI's ${last.year} figures need the annual report's count and agencies.`)
/** The latest year the FBI has published, with its report figures. */
export const FBI_LATEST = last as FbiYear & { report: number; agencies: number }
