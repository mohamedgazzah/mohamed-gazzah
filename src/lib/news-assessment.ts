/**
 * What the morning news scan asks the model to return for each article, as a
 * Zod schema (sent as a structured-output format, so the reply always parses)
 * and the shape stored with the article for editors to check.
 *
 * `summary` and `reason` are for editors only. `public_title` and
 * `public_summary` are written to be published as they are, naming no one,
 * for the few readings the scan may publish itself (NEWS_AUTOPUBLISH=on);
 * `person_names` lets it check that they really name no one. The rest is
 * every field of a record the article can state (DECISIONS.md, item 94), so a
 * reviewer reads and checks rather than types.
 *
 * Structured outputs on Claude 5.5 and earlier models allow at most 16
 * properties with a union type (a nullable field is one) and 24 optional
 * ones across a request (docs: structured outputs, schema complexity limits).
 * This schema has no optional properties, and nullable ones only where "not
 * stated" cannot be said otherwise; tests/unit/news-coverage.test.ts counts them.
 */
import { z } from 'zod'
import {
  BIAS_INDICATORS,
  DATE_PRECISIONS,
  INCIDENT_TYPES,
  LEGAL_EVENT_TYPES,
  LEGAL_STATUSES,
  OFFICIAL_FINDINGS,
  PERPETRATOR_TYPES,
  SEVERITIES,
  STATEMENT_TYPES,
  TARGET_ATTRIBUTES,
  TARGET_TYPES,
  YES_NO_UNKNOWN,
  type OfficialFinding,
  type SourceType,
} from '@/db/enums'
import { US_STATES } from './states'

export const RELEVANCES = ['new_incident', 'case_update', 'not_relevant'] as const
export type Relevance = (typeof RELEVANCES)[number]
export const RELEVANCE_LABELS: Record<Relevance, string> = {
  new_incident: 'Possible new incident',
  case_update: 'Update on a known case',
  not_relevant: 'Not relevant',
}

export const CONFIDENCES = ['high', 'medium', 'low'] as const
export type Confidence = (typeof CONFIDENCES)[number]

/** What authorities say about an anti-Muslim motive, as the article reports it: the record's official bias finding (src/db/enums.ts). */
export { OFFICIAL_FINDINGS, type OfficialFinding }
/** The finding as the editors read it on a lead. */
export const OFFICIAL_FINDING_LABELS: Record<OfficialFinding, string> = {
  hate_crime: 'Authorities say it was a hate crime or bias-motivated',
  not_hate_crime: 'Authorities say it was not a hate crime',
  under_review: 'Authorities are reviewing whether it was a hate crime, or investigating it as one',
  no_statement: 'No statement from authorities on a motive',
}

const stateCodes = US_STATES.map((s) => s.code) as [string, ...string[]]

const LegalStepSchema = z.object({
  event_type: z.enum(LEGAL_EVENT_TYPES),
  date: z.string().describe('YYYY-MM-DD, as the article states it or as it follows from the article’s own date.'),
  description: z.string().describe('One neutral sentence: what happened at this step, naming no one.'),
  agency: z.string().describe('The agency that took this step or made this statement, as the article names it (for example "Plano Police Department"); "" if it does not say. An agency, never a person.'),
})

const StatementSchema = z.object({
  speaker: z.string().describe('Who said it, as the article names them (a person or an organization).'),
  speaker_role: z.string().describe('Their role, for example "police chief" or "spokesperson"; "" if not stated.'),
  organization: z.string().describe('The organization they speak for; "" if none.'),
  statement_type: z.enum(STATEMENT_TYPES).describe('official: police, prosecutors or public officials; defense: the accused or their lawyer; community: community members or organizations.'),
  date: z.string().describe('YYYY-MM-DD when it was said, if the article says or it follows from its date; "" otherwise.'),
  quote: z.string().describe('Their exact words from the article, 25 words at most; "" if the article only paraphrases.'),
  paraphrase: z.string().describe('What they said, in a neutral sentence; "" if the quote says it all.'),
})

