/**
 * The inbox sorted into incidents (DECISIONS.md, items 102 and 104: one
 * incident, many articles). Each article is filed under the incident it
 * reports when it is read (every incident known is listed with it), but
 * articles read at the same moment, or from their headline alone, can still
 * reach the inbox as several leads of one incident: its first report, a
 * reaction, a statement, a vigil. Here every open lead the scan made is listed
 * at once, with the records on the site, and the model says, in one call
 * (sortIncidents in ./assess.ts), which incident each lead reports: a record,
 * another lead, its own, or none in the United States. What it says is then
 * checked here (planSort) before anything changes:
 *
 *  - the leads of one incident (tied at medium or high confidence, however
 *    the ties chain) become one: the best-informed keeps the others' articles
 *    (mergeLeads), and names the record when the incident is already one on
 *    the site (an update lead);
 *  - a lead whose incident is a record on the site names it;
 *  - a lead that reports no specific incident in the United States (high
 *    confidence only) is closed as the scan closes such readings: out of
 *    scope, by the news scan's account, its reason beginning "Closed
 *    automatically by the news scan: ". Not one that an article read in full
 *    reports with confidence, nor one that names a record;
 *  - a tie the model was unsure of is kept with the lead's articles, and its
 *    page offers it to the editors ("Same incident as").
 *
 * Leads in different states are never one incident, and a lead tied to one
 * record never joins another's. Only leads the scan made that no editor has
 * triaged are touched. Every lead answered for is marked (sort_check on its
 * articles' readings), so a pass sorts again only once a lead was made since;
 * the news-sort job sorts on demand. Safe to repeat.
 */
