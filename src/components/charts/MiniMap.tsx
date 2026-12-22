import { stepFor, type MapClass } from '@/lib/choropleth'
import { plural } from '@/lib/format'
import { MAP_HEIGHT, MAP_WIDTH, STATE_SHAPES } from '@/server/public/geo'

/**
 * A small state map for a split chart: the same shapes, classes and colors as
 * the state map, without zooming, labels or links. The classes are shared by
 * every map in the split, so the same shade means the same counts in each.
 * A picture for sighted readers; the table under the chart has the numbers.
 */
export function MiniMap({ counts, classes, noun = 'record' }: { counts: Record<string, number>; classes: MapClass[]; noun?: string }) {
  return (
    <svg viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} aria-hidden="true" focusable="false" className="mini-map block h-auto w-full">
      <g className="map-states">
        {STATE_SHAPES.map((s) => {
          const n = counts[s.code] ?? 0
          return (
            <g key={s.code} data-tip={s.name} data-tip-value={plural(n, noun)}>
              <use href={s.href} className={`map-fill-${stepFor(n, classes)}`} />
            </g>
          )
        })}
      </g>
    </svg>
  )
}
