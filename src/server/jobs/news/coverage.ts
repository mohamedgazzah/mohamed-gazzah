/**
 * More coverage of incidents already on the site (DECISIONS.md, item 93): "the
 * more sources a single event has the better". When the scan reads an article
 * in the same place and week as records already here (the possible-duplicate
 * search in ./scan.ts), the model is asked whether it reports one of them
 * (compareWithRecords() in ./assess.ts). Only a clear answer counts:
 *
 *  - The record is one the news scan published and no person has touched
 *    (edited, reviewed or published): the article is added to it as a further
 *    source, its number cited on the summary sentences it also reports, and the
 *    record republished through record.autopublish_update() (migration 0009),
 *    which allows nothing but new sources, their markers and the level. With
 *    two or more independent news outlets among its sources it becomes V2
 *    (independently reported), still labelled "From news reports; not yet
 *    reviewed by an editor." (src/lib/news-sources.ts). When the only thing
 *    new in a news report is an official finding, the finding is added too,
 *    as a dated legal event citing it (findingUpdate() in ./autopublish.ts;
 *    migration 0011, DECISIONS.md, item 97); anything else new is for an
 *    editor, as before.
 *  - Any other record (one a person has reviewed or edited, or a draft): the
 *    scan never changes it. The article becomes an update lead for the
 *    editors, with the record named on the lead (matched_incident_id).
 *  - No clear match: the article goes on as before, with the records it was
 *    compared with listed as possible duplicates.
 *
 * The same comparison also lists the incidents other articles have reported
 * that are not records yet (open groups, ./groups.ts): an article that reports
 * one of them joins its lead as another report of the incident (item 98).
 */
import 'server-only'
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { randomUUID } from 'node:crypto'
import { withActor, type AdminTx } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, incidentEdits, incidents, leads, legalEvents, newsCandidates, publications, publishedIncidents, reviews, sources } from '@/db/schema'
import {
  INCIDENT_TYPE_META,
  LEGAL_EVENT_META,
  METHODOLOGY_VERSION,
  OFFICIAL_FINDING_META,
  TARGET_TYPE_META,
  type BiasIndicator,
  type IncidentType,
  type LegalEventType,
  type LegalStatus,
  type TargetType,
  type YesNoUnknown,
} from '@/db/enums'
import { autoUpdatedChangeNote } from '@/lib/auto-publish'
import type { NewsUsage, StoredAssessment } from '@/lib/news-assessment'
import { independentOutlets, levelFromNews } from '@/lib/news-sources'
import { stateByFips } from '@/lib/states'
import { splitSentences } from '@/lib/summary'
import { audit } from '@/server/admin/audit'
import { revalidateRecord } from '@/server/shared/revalidate'
import { compareWithRecords, type ArticleInput, type CallLimits, type MatchResult, type ScanClient } from './assess'
import { withOfficialFinding } from '@/lib/official-finding'
import { citeSentences, findingUpdate, publicSentences, type newSource } from './autopublish'
import { normalizeUrl } from './parse'

type Candidate = typeof newsCandidates.$inferSelect

/** A record an article was compared with, as the comparison and the decision need it. */
export type MatchTarget = {
  id: string
  slug: string
  title: string
  /** With its source markers: the public version when live, else the working copy. */
  summary: string
  dateStart: string
  datePrecision: string
  city: string | null
  stateFips: string
  incidentTypes: IncidentType[]
  targetType: TargetType
  /** Live as the news scan published it, and never edited, reviewed or published by a person: the scan may add sources to it. */
  scanOwned: boolean
  sourceCount: number
  /** What an official finding is checked against (findingUpdate()): the public version's when live, else the working copy's (no events). */
  legalStatus: LegalStatus | null
  hateCrimeCharged: YesNoUnknown
  biasIndicators: BiasIndicator[]
  events: { date: string; event_type: LegalEventType }[]
}