import 'server-only'
import { and, desc, eq, exists, gte, inArray, isNotNull, not, notExists, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { adminDb, type AdminTx } from '@/db/admin'
import { INCIDENT_TYPE_META } from '@/db/enums'
import { NEWS_SCAN_ACTOR_ID, auditLog, leads, newsCandidates, publishedIncidents } from '@/db/schema'
import { addDays, todayIso } from '@/lib/format'
import { AUTO_CLOSED_REASON_PREFIX, autoClosedTriageReason, type NewsUsage } from '@/lib/news-assessment'
import { stateByFips } from '@/lib/states'
import { audit } from '@/server/admin/audit'
import { IncidentSortSchema, SET_ASIDE_WHY, SORT_OWN, sortIncidents, type CallLimits, type IncidentSort, type ScanClient, type SetAsideWhy, type SortLead, type SortRecord } from './assess'
import { summarySentences } from './coverage'
import { GROUP_WINDOW_DAYS, IN_WINDOW, OPEN_LEAD, describeGroup, isOpenLead, leadMembers, mergeLeads, rankMembers, readInFull, varied, type Member, type OpenGroup } from './groups'
import { publisherHeadline } from './resolve'

type Db = NodePgDatabase | AdminTx
type Lead = typeof leads.$inferSelect

/** Leads listed in one sort at most, the newest first: the sort is one call. */
export const MAX_SORT_LEADS = 250
/** Records listed at most: those dated from a month before the oldest open lead could report. */
const MAX_SORT_RECORDS = 150
/** Headlines listed for a lead: the best-informed first, then those that report something else. */
const HEADLINES_PER_LEAD = 6
/** Of them, the first in the best-informed order; the rest are chosen for what they add. */
const HEADLINES_BY_RANK = 3

/** A lead as the plan sees it. */
export type PlanLead = {
  key: string
  leadId: string
  stateFips: string | null
  matchedIncidentId: string | null
  /** Its articles with a reading, best-informed first. */
  members: Member[]
}

export type SortPlan = {
  /** Leads that become one: `from` join `into`, which names `record` when the incident is one on the site. */
  merges: { into: string; from: string[]; record: string | null; confidence: string; reason: string }[]
  /** A lead whose incident is a record on the site: it names it. */
  matches: { lead: string; record: string; reason: string }[]
  /** Leads closed: they report no specific incident in the United States. */
  setAside: { lead: string; why: SetAsideWhy; reason: string }[]
  /** Ties the model was unsure of: shown to the editors on the lead's page, for them to decide. */
  suggestions: { lead: string; otherLead?: string; record?: string; reason: string }[]
  /** Leads the model said nothing about: not marked as sorted, so the next sort lists them again. */
  unanswered: string[]
  /** What the model said that is not done, and why. */
  skipped: string[]
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
const isDay = (v: string | null | undefined): v is string => !!v && ISO_DAY.test(v)
const placeName = (city: string | null, stateFips: string | null) => [city, stateByFips(stateFips)?.name].filter(Boolean).join(', ')

/** An article read in full whose reading reports a qualifying incident with confidence: its lead is not set aside. */
function reportedWithConfidence(m: Pick<Member, 'url' | 'assessment'>): boolean {
  const a = m.assessment
  return !!a && readInFull(m) && a.relevance !== 'not_relevant' && a.confidence !== 'low' && a.outside_us !== true && a.roundup !== true
}

const CONFIDENCE_ORDER = { high: 0, medium: 1, low: 2 } as const
type Confidence = keyof typeof CONFIDENCE_ORDER

/**
 * What the model's sort comes to, checked: pure, so the rules are tested on
 * their own. `records` are the records listed, with each one's state.
 *
 * The model says, for every lead, which incident it reports: a record, another
 * lead, its own, or none in the United States. Each lead it ties to another
 * lead or to a record at medium or high confidence is joined to it, the
 * surest ties first, so the leads of one incident become one however the
 * model chained them (A is B's, C is A's), and the incident names its record.
 * A tie that would put two states, or two records, in one incident is not
 * made. A tie at low confidence is a suggestion for the editors.
 */
export function planSort(answer: IncidentSort, listed: readonly PlanLead[], records: ReadonlyMap<string, string | null>): SortPlan {
  const plan: SortPlan = { merges: [], matches: [], setAside: [], suggestions: [], unanswered: [], skipped: [] }
  const counts = new Map<string, number>()
  for (const l of listed) counts.set(l.key, (counts.get(l.key) ?? 0) + 1)
  // Two leads that share a key (the first eight characters of their ids) cannot be told apart: neither is sorted.
  const byKey = new Map(listed.filter((l) => counts.get(l.key) === 1).map((l) => [l.key, l]))
  const keyOf = (k: string) => k.trim().toUpperCase()
  const unlisted = (key: string) => (counts.get(key) ?? 0) > 1 ? `${key}: two leads share this id, so neither is sorted` : `${key || '(no id)'}: not an open lead listed`

  // Each incident as the ties build it: its leads, the state they are in, the record it is.
  type Incident = { leads: PlanLead[]; states: Set<string>; record: string | null; confidence: Confidence; reasons: string[] }
  const of = new Map<string, Incident>()
  for (const l of byKey.values()) of.set(l.leadId, { leads: [l], states: new Set(l.stateFips ? [l.stateFips] : []), record: l.matchedIncidentId, confidence: 'high', reasons: [] })
  /** Why an incident could not be in these states and be this record, if it could not. */
  const misfit = (states: ReadonlySet<string>, record: string | null): string | null => {
    if (states.size > 1) return 'in different states, so different incidents'
    const recordState = record ? records.get(record) : null
    if (record && recordState && states.size === 1 && !states.has(recordState)) return `${record} is in another state`
    return null
  }

  const answered = new Set<string>()
  const ties: { from: PlanLead; to: PlanLead | null; record: string | null; confidence: Confidence; reason: string }[] = []
  const asides: { lead: PlanLead; why: SetAsideWhy; confidence: Confidence; reason: string }[] = []
  for (const a of answer.leads) {
    const key = keyOf(a.lead)
    const lead = byKey.get(key)
    if (!lead) {
      plan.skipped.push(unlisted(key))
      continue
    }
    if (answered.has(key)) {
      plan.skipped.push(`${key}: answered twice; the first answer stands`)
      continue
    }
    answered.add(key)
    const said = keyOf(a.incident)
    if (!said || said === SORT_OWN.toUpperCase() || said === key) continue
    const why = SET_ASIDE_WHY.find((w) => w.toUpperCase() === said)
    if (why) {
      asides.push({ lead, why, confidence: a.confidence, reason: a.reason })
      continue
    }
    const to = byKey.get(said) ?? null
    const record = !to && records.has(said) ? said : null
    if (!to && !record) {
      plan.skipped.push(`${key}: ${said} is not ${said.startsWith('LEAD-') ? (counts.get(said) ?? 0) > 1 ? 'a lead that can be told apart' : 'an open lead listed' : 'a record listed'}`)
      continue
    }
    if (a.confidence === 'low') {
      plan.suggestions.push({ lead: lead.leadId, ...(to ? { otherLead: to.leadId } : { record: record! }), reason: a.reason })
      continue
    }
    ties.push({ from: lead, to, record, confidence: a.confidence, reason: a.reason })
  }
  for (const l of byKey.values()) if (!answered.has(l.key)) plan.unanswered.push(l.leadId)
  const missing = plan.unanswered.length
  if (missing) plan.skipped.push(`${missing} ${missing === 1 ? 'lead was' : 'leads were'} not answered for; ${missing === 1 ? 'it is' : 'they are'} sorted again next time`)

  /** Why the two incidents (and the record) cannot be one, if they cannot. */
  const apart = (a: Incident, b: Incident | null, record: string | null): string | null => {
    const records = [...new Set([a.record, b?.record ?? null, record].filter((r): r is string => !!r))]
    if (records.length > 1) return `tied to ${records.join(' and ')}, so different incidents`
    return misfit(new Set([...a.states, ...(b?.states ?? [])]), records[0] ?? null)
  }
  /** The two incidents as one, if they can be: else why not. */
  const unite = (a: Incident, b: Incident | null, record: string | null, confidence: Confidence, reason: string): Incident | string => {
    const bad = apart(a, b, record)
    if (bad) return bad
    const records = [...new Set([a.record, b?.record ?? null, record].filter((r): r is string => !!r))]
    const states = new Set([...a.states, ...(b?.states ?? [])])
    const one: Incident = {
      leads: [...a.leads, ...(b && b !== a ? b.leads : [])],
      states,
      record: records[0] ?? null,
      confidence: [a.confidence, b?.confidence ?? 'high', confidence].reduce((x, y) => (CONFIDENCE_ORDER[y] > CONFIDENCE_ORDER[x] ? y : x)),
      reasons: [...new Set([...a.reasons, ...(b && b !== a ? b.reasons : []), reason.trim()].filter(Boolean))],
    }
    for (const l of one.leads) of.set(l.leadId, one)
    if (one.record) byRecord.set(one.record, one)
    return one
  }
  // Leads the scan tied to the same record already report one incident, that record's: joined, of those answered for
  // (a dry run's plan, applied, joins none it did not show).
  const byRecord = new Map<string, Incident>()
  for (const l of byKey.values()) {
    if (!l.matchedIncidentId || !answered.has(l.key)) continue
    const there = byRecord.get(l.matchedIncidentId)
    if (!there) byRecord.set(l.matchedIncidentId, of.get(l.leadId)!)
    else if (there !== of.get(l.leadId)) {
      const out = unite(there, of.get(l.leadId)!, null, 'high', `The news scan found that each reports ${l.matchedIncidentId}.`)
      if (typeof out === 'string') plan.skipped.push(`${l.key} and ${there.leads[0]!.key}: ${out}`)
    }
  }

  // The surest ties first: one that cannot be made does not block those that can. A tie to a record joins the leads tied to it.
  ties.sort((x, y) => CONFIDENCE_ORDER[x.confidence] - CONFIDENCE_ORDER[y.confidence])
  for (const t of ties) {
    const a = of.get(t.from.leadId)!
    const b = t.to ? of.get(t.to.leadId)! : (byRecord.get(t.record!) ?? null)
    if (a === b && (!t.record || a.record === t.record)) continue
    const out = unite(a, b, t.record, t.confidence, t.reason)
    if (typeof out === 'string') plan.skipped.push(`${t.from.key} and ${t.to ? t.to.key : t.record}: ${out}`)
  }

  // In the order listed, so the plan reads the same however the ties were made.
  const order = new Map(listed.map((l, i) => [l.leadId, i]))
  const incidents = [...new Set(of.values())].map((inc) => ({ ...inc, leads: [...inc.leads].sort((x, y) => order.get(x.leadId)! - order.get(y.leadId)!) }))
  incidents.sort((x, y) => order.get(x.leads[0]!.leadId)! - order.get(y.leads[0]!.leadId)!)
  for (const inc of incidents) {
    const reason = inc.reasons.join(' ')
    if (inc.leads.length >= 2) {
      // The best-informed lead (by its best-informed article) keeps the others' articles.
      const best = rankMembers(inc.leads.map((l) => l.members[0]!))[0]!
      const into = inc.leads.find((l) => l.members[0] === best)!
      plan.merges.push({ into: into.leadId, from: inc.leads.filter((l) => l !== into).map((l) => l.leadId), record: inc.record, confidence: inc.confidence, reason })
    } else if (inc.record && inc.leads[0]!.matchedIncidentId !== inc.record) {
      plan.matches.push({ lead: inc.leads[0]!.leadId, record: inc.record, reason })
    }
  }

  for (const s of asides) {
    const l = s.lead
    const inc = of.get(l.leadId)!
    if (l.matchedIncidentId) {
      plan.skipped.push(`${l.key}: it reports ${l.matchedIncidentId}`)
      continue
    }
    if (inc.leads.length > 1 || inc.record) {
      plan.skipped.push(`${l.key}: another lead or a record reports its incident, so it is not set aside`)
      continue
    }
    if (s.confidence !== 'high') {
      plan.skipped.push(`${l.key}: the model was not sure it reports no specific US incident`)
      continue
    }
    if (l.members.some(reportedWithConfidence)) {
      plan.skipped.push(`${l.key}: an article read in full reports an incident`)
      continue
    }
    if (s.why === 'outside_us' && l.members.some((m) => m.assessment?.state_code)) {
      plan.skipped.push(`${l.key}: an article places it in a US state`)
      continue
    }
    plan.setAside.push({ lead: l.leadId, why: s.why, reason: s.reason })
  }
  // A suggestion for a lead now joined to that incident, or set aside, is moot; one that could not be made (other states, another record) is no suggestion.
  const joined = (x: string, y: string) => of.get(x) !== undefined && of.get(x) === of.get(y)
  const asideIds = new Set(plan.setAside.map((s) => s.lead))
  plan.suggestions = plan.suggestions.filter(
    (g) =>
      !asideIds.has(g.lead) &&
      !(g.otherLead && joined(g.lead, g.otherLead)) &&
      !(g.record && of.get(g.lead)?.record === g.record) &&
      !apart(of.get(g.lead)!, g.otherLead ? of.get(g.otherLead)! : (g.record ? (byRecord.get(g.record) ?? null) : null), g.record ?? null),
  )
  return plan
}

/** The triage reason of a lead set aside by the sort. */
export function setAsideReason(why: SetAsideWhy, reason: string): string {
  if (why === 'outside_us') return autoClosedTriageReason('outside_us', reason)
  const what = why === 'several_incidents' ? 'About several incidents, none in particular; each one the scan found has a lead of its own. ' : 'Reports no specific incident. '
  return `${AUTO_CLOSED_REASON_PREFIX}${what}${reason.trim() || 'Judged outside the inclusion criteria.'}`.slice(0, 2000)
}

type Listed = PlanLead & { lead: Lead; group: OpenGroup }

/** The open leads the scan made, newest first, each with its articles and how the scan describes its incident. */
async function listInbox(db: Db, max: number): Promise<Listed[]> {
  const rows = await db.select().from(leads).where(and(OPEN_LEAD, IN_WINDOW)).orderBy(desc(leads.createdAt)).limit(max)
  const members = await leadMembers(
    db,
    rows.map((r) => r.id),
  )
  return rows.flatMap((lead) => {
    const ms = members.get(lead.id) ?? []
    const group = describeGroup(lead, ms)
    return group ? [{ key: group.key, leadId: lead.id, stateFips: group.stateFips, matchedIncidentId: lead.matchedIncidentId, members: ms, lead, group }] : []
  })
}

export { varied }

/** A lead as the model is given it; `known` are the ids listed, for the incidents its articles' readings named. */
function sortLead(l: Listed, known: ReadonlySet<string>): SortLead {
  const headlines = varied(
    l.members.map((m) => ({ headline: publisherHeadline(m.headline, m.outlet), outlet: m.assessment?.article?.outlet ?? m.outlet })),
    (h) => h.headline,
    HEADLINES_PER_LEAD,
    HEADLINES_BY_RANK,
  )
  // The best-informed article's reading, and the reading of another read in full that reports most else.
  const readings = varied([l.members[0]?.assessment?.summary ?? '', ...l.members.filter(readInFull).map((m) => m.assessment?.summary ?? '')], (t) => t, 2, 1)
  const stated = l.members.map((m) => m.assessment?.incident_date).find(isDay)
  const first = l.lead.publishedDate ?? todayIso(l.lead.createdAt)
  const named = new Map<string, number>()
  for (const m of l.members) {
    const k = (m.assessment?.known_incident ?? '').trim().toUpperCase()
    if (k && k !== l.key && known.has(k)) named.set(k, (named.get(k) ?? 0) + 1)
  }
  return {
    key: l.key,
    reports: l.members.length,
    readInFull: l.members.filter(readInFull).length,
    date: stated ?? `not stated (first reported ${first})`,
    place: placeName(l.group.city, l.group.stateFips),
    types: l.group.types.map((t) => INCIDENT_TYPE_META[t].label),
    title: l.group.title,
    headlines,
    reading: readings.join(' / '),
    named: [...named].map(([id, count]) => ({ id, count })),
  }
}

/** Records on the site an open lead may report, newest first, with each one's state. */
async function listRecords(db: Db, today: string): Promise<(SortRecord & { stateFips: string | null })[]> {
  const rows = await db
    .select({
      id: publishedIncidents.id,
      title: publishedIncidents.title,
      summary: publishedIncidents.summary,
      city: publishedIncidents.city,
      stateFips: publishedIncidents.stateFips,
      dateStart: publishedIncidents.dateStart,
    })
    .from(publishedIncidents)
    .where(gte(publishedIncidents.dateStart, addDays(today, -(GROUP_WINDOW_DAYS + 30))))
    .orderBy(desc(publishedIncidents.dateStart))
    .limit(MAX_SORT_RECORDS)
  return rows.map((r) => ({ id: r.id, title: r.title, date: r.dateStart, place: placeName(r.city, r.stateFips), summary: summarySentences(r.summary)[0] ?? '', stateFips: r.stateFips }))
}

/** An open lead the scan made that no sort has listed yet: a sort is due. */
export async function sortDue(db: Db = adminDb()): Promise<boolean> {
  const marked = db
    .select({ one: sql`1` })
    .from(newsCandidates)
    .where(and(eq(newsCandidates.leadId, leads.id), sql`${newsCandidates.assessment} ? 'sort_check'`))
  const [row] = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(OPEN_LEAD, IN_WINDOW, not(exists(marked))))
    .limit(1)
  return !!row
}

/** The lead names the record its incident is (an update lead for the editors), if it is still open and names none. */
async function nameRecord(leadId: string, record: string, reason: string): Promise<boolean> {
  return adminDb().transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update')
    if (!lead || !isOpenLead(lead) || lead.matchedIncidentId) return false
    await tx.update(leads).set({ matchedIncidentId: record }).where(eq(leads.id, leadId))
    await audit(tx, null, 'lead.reading', 'lead', leadId, { via: 'news_scan', sorted: true, matched: record, reason: reason.slice(0, 600) })
    return true
  })
}

