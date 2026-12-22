'use client'

import { useEffect, useState } from 'react'

type Theme = 'system' | 'light' | 'dark'

/** Runs before first paint (in <head>), so a saved theme never flashes. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('theme');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}`

const OPTIONS: { value: Theme; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/**
 * The footer's theme switch. Without JavaScript it could not change anything,
 * so it keeps its place but stays invisible until the page has loaded.
 */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>('system')
  const [ready, setReady] = useState(false)
  useEffect(() => {
    try {
      const saved = localStorage.getItem('theme')
      if (saved === 'light' || saved === 'dark') setTheme(saved)
    } catch {}
    setReady(true)
  }, [])
  const choose = (t: Theme) => {
    setTheme(t)
    try {
      if (t === 'system') localStorage.removeItem('theme')
      else localStorage.setItem('theme', t)
    } catch {}
    if (t === 'system') document.documentElement.removeAttribute('data-theme')
    else document.documentElement.setAttribute('data-theme', t)
  }
  return (
    <label className="theme-switch" style={ready ? undefined : { visibility: 'hidden' }}>
      Theme
      <select id="theme" name="theme" value={theme} onChange={(e) => choose(e.currentTarget.value as Theme)} disabled={!ready}>
        {OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}
