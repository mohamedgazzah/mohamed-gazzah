/**
 * The inbox sorted into incidents (DECISIONS.md, item 102: one incident, many
 * articles). The scan reads articles one at a time, many from their headline
 * alone, and compares each with the few incidents near it, so one incident
 * could reach the inbox as several leads: its first report, a reaction, a
 * statement, a vigil. Here every open lead the scan made is listed at once,
 * with the records on the site, and the model sorts them in one call
 * (sortIncidents in ./assess.ts). What it says is then checked here
 * (planSort) before anything changes:
 *
 *  - the leads of one incident (medium or high confidence) become one: the
 *    best-informed keeps the others' articles (mergeLeads), and names the
 *    record when the incident is already one on the site (an update lead);
 *  - a lead whose incident is a record on the site names it;
 *  - a lead that reports no specific incident in the United States (high
 *    confidence only) is closed as the scan closes such readings: out of
 *    scope, by the news scan's account, its reason beginning "Closed
 *    automatically by the news scan: ". Not one that an article read in full
 *    reports with confidence, nor one that names a record.
 *
 * Leads in different states are never one incident, and a lead tied to one
 * record never joins another's. Only leads the scan made that no editor has
 * triaged are touched. Every lead listed is marked (sort_check on its
 * articles' readings), so the morning scan sorts again only once a lead was
 * made since; the news-sort job sorts on demand. Safe to repeat.
 */
import 'server-only'
import { and, desc, eq, exists, gte, inArray, isNotNull, not, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { adminDb, type AdminTx } from '@/db/admin'
import { INCIDENT_TYPE_META } from '@/db/enums'
import { NEWS_SCAN_ACTOR_ID, auditLog, leads, newsCandidates, publishedIncidents } from '@/db/schema'
import { addDays, todayIso } from '@/lib/format'
import { AUTO_CLOSED_REASON_PREFIX, autoClosedTriageReason, type NewsUsage } from '@/lib/news-assessment'
import { stateByFips } from '@/lib/states'
import { audit } from '@/server/admin/audit'
import { IncidentSortSchema, sortIncidents, type CallLimits, type IncidentSort, type ScanClient, type SetAsideWhy, type SortLead, type SortRecord } from './assess'
import { summarySentences } from './coverage'
import { GROUP_WINDOW_DAYS, IN_WINDOW, OPEN_LEAD, describeGroup, isOpenLead, leadMembers, mergeLeads, rankMembers, readInFull, type Member, type OpenGroup } from './groups'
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

/**
 * What the model's sort comes to, checked: pure, so the rules are tested on
 * their own. `records` are the records listed, with each one's state.
 */
export function planSort(answer: IncidentSort, listed: readonly PlanLead[], records: ReadonlyMap<string, string | null>): SortPlan {
  const plan: SortPlan = { merges: [], matches: [], setAside: [], skipped: [] }
  const counts = new Map<string, number>()
  for (const l of listed) counts.set(l.key, (counts.get(l.key) ?? 0) + 1)
  // Two leads that share a key (the first eight characters of their ids) cannot be told apart: neither is sorted.
  const byKey = new Map(listed.filter((l) => counts.get(l.key) === 1).map((l) => [l.key, l]))
  const used = new Set<string>()
  const keyOf = (k: string) => k.trim().toUpperCase()

  for (const inc of answer.incidents) {
    const keys = [...new Set(inc.leads.map(keyOf))]
    const label = keys.join(', ') || '(no leads)'
    const unknown = keys.filter((k) => !byKey.has(k))
    if (unknown.length) plan.skipped.push(`${unknown.join(', ')}: not an open lead listed`)
    const found = keys.flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : []))
    if (inc.confidence === 'low') {
      plan.skipped.push(`${label}: the model was unsure that they report one incident`)
      continue
    }
    const twice = found.filter((l) => used.has(l.leadId))
    if (twice.length) plan.skipped.push(`${twice.map((l) => l.key).join(', ')}: already in another incident`)
    const fresh = found.filter((l) => !used.has(l.leadId))
    const said = keyOf(inc.record)
    let record = said && said !== 'NONE' && records.has(said) ? said : null
    if (said && said !== 'NONE' && !record) plan.skipped.push(`${label}: ${said} is not a record listed`)
    const states = new Set(fresh.flatMap((l) => (l.stateFips ? [l.stateFips] : [])))
    if (states.size > 1) {
      plan.skipped.push(`${label}: in different states, so different incidents`)
      continue
    }
    const recordState = record ? records.get(record) : null
    if (record && recordState && states.size === 1 && !states.has(recordState)) {
      plan.skipped.push(`${label}: ${record} is in another state`)
      continue
    }
    const named = new Set(fresh.flatMap((l) => (l.matchedIncidentId ? [l.matchedIncidentId] : [])))
    if (named.size > 1 || (named.size === 1 && record && !named.has(record))) {
      plan.skipped.push(`${label}: tied to ${[...named].join(' and ')} already`)
      continue
    }
    if (named.size === 1) record = [...named][0]!
    if (fresh.length >= 2) {
      // The best-informed lead (by its best-informed article) keeps the others' articles.
      const best = rankMembers(fresh.map((l) => l.members[0]!))[0]!
      const into = fresh.find((l) => l.members[0] === best)!
      plan.merges.push({ into: into.leadId, from: fresh.filter((l) => l !== into).map((l) => l.leadId), record, confidence: inc.confidence, reason: inc.reason })
      fresh.forEach((l) => used.add(l.leadId))
    } else if (fresh.length === 1 && record && fresh[0]!.matchedIncidentId !== record) {
      plan.matches.push({ lead: fresh[0]!.leadId, record, reason: inc.reason })
      used.add(fresh[0]!.leadId)
    }
  }

  for (const s of answer.set_aside) {
    const key = keyOf(s.lead)
    const l = byKey.get(key)
    if (!l) {
      plan.skipped.push(`${key}: not an open lead listed`)
      continue
    }
    if (used.has(l.leadId)) {
      plan.skipped.push(`${key}: also in an incident, so not set aside`)
      continue
    }
    if (s.confidence !== 'high') {
      plan.skipped.push(`${key}: the model was not sure it reports no specific US incident`)
      continue
    }
    if (l.matchedIncidentId) {
      plan.skipped.push(`${key}: it reports ${l.matchedIncidentId}`)
      continue
    }
    if (l.members.some(reportedWithConfidence)) {
      plan.skipped.push(`${key}: an article read in full reports an incident`)
      continue
    }
    if (s.why === 'outside_us' && l.members.some((m) => m.assessment?.state_code)) {
      plan.skipped.push(`${key}: an article places it in a US state`)
      continue
    }
    plan.setAside.push({ lead: l.leadId, why: s.why, reason: s.reason })
    used.add(l.leadId)
  }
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

