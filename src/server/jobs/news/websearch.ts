/**
 * A Google News item's own article, looked up with Claude's web search
 * (DECISIONS.md, items 105 and 106), when its outlet's sitemaps do not list
 * it (./sitemap.ts). Google News names an item's headline and outlet but
 * links it through Google, which the scan does not follow. Here Claude Haiku
 * 5.5 searches the web for the exact headline with the outlet's name, twice
 * at most (about 1.5 cents a lookup). The articles found are taken from the
 * search results themselves, not from the model's answer, and each is
 * checked by its title and its outlet (publisherFromSearch, ./resolve.ts).
 * The search is of the whole web: one limited to the outlet's site
 * (`restrict`) found nothing more in a trial, and a site that blocks the
 * search's crawler makes it fail.
 */
import 'server-only'
import Anthropic from '@anthropic-ai/sdk'
import type { NewsUsage } from '@/lib/news-assessment'
import { callFailure, callParams, callTimeout, type CallLimits } from './assess'
import { meteredClient } from './spend'

/** Searches one lookup may run: the exact headline, then its most distinctive words. */
export const MAX_SEARCHES = 2
/** Dollars one search costs (Claude's web search, $10 per 1,000 searches), besides the tokens of its results. */
export { SEARCH_PRICE } from './cost'
/** The model that searches, unless NEWS_SEARCH_MODEL names another: finding an address needs no careful reading. */
export const DEFAULT_SEARCH_MODEL = 'claude-haiku-5-5'
/** Tokens the model may write in a lookup, its thinking included: a page's address, or NONE. */
const MAX_TOKENS = 4_096

export type SearchClient = { beta: { messages: { create: Anthropic['beta']['messages']['create'] } } }

/** The client for web searches, configured as the scan's is (scanClientFromEnv), metered against the daily limit on model spending (./spend.ts). */
export function searchClientFromEnv(env: NodeJS.ProcessEnv = process.env, job = 'news-lookup'): SearchClient | null {
  if (env.NEWS_SCAN_AI === 'off') return null
  if (!env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN) return null
  return meteredClient(new Anthropic(), { job })
}

/** The model that searches: NEWS_SEARCH_MODEL, or DEFAULT_SEARCH_MODEL. */
export function searchModelFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return env.NEWS_SEARCH_MODEL?.trim() || DEFAULT_SEARCH_MODEL
}

/** Fixed, the same for every lookup. */
export const SEARCH_PROMPT = `You find where a news article was published. You are given its headline, the outlet that published it and the day it was published. Use web search to find that outlet's own page for that article: search for the exact headline together with the outlet's name. If no result is the outlet's page for this headline, search once more, for the headline's most distinctive words with the outlet's name. Search for nothing else. Then answer with that page's address alone, or with NONE if you did not find it.`

/** A result of a search: its address and title as the search gives them. */
export type SearchResult = { url: string; title: string; pageAge: string | null }

export type SearchAnswer =
  | {
      ok: true
      /** Every result of the lookup's searches, each address once, in the order found. */
      results: SearchResult[]
      /** What the model searched for. */
      queries: string[]
      /** Searches run (each one billed, SEARCH_PRICE). */
      searches: number
      /** A search's error codes, when one failed (failed searches are not billed). */
      errors: string[]
      /** The model's own answer: an address, or NONE. Not relied on. */
      answer: string
      usage: NewsUsage
      model: string
    }
  /** `setup`: the search could not be used at all (a refused key, or the daily limit: `limit`). */
  | { ok: false; error: string; retry: boolean; setup?: true; limit?: true }

export type ArticleToFind = {
  /** The publisher's headline, without the outlet Google News adds to it (publisherHeadline). */
  headline: string
  outlet: string
  /** The outlet's own domain, when Google News gave it. */
  domain?: string | null
  /** Search that site only (a trial's choice: ./search-trial.ts). */
  restrict?: boolean
  /** The day it was published, YYYY-MM-DD. */
  publishedDate?: string | null
}

/** The message for one lookup. */
export function searchMessage(item: ArticleToFind): string {
  return [
    `Headline: ${item.headline}`,
    `Outlet: ${item.outlet}`,
    ...(item.domain && item.restrict ? [`Its website: ${item.domain}`] : []),
    ...(item.publishedDate ? [`Published: ${item.publishedDate}`] : []),
  ].join('\n')
}

/** Searches the web for an article's page at its outlet (see the top of this file). */
export async function searchForArticle(client: SearchClient, model: string, item: ArticleToFind, limits: CallLimits): Promise<SearchAnswer> {
  let message: Anthropic.Beta.Messages.BetaMessage
  try {
    message = await client.beta.messages.create(
      {
        ...callParams(model, MAX_TOKENS),
        // Finding an address: low effort keeps it quick and cheap.
        output_config: { effort: 'low' },
        system: SEARCH_PROMPT,
        tools: [
          {
            type: 'web_search_20260318',
            name: 'web_search',
            max_uses: MAX_SEARCHES,
            // Plain searches: the model does not run code over the results.
            allowed_callers: ['direct'],
            user_location: { type: 'approximate', country: 'US' },
            ...(item.domain && item.restrict ? { allowed_domains: [item.domain] } : {}),
          },
        ],
        messages: [{ role: 'user', content: searchMessage(item) }],
      },
      { timeout: callTimeout(limits), maxRetries: limits.maxRetries },
    )
  } catch (err) {
    const f = callFailure(err)
    return { ok: false, error: f.error, retry: f.retry, ...(f.setup ? { setup: true as const } : {}), ...(f.limit ? { limit: true as const } : {}) }
  }
  if (message.stop_reason === 'refusal') return { ok: false, error: 'The model declined to search for it.', retry: false }
  const results: SearchResult[] = []
  const seen = new Set<string>()
  const queries: string[] = []
  const errors: string[] = []
  let answer = ''
  for (const block of message.content) {
    if (block.type === 'server_tool_use' && block.name === 'web_search') {
      const query = (block.input as { query?: unknown } | null)?.query
      if (typeof query === 'string') queries.push(query)
    } else if (block.type === 'web_search_tool_result') {
      if (Array.isArray(block.content)) {
        for (const r of block.content) {
          if (seen.has(r.url)) continue
          seen.add(r.url)
          results.push({ url: r.url, title: r.title, pageAge: r.page_age ?? null })
        }
      } else errors.push(block.content.error_code)
    } else if (block.type === 'text') answer += block.text
  }
  const u = message.usage
  return {
    ok: true,
    results,
    queries,
    searches: u.server_tool_use?.web_search_requests ?? queries.length,
    errors,
    answer: answer.trim().slice(0, 500),
    usage: {
      input_tokens: u.input_tokens ?? 0,
      output_tokens: u.output_tokens ?? 0,
      cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
      cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
    },
    model: message.model,
  }
}
