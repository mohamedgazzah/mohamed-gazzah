/**
 * The one-time scan of past news (DECISIONS.md, item 93; the job itself is
 * src/server/jobs/news/backfill.ts): its limits, read from the environment,
 * and the counts it keeps. Pure, so the settings are unit-tested.
 */

/** Articles the backfill reads with the model, in all: about $0.02–0.03 each. */
export const DEFAULT_BACKFILL_MAX_ARTICLES = 1500
/** Records the backfill may publish, in all, apart from the morning scan's daily cap. */
export const DEFAULT_BACKFILL_MAX_PUBLISH = 200
/** How far back a backfill may reach: GDELT's article lists cover about the last three months. */
export const MAX_BACKFILL_DAYS = 90

export type BackfillSettings = {
  /** NEWS_BACKFILL_MAX_ARTICLES: the cost cap. */
  maxArticles: number
  /** NEWS_BACKFILL_MAX_PUBLISH: records it may publish (with NEWS_AUTOPUBLISH=on). */
  maxPublish: number
}

/** A whole number of 0 or more, the default when unset, and 0 when it cannot be read (a cap that cannot be read spends nothing). */
function count(raw: string | undefined, fallback: number): number {
  const v = raw?.trim()
  if (!v) return fallback
  const n = Number(v)
  return Number.isSafeInteger(n) && n >= 0 ? n : 0
}

export function backfillSettings(env: NodeJS.ProcessEnv = process.env): BackfillSettings {
  return {
    maxArticles: count(env.NEWS_BACKFILL_MAX_ARTICLES, DEFAULT_BACKFILL_MAX_ARTICLES),
    maxPublish: count(env.NEWS_BACKFILL_MAX_PUBLISH, DEFAULT_BACKFILL_MAX_PUBLISH),
  }
}

/** What a run has done so far, kept with it (record.news_backfills.stats). */
export type BackfillStats = {
  /** Windows of news searched, and articles found and added as new. */
  windows?: number
  found?: number
  added?: number
  /** Articles read, and what came of them. */
  read?: number
  leads?: number
  published?: number
  attached?: number
  closed?: number
  skipped?: number
  failed?: number
  /** Articles that joined another article's lead as reports of its incident; Google News items read at their publisher's own address. */
  grouped?: number
  resolved?: number
  /** Articles still waiting to be read in full when the run ended (item 106), handed to the morning scan, which looks them up from then on. */
  handedOn?: number
  /** Sources that failed in the last chunk, as the morning scan reports them. */
  lastErrors?: { feed: string; error: string }[]
  /** Bluesky accounts whose posts over the range are collected (or given up on after repeated failures). */
  blueskyAccounts?: string[]
  /** Where an account's paging stopped when a chunk ran out of time, and how often an account has failed. */
  blueskyCursors?: Record<string, string>
  blueskyFailures?: Record<string, number>
  /** Days (their start, ISO) whose GDELT queries failed, asked once more before reading; and how many were. */
  missed?: string[]
  retried?: number
}
