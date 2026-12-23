/**
 * What the news scan's model calls cost, at list prices, for the pages that
 * show it (the morning scan's log, a prepared update), for the web search
 * trial (./search-trial.ts) and for the daily limit on model spending
 * (./spend.ts). Only the models below have their prices here; for another,
 * no cost is given (the limit prices it as the scan's own model).
 */
import 'server-only'
import { DEFAULT_SCAN_MODEL } from './assess'

/** Dollars one web search costs (Claude's web search, $10 per 1,000 searches), besides the tokens of its results. */
export const SEARCH_PRICE = 0.01

/** Dollars per million tokens: input, output, cache read, cache write (5 minutes). */
type Prices = { input: number; output: number; cacheRead: number; cacheWrite: number }

type ModelPrices = {
  /** How the pages name these prices. */
  name: string
  prices: Prices
  /** Higher prices for a call whose prompt, its cached tokens included, passes `over` tokens. */
  long?: { over: number; prices: Prices }
}

const LIST_PRICES = new Map<string, ModelPrices>([
  [DEFAULT_SCAN_MODEL, { name: 'Claude Opus 5.5 list prices', prices: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } }],
  [
    'claude-haiku-5-5',
    {
      name: 'Claude Haiku 5.5 list prices',
      prices: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
      long: { over: 100_000, prices: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 } },
    },
  ],
])

export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

/** Whether this model's list prices are known here. */
export function hasListPrices(model: string): boolean {
  return LIST_PRICES.has(model)
}

/** How the pages name this model's list prices; null when they are not known here. */
export function listPricesName(model: string | null | undefined): string | null {
  return (model && LIST_PRICES.get(model)?.name) || null
}

/**
 * The cost in dollars of these tokens, at their model's list prices: of
 * several calls summed, or of one call (`oneCall`). Null for a model whose
 * prices are not known here, when there are none, and for several calls on a
 * model whose prices depend on each call's length. A web search call's tokens
 * are summed over its steps, so it takes the higher prices when their sum
 * passes the mark: a cost too high, if anything, never too low.
 */
export function listPriceCost(model: string | null | undefined, t: Tokens, o: { oneCall?: boolean } = {}): number | null {
  const m = model ? LIST_PRICES.get(model) : undefined
  if (!m || t.input + t.output + t.cacheRead + t.cacheWrite === 0) return null
  if (m.long && !o.oneCall) return null
  const p = m.long && t.input + t.cacheRead + t.cacheWrite > m.long.over ? m.long.prices : m.prices
  return (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite) / 1_000_000
}