/** Each listed record (excluded ones, and ones combined into another, aside), with what the scan may do with it. */
export async function loadMatchTargets(db: NodePgDatabase | AdminTx, ids: readonly string[]): Promise<MatchTarget[]> {
  if (!ids.length) return []
  const rows = await db
    .select({
      id: incidents.id,
      slug: incidents.slug,
      title: incidents.title,
      summary: incidents.summary,
      dateStart: incidents.dateStart,
      datePrecision: incidents.datePrecision,
      city: incidents.city,
      stateFips: incidents.stateFips,
      incidentTypes: incidents.incidentTypes,
      targetType: incidents.targetType,
      legalStatus: incidents.legalStatus,
      hateCrimeCharged: incidents.hateCrimeCharged,
      biasIndicators: incidents.biasIndicators,
      workflowStatus: incidents.workflowStatus,
      createdBy: incidents.createdBy,
      live: {
        slug: publishedIncidents.slug,
        title: publishedIncidents.title,
        summary: publishedIncidents.summary,
        dateStart: publishedIncidents.dateStart,
        datePrecision: publishedIncidents.datePrecision,
        city: publishedIncidents.city,
        stateFips: publishedIncidents.stateFips,
        incidentTypes: publishedIncidents.incidentTypes,
        targetType: publishedIncidents.targetType,
        legalStatus: publishedIncidents.legalStatus,
        hateCrimeCharged: publishedIncidents.hateCrimeCharged,
        biasIndicators: publishedIncidents.biasIndicators,
        legalEvents: publishedIncidents.legalEvents,
        autoPublished: publishedIncidents.autoPublished,
      },
      personEdits: sql<number>`(select count(*)::int from ${incidentEdits} e where e.incident_id = ${incidents.id} and e.actor_id <> ${NEWS_SCAN_ACTOR_ID})`,
      reviews: sql<number>`(select count(*)::int from ${reviews} r where r.incident_id = ${incidents.id})`,
      otherPublications: sql<number>`(select count(*)::int from ${publications} p where p.incident_id = ${incidents.id} and p.actor_id <> ${NEWS_SCAN_ACTOR_ID})`,
      sourceCount: sql<number>`(select count(*)::int from ${sources} s where s.incident_id = ${incidents.id})`,
    })
    .from(incidents)
    .leftJoin(publishedIncidents, eq(publishedIncidents.id, incidents.id))
    // Not a record combined into another (DECISIONS.md, item 99): it can no longer change.
    .where(and(inArray(incidents.id, [...ids]), ne(incidents.workflowStatus, 'excluded'), isNull(incidents.combinedInto)))
    .orderBy(asc(incidents.id))
  return rows.map((r) => {
    const pub = r.live
    return {
      id: r.id,
      slug: pub?.slug ?? r.slug,
      title: pub?.title ?? r.title,
      summary: pub?.summary ?? r.summary,
      dateStart: pub?.dateStart ?? r.dateStart,
      datePrecision: pub?.datePrecision ?? r.datePrecision,
      city: pub ? pub.city : r.city,
      stateFips: pub?.stateFips ?? r.stateFips,
      incidentTypes: pub?.incidentTypes ?? r.incidentTypes,
      targetType: pub?.targetType ?? r.targetType,
      scanOwned:
        !!pub?.autoPublished &&
        r.workflowStatus === 'published' &&
        r.createdBy === NEWS_SCAN_ACTOR_ID &&
        Number(r.personEdits) === 0 &&
        Number(r.reviews) === 0 &&
        Number(r.otherPublications) === 0,
      sourceCount: Number(r.sourceCount),
      legalStatus: pub ? pub.legalStatus : r.legalStatus,
      hateCrimeCharged: pub?.hateCrimeCharged ?? r.hateCrimeCharged,
      biasIndicators: pub?.biasIndicators ?? r.biasIndicators,
      events: (pub?.legalEvents ?? []).map((e) => ({ date: e.date, event_type: e.event_type })),
    }
  })
}

/** A record's summary as numbered sentences without markers, as the model sees it. */
export function summarySentences(summary: string): string[] {
  return splitSentences(summary).map((s) => s.replace(/\[\d{1,3}\]/g, '').replace(/\s+([.,;:!?])/g, '$1').trim())
}

/** An incident not yet a record, as its best-informed article's reading tells it: the public summary it wrote, else its own summary. */
export function incidentSentences(a: Pick<StoredAssessment, 'public_summary' | 'summary'>): string[] {
  const own = publicSentences(a.public_summary)
  return own.length ? own : summarySentences(a.summary)
}

/** The scan's reading in a line, for the comparison. */
function readingLine(a: StoredAssessment): string {
  const place = [a.city, a.state_code].filter(Boolean).join(', ') || 'place not stated'
  const types = a.incident_types.map((t) => INCIDENT_TYPE_META[t].label).join(', ') || 'no type given'
  return `${a.relevance}, ${a.confidence} confidence; incident date ${a.incident_date ?? 'not stated'}; ${place}; ${types}; target ${a.target_type ? TARGET_TYPE_META[a.target_type].label : 'not stated'}. ${a.summary}`
}

