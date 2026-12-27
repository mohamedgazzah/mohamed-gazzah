/**
 * Research records published without review (DECISIONS.md, item 108). The
 * owner decided (2026-12-23) that a research lead whose record is
 * independently reported (V2: two or more independent news outlets among its
 * sources) or confirmed by authorities (V3: a police statement, a prosecutor's
 * release or a court record among them) is published by itself, labelled as
 * not yet reviewed by an editor. Since 2026-12-27 (item 124) a single-source
 * (V1) research record is published by itself too, labelled as one, and so is
 * a record whose legal step or official finding no source dates, with the
 * step saying so.
 *
 * The record is the one the leads inbox puts to the vote (leadProposal()),
 * published only when every part of it is borne out by its sources, as
 * researchGate() checks: each source read in full; every date stated by a
 * source, none filled in by default; the title and summary written from the
 * sources, naming no one, citing a source for every sentence; no record nearby
 * that may be the same incident. The pages of a V2 record's news sources are
 * read again first, as a wire story carried by two outlets is one outlet's
 * reporting (outletsOnPages()). It is published without the people charged,
 * the statements and the court cases, which an editor adds when confirming it
 * (the editor notes list them), so that it names no one. A record held back
 * only because a source's title or address names someone is built again
 * without those sources, and published if it passes every check without them
 * (withoutNamingSources(), DECISIONS.md item 117). Research's own
 * account writes it, and the database decides whether it may be published
 * (record.autopublish_research_incident(), drizzle/0019 and 0020). A lead held back
 * stays in the inbox for the owner's vote, with the reasons it was held.
 *
 * No model is called: the readings were made when the research was done.
 */
