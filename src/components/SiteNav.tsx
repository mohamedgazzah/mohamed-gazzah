'use client'

import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useRef, useState, type ComponentProps } from 'react'
import { Logo } from './Logo'

const NAV = [
  { href: '/incidents', label: 'Incidents & data' },
  { href: '/methodology', label: 'Methodology' },
  { href: '/help', label: 'How can I help' },
  { href: '/about', label: 'About' },
]

type ReportLinkProps = Omit<ComponentProps<typeof Link>, 'href' | 'aria-current'>

/** The report form is the current page on /report, but not when it is the correction form there. */
function CurrentReportLink(props: ReportLinkProps) {
  const pathname = usePathname()
  const mode = useSearchParams().get('mode')
  return <Link href="/report" aria-current={pathname === '/report' && mode !== 'correction' ? 'page' : undefined} {...props} />
}

/**
 * "Report an incident". Pages built ahead of time do not know the query, so
 * they show the link unmarked until the page loads; none of them is /report.
 */
function ReportLink(props: ReportLinkProps) {
  return (
    <Suspense fallback={<Link href="/report" {...props} />}>
      <CurrentReportLink {...props} />
    </Suspense>
  )
}

/**
 * The logo, the four sections and the report button. Below 56rem the
 * sections fold into a menu behind a two-line button, a disclosure that
 * opens without JavaScript too. With it, the menu closes when a link in it is
 * chosen, on Escape, on a tap outside it, or when focus leaves it. The
 * current section is marked.
 */
export function SiteNav() {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDetailsElement>(null)

  const close = () => {
    if (menu.current) menu.current.open = false
  }
  // A menu opened before the script loaded stays open; pick up its state.
  useEffect(() => setOpen(menu.current?.open ?? false), [])
  // Another page (back and forward too) closes the menu; the first render is not another page.
  const shown = useRef(pathname)
  useEffect(() => {
    if (shown.current !== pathname && menu.current) menu.current.open = false
    shown.current = pathname
  }, [pathname])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !menu.current) return
      menu.current.open = false
      menu.current.querySelector('summary')?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  // Closes even when the link leads to the page already open (a filtered Explore view); focus moves to the page, not to nowhere.
  const choose = () => {
    close()
    document.getElementById('main')?.focus({ preventScroll: true })
  }
  const current = (href: string) => (pathname === href || pathname.startsWith(`${href}/`) ? 'page' : undefined)

  return (
    <>
      <Link href="/" className="brand" aria-label="The Record, home">
        <Logo />
      </Link>
      <nav aria-label="Main" className="site-nav">
        {NAV.map((n) => (
          <Link key={n.href} href={n.href} className="nav-link" aria-current={current(n.href)}>
            {n.label}
          </Link>
        ))}
        <ReportLink className="pill pill-primary">Report an incident</ReportLink>
      </nav>
      {open ? <div className="menu-scrim" aria-hidden="true" onClick={close} /> : null}
      <details
        ref={menu}
        className="site-menu"
        onToggle={(e) => setOpen(e.currentTarget.open)}
        onBlur={(e) => {
          // Tabbing on past the last link closes the menu rather than leaving it over the page.
          const next = e.relatedTarget as Node | null
          if (next && !e.currentTarget.contains(next)) e.currentTarget.open = false
        }}
      >
        {/* Named "Menu" open or closed; the expanded state says which. */}
        <summary className="menu-button">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="menu-open">
            <path d="M3 8.5H21M3 15.5H21" stroke="currentColor" strokeWidth="1.8" fill="none" />
          </svg>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="menu-close">
            <path d="M5.5 5.5L18.5 18.5M18.5 5.5L5.5 18.5" stroke="currentColor" strokeWidth="1.8" fill="none" />
          </svg>
          <span className="sr-only">Menu</span>
        </summary>
        <nav aria-label="Main" className="menu-sheet">
          <ul>
            {NAV.map((n) => (
              <li key={n.href}>
                <Link href={n.href} className="nav-link" aria-current={current(n.href)} onClick={choose}>
                  {n.label}
                </Link>
              </li>
            ))}
            <li>
              <ReportLink className="pill pill-primary" onClick={choose}>
                Report an incident
              </ReportLink>
            </li>
          </ul>
        </nav>
      </details>
    </>
  )
}
