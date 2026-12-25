'use client'

import { useEffect, useRef, type ReactNode } from 'react'

const ROWS = 'tbody tr, .record-list > li'

/**
 * Arrow-key navigation for data tables and record lists: ↑/↓ move between
 * rows, Home/End jump to the first or last row. Tab still works as normal.
 */
export function TableKeyboardNav({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const onKey = (e: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      const target = e.target as HTMLElement
      const row = target.closest(ROWS)
      if (!row) return
      const rows = Array.from(el.querySelectorAll<HTMLElement>(ROWS))
      const idx = rows.indexOf(row as HTMLElement)
      const next =
        e.key === 'ArrowDown' ? rows[idx + 1] : e.key === 'ArrowUp' ? rows[idx - 1] : e.key === 'Home' ? rows[0] : rows[rows.length - 1]
      const link = next?.querySelector<HTMLElement>('a, button')
      if (link) {
        e.preventDefault()
        link.focus()
      }
    }
    el.addEventListener('keydown', onKey)
    // Says the keys work from here on, so a test can wait for it. Until the page's script has run,
    // which can be a moment after the page has loaded, they scroll the page as they would without it.
    el.dataset.arrowKeys = ''
    return () => {
      el.removeEventListener('keydown', onKey)
      delete el.dataset.arrowKeys
    }
  }, [])
  return <div ref={ref}>{children}</div>
}
