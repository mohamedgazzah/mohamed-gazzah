/**
 * Acceptance: both themes pass contrast checks; the light theme is the
 * design's palette; no hard-coded colors outside the token file.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const TOKENS = readFileSync('src/styles/tokens.css', 'utf8')

function block(selector: string): Record<string, string> {
  const start = TOKENS.indexOf(selector)
  const body = TOKENS.slice(TOKENS.indexOf('{', start) + 1, TOKENS.indexOf('}', start))
  return Object.fromEntries(Array.from(body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})/gi)).map((m) => [m[1]!, m[2]!.toLowerCase()]))
}

const light = block(':root {')
const dark = block(":root[data-theme='dark']")
const darkMedia = block(":root:not([data-theme='light'])")

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const channel = (c: number) => {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map(channel) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
/** CSS color-mix(in srgb, a p%, b): linear interpolation of gamma-encoded channels. */
const mix = (a: string, b: string, p: number) =>
  '#' + rgb(a).map((v, i) => Math.round(v * p + rgb(b)[i]! * (1 - p)).toString(16).padStart(2, '0')).join('')

describe.each([
  ['light', light],
  ['dark', dark],
])('%s theme', (_name, t) => {
  for (const fg of ['text', 'text-muted', 'accent', 'status-severe']) {
    for (const bg of ['bg', 'surface', 'tint']) {
      it(`${fg} on ${bg} meets AA for body text (4.5:1)`, () => {
        expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5)
      })
    }
  }
  it('text stays readable on hover rows, the accent tint and search highlights', () => {
    const hover = mix(t.accent!, t.surface!, 0.06)
    const tint = mix(t.accent!, t.surface!, 0.08)
    const mark = mix(t['accent-soft']!, t.surface!, 0.3)
    for (const bg of [hover, tint, mark]) {
      expect(contrast(t.text!, bg)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(t.accent!, bg)).toBeGreaterThanOrEqual(4.5)
    }
    expect(contrast(t['text-muted']!, hover)).toBeGreaterThanOrEqual(4.5)
  })
  it('button text on the accent meets AA', () => {
    expect(contrast(t['on-accent']!, t.accent!)).toBeGreaterThanOrEqual(4.5)
  })
  it('text on the brand band (the home page’s opening) meets AA, and so does the white button on it', () => {
    expect(contrast(t['brand-text']!, t['brand-bg']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t['brand-muted']!, t['brand-bg']!)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(t['brand-bg']!, t['brand-text']!)).toBeGreaterThanOrEqual(4.5)
  })
  it('text on the safety notice meets AA', () => {
    expect(contrast(t.text!, t['notice-bg']!)).toBeGreaterThanOrEqual(4.5)
  })
  it('text, links and the severe red on the home page’s severe-incidents box meet AA', () => {
    for (const fg of ['text', 'text-muted', 'accent', 'status-severe']) expect(contrast(t[fg]!, t['severe-bg']!)).toBeGreaterThanOrEqual(4.5)
  })
  it('field borders and focus rings meet the 3:1 non-text contrast', () => {
    expect(contrast(t['field-border']!, t.surface!)).toBeGreaterThanOrEqual(3)
    for (const bg of ['bg', 'surface', 'tint']) expect(contrast(t['focus-ring']!, t[bg]!)).toBeGreaterThanOrEqual(3)
    expect(contrast(t['focus-ring-brand']!, t['brand-bg']!)).toBeGreaterThanOrEqual(3)
    // The filter fields are underlined in the accent.
    expect(contrast(t.accent!, t.surface!)).toBeGreaterThanOrEqual(3)
  })
  it('the brightest shade of each map stands apart from its background', () => {
    expect(contrast(t['map-4']!, t.surface!)).toBeGreaterThanOrEqual(3)
    expect(contrast(t['map-brand-4']!, t['brand-bg']!)).toBeGreaterThanOrEqual(3)
  })
})

describe('token file', () => {
  it('uses the design’s colors in the light theme', () => {
    expect(light).toMatchObject({
      bg: '#ffffff',
      surface: '#ffffff',
      tint: '#f1f6f2',
      text: '#16261e',
      'text-muted': '#51635a',
      rule: '#dce6df',
      accent: '#265944',
      'accent-soft': '#6ba688',
      'brand-bg': '#265944',
      'brand-muted': '#ddeae2',
      'notice-bg': '#caddd2',
      'map-0': '#e3ece6',
      'map-1': '#b9d3c4',
      'map-2': '#85b49b',
      'map-3': '#4f8c6f',
      'map-4': '#265944',
      'map-brand-0': '#477c64',
      'map-brand-1': '#5d9079',
      'map-brand-2': '#8cbba2',
      'map-brand-3': '#caddd2',
      'map-brand-4': '#ffffff',
      'map-brand-empty': '#6ba688',
    })
  })
  it('the system dark theme and the manual dark theme are identical', () => {
    expect(darkMedia).toEqual(dark)
  })
  it('prints in the light theme whatever the screen theme', () => {
    expect(block('@media print')).toEqual(light)
  })
})

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f)
    return statSync(p).isDirectory() ? files(p) : [p]
  })
}

describe('no hard-coded colors', () => {
  it('only src/styles/tokens.css contains color literals', () => {
    const offenders: string[] = []
    const literal = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\(|\b(?:white|black|red|green|blue|gray|grey|orange|yellow|purple|pink)\b(?=\s*[;"'`)])/i
    for (const f of files('src')) {
      if (!/\.(tsx?|css)$/.test(f) || f.endsWith(path.join('styles', 'tokens.css'))) continue
      const src = readFileSync(f, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
      for (const [i, line] of src.split('\n').entries()) {
        // Hex escapes in regular expressions, URL fragments and ids are not colors.
        const cleaned = line.replace(/['"`]#[a-z][\w-]*['"`]/gi, '').replace(/href=\{?`?#/g, '').replace(/#\$\{/g, '')
        if (literal.test(cleaned)) offenders.push(`${f}:${i + 1}: ${line.trim()}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
