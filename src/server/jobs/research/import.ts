/**
 * Research leads (DECISIONS.md, item 107): incidents found by researching
 * published sources (prosecutors' releases, court records, government and
 * research reports, news archives), not by the morning news scan. Each source
 * was read in full with the app's own reader, and the passages it is quoted for
 * found in it word for word, before it is sent here (the research's own check,
 * run outside the app).
 *
 * Each incident becomes one lead (source "research"), each of its sources one
 * of the lead's reports, with its own reading and its kind of source: the leads
 * inbox builds the record from them as it does for the scan's leads
 * (src/server/admin/lead-group.ts), and an editor reads it and votes. Nothing is
 * published here and no model is called. A source already held (the same
 * address) is not added again, so sending the same incidents twice adds nothing.
 *
 * Further sources for an incident already filed are sent as the whole incident
 * again, its first sources as they were and the new ones after them, marked
 * `add_to_lead`: the new sources join the research lead that holds the
 * incident's key, while it is still open, so that one incident stays one lead
 * (DECISIONS.md, item 115). Its sources already held must all be that lead's.
 * A source that lead holds already, read again, is sent marked `revise`: its
 * reading takes the place of the one held, while no person has acted on the
 * lead (item 118).
 */
import 'server-only'
import { and, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm'
import { z } from 'zod'
import { adminDb } from '@/db/admin'
import type { SourceType } from '@/db/enums'
import { AUTOMATED_ACTOR_IDS, auditLog, leads, newsCandidates } from '@/db/schema'
import { NewsAssessmentSchema, type NewsAssessment, type StoredAssessment } from '@/lib/news-assessment'
import { audit } from '@/server/admin/audit'
import { possibleGroups, recordsNear, refreshLeadFace } from '@/server/jobs/news/groups'

/** The kinds of source research adds: not social media or a victim's own account, which need an editor's judgment. */
export const RESEARCH_SOURCE_TYPES = ['news', 'police', 'prosecutor', 'court_record', 'government', 'advocacy_org', 'academic'] as const satisfies readonly SourceType[]

/** The reader the leads inbox names for a research reading. */
export const RESEARCH_READER = 'Claude Code research'

/** The feed research leads' reports are filed under (news_candidates.feed). */
export const RESEARCH_FEED = 'research'

/** At most this many incidents in one call. */
export const MAX_RESEARCH_INCIDENTS = 50

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const ResearchSourceSchema = z.object({
  /** The page read, without a fragment. */
  url: z
    .string()
    .max(2000)
    .regex(/^https?:\/\/[^\s#]+$/, 'an http(s) address without a fragment'),
  source_type: z.enum(RESEARCH_SOURCE_TYPES),
  publisher: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(500),
  published_date: isoDate.nullable(),
  author: z.string().trim().max(200).nullable(),
  /** For a page about several incidents: the first words of the passage about this one, as the page gives them. */
  passage: z.string().trim().min(1).max(300).nullable(),
  quotes: z.array(z.string().trim().min(1).max(1000)).min(1).max(4),
  reading: NewsAssessmentSchema,
  /** When the page was read in full and every quote found in it, and its length. */
  checked: z.object({ at: z.string().datetime({ offset: true }), words: z.number().int().positive() }),
  /** On a line marked `add_to_lead`: a source its lead holds already, read again; the reading sent takes the place of the one held. */
  revise: z.boolean().optional(),
})
export type ResearchSource = z.infer<typeof ResearchSourceSchema>

export const ResearchIncidentSchema = z
  .object({
    /** The research's own key for the incident ("doj-0012"). */
    key: z.string().regex(/^[a-z0-9]+-\d{3,5}$/),
    /** Further sources for an incident filed already under this key: its new sources join that research lead. */
    add_to_lead: z.boolean().optional(),
    sources: z.array(ResearchSourceSchema).min(1).max(8),
  })
  .superRefine((inc, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: 'custom', message: `${inc.key}: ${message}` })
    if (!inc.sources.some((s) => s.reading.relevance === 'new_incident')) issue('no source reports the incident itself (relevance new_incident)')
    for (const [i, s] of inc.sources.entries()) {
      const r = s.reading
      if (r.relevance === 'not_relevant') issue(`source ${i + 1} is not relevant`)
      if (r.outside_us) issue(`source ${i + 1} reports an incident outside the United States`)
      if (r.roundup) issue(`source ${i + 1} is a roundup; give the passage about this incident instead`)
      if (r.complete === false) issue(`source ${i + 1} was not read in full`)
      if (!r.state_code) issue(`source ${i + 1} gives no state`)
      if (!r.incident_date) issue(`source ${i + 1} gives no date`)
    }
    const states = new Set(inc.sources.map((s) => s.reading.state_code))
    if (states.size > 1) issue(`the sources give different states (${[...states].join(', ')})`)
    const urls = inc.sources.map(storedUrl)
    if (new Set(urls).size !== urls.length) issue('the same source is listed twice')
    if (!inc.add_to_lead && inc.sources.some((s) => s.revise)) issue('only a source of an incident marked add_to_lead can be marked revise')
  })
export type ResearchIncident = z.infer<typeof ResearchIncidentSchema>

export const ResearchImportSchema = z.object({ incidents: z.array(ResearchIncidentSchema).min(1).max(MAX_RESEARCH_INCIDENTS) })

/**
 * The address a source is kept under: the page, and for a page about several
 * incidents a text fragment (https://wicg.github.io/scroll-to-text-fragment/)
 * that opens it at the passage about this one, so each incident has its own
 * link to it. A browser without text fragments opens the page at the top.
 */
export function storedUrl(s: Pick<ResearchSource, 'url' | 'passage'>): string {
  if (!s.passage) return s.url
  const start = s.passage.trim().split(/\s+/).slice(0, 12).join(' ')
  // The directive's own separators (",", "&", "-") are encoded too.
  return `${s.url}#:~:text=${encodeURIComponent(start).replace(/-/g, '%2D')}`
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

/** The day a source was published, as a time at midday UTC, which every US time zone dates the same day. */
const middayOf = (iso: string | null) => (iso ? new Date(`${iso}T12:00:00Z`) : null)

export type ResearchImportResult = {
  dryRun: boolean
  /** The leads made (or that would be), with the records and open leads nearby, which the inbox compares them with. */
  created: { key: string; leadId: string | null; sources: number; possibleDuplicates: string[]; possibleGroups: string[] }[]
  /** Further sources added to the open research lead that holds the incident's key, and the sources it holds read again (`revised`), or that would be. */
  added: { key: string; leadId: string; sources: number; revised: number; possibleDuplicates: string[]; possibleGroups: string[] }[]
  /** Incidents not added, and why: every source is held already, or some are (sent again in part, or found by the scan). */
  skipped: { key: string; why: string }[]
}

type Db = ReturnType<typeof adminDb>

/** A stored reading without what the import works out afresh each time (the records and leads near it). */
function settled(a: StoredAssessment | null): string {
  if (!a) return ''
  const { possible_duplicates: _d, possible_groups: _g, ...rest } = a
  const canon = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => x.localeCompare(y)).map(([k, x]) => [k, canon(x)])) : v
  return JSON.stringify(canon(rest))
}

