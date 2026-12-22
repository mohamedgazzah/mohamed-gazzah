/**
 * Shades for the map drawn in diamonds (src/components/charts/DiamondMap.tsx):
 * five, from fewer to more. The dimmest is a state with no records; up to
 * four classes on a rough log scale share the rest, so a few states with
 * many records do not wash out the others, and the brightest always holds
 * the most.
 */
const NICE = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 100]
function niceAtLeast(t: number): number {
  for (let scale = 1; ; scale *= 10) {
    for (const n of NICE.slice(0, -1)) if (n * scale >= t) return n * scale
  }
}

export type DiamondClass = { min: number; max: number; step: number }

/**
 * Up to four classes of states with records, on a rough log scale so a few
 * states with many records do not wash out the rest. Step 0 is a state with
 * none; the brightest step (4) always holds the most.
 */
export function diamondClasses(max: number): DiamondClass[] {
  if (max < 1) return []
  let bounds: number[]
  if (max <= 4) bounds = Array.from({ length: max }, (_, i) => i + 1)
  else {
    bounds = [1]
    for (let k = 1; k < 4; k++) {
      const b = niceAtLeast(max ** (k / 4))
      if (b > bounds[bounds.length - 1]! && b <= max) bounds.push(b)
    }
  }
  const steps: Record<number, number[]> = { 1: [4], 2: [2, 4], 3: [2, 3, 4], 4: [1, 2, 3, 4] }
  return bounds.map((min, i) => ({ min, max: i + 1 < bounds.length ? bounds[i + 1]! - 1 : max, step: steps[bounds.length]![i]! }))
}

export function stepOf(n: number, classes: DiamondClass[]): number {
  if (n < 1) return 0
  for (let i = classes.length - 1; i >= 0; i--) if (n >= classes[i]!.min) return classes[i]!.step
  return 0
}

/** "From dimmest to brightest: no records, then 1 to 3, 4 to 9 … records.": what the five shades stand for, in words. */
export function describeClasses(classes: DiamondClass[]): string {
  const ranges = classes.map((c) => (c.min === c.max ? `${c.min}` : `${c.min} to ${c.max}`))
  return `From dimmest to brightest: no records${ranges.length ? `, then ${ranges.join(', ')} records` : ''}.`
}
