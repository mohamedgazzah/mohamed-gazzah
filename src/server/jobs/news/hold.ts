/**
 * The inbox brought to item 106's rule (the owner, December 23, 2026: "We
 * need leads to be based off events and sources attached"): a lead's reports
 * are the articles read in full, and nothing is decided from a headline alone.
 *
 *  - Every article of an open lead the scan made that was read from its
 *    headline only (or from part of its page) stops being one of the lead's
 *    reports: it waits as Not read in full (`unread`), with no lead, to be
 *    looked up as the morning scan looks such articles up. Its place in a
 *    lead was decided from its headline: once read in full, it is compared
 *    with the incidents known then, its old lead's among them, and joins the
 *    one it reports. Those of a lead with FULL_PER_LEAD reports read in full
 *    already are looked up after the others. One the look-back found
 *    (./backfill.ts, finished) is the morning scan's from then on: looked up
 *    by it, under its daily limits on leads and publishing.
 *  - A lead left with no report read in full is closed by the scan's account
 *    (NOT_READ_REASON).
 *  - A lead that keeps its reports shows its best-informed one.
 *  - With `again`, the articles the morning scan closed from their headline
 *    alone at low or medium confidence (their lead closed by the scan, or
 *    none) are looked up too, to be read in full, after the leads' articles.
 *
 * Only leads the scan made that no one has triaged are touched. Each run is
 * in the audit log (inbox.held). Safe to repeat: what is held is not held
 * again.
 */
import 'server-only'
import { and, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm'
import { adminDb } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, leads, newsCandidates } from '@/db/schema'
import { autoCloseReason, isAutoClosedLead, type NewsLookup } from '@/lib/news-assessment'
import { audit } from '@/server/admin/audit'
import { OPEN_LEAD, groupKey, isOpenLead, readInFull, refreshLeadFace } from './groups'
import { isGoogleNewsLink } from './parse'
import { FULL_PER_LEAD } from './reread'
import { closeIfNoReports, madeByHand } from './scan'

/** No row has it: an empty list of ids matches nothing. */
const NO_ID = '00000000-0000-0000-0000-000000000000'

/** The articles of a lead with enough reports read in full are looked up this long after the others. */
export const LATER_MS = 3 * 24 * 3_600_000

export type HoldResult = {
  dryRun: boolean
  /** Open leads looked at. */
  leads: number
  /** Their articles no longer counted as reports, to be looked up now. */
  held: number
  /** Of them, those of a lead with enough reports read in full, looked up later. */
  later: number
  /** Leads closed: none of their articles read in full. */
  closed: string[]
  /** Articles closed from their headline, looked up again (`again`). */
  again: number
  byLead: Record<string, { full: number; held: number; later: boolean; closes: boolean }>
  /** The articles held, by lead (the audit log's record of where each was). */
  heldIds: Record<string, string[]>
  /** The closed articles looked up again. */
  againIds: string[]
  /** Of the articles held, those the look-back found, by its run: the morning scan's now. */
  fromLookBack: Record<string, string[]>
}

/** Its lookup, due at `due`: the tries it had kept (none before item 106). */
function dueLookup(prior: NewsLookup | null, now: Date, due: Date, why: string): NewsLookup {
  return {
    tries: prior?.tries ?? 0,
    at: prior?.at ?? now.toISOString(),
    next: due.toISOString(),
    how: prior?.how ?? null,
    why: prior?.why ?? why,
    searches: prior?.searches ?? 0,
    ...(prior?.via ? { via: prior.via } : {}),
    ...(prior?.words !== undefined ? { words: prior.words } : {}),
  }
}

export type HoldOptions = {
  now: () => Date
  /** Say what it would do, and change nothing. */
  dryRun?: boolean
  /** Also look up the morning scan's closures from a headline at low or medium confidence. */
  again?: boolean
  /** Only these leads, and only these closed articles (tests). */
  only?: { leadIds?: readonly string[]; candidateIds?: readonly string[] }
}

