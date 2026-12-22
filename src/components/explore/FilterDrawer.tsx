'use client'

import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'

type Sheet = { open: boolean; setOpen: (open: boolean) => void; button: RefObject<HTMLButtonElement | null> }
const SheetContext = createContext<Sheet | null>(null)

/** Shares the sheet's state between its button (in the filter row) and the sheet itself. */
export function FilterSheet({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return <SheetContext value={{ open, setOpen, button }}>{children}</SheetContext>
}

function useSheet(): Sheet {
  const sheet = useContext(SheetContext)
  if (!sheet) throw new Error('FilterDrawer needs a <FilterSheet> around it')
  return sheet
}

/** "More filters": opens the sheet with the rest of the filters, and counts those set in it. */
export function FilterSheetButton({ activeCount }: { activeCount: number }) {
  const { open, setOpen, button } = useSheet()
  return (
    <button
      ref={button}
      type="button"
      className="col f-more filter-sheet-button pill pill-outline"
      aria-expanded={open}
      aria-controls="filters"
      onClick={() => setOpen(true)}
    >
      More filters{activeCount ? ` (${activeCount})` : ''}
    </button>
  )
}

/**
 * The rest of the filters, in a sheet that opens from the side (from the
 * bottom on phones) over the page. Without JavaScript the sheet's form is
 * shown in the page instead and the button is hidden (see the <noscript>
 * style), so every filter still works.
 */
export function FilterDrawer({ children }: { children: ReactNode }) {
  const { open, setOpen, button } = useSheet()
  const panelRef = useRef<HTMLDivElement>(null)
  const scrimRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const panel = panelRef.current
    if (!open || !panel) return
    // A modal sheet: the rest of the page is inert while it is open, so Tab and screen readers stay
    // inside it. That is every sibling of the sheet and of each of its ancestors, except the scrim.
    const inert: HTMLElement[] = []
    for (let el: HTMLElement = panel; el.parentElement && el !== document.body; el = el.parentElement) {
      for (const other of el.parentElement.children) {
        if (other !== el && other !== scrimRef.current && other instanceof HTMLElement && !other.inert) {
          other.inert = true
          inert.push(other)
        }
      }
    }
    panel.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
      for (const el of inert) el.inert = false
      // However it was closed (Close, Escape, the scrim), focus goes back to the button that opened it.
      button.current?.focus()
    }
  }, [open, setOpen, button])

  return (
    <>
      <noscript>
        <style>{`.filter-panel{display:block !important;position:static !important;inset:auto !important;width:auto !important;max-height:none !important;border:0 !important;padding:0 !important}.filter-sheet-button{display:none !important}`}</style>
      </noscript>
      {open ? <div ref={scrimRef} className="sheet-scrim" aria-hidden="true" onClick={() => setOpen(false)} /> : null}
      <div
        ref={panelRef}
        id="filters"
        data-open={open}
        role={open ? 'dialog' : undefined}
        aria-modal={open ? true : undefined}
        aria-labelledby={open ? 'filters-title' : undefined}
        className="filter-panel"
      >
        <div className="sheet-head">
          <h2 id="filters-title" className="t-count">
            More filters
          </h2>
          {open ? (
            <button type="button" className="link link-sm" data-autofocus onClick={() => setOpen(false)}>
              Close
            </button>
          ) : null}
        </div>
        {children}
      </div>
    </>
  )
}
