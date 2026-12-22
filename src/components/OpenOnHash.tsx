'use client'

import { useEffect } from 'react'

/**
 * Opens the <details> with this id when a link points at it, or at anything
 * inside it whose id starts with `prefix`, or when the page is opened at such
 * an address, so "Cite this record" or a field's link lands on the open text
 * rather than on a closed box.
 */
export function OpenOnHash({ id, prefix }: { id: string; prefix?: string }) {
  useEffect(() => {
    const wanted = (hash: string) => hash === `#${id}` || (!!prefix && hash.startsWith(`#${prefix}`))
    const open = (hash: string) => {
      const el = document.getElementById(id)
      if (!(el instanceof HTMLDetailsElement)) return
      const target = hash.length > 1 ? document.getElementById(decodeURIComponent(hash.slice(1))) : null
      if (hash === `#${id}` || (target && el.contains(target))) {
        el.open = true
        if (target && target !== el) requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }))
      }
    }
    const onHash = () => {
      if (wanted(location.hash)) open(location.hash)
    }
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href^="#"]')
      const hash = a?.getAttribute('href') ?? ''
      if (wanted(hash)) open(hash)
    }
    onHash()
    window.addEventListener('hashchange', onHash)
    document.addEventListener('click', onClick)
    return () => {
      window.removeEventListener('hashchange', onHash)
      document.removeEventListener('click', onClick)
    }
  }, [id, prefix])
  return null
}
