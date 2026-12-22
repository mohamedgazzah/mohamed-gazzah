/**
 * Explore's chart as a stand-alone SVG figure, for the PNG and SVG downloads:
 * a title, what the records are (the filters), the chart, its notes, and a
 * source line with the view's permanent address, access date and license, so
 * a figure pasted into a paper or a slide still says where it came from.
 *
 * Pure: colors come in as a theme (the browser reads the site's light-theme
 * tokens, src/components/explore/ChartDownloads.tsx), and map shapes as path
 * data, so it runs anywhere and is tested without a browser.
 *
 * Splits are drawn as small multiples, one panel per series on a shared scale,
 * like the page: no meaning carried by color alone, one color, and a record
 * in two values of a list field is never stacked twice.
 */
import { mapClasses, stepFor, type MapClass } from './choropleth'
import { formatNumber, plural } from './format'
import type { Grain } from './grouping'

export type ChartSpec = {
  kind: 'time' | 'bars' | 'map'
  title: string
  /** What the records are: "Verified incidents (V2 and V3): Michigan · 2026". */
  subtitle: string
  /** "Source: …": the data set, the view's address, the access date and the license. */
  source: string
  notes: string[]
  noun: string
  grain: Grain | null
  /** Periods, categories, or (maps) state codes, in order. */
  x: { key: string; label: string; short: string; partial: boolean }[]
  /** Records under each x, each counted once ("All records"). */
  totals: number[]
  /** All the records charted, each counted once (not the sum of `totals`: a record can fall under several). */
  total: number
  /** One per panel when split. */
  series: { label: string; total: number; values: number[] }[]
  /** Records in states and territories the map cannot draw, as "Puerto Rico (2)". */
  offMap?: string[]
}

export type ChartTheme = {
  surface: string
  text: string
  muted: string
  /** Gridlines. */
  rule: string
  /** The baseline. */
  axis: string
  /** Marks. */
  accent: string
  /** The map's five classes and its empty fill. */
  seq: readonly string[]
  empty: string
  font: string
}

/** Text width in px. The browser passes a canvas measure; the default estimate errs wide. */
export type Measure = (text: string, size: number, weight?: number) => number
export const estimate: Measure = (text, size, weight = 400) => text.length * size * (weight >= 600 ? 0.6 : 0.56)

/** Map shapes: SVG path data for each state code, in the map's 975 × 610 frame. */
export type MapShapes = Record<string, string>
const MAP_W = 975
const MAP_H = 610

export const FIGURE_WIDTH = 960
const PAD = 32
const INNER = FIGURE_WIDTH - PAD * 2

function esc(s: string): string {
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
const n2 = (v: number) => Math.round(v * 100) / 100

/** Up to four round ticks from zero that cover the maximum (as the page's charts use). */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1]
  const raw = max / 3
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag)
  const ticks = [0]
  while (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + step)
  return ticks
}

/** Words into lines no wider than `width`. */
export function wrapText(text: string, size: number, width: number, measure: Measure, weight = 400): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word
    if (line && measure(next, size, weight) > width) {
      lines.push(line)
      line = word
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}

type Ctx = { t: ChartTheme; m: Measure; out: string[] }

function text(c: Ctx, x: number, y: number, s: string, o: { size?: number; weight?: number; fill?: string; anchor?: 'start' | 'middle' | 'end' } = {}) {
  const anchor = o.anchor && o.anchor !== 'start' ? ` text-anchor="${o.anchor}"` : ''
  c.out.push(
    `<text x="${n2(x)}" y="${n2(y)}" font-size="${o.size ?? 12}"${o.weight ? ` font-weight="${o.weight}"` : ''} fill="${esc(o.fill ?? c.t.text)}"${anchor}>${esc(s)}</text>`,
  )
}
function lines(c: Ctx, x: number, y: number, rows: string[], o: { size: number; weight?: number; fill?: string; gap?: number }): number {
  const step = o.size * (o.gap ?? 1.35)
  rows.forEach((r, i) => text(c, x, y + i * step, r, o))
  return rows.length * step
}
const line = (c: Ctx, x1: number, y1: number, x2: number, y2: number, stroke: string, width = 1) =>
  c.out.push(`<line x1="${n2(x1)}" y1="${n2(y1)}" x2="${n2(x2)}" y2="${n2(y2)}" stroke="${esc(stroke)}" stroke-width="${width}"/>`)

