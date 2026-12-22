/**
 * Records the morning news scan publishes by itself (DECISIONS.md, item 84):
 * the switch, the daily cap, and the words readers see. Shared by the scan,
 * the admin area and the public pages, so the label reads the same everywhere.
 *
 * Off unless NEWS_AUTOPUBLISH=on. Even then, only a Claude reading that
 * passes every check in src/server/jobs/news/autopublish.ts is published;
 * everything else stays a lead for the editors.
 */

/** Shown on the record page and in every list until an editor's reviewed version replaces it. */
export const AUTO_PUBLISHED_LABEL = 'From news reports; not yet reviewed by an editor.'

/** The first entry of the public change log for a record the scan published. */
export const AUTO_PUBLISHED_CHANGE_NOTE = 'Published automatically from a news report; not yet reviewed by an editor.'

/**
 * A record published from one article is a single-source report, so it stays
 * out of the verified counts (V2 and V3) until an editor reviews it. The
 * database refuses any other level for an auto-published snapshot.
 */
export const AUTO_PUBLISHED_VERIFICATION_LEVEL = 'V1'

export const DEFAULT_AUTOPUBLISH_MAX_PER_DAY = 10

export type AutopublishSettings = {
  /** NEWS_AUTOPUBLISH=on. Anything else, or unset, is off. */
  enabled: boolean
  /** NEWS_AUTOPUBLISH_MAX_PER_DAY: records the scan may publish in any 24 hours. */
  maxPerDay: number
}

export function autopublishSettings(env: NodeJS.ProcessEnv = process.env): AutopublishSettings {
  const raw = env.NEWS_AUTOPUBLISH_MAX_PER_DAY?.trim()
  const n = raw ? Number(raw) : DEFAULT_AUTOPUBLISH_MAX_PER_DAY
  return {
    enabled: env.NEWS_AUTOPUBLISH?.trim().toLowerCase() === 'on',
    // A cap that cannot be read publishes nothing, rather than guessing a number.
    maxPerDay: Number.isSafeInteger(n) && n >= 0 ? n : 0,
  }
}
