/**
 * One incident, many articles (DECISIONS.md, item 98: "the more sources a
 * single event has the better"). Before an incident is a record, the articles
 * that report it are kept together: one lead per incident (an open group),
 * every article that reports it linked to that lead (news_candidates.lead_id),
 * and the record put to the editors built from the best-informed of them,
 * citing all of them (src/server/admin/lead-group.ts). Once it is a record,
 * later reports reach it as they always have (./coverage.ts, and
 * leads.matched_incident_id for the editors).
 *
 *  - inboxRegister(): every incident known, given with each reading (item
 *    104): the records on the site of the last fifteen months and every open
 *    group, so an article is placed in the incident it reports, and a
 *    follow-up story that does not name the place (an honor for the victims,
 *    a vigil, a funeral) is tied to its incident whatever its wording.
 *  - knownIncidents(): the short list of known incidents a lead is compared
 *    with when the leads are regrouped: records on the site and open groups,
 *    chosen by a date window and by wording (pg_trgm), with the most serious
 *    recent ones.
 *  - possibleGroups(): open groups in the same place within a week, compared
 *    as the possible duplicates among records are.
 *  - joinGroup(): an article judged to report an open group's incident joins
 *    its lead instead of making another.
 *  - regroupLeads(): at the start of a pass, open leads the scan made, and leads
 *    it closed for want of a place, whose reading reports a known incident are
 *    joined to it. Never a lead an editor has triaged. Safe to repeat: a lead
 *    is compared again only with incidents it was not compared with before
 *    (group_check on its reading).
 */
import 'server-only'
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { adminDb, type AdminTx } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, incidents, leads, newsCandidates, publishedIncidents } from '@/db/schema'
import { INCIDENT_TYPES, type IncidentType, type TargetType } from '@/db/enums'
import { addDays, todayIso } from '@/lib/format'
import { AUTO_CLOSED_REASON_PREFIX, leadTitle, type NewsAssessment, type NewsUsage, type StoredAssessment, type StoredMatch } from '@/lib/news-assessment'
import { stateByCode, stateByFips } from '@/lib/states'
import { audit } from '@/server/admin/audit'
import type { ArticleInput, CallLimits, KnownIncidentLine, ScanClient } from './assess'
import { findingUpdate } from './autopublish'
import { incidentSentences, judgeSameIncident, loadMatchTargets, summarySentences, type GroupTarget } from './coverage'
import { isBlueskyPostUrl, isGoogleNewsLink } from './parse'
import { publisherHeadline } from './resolve'

type Db = NodePgDatabase | AdminTx
export type Member = typeof newsCandidates.$inferSelect
type Lead = typeof leads.$inferSelect

const DAY_MS = 86_400_000
/** Open groups are leads made in the last 120 days (a 90-day backfill reads articles that old). */
export const GROUP_WINDOW_DAYS = 120
/** Known incidents given with a reading, at most. */
export const MAX_KNOWN = 8
/** Of them, chosen by wording: records and open groups, each at most. */
const MAX_BY_WORDING = 4
/** And the most serious recent ones (a death, or severity 4 or 5, within 60 days), at most. */
const MAX_SERIOUS = 2
const SERIOUS_DAYS = 60
/** Records are known by wording when dated within a year before the article. */
const RECORD_WINDOW_DAYS = 365
/** The least trigram score (pg_trgm word_similarity, 0 to 1) for an incident to be listed by wording. */
export const KNOWN_MIN_SCORE = 0.25
/** Open groups given with a reading, at most: every one in the inbox (item 104), the newest first. */
export const REGISTER_LEADS = 200
/** Records on the site given with a reading, at most, the newest first. */
export const REGISTER_RECORDS = 120
/** Records given with a reading are those dated in the last fifteen months: a year before the oldest article a backfill reads. */
const REGISTER_RECORD_DAYS = 455
/** Other headlines of an open group's reports given with it, at most. */
const REGISTER_HEADLINES = 2

/** An open group's id for the model: LEAD- and the first eight characters of its lead's id. */
export function groupKey(leadId: string): string {
  return `LEAD-${leadId.replace(/-/g, '').slice(0, 8).toUpperCase()}`
}

const GROUP_KEY = /^LEAD-([0-9A-F]{8})$/

/**
 * The reading named this open incident (known_incident), and the comparison
 * names it too: two looks agree, so the article joins it even when the
 * comparison is unsure, as it is when only a headline could be read. Only an
 * open incident (a lead), never a record: a lead with several reports is
 * never published by itself (an editor builds its record from all of them),
 * so a wrong one is seen before anything is published.
 */
export function namedTheSame(a: Pick<StoredAssessment, 'known_incident'>, said: string): boolean {
  const named = (a.known_incident ?? '').trim().toUpperCase()
  return !!named && named === said.trim().toUpperCase() && GROUP_KEY.test(named)
}

/** The lead a group key names, among leads made in the window (null for a record id, or no such lead). */
export async function leadIdForKey(db: Db, key: string | null | undefined): Promise<string | null> {
  const m = GROUP_KEY.exec((key ?? '').trim().toUpperCase())
  if (!m) return null
  const rows = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(sql`${leads.id}::text LIKE ${`${m[1]!.toLowerCase()}-%`}`, IN_WINDOW))
    .limit(2)
  return rows.length === 1 ? rows[0]!.id : null
}

