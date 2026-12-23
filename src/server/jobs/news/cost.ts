/**
 * What the news scan's model calls cost, at the list prices of its default
 * model (DEFAULT_SCAN_MODEL), for the pages that show it: the morning scan's
 * log and a prepared update. Another model's prices are not known here, so
 * no cost is given for it.
 */
import 'server-only'
import { DEFAULT_SCAN_MODEL } from './assess'

/** Dollars per million tokens: input, output, cache read, cache write (5 minutes). */
const LIST_PRICES = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }

/** How the pages name those prices. */
export const LIST_PRICES_NAME = 'Claude Opus 5.5 list prices'

export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

/** The cost in dollars of these tokens, when they were the default model's; null for another model, or when there are none. */
export function listPriceCost(model: string | null | undefined, t: Tokens): number | null {
  if (model !== DEFAULT_SCAN_MODEL || t.input + t.output + t.cacheRead + t.cacheWrite === 0) return null
  return (t.input * LIST_PRICES.input + t.output * LIST_PRICES.output + t.cacheRead * LIST_PRICES.cacheRead + t.cacheWrite * LIST_PRICES.cacheWrite) / 1_000_000
}
