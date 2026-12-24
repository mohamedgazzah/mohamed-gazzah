/**
 * Records published without an editor: those the morning news scan publishes
 * by itself (DECISIONS.md, item 84), and research records that are
 * independently reported or confirmed by authorities (item 108). The switch,
 * the daily cap, and the words readers see. Shared by the scan, research, the
 * admin area and the public pages, so the label reads the same everywhere.
 *
 * The news scan's: off unless NEWS_AUTOPUBLISH=on. Even then, only a Claude
 * reading that passes every check in src/server/jobs/news/autopublish.ts is
 * published; everything else stays a lead for the editors. Research's: only a
 * record that passes every check in src/server/jobs/research/publish.ts.
 */

import { OFFICIAL_FINDING_META, type SourceType, type StatedFinding } from '@/db/enums'

/** Shown on the record page and in every list until an editor's reviewed version replaces it: a record whose sources are all news reports. */
export const AUTO_PUBLISHED_LABEL = 'From news reports; not yet reviewed by an editor.'

/** The same, for a record that cites other published sources too (a prosecutor's release, a court record, a government report). */
export const AUTO_PUBLISHED_SOURCES_LABEL = 'From published sources; not yet reviewed by an editor.'

/** The label of a record published without an editor, by the kinds of source it cites. */
export function autoPublishedLabel(sourceTypes: readonly SourceType[] | null | undefined): string {
  return !sourceTypes?.length || sourceTypes.every((t) => t === 'news') ? AUTO_PUBLISHED_LABEL : AUTO_PUBLISHED_SOURCES_LABEL
}

/** The first entry of the public change log for a record the scan published. */
export const AUTO_PUBLISHED_CHANGE_NOTE = 'Published automatically from a news report; not yet reviewed by an editor.'

/** The first entry of the public change log for a record research published (record.autopublish_research_incident()'s default). */
export const RESEARCH_AUTO_PUBLISHED_CHANGE_NOTE = 'Published automatically from research into published sources; not yet reviewed by an editor.'

/**
 * A record published from one article is a single-source report (V1). As the
 * scan adds further reports of the same incident as sources, it becomes V2
 * (independently reported) once two or more independent news outlets are
 * among them (DECISIONS.md, item 93; src/lib/news-sources.ts), still labelled
 * until an editor reviews it. The database refuses any other level for an
 * auto-published snapshot, and V2 without two independent outlets.
 */
export const AUTO_PUBLISHED_VERIFICATION_LEVEL = 'V1'

/**
 * The public change-log entry when the scan adds a further report to such a
 * record, and says when it is now independently reported, and the official
 * finding it reports when it adds one (DECISIONS.md, item 97).
 */
export function autoUpdatedChangeNote(opts: { sourceType: 'news' | 'advocacy_org' | 'social_media'; nowV2: boolean; finding?: StatedFinding | null }): string {
  const what =
    opts.sourceType === 'social_media'
      ? 'A public statement on social media was added as a source'
      : opts.sourceType === 'advocacy_org'
        ? 'An organization’s release was added as a source'
        : 'A further news report was added as a source'
  const finding = opts.finding ? `, with the official bias finding it reports (${OFFICIAL_FINDING_META[opts.finding].label.toLowerCase()})` : ''
  const level = opts.nowV2 ? '; with two or more independent news outlets among its sources, the record is now independently reported (V2)' : ''
  return `Updated automatically: ${what}${finding}${level}. Not yet reviewed by an editor.`
}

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