/** A lead as the model is given it. */
function sortLead(l: Listed): SortLead {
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

/** Every listed lead's articles are marked as sorted now; those set aside say why, so the regrouping leaves them closed. */
async function markSorted(listed: readonly Listed[], plan: SortPlan, at: string): Promise<void> {
  const db = adminDb()
  const aside = new Map(plan.setAside.map((s) => [s.lead, s.why]))
  const plain = listed.filter((l) => !aside.has(l.leadId)).map((l) => l.leadId)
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
  /** False when no sort was due, or there was nothing to sort. */
  ran: boolean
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
export async function sortInbox(o: SortOptions): Promise<SortResult> {
  const db = adminDb()
  const out: SortResult = { ran: false, listed: 0, merged: 0, matched: 0, setAside: 0, skipped: [], usage: null, error: null, setupError: null, plan: null }
  if (!o.force && !(await sortDue(db))) return out
  const today = todayIso(o.now())
  const [listed, records] = await Promise.all([listInbox(db, o.maxLeads ?? MAX_SORT_LEADS), listRecords(db, today)])
  out.listed = listed.length
  if (listed.length < 2 && !(listed.length === 1 && records.length)) {
    if (!o.dryRun) await markSorted(listed, { merges: [], matches: [], setAside: [], skipped: [] }, o.now().toISOString())
    return out
  }
  out.ran = true
  let sort: IncidentSort
  let model: string | null = null
  if (o.answer) sort = o.answer.sort
  else {
    const res = await sortIncidents(o.client, o.model, { leads: listed.map(sortLead), records, today }, o.limits)
    if (!res.ok) {
      out.error = res.error
      if (res.setup) out.setupError = res.error
      out.usage = res.usage ?? null
      await audit(null, null, 'inbox.sorted', 'inbox', null, { via: 'news_scan', ok: false, dry_run: !!o.dryRun, listed: listed.length, error: res.error })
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
      skipped: plan.skipped.slice(0, 100),
    },
    // What the model answered, for the plan to be applied as checked (`answer`).
    ...(o.dryRun ? { answer: sort } : {}),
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