export const NewsAssessmentSchema = z.object({
  relevance: z
    .enum(RELEVANCES)
    .describe('new_incident: reports an incident that meets the criteria. case_update: a new development (arrest, charge, plea, verdict, sentence) in one. not_relevant: anything else.'),
  confidence: z.enum(CONFIDENCES).describe('How sure you are of the relevance, from what the article states.'),
  reason: z.string().describe('One or two plain sentences for the editors: which criterion is met or missed, citing the article.'),
  outside_us: z.boolean().describe('True only when the article says the incident took place outside the United States and its territories.'),
  roundup: z
    .boolean()
    .describe('True when the article is a roundup, digest, newsletter or list of headlines covering several separate stories, rather than a report of one incident or case.'),
  complete: z
    .boolean()
    .describe('True only when the text given is the whole article for this headline. False for only the headline, a teaser or summary, a page cut short by a paywall or a sign-in, a page listing other stories, a video’s caption, or a different article.'),
  incident_date: z.string().nullable().describe('When the incident happened (not when the article was published), as YYYY-MM-DD; null if the article does not say.'),
  incident_end_date: z.string().nullable().describe('For an incident over several days, the last day, as YYYY-MM-DD; null for one day or if not stated.'),
  date_precision: z.enum(DATE_PRECISIONS).nullable().describe('day, month (use the 1st) or year (use January 1); null with no date.'),
  city: z.string().nullable().describe('City or town where it happened, as written; null if not stated.'),
  county: z.string().nullable().describe('County or parish where it happened, as the article names it; null if not stated.'),
  state_code: z.enum(stateCodes).nullable().describe('Two-letter USPS code of the state or territory; null if not stated or outside the US.'),
  incident_types: z.array(z.enum(INCIDENT_TYPES)).describe('Every incident type the article describes, by code; empty if not relevant.'),
  target_type: z.enum(TARGET_TYPES).nullable(),
  target_attributes: z.array(z.enum(TARGET_ATTRIBUTES)).describe('Attributes of the person targeted that the article states, by code; empty if none.'),
  bias_indicators: z.array(z.enum(BIAS_INDICATORS)).describe('Anti-Muslim elements the article itself reports.'),
  severity: z
    .literal([...SEVERITIES])
    .nullable()
    .describe('The most serious harm the article reports, by severity code; null if not relevant or not stated.'),
  deaths: z.number().int().nullable().describe('People killed, if the article gives a number; null if it does not say.'),
  injuries: z.number().int().nullable().describe('People injured, if the article gives a number; null if it does not say.'),
  property_damage: z.enum(YES_NO_UNKNOWN).describe('yes if the article reports damage to property, no if it says there was none, else unknown.'),
  perpetrator_type: z.enum(PERPETRATOR_TYPES).describe('Who the article says did it, by code; unknown if it does not say.'),
  perpetrator_count: z.number().int().nullable().describe('How many people the article says took part; null if it does not say.'),
  charged_names: z
    .array(z.string())
    .describe('People the article says were charged, or convicted, as written; empty if no one has been charged. Never published unless an editor adds them after review.'),
  agencies_involved: z
    .array(z.string())
    .describe('Every agency investigating or prosecuting, as the article names them (for example "Plano Police Department", "FBI"); empty if none. Agencies, never people.'),
  official_finding: z
    .enum(OFFICIAL_FINDINGS)
    .describe('What authorities say about an anti-Muslim or bias motive, as the article reports it; the latest statement if there are several. Also list each dated statement in legal_steps.'),
  legal_status: z.enum(LEGAL_STATUSES).nullable().describe('The furthest legal step the article reports; null if none.'),
  legal_status_date: z
    .string()
    .nullable()
    .describe('When that legal step happened, as YYYY-MM-DD, if the article states it or it follows from the article’s own date (for example "arrested Tuesday"); null otherwise or with no legal step.'),
  legal_steps: z
    .array(LegalStepSchema)
    .describe('Every legal step the article reports with a date, oldest first: report to police, investigation, an official finding on motive, arrest, charge, court dates, outcome.'),
  hate_crime_charged: z.enum(YES_NO_UNKNOWN),
  statements: z.array(StatementSchema).describe('Up to three statements the article reports from officials, the accused or their lawyers, or community members or organizations.'),
  summary: z
    .string()
    .describe('For the editors: a neutral one- or two-sentence summary. Say "alleged" for anyone not convicted. Do not name victims, witnesses or uncharged people.'),
  person_names: z
    .array(z.string())
    .describe('Every person named in the headline, the address or the article (victims, witnesses, suspects, defendants, officials, reporters, anyone), as written. Used only to check that the public text names no one; never published.'),
  public_title: z
    .string()
    .describe('Only for a new_incident, otherwise "": a factual headline of at most 110 characters that could be published as written, naming no person, for example "Mosque in Springfield, Illinois, spray-painted with anti-Muslim graffiti".'),
  public_summary: z
    .array(z.string())
    .describe('Only for a new_incident, otherwise empty: two to four neutral sentences that could be published as written, one per item, stating only what the article reports and naming no person.'),
  known_incident: z
    .string()
    .describe('The id of the known incident listed with the article that it reports (the same event, or a later development in it), exactly as listed; "" when it reports none of them or none is listed.'),
})

export type NewsAssessment = z.infer<typeof NewsAssessmentSchema>