/** A column with a rounded top, square at the baseline. */
function column(c: Ctx, x: number, w: number, base: number, h: number, partial: boolean) {
  if (h <= 0) return
  const r = Math.min(4, w / 2, h)
  const d = `M${n2(x)} ${n2(base)}V${n2(base - h + r)}Q${n2(x)} ${n2(base - h)} ${n2(x + r)} ${n2(base - h)}H${n2(x + w - r)}Q${n2(x + w)} ${n2(base - h)} ${n2(x + w)} ${n2(base - h + r)}V${n2(base)}Z`
  c.out.push(
    partial
      ? `<path d="${d}" fill="${esc(c.t.accent)}" fill-opacity="0.3" stroke="${esc(c.t.accent)}" stroke-width="1.5"/>`
      : `<path d="${d}" fill="${esc(c.t.accent)}"/>`,
  )
}

/** A horizontal bar from the baseline, rounded at its end. */
function bar(c: Ctx, x: number, y: number, w: number, h: number, track: number) {
  c.out.push(`<rect x="${n2(x)}" y="${n2(y)}" width="${n2(track)}" height="${h}" rx="${h / 2}" fill="${esc(c.t.empty)}"/>`)
  if (w > 0) c.out.push(`<rect x="${n2(x)}" y="${n2(y)}" width="${n2(Math.max(w, h))}" height="${h}" rx="${h / 2}" fill="${esc(c.t.accent)}"/>`)
}

/** Which periods carry a label: every one when there are few, else one per year (or every k-th year). */
function periodLabel(spec: ChartSpec, i: number, n: number): string {
  const x = spec.x[i]!
  if (spec.grain === 'year') {
    const every = Math.max(1, Math.ceil(n / 12))
    return i % every === 0 || i === n - 1 ? x.key : ''
  }
  const yearStart = spec.grain === 'month' ? x.key.endsWith('-01') : x.key.endsWith('Q1')
  if (n <= (spec.grain === 'month' ? 12 : 8)) return x.short
  return yearStart || i === 0 ? x.key.slice(0, 4) : ''
}

/** Columns over time in a box; returns its height. */
function timePanel(c: Ctx, spec: ChartSpec, values: number[], box: { x: number; y: number; w: number; plot: number; max?: number; labelPeak: boolean; labelLast: boolean }): number {
  const n = values.length
  const max = Math.max(0, box.max ?? 0, ...values)
  const ticks = box.plot < 120 ? [0, niceTicks(max).at(-1)!] : niceTicks(max)
  const top = ticks[ticks.length - 1]!
  const tickW = Math.max(...ticks.map((t) => c.m(formatNumber(t), 11))) + 8
  const x0 = box.x + tickW
  const plotW = box.w - tickW
  const base = box.y + box.plot
  for (const t of ticks) {
    const y = base - (t / top) * box.plot
    line(c, x0, y, x0 + plotW, y, t === 0 ? c.t.axis : c.t.rule)
    text(c, x0 - 6, y + 4, formatNumber(t), { size: 11, fill: c.t.muted, anchor: 'end' })
  }
  const band = plotW / Math.max(1, n)
  const w = Math.max(1, Math.min(24, band * 0.62))
  const peak = Math.max(0, ...values)
  values.forEach((v, i) => {
    const h = (v / top) * box.plot
    const cx = x0 + band * i + band / 2
    column(c, cx - w / 2, w, base, h, spec.x[i]!.partial)
    if (v > 0 && ((box.labelPeak && v === peak) || (box.labelLast && i === n - 1))) text(c, cx, base - h - 5, formatNumber(v), { size: 11, weight: 600, anchor: 'middle' })
    const label = periodLabel(spec, i, n)
    if (label) text(c, cx, base + 15, `${label}${spec.x[i]!.partial && n <= 12 ? '*' : ''}`, { size: 11, fill: c.t.muted, anchor: 'middle' })
  })
  return box.plot + 22
}

