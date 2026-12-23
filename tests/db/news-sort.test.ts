/**
 * The inbox sorted into incidents (DECISIONS.md, item 102), against a
 * stand-in model: three leads the scan made for one attack on a mosque (the
 * station's full report, a mayor's reaction and a vigil, both from their
 * headlines) become one lead with all three articles; a British item is set
 * aside as outside the United States; a lead an editor triaged, and one in
 * another state, are left as they are. A dry run changes nothing.
 */
import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, like } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, auditLog, leads, newsCandidates } from '@/db/schema'
import { AUTO_CLOSED_REASON_PREFIX, type StoredAssessment } from '@/lib/news-assessment'
import type { SessionUser } from '@/server/admin/session'
import { SORT_PROMPT, type IncidentSort, type ScanClient } from '@/server/jobs/news/assess'
import { groupKey } from '@/server/jobs/news/groups'
import { sortDue, sortInbox } from '@/server/jobs/news/sort'
import { NOT_STATED } from '../fixtures/news'
import { makeUser } from './helpers'

const TAG = `${randomUUID().replace(/-/g, '').slice(0, 8)}sort`
const NOW = new Date('2026-12-23T10:10:00Z')

const reading = (over: Partial<StoredAssessment> = {}): StoredAssessment => ({
  ...NOT_STATED,
  relevance: 'new_incident',
  confidence: 'low',
  reason: 'Headline only.',
  incident_date: null,
  date_precision: null,
  city: null,
  state_code: null,
  incident_types: [],
  target_type: null,
  bias_indicators: [],
  severity: null,
  legal_status: null,
  legal_status_date: null,
  hate_crime_charged: 'unknown',
  summary: `A headline about an attack (${TAG}).`,
  person_names: [],
  public_title: '',
  public_summary: [],
  possible_duplicates: [],
  article: { outlet: 'Fictional Wire', title: null, published_date: null, author: null, wire: null, from_page: false },
  ...over,
})

/** A lead the scan made, with its one article. */
async function scanLead(name: string, a: StoredAssessment, opts: { triagedBy?: string } = {}) {
  const db = adminDb()
  const headline = `${name} ${TAG}`
  const url = `https://example.com/${TAG}/${name.replace(/\W+/g, '-').toLowerCase()}`
  const [lead] = await db
    .insert(leads)
    .values({ source: 'news_monitor', headline, url, outlet: a.article?.outlet ?? 'Fictional Wire', triagedBy: opts.triagedBy ?? null, triagedAt: opts.triagedBy ? new Date() : null })
    .returning()
  const [candidate] = await db
    .insert(newsCandidates)
    .values({ url, headline, outlet: a.article?.outlet ?? 'Fictional Wire', publishedAt: new Date('2026-12-12T14:00:00Z'), feed: 'google-1', leadSource: 'news_monitor', status: 'lead', assessment: a, model: 'claude-opus-5-5', leadId: lead!.id, assessedAt: new Date() })
    .returning()
  return { lead: lead!, candidate: candidate!, key: groupKey(lead!.id) }
}