function validIso(v: string | null | undefined): string | null {
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null
  const d = new Date(`${v}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null
}

const daysApart = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS
const fold = (s: string | null | undefined) => (s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').trim().toLowerCase()

/** The article was read in full (its page, or a Bluesky post's own text), not only its headline or the feed's snippet. */
export function readInFull(m: Pick<Member, 'url' | 'assessment'>): boolean {
  // Claude found the text it read was not the whole article (DECISIONS.md, item 106).
  if (m.assessment?.complete === false) return false
  // A Bluesky post is read whole from the feed.
  if (isBlueskyPostUrl(m.url)) return true
  const details = m.assessment?.article
  if (details?.from_page !== undefined) return details.from_page
  // Readings stored before from_page was kept: the page's own title is there only when the page was read.
  return !!details?.title && !isGoogleNewsLink(m.url)
}

const CONFIDENCE_RANK = { high: 2, medium: 1, low: 0 } as const
/**
 * Of sources that inform the record equally well, the more authoritative kind:
 * an official record, then a government report, the news, a study, and last
 * an advocate's or a person's own account. Only research gives a source's
 * kind; the scan's own articles count as news (DECISIONS.md, item 107).
 */
const KIND_RANK: Partial<Record<string, number>> = { court_record: 4, prosecutor: 4, police: 4, government: 3, news: 2, academic: 1 }
/** Then the more exact date: to the day (as a reading that does not say is taken), the month, or only the year. */
const PRECISION_RANK = { day: 3, month: 2, year: 1 } as const

/**
 * How well an article informs its incident's record: relevant, the place, read
 * in full, the date, the type; then whether it has a title and summary to
 * publish, which only a report of the incident itself has (the first source
 * gives the record its text, and one with none would leave it written from the
 * fields, while a later source's legal steps and facts are added either way);
 * then the confidence, which is in the incident's relevance, not in its account,
 * and how much it states; then, among equals, the kind of source and how exact
 * its date is.
 */
function informed(m: Pick<Member, 'url' | 'assessment'>): number[] {
  const a = m.assessment
  if (!a) return [-1]
  const stated = [a.incident_date, a.city, a.state_code, a.target_type, a.severity, a.legal_status, a.deaths, a.injuries].filter((v) => v !== null && v !== undefined).length
  const dated = !!validIso(a.incident_date)
  return [
    a.relevance === 'not_relevant' ? 0 : 1,
    a.state_code ? 1 : 0,
    readInFull(m) ? 1 : 0,
    dated ? 1 : 0,
    a.incident_types.length ? 1 : 0,
    a.public_title?.trim() && a.public_summary?.some((s) => s.trim()) ? 1 : 0,
    CONFIDENCE_RANK[a.confidence] ?? 0,
    stated + a.incident_types.length + a.bias_indicators.length + (a.public_summary?.length ?? 0) + (a.legal_steps?.length ?? 0) + (a.statements?.length ?? 0),
    KIND_RANK[a.article?.source_type ?? 'news'] ?? 0,
    dated ? PRECISION_RANK[a.date_precision ?? 'day'] : 0,
  ]
}

/** The day an article was published, as its page gives it (research gives each source's); one that gives none comes after those that do. */
const publishedDay = (m: Pick<Member, 'assessment'>) => validIso(m.assessment?.article?.published_date) ?? '9999-12-31'
/** Strings in the order of their code units, the same in every locale. */
const inCodeOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * An incident's articles, best-informed first: the first is the group's
 * primary. Among equals, the oldest first; of those filed at the same moment,
 * as research files an incident's sources, the one published first, then the
 * one whose address comes first, so that the database's random ids never
 * decide which one a record is built from.
 */
export function rankMembers<T extends Pick<Member, 'id' | 'url' | 'assessment' | 'createdAt'>>(members: readonly T[]): T[] {
  const keyed = members.map((m) => ({ m, k: informed(m) }))
  keyed.sort((x, y) => {
    for (let i = 0; i < Math.max(x.k.length, y.k.length); i++) if ((x.k[i] ?? -1) !== (y.k[i] ?? -1)) return (y.k[i] ?? -1) - (x.k[i] ?? -1)
    return (
      x.m.createdAt.getTime() - y.m.createdAt.getTime() ||
      inCodeOrder(publishedDay(x.m), publishedDay(y.m)) ||
      inCodeOrder(x.m.url, y.m.url) ||
      x.m.id.localeCompare(y.m.id)
    )
  })
  return keyed.map((x) => x.m)
}

/** Leads made in the window, by the database's clock (a lead's creation time is the database's). */
export const IN_WINDOW = sql`${leads.createdAt} >= now() - make_interval(days => ${GROUP_WINDOW_DAYS})`

/** A lead the scan made and no one has triaged: an open group. */
export const OPEN_LEAD = and(eq(leads.status, 'new'), isNull(leads.incidentId), isNull(leads.submissionId), isNull(leads.triagedBy), inArray(leads.source, ['news_monitor', 'org_feed']))

export function isOpenLead(l: Pick<Lead, 'status' | 'incidentId' | 'submissionId' | 'triagedBy' | 'source'>): boolean {
  return l.status === 'new' && !l.incidentId && !l.submissionId && !l.triagedBy && (l.source === 'news_monitor' || l.source === 'org_feed')
}

/** A lead the scan closed by itself (out of scope or a duplicate), with its reason: it may be reopened or regrouped by the scan. */
function scanClosed(l: Pick<Lead, 'status' | 'triagedBy' | 'triageReason' | 'submissionId'>): boolean {
  return (l.status === 'out_of_scope' || l.status === 'duplicate') && l.triagedBy === NEWS_SCAN_ACTOR_ID && !!l.triageReason?.startsWith(AUTO_CLOSED_REASON_PREFIX) && !l.submissionId
}

/**
 * Each lead's articles with a reading, best-informed first: the reports of its
 * incident (status lead), or every article linked to it (`anyStatus`, for a
 * lead closed by the scan, whose articles are closed).
 */
export async function leadMembers(db: Db, leadIds: readonly string[], opts: { anyStatus?: boolean } = {}): Promise<Map<string, Member[]>> {
  const out = new Map<string, Member[]>()
  if (!leadIds.length) return out
  const rows = await db
    .select()
    .from(newsCandidates)
    .where(and(inArray(newsCandidates.leadId, [...new Set(leadIds)]), isNotNull(newsCandidates.assessment), opts.anyStatus ? undefined : eq(newsCandidates.status, 'lead')))
  for (const r of rows) out.set(r.leadId!, [...(out.get(r.leadId!) ?? []), r])
  for (const [k, v] of out) out.set(k, rankMembers(v))
  return out
}

/** An open group as the scan compares articles with it. */
export type OpenGroup = {
  leadId: string
  key: string
  members: Member[]
  primary: Member
  title: string
  /** The incident's date as the best-informed article gives it, else the lead's. */
  date: string | null
  datePrecision: string
  city: string | null
  stateFips: string | null
  types: IncidentType[]
  target: TargetType | null
  sentences: string[]
  serious: boolean
}

/** An open group from its lead and its articles (ranked). */
export function describeGroup(lead: Pick<Lead, 'id' | 'publishedDate' | 'createdAt'>, members: readonly Member[]): OpenGroup | null {
  const primary = members[0]
  const a = primary?.assessment
  if (!primary || !a) return null
  const title = leadTitle(publisherHeadline(primary.headline, primary.outlet), a)
  const date = validIso(a.incident_date)
  // A field the primary leaves out, from the next article that states it.
  const first = <T>(get: (x: StoredAssessment) => T | null | undefined) => {
    for (const m of members) {
      const v = m.assessment ? get(m.assessment) : null
      if (v !== null && v !== undefined && v !== '') return v
    }
    return null
  }
  const state = stateByCode(first((x) => x.state_code))
  return {
    leadId: lead.id,
    key: groupKey(lead.id),
    members: [...members],
    primary,
    title,
    date: date ?? first((x) => validIso(x.incident_date)) ?? lead.publishedDate ?? todayIso(lead.createdAt),
    datePrecision: date ? (a.date_precision ?? 'day') : 'day',
    city: state ? (first((x) => (stateByCode(x.state_code)?.fips === state.fips ? x.city?.trim() || null : null)) ?? null) : null,
    stateFips: state?.fips ?? null,
    types: INCIDENT_TYPES.filter((t) => members.some((m) => m.assessment?.incident_types.includes(t))),
    target: first((x) => x.target_type) ?? null,
    sentences: incidentSentences(a),
    serious: members.some((m) => (m.assessment?.severity ?? 0) >= 4 || (m.assessment?.deaths ?? 0) > 0),
  }
}

function placeName(city: string | null, stateFips: string | null): string {
  return [city, stateByFips(stateFips)?.name].filter(Boolean).join(', ')
}

function reportsLine(n: number): string {
  return `not yet published; ${n} news report${n === 1 ? '' : 's'}, an editor is checking it`
}

/** An open group as listed with a reading. */
export function groupLine(g: OpenGroup): KnownIncidentLine {
  return { id: g.key, title: g.title, place: placeName(g.city, g.stateFips), date: g.date, status: reportsLine(g.members.length), summary: g.sentences[0] ?? '' }
}

/** The words of a text, for telling which of a lead's articles report something else. */
function wordsOf(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2))
}

/** How much of the shorter text the other has: 1 when it holds all its words. */
function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0
  for (const w of a) if (b.has(w)) shared += 1
  return shared / Math.max(1, Math.min(a.size, b.size))
}

/**
 * Up to `max` of the texts, each once: the first `byRank` in their order (best-
 * informed first), then each time the one least like those taken, so that a
 * large lead shows the range of what its articles report (a rally after an
 * attack, say, not only the attack).
 */
export function varied<T>(items: readonly T[], text: (t: T) => string, max: number, byRank: number): T[] {
  const seen = new Set<string>()
  const distinct: { item: T; words: Set<string> }[] = []
  for (const item of items) {
    const key = text(item).trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    distinct.push({ item, words: wordsOf(key) })
  }
  const taken = distinct.slice(0, Math.min(byRank, max))
  const rest = distinct.slice(taken.length)
  while (taken.length < max && rest.length) {
    let pick = 0
    let least = Infinity
    rest.forEach((r, i) => {
      const like = Math.max(...taken.map((t) => overlap(r.words, t.words)))
      if (like < least) {
        least = like
        pick = i
      }
    })
    taken.push(rest.splice(pick, 1)[0]!)
  }
  return taken.map((t) => t.item)
}

/**
 * An open group as listed with every reading: its title, place, date and a
 * sentence, and up to two other headlines of its reports, those least like
 * its title (a statement, a vigil), so a follow-up is placed whatever it
 * names. Nothing that changes as reports join it (their number), so the list
 * stays the same through a pass.
 */
export function registerLine(g: OpenGroup): KnownIncidentLine {
  const headlines = g.members.map((m) => publisherHeadline(m.headline, m.outlet))
  const also = varied([g.title, ...headlines], (h) => h, REGISTER_HEADLINES + 1, 1).slice(1)
  return { id: g.key, title: g.title, place: placeName(g.city, g.stateFips), date: g.date, status: 'in the inbox, not yet published', summary: g.sentences[0] ?? '', also }
}

/**
 * Every incident a reading may report (DECISIONS.md, item 104): the records on
 * the site dated in the last fifteen months, and every open group (the leads
 * the scan made in the last 120 days that no editor has triaged), the newest
 * first. A pass builds it once, so each article it reads is given the same
 * list, cached with the instructions; `createdSince` lists only the groups of
 * leads made since then (and no records): those a pass found after building
 * its list. `exclude` leaves out groups already listed.
 */
export async function inboxRegister(db: Db, today: string, opts: { createdSince?: Date; exclude?: ReadonlySet<string> } = {}): Promise<KnownIncidentLine[]> {
  const [records, rows] = await Promise.all([
    opts.createdSince
      ? Promise.resolve([])
      : db
          .select({ id: publishedIncidents.id, title: publishedIncidents.title, summary: publishedIncidents.summary, city: publishedIncidents.city, stateFips: publishedIncidents.stateFips, dateStart: publishedIncidents.dateStart })
          .from(publishedIncidents)
          .where(gte(publishedIncidents.dateStart, addDays(today, -REGISTER_RECORD_DAYS)))
          .orderBy(desc(publishedIncidents.dateStart), asc(publishedIncidents.id))
          .limit(REGISTER_RECORDS),
    db
      .select({ id: leads.id, publishedDate: leads.publishedDate, createdAt: leads.createdAt })
      .from(leads)
      .where(and(OPEN_LEAD, IN_WINDOW, opts.createdSince ? gte(leads.createdAt, opts.createdSince) : undefined))
      .orderBy(desc(leads.createdAt), asc(leads.id))
      .limit(REGISTER_LEADS),
  ])
  const members = await leadMembers(
    db,
    rows.map((r) => r.id),
  )
  const groups = rows.flatMap((r) => {
    const g = describeGroup(r, members.get(r.id) ?? [])
    return g && !opts.exclude?.has(g.key) ? [g] : []
  })
  return [
    ...records.map((r) => ({ id: r.id, title: r.title, place: placeName(r.city, r.stateFips), date: r.dateStart, status: 'on the site', summary: summarySentences(r.summary)[0] ?? '' })),
    ...groups.map(registerLine),
  ]
}

/** What is kept of the known incidents listed with a reading: the one it names, when it was listed, and how many were. */
export function knownKept(named: string | null | undefined, lines: readonly KnownIncidentLine[]): Pick<StoredAssessment, 'known' | 'known_listed'> {
  const key = (named ?? '').trim().toUpperCase()
  return { known: key && lines.some((k) => k.id.toUpperCase() === key) ? [key] : [], known_listed: lines.length }
}

/** An open group as compared with an article. */
export function groupTarget(g: OpenGroup): GroupTarget {
  return {
    id: g.key,
    leadId: g.leadId,
    title: g.title,
    sentences: g.sentences,
    date: g.date ?? 'not known',
    datePrecision: g.datePrecision,
    place: placeName(g.city, g.stateFips),
    types: g.types,
    target: g.target,
    status: reportsLine(g.members.length),
  }
}

/** The open groups of these leads (those still open), as compared with an article. */
export async function openGroups(db: Db, leadIds: readonly string[]): Promise<OpenGroup[]> {
  if (!leadIds.length) return []
  const rows = await db
    .select({ id: leads.id, publishedDate: leads.publishedDate, createdAt: leads.createdAt })
    .from(leads)
    .where(and(inArray(leads.id, [...new Set(leadIds)]), OPEN_LEAD))
  const members = await leadMembers(db, rows.map((r) => r.id))
  const byId = new Map(rows.map((r) => [r.id, r]))
  return leadIds.flatMap((id) => {
    const lead = byId.get(id)
    const g = lead ? describeGroup(lead, members.get(id) ?? []) : null
    return g ? [g] : []
  })
}

/** Records in the same state (and city, when known) within a week of the date: the possible duplicates of a reading. */
export async function recordsNear(a: Pick<NewsAssessment, 'state_code' | 'incident_date' | 'city'>, fallbackDate: string, db: Db = adminDb()): Promise<string[]> {
  const state = a.state_code ? stateByCode(a.state_code) : undefined
  if (!state) return []
  const day = a.incident_date && /^\d{4}-\d{2}-\d{2}$/.test(a.incident_date) ? a.incident_date : fallbackDate
  const rows = await db
    .select({ id: incidents.id })
    .from(incidents)
    .where(
      and(
        eq(incidents.stateFips, state.fips),
        // Not a record combined into another (DECISIONS.md, item 99): the one it was combined into is listed instead.
        isNull(incidents.combinedInto),
        a.city ? sql`(${incidents.city} IS NULL OR lower(${incidents.city}) = lower(${a.city}))` : undefined,
        gte(incidents.dateStart, addDays(day, -7)),
        lt(incidents.dateStart, addDays(day, 8)),
      ),
    )
    .orderBy(asc(incidents.id))
    .limit(5)
  return rows.map((r) => r.id)
}

/** Open groups in the same state (and city, when both name one) within a week of the reading's date: compared with it as possible duplicates. */
export async function possibleGroups(db: Db, a: Pick<StoredAssessment, 'state_code' | 'city' | 'incident_date'>, fallbackDate: string, exclude: string | null): Promise<string[]> {
  const state = a.state_code ? stateByCode(a.state_code) : undefined
  if (!state) return []
  const day = validIso(a.incident_date) ?? fallbackDate
  const rows = await db
    .select({
      leadId: leads.id,
      publishedDate: leads.publishedDate,
      createdAt: leads.createdAt,
      city: sql<string | null>`${newsCandidates.assessment} ->> 'city'`,
      date: sql<string | null>`${newsCandidates.assessment} ->> 'incident_date'`,
    })
    .from(newsCandidates)
    .innerJoin(leads, eq(leads.id, newsCandidates.leadId))
    .where(
      and(
        OPEN_LEAD,
        eq(newsCandidates.status, 'lead'),
        sql`${newsCandidates.assessment} ->> 'state_code' = ${state.code}`,
        IN_WINDOW,
        exclude ? ne(leads.id, exclude) : undefined,
      ),
    )
    .orderBy(asc(leads.createdAt))
  const near = new Set<string>()
  for (const r of rows) {
    const date = validIso(r.date) ?? r.publishedDate ?? todayIso(r.createdAt)
    const sameCity = !a.city?.trim() || !r.city?.trim() || fold(a.city) === fold(r.city)
    if (sameCity && daysApart(date, day) <= 7) near.add(r.leadId)
  }
  return [...near].slice(0, 3)
}

export type KnownQuery = {
  /** The article's headline as its publisher wrote it. */
  headline: string
  /** Its text, or what is known of it (the first part is used). */
  text: string
  /** Its date, YYYY-MM-DD. */
  day: string
  /** Leads not to list (the article's own). */
  excludeLeadIds?: readonly string[]
}

export type Known = {
  lines: KnownIncidentLine[]
  /** The records listed, by id, and each one's state. */
  records: string[]
  recordStates: Map<string, string>
  /** The open groups listed, by key. */
  groups: Map<string, OpenGroup>
}

/**
 * The known incidents an article may report, for its reading: published
 * records dated within a year before it and open groups (leads of the last
 * 120 days), each scored by wording against the headline and the start of the
 * text (pg_trgm word_similarity, both ways), the four best of each above
 * KNOWN_MIN_SCORE; and the two most serious within 60 days of its date, which
 * follow-up stories (vigils, funerals, honors, trials) report most. Eight at most.
 */
export async function knownIncidents(db: Db, q: KnownQuery): Promise<Known> {
  const short = q.headline.slice(0, 300)
  const long = `${q.headline} ${q.text}`.slice(0, 1500)
  const exclude = [...(q.excludeLeadIds ?? [])]

  const recordScore = sql<number>`greatest(word_similarity(${short}, ${publishedIncidents.searchText}), word_similarity(${publishedIncidents.title}, ${long}))`
  const recordCols = {
    id: publishedIncidents.id,
    title: publishedIncidents.title,
    summary: publishedIncidents.summary,
    city: publishedIncidents.city,
    stateFips: publishedIncidents.stateFips,
    dateStart: publishedIncidents.dateStart,
    serious: sql<boolean>`(coalesce(${publishedIncidents.severity}, 0) >= 4 OR coalesce(${publishedIncidents.deaths}, 0) > 0)`,
  }
  const [byWording, serious] = await Promise.all([
    db
      .select({ ...recordCols, score: recordScore.mapWith(Number) })
      .from(publishedIncidents)
      .where(and(gte(publishedIncidents.dateStart, addDays(q.day, -RECORD_WINDOW_DAYS)), lte(publishedIncidents.dateStart, addDays(q.day, 1))))
      .orderBy(desc(recordScore), asc(publishedIncidents.id))
      .limit(MAX_BY_WORDING),
    db
      .select({ ...recordCols, score: sql<number>`0`.mapWith(Number) })
      .from(publishedIncidents)
      .where(
        and(
          sql`(coalesce(${publishedIncidents.severity}, 0) >= 4 OR coalesce(${publishedIncidents.deaths}, 0) > 0)`,
          gte(publishedIncidents.dateStart, addDays(q.day, -SERIOUS_DAYS)),
          lte(publishedIncidents.dateStart, addDays(q.day, 1)),
        ),
      )
      .orderBy(desc(publishedIncidents.dateStart), asc(publishedIncidents.id))
      .limit(MAX_SERIOUS),
  ])

  const text = sql`${newsCandidates.headline} || ' ' || coalesce(${newsCandidates.assessment} ->> 'public_title', '') || ' ' || coalesce(${newsCandidates.assessment} ->> 'summary', '') || ' ' || coalesce(${newsCandidates.assessment} ->> 'city', '')`
  const groupScore = sql<number>`max(greatest(word_similarity(${short}, ${text}), word_similarity(${newsCandidates.headline}, ${long})))`
  const openReports = and(
    OPEN_LEAD,
    eq(newsCandidates.status, 'lead'),
    isNotNull(newsCandidates.assessment),
    sql`${newsCandidates.assessment} ->> 'relevance' <> 'not_relevant'`,
    IN_WINDOW,
    exclude.length ? notInArray(leads.id, exclude) : undefined,
  )
  const numberAt = (field: string) => sql`(CASE WHEN jsonb_typeof(${newsCandidates.assessment} -> ${field}) = 'number' THEN (${newsCandidates.assessment} ->> ${field})::numeric ELSE 0 END)`
  const [groupsByWording, seriousGroups] = await Promise.all([
    db
      .select({ leadId: newsCandidates.leadId, score: groupScore.mapWith(Number) })
      .from(newsCandidates)
      .innerJoin(leads, eq(leads.id, newsCandidates.leadId))
      .where(openReports)
      .groupBy(newsCandidates.leadId)
      .orderBy(desc(groupScore), asc(newsCandidates.leadId))
      .limit(MAX_BY_WORDING),
    db
      .selectDistinct({ leadId: newsCandidates.leadId })
      .from(newsCandidates)
      .innerJoin(leads, eq(leads.id, newsCandidates.leadId))
      .where(and(openReports, or(sql`${numberAt('severity')} >= 4`, sql`${numberAt('deaths')} > 0`)))
      .limit(20),
  ])

  const wordingGroups = groupsByWording.filter((g) => g.score >= KNOWN_MIN_SCORE)
  const groupIds = [...new Set([...wordingGroups.map((g) => g.leadId!), ...seriousGroups.map((g) => g.leadId!)])]
  const described = new Map((await openGroups(db, groupIds)).map((g) => [g.leadId, g]))

  type Entry = { line: KnownIncidentLine; score: number; record?: string; stateFips?: string; group?: OpenGroup }
  const recordEntry = (r: (typeof byWording)[number]): Entry => ({
    line: { id: r.id, title: r.title, place: placeName(r.city, r.stateFips), date: r.dateStart, status: 'on the site', summary: summarySentences(r.summary)[0] ?? '' },
    score: r.score,
    record: r.id,
    stateFips: r.stateFips,
  })
  const entries: Entry[] = [
    ...byWording.filter((r) => r.score >= KNOWN_MIN_SCORE).map(recordEntry),
    ...wordingGroups.flatMap((g) => {
      const d = described.get(g.leadId!)
      return d ? [{ line: groupLine(d), score: g.score, group: d }] : []
    }),
  ].sort((x, y) => y.score - x.score)
  const extra: Entry[] = [
    ...serious.map(recordEntry),
    ...seriousGroups.flatMap((g) => {
      const d = described.get(g.leadId!)
      return d && d.serious && d.date && daysApart(d.date, q.day) <= SERIOUS_DAYS ? [{ line: groupLine(d), score: 0, group: d }] : []
    }),
  ]
    .sort((x, y) => (y.line.date ?? '').localeCompare(x.line.date ?? ''))
    .filter((e) => !entries.some((w) => w.line.id === e.line.id))
    .slice(0, MAX_SERIOUS)
  const chosen = [...entries.slice(0, MAX_KNOWN - extra.length), ...extra].slice(0, MAX_KNOWN)
  return {
    lines: chosen.map((e) => e.line),
    records: chosen.flatMap((e) => (e.record ? [e.record] : [])),
    recordStates: new Map(chosen.flatMap((e) => (e.record && e.stateFips ? [[e.record, e.stateFips] as const] : []))),
    groups: new Map(chosen.flatMap((e) => (e.group ? [[e.group.key, e.group] as const] : []))),
  }
}

// ---------------------------------------------------------------------------
// Joining a group, and merging two
// ---------------------------------------------------------------------------

/** The lead shows its best-informed article: headline, address, outlet and date. */
export async function refreshLeadFace(tx: AdminTx, leadId: string): Promise<void> {
  const members = (await leadMembers(tx, [leadId])).get(leadId) ?? []
  const p = members[0]
  if (!p) return
  const details = p.assessment?.article
  const page = details?.published_date && validIso(details.published_date)
  await tx
    .update(leads)
    .set({ headline: p.headline, url: p.url, outlet: details?.outlet ?? p.outlet, publishedDate: page || (p.publishedAt ? todayIso(p.publishedAt) : null) })
    .where(eq(leads.id, leadId))
}

/** The reason a lead is closed with when its articles are now another lead's: the incident's. */
function groupedReason(into: string, why: string): string {
  return `${AUTO_CLOSED_REASON_PREFIX}Another report of the incident of lead ${into}; its articles are listed there as reports of that incident.${why ? ` ${why}` : ''}`.slice(0, 2000)
}

/** A lead left with no reports once its article joined another: closed as a duplicate of that one, when the scan made or closed it. */
async function retireIfEmpty(tx: AdminTx, leadId: string, into: string, why: string): Promise<void> {
  const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update')
  if (!lead || !(isOpenLead(lead) || scanClosed(lead))) return
  const [left] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(newsCandidates)
    .where(and(eq(newsCandidates.leadId, leadId), eq(newsCandidates.status, 'lead')))
  if (Number(left?.n ?? 0) > 0) return
  await tx
    .update(leads)
    .set({ status: 'duplicate', triageReason: groupedReason(into, why), triagedBy: NEWS_SCAN_ACTOR_ID, triagedAt: new Date(), incidentId: null })
    .where(eq(leads.id, leadId))
  await audit(tx, NEWS_SCAN_ACTOR_ID, 'lead.duplicate', 'lead', leadId, { via: 'news_scan', auto_closed: true, grouped_into: into })
}

export type JoinReading = { assessment: StoredAssessment; model: string; usage: NewsUsage | null; note?: string | null }

/**
 * The article joins an open group: linked to its lead as another report of
 * the incident, with its reading. The lead then shows its best-informed
 * article. False when the lead is no longer open (an editor triaged it meanwhile).
 */
export async function joinGroup(c: Pick<Member, 'id' | 'leadId'>, reading: JoinReading, leadId: string): Promise<boolean> {
  return adminDb().transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update')
    if (!lead || !isOpenLead(lead)) return false
    await tx
      .update(newsCandidates)
      .set({ ...reading, status: 'lead', leadId, claimedAt: null, assessedAt: new Date() })
      .where(eq(newsCandidates.id, c.id))
    if (c.leadId && c.leadId !== leadId) await retireIfEmpty(tx, c.leadId, leadId, '')
    await refreshLeadFace(tx, leadId)
    await audit(tx, null, 'lead.grouped', 'lead', leadId, {
      via: 'news_scan',
      candidate: c.id,
      relevance: reading.assessment.relevance,
      confidence: reading.assessment.confidence,
      from: c.leadId ?? null,
    })
    return true
  })
}

/**
 * Lead `from` joins lead `into`: its articles become reports of `into`'s
 * incident, and it is closed as a duplicate of it, by the scan. `from` is a
 * lead the scan made and no one triaged, or one it closed by itself; `into`
 * is open. Both are locked and checked again, so a lead an editor triaged
 * meanwhile is left as it is (false).
 */
export async function mergeLeads(from: string, into: string, why: string): Promise<boolean> {
  if (from === into) return false
  return adminDb().transaction(async (tx) => {
    const locked = await tx
      .select()
      .from(leads)
      .where(inArray(leads.id, [from, into]))
      .orderBy(asc(leads.id))
      .for('update')
    const src = locked.find((l) => l.id === from)
    const dst = locked.find((l) => l.id === into)
    if (!src || !dst || !isOpenLead(dst) || !(isOpenLead(src) || scanClosed(src))) return false
    const moved = await tx
      .update(newsCandidates)
      .set({ leadId: into, status: 'lead' })
      .where(and(eq(newsCandidates.leadId, from), inArray(newsCandidates.status, ['lead', 'closed']), isNotNull(newsCandidates.assessment)))
      .returning({ id: newsCandidates.id })
    await tx
      .update(leads)
      .set({ status: 'duplicate', triageReason: groupedReason(into, why), triagedBy: NEWS_SCAN_ACTOR_ID, triagedAt: new Date(), incidentId: null })
      .where(eq(leads.id, from))
    await refreshLeadFace(tx, into)
    await audit(tx, NEWS_SCAN_ACTOR_ID, 'lead.duplicate', 'lead', from, { via: 'news_scan', auto_closed: true, grouped_into: into, moved: moved.map((m) => m.id) })
    await audit(tx, null, 'lead.grouped', 'lead', into, { via: 'news_scan', merged: from, candidates: moved.map((m) => m.id) })
    return true
  })
}

// ---------------------------------------------------------------------------
// Regrouping, at the start of a pass
// ---------------------------------------------------------------------------

export type RegroupOptions = {
  client: ScanClient
  model: string
  /** Each comparison's limits (with endBy, cut to answer by then). */
  limits: CallLimits
  now: () => Date
  /** Epoch milliseconds after which no comparison is started. */
  until: number
  /** Comparisons at most. */
  maxCompare: number
  /** Leads looked at, at most (the database work for each is a few queries). */
  maxExamine: number
  /** Comparisons sent at once. */
  parallel?: number
}

export type RegroupResult = {
  /** Leads compared with the known incidents. */
  compared: number
  /** Leads joined to another lead's incident. */
  grouped: number
  /** Leads now naming the record they report (an update lead), or closed as its duplicate. */
  matched: number
  /** Why the model could not be used, when it could not: the pass reads nothing either. */
  setupError?: string
}

/** The comparison's article, for a lead read earlier: its text is not kept, so its reading stands for it. */
function earlierArticle(p: Member, today: string): ArticleInput {
  const details = p.assessment?.article
  return {
    headline: p.headline,
    outlet: details?.outlet ?? p.outlet,
    url: p.url,
    publishedAt: p.publishedAt?.toISOString() ?? null,
    text: `(Read earlier${readInFull(p) ? ' in full' : ', from its headline only'}; its text is not kept. The scan's reading of it follows.)`,
    today,
  }
}

/** The reading's regrouping check, kept so the lead is compared again only with incidents new since. */
async function markChecked(p: Member, keys: readonly string[], match?: StoredMatch): Promise<void> {
  const before = p.assessment?.group_check?.against ?? []
  // On the process's clock, as the leads' and records' times it is compared with.
  const check = { at: new Date().toISOString(), against: [...new Set([...before, ...keys])].slice(-50) }
  await adminDb()
    .update(newsCandidates)
    .set({
      assessment: match
        ? sql`jsonb_set(jsonb_set(${newsCandidates.assessment}, '{group_check}', ${JSON.stringify(check)}::jsonb), '{match}', ${JSON.stringify(match)}::jsonb)`
        : sql`jsonb_set(${newsCandidates.assessment}, '{group_check}', ${JSON.stringify(check)}::jsonb)`,
    })
    .where(eq(newsCandidates.id, p.id))
}

/** A lead to regroup, and what it is compared with. */
type Plan = { lead: Lead; primary: Member; reading: StoredAssessment; keys: string[]; records: string[]; groups: string[] }

/** The incidents a lead may report: in its state (records within a week, open groups, and those its wording matches there), or, with no state, those its wording matches anywhere. */
async function planFor(db: Db, lead: Lead, p: Member, a: StoredAssessment): Promise<Plan> {
  const day = validIso(a.incident_date) ?? (p.publishedAt ? todayIso(p.publishedAt) : todayIso(lead.createdAt))
  const state = stateByCode(a.state_code)
  const known = await knownIncidents(db, { headline: publisherHeadline(p.headline, p.outlet), text: `${a.public_title ?? ''} ${a.summary}`, day, excludeLeadIds: [lead.id] })
  const [nearRecords, nearGroups] = state ? await Promise.all([recordsNear(a, day, db), possibleGroups(db, a, day, lead.id)]) : [[], []]
  // With a state, only incidents there (an open group that names no state may be one).
  const records = [...new Set([...nearRecords, ...known.records.filter((id) => !state || known.recordStates.get(id) === state.fips)])].slice(0, 4)
  const groups = [...new Set([...nearGroups, ...[...known.groups.values()].filter((g) => !state || !g.stateFips || g.stateFips === state.fips).map((g) => g.leadId)])]
    .filter((id) => id !== lead.id)
    .slice(0, 3)
  return { lead, primary: p, reading: a, keys: [...records, ...groups.map(groupKey)], records, groups }
}

/**
 * Open leads the scan made, and leads it closed for want of a place (no state
 * in the reading, not a roundup), each compared once with the known incidents
 * it may report: for a lead with a state, the records and open groups there
 * (within a week, or matched by wording: knownIncidents), and for one with no
 * state, those its wording matches anywhere. One comparison a lead (at most
 * `maxCompare` in all, none started after `until`), and none again until an
 * incident it was not compared with appears. A clear match:
 *
 *  - an open group: the two leads become one, the better-informed (the older
 *    among equals) keeping the other's articles; a closed lead always joins;
 *  - a record: an open lead names it (leads.matched_incident_id), and the vote
 *    proposes adding the article to it; a closed lead is reopened to say so,
 *    or, when it could add nothing (only its headline was read, of a record the
 *    scan published, with nothing new), closed as that record's duplicate.
 *
 * Leads never looked at first, then those place-less, the newest first.
 */
export async function regroupLeads(o: RegroupOptions): Promise<RegroupResult> {
  const db = adminDb()
  const out: RegroupResult = { compared: 0, grouped: 0, matched: 0 }
  const now = o.now()
  const today = todayIso(now)
  const rows = await db
    .select()
    .from(leads)
    .where(
      and(
        IN_WINDOW,
        isNull(leads.submissionId),
        inArray(leads.source, ['news_monitor', 'org_feed']),
        or(
          and(eq(leads.status, 'new'), isNull(leads.incidentId), isNull(leads.triagedBy)),
          and(eq(leads.status, 'out_of_scope'), eq(leads.triagedBy, NEWS_SCAN_ACTOR_ID), sql`starts_with(${leads.triageReason}, ${AUTO_CLOSED_REASON_PREFIX})`),
        ),
      ),
    )
    .orderBy(desc(leads.createdAt))
    .limit(400)
  if (!rows.length) return out
  // Looked at again only when something it may report appeared since: a record published, or, for a lead with no state, a new open lead.
  const [newest] = await db.select({ at: sql<string | null>`max(${publishedIncidents.publishedAt})` }).from(publishedIncidents)
  const newestRecord = newest?.at ? new Date(newest.at).getTime() : 0
  const newestLead = Math.max(0, ...rows.filter((r) => r.status === 'new').map((r) => r.createdAt.getTime()))
  const members = await leadMembers(
    db,
    rows.map((r) => r.id),
    { anyStatus: true },
  )
  const todo = rows
    .flatMap((lead) => {
      const ms = (members.get(lead.id) ?? []).filter((m) => m.model && (m.status === 'lead' || m.status === 'closed'))
      const p = ms[0]
      const a = p?.assessment
      if (!p || !a) return []
      if (lead.status !== 'new' && (a.state_code || a.roundup === true)) return []
      // Set aside by the sort of the inbox (./sort.ts), with the whole inbox in view: left closed.
      if (lead.status !== 'new' && a.sort_check?.set_aside) return []
      if (ms.every((m) => m.assessment!.relevance === 'not_relevant') && lead.status === 'new') return []
      const at = a.group_check?.at ? Date.parse(a.group_check.at) : Number.NaN
      const due = Number.isNaN(at) || at < newestRecord || (!a.state_code && at < newestLead)
      return due ? [{ lead, primary: p, a, fresh: Number.isNaN(at) }] : []
    })
    // Stable: never looked at first, then place-less, the newest first within each.
    .sort((x, y) => Number(y.fresh) - Number(x.fresh) || Number(!!x.a.state_code) - Number(!!y.a.state_code))
    .slice(0, o.maxExamine)

  const plans: Plan[] = []
  const paired = new Set<string>()
  for (const t of todo) {
    const plan = await planFor(db, t.lead, t.primary, t.a)
    const checked = new Set(t.a.group_check?.against ?? [])
    const fresh = plan.keys.filter((k) => !checked.has(k))
    // Nothing new to compare with, or only leads already being compared with it: marked looked at.
    const pairs = plan.groups.map((g) => [t.lead.id, g].sort().join(':'))
    if (!fresh.length || (!plan.records.length && pairs.every((x) => paired.has(x)))) {
      await markChecked(t.primary, plan.keys)
      continue
    }
    pairs.forEach((x) => paired.add(x))
    plans.push(plan)
  }

  const settle = async (plan: Plan): Promise<void> => {
    const { lead, primary: p, reading: a, keys } = plan
    const [records, groups] = await Promise.all([loadMatchTargets(db, plan.records), openGroups(db, plan.groups)])
    if (!records.length && !groups.length) return markChecked(p, keys)
    out.compared += 1
    const res = await judgeSameIncident(o.client, o.model, earlierArticle(p, today), a, records, o.limits, groups.map(groupTarget))
    if (!res.ok) {
      if (res.setup) out.setupError ??= res.error
      return
    }
    const m = res.match
    const said = String(m.same_incident_as ?? '').trim().toUpperCase()
    const record = m.confidence !== 'low' ? records.find((r) => r.id === said) : undefined
    // An open incident is joined at low confidence too when the lead's own reading named it (namedTheSame).
    const group = !record && (m.confidence !== 'low' || namedTheSame(a, said)) ? groups.find((g) => g.key === said) : undefined
    const match: StoredMatch = {
      candidates: records.map((r) => r.id),
      groups: groups.map((g) => g.leadId),
      incident_id: record?.id ?? null,
      lead_id: group?.leadId ?? null,
      ...(group ? { against: group.primary.id } : {}),
      confidence: m.confidence,
      reason: m.reason,
      supported_sentences: (record || group) && Array.isArray(m.supported_sentences) ? m.supported_sentences : [],
      new_information: !!m.new_information,
      outcome: group ? 'grouped' : record ? 'update' : 'none',
    }
    if (group) {
      // The better-informed lead keeps the other's articles; a closed lead always joins the open one.
      const ownFirst = lead.status === 'new' && rankMembers([p, group.primary])[0] === p
      const [from, into] = ownFirst ? [group.leadId, lead.id] : [lead.id, group.leadId]
      if (await mergeLeads(from, into, `Regrouped by the news scan: ${m.reason}`.slice(0, 600))) out.grouped += 1
      return markChecked(p, keys, match)
    }
    if (record) {
      const settled = await adminDb().transaction(async (tx) => {
        const [fresh] = await tx.select().from(leads).where(eq(leads.id, lead.id)).for('update')
        if (!fresh) return false
        if (isOpenLead(fresh)) {
          await tx.update(leads).set({ matchedIncidentId: record.id }).where(eq(leads.id, lead.id))
          await audit(tx, null, 'lead.reading', 'lead', lead.id, { via: 'news_scan', regrouped: true, matched: record.id })
          return true
        }
        if (!(fresh.status === 'out_of_scope' && scanClosed(fresh))) return false
        // Only its headline, of a record the scan published, with nothing new (an official finding among it, item 97): it adds nothing an editor could use.
        const nothingToAdd = record.scanOwned && !readInFull(p) && m.confidence === 'high' && !m.new_information && !findingUpdate(a, record, { today, sourceType: 'news' })
        if (nothingToAdd) {
          await tx
            .update(leads)
            .set({
              status: 'duplicate',
              incidentId: record.id,
              matchedIncidentId: record.id,
              triageReason: `${AUTO_CLOSED_REASON_PREFIX}Reports ${record.id}, already on the site; only its headline could be read, and it reports nothing new.`,
              triagedBy: NEWS_SCAN_ACTOR_ID,
              triagedAt: new Date(),
            })
            .where(eq(leads.id, lead.id))
          await audit(tx, NEWS_SCAN_ACTOR_ID, 'lead.duplicate', 'lead', lead.id, { via: 'news_scan', auto_closed: true, regrouped: true, matched: record.id })
        } else {
          // Reopened, for the editors to add it to the record it reports.
          await tx
            .update(leads)
            .set({ status: 'new', triageReason: null, triagedBy: null, triagedAt: null, incidentId: null, matchedIncidentId: record.id })
            .where(eq(leads.id, lead.id))
          await tx
            .update(newsCandidates)
            .set({ status: 'lead' })
            .where(and(eq(newsCandidates.leadId, lead.id), eq(newsCandidates.status, 'closed')))
          await audit(tx, NEWS_SCAN_ACTOR_ID, 'lead.reopened', 'lead', lead.id, { via: 'news_scan', regrouped: true, matched: record.id })
        }
        return true
      })
      if (settled) out.matched += 1
      return markChecked(p, keys, match)
    }
    return markChecked(p, keys, match)
  }

  const parallel = Math.max(1, o.parallel ?? 2)
  for (let i = 0; i < plans.length; i += parallel) {
    if (out.setupError || out.compared >= o.maxCompare || o.now().getTime() > o.until) break
    await Promise.all(plans.slice(i, Math.min(i + parallel, i + o.maxCompare - out.compared)).map(settle))
  }
  return out
}