/** Bars by category in a box; returns its height. */
function barPanel(c: Ctx, spec: ChartSpec, values: number[], box: { x: number; y: number; w: number; max?: number; labelW: number }): number {
  const max = Math.max(1, box.max ?? 0, ...values)
  const row = 24
  const valueW = Math.max(...values.map((v) => c.m(formatNumber(v), 12, 600))) + 10
  const track = box.w - box.labelW - valueW
  values.forEach((v, i) => {
    const y = box.y + i * row
    const label = spec.x[i]!.short
    text(c, box.x, y + 15, fit(c, label, box.labelW - 10, 12), { size: 12 })
    bar(c, box.x + box.labelW, y + 7, (v / max) * track, 10, track)
    text(c, box.x + box.w, y + 15, formatNumber(v), { size: 12, weight: 600, anchor: 'end' })
  })
  return values.length * row
}

/** A label cut with an ellipsis to fit. */
function fit(c: Ctx, s: string, width: number, size: number): string {
  if (c.m(s, size) <= width) return s
  let out = s
  while (out.length > 1 && c.m(`${out}…`, size) > width) out = out.slice(0, -1)
  return `${out.trimEnd()}…`
}

/** A state map in a box (the map's own aspect ratio); returns its height. */
function mapPanel(c: Ctx, spec: ChartSpec, values: number[], shapes: MapShapes, box: { x: number; y: number; w: number; classes: MapClass[] }): number {
  const k = box.w / MAP_W
  const h = MAP_H * k
  const byCode = new Map(spec.x.map((x, i) => [x.key, values[i] ?? 0]))
  c.out.push(`<g transform="translate(${n2(box.x)} ${n2(box.y)}) scale(${n2(k * 1000) / 1000})">`)
  for (const [code, d] of Object.entries(shapes)) {
    const step = stepFor(byCode.get(code) ?? 0, box.classes)
    const fill = step ? c.t.seq[step - 1]! : c.t.empty
    c.out.push(`<path d="${esc(d)}" fill="${esc(fill)}" stroke="${esc(c.t.surface)}" stroke-width="${n2(1 / k)}" stroke-linejoin="round"/>`)
  }
  c.out.push('</g>')
  return h
}

/** The map key: "None" and each class, with its swatch; returns its height. */
function mapKey(c: Ctx, x: number, y: number, classes: MapClass[], label: string): number {
  text(c, x, y + 12, label, { size: 12, weight: 600 })
  let at = x + c.m(label, 12, 600) + 14
  for (const [fill, name] of [[c.t.empty, 'None'] as const, ...classes.map((k) => [c.t.seq[k.step - 1]!, k.label] as const)]) {
    c.out.push(`<rect x="${n2(at)}" y="${n2(y + 1)}" width="13" height="13" rx="3" fill="${esc(fill)}" stroke="${esc(c.t.rule)}"/>`)
    text(c, at + 18, y + 12, name, { size: 12 })
    at += 18 + c.m(name, 12) + 16
  }
  return 20
}