/**
 * The lead closed as reporting no specific US incident, if it is still open and
 * no article read in full that reports an incident joined it since it was
 * listed; its articles show as closed.
 */
async function setAsideLead(s: SortPlan['setAside'][number]): Promise<boolean> {
  return adminDb().transaction(async (tx) => {
    const [lead] = await tx.select().from(leads).where(eq(leads.id, s.lead)).for('update')
    if (!lead || !isOpenLead(lead)) return false
    const now = await tx
      .select({ url: newsCandidates.url, assessment: newsCandidates.assessment })
      .from(newsCandidates)
      .where(and(eq(newsCandidates.leadId, s.lead), eq(newsCandidates.status, 'lead')))
    if (now.some(reportedWithConfidence)) return false
    await tx
      .update(leads)
      .set({ status: 'out_of_scope', triageReason: setAsideReason(s.why, s.reason), triagedBy: NEWS_SCAN_ACTOR_ID, triagedAt: new Date() })
      .where(eq(leads.id, s.lead))
    await tx
      .update(newsCandidates)
      .set({ status: 'closed' })
      .where(and(eq(newsCandidates.leadId, s.lead), eq(newsCandidates.status, 'lead')))
    await audit(tx, NEWS_SCAN_ACTOR_ID, 'lead.out_of_scope', 'lead', s.lead, { via: 'news_scan', auto_closed: true, sorted: true, reason: s.why })
    return true
  })
}

