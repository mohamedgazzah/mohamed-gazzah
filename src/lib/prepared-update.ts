/**
 * Prepared updates (DECISIONS.md, item 100): the shapes kept on a proposal
 * (record.update_proposals), shared by the preparation
 * (src/server/admin/prepared-updates.ts), its rules
 * (src/server/admin/update-proposal.ts) and the pages that show it.
 */
import type { SourceType } from '@/db/enums'
import type { StoredAssessment } from '@/lib/news-assessment'

export const UPDATE_PROPOSAL_STATUSES = ['preparing', 'ready', 'approved', 'discarded', 'stale', 'failed'] as const
export type UpdateProposalStatus = (typeof UPDATE_PROPOSAL_STATUSES)[number]

export const UPDATE_STATUS_LABELS: Record<UpdateProposalStatus, string> = {
  preparing: 'Being prepared',
  ready: 'Ready to read and vote on',
  approved: 'Approved',
  discarded: 'Discarded',
  stale: 'Out of date: the record changed after it was prepared',
  failed: 'Stopped',
}

/** The steps of a preparation, in order; each call carries on where the last stopped. */
export const UPDATE_PHASES = ['reread', 'search', 'read', 'compare', 'write', 'done'] as const
export type UpdatePhase = (typeof UPDATE_PHASES)[number]

export const UPDATE_PHASE_LABELS: Record<UpdatePhase, string> = {
  reread: 'Read the record’s sources again',
  search: 'Search for more coverage',
  read: 'Read the articles found',
  compare: 'Check which report this incident',
  write: 'Write the updated record',
  done: 'Ready',
}

/** The most article addresses an editor or the job may give one preparation. */
export const MAX_GIVEN_URLS = 5
/** The most articles one preparation reads, given and found together. */
export const MAX_CANDIDATES = 12
/** The most search queries Claude proposes. */
export const MAX_QUERIES = 3
/** The most characters of a source's text kept and given to Claude. */
export const SOURCE_TEXT_CHARS = 8_000
/** The longest public change note (record.publications.note is one line). */
export const PUBLIC_NOTE_CHARS = 300

/** One of the record's sources, read again. */
export type SourceText = {
  /** Its number in the record ([n]). */
  n: number
  sourceId: string
  url: string
  outlet: string
  title: string
  /** Up to SOURCE_TEXT_CHARS characters; the feed's snippet or nothing when the page could not be read. */
  text: string
  /** The page itself was read. */
  fromPage: boolean
  /** Why it could not be read. */
  error?: string
}

/** How an article came to be read. */
export type CandidateVia = 'editor' | 'job' | 'google' | 'gdelt'

/**
 * What came of an article: added as a source; or not, and why: it reports
 * another incident (or is unclear), it is part of the harassment, only its
 * snippet could be read, it could not be read, it was judged not relevant,
 * it is already one of the record's sources, or reading it failed.
 */
export type CandidateOutcome = 'match' | 'not_same' | 'unclear' | 'not_relevant' | 'harassment' | 'snippet_only' | 'unreadable' | 'duplicate' | 'failed'

/** An article found or given, as read and judged. */
export type Candidate = {
  /** A short key ("A", "B" …) by which Claude's classification names it. */
  key: string
  /** The address as found: a Google News link, or the article's own. */
  url: string
  /** The publisher's own address, once found (a Google News link's, found in its outlet's sitemaps or with a web search), else the address itself. */
  readUrl: string | null
  headline: string
  outlet: string | null
  /** The outlet's own website, as Google News names it. */
  site?: string | null
  /** ISO timestamp, as the feed or page gives it. */
  publishedAt: string | null
  snippet: string | null
  via: CandidateVia
  /** The search query that found it. */
  query?: string
  /** Done reading (whatever came of it). */
  read?: boolean
  text?: string
  fromPage?: boolean
  author?: string | null
  wire?: string | null
  /** Done comparing. */
  compared?: boolean
  outcome?: CandidateOutcome
  /** Why, in plain words, for the editor. */
  reason?: string
  /** The scan's reading of the article (src/lib/news-assessment.ts), for the sources-only fallback and the names check. */
  reading?: StoredAssessment
  /** Tries at reading or comparing it that failed and may be tried again. */
  tries?: number
  /** Claude's classification of a match. */
  sourceType?: SourceType
  /** The source it copies or reprints: "[2]" for one of the record's, or another article's key. */
  copyOf?: string | null
  copyReason?: string
  harassment?: boolean
  harassmentReason?: string
}

/** One line of "what changed and why", naming the sources that support it. */
export type ChangeLine = { text: string; sources: number[] }

/** A model call's cost, for the page. */
export type CallUsage = { step: string; model: string; input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }

/** What a preparation has done so far, kept on its row between calls. */
export type PrepareState = {
  /** Search queries Claude proposed (or the fallback ones, `queriesFrom: 'record'`). */
  queries?: string[]
  queriesFrom?: 'claude' | 'record'
  /** The window searched, as YYYY-MM-DD. */
  window?: { start: string; end: string }
  searched?: boolean
  feedErrors?: { feed: string; error: string }[]
  candidates?: Candidate[]
  /** Articles not read: already a source, or beyond MAX_CANDIDATES. */
  dropped?: { url: string; headline: string; why: string }[]
  /** Claude's sorting of the matches is done, after this many tries; the error of the last, when it failed. */
  classified?: boolean
  classifyAttempts?: number
  classifyError?: string
  /** Model calls made, in order, with their tokens. */
  calls?: CallUsage[]
  /** Attempts at the rewrite, and the checks the last one failed. */
  writeAttempts?: number
  lastProblems?: string[]
  /** A rewrite is being written, until then (epoch ms): no other call starts one. */
  writingUntil?: number
}
