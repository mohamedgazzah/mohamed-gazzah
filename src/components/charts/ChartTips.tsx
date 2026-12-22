'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState, type ReactNode } from 'react'

type Tip = { x: number; y: number; label: string; value: string; hint: string }

/**
 * One tooltip for every chart mark inside: any element with data-tip (the
 * label), data-tip-value (the number) and optionally data-tip-hint (what a
 * click does, on a muted line of its own). Hover and keyboard focus show the
 * same text. Tooltips only add convenience: every value is also in a label or
 * a table next to the chart. A plain link inside (a state on a map drawn in
 * SVG) opens without reloading the page, like a Next link.
 */
export function ChartTips({ children, className = '' }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const router = useRouter()

  function show(target: EventTarget | null, clientX?: number, clientY?: number) {
    const host = box.current
    const mark = target instanceof Element ? target.closest('[data-tip]') : null
    if (!host || !mark || !host.contains(mark)) return setTip(null)
    const frame = host.getBoundingClientRect()
    let x = clientX
    let y = clientY
    if (x === undefined || y === undefined) {
      const r = mark.getBoundingClientRect()
      x = r.left + r.width / 2
      y = r.top
    }
    // Keep the tooltip inside the chart.
    const left = Math.min(Math.max(x - frame.left, 70), frame.width - 70)
    setTip({
      x: left,
      y: y - frame.top,
      label: mark.getAttribute('data-tip') ?? '',
      value: mark.getAttribute('data-tip-value') ?? '',
      hint: mark.getAttribute('data-tip-hint') ?? '',
    })
  }

  return (
    <div
      ref={box}
      className={`relative ${className}`}
      onPointerMove={(e) => show(e.target, e.clientX, e.clientY)}
      onPointerLeave={() => setTip(null)}
      // A click navigates (a state, a city, a month): the old tooltip must not outlive it.
      onClick={(e) => {
        setTip(null)
        // Links that handled the click themselves (Next links, the state map's frame) and new-tab clicks are left alone.
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        const href = (e.target as Element).closest('a')?.getAttribute('href')
        if (!href?.startsWith('/')) return
        e.preventDefault()
        // Stay in place within a page (a state on Explore's map); start at the top of another.
        router.push(href, { scroll: new URL(href, window.location.href).pathname !== window.location.pathname })
      }}
      onFocus={(e) => show(e.target)}
      onBlur={() => setTip(null)}
    >
      {children}
      {tip ? (
        <div className="chart-tip" style={{ left: tip.x, top: tip.y }} aria-hidden="true">
          {tip.value ? <strong>{tip.value}</strong> : null}
          <span>{tip.label}</span>
          {tip.hint ? <span className="chart-tip-hint">{tip.hint}</span> : null}
        </div>
      ) : null}
    </div>
  )
}