/**
 * Every listed lead the model answered for has its articles marked as sorted
 * now: those set aside say why, so the regrouping leaves them closed, and
 * those it was unsure of say what they may report, for the editors.
 */
async function markSorted(listed: readonly Listed[], plan: SortPlan, at: string): Promise<void> {
  const db = adminDb()
  const aside = new Map(plan.setAside.map((s) => [s.lead, s.why]))
  const unanswered = new Set(plan.unanswered)
  const keyOf = new Map(listed.map((l) => [l.leadId, l.key]))
  const maybe = new Map<string, { id: string; reason: string }>()
  for (const g of plan.suggestions) {
    const id = g.otherLead ? keyOf.get(g.otherLead) : g.record
    if (id && !maybe.has(g.lead)) maybe.set(g.lead, { id, reason: g.reason.trim().slice(0, 300) })
  }
  const plain = listed.filter((l) => !aside.has(l.leadId) && !unanswered.has(l.leadId) && !maybe.has(l.leadId)).map((l) => l.leadId)
  // A merged lead's articles are its target's now: marked with it, whichever lead they are under.
  if (plain.length)
    await db
      .update(newsCandidates)
      .set({ assessment: sql`jsonb_set(${newsCandidates.assessment}, '{sort_check}', ${JSON.stringify({ at })}::jsonb)` })
      .where(and(inArray(newsCandidates.leadId, plain), isNotNull(newsCandidates.assessment)))
  for (const [leadId, why] of aside)
    await db
      .update(newsCandidates)
      .set({ assessment: sql`jsonb_set(${newsCandidates.assessment}, '{sort_check}', ${JSON.stringify({ at, set_aside: why })}::jsonb)` })
      .where(and(eq(newsCandidates.leadId, leadId), isNotNull(newsCandidates.assessment)))
  for (const [leadId, m] of maybe)
    await db
      .update(newsCandidates)
      .set({ assessment: sql`jsonb_set(${newsCandidates.assessment}, '{sort_check}', ${JSON.stringify({ at, maybe: m })}::jsonb)` })
      .where(and(eq(newsCandidates.leadId, leadId), isNotNull(newsCandidates.assessment)))
}

