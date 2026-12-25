import diamonds from '@/geo/us-diamonds.json'
import { describeClasses, diamondClasses, stepOf } from '@/lib/diamonds'
import { plural } from '@/lib/format'
import { US_STATES, stateByCode } from '@/lib/states'
import { Diamond } from '../Diamond'
import { ChartTips } from './ChartTips'

const codeByFips = new Map(US_STATES.map((s) => [s.fips, s.code]))
const shape = diamonds.shape
const [vx, vy, vw, vh] = diamonds.viewBox

/** Each state's diamonds, by postal code, as path data ("M703 380l5.8-5.4 5 5-5.8 5.4z…"). */
const STATE_PATHS: Record<string, string> = Object.fromEntries(
  Object.entries(diamonds.states as Record<string, string[]>).map(([fips, points]) => [
    codeByFips.get(fips) ?? fips,
    points.map((p) => `M${p.replace(',', ' ')}${shape}`).join(''),
  ]),
)
/** States and territories with no diamond: listed beside the map instead. */
export const OFF_DIAMOND_MAP = US_STATES.filter((s) => !STATE_PATHS[s.code])

/**
 * The United States drawn in diamonds, each state shaded by its number of
 * records: five shades from fewer to more, on the page or on the brand band.
 * With `stateHref`, a state's diamonds open its records (by pointer; the list
 * beside the map is the way in for keyboards and screen readers) and name
 * the state and its count on hover. With `empty`, every diamond is the same
 * soft green, for the home page before the first records.
 */
export function DiamondMap({
  counts = {},
  tone = 'page',
  label,
  stateHref,
  empty = false,
  noun = 'record',
}: {
  counts?: Record<string, number>
  tone?: 'page' | 'brand'
  label: string
  stateHref?: (code: string) => string
  empty?: boolean
  /** What a state's count counts, in its tip: "3 records". */
  noun?: string
}) {
  const viewBox = `${vx} ${vy} ${vw} ${vh}`
  const fill = (step: number) => (tone === 'brand' ? `fill-brand-${step}` : `fill-map-${step}`)
  if (empty) {
    return (
      <svg role="img" aria-label={label} viewBox={viewBox} className="diamond-map">
        <path className="fill-brand-empty" d={Object.values(STATE_PATHS).join('')} />
      </svg>
    )
  }
  const classes = diamondClasses(Math.max(0, ...Object.values(counts)))
  const steps = Object.fromEntries(Object.keys(STATE_PATHS).map((code) => [code, stepOf(counts[code] ?? 0, classes)]))
  if (!stateHref) {
    // One path per shade, as drawn.
    return (
      <svg role="img" aria-label={label} viewBox={viewBox} className="diamond-map">
        {[0, 1, 2, 3, 4].map((step) => {
          const d = Object.entries(STATE_PATHS)
            .filter(([code]) => steps[code] === step)
            .map(([, p]) => p)
            .join('')
          return d ? <path key={step} className={fill(step)} d={d} /> : null
        })}
      </svg>
    )
  }
  // The states' links are for pointers: keyboards and screen readers have the list or link beside the map,
  // so the drawing is hidden from them (as an image it could not hold links) and its label is read as text.
  return (
    <ChartTips>
      <svg aria-hidden="true" focusable="false" viewBox={viewBox} className="diamond-map">
        {Object.entries(STATE_PATHS).map(([code, d]) => (
          <a
            key={code}
            href={stateHref(code)}
            tabIndex={-1}
            data-state={code}
            data-tip={stateByCode(code)?.name ?? code}
            data-tip-value={plural(counts[code] ?? 0, noun)}
          >
            <path className={fill(steps[code]!)} d={d} />
          </a>
        ))}
      </svg>
      <p className="sr-only">{label}</p>
    </ChartTips>
  )
}

/** "Fewer ◆◆◆◆◆ More records": the five shades, dimmest first. */
export function DiamondScale({ tone = 'page', noun = 'records' }: { tone?: 'page' | 'brand'; noun?: string }) {
  return (
    <div className="legend-scale">
      <span>Fewer</span>
      {[0, 1, 2, 3, 4].map((step) => (
        <Diamond key={step} className={tone === 'brand' ? `fill-brand-${step}` : `fill-map-${step}`} />
      ))}
      <span>More {noun}</span>
    </div>
  )
}