/**
 * A source read again, as its report is kept: what the research sent in place
 * of what it held, keeping what another job found on the page since (a wire
 * story the publish job found on it, src/server/jobs/research/publish.ts).
 */
function revisedAssessment(held: StoredAssessment, s: ResearchSource, key: string, near: { duplicates: string[]; groups: string[] }): StoredAssessment {
  const next = stored(s, key, near)
  return { ...held, ...next, article: { ...held.article, ...next.article, wire: held.article?.wire ?? next.article?.wire ?? null } } as StoredAssessment
}

/**
 * Where an incident's further sources go: the one research lead whose reports
 * carry its key, if it is still open and holds every one of its sources held
 * already; else why not. Returns the sources it does not hold yet, and those it
 * holds that are marked `revise` and were read differently (`revised`), with
 * the readings held for them.
 */
async function leadFor(
  db: Db,
  inc: ResearchIncident,
  urls: string[],
  held: Set<string>,
): Promise<{ leadId: string; fresh: number[]; revised: { i: number; id: string; assessment: StoredAssessment }[] } | { why: string }> {
  const owners = await db
    .selectDistinct({ id: leads.id, status: leads.status, source: leads.source, incidentId: leads.incidentId, triagedBy: leads.triagedBy })
    .from(newsCandidates)
    .innerJoin(leads, eq(leads.id, newsCandidates.leadId))
    .where(sql`${newsCandidates.assessment}->'research'->>'key' = ${inc.key}`)
  if (!owners.length) return { why: 'no research lead holds this key: send it without add_to_lead' }
  if (owners.length > 1) return { why: `${owners.length} leads hold this key: an editor decides where its sources go` }
  const lead = owners[0]!
  if (lead.source !== 'research') return { why: 'the lead that holds this key is not a research lead' }
  if (lead.status !== 'new') return { why: `its lead is no longer open (${lead.status}): further sources go to the record through an editor` }
  const reports = await db
    .select({ id: newsCandidates.id, url: newsCandidates.url, assessment: newsCandidates.assessment, state: sql<string | null>`${newsCandidates.assessment}->>'state_code'` })
    .from(newsCandidates)
    .where(eq(newsCandidates.leadId, lead.id))
  const own = new Map(reports.map((r) => [r.url, r]))
  const elsewhere = urls.filter((u) => held.has(u) && !own.has(u))
  if (elsewhere.length) return { why: `${elsewhere.length} of its sources are held by another lead or the news scan: ${elsewhere.join(' ')}` }
  const marked = inc.sources.flatMap((s, i) => (s.revise ? [i] : []))
  const strays = marked.filter((i) => !own.has(urls[i]!))
  if (strays.length) return { why: `${strays.length} of the sources it marks revise are not its lead's: ${strays.map((i) => urls[i]).join(' ')}` }
  if (marked.length) {
    // A reading read again replaces one only while no person has acted on the lead: what a person decided is theirs to change.
    const [byPerson] = await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.entityType, 'lead'), eq(auditLog.entityId, lead.id), isNotNull(auditLog.actorId), notInArray(auditLog.actorId, [...AUTOMATED_ACTOR_IDS])))
      .limit(1)
    if (byPerson || lead.incidentId || lead.triagedBy) return { why: 'a person has acted on its lead: a source read again goes to it through an editor' }
  }
  const fresh = urls.flatMap((u, i) => (held.has(u) ? [] : [i]))
  const revised = marked.flatMap((i) => {
    const row = own.get(urls[i]!)!
    const was = row.assessment as StoredAssessment | null
    return was && settled(revisedAssessment(was, inc.sources[i]!, inc.key, { duplicates: [], groups: [] })) !== settled(was) ? [{ i, id: row.id, assessment: was }] : []
  })
  if (!fresh.length && !revised.length) return { why: 'every source is held already (sent before)' }
  const states = new Set(reports.map((r) => r.state).filter(Boolean))
  const other = [...fresh, ...revised.map((r) => r.i)].filter((i) => states.size && !states.has(inc.sources[i]!.reading.state_code))
  if (other.length) return { why: `its new sources give another state than the lead's (${[...states].join(', ')})` }
  return { leadId: lead.id, fresh, revised }
}

