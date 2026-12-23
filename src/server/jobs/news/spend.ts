/**
 * A limit on what model calls cost each day (DECISIONS.md, item 106): $3.20
 * by default (MODEL_DAILY_LIMIT_USD), about $100 a month. Every client the
 * site makes for the model (scanClientFromEnv, searchClientFromEnv) is
 * metered: before a call, what the day's calls have cost so far (UTC), with
 * those still running in this process and an estimate of this one, is checked
 * against the limit, and a call that would pass it is not made
 * (DailyLimitReached); after it, what it cost at list prices (./cost.ts), its
 * web searches included, is kept in record.model_spend. A job that meets the
 * limit stops as it would for a refused key (callFailure in ./assess.ts), and
 * its articles wait for the next day's passes: nothing is closed, published
 * or sent on because of it. Calls already running when the limit is met
 * finish, so a day can end a few cents over it.
 */
import 'server-only'
import type Anthropic from '@anthropic-ai/sdk'
import { and, gte, lt, sql } from 'drizzle-orm'
import { adminDb } from '@/db/admin'
import { modelSpend } from '@/db/schema'
import type { NewsUsage } from '@/lib/news-assessment'
import { DEFAULT_SCAN_MODEL } from './assess'
import { SEARCH_PRICE, listPriceCost } from './cost'

/** Dollars of model calls a day, by default. */
export const DAILY_LIMIT_USD = 3.2
/** How the error of a call not made for the limit begins, so the jobs can tell it from a refused key. */
export const DAILY_LIMIT_ERROR = 'daily_limit: '

export class DailyLimitReached extends Error {
  /** callFailure (./assess.ts) recognizes it by this. */
  readonly dailyLimit = true
  constructor(limit: number, spent: number) {
    super(`${DAILY_LIMIT_ERROR}today’s model calls have cost $${spent.toFixed(2)} of the $${limit.toFixed(2)} daily limit; the rest waits for tomorrow`)
    this.name = 'DailyLimitReached'
  }
}

/** The error is the daily limit's (DailyLimitReached), not a refused key. */
export function isDailyLimit(error: string | null | undefined): boolean {
  return !!error?.startsWith(DAILY_LIMIT_ERROR)
}

/** The daily limit in dollars: MODEL_DAILY_LIMIT_USD, or DAILY_LIMIT_USD. */
export function dailyLimitUsd(env: Partial<NodeJS.ProcessEnv> = process.env): number {
  const n = Number(env.MODEL_DAILY_LIMIT_USD?.trim() ?? '')
  return env.MODEL_DAILY_LIMIT_USD?.trim() && Number.isFinite(n) && n > 0 ? n : DAILY_LIMIT_USD
}

type Parse = Anthropic['beta']['messages']['parse']
type Create = Anthropic['beta']['messages']['create']
/** A client for the model, as the jobs use it: structured readings (parse) and web searches (create). */
export type ModelClient = { beta: { messages: { parse: Parse; create: Create } } }

type Usage = { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null; server_tool_use?: { web_search_requests?: number | null } | null }

const tokensOf = (u: Usage): NewsUsage => ({
  input_tokens: u.input_tokens ?? 0,
  output_tokens: u.output_tokens ?? 0,
  cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
  cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
})

/**
 * What a call cost, in dollars, at list prices: its tokens and its web
 * searches. A model whose prices are not known here is priced as the scan's
 * own model, the dearest known, so the limit is never met late.
 */
export function callCost(model: string, usage: NewsUsage, searches: number): number {
  const t = { input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_input_tokens, cacheWrite: usage.cache_creation_input_tokens }
  const tokens = listPriceCost(model, t, { oneCall: true }) ?? listPriceCost(DEFAULT_SCAN_MODEL, t, { oneCall: true }) ?? 0
  return tokens + searches * SEARCH_PRICE
}

/** A call's cost before it is made, for the calls running at once: a reading by the scan's model, a web search, or a reading by a small model. */
export function estimateOf(model: string, search: boolean): number {
  if (search) return 0.03
  return /haiku/i.test(model) ? 0.01 : 0.06
}

