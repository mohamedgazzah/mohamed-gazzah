import Link from 'next/link'
import { formatNumber, plural } from '@/lib/format'
import { GridKeys } from './GridKeys'

export type CountCell = { n: number; href: string | null }
export type CountRow = { key: string; label: string; partial?: boolean; cells: CountCell[] }

/**
 * Counts in a table: a row per value, a column per value of a second field
 * (or one column), and a total row. Every count above zero links to the
 * records it counts. The `tabColumn` column's links are Tab stops; the arrow
 * keys reach the rest (GridKeys). Wide tables scroll sideways with their row
 * names kept in view.
 */
export function CountTable({
  caption,
  corner,
  columns,
  rows,
  total,
  tabColumn,
  totalColumn,
  noun = 'record',
}: {
  caption: string
  corner: string
  columns: { key: string; label: string; partial?: boolean }[]
  rows: CountRow[]
  total?: CountRow
  /** The column (0-based, among the counts) whose links are Tab stops. */
  tabColumn: number
  /** The column of totals, set in bold. */
  totalColumn?: number
  noun?: string
}) {
  const cell = (c: CountCell, j: number, rowLabel: string, bold: boolean) => {
    const text = formatNumber(c.n)
    const cls = `num${bold ? ' font-semibold' : ''}${c.n === 0 ? ' text-muted' : ''}`
    return (
      <td key={j} className={cls}>
        {c.href && c.n > 0 ? (
          <Link
            href={c.href}
            prefetch={false}
            tabIndex={j === tabColumn ? undefined : -1}
            // Read as "3 records: Michigan, 2026", the count first, as it is seen.
            aria-label={`${plural(c.n, noun)}: ${rowLabel}${columns.length > 1 ? `, ${columns[j]!.label}` : ''}`}
            className="count-link"
          >
            {text}
          </Link>
        ) : (
          text
        )}
      </td>
    )
  }
  return (
    <GridKeys>
      <div className="table-scroll count-scroll" role="region" aria-label={caption} tabIndex={0}>
        <table className="data-table count-table">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" className="count-corner">
                {corner}
              </th>
              {columns.map((c) => (
                <th key={c.key} scope="col" className="num">
                  {c.label}
                  {c.partial ? '*' : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">
                  {r.label}
                  {r.partial ? '*' : ''}
                </th>
                {r.cells.map((c, j) => cell(c, j, r.label, j === totalColumn))}
              </tr>
            ))}
          </tbody>
          {total ? (
            <tfoot>
              <tr>
                <th scope="row">{total.label}</th>
                {total.cells.map((c, j) => cell(c, j, total.label, true))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
    </GridKeys>
  )
}
