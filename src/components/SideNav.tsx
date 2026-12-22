'use client'

import { useEffect, useState } from 'react'

/** The id in `order` that is `el` itself or the closest element around it. */
function sectionOf(el: Element | null, order: string[]): string | null {
  for (let n = el; n; n = n.parentElement) if (n.id && order.includes(n.id)) return n.id
  return null
}

/**
 * The section being read: the last one whose top has passed a line a third of
 * the way down the screen. At the end of the page the last section counts,
 * even when its heading never reaches the line. After a jump to an anchor (a
 * deep link, a contents entry, a badge's definition) the section holding the
 * anchor counts until the reader scrolls on by a third of a screen, so the
 * contents and the highlighted row never disagree.
 */
function useCurrentSection(ids: string[]) {
  const [current, setCurrent] = useState<string | null>(null)
  const key = ids.join(' ')
  useEffect(() => {
    const order = key.split(' ')
    let frame = 0
    let pin: { id: string; y: number; at: number } | null = null
    const pinHash = () => {
      const hash = decodeURIComponent(location.hash.slice(1))
      const id = hash ? sectionOf(document.getElementById(hash), order) : null
      pin = id ? { id, y: window.scrollY, at: performance.now() } : null
    }
    const update = () => {
      frame = 0
      if (pin) {
        // The jump can still settle for a moment (late layout); after that, scrolling on releases the pin.
        if (performance.now() - pin.at < 500) pin.y = window.scrollY
        else if (Math.abs(window.scrollY - pin.y) > window.innerHeight / 3) pin = null
      }
      if (pin) {
        setCurrent(pin.id)
        return
      }
      const line = Math.max(window.innerHeight * 0.35, 140)
      let found: string | null = null
      for (const id of order) {
        const el = document.getElementById(id)
        if (!el) continue
        if (el.getBoundingClientRect().top > line) break
        found = id
      }
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2
      const last = order.at(-1)
      if (atEnd && last && document.getElementById(last)) found = last
      setCurrent(found)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }
    const onHash = () => {
      pinHash()
      schedule()
    }
    // A link to the anchor already in the address scrolls again but fires no hashchange.
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('a[href^="#"]')) requestAnimationFrame(onHash)
    }
    pinHash()
    update()
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    window.addEventListener('hashchange', onHash)
    document.addEventListener('click', onClick)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('hashchange', onHash)
      document.removeEventListener('click', onClick)
    }
  }, [key])
  return current
}

/**
 * "On this page": the sections of a long page, beside it on wide screens
 * (where it stays in view) and above it on phones. The section being read
 * is marked, the first one until another is reached. Without JavaScript it
 * is a plain list of links.
 */
export function SideNav({ items, label = 'On this page' }: { items: readonly { id: string; title: string }[]; label?: string }) {
  const current = useCurrentSection(items.map((i) => i.id)) ?? items[0]?.id ?? null
  return (
    <nav aria-label={label} className="col side-nav">
      {items.map((it) => (
        <a key={it.id} href={`#${it.id}`} aria-current={current === it.id ? 'location' : undefined}>
          {it.title}
        </a>
      ))}
    </nav>
  )
}
