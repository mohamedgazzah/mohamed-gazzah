/**
 * Police and state agencies that publish their own incident-level hate crime
 * files, listed beside the FBI's reports (/incidents/fbi). Their counts were
 * read from each agency's own file on AGENCY_FILES_READ_ON. They are not
 * added to the FBI's counts or this record's: the same agencies send their
 * incidents to the FBI, so most are already among the FBI's.
 */
export type AgencyFile = {
  agency: string
  dataset: string
  url: string
  /** The years the file covers. */
  years: string
  /** Rows with an anti-Muslim bias, as the file counts them. */
  count: number
  /** What the count counts, where it is not simply incidents. */
  counted: string
  /** What the file adds to the FBI's. */
  adds: string
}

export const AGENCY_FILES_READ_ON = '2026-12-24'

export const AGENCY_FILES: readonly AgencyFile[] = [
  {
    agency: 'California Department of Justice',
    dataset: 'OpenJustice, Hate Crime',
    url: 'https://openjustice.doj.ca.gov/data',
    years: '2001–2025',
    count: 640,
    counted: 'incidents whose most serious bias was anti-Islamic (Muslim)',
    adds: 'every California agency, with the county',
  },
  {
    agency: 'New York City Police Department',
    dataset: 'NYC Open Data, NYPD Hate Crimes',
    url: 'https://data.cityofnewyork.us/d/bqiq-cu78',
    years: '2019–2026',
    count: 178,
    counted: 'complaints labelled anti-Muslim (192 rows, one per arrest)',
    adds: 'the current year, the month and the precinct',
  },
  {
    agency: 'Montgomery County (Maryland) Police',
    dataset: 'dataMontgomery, MCPD Bias Incidents',
    url: 'https://data.montgomerycountymd.gov/d/7bhj-887p',
    years: '2016–2026',
    count: 69,
    counted: 'bias incidents with an anti-Islamic bias code',
    adds: 'the current year, the exact day, the district and the case’s status',
  },
  {
    agency: 'San Francisco Police Department',
    dataset: 'DataSF, Police Department Investigated Hate Crimes',
    url: 'https://data.sf.gov/d/huqr-9p9x',
    years: '2001–2026',
    count: 49,
    counted: 'incidents whose most serious bias was anti-Islamic (Muslim)',
    adds: 'the current year',
  },
  {
    agency: 'Metropolitan Police Department (Washington, D.C.)',
    dataset: 'Open Data DC, Bias Crime',
    url: 'https://maps2.dcgis.dc.gov/DCGIS/rest/services/DCGIS_DATA/Public_Safety_WebMercator/FeatureServer/7',
    years: '2012–2026',
    count: 31,
    counted: 'incidents whose targeted group was Muslim',
    adds: 'the current year, the exact day and the block',
  },
  {
    agency: 'Austin Police Department',
    dataset: 'City of Austin Open Data, Hate Crimes 2017–2026',
    url: 'https://datahub.austintexas.gov/d/t99n-5ib4',
    years: '2017–2026',
    count: 14,
    counted: 'incidents with an anti-Muslim bias, under four spellings',
    adds: 'the current year, the exact day and the ZIP code',
  },
  {
    agency: 'Bloomington (Indiana) Police Department',
    dataset: 'City of Bloomington Open Data, Hate Crimes',
    url: 'https://data.bloomington.in.gov/d/vzyb-ttns',
    years: '2016–2025',
    count: 1,
    counted: 'incident with an anti-Muslim bias',
    adds: 'the exact day',
  },
]

/** How closely two of the files agree with the FBI's, as compared when they were read. */
export const AGENCY_FILE_CHECKS = [
  'California’s file has 640 anti-Muslim incidents for 2001–2025; the FBI’s has 653 from California agencies for the same years (California gives only the most serious bias, which explains part of the gap).',
  'The NYPD’s file has 146 anti-Muslim complaints for 2019–2025; the FBI’s has 131 from the NYPD for the same years.',
]