export type SortOptions = {
  client: ScanClient
  model: string
  now: () => Date
  /** The one call's limits: it may take a minute or two. */
  limits: CallLimits
  /** Sort even when no lead was made since the last sort. */
  force?: boolean
  /** Work out what would change and change nothing; the plan, and the model's answer, are kept in the audit log. */
  dryRun?: boolean
  /**
   * The model's answer in a dry run (its audit entry `from`, made `at`),
   * applied instead of a new call, so what changes is the plan checked. It is
   * checked again against the inbox as it is now; leads made since are left
   * for the next sort.
   */
  answer?: { sort: IncidentSort; at: Date; from: number }
  maxLeads?: number
}

export type SortResult = {
  /** False when no sort was due, there was nothing to sort, or another sort was sorting the inbox (busy). */
  ran: boolean
  /** Another sort held the inbox: this one changed nothing and called no model. */
  busy?: boolean
  listed: number
  /** Leads joined to another lead of their incident. */
  merged: number
  /** Leads now naming the record their incident is. */
  matched: number
  /** Leads closed as reporting no specific US incident. */
  setAside: number
  skipped: string[]
  usage: NewsUsage | null
  /** Why the sort could not be made (the call failed); nothing changed. */
  error: string | null
  /** The model could not be used at all (a refused key, say). */
  setupError: string | null
  plan: SortPlan | null
}

