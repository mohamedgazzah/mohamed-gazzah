import Link from 'next/link'
import { TableKeyboardNav } from '@/components/TableKeyboardNav'
import type { SourceType } from '@/db/enums'
import { autoPublishedLabel } from '@/lib/auto-publish'
import type { DictionaryField } from '@/lib/dictionary'
import { incidentPath } from '@/lib/slug'
import type { ExportRow } from '@/lib/record-formats'

const NUMERIC = /^(integer|number)/

/** A cell as the downloads write it: lists joined with "; ", nested lists counted, timestamps to the minute. */
function cellText(f: DictionaryField, v: unknown): string {
  if (v === null || v === undefined) return ''
  if (Array.isArray(v)) {
    if (v.every((x) => x === null || typeof x !== 'object')) return v.map((x) => String(x ?? '')).join('; ')
    return `${v.length} ${v.length === 1 ? 'entry' : 'entries'}`
  }
  if (typeof v === 'object') return JSON.stringify(v)
  if (typeof v === 'string' && /datetime|timestamp/.test(f.type)) return v.replace('T', ' ').replace(/:\d{2}(\.\d+)?Z$/, ' UTC')
  return String(v)
}

/**
 * The records with the chosen columns (`fields=`), one column per field,
 * named as in the data dictionary and holding the values the downloads hold
 * (nested lists such as `sources` are counted here and written in full in the
 * downloads). The record's id (or its title, or the first column) opens it.
 */
export function RecordGrid({ fields, rows, caption }: { fields: readonly DictionaryField[]; rows: readonly ExportRow[]; caption: string }) {
  // The id opens the record, else the title, else the first column: every row has a way in.
  const linkColumn = ['id', 'title'].find((c) => fields.some((f) => f.column === c)) ?? fields[0]?.column
  return (
    <TableKeyboardNav>
      <div className="table-scroll" role="region" aria-label={caption} tabIndex={0}>
        <table className="data-table record-grid">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {fields.map((f) => (
                <th key={f.column} scope="col" className={NUMERIC.test(f.type) ? 'num' : undefined}>
                  <code>{f.column}</code>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const href = incidentPath(String(r.id), String(r.slug))
              return (
                <tr key={String(r.id)} data-record-id={String(r.id)}>
                  {fields.map((f) => {
                    const text = cellText(f, r[f.column])
                    const linked = f.column === linkColumn
                    return (
                      <td key={f.column} className={NUMERIC.test(f.type) ? 'num' : f.column === 'summary' ? 'grid-long' : undefined}>
                        {linked ? <Link href={href}>{text || String(r.id)}</Link> : text}
                        {linked && r.auto_published === true ? (
                          <span className="mt-1 block text-xs whitespace-normal">{autoPublishedLabel(Array.isArray(r.source_types) ? (r.source_types as SourceType[]) : null)}</span>
                        ) : null}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </TableKeyboardNav>
  )
}