function stored(s: ResearchSource, key: string, near: { duplicates: string[]; groups: string[] }): StoredAssessment {
  const reading: NewsAssessment = s.reading
  return {
    ...reading,
    // Research names no incident from the list the scan gives its model.
    known_incident: '',
    possible_duplicates: near.duplicates,
    possible_groups: near.groups,
    article: {
      outlet: s.publisher,
      title: s.title,
      published_date: s.published_date,
      author: s.author?.trim() || null,
      wire: null,
      from_page: true,
      source_type: s.source_type,
    },
    research: { key, passage: s.passage, quotes: s.quotes, checked: s.checked },
  }
}

/** The records and open leads near each source's incident, which the inbox compares a lead with. */
function nearOf(db: Db, sources: readonly ResearchSource[], now: Date) {
  return Promise.all(
    sources.map(async (s) => {
      const fallback = s.reading.incident_date ?? s.published_date ?? now.toISOString().slice(0, 10)
      const [duplicates, groups] = await Promise.all([recordsNear(s.reading, fallback, db), possibleGroups(db, s.reading, fallback, null)])
      return { duplicates, groups }
    }),
  )
}

/** A source as one of its lead's reports. */
export function candidateValues(s: ResearchSource, url: string, key: string, near: { duplicates: string[]; groups: string[] }, leadId: string, now: Date) {
  return {
    url,
    headline: s.title,
    outlet: s.publisher,
    outletSite: hostOf(s.url),
    publishedAt: middayOf(s.published_date),
    feed: RESEARCH_FEED,
    leadSource: 'research' as const,
    status: 'lead' as const,
    assessment: stored(s, key, near),
    model: RESEARCH_READER,
    leadId,
    assessedAt: now,
  }
}

/**
 * Files each incident as a research lead with its sources as reports. With
 * `dryRun`, works out the same and changes nothing. An incident any of whose
 * sources is held already is left out whole and listed in `skipped`, for the
 * research to look at: it is either already in, or the scan read that page.
 * An incident marked `add_to_lead` adds its sources not yet held to the open
 * research lead that holds its key (leadFor()), or is skipped saying why.
 */