import 'server-only'
import { and, asc, eq, gt, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm'
import { adminDb, withActor, type AdminTx } from '@/db/admin'
import { ALLEGATION_STATUSES, INCLUSION_START_DATE, LEGAL_EVENT_META, METHODOLOGY_VERSION, type VerificationLevel } from '@/db/enums'
import { RESEARCH_ACTOR_ID, incidents, leads, newsCandidates, sources } from '@/db/schema'
import { RESEARCH_AUTO_PUBLISHED_CHANGE_NOTE, autoPublishedLabel } from '@/lib/auto-publish'
import { addDays, todayIso } from '@/lib/format'
import { BACKFILL_TAG } from '@/lib/inclusion'
import { bylineName, independentOutlets, sourcePublisher, type WireService } from '@/lib/news-sources'
import { slugify } from '@/lib/slug'
import { lintSummary } from '@/lib/summary'
import { incidentDraftInput, type IncidentDraftInput } from '@/lib/validation'
import { audit } from '@/server/admin/audit'
import { incidentValues, syncChildren } from '@/server/admin/incidents'
import type { LeadReport } from '@/server/admin/lead-group'
import { AUTHORITY_SOURCES, type UndatedEvent } from '@/server/admin/lead-proposal'
import { leadProposal, type Proposal } from '@/server/admin/leads'
import { namesByTitle, namesIn } from '@/server/jobs/news/autopublish'
import { readArticleText } from '@/server/jobs/news/feeds'
import { normalizeUrl } from '@/server/jobs/news/parse'
import { revalidateRecord } from '@/server/shared/revalidate'

/** The reason the change log and audit trail give for research's own writes. */
export const RESEARCH_PUBLISH_REASON = 'Published automatically from research into published sources'

const unique = (xs: readonly string[]) => Array.from(new Set(xs.map((x) => x.trim()).filter(Boolean)))

function decoded(url: string): string {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

/**
 * A source's address as a record cites it: without the passage research adds to open a page
 * about several incidents at this one (storedUrl(), ./import.ts) when that passage names one of
 * these people ("#:~:text=Alicia Choucair of Roseville was arraigned…") or someone by title
 * ("Imam Said Shaker spoke…"). The page's own address is cited as it is; the passage is
 * research's, and the link still opens the page.
 */
export function citedUrl(url: string, names: readonly string[]): string {
  const at = url.indexOf('#:~:text=')
  if (at < 0) return url
  const passage = decoded(url.slice(at + '#:~:text='.length))
  return namesIn([passage], names).length || namesByTitle([passage]) ? url.slice(0, at) : url
}

/** The people the reports' readings name, accused or not. */
const namedBy = (reports: readonly LeadReport[]) => unique(reports.flatMap((r) => [...(r.reading.person_names ?? []), ...(r.reading.charged_names ?? [])]))

/** What researchGate() says of a source cited that names someone: leaving the source out of the record can settle it. */
export const NAMING_SOURCE = ['a source’s title or address names a person', 'a source’s title names someone by title'] as const

/**
 * The lead's reports whose source in the record names someone in its title,
 * address or attribution, as researchGate() reads them (news_candidates ids).
 */
export function namingReports(proposal: Proposal, reports: readonly LeadReport[]): string[] {
  const built = proposal.built
  const d = built?.draft
  if (!built || !d) return []
  const names = namedBy(reports)
  const naming = new Set<number>()
  d.sources.forEach((s, i) => {
    if (namesIn([s.title, decoded(citedUrl(s.url, names)), s.claimAttribution ?? ''], names).length || namesByTitle([s.title, s.claimAttribution ?? ''])) naming.add(i + 1)
  })
  return built.reports.filter((r) => r.source !== null && naming.has(r.source)).map((r) => r.id)
}

/** Lines the record builder writes when it wrote the title or summary itself, from the record's fields (lead-proposal.ts, completeReading()). */
const FROM_FIELDS = /^(?:Title and summary|Title|Summary): written from the record’s fields/

/**
 * Why the record built for a research lead may not be published without an
 * editor: empty when it may. Pure; `proposal` is what the leads inbox puts to
 * the vote, `reports` the lead's sources as read.
 */
export function researchGate(input: {
  proposal: Proposal
  reports: readonly LeadReport[]
  today: string
  /** People named by the lead's sources left out of the record (withoutNamingSources()): the public text and the sources cited name none of them either. */
  names?: readonly string[]
}): string[] {
  const { proposal: p, reports, today } = input
  const why: string[] = []

  // One new incident, and no record here that may be it.
  if (p.kind === 'attach') why.push(`it may report a record already here (${p.match.id}): an editor decides`)
  if (p.kind === 'close') why.push(`the reading says to close it (${p.reason})`)
  if (p.kind === 'record' && p.nearby.length) why.push(`a record nearby may be the same incident (${p.nearby.map((m) => m.id).join(', ')})`)
  const built = p.built
  if (!built?.draft) {
    why.push(built?.missing.length ? `no record could be built: ${built.missing.join(' ')}` : 'no record could be built')
    return why
  }
  const d = built.draft
  why.push(...built.missing)

  // A single-source report, independently reported or confirmed by authorities, as its sources bear out (item 124: V1 too).
  if (d.verificationLevel !== 'V1' && d.verificationLevel !== 'V2' && d.verificationLevel !== 'V3') why.push(`it is at ${d.verificationLevel}: it waits for an editor's vote`)
  if (d.verificationLevel === 'V2' && independentOutlets(d.sources) < 2) why.push('V2 without two independent news outlets among its sources')
  if (d.verificationLevel === 'V3' && !d.sources.some((s) => AUTHORITY_SOURCES[s.sourceType])) why.push('V3 without a police statement, a prosecutor’s release or a court record among its sources')

  // Every source read in full, about this incident, and in the record.
  if (!reports.length) why.push('the lead has no sources')
  if (reports.some((r) => !r.readInFull)) why.push('a source was not read in full')
  if (!reports.some((r) => r.reading.relevance === 'new_incident' && r.reading.confidence === 'high')) why.push('no source reports the incident itself with high confidence')
  if (reports.some((r) => r.reading.confidence === 'low')) why.push('a source was read with low confidence')
  if (reports.some((r) => r.reading.relevance === 'not_relevant' || r.reading.outside_us || r.reading.roundup)) why.push('a source is not relevant, is outside the United States, or is a roundup')
  for (const r of built.reports) if (r.source === null) why.push(`a source is not in the record${r.changes.length ? ` (${r.changes.join(' ')})` : ''}`)

  // Every date as a source states it.
  if (built.dateGuessed) why.push('no source gives the date of the incident')
  // A legal step or official finding no source dates is published saying so (undatedSteps(), item 124).
  if (built.empty.some((l) => l.startsWith('The article dates the incident '))) why.push('the sources disagree on the date of the incident')
  // A year is all a reading gives when its source does not say when, often the year it was reported: an editor finds out.
  if (d.datePrecision === 'year') why.push('the incident is dated only to a year: an editor finds out when it happened')
  if (d.dateStart > today || (d.dateEnd && d.dateEnd > today)) why.push('a date of the incident is in the future')
  for (const e of d.legalEvents) {
    if (e.date < d.dateStart || e.date > today) why.push(`the legal step “${LEGAL_EVENT_META[e.eventType].label}” is dated ${e.date}, outside the incident’s date and today`)
  }
  if (d.dateStart < INCLUSION_START_DATE && !d.tags.includes(BACKFILL_TAG)) why.push('before 2020 without the backfill tag')
  if (!d.legalStatus) why.push('no legal status')

  // The public text: from the sources, a source for every sentence, naming no one.
  if (built.filled.some((f) => FROM_FIELDS.test(f))) why.push('the title or summary was written from the record’s fields, not from the sources')
  for (const issue of lintSummary(d.summary, d.sources.length)) why.push(`summary: ${issue.detail}`)
  const names = unique([...(input.names ?? []), ...namedBy(reports)])
  const text = [d.title, d.summary, d.city ?? '', ...d.agenciesInvolved, ...d.legalEvents.flatMap((e) => [e.description, e.agency ?? ''])]
  if (namesIn(text, names).length) why.push('the public text names a person')
  if (namesByTitle(text)) why.push('the public text names someone by title')
  const cited = d.sources.flatMap((s) => [s.title, decoded(citedUrl(s.url, names)), s.claimAttribution ?? ''])
  if (namesIn(cited, names).length) why.push(NAMING_SOURCE[0])
  if (namesByTitle(d.sources.flatMap((s) => [s.title, s.claimAttribution ?? '']))) why.push(NAMING_SOURCE[1])
  if (d.legalStatus && ALLEGATION_STATUSES.includes(d.legalStatus) && !/\ballege(?:d|dly)\b/i.test(d.summary)) why.push('the summary does not say "allegedly" about the accused')

  return unique(why)
}

/**
 * The record as it is published without an editor: without the people
 * charged, the statements and the court cases, so that it names no one. The
 * editor notes list what was left out, for the editor who confirms it.
 */
export function publishableDraft(
  draft: IncidentDraftInput,
  sourcesLeftOut: readonly LeadReport[] = [],
  undated: readonly UndatedEvent[] = [],
): { draft: IncidentDraftInput; leftOut: string[] } {
  const leftOut: string[] = []
  if (sourcesLeftOut.length) {
    const list = sourcesLeftOut.map((r) => `${r.article.outlet ?? 'a source'}, ${r.article.url}`).join('; ')
    leftOut.push(`${sourcesLeftOut.length === 1 ? 'the source' : `${sourcesLeftOut.length} sources`} whose title or address names someone (${list})`)
  }
  if (draft.perpetratorNames.length) leftOut.push(`the people charged (${draft.perpetratorNames.join('; ')})`)
  if (draft.statements.length) leftOut.push(`${draft.statements.length === 1 ? 'one statement' : `${draft.statements.length} statements`} (${draft.statements.map((s) => s.speaker).join('; ')})`)
  if (draft.caseIds.length) leftOut.push(`the court cases (${draft.caseIds.join('; ')})`)
  const note = leftOut.length
    ? `Published automatically by research, without ${leftOut.join(', ')}: a record published without an editor names no one. An editor adds them, from the sources cited, when confirming it.`
    : 'Published automatically by research; nothing was left out.'
  const notes = draft.editorNotes.length + note.length + 1 < 20_000 ? (draft.editorNotes ? `${draft.editorNotes}\n${note}` : note) : draft.editorNotes
  const out = incidentDraftInput.parse({
    ...draft,
    perpetratorNames: [],
    statements: [],
    caseIds: [],
    legalEvents: undatedSteps(draft.legalEvents, undated).map((e) => ({ ...e, caseId: null })),
    editorNotes: notes,
  })
  return { draft: out, leftOut }
}

/** What a published step says when no source dates it: the date it carries is the report's, or the incident's. */
export function undatedNote(u: Pick<UndatedEvent, 'how'>): string {
  return u.how === 'article'
    ? 'No source says when; dated the day the source reporting it was published, by which time it had happened.'
    : u.how === 'incident'
      ? 'No source says when; dated the day of the incident.'
      : 'No source says when; dated the day the source was read.'
}

/**
 * The legal steps and official findings, each one no source dates saying so
 * in its description (item 124), so that no date on the record reads as a
 * source's when it is not.
 */
export function undatedSteps<E extends { id: string; description: string }>(events: readonly E[], undated: readonly UndatedEvent[]): E[] {
  return events.map((e) => {
    const u = undated.find((x) => x.id === e.id)
    if (!u) return e
    const note = undatedNote(u)
    const description = e.description.includes(note) ? e.description : `${e.description ? `${e.description.replace(/\.?\s*$/, '.')} ` : ''}${note}`.slice(0, 1000)
    return { ...e, description }
  })
}

/**
 * Records here that may be the same incident as the draft: in its state,
 * dated within its date (a month or a year, when that is all it gives) give
 * or take a week, in its city or with no city on either side; or citing one
 * of its sources. Excluded records count: an editor decided about that incident.
 */
export async function recordsLike(db: AdminTx | ReturnType<typeof adminDb>, d: IncidentDraftInput): Promise<string[]> {
  const from = d.datePrecision === 'year' ? `${d.dateStart.slice(0, 4)}-01-01` : d.datePrecision === 'month' ? `${d.dateStart.slice(0, 7)}-01` : d.dateStart
  const to =
    d.datePrecision === 'year'
      ? `${d.dateStart.slice(0, 4)}-12-31`
      : d.datePrecision === 'month'
        ? addDays(`${addDays(`${d.dateStart.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1)
        : (d.dateEnd ?? d.dateStart)
  const urls = unique(d.sources.flatMap((s) => [s.url, normalizeUrl(s.url) ?? '']))
  const rows = await db
    .select({ id: incidents.id })
    .from(incidents)
    .where(
      and(
        isNull(incidents.combinedInto),
        or(
          and(
            eq(incidents.stateFips, d.stateFips),
            gte(incidents.dateStart, addDays(from, -7)),
            lte(incidents.dateStart, addDays(to, 7)),
            d.city ? sql`(${incidents.city} IS NULL OR lower(${incidents.city}) = lower(${d.city}))` : undefined,
          ),
          urls.length ? inArray(incidents.id, db.select({ id: sources.incidentId }).from(sources).where(inArray(sources.url, urls))) : undefined,
        ),
      ),
    )
    .orderBy(asc(incidents.id))
    .limit(5)
  return rows.map((r) => r.id)
}

/** A news source's page as read again: its text and byline, the news agency whose story it carries, and whether it could not be read. */
export type PageRead = { text: string; author: string | null; wire: WireService | null; unread: boolean }

/** Reads each news source's page again (readArticleText(), as the scan reads a page), by the source's address. */
export async function readPages(draft: IncidentDraftInput, fetchImpl: typeof fetch): Promise<Map<string, PageRead>> {
  const pages = new Map<string, PageRead>()
  await Promise.all(
    draft.sources.map(async (s) => {
      if (s.sourceType !== 'news' || pages.has(s.url)) return
      try {
        const read = await readArticleText(fetchImpl, { url: s.url, snippet: null }, { timeoutMs: 15_000 })
        // Part of a page (one that is short, or behind a paywall) still shows a wire story's dateline or credit.
        pages.set(s.url, { text: read.text, author: read.meta?.author ?? null, wire: read.wire ?? null, unread: read.text.length <= 200 })
      } catch {
        pages.set(s.url, { text: '', author: null, wire: null, unread: true })
      }
    }),
  )
  return pages
}

const words = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
/** Eight-word runs of a text, to find the same story on two pages. */
function runs(text: string): Set<string> {
  const w = words(text)
  const out = new Set<string>()
  for (let i = 0; i + 8 <= w.length; i++) out.add(w.slice(i, i + 8).join(' '))
  return out
}

/**
 * Whether two pages carry the same story: half or more of the shorter one's
 * eight-word runs are in the other. Two outlets quoting the same statement
 * share a few; a story one outlet carries from another shares most.
 */
export function sameStory(a: string, b: string): boolean {
  const ra = runs(a)
  const rb = runs(b)
  const [small, large] = ra.size <= rb.size ? [ra, rb] : [rb, ra]
  if (small.size < 25) return false
  let shared = 0
  for (const r of small) if (large.has(r)) shared++
  return shared / small.size >= 0.5
}

/** The people a byline names ("Ray Villeda and John Chandler"): none for an outlet's own ("NBC News", "KESQ News Team", "FOX 32 Digital Staff"). */
export function bylinePeople(author: string | null | undefined): string[] {
  return bylineName(author)
    .split(/\s*(?:,|;|&|\band\b)\s*/i)
    .map((n) => n.replace(/[^\p{L}\p{M}' .-]+/gu, ' ').replace(/\s+/g, ' ').trim())
    .filter((n) => n.split(' ').length >= 2 && !/\b(staff|news|newsroom|team|digital|desk|wire|report(?:s|er|ers)?|editors?|online|web|service|press|reuters|afp|media|tv|radio)\b/i.test(n))
}

/** A byline in capitals ("TRAVIS LOLLER"), as a news agency's is on the stories other outlets carry. */
const CAPITALS_BYLINE = /^(?:\p{Lu}[\p{Lu}.'-]*)(?: \p{Lu}[\p{Lu}.'-]*)+$/u

/**
 * How many independent news outlets a V2 draft's news sources are, its pages
 * read again: a source whose page carries a news agency's story counts as the
 * agency's (wireServiceOf()); two that carry the same story (sameStory()), or
 * the same reporter's (bylinePeople()), count once; and a source whose page
 * could not be read again, or whose byline is in capitals as an agency's is,
 * does not count, as it may be another's story. Pure. `wires` are the agencies
 * found, by address; `why` says what was found, numbering the sources as cited.
 */
export function outletsOnPages(draft: IncidentDraftInput, pages: ReadonlyMap<string, PageRead>): { outlets: number; wires: Map<string, WireService>; why: string[] } {
  const wires = new Map<string, WireService>()
  const why: string[] = []
  const news = draft.sources.map((s, i) => ({ s, n: i + 1, page: pages.get(s.url) })).filter((x) => x.s.sourceType === 'news')
  for (const x of news) if (x.page?.wire && !x.s.claimAttribution) wires.set(x.s.url, x.page.wire)
  for (const x of news) {
    const w = wires.get(x.s.url)
    if (w) why.push(`source [${x.n}] (${x.s.outlet}) carries the ${w}’s story`)
  }
  // Each counted source's outlet, joined with the outlet of another that carries the same story.
  const doubt = new Set<number>()
  for (const x of news) {
    if (!x.page || x.page.unread) {
      doubt.add(x.n)
      why.push(`the page of source [${x.n}] (${x.s.outlet}) could not be read again, so it is not counted`)
    } else if (!x.s.claimAttribution && !wires.has(x.s.url) && CAPITALS_BYLINE.test(bylineName(x.page.author ?? x.s.author))) {
      doubt.add(x.n)
      why.push(`the byline of source [${x.n}] (${bylineName(x.page.author ?? x.s.author)}) is in capitals, as a news agency’s is on the stories other outlets carry, so it is not counted`)
    }
  }
  const counted = news.filter((x) => !doubt.has(x.n))
  const key = new Map(counted.map((x) => [x.n, sourcePublisher(x.s.url, x.s.claimAttribution ?? wires.get(x.s.url) ?? null) ?? x.s.url]))
  const parent = new Map<string, string>()
  const find = (k: string): string => {
    const p = parent.get(k) ?? k
    return p === k ? k : find(p)
  }
  for (let i = 0; i < counted.length; i++) {
    for (let j = i + 1; j < counted.length; j++) {
      const a = counted[i]!
      const b = counted[j]!
      const ka = find(key.get(a.n)!)
      const kb = find(key.get(b.n)!)
      if (ka === kb) continue
      const people = bylinePeople(a.page!.author ?? a.s.author).filter((p) => bylinePeople(b.page!.author ?? b.s.author).some((q) => q.toLowerCase() === p.toLowerCase()))
      if (sameStory(a.page!.text, b.page!.text)) why.push(`sources [${a.n}] and [${b.n}] carry the same story`)
      else if (people.length) why.push(`sources [${a.n}] and [${b.n}] carry the same reporter’s story (${people.join(', ')})`)
      else continue
      parent.set(kb, ka)
    }
  }
  const outlets = new Set(counted.map((x) => find(key.get(x.n)!))).size
  return { outlets, wires, why }
}

/** The draft's sources with the wire stories found on their pages counted as the agency's, as the record will cite them. */
export function withWires(draft: IncidentDraftInput, wires: ReadonlyMap<string, WireService>): IncidentDraftInput {
  return { ...draft, sources: draft.sources.map((s) => (wires.has(s.url) ? { ...s, claimAttribution: wires.get(s.url)! } : s)) }
}

/** Whether `b` would be among recordsLike(a): for the records a dry run would publish before it, which are not in the database. */
function alike(a: IncidentDraftInput, b: IncidentDraftInput): boolean {
  const from = a.datePrecision === 'year' ? `${a.dateStart.slice(0, 4)}-01-01` : a.datePrecision === 'month' ? `${a.dateStart.slice(0, 7)}-01` : a.dateStart
  const to =
    a.datePrecision === 'year'
      ? `${a.dateStart.slice(0, 4)}-12-31`
      : a.datePrecision === 'month'
        ? addDays(`${addDays(`${a.dateStart.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1)
        : (a.dateEnd ?? a.dateStart)
  const near = a.stateFips === b.stateFips && b.dateStart >= addDays(from, -7) && b.dateStart <= addDays(to, 7) && (!a.city || !b.city || a.city.toLowerCase() === b.city.toLowerCase())
  const urls = new Set(a.sources.flatMap((s) => [s.url, normalizeUrl(s.url) ?? '']).filter(Boolean))
  return near || b.sources.some((s) => urls.has(s.url) || urls.has(normalizeUrl(s.url) ?? ''))
}

export type ResearchHeld = { leadId: string; title: string; reasons: string[] }
export type ResearchPublished = { leadId: string; id: string | null; title: string; level: VerificationLevel; leftOut: string[] }
export type ResearchPublishResult = {
  dryRun: boolean
  /** Open research leads looked at in this run. */
  considered: number
  /** Published (or, in a dry run, that would be). */
  published: ResearchPublished[]
  held: ResearchHeld[]
  /** The last lead looked at: pass it as `after` to go on from there. Null once every open research lead was looked at. */
  next: string | null
}

type Lead = typeof leads.$inferSelect

/**
 * The record built again without the lead's sources whose title or address
 * names someone, when it passes every check without them, the people they
 * name included, its legal status is still the one all the lead's sources
 * bear out (a sentence reported only by a release headlined with the man's
 * name is not left out of the record as a mere charge), and no record nearby
 * is like it as first built (one of them may cite a source left out); else
 * null, and the lead is held as it was.
 */
async function withoutNamingSources(lead: Lead, lp: NonNullable<Awaited<ReturnType<typeof leadProposal>>>, today: string) {
  const ids = namingReports(lp.proposal, lp.reports)
  if (!ids.length || ids.length >= lp.reports.length) return null
  const first = lp.proposal.built?.draft
  if (!first || (await recordsLike(adminDb(), first)).length) return null
  const without = await leadProposal({ id: RESEARCH_ACTOR_ID }, lead, { leaveOut: new Set(ids) })
  if (!without || without.proposal.built?.draft?.legalStatus !== first.legalStatus) return null
  const reasons = researchGate({ proposal: without.proposal, reports: without.reports, today, names: namedBy(lp.reports) })
  if (reasons.length) return null
  return { lp: without, sourcesLeftOut: lp.reports.filter((r) => ids.includes(r.id)) }
}

/**
 * The wire stories found on the sources' pages, kept with the lead's readings,
 * so that the leads inbox counts each as the agency's too.
 */
async function saveWires(reports: readonly LeadReport[], wires: ReadonlyMap<string, WireService>): Promise<void> {
  for (const r of reports) {
    const wire = wires.get(r.article.url)
    if (!wire || r.article.wire) continue
    await adminDb()
      .update(newsCandidates)
      .set({ assessment: sql`jsonb_set(${newsCandidates.assessment}, '{article,wire}', to_jsonb(${wire}::text), true)` })
      .where(eq(newsCandidates.id, r.id))
  }
}

/** One lead's record published as research's own, in one transaction; or why not. */
async function publishOne(lead: Lead, draft: IncidentDraftInput): Promise<{ ok: true; id: string; slug: string } | { ok: false; reason: string }> {
  const label = autoPublishedLabel(draft.sources.map((s) => s.sourceType))
  try {
    const out = await withActor(RESEARCH_ACTOR_ID, RESEARCH_PUBLISH_REASON, async (tx): Promise<{ ok: true; id: string; slug: string } | { ok: false; reason: string }> => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('record.research_autopublish'))`)
      const [row] = await tx.select({ status: leads.status, incidentId: leads.incidentId, triagedBy: leads.triagedBy }).from(leads).where(eq(leads.id, lead.id)).for('update')
      if (!row || row.status !== 'new' || row.incidentId || row.triagedBy) return { ok: false, reason: 'an editor has triaged its lead already' }
      const like = await recordsLike(tx, draft)
      if (like.length) return { ok: false, reason: `a record nearby may be the same incident (${like.join(', ')})` }
      const year = Number(draft.dateStart.slice(0, 4))
      const id = (await tx.execute<{ id: string }>(sql`select record.next_id('US', ${year}) as id`)).rows[0]!.id
      await tx.insert(incidents).values({ id, ...incidentValues(draft), createdBy: RESEARCH_ACTOR_ID, isDemo: false, leadId: lead.id })
      await syncChildren(tx, id, draft, RESEARCH_ACTOR_ID)
      await audit(tx, RESEARCH_ACTOR_ID, 'incident.create', 'incident', id, { via: 'research', lead: lead.id })
      // Writes the public snapshot, the "Published automatically…" change-log entry and its audit entry, or refuses.
      await tx.execute(sql`select record.autopublish_research_incident(${id}, ${RESEARCH_AUTO_PUBLISHED_CHANGE_NOTE}, ${METHODOLOGY_VERSION})`)
      await tx
        .update(leads)
        .set({ status: 'new_incident', incidentId: id, triageReason: `Published automatically by research. ${label}`, triagedBy: RESEARCH_ACTOR_ID, triagedAt: new Date() })
        .where(eq(leads.id, lead.id))
      await audit(tx, RESEARCH_ACTOR_ID, 'lead.new_incident', 'lead', lead.id, { via: 'research', incident: id, auto_published: true, verification_level: draft.verificationLevel })
      return { ok: true, id, slug: slugify(draft.title) }
    })
    if (out.ok) revalidateRecord(out.id, [out.slug])
    return out
  } catch (err) {
    // The database's own message (a rule's code), not the query text that wraps it.
    const cause = (err as { cause?: { message?: string } }).cause?.message ?? (err as Error).message
    return { ok: false, reason: `publishing failed (${cause.slice(0, 200)})` }
  }
}

/**
 * Looks at the open research leads (not yet triaged, no record), in the order
 * of their ids from `after` on, and publishes each one researchGate() passes;
 * the rest stay for the owner's vote. Stops at `limit` leads or `deadline`
 * (a time in ms), whichever comes first. `leadIds` looks at those leads only
 * (still only open research leads among them).
 */
export async function publishResearchLeads(opts: {
  dryRun: boolean
  limit: number
  deadline: number
  after?: string | null
  leadIds?: readonly string[]
  today?: string
  /** For reading the news sources' pages again (readPages()). */
  fetchImpl?: typeof fetch
}): Promise<ResearchPublishResult> {
  const today = opts.today ?? todayIso()
  const fetchImpl = opts.fetchImpl ?? fetch
  // The records a dry run would publish, which the next ones are compared with as the database would compare them.
  const wouldPublish: { id: string; draft: IncidentDraftInput }[] = []
  const rows = await adminDb()
    .select()
    .from(leads)
    .where(
      and(
        eq(leads.source, 'research'),
        eq(leads.status, 'new'),
        isNull(leads.incidentId),
        isNull(leads.triagedBy),
        opts.after ? gt(leads.id, opts.after) : undefined,
        opts.leadIds ? inArray(leads.id, [...opts.leadIds, '00000000-0000-0000-0000-000000000000']) : undefined,
      ),
    )
    .orderBy(asc(leads.id))
    .limit(opts.limit + 1)
  const result: ResearchPublishResult = { dryRun: opts.dryRun, considered: 0, published: [], held: [], next: null }
  for (const [i, lead] of rows.entries()) {
    if (i >= opts.limit || Date.now() > opts.deadline) {
      result.next = rows[i - 1]?.id ?? opts.after ?? null
      return result
    }
    result.considered++
    let lp = await leadProposal({ id: RESEARCH_ACTOR_ID }, lead)
    const title = lp?.proposal.built?.draft?.title ?? lead.headline
    if (!lp) {
      result.held.push({ leadId: lead.id, title, reasons: ['the lead has no readings'] })
      continue
    }
    let reasons = researchGate({ proposal: lp.proposal, reports: lp.reports, today })
    let sourcesLeftOut: LeadReport[] = []
    if (reasons.some((r) => (NAMING_SOURCE as readonly string[]).includes(r))) {
      const without = await withoutNamingSources(lead, lp, today)
      if (without) {
        ;({ lp, sourcesLeftOut } = without)
        reasons = []
      }
    }
    const built = lp.proposal.built?.draft
    if (reasons.length || !built) {
      result.held.push({ leadId: lead.id, title, reasons })
      continue
    }
    let checked = built
    if (built.verificationLevel === 'V2') {
      // Its pages read again: a story two outlets carry is one outlet's reporting.
      const { outlets, wires, why } = outletsOnPages(built, await readPages(built, fetchImpl))
      if (wires.size && !opts.dryRun) await saveWires(lp.reports, wires)
      checked = withWires(built, wires)
      // Fewer than two outlets on its pages read again: published as the single-source report it is then (item 124).
      if (outlets < 2) checked = { ...checked, verificationLevel: 'V1', editorNotes: [checked.editorNotes, `Published as a single-source report (V1): its pages read again show fewer than two independent news outlets (${why.join('; ')}).`].filter(Boolean).join('\n') }
    }
    const named = namedBy([...lp.reports, ...sourcesLeftOut])
    const { draft, leftOut } = publishableDraft({ ...checked, sources: checked.sources.map((s) => ({ ...s, url: citedUrl(s.url, named) })) }, sourcesLeftOut, lp.proposal.built?.undated ?? [])
    if (opts.dryRun) {
      const like = [...(await recordsLike(adminDb(), draft)), ...wouldPublish.filter((w) => alike(draft, w.draft)).map((w) => w.id)]
      if (like.length) {
        result.held.push({ leadId: lead.id, title, reasons: [`a record nearby may be the same incident (${like.join(', ')})`] })
        continue
      }
      wouldPublish.push({ id: `lead ${lead.id}`, draft })
      result.published.push({ leadId: lead.id, id: null, title, level: draft.verificationLevel, leftOut })
      continue
    }
    const out = await publishOne(lead, draft)
    if (out.ok) result.published.push({ leadId: lead.id, id: out.id, title, level: draft.verificationLevel, leftOut })
    else result.held.push({ leadId: lead.id, title, reasons: [out.reason] })
  }
  return result
}