export async function holdForFullReading(o: HoldOptions): Promise<HoldResult> {
  const db = adminDb()
  const now = o.now()
  // Due a minute ago, on the database's clock as on this one's.
  const dueNow = new Date(now.getTime() - 60_000)
  const dueLater = new Date(now.getTime() + LATER_MS)
  const out: HoldResult = { dryRun: !!o.dryRun, leads: 0, held: 0, later: 0, closed: [], again: 0, byLead: {}, heldIds: {}, againIds: [], fromLookBack: {} }

  const open = await db
    .select({ id: leads.id })
    .from(leads)
    .where(and(OPEN_LEAD, o.only?.leadIds ? inArray(leads.id, [...o.only.leadIds, NO_ID]) : undefined))
  out.leads = open.length
  const reports = open.length
    ? await db
        .select()
        .from(newsCandidates)
        .where(and(inArray(newsCandidates.leadId, open.map((l) => l.id)), eq(newsCandidates.status, 'lead')))
        // In the order they were found, so the audit log lists a lead's articles the same way every time.
        .orderBy(newsCandidates.createdAt, newsCandidates.id)
    : []
  const byLead = new Map<string, (typeof reports)[number][]>()
  for (const r of reports) byLead.set(r.leadId!, [...(byLead.get(r.leadId!) ?? []), r])

  for (const { id: leadId } of open) {
    const mine = byLead.get(leadId) ?? []
    const full = mine.filter((m) => readInFull(m)).length
    const notFull = mine.filter((m) => !readInFull(m))
    // A lead with no article to take from it is left as it is.
    if (!notFull.length) continue
    const later = full >= FULL_PER_LEAD
    // Left with no report, it is closed: unless an editor added it (closeIfNoReports).
    const closes = full === 0 && !(await madeByHand(db, leadId))
    out.byLead[groupKey(leadId)] = { full, held: notFull.length, later, closes }
    out.heldIds[leadId] = notFull.map((m) => m.id)
    for (const m of notFull) if (m.backfillId) out.fromLookBack[m.backfillId] = [...(out.fromLookBack[m.backfillId] ?? []), m.id]
    out.held += notFull.length
    if (later) out.later += notFull.length
    if (o.dryRun) {
      if (closes) out.closed.push(leadId)
      continue
    }
    const closed = await db.transaction(async (tx) => {
      const [lead] = await tx.select().from(leads).where(eq(leads.id, leadId)).for('update')
      if (!lead || !isOpenLead(lead)) return false
      for (const m of notFull) {
        const why = isGoogleNewsLink(m.url) ? 'read from its headline only' : 'its page could not be read in full'
        await tx
          .update(newsCandidates)
          .set({
            status: 'unread',
            leadId: null,
            // The look-back has finished: the morning scan looks it up.
            backfillId: null,
            attempts: 0,
            claimedAt: null,
            lookup: dueLookup(m.lookup, now, later ? dueLater : dueNow, why),
            note: `Not read in full (${why}): looked up${later ? ' once the others are' : ''}, it is no longer one of ${groupKey(leadId)}’s reports. Nothing is decided from its headline.`,
          })
          .where(and(eq(newsCandidates.id, m.id), eq(newsCandidates.status, 'lead'), eq(newsCandidates.leadId, leadId)))
      }
      const shut = await closeIfNoReports(tx, leadId, { held: notFull.length })
      if (!shut) await refreshLeadFace(tx, leadId)
      return shut
    })
    if (closed) out.closed.push(leadId)
  }

  if (o.again) {
    // The morning scan's closures from a headline (or part of a page) at low or medium confidence.
    const closedRows = await db
      .select({ c: newsCandidates, lead: { status: leads.status, triagedBy: leads.triagedBy, triageReason: leads.triageReason } })
      .from(newsCandidates)
      .leftJoin(leads, eq(leads.id, newsCandidates.leadId))
      .where(
        and(
          or(eq(newsCandidates.status, 'closed'), eq(newsCandidates.status, 'skipped')),
          isNull(newsCandidates.backfillId),
          isNotNull(newsCandidates.assessment),
          isNotNull(newsCandidates.model),
          o.only?.candidateIds ? inArray(newsCandidates.id, [...o.only.candidateIds, NO_ID]) : undefined,
        ),
      )
    const due = closedRows.filter(({ c, lead }) => {
      const a = c.assessment
      if (!a || readInFull(c) || (a.confidence !== 'low' && a.confidence !== 'medium') || !autoCloseReason(a)) return false
      // Its lead closed by the scan, or none: never one a person triaged.
      return c.leadId ? !!lead && isAutoClosedLead(lead, NEWS_SCAN_ACTOR_ID) : true
    })
    out.again = due.length
    out.againIds = due.map(({ c }) => c.id)
    if (!o.dryRun)
      for (const { c } of due) {
        await db
          .update(newsCandidates)
          .set({
            status: 'unread',
            leadId: null,
            attempts: 0,
            claimedAt: null,
            // After the leads' articles, which were found relevant enough to be listed.
            lookup: dueLookup(c.lookup, now, new Date(dueNow.getTime() + 1_000), 'read from its headline only'),
            note: `Closed before from its headline alone, at ${c.assessment!.confidence} confidence: looked up to be read in full. Nothing is decided from its headline.`,
          })
          .where(and(eq(newsCandidates.id, c.id), eq(newsCandidates.status, c.status)))
      }
  }

  if (!o.dryRun && (out.held || out.again))
    await audit(null, null, 'inbox.held', 'inbox', null, {
      via: 'news_scan',
      leads: out.leads,
      held: out.held,
      later: out.later,
      closed: out.closed.map(groupKey),
      again: out.again,
      by_lead: out.byLead,
      held_ids: out.heldIds,
      again_ids: out.againIds,
      from_look_back: out.fromLookBack,
    })
  return out
}