/**
 * Sorts the open leads into incidents and applies what holds (planSort). The
 * outcome, and for a dry run the whole plan with each lead's title, is kept in
 * the audit log (action inbox.sorted).
 */
/**
 * How long a sort that changes the inbox holds it, at most (its job's five
 * minutes, and a margin): another trigger of the same run (a pass's own and
 * the scheduler's call after the passes, say) does not sort it again
 * meanwhile, nor pay for a second call. A sort that died lets go once it is up.
 */
const SORT_CLAIM_SECONDS = 360

/** The inbox held for one sort that changes it: the claim's audit entry, or null when another sort holds it. Its inbox.sorted entry, naming the claim, lets go. */
async function claimSort(): Promise<number | null> {
  return adminDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('record.inbox_sort'))`)
    const done = alias(auditLog, 'done')
    const [held] = await tx
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'inbox.sort_started'),
          sql`${auditLog.at} > now() - make_interval(secs => ${SORT_CLAIM_SECONDS})`,
          notExists(
            tx
              .select({ one: sql`1` })
              .from(done)
              .where(and(eq(done.action, 'inbox.sorted'), sql`${done.details}->>'claim' = ${auditLog.id}::text`)),
          ),
        ),
      )
      .limit(1)
    if (held) return null
    const [row] = await tx.insert(auditLog).values({ actorId: null, action: 'inbox.sort_started', entityType: 'inbox', entityId: null, details: { via: 'news_scan' } }).returning({ id: auditLog.id })
    return row!.id
  })
}

export async function sortInbox(o: SortOptions): Promise<SortResult> {
  const db = adminDb()
  const out: SortResult = { ran: false, listed: 0, merged: 0, matched: 0, setAside: 0, skipped: [], usage: null, error: null, setupError: null, plan: null }
  if (!o.force && !(await sortDue(db))) return out
  const today = todayIso(o.now())
  const [listed, records] = await Promise.all([listInbox(db, o.maxLeads ?? MAX_SORT_LEADS), listRecords(db, today)])
  out.listed = listed.length
  if (listed.length < 2 && !(listed.length === 1 && records.length)) {
    if (!o.dryRun) await markSorted(listed, { merges: [], matches: [], setAside: [], suggestions: [], unanswered: [], skipped: [] }, o.now().toISOString())
    return out
  }
  // A sort that changes the inbox holds it while it runs (a dry run changes nothing, and holds nothing).
  const claim = o.dryRun ? null : await claimSort()
  if (!o.dryRun && claim === null) return { ...out, busy: true }
  const claimed = claim === null ? {} : { claim }
  out.ran = true
  let sort: IncidentSort
  let model: string | null = null
  if (o.answer) sort = o.answer.sort
  else {
    const ids = new Set([...listed.map((l) => l.key), ...records.map((r) => r.id)])
    const res = await sortIncidents(o.client, o.model, { leads: listed.map((l) => sortLead(l, ids)), records, today }, o.limits)
    if (!res.ok) {
      out.error = res.error
      if (res.setup) out.setupError = res.error
      out.usage = res.usage ?? null
      await audit(null, null, 'inbox.sorted', 'inbox', null, { via: 'news_scan', ok: false, dry_run: !!o.dryRun, listed: listed.length, error: res.error, ...claimed })
      return out
    }
    out.usage = res.usage
    model = res.model
    sort = res.sort
  }
  const plan = planSort(sort, listed, new Map(records.map((r) => [r.id, r.stateFips])))
  out.plan = plan
  out.skipped = plan.skipped
  if (!o.dryRun) {
    for (const m of plan.merges) {
      for (const from of m.from) if (await mergeLeads(from, m.into, `Sorted into one incident by the news scan: ${m.reason}`.slice(0, 600))) out.merged += 1
      if (m.record && (await nameRecord(m.into, m.record, m.reason))) out.matched += 1
    }
    for (const x of plan.matches) if (await nameRecord(x.lead, x.record, x.reason)) out.matched += 1
    for (const s of plan.setAside) if (await setAsideLead(s)) out.setAside += 1
    const at = o.answer?.at
    await markSorted(at ? listed.filter((l) => l.lead.createdAt <= at) : listed, plan, o.now().toISOString())
  }
  const byId = new Map(listed.map((l) => [l.leadId, l]))
  const named = (id: string) => {
    const l = byId.get(id)
    return l ? `${l.key} (${l.members.length}): ${l.group.title.slice(0, 120)}` : id
  }
  await audit(null, null, 'inbox.sorted', 'inbox', null, {
    via: 'news_scan',
    ok: true,
    dry_run: !!o.dryRun,
    ...(o.answer ? { applied_from: o.answer.from } : { model, usage: out.usage }),
    listed: listed.length,
    records: records.length,
    merged: out.merged,
    matched: out.matched,
    set_aside: out.setAside,
    plan: {
      merges: plan.merges.map((m) => ({ into: named(m.into), from: m.from.map(named), record: m.record, confidence: m.confidence, reason: m.reason })),
      matches: plan.matches.map((x) => ({ lead: named(x.lead), record: x.record, reason: x.reason })),
      set_aside: plan.setAside.map((s) => ({ lead: named(s.lead), why: s.why, reason: s.reason })),
      suggestions: plan.suggestions.map((g) => ({ lead: named(g.lead), may_be: g.otherLead ? named(g.otherLead) : g.record, reason: g.reason })),
      unanswered: plan.unanswered.map(named),
      skipped: plan.skipped.slice(0, 100),
    },
    // What the model answered, for the plan to be applied as checked (`answer`).
    ...(o.dryRun ? { answer: sort } : {}),
    ...claimed,
  })
  return out
}

/** A dry run applied: at most this old, so the plan was made for the inbox as it is. */
export const DRY_RUN_TTL_MS = 24 * 60 * 60 * 1000

/** The model's answer kept by a dry run (audit entry `id`), to apply as it was checked; why not, otherwise. */
export async function dryRunAnswer(id: number, now: Date): Promise<{ ok: true; answer: NonNullable<SortOptions['answer']> } | { ok: false; error: string }> {
  const [row] = await adminDb()
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.id, id), eq(auditLog.action, 'inbox.sorted')))
    .limit(1)
  const details = row?.details as { ok?: boolean; dry_run?: boolean; answer?: unknown } | undefined
  if (!row || !details?.ok || !details.dry_run) return { ok: false, error: `No dry run of the sort has the id ${id}.` }
  if (now.getTime() - row.at.getTime() > DRY_RUN_TTL_MS) return { ok: false, error: 'That dry run is more than a day old: make another one.' }
  const parsed = IncidentSortSchema.safeParse(details.answer)
  if (!parsed.success) return { ok: false, error: 'That dry run kept no answer to apply.' }
  return { ok: true, answer: { sort: parsed.data, at: row.at, from: row.id } }
}