/** Fields added after the first readings were stored; readings stored before then lack them. */
type LaterFields =
  | 'severity'
  | 'legal_status_date'
  | 'person_names'
  | 'public_title'
  | 'public_summary'
  | 'outside_us'
  | 'roundup'
  | 'complete'
  | 'incident_end_date'
  | 'county'
  | 'target_attributes'
  | 'deaths'
  | 'injuries'
  | 'property_damage'
  | 'perpetrator_type'
  | 'perpetrator_count'
  | 'charged_names'
  | 'agencies_involved'
  | 'official_finding'
  | 'legal_steps'
  | 'statements'
  | 'known_incident'

/**
 * The scan's comparison of an article with records already on the site
 * (src/server/jobs/news/coverage.ts): which record it reports, if any, and
 * what came of it.
 */
export type StoredMatch = {
  /** The records compared: the possible duplicates in the same place and week, and the known incident the reading named. */
  candidates: string[]
  /** The open incident groups compared (their leads), not yet records: src/server/jobs/news/groups.ts. */
  groups?: string[]
  /** The record the model judged the article to report; null for none. */
  incident_id: string | null
  /** The open group (its lead) the model judged the article to report; null for none. */
  lead_id?: string | null
  /** For an open group: its best-informed article then (news_candidates.id), whose summary's sentences supported_sentences number. */
  against?: string | null
  confidence: Confidence
  reason: string
  /** Sentences of that record's (or open group's) summary (1 = first) the article also reports. */
  supported_sentences: number[]
  /** The article reports something the record does not (a later legal step, an official finding). */
  new_information: boolean
  /** attached: added as a source; update: an update lead for the editors; grouped: another report of an open lead's incident; none: no clear match. */
  outcome: 'attached' | 'update' | 'grouped' | 'none'
  /** Why it was not added to the record by itself, when it was not. */
  why?: string
}

/** The article as its page gives it, for a complete source: outlet, headline, date, byline, and the news agency for a wire story. */
export type ArticleDetails = {
  outlet: string | null
  title: string | null
  published_date: string | null
  author: string | null
  wire: string | null
  /** The page itself was read, not only the headline or the feed's snippet. Missing on readings stored before it was kept. */
  from_page?: boolean
  /** The Google News link the article was found through, when its own address was then found through GDELT (src/server/jobs/news/resolve.ts). */
  found_via?: string | null
  /**
   * The kind of source it is, for a source found by research (a prosecutor's
   * release, a court record, a report): the scan's own articles have none, and
   * count as news, or as an organization's release (src/server/jobs/news/autopublish.ts, sourceTypeFor).
   */
  source_type?: SourceType
}

/**
 * A source found by research (src/server/jobs/research/import.ts): the
 * passages it was read for, checked word for word against the page when it
 * was read in full, and, for a page about several incidents, the start of the
 * passage about this one.
 */
export type ResearchMark = {
  /** The research's own key for the incident ("doj-0012"). */
  key: string
  /** For a page about several incidents (a list of cases, a report): the first words of the passage about this one. */
  passage: string | null
  /** Passages copied from the page, each found in it word for word. */
  quotes: string[]
  /** When the page was read in full and the quotes checked against it, and how many words it had. */
  checked: { at: string; words: number }
}

type LegalStep = NewsAssessment['legal_steps'][number]

/** What is stored with an article once read. */
export type StoredAssessment = Omit<NewsAssessment, LaterFields> &
  Partial<Pick<NewsAssessment, Exclude<LaterFields, 'legal_steps'>>> & {
    /** Steps read before each step's agency was asked for have none (DECISIONS.md, item 97). */
    legal_steps?: (Omit<LegalStep, 'agency'> & { agency?: string })[]
    /** Records in the same place within a week of the reported date: possible duplicates. */
    possible_duplicates: string[]
    /** Open incident groups (their leads) in the same place within a week: possible duplicates not yet records. */
    possible_groups?: string[]
    /**
     * Of the known incidents listed with the article when it was read (record
     * ids, and LEAD- keys of open groups), the one its reading names
     * (known_incident), when it was among them. Before DECISIONS.md item 104
     * the whole short list was kept; now the list is the whole inbox, so only
     * its size is (known_listed).
     */
    known?: string[]
    /** How many known incidents were listed with the article when it was read (DECISIONS.md, item 104). */
    known_listed?: number
    match?: StoredMatch | null
    article?: ArticleDetails | null
    /** When the regrouping step (src/server/jobs/news/groups.ts) last compared this lead's reading, and with what: it is compared again only with incidents not in the list. */
    group_check?: { at: string; against: string[] }
    /**
     * When the inbox was last sorted into incidents with this article's lead
     * among them (src/server/jobs/news/sort.ts): why it was set aside, if it
     * was, or the incident the sort thought it may report but was unsure of
     * (a LEAD- key or a record's id), for the editors to decide.
     */
    sort_check?: { at: string; set_aside?: string; maybe?: { id: string; reason: string } }
    /** When the article, read from its headline only, was last looked up to be read again in full, and how that went (src/server/jobs/news/reread.ts). */
    reread?: RereadMark
    /** For a source found by research: what it was read for (src/server/jobs/research/import.ts). */
    research?: ResearchMark
  }