export async function importResearch(incidents: readonly ResearchIncident[], opts: { now: Date; dryRun?: boolean }): Promise<ResearchImportResult> {
  const db = adminDb()
  const result: ResearchImportResult = { dryRun: !!opts.dryRun, created: [], added: [], skipped: [] }
  const all = incidents.flatMap((inc) => inc.sources.map(storedUrl))
  const held = new Set(
    all.length ? (await db.select({ url: newsCandidates.url }).from(newsCandidates).where(inArray(newsCandidates.url, all))).map((r) => r.url) : [],
  )
  const seen = new Set<string>()
  for (const inc of incidents) {
    const urls = inc.sources.map(storedUrl)
    const have = urls.filter((u) => held.has(u))
    const twice = urls.filter((u) => seen.has(u))
    if (inc.add_to_lead) {
      const target = twice.length ? { why: `another incident in this call has the same source: ${twice.join(' ')}` } : await leadFor(db, inc, urls, held)
      if ('why' in target) {
        result.skipped.push({ key: inc.key, why: target.why })
        continue
      }
      for (const u of urls) seen.add(u)
      const fresh = target.fresh.map((i) => inc.sources[i]!)
      const freshUrls = target.fresh.map((i) => urls[i]!)
      const again = target.revised.map((r) => inc.sources[r.i]!)
      const near = await nearOf(db, [...fresh, ...again], opts.now)
      const possibleDuplicates = [...new Set(near.flatMap((n) => n.duplicates))]
      const nearGroups = [...new Set(near.flatMap((n) => n.groups))].filter((g) => g !== target.leadId)
      if (!opts.dryRun) {
        await db.transaction(async (tx) => {
          if (fresh.length) await tx.insert(newsCandidates).values(fresh.map((s, i) => candidateValues(s, freshUrls[i]!, inc.key, near[i]!, target.leadId, opts.now)))
          for (const [j, r] of target.revised.entries()) {
            const s = again[j]!
            await tx
              .update(newsCandidates)
              .set({ headline: s.title, outlet: s.publisher, publishedAt: middayOf(s.published_date), assessment: revisedAssessment(r.assessment, s, inc.key, near[fresh.length + j]!), model: RESEARCH_READER, assessedAt: opts.now })
              .where(eq(newsCandidates.id, r.id))
          }
          await refreshLeadFace(tx, target.leadId)
          // No person made it: the research is the system's (src/server/admin/audit.ts), like the scan's own grouping.
          if (fresh.length) await audit(tx, null, 'lead.grouped', 'lead', target.leadId, { via: 'research', key: inc.key, sources: fresh.length, possible_duplicates: possibleDuplicates, possible_groups: nearGroups })
          if (again.length) await audit(tx, null, 'lead.revised', 'lead', target.leadId, { via: 'research', key: inc.key, sources_read_again: target.revised.map((r) => urls[r.i]) })
        })
      }
      result.added.push({ key: inc.key, leadId: target.leadId, sources: fresh.length, revised: again.length, possibleDuplicates, possibleGroups: nearGroups })
      continue
    }
    if (have.length || twice.length) {
      result.skipped.push({
        key: inc.key,
        why: have.length
          ? have.length === urls.length
            ? 'every source is held already (sent before)'
            : `${have.length} of its ${urls.length} sources are held already: ${have.join(' ')}`
          : `another incident in this call has the same source: ${twice.join(' ')}`,
      })
      continue
    }
    for (const u of urls) seen.add(u)
    const near = await nearOf(db, inc.sources, opts.now)
    const possibleDuplicates = [...new Set(near.flatMap((n) => n.duplicates))]
    const nearGroups = [...new Set(near.flatMap((n) => n.groups))]
    if (opts.dryRun) {
      result.created.push({ key: inc.key, leadId: null, sources: inc.sources.length, possibleDuplicates, possibleGroups: nearGroups })
      continue
    }
    // The lead is titled, as every lead is, by its best-informed report's reading (src/server/admin/leads.ts); its headline is the first source's.
    const first = inc.sources.find((s) => s.reading.relevance === 'new_incident') ?? inc.sources[0]!
    const leadId = await db.transaction(async (tx) => {
      const [lead] = await tx
        .insert(leads)
        .values({ source: 'research', headline: first.title, url: storedUrl(first), outlet: first.publisher, publishedDate: first.published_date })
        .returning({ id: leads.id })
      const id = lead!.id
      await tx.insert(newsCandidates).values(inc.sources.map((s, i) => candidateValues(s, urls[i]!, inc.key, near[i]!, id, opts.now)))
      // No person made it: the research is the system's (src/server/admin/audit.ts), like the scan's own leads.
      await audit(tx, null, 'lead.create', 'lead', id, { via: 'research', key: inc.key, sources: inc.sources.length, possible_duplicates: possibleDuplicates, possible_groups: nearGroups })
      return id
    })
    result.created.push({ key: inc.key, leadId, sources: inc.sources.length, possibleDuplicates, possibleGroups: nearGroups })
  }
  return result
}