/**
 * An incident other articles have reported that is not a record yet: an open
 * group (./groups.ts), compared alongside the records under its LEAD- id.
 */
export type GroupTarget = {
  /** LEAD- and the first eight characters of its lead's id. */
  id: string
  leadId: string
  title: string
  sentences: string[]
  date: string
  datePrecision: string
  place: string
  types: IncidentType[]
  target: TargetType | null
  /** "not yet published; 3 news reports, an editor is checking it". */
  status: string
}

/**
 * Asks the model whether the article reports one of the records, or one of
 * the incidents other articles have reported that are not records yet. One call.
 */
export function judgeSameIncident(
  client: ScanClient,
  model: string,
  article: ArticleInput,
  reading: StoredAssessment,
  targets: readonly MatchTarget[],
  limits?: CallLimits,
  groups: readonly GroupTarget[] = [],
): Promise<MatchResult> {
  return compareWithRecords(
    client,
    model,
    {
      // The records and groups are listed below the reading; the known incidents given with the reading are not repeated.
      article: { ...article, known: undefined },
      reading: readingLine(reading),
      records: [
        ...targets.map((t) => ({
          id: t.id,
          title: t.title,
          sentences: summarySentences(t.summary),
          date: t.dateStart,
          datePrecision: t.datePrecision,
          place: [t.city, stateByFips(t.stateFips)?.name].filter(Boolean).join(', '),
          types: t.incidentTypes.map((x) => INCIDENT_TYPE_META[x].label),
          target: TARGET_TYPE_META[t.targetType].label,
        })),
        ...groups.map((g) => ({
          id: g.id,
          title: g.title,
          sentences: g.sentences,
          date: g.date,
          datePrecision: g.datePrecision,
          place: g.place,
          types: g.types.map((x) => INCIDENT_TYPE_META[x].label),
          target: g.target ? TARGET_TYPE_META[g.target].label : 'not stated',
          status: g.status,
        })),
      ],
    },
    limits,
  )
}

export type AttachArgs = {
  candidate: Candidate
  reading: { assessment: StoredAssessment; model: string; usage: NewsUsage | null }
  target: MatchTarget
  /** The summary sentences (1 = first) the article also reports. */
  supportedSentences: readonly number[]
  /** The source it becomes (newSource()). */
  source: ReturnType<typeof newSource>
}

export type Attached = { ok: true; id: string; slug: string; sourceId: string; n: number; level: 'V1' | 'V2' } | { ok: false; reason: string }

/**
 * The article added to a record the scan published, and the record
 * republished, in one transaction: either all of it happens or none does (and
 * the article becomes an update lead). Under the same lock as publishing, the
 * record is checked again (still live as the scan published it, untouched by
 * any person, the article not already a source); the database checks it once
 * more (record.autopublish_update()).
 */