/**
 * A look-up to read an article again in full: read (its reading is the new
 * one), not found (not looked up again), the same article as one the scan
 * has, or GDELT did not answer, or the reading failed (looked up again later).
 */
export type RereadMark = { at: string; outcome: 'read' | 'not_found' | 'same_article' | 'no_answer' | 'failed'; tries: number; why?: string }

/**
 * The lookups of an article's own page, for an article not read in full
 * (src/server/jobs/news/scan.ts): its outlet's sitemaps each time, and a web
 * search on the first and third.
 */
export type NewsLookup = {
  /** Lookups so far. */
  tries: number
  /** When the last was made (ISO). */
  at: string
  /** When the next is due (ISO); null when no more will be made. */
  next: string | null
  /** How the last found the article, or null when it did not. */
  how: 'page' | 'sitemap' | 'search' | null
  /** Why the article is still not read in full, after the last. */
  why?: string
  /** Web searches run for it, in all. */
  searches: number
  /** The Google News link it was found through, once its own article was found. */
  via?: string
  /** The words of its page when last read, so a page that has not changed is not read by the model again. */
  words?: number
}

export type NewsUsage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

// ---------------------------------------------------------------------------
// Closing readings without an editor (DECISIONS.md, item 95)
// ---------------------------------------------------------------------------

/**
 * How a lead the scan closed by itself begins its triage reason. Leads closed
 * by hand in production on December 22, 2026 used the same words, so the
 * inbox recognizes both: status out_of_scope, triaged by the news scan's
 * account, and a reason starting with this.
 */
export const AUTO_CLOSED_REASON_PREFIX = 'Closed automatically by the news scan: '

export type AutoCloseReason = 'not_relevant' | 'outside_us' | 'roundup'

const OUTSIDE_US = /\boutside (?:of )?the (?:United States|U\.S\.?|US)(?![a-z])/i

/**
 * Why a reading is closed without reaching the editors, or null when it goes
 * to them: judged not relevant (at any confidence), a roundup of headlines,
 * or an incident outside the United States (no state, and the model says it
 * happened abroad, so a US article that names no state is not closed).
 * Readings stored before the scan asked about the last two are read by their
 * reason (`legacy`, for the one-time cleanup of the inbox).
 */
export function autoCloseReason(a: Pick<StoredAssessment, 'relevance' | 'state_code' | 'reason' | 'outside_us' | 'roundup'>, opts: { legacy?: boolean } = {}): AutoCloseReason | null {
  if (a.roundup === true) return 'roundup'
  if (!a.state_code && (a.outside_us === true || (opts.legacy && a.outside_us === undefined && OUTSIDE_US.test(a.reason ?? '')))) return 'outside_us'
  if (a.relevance === 'not_relevant') return 'not_relevant'
  return null
}

const CLOSE_WHY: Record<AutoCloseReason, string> = {
  not_relevant: '',
  outside_us: 'The incident took place outside the United States. ',
  roundup: 'A roundup of several stories, not a report of one incident; each is read on its own. ',
}

/** The triage reason of a lead closed automatically: the prefix, why, and the model's own reason. */
export function autoClosedTriageReason(why: AutoCloseReason, modelReason: string | null | undefined): string {
  const reason = modelReason?.trim() || 'Judged outside the inclusion criteria.'
  return `${AUTO_CLOSED_REASON_PREFIX}${CLOSE_WHY[why]}${reason}`.slice(0, 2000)
}

/**
 * What a lead is called in the inbox and on its page: its incident, as the
 * scan's reading of its best-informed report titles it (public_title: factual,
 * naming no one), or else the headline it shows. A lead is an incident with its
 * reports, not what one article said of it ("Officials react to ..."); the
 * article's own headline is listed with it as its report.
 */
export function leadTitle(headline: string, reading: Pick<StoredAssessment, 'public_title'> | null | undefined): string {
  return reading?.public_title?.trim() || headline
}

/**
 * A lead the scan closed by itself (or that was closed by hand the same way):
 * out of scope, or a duplicate of a record already here that it could add nothing to.
 */
export function isAutoClosedLead(lead: { status: string; triagedBy: string | null; triageReason: string | null }, newsScanActorId: string): boolean {
  return (lead.status === 'out_of_scope' || lead.status === 'duplicate') && lead.triagedBy === newsScanActorId && !!lead.triageReason?.startsWith(AUTO_CLOSED_REASON_PREFIX)
}