/** The stand-in model: of this file's leads, those about the mosque in Milwaukee are one incident; the British one is abroad. */
function model(extra: { incidents?: IncidentSort['incidents']; meanwhile?: () => Promise<unknown> } = {}): ScanClient & { calls: string[] } {
  const calls: string[] = []
  const usage = { input_tokens: 2000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  return {
    calls,
    beta: {
      messages: {
        parse: (async (params: { system: { text: string }[]; messages: { content: string }[] }) => {
          expect(params.system[0]!.text).toBe(SORT_PROMPT)
          const text = params.messages[0]!.content
          calls.push(text)
          const blocks = [...text.matchAll(/<lead id="([^"]+)">([\s\S]*?)<\/lead>/g)].filter((m) => m[2]!.includes(TAG))
          const keysWith = (word: string) => blocks.filter((m) => m[2]!.includes(word)).map((m) => m[1]!)
          const answer: IncidentSort = {
            incidents: [{ leads: [...keysWith('Milwaukee'), ...keysWith('mosque attack'), ...keysWith('Vigil')], record: 'none', confidence: 'medium', reason: 'The same shooting at a Milwaukee mosque.' }, ...(extra.incidents ?? [])],
            set_aside: keysWith('Westminster').map((k) => ({ lead: k, why: 'outside_us' as const, confidence: 'high' as const, reason: 'Threats to mosques in London.' })),
          }
          // What the scan does while the model sorts, such as an article joining a lead.
          await extra.meanwhile?.()
          return { stop_reason: 'end_turn', parsed_output: answer, model: 'claude-opus-5-5', usage }
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
}

let editor: SessionUser
let station: Awaited<ReturnType<typeof scanLead>>
let mayor: Awaited<ReturnType<typeof scanLead>>
let vigil: Awaited<ReturnType<typeof scanLead>>
let london: Awaited<ReturnType<typeof scanLead>>
let triaged: Awaited<ReturnType<typeof scanLead>>
let portland: Awaited<ReturnType<typeof scanLead>>

beforeAll(async () => {
  editor = await makeUser('editor', `Sort editor ${TAG}`)
  station = await scanLead(
    'Gunman kills volunteer guard at Milwaukee mosque',
    reading({
      confidence: 'high',
      incident_date: '2026-12-11',
      date_precision: 'day',
      city: 'Milwaukee',
      state_code: 'WI',
      incident_types: ['HOM'],
      target_type: 'mosque_islamic_center',
      bias_indicators: ['target_selection'],
      severity: 5,
      deaths: 1,
      summary: `A gunman killed a volunteer guard at a Milwaukee mosque (${TAG}).`,
      public_title: `Gunman kills volunteer guard at Milwaukee mosque (${TAG})`,
      article: { outlet: 'WISN', title: 'Gunman kills volunteer guard at Milwaukee mosque', published_date: '2026-12-11', author: null, wire: null, from_page: true },
    }),
  )
  mayor = await scanLead('Mayor calls the mosque attack a natural outcome of hateful rhetoric', reading())
  vigil = await scanLead('Vigil honors the guard who saved worshippers', reading())
  london = await scanLead('Westminster update on email threats received by mosques', reading({ article: { outlet: 'Westminster Labour', title: null, published_date: null, author: null, wire: null, from_page: false } }))
  // The same kind of headline, triaged by an editor: never sorted.
  triaged = await scanLead('Another vigil after the Milwaukee mosque attack', reading(), { triagedBy: editor.id })
  portland = await scanLead('Portland mosque vandalized', reading({ city: 'Portland', state_code: 'OR', confidence: 'medium' }))
})

// This file's leads, closed by an editor once it is done, so no other file's pass sorts or regroups them.
afterAll(async () => {
  const db = adminDb()
  const rows = await db.select({ leadId: newsCandidates.leadId }).from(newsCandidates).where(like(newsCandidates.headline, `%${TAG}%`))
  const ids = [...new Set(rows.map((r) => r.leadId).filter((id): id is string => !!id))]
  if (ids.length) await db.update(leads).set({ status: 'out_of_scope', triagedBy: editor.id, triagedAt: new Date(), triageReason: 'A test lead, closed.' }).where(and(inArray(leads.id, ids), eq(leads.status, 'new')))
})

const leadOf = async (id: string) => (await adminDb().select().from(leads).where(eq(leads.id, id)))[0]!
const articles = () => adminDb().select().from(newsCandidates).where(like(newsCandidates.headline, `%${TAG}%`))
const lastSort = async () => (await adminDb().select().from(auditLog).where(eq(auditLog.action, 'inbox.sorted')).orderBy(desc(auditLog.id)).limit(1))[0]!

describe('sorting the inbox into incidents', () => {
  it('works out the plan in a dry run, and changes nothing', async () => {
    const client = model()
    const res = await sortInbox({ client, model: 'claude-opus-5-5', now: () => NOW, limits: { timeoutMs: 10_000, maxRetries: 0 }, force: true, dryRun: true })
    expect(res).toMatchObject({ ran: true, merged: 0, setAside: 0, error: null })
    expect(res.plan!.merges).toEqual([expect.objectContaining({ into: station.lead.id, from: expect.arrayContaining([mayor.lead.id, vigil.lead.id]) })])
    expect(res.plan!.merges[0]!.from).toHaveLength(2)
    expect(res.plan!.setAside).toEqual([expect.objectContaining({ lead: london.lead.id, why: 'outside_us' })])
    // The editor's lead was not listed to the model: it is not in the inbox the scan sorts.
    expect(client.calls[0]).not.toContain(triaged.key)
    expect(client.calls[0]).toContain(`<lead id="${station.key}">`)
    expect(res.plan!.skipped).toEqual([])
    expect(await leadOf(mayor.lead.id)).toMatchObject({ status: 'new', triagedBy: null })
    expect((await articles()).every((c) => !c.assessment?.sort_check)).toBe(true)
    const entry = await lastSort()
    expect(entry.details).toMatchObject({ ok: true, dry_run: true, merged: 0, plan: { merges: [expect.objectContaining({ into: expect.stringContaining(station.key) })] } })
  })

  it('joins the leads of one incident, sets aside the British one, and leaves the rest', async () => {
    const res = await sortInbox({ client: model(), model: 'claude-opus-5-5', now: () => NOW, limits: { timeoutMs: 10_000, maxRetries: 0 }, force: true })
    expect(res).toMatchObject({ ran: true, merged: 2, matched: 0, setAside: 1, error: null })

    // One lead, the station's, with the three articles.
    const found = await articles()
    const at = (id: string) => found.find((c) => c.id === id)!
    for (const c of [station, mayor, vigil]) expect(at(c.candidate.id)).toMatchObject({ leadId: station.lead.id, status: 'lead' })
    for (const c of [mayor, vigil]) {
      const l = await leadOf(c.lead.id)
      expect(l).toMatchObject({ status: 'duplicate', triagedBy: NEWS_SCAN_ACTOR_ID })
      expect(l.triageReason).toMatch(new RegExp(`^${AUTO_CLOSED_REASON_PREFIX}Another report of the incident of lead ${station.lead.id}; .*Sorted into one incident by the news scan: The same shooting at a Milwaukee mosque\\.`))
    }
    expect(await leadOf(station.lead.id)).toMatchObject({ status: 'new', triagedBy: null })

    // The British item: closed as outside the United States, its article too, and marked so the regrouping leaves it closed.
    const uk = await leadOf(london.lead.id)
    expect(uk).toMatchObject({ status: 'out_of_scope', triagedBy: NEWS_SCAN_ACTOR_ID })
    expect(uk.triageReason).toBe(`${AUTO_CLOSED_REASON_PREFIX}The incident took place outside the United States. Threats to mosques in London.`)
    expect(at(london.candidate.id)).toMatchObject({ status: 'closed' })
    expect(at(london.candidate.id).assessment?.sort_check).toMatchObject({ at: NOW.toISOString(), set_aside: 'outside_us' })

    // The editor's lead and the one in Oregon are as they were.
    expect(await leadOf(triaged.lead.id)).toMatchObject({ status: 'new', triagedBy: editor.id })
    expect(await leadOf(portland.lead.id)).toMatchObject({ status: 'new', triagedBy: null })
    // Every article of a lead listed is marked as sorted; the editor's is not.
    expect(at(portland.candidate.id).assessment?.sort_check).toEqual({ at: NOW.toISOString() })
    expect(at(mayor.candidate.id).assessment?.sort_check).toEqual({ at: NOW.toISOString() })
    expect(at(triaged.candidate.id).assessment?.sort_check).toBeUndefined()

    const entry = await lastSort()
    expect(entry.details).toMatchObject({ ok: true, dry_run: false, merged: 2, set_aside: 1, listed: expect.any(Number) })
    const audits = await adminDb().select().from(auditLog).where(and(eq(auditLog.entityId, london.lead.id), eq(auditLog.action, 'lead.out_of_scope')))
    expect(audits[0]?.details).toMatchObject({ via: 'news_scan', auto_closed: true, sorted: true, reason: 'outside_us' })
  })

  it('is safe to repeat, and never joins leads in different states', async () => {
    // The model now also says the station's lead and Oregon's are one incident: they are in different states.
    const res = await sortInbox({
      client: model({ incidents: [{ leads: [station.key, portland.key], record: 'none', confidence: 'high', reason: 'Two mosques.' }] }),
      model: 'claude-opus-5-5',
      now: () => NOW,
      limits: { timeoutMs: 10_000, maxRetries: 0 },
      force: true,
    })
    expect(res).toMatchObject({ ran: true, merged: 0, setAside: 0 })
    expect(res.skipped).toContain(`${station.key}, ${portland.key}: in different states, so different incidents`)
    expect(await leadOf(portland.lead.id)).toMatchObject({ status: 'new' })
    expect((await articles()).filter((c) => c.leadId === station.lead.id)).toHaveLength(3)
  })

  it('sorts again by itself once a lead was made since, joining it to its incident', async () => {
    const funeral = await scanLead('Funeral held for the guard killed at the Milwaukee mosque', reading())
    expect(await sortDue()).toBe(true)
    const res = await sortInbox({ client: model(), model: 'claude-opus-5-5', now: () => NOW, limits: { timeoutMs: 10_000, maxRetries: 0 } })
    expect(res).toMatchObject({ ran: true, merged: 1 })
    expect(await leadOf(funeral.lead.id)).toMatchObject({ status: 'duplicate', triagedBy: NEWS_SCAN_ACTOR_ID })
    expect((await articles()).filter((c) => c.leadId === station.lead.id)).toHaveLength(4)
  })

  it('leaves a lead open when an article that reports an incident joined it while the model sorted', async () => {
    const statement = await scanLead('Westminster statement on the security of mosques', reading())
    const joined = async () =>
      adminDb()
        .insert(newsCandidates)
        .values({
          url: `https://example.com/${TAG}/statement-read-in-full`,
          headline: `A mosque in Leeds was vandalized ${TAG}`,
          outlet: 'Fictional Wire',
          feed: 'gdelt',
          leadSource: 'news_monitor',
          status: 'lead',
          leadId: statement.lead.id,
          model: 'claude-opus-5-5',
          assessedAt: new Date(),
          assessment: reading({ confidence: 'medium', incident_types: ['VAND'], article: { outlet: 'Fictional Wire', title: 'A mosque was vandalized', published_date: '2026-12-20', author: null, wire: null, from_page: true } }),
        })
    const res = await sortInbox({ client: model({ meanwhile: joined }), model: 'claude-opus-5-5', now: () => NOW, limits: { timeoutMs: 10_000, maxRetries: 0 }, force: true })
    // The plan set it aside; when it came to it, the lead was no longer one to close.
    expect(res.plan!.setAside).toEqual([expect.objectContaining({ lead: statement.lead.id })])
    expect(res.setAside).toBe(0)
    expect(await leadOf(statement.lead.id)).toMatchObject({ status: 'new', triagedBy: null })
    expect((await articles()).filter((c) => c.leadId === statement.lead.id).every((c) => c.status === 'lead')).toBe(true)
  })

  it('reports a call that failed and changes nothing', async () => {
    const failing: ScanClient = {
      beta: {
        messages: {
          parse: (async () => {
            throw Object.assign(new Error('Overloaded'), { status: 529 })
          }) as unknown as ScanClient['beta']['messages']['parse'],
        },
      },
    }
    const res = await sortInbox({ client: failing, model: 'claude-opus-5-5', now: () => NOW, limits: { timeoutMs: 10_000, maxRetries: 0 }, force: true })
    expect(res).toMatchObject({ ran: true, merged: 0, setupError: null })
    expect(res.error).toMatch(/Overloaded/)
    expect((await lastSort()).details).toMatchObject({ ok: false })
  })
})
