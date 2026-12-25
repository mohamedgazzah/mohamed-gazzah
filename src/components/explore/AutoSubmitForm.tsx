'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, type ReactNode } from 'react'

// The field that changed, so the new page can put focus back on it (the form is rebuilt for new filters).
let refocus: { name: string; at: number } | null = null

/** A query string from a form: empty fields left out, as the browser would send them minus the blanks. */
function queryOf(form: HTMLFormElement): string {
  const params = new URLSearchParams()
  for (const [k, v] of new FormData(form)) {
    if (typeof v === 'string' && v !== '') params.append(k, v)
  }
  return params.toString()
}

/**
 * A GET form to /incidents (or `action`) that applies itself: choosing in one of its
 * selects (except "Custom range", which opens the two date fields) shows the
 * new results at once, without reloading the page, and focus stays on the
 * select. Without JavaScript it is an ordinary form with an Apply button.
 */
export function AutoSubmitForm({
  children,
  className,
  label,
  role,
  action = '/incidents',
}: {
  children: ReactNode
  className?: string
  label: string
  role?: string
  /** The page the form shows: the records, or the FBI's reports (/incidents/fbi). */
  action?: string
}) {
  const router = useRouter()
  const ref = useRef<HTMLFormElement>(null)

  useEffect(() => {
    if (!refocus || Date.now() - refocus.at > 10_000) return
    const el = ref.current?.querySelector<HTMLElement>(`[name="${refocus.name}"]:not([type="hidden"])`)
    if (!el) return
    refocus = null
    el.focus({ preventScroll: true })
  }, [])

  const go = (form: HTMLFormElement, name: string) => {
    refocus = { name, at: Date.now() }
    const qs = queryOf(form)
    router.push(qs ? `${action}?${qs}` : action, { scroll: false })
  }

  return (
    <form
      ref={ref}
      method="get"
      action={action}
      className={className}
      aria-label={label}
      role={role}
      onChange={(e) => {
        const t = e.target
        if (!(t instanceof HTMLSelectElement)) return
        if (t.name === 'when' && t.value === 'custom') return
        go(e.currentTarget, t.name)
      }}
      onSubmit={(e) => {
        e.preventDefault()
        const active = document.activeElement
        go(e.currentTarget, active instanceof HTMLInputElement || active instanceof HTMLSelectElement ? active.name : 'when')
      }}
    >
      {children}
    </form>
  )
}