/** The figure, as an SVG document. */
export function renderChartSvg(spec: ChartSpec, theme: ChartTheme, opts: { measure?: Measure; shapes?: MapShapes } = {}): string {
  const c: Ctx = { t: theme, m: opts.measure ?? estimate, out: [] }
  let y = PAD
  y += lines(c, PAD, y + 20, wrapText(spec.title, 22, INNER, c.m, 600), { size: 22, weight: 600, gap: 1.25 })
  y += lines(c, PAD, y + 12, wrapText(spec.subtitle, 14, INNER, c.m), { size: 14, fill: theme.muted }) + 18

  const split = spec.series.length > 0
  const seriesMax = Math.max(0, ...spec.series.flatMap((s) => s.values))
  const panelTitle = (x: number, py: number, label: string, total: number) => {
    text(c, x, py + 14, label, { size: 14, weight: 600 })
    text(c, x + c.m(label, 14, 600) + 8, py + 14, plural(total, spec.noun), { size: 12, fill: theme.muted })
    return 24
  }

  if (spec.kind === 'time') {
    if (!split) y += timePanel(c, spec, spec.totals, { x: PAD, y, w: INNER, plot: 280, labelPeak: true, labelLast: true })
    else {
      y += panelTitle(PAD, y, 'All records', spec.total)
      y += timePanel(c, spec, spec.totals, { x: PAD, y, w: INNER, plot: 140, labelPeak: true, labelLast: true }) + 18
      text(c, PAD, y + 12, 'By series, on one scale:', { size: 12, fill: theme.muted })
      y += 22
      const colW = (INNER - 24) / 2
      for (let i = 0; i < spec.series.length; i += 2) {
        let rowH = 0
        for (const [j, s] of spec.series.slice(i, i + 2).entries()) {
          const x = PAD + j * (colW + 24)
          const h = panelTitle(x, y, s.label, s.total)
          rowH = Math.max(rowH, h + timePanel(c, spec, s.values, { x, y: y + h, w: colW, plot: 80, max: seriesMax, labelPeak: true, labelLast: false }))
        }
        y += rowH + 14
      }
    }
  } else if (spec.kind === 'bars') {
    const labelW = Math.min(INNER * 0.4, Math.max(...spec.x.map((x) => c.m(x.short, 12))) + 12)
    if (!split) y += barPanel(c, spec, spec.totals, { x: PAD, y, w: INNER, labelW })
    else {
      const cols = spec.x.length > 8 ? 2 : 3
      const colW = (INNER - 24 * (cols - 1)) / cols
      const panels = [{ label: 'All records', total: spec.total, values: spec.totals, max: undefined as number | undefined }, ...spec.series.map((s) => ({ ...s, max: seriesMax }))]
      const panelLabelW = Math.min(colW * 0.5, labelW)
      for (let i = 0; i < panels.length; i += cols) {
        let rowH = 0
        for (const [j, p] of panels.slice(i, i + cols).entries()) {
          const x = PAD + j * (colW + 24)
          const h = panelTitle(x, y, fit(c, p.label, colW - 90, 14), p.total)
          rowH = Math.max(rowH, h + barPanel(c, spec, p.values, { x, y: y + h, w: colW, max: p.max, labelW: panelLabelW }))
        }
        y += rowH + 18
      }
      text(c, PAD, y + 10, 'Panels after “All records” share one scale.', { size: 12, fill: theme.muted })
      y += 20
    }
  } else {
    const shapes = opts.shapes ?? {}
    if (!split) {
      const classes = mapClasses(Math.max(0, ...spec.totals))
      y += mapPanel(c, spec, spec.totals, shapes, { x: PAD, y, w: INNER, classes }) + 12
      y += mapKey(c, PAD, y, classes, `${cap(spec.noun)}s per state`) + 8
    } else {
      const all = mapClasses(Math.max(0, ...spec.totals))
      const shared = mapClasses(seriesMax)
      const cols = 3
      const colW = (INNER - 24 * (cols - 1)) / cols
      const panels = [{ label: 'All records', total: spec.total, values: spec.totals, classes: all }, ...spec.series.map((s) => ({ ...s, classes: shared }))]
      for (let i = 0; i < panels.length; i += cols) {
        let rowH = 0
        for (const [j, p] of panels.slice(i, i + cols).entries()) {
          const x = PAD + j * (colW + 24)
          const h = panelTitle(x, y, fit(c, p.label, colW - 90, 14), p.total)
          rowH = Math.max(rowH, h + mapPanel(c, spec, p.values, shapes, { x, y: y + h, w: colW, classes: p.classes }))
        }
        y += rowH + 16
      }
      y += mapKey(c, PAD, y, all, 'All records:') + 6
      y += mapKey(c, PAD, y, shared, 'Each series:') + 8
    }
    if (spec.offMap?.length) y += lines(c, PAD, y + 12, wrapText(`Not on the map: ${spec.offMap.join(', ')}.`, 12, INNER, c.m), { size: 12, fill: theme.muted }) + 6
  }

  y += 14
  line(c, PAD, y, PAD + INNER, y, theme.rule)
  y += 8
  for (const note of spec.notes) y += lines(c, PAD, y + 12, wrapText(note, 11, INNER, c.m), { size: 11, fill: theme.muted })
  y += lines(c, PAD, y + 12, wrapText(spec.source, 11, INNER, c.m), { size: 11, fill: theme.muted })
  const height = Math.ceil(y + PAD - 8)

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${FIGURE_WIDTH}" height="${height}" viewBox="0 0 ${FIGURE_WIDTH} ${height}" role="img" aria-labelledby="chart-title chart-desc" font-family="${esc(theme.font)}">`,
    `<title id="chart-title">${esc(spec.title)}</title>`,
    `<desc id="chart-desc">${esc(`${spec.subtitle}. ${spec.source}`)}</desc>`,
    `<rect width="${FIGURE_WIDTH}" height="${height}" fill="${esc(theme.surface)}"/>`,
    ...c.out,
    '</svg>',
  ].join('\n')
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1)