export type SpendRow = { job: string; model: string; usage: NewsUsage; searches: number; cost: number }

/** Where the day's spending is kept: the database (record.model_spend), or a stand-in in tests. */
export type SpendStore = {
  spentSince(since: Date): Promise<number>
  record(row: SpendRow): Promise<void>
}

export const databaseSpend: SpendStore = {
  async spentSince(since) {
    const [row] = await adminDb()
      .select({ total: sql<string | null>`sum(${modelSpend.cost})` })
      .from(modelSpend)
      .where(gte(modelSpend.at, since))
    return Number(row?.total ?? 0)
  },
  async record(row) {
    await adminDb().insert(modelSpend).values({ job: row.job, model: row.model, usage: row.usage, searches: row.searches, cost: row.cost.toFixed(6) })
  },
}

/** The day's start, in UTC. */
export const dayStart = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))

/** Estimates of the calls this process is running now, not yet kept. */
let running = 0

export type MeterOptions = {
  /** What the calls are for, kept with each: news-scan, news-sort, prepare-update... */
  job: string
  /** Dollars a day (default dailyLimitUsd()). */
  limit?: number
  store?: SpendStore
  now?: () => Date
}

/** The client, metered against the daily limit (see the top of this file). */
export function meteredClient(inner: ModelClient, o: MeterOptions): ModelClient {
  const store = o.store ?? databaseSpend
  const now = o.now ?? (() => new Date())
  const guard = async <R>(model: string, search: boolean, run: () => Promise<R>): Promise<R> => {
    const limit = o.limit ?? dailyLimitUsd()
    const estimate = estimateOf(model, search)
    const spent = await store.spentSince(dayStart(now()))
    if (spent + running + estimate > limit) throw new DailyLimitReached(limit, spent + running)
    running += estimate
    let res: R
    try {
      res = await run()
    } finally {
      running = Math.max(0, running - estimate)
    }
    const r = res as { usage?: Usage | null; model?: string } | null
    if (r?.usage) {
      const usage = tokensOf(r.usage)
      const searches = r.usage.server_tool_use?.web_search_requests ?? 0
      const served = r.model || model
      try {
        await store.record({ job: o.job, model: served, usage, searches, cost: callCost(served, usage, searches) })
      } catch (err) {
        console.error(`[model-spend] a call’s cost could not be kept (${(err as Error).message.slice(0, 200)})`)
      }
    }
    return res
  }
  const hasSearch = (params: { tools?: unknown }) => Array.isArray(params.tools) && params.tools.some((t) => typeof (t as { type?: unknown })?.type === 'string' && (t as { type: string }).type.startsWith('web_search'))
  return {
    beta: {
      messages: {
        parse: ((params: Parameters<Parse>[0], options?: Parameters<Parse>[1]) => guard(params.model, false, () => inner.beta.messages.parse(params, options))) as unknown as Parse,
        create: ((params: Parameters<Create>[0], options?: Parameters<Create>[1]) => guard(params.model, hasSearch(params), () => inner.beta.messages.create(params, options))) as unknown as Create,
      },
    },
  }
}

/** What the model calls have cost since a time, by job, for the scan log. */
export async function spendByJob(since: Date, until?: Date): Promise<{ job: string; calls: number; searches: number; cost: number }[]> {
  const rows = await adminDb()
    .select({ job: modelSpend.job, calls: sql<number>`count(*)::int`, searches: sql<number>`coalesce(sum(${modelSpend.searches}), 0)::int`, cost: sql<string>`coalesce(sum(${modelSpend.cost}), 0)` })
    .from(modelSpend)
    .where(and(gte(modelSpend.at, since), until ? lt(modelSpend.at, until) : undefined))
    .groupBy(modelSpend.job)
  return rows.map((r) => ({ job: r.job, calls: r.calls, searches: r.searches, cost: Number(r.cost) })).sort((a, b) => b.cost - a.cost)
}
