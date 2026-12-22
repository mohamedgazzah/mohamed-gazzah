'use client'

import { useEffect, useRef, type ReactNode } from 'react'

/**
 * Arrow keys move between the counts of a table, in any direction, skipping
 * cells without a link. Only one column's links are Tab stops (the totals),
 * so a large cross-tab is not hundreds of Tab presses long; the others are
 * reached from there. Home and End go to the first and last count in the row.
 */
export function GridKeys({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onKey = (e: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return
      const cell = (e.target as HTMLElement).closest('td, th')
      const row = cell?.parentElement
      if (!cell || !(row instanceof HTMLTableRowElement) || !row.closest('tbody, tfoot')) return
      const rows = Array.from(el.querySelectorAll<HTMLTableRowElement>('tbody tr, tfoot tr'))
      let r = rows.indexOf(row)
      let c = Array.from(row.cells).indexOf(cell as HTMLTableCellElement)
      const linkAt = (ri: number, ci: number) => rows[ri]?.cells[ci]?.querySelector<HTMLElement>('a')
      let next: HTMLElement | null | undefined = null
      if (e.key === 'Home' || e.key === 'End') {
        const cells = Array.from(row.cells)
        const order = e.key === 'Home' ? cells : cells.reverse()
        next = order.map((x) => x.querySelector<HTMLElement>('a')).find(Boolean)
      } else {
        const [dr, dc] = e.key === 'ArrowDown' ? [1, 0] : e.key === 'ArrowUp' ? [-1, 0] : e.key === 'ArrowRight' ? [0, 1] : [0, -1]
        for (let i = 0; i < 400 && !next; i++) {
          r += dr
          c += dc
          if (r < 0 || r >= rows.length || c < 0 || c >= (rows[r]?.cells.length ?? 0)) break
          next = linkAt(r, c)
        }
      }
      if (next) {
        e.preventDefault()
        next.focus()
      }
    }
    el.addEventListener('keydown', onKey)
    return () => el.removeEventListener('keydown', onKey)
  }, [])
  return <div ref={ref}>{children}</div>
}
