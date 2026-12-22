// Assigns each diamond of the "map drawn in diamonds" to a state. The diamonds' positions are the
// design's grid (a staggered lattice, 18 map units apart, rows 10.4 apart, in the 975 × 610 frame of
// the state map: d3.geoAlbersUsa at scale 1300, Alaska and Hawaii inset). A diamond belongs to the
// state its centre falls in, or, at a coast or a border, to the nearest one. Run after upgrading
// us-atlas:
//   node scripts/build-diamonds.mjs
//
// Reads and rewrites src/geo/us-diamonds.json. The output is committed, so builds and tests never
// depend on this script.
import { readFileSync, writeFileSync } from 'node:fs'
import { feature } from 'topojson-client'

const FILE = 'src/geo/us-diamonds.json'
// A diamond is drawn from its left corner: "M x y" then this path. Its centre is (x + 5.4, y - 0.2).
const SHAPE = 'l5.8-5.4 5 5-5.8 5.4z'
const CENTRE = [5.4, -0.2]

const topo = JSON.parse(readFileSync('node_modules/us-atlas/states-albers-10m.json', 'utf8'))
const states = feature(topo, topo.objects.states).features

const polygons = (f) => (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates)

function inRing([x, y], ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
const contains = (f, p) => polygons(f).some(([outer, ...holes]) => inRing(p, outer) && !holes.some((h) => inRing(p, h)))

function distance([x, y], f) {
  let best = Infinity
  for (const poly of polygons(f)) {
    for (const ring of poly) {
      for (let i = 0; i < ring.length - 1; i++) {
        const [x1, y1] = ring[i]
        const [x2, y2] = ring[i + 1]
        const dx = x2 - x1
        const dy = y2 - y1
        const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy || 1)))
        best = Math.min(best, Math.hypot(x1 + t * dx - x, y1 + t * dy - y))
      }
    }
  }
  return best
}

const current = JSON.parse(readFileSync(FILE, 'utf8'))
const points = current.points ?? Object.values(current.states).flat().map((s) => s.split(',').map(Number))
const byState = {}
for (const [x, y] of points) {
  const c = [x + CENTRE[0], y + CENTRE[1]]
  const home = states.find((f) => contains(f, c)) ?? states.reduce((a, b) => (distance(c, a) <= distance(c, b) ? a : b))
  ;(byState[home.id] ??= []).push(`${x},${y}`)
}
// D.C. is smaller than a diamond: it takes the one nearest its centre, from a state that keeps others.
const dc = states.find((f) => f.id === '11')
if (dc && !byState['11']) {
  const ring = polygons(dc)[0][0]
  const centre = [ring.reduce((n, p) => n + p[0], 0) / ring.length, ring.reduce((n, p) => n + p[1], 0) / ring.length]
  let best = null
  for (const [fips, list] of Object.entries(byState)) {
    if (list.length < 2) continue
    for (const key of list) {
      const [x, y] = key.split(',').map(Number)
      const d = Math.hypot(x + CENTRE[0] - centre[0], y + CENTRE[1] - centre[1])
      if (!best || d < best.d) best = { fips, key, d }
    }
  }
  if (best) {
    byState[best.fips] = byState[best.fips].filter((k) => k !== best.key)
    byState['11'] = [best.key]
  }
}
const sorted = Object.fromEntries(Object.entries(byState).sort(([a], [b]) => a.localeCompare(b)))
writeFileSync(
  FILE,
  `${JSON.stringify({ viewBox: [18.6, 11, 937.8, 593.2], shape: SHAPE, centre: CENTRE, states: sorted })}\n`,
)
console.log(`${points.length} diamonds in ${Object.keys(sorted).filter((k) => k !== "11").length} states and D.C.`)
