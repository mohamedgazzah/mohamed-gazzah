/**
 * Excel workbooks (.xlsx, Office Open XML SpreadsheetML), written directly:
 * each sheet's first row is a bold header that stays in view with a filter
 * on it, dates are real dates, numbers are numbers, and columns are sized to
 * their contents. Text is stored as inline strings, which Excel never reads
 * as a formula, so a value such as "=1+1" stays text.
 */
import { zip } from './zip'

/** A date (YYYY-MM-DD) shown as a date. */
export type XlsxDate = { date: string }
export type XlsxCell = string | number | boolean | null | undefined | XlsxDate

export type XlsxSheet = {
  name: string
  rows: readonly (readonly XlsxCell[])[]
  /** First row is a header: bold, frozen, with a filter. */
  header?: boolean
  /** Columns (0-based) whose text wraps, at a fixed width. */
  wrap?: readonly number[]
}

/** Excel's cell limit; longer text is cut and the workbook says so on its first sheet's caller. */
export const MAX_CELL_TEXT = 32767

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

// Characters XML 1.0 cannot carry (control characters, lone surrogates, U+FFFE/U+FFFF).
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

export function xmlText(s: string): string {
  return s.replace(INVALID_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** A (1-based) column number as letters: 1 → A, 27 → AA. */
export function columnName(n: number): string {
  let s = ''
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26)) s = String.fromCharCode(65 + ((x - 1) % 26)) + s
  return s
}

/** Days since Excel's epoch (1899-12-30) for a calendar date. */
export function excelDate(iso: string): number {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return (Date.UTC(y!, m! - 1, d!) - Date.UTC(1899, 11, 30)) / 86_400_000
}

const isDate = (v: XlsxCell): v is XlsxDate => typeof v === 'object' && v !== null && 'date' in v

/** A valid, unique sheet name: at most 31 characters, none of []:*?/\ . */
function sheetNames(names: readonly string[]): string[] {
  const used = new Set<string>()
  return names.map((raw, i) => {
    let base = raw.replace(/[[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || `Sheet${i + 1}`
    let name = base
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - String(n).length - 1)} ${n}`
    used.add(name.toLowerCase())
    base = name
    return base
  })
}

// Styles: 0 plain, 1 bold header, 2 date, 3 wrapped text, 4 bold wrapped.
const STYLES = `${XML_HEAD}<styleSheet xmlns="${NS}">
<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="5">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

function cellXml(ref: string, v: XlsxCell, style: number): string {
  const s = style ? ` s="${style}"` : ''
  if (v === null || v === undefined || v === '') return ''
  if (typeof v === 'number') return Number.isFinite(v) ? `<c r="${ref}"${s}><v>${v}</v></c>` : ''
  if (typeof v === 'boolean') return `<c r="${ref}"${s} t="b"><v>${v ? 1 : 0}</v></c>`
  if (isDate(v)) return /^\d{4}-\d{2}-\d{2}/.test(v.date) ? `<c r="${ref}" s="${style === 1 ? 1 : 2}"><v>${excelDate(v.date)}</v></c>` : ''
  const text = v.length > MAX_CELL_TEXT ? `${v.slice(0, MAX_CELL_TEXT - 1)}…` : v
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xmlText(text)}</t></is></c>`
}

/** How wide a column should be, in characters: its longest line, between 6 and 60 (wrapped columns: 60). */
function widths(sheet: XlsxSheet, columns: number): number[] {
  return Array.from({ length: columns }, (_, j) => {
    if (sheet.wrap?.includes(j)) return 60
    let w = 6
    for (const row of sheet.rows) {
      const v = row[j]
      const len = v === null || v === undefined ? 0 : isDate(v) ? 10 : typeof v === 'string' ? Math.max(...v.split('\n').map((l) => l.length)) : String(v).length
      if (len > w) w = len
      if (w >= 60) break
    }
    return Math.min(60, w + 2)
  })
}

function sheetXml(sheet: XlsxSheet): string {
  const columns = Math.max(1, ...sheet.rows.map((r) => r.length))
  const last = `${columnName(columns)}${Math.max(1, sheet.rows.length)}`
  const body = sheet.rows
    .map((row, i) => {
      const header = sheet.header && i === 0
      const cells = row
        .map((v, j) => cellXml(`${columnName(j + 1)}${i + 1}`, v, sheet.wrap?.includes(j) ? (header ? 4 : 3) : header ? 1 : 0))
        .join('')
      return `<row r="${i + 1}">${cells}</row>`
    })
    .join('')
  const pane = sheet.header
    ? '<sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView>'
    : '<sheetView workbookViewId="0"/>'
  const cols = widths(sheet, columns)
    .map((w, j) => `<col min="${j + 1}" max="${j + 1}" width="${w}" customWidth="1"/>`)
    .join('')
  const filter = sheet.header && sheet.rows.length > 1 ? `<autoFilter ref="A1:${last}"/>` : ''
  return `${XML_HEAD}<worksheet xmlns="${NS}" xmlns:r="${REL_NS}"><dimension ref="A1:${last}"/><sheetViews>${pane}</sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${body}</sheetData>${filter}</worksheet>`
}

/** A workbook of the given sheets, as the bytes of an .xlsx file. */
export function xlsx(sheets: readonly XlsxSheet[], meta: { title: string; creator: string; created: Date }): Uint8Array {
  const names = sheetNames(sheets.map((s) => s.name))
  const quoted = (name: string) => `'${name.replace(/'/g, "''")}'`
  const filters = sheets
    .map((s, i) => {
      if (!s.header || s.rows.length < 2) return ''
      const columns = Math.max(1, ...s.rows.map((r) => r.length))
      return `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${xmlText(`${quoted(names[i]!)}!$A$1:$${columnName(columns)}$${s.rows.length}`)}</definedName>`
    })
    .join('')
  const workbook = `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL_NS}"><bookViews><workbookView/></bookViews><sheets>${names
    .map((n, i) => `<sheet name="${xmlText(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('')}</sheets>${filters ? `<definedNames>${filters}</definedNames>` : ''}</workbook>`
  const workbookRels = `${XML_HEAD}<Relationships xmlns="${PKG_REL}">${sheets
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`
  const contentTypes = `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`
  const rootRels = `${XML_HEAD}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${PKG_REL}/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`
  const created = meta.created.toISOString().replace(/\.\d{3}Z$/, 'Z')
  const core = `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xmlText(meta.title)}</dc:title><dc:creator>${xmlText(meta.creator)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${created}</dcterms:modified></cp:coreProperties>`
  return zip(
    [
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'docProps/core.xml', data: core },
      { name: 'xl/workbook.xml', data: workbook },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
      { name: 'xl/styles.xml', data: STYLES },
      ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) })),
    ],
    meta.created,
  )
}
