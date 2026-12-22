'use client'

import { FileCode, Image as ImageIcon } from 'lucide-react'
import { useState } from 'react'
import { FIGURE_WIDTH, renderChartSvg, type ChartSpec, type ChartTheme, type MapShapes, type Measure } from '@/lib/chart-svg'
import { US_STATES } from '@/lib/states'

/** A stack the figure names: the site's typeface where it is installed, else the reader's system sans. */
const FONT = "'Instrument Sans', 'Instrument Sans Variable', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
const MEASURE_FONT = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"

/** The site's light-theme tokens (paper), whatever theme the screen shows: a figure is for print and slides. */
function paperTheme(): ChartTheme {
  const probe = document.createElement('div')
  probe.className = 'paper'
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText = 'position:absolute;inline-size:1px;block-size:1px;overflow:hidden;opacity:0;pointer-events:none'
  for (let i = 0; i <= 5; i++) {
    const swatch = document.createElement('span')
    swatch.className = `map-fill-${i}`
    probe.append(swatch)
  }
  document.body.append(probe)
  try {
    const css = getComputedStyle(probe)
    const token = (name: string) => css.getPropertyValue(name).trim()
    const fills = Array.from(probe.children, (el) => getComputedStyle(el).backgroundColor)
    return {
      surface: token('--surface'),
      text: token('--text'),
      muted: token('--text-muted'),
      rule: token('--rule'),
      axis: token('--text-muted'),
      accent: token('--accent'),
      seq: fills.slice(1),
      empty: fills[0]!,
      font: FONT,
    }
  } finally {
    probe.remove()
  }
}

function canvasMeasure(): Measure {
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return (text, size) => text.length * size * 0.58
  return (text, size, weight = 400) => {
    ctx.font = `${weight} ${size}px ${MEASURE_FONT}`
    return ctx.measureText(text).width
  }
}

/** State outlines from the map's sprite, by postal code (the sprite names them by FIPS code). */
async function mapShapes(sprite: string): Promise<MapShapes> {
  const res = await fetch(sprite)
  const doc = new DOMParser().parseFromString(await res.text(), 'image/svg+xml')
  const shapes: MapShapes = {}
  for (const s of US_STATES) {
    const d = doc.getElementById(`s-${s.fips}`)?.getAttribute('d')
    if (d) shapes[s.code] = d
  }
  return shapes
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

async function png(svg: string): Promise<Blob> {
  const height = Number(/height="(\d+)"/.exec(svg)?.[1] ?? 600)
  const scale = 2
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = FIGURE_WIDTH * scale
    canvas.height = height * scale
    const ctx = canvas.getContext('2d')!
    ctx.scale(scale, scale)
    ctx.drawImage(img, 0, 0, FIGURE_WIDTH, height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No image'))), 'image/png'))
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * "Image (PNG)" and "Vector (SVG)": the chart as a figure with its title,
 * filters, notes and source line, drawn in the browser from the numbers the
 * page was rendered with. Shown only with JavaScript (the CSV of the numbers
 * works without it).
 */
export function ChartDownloads({ spec, sprite, fileName, className = 'menu-item' }: { spec: ChartSpec; sprite: string; fileName: string; className?: string }) {
  const [status, setStatus] = useState('')
  async function download(kind: 'png' | 'svg') {
    try {
      setStatus('Preparing the image…')
      const shapes = spec.kind === 'map' ? await mapShapes(sprite) : undefined
      const svg = renderChartSvg(spec, paperTheme(), { measure: canvasMeasure(), shapes })
      if (kind === 'svg') save(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${fileName}.svg`)
      else save(await png(svg), `${fileName}.png`)
      setStatus(`Downloaded ${fileName}.${kind}`)
    } catch {
      setStatus('The image could not be made. The numbers are in the CSV.')
    }
  }
  return (
    <>
      <button type="button" className={`${className} js-only`} onClick={() => download('png')}>
        <ImageIcon aria-hidden="true" size={16} />
        Image (PNG)
      </button>
      <button type="button" className={`${className} js-only`} onClick={() => download('svg')}>
        <FileCode aria-hidden="true" size={16} />
        Vector image (SVG)
      </button>
      <span role="status" className="sr-only">
        {status}
      </span>
    </>
  )
}