export async function attachToRecord(a: AttachArgs): Promise<Attached> {
  const { candidate: c, target, source } = a
  try {
    const out = await withActor(NEWS_SCAN_ACTOR_ID, 'Added a further report of the incident as a source', async (tx): Promise<Attached> => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('record.news_autopublish'))`)
      const [fresh] = await loadMatchTargets(tx, [target.id])
      if (!fresh?.scanOwned) return { ok: false, reason: 'a person has reviewed or edited the record' }
      const [inc] = await tx.select().from(incidents).where(eq(incidents.id, target.id)).for('update')
      if (!inc) return { ok: false, reason: 'the record was removed' }
      const existing = await tx
        .select({ url: sources.url, position: sources.position, sourceType: sources.sourceType, claimAttribution: sources.claimAttribution })
        .from(sources)
        .where(eq(sources.incidentId, inc.id))
        .orderBy(asc(sources.position))
      const url = normalizeUrl(source.url)
      if (existing.some((s) => normalizeUrl(s.url) === url)) return { ok: false, reason: 'the article is already one of its sources' }

      // An official finding the article reports, when that is all it adds: checked again under the lock.
      const found = findingUpdate(a.reading.assessment, fresh, { today: source.accessedDate, sourceType: source.sourceType })
      if (found && !found.ok) return { ok: false, reason: found.reasons.join('; ') }
      const findings = found?.ok ? found.update : null

      const n = existing.length + 1
      await tx.insert(sources).values({
        id: source.id,
        incidentId: inc.id,
        position: Math.max(0, ...existing.map((s) => s.position)) + 1,
        url: source.url,
        outlet: source.outlet,
        title: source.title,
        author: source.author,
        publishedDate: source.publishedDate,
        accessedDate: source.accessedDate,
        sourceType: source.sourceType,
        claimAttribution: source.claimAttribution,
        createdBy: NEWS_SCAN_ACTOR_ID,
      })
      if (findings) {
        await tx.insert(legalEvents).values(
          findings.steps.map((f) => ({
            id: randomUUID(),
            incidentId: inc.id,
            date: f.date,
            eventType: f.event_type,
            description: LEGAL_EVENT_META[f.event_type].description,
            sourceId: source.id,
            caseId: null,
            agency: f.agency,
          })),
        )
      }
      const all = [...existing, { url: source.url, sourceType: source.sourceType, claimAttribution: source.claimAttribution }]
      // V2 once two or more independent news outlets report it; never back down from V2.
      const level = inc.verificationLevel === 'V2' ? 'V2' : levelFromNews(all)
      const summary = citeSentences(inc.summary, a.supportedSentences, n, n) ?? inc.summary
      const outlets = independentOutlets(all)
      const findingWords = findings
        ? ` It reports ${findings.steps.map((f) => `${LEGAL_EVENT_META[f.event_type].label.toLowerCase()} (${f.date}${f.agency ? `, ${f.agency}` : ''})`).join(' and ')}, added as ${findings.steps.length === 1 ? 'a dated legal event' : 'dated legal events'}.`
        : ''
      const notes = [
        inc.editorNotes,
        `Source [${n}] added automatically by the news scan (${a.reading.model}) on ${source.accessedDate}: ${source.url}. ` +
          `It reports the same incident (${a.reading.assessment.match?.reason ?? 'matched'}). Independent news outlets now: ${outlets}.${findingWords}`,
      ]
        .filter(Boolean)
        .join('\n')
      await tx
        .update(incidents)
        .set({
          verificationLevel: level,
          summary,
          editorNotes: notes.slice(-20_000),
          // "Official finding" follows a finding that authorities say it was a hate crime (record.autopublish_update() allows only this change).
          ...(findings?.addIndicator ? { biasIndicators: withOfficialFinding(inc.biasIndicators, 'hate_crime') } : {}),
        })
        .where(eq(incidents.id, inc.id))
      const note = autoUpdatedChangeNote({
        sourceType: source.sourceType as 'news' | 'advocacy_org' | 'social_media',
        nowV2: level === 'V2' && inc.verificationLevel !== 'V2',
        finding: findings?.finding ?? null,
      })
      await tx.execute(sql`select record.autopublish_update(${inc.id}, ${note}, ${METHODOLOGY_VERSION})`)

      await tx
        .update(newsCandidates)
        .set({
          ...a.reading,
          status: 'attached',
          note: `Added as source [${n}] of ${inc.id}${findings ? `, with the official finding (${OFFICIAL_FINDING_META[findings.finding].label.toLowerCase()})` : ''}${level === 'V2' && inc.verificationLevel !== 'V2' ? ', now independently reported (V2)' : ''}.`,
          claimedAt: null,
          assessedAt: new Date(),
        })
        .where(eq(newsCandidates.id, c.id))
      // An article already in the inbox (sent there unread when the model's key was refused) is triaged as this update.
      if (c.leadId) {
        await tx
          .update(leads)
          .set({ status: 'update', incidentId: inc.id, matchedIncidentId: inc.id, triageReason: `Added automatically as source [${n}] of ${inc.id}.`, triagedBy: NEWS_SCAN_ACTOR_ID, triagedAt: new Date() })
          .where(and(eq(leads.id, c.leadId), eq(leads.status, 'new')))
      }
      await audit(tx, NEWS_SCAN_ACTOR_ID, 'incident.source_added', 'incident', inc.id, {
        via: 'news_scan',
        candidate: c.id,
        source: source.id,
        url: source.url,
        n,
        source_type: source.sourceType,
        verification_level: level,
        independent_outlets: outlets,
        ...(findings ? { official_finding: findings.finding, findings: findings.steps } : {}),
      })
      return { ok: true, id: inc.id, slug: inc.slug, sourceId: source.id, n, level }
    })
    if (out.ok) revalidateRecord(out.id, [out.slug])
    return out
  } catch (err) {
    // The database's own message (a rule's code), not the query text that wraps it.
    const cause = (err as { cause?: { message?: string } }).cause?.message ?? (err as Error).message
    return { ok: false, reason: `adding it failed (${cause.slice(0, 200)})` }
  }
}
