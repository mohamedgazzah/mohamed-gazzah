// Builds the data of the FBI layer (/incidents/fbi) from the FBI's
// incident-level hate crime file: every incident whose biases include
// "Anti-Islamic (Muslim)", with all of the FBI's columns, as published.
// Run when the FBI publishes a new file:
//
//   1. On the Crime Data Explorer's downloads page
//      (https://cde.ucr.cjis.gov/LATEST/webapp/#/pages/downloads), download
//      "Hate Crime" (hate_crime.zip) into a new, empty folder and unzip it there.
//   2. node scripts/build-fbi.mjs <hate_crime.csv> --zip <hate_crime.zip> \
//        --modified <the zip's date on the FBI's server, YYYY-MM-DD> \
//        --file-date <hate_crime.csv's date inside the zip, YYYY-MM-DD> \
//        --read-on <the day it was downloaded, YYYY-MM-DD>
//
// Writes src/data/fbi-anti-muslim.json. The output is committed, so builds
// and tests never depend on this script or on the FBI's site.
//
// Text columns are stored as indexes into a list of their values (the file
// repeats agency names, states and offenses thousands of times); numbers as
// numbers; the FBI's NULL as null. Nothing is renamed, corrected or dropped:
// Nebraska keeps the FBI's code NB and federal agencies FS, and the site maps
// them when it reads the file (src/lib/fbi-rows.ts).
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'

const BIAS = 'Anti-Islamic (Muslim)'
const COLUMNS = [
  'incident_id',
  'data_year',
  'ori',
  'pug_agency_name',
  'pub_agency_unit',
  'agency_type_name',
  'state_abbr',
  'state_name',
  'division_name',
  'region_name',
  'population_group_code',
  'population_group_description',
  'incident_date',
  'adult_victim_count',
  'juvenile_victim_count',
  'total_offender_count',
  'adult_offender_count',
  'juvenile_offender_count',
  'offender_race',
  'offender_ethnicity',
  'victim_count',
  'offense_name',
  'total_individual_victims',
  'location_name',
  'bias_desc',
  'victim_types',
  'multiple_offense',
  'multiple_bias',
]
const NUMBERS = new Set([
  'incident_id',
  'data_year',
  'adult_victim_count',
  'juvenile_victim_count',
  'total_offender_count',
  'adult_offender_count',
  'juvenile_offender_count',
  'victim_count',
  'total_individual_victims',
])
/** Stored as written: nearly every value is different. */
const RAW_TEXT = new Set(['incident_date'])

function args(argv) {
  const [csv, ...rest] = argv
  const flags = {}
  for (let i = 0; i < rest.length; i += 2) {
    if (!rest[i]?.startsWith('--') || rest[i + 1] === undefined) throw new Error(`Unexpected argument: ${rest[i]}`)
    flags[rest[i].slice(2)] = rest[i + 1]
  }
  for (const k of ['zip', 'modified', 'file-date', 'read-on']) if (!flags[k]) throw new Error(`Missing --${k}`)
  for (const k of ['modified', 'file-date', 'read-on']) if (!/^\d{4}-\d{2}-\d{2}$/.test(flags[k])) throw new Error(`--${k} must be YYYY-MM-DD`)
  if (!csv)
    throw new Error(
      'Usage: node scripts/build-fbi.mjs <hate_crime.csv> --zip <hate_crime.zip> --modified YYYY-MM-DD --file-date YYYY-MM-DD --read-on YYYY-MM-DD',
    )
  return { csv, ...flags }
}

/** RFC 4180 rows from CSV text: quoted fields may hold commas, quotes ("") and line breaks. */
function* csvRows(text) {
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      yield row
      row = []
      field = ''
    } else field += c
  }
  if (field || row.length) {
    row.push(field)
    yield row
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

const opts = args(process.argv.slice(2))
const bytes = readFileSync(opts.csv)
const rows = csvRows(bytes.toString('utf8').replace(/^\uFEFF/, ''))
const header = rows.next().value
if (JSON.stringify(header) !== JSON.stringify(COLUMNS)) throw new Error(`The FBI's columns have changed:\n${header.join(',')}`)

const dicts = Object.fromEntries(COLUMNS.filter((c) => !NUMBERS.has(c) && !RAW_TEXT.has(c)).map((c) => [c, new Map()]))
const out = []
const ids = new Set()
let inFile = 0
for (const r of rows) {
  if (r.length === 1 && r[0] === '') continue
  if (r.length !== COLUMNS.length) throw new Error(`Row ${inFile + 2} has ${r.length} fields, not ${COLUMNS.length}`)
  inFile++
  const bias = r[COLUMNS.indexOf('bias_desc')].split(';')
  if (!bias.includes(BIAS)) continue
  const values = COLUMNS.map((c, i) => {
    const v = r[i]
    if (v === 'NULL') return null
    if (NUMBERS.has(c)) {
      if (!/^\d+$/.test(v)) throw new Error(`${c} is not a whole number in incident ${r[0]}: ${v}`)
      return Number(v)
    }
    if (RAW_TEXT.has(c)) return v
    const dict = dicts[c]
    if (!dict.has(v)) dict.set(v, dict.size)
    return dict.get(v)
  })
  const id = values[0]
  if (ids.has(id)) throw new Error(`Incident ${id} appears twice`)
  ids.add(id)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values[COLUMNS.indexOf('incident_date')] ?? '')) throw new Error(`Incident ${id} has no full date`)
  out.push(values)
}
// Oldest first, as the FBI's years run; ties by the FBI's incident number.
const yearAt = COLUMNS.indexOf('data_year')
const dateAt = COLUMNS.indexOf('incident_date')
out.sort((a, b) => a[yearAt] - b[yearAt] || a[dateAt].localeCompare(b[dateAt]) || a[0] - b[0])

const years = out.map((v) => v[yearAt])
const data = {
  about: {
    source: 'FBI, Crime Data Explorer: Hate Crime, incident-level data (hate_crime.zip)',
    url: 'https://cde.ucr.cjis.gov/LATEST/webapp/#/pages/downloads',
    file: 'hate_crime.csv',
    fileSha256: sha256(bytes),
    zipSha256: sha256(readFileSync(opts.zip)),
    modified: opts.modified,
    fileDate: opts['file-date'],
    readOn: opts['read-on'],
    rowsInFile: inFile,
    bias: BIAS,
    rows: out.length,
    firstYear: Math.min(...years),
    lastYear: Math.max(...years),
  },
  columns: COLUMNS,
  text: Object.fromEntries(Object.entries(dicts).map(([c, m]) => [c, [...m.keys()]])),
  rows: out,
}
mkdirSync('src/data', { recursive: true })
const json = JSON.stringify(data)
writeFileSync('src/data/fbi-anti-muslim.json', `${json}\n`)
console.log(`${out.length} of ${inFile} incidents, ${data.about.firstYear}–${data.about.lastYear}; ${(json.length / 1024).toFixed(0)} KB`)
