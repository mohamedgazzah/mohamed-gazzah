/**
 * One incident, one lead (DECISIONS.md, items 98 and 106), against stand-in
 * feeds, sitemaps, pages and model, modelled on the attack on a Milwaukee
 * mosque: a local station's report makes the lead; AFRO News's report of the
 * Congressional Black Caucus honoring the two men killed (its own address
 * found in AFRO's news sitemap, and read in full) joins it as a report of
 * that incident, because its reading names it among the known incidents it
 * was given. The city paper's Google News headline and a vigil's headline
 * that names no place, whose own articles are not found, join nothing: no
 * lead is made or joined from a headline, and they wait to be looked up
 * again. The record put to the editor cites the two read in full. Leads made
 * before this, open or closed for want of a place, join it at the start of a
 * pass, once.
 */
import { randomUUID } from 'node:crypto'
import { and, eq, inArray, like, or } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adminDb } from '@/db/admin'
import { NEWS_SCAN_ACTOR_ID, leads, newsCandidates } from '@/db/schema'
import { AUTO_CLOSED_REASON_PREFIX, NewsAssessmentSchema, type NewsAssessment, type StoredAssessment } from '@/lib/news-assessment'
import { leadProposal, listLeads } from '@/server/admin/leads'
import type { SessionUser } from '@/server/admin/session'
import { MATCH_PROMPT, type SameIncident, type ScanClient } from '@/server/jobs/news/assess'
import { groupKey, regroupLeads } from '@/server/jobs/news/groups'
import { runNewsScan as runScan, type ScanOptions } from '@/server/jobs/news/scan'
import { NOT_STATED, messageText, type MessageContent } from '../fixtures/news'
import { makeUser } from './helpers'

const run = randomUUID().replace(/-/g, '').slice(0, 8)
/** A tag per test, so the stand-in model matches each test's reports only with each other. */
const SCAN = `${run}scan`
const REGROUP = `${run}regroup`
const NOW = new Date('2026-12-22T10:10:00Z')
const runNewsScan = (opts: ScanOptions = {}) =>
  runScan({ fetchImpl: fakeFetch, client: model(), autopublish: false, gdelt: { gapMs: 0, waits: [0, 0, 0] }, maxLeadsPerDay: 1000, concurrency: 1, now: () => NOW, sort: false, ...opts })

const HEADLINES = {
  wisn: `Two men killed in shooting at Islamic Society of Milwaukee ${SCAN}`,
  journal: `Gunman kills two at Islamic Society of Milwaukee mosque ${SCAN}`,
  afro: `Congressional Black Caucus honors two Black men killed while protecting muslim worshippers ${SCAN}`,
  vigil: `Vigil honors the men killed protecting worshippers ${SCAN}`,
}
const URLS = {
  // As the scan keeps addresses (normalizeUrl): no "www.", no tracking parameters.
  wisn: `https://wisn.com/article/${SCAN}/milwaukee-mosque-shooting`,
  afro: `https://afro.com/${SCAN}/congressional-black-caucus-honors-two-black-men`,
  google: (name: string) => `https://news.google.com/rss/articles/${SCAN}-${name}`,
}

const rss = (items: { title: string; link: string; source: string; site: string }[]) =>
  `<rss version="2.0"><channel>${items
    .map((i) => `<item><title>${i.title}</title><link>${i.link}</link><pubDate>Mon, 21 Dec 2026 14:00:00 GMT</pubDate><source url="https://${i.site}">${i.source}</source></item>`)
    .join('')}</channel></rss>`

const page = (paragraphs: string[], siteName: string) =>
  `<html><head><meta property="og:site_name" content="${siteName}"></head><body><article>${paragraphs.map((p) => `<p>${p}</p>`).join('')}</article></body></html>`

/** Every sitemap address asked for (the lookups). */
let lookups: string[] = []

/** Stand-ins for Google News, GDELT's feed queries, the outlets' sitemaps, CAIR and the publishers' pages. */
const fakeFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input instanceof Request ? input.url : input))
  if (url.hostname === 'news.google.com' && url.pathname.startsWith('/rss/search'))
    return new Response(
      rss([
        { title: `${HEADLINES.journal} - Milwaukee Journal Sentinel`, link: URLS.google('journal'), source: 'Milwaukee Journal Sentinel', site: 'www.jsonline.example' },
        { title: `${HEADLINES.afro} - AFRO News`, link: URLS.google('afro'), source: 'AFRO News', site: 'afro.com' },
        { title: `${HEADLINES.vigil} - Fictional Courier`, link: URLS.google('vigil'), source: 'Fictional Courier', site: 'courier.example' },
      ]),
    )
  if (url.hostname === 'api.gdeltproject.org')
    return Response.json({ articles: [{ url: URLS.wisn.replace('://', '://www.'), title: HEADLINES.wisn, domain: 'wisn.com', seendate: '20261221T130000Z' }] })
  if (url.pathname === '/robots.txt' || url.pathname.endsWith('.xml')) lookups.push(url.href)
  // AFRO's news sitemap has its own article; the paper and the courier publish none.
  if (url.href === 'https://afro.com/robots.txt') return new Response('User-agent: *\nSitemap: https://afro.com/news-sitemap.xml\n')
  if (url.href === 'https://afro.com/news-sitemap.xml')
    return new Response(
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"><url><loc>${URLS.afro.replace('://', '://www.')}/?utm_source=sitemap</loc><news:news><news:title>${HEADLINES.afro}</news:title></news:news></url></urlset>`,
    )
  if (url.hostname === 'www.cair.com') return new Response('<rss version="2.0"><channel></channel></rss>')
  if (url.href === URLS.wisn || url.href === URLS.wisn.replace('://', '://www.'))
    return new Response(
      page(
        [
          `Two men were shot and killed Friday at the Islamic Society of Milwaukee while protecting worshippers during prayers, police said (${SCAN}).`,
          'Police said a gunman opened fire inside the mosque and that they are investigating the attack as an act of terrorism.',
        ],
        'WISN',
      ),
    )
  if (url.href === URLS.afro)
    return new Response(
      page(
        [
          `The Congressional Black Caucus honored the two Black men who were killed while protecting Muslim worshippers during the attack on the Islamic Society of Milwaukee (${SCAN}).`,
          'Members of the caucus said the men stood between the gunman and the people at prayer.',
        ],
        'AFRO American Newspapers',
      ),
    )
  return new Response('not found', { status: 404 })
}) as typeof fetch

const reading = (over: Partial<NewsAssessment> = {}): NewsAssessment => ({
  ...NOT_STATED,
  relevance: 'new_incident',
  confidence: 'high',
  reason: 'A gunman killed two men at a mosque; police call it terrorism.',
  incident_date: '2026-12-18',
  date_precision: 'day',
  city: 'Milwaukee',
  state_code: 'WI',
  incident_types: ['HOM'],
  target_type: 'mosque_islamic_center',
  bias_indicators: ['target_selection'],
  severity: 5,
  deaths: 2,
  legal_status: 'under_investigation',
  legal_status_date: '2026-12-19',
  agencies_involved: ['Milwaukee Police Department'],
  legal_steps: [{ event_type: 'under_investigation', date: '2026-12-19', description: 'Police opened an investigation.', agency: 'Milwaukee Police Department' }],
  hate_crime_charged: 'unknown',
  summary: 'Two men were shot and killed at the Islamic Society of Milwaukee while protecting worshippers.',
  person_names: [],
  public_title: `Two men killed in shooting at the Islamic Society of Milwaukee (${SCAN})`,
  public_summary: ['Two men were shot and killed at the Islamic Society of Milwaukee while protecting worshippers, police said.', 'Police said they are investigating the attack.'],
  ...over,
})

/** A test's tag in a text, when it has one. */
const tagIn = (text: string) => new RegExp(`${run}[a-z]+`).exec(text)?.[0] ?? null

/**
 * The stand-in model. A reading names the known incident of its own test
 * whose description names the Islamic Society of Milwaukee; a comparison
 * finds an article the same incident as such an incident. Anything else
 * (another test file's articles) is not relevant, and the same as nothing.
 */
function model(): ScanClient & { reads: string[]; compares: string[]; requests: { headline: string; text: string }[] } {
  const reads: string[] = []
  const compares: string[] = []
  const requests: { headline: string; text: string }[] = []
  const usage = { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 }
  return {
    reads,
    compares,
    requests,
    beta: {
      messages: {
        parse: (async (params: { system: { text: string }[]; messages: { content: MessageContent }[] }) => {
          const text = messageText(params.messages[0]!.content)
          const headline = /Headline: (.*)/.exec(text)![1]!
          const tag = tagIn(headline)
          if (params.system[0]!.text === MATCH_PROMPT) {
            compares.push(headline)
            const block = tag ? [...text.matchAll(/<record id="([^"]+)">([\s\S]*?)<\/record>/g)].find((m) => m[2]!.includes(tag) && m[2]!.includes('Islamic Society of Milwaukee')) : undefined
            const answer: SameIncident = block
              ? // The vigil's headline names no place: the comparison is unsure, as with any headline alone.
                { same_incident_as: block[1]!, confidence: headline.includes('Vigil') ? 'low' : 'high', reason: 'The same attack on the Islamic Society of Milwaukee.', supported_sentences: [1], new_information: false }
              : { same_incident_as: 'none', confidence: 'low', reason: 'Different incidents.', supported_sentences: [], new_information: false }
            return { stop_reason: 'end_turn', parsed_output: answer, model: 'claude-opus-5-5', usage }
          }
          reads.push(headline)
          requests.push({ headline, text })
          // Every known incident: those listed when the pass began, and those found since.
          const at = text.indexOf('<known_incidents')
          const known = tag && at >= 0 ? ([...text.slice(at).matchAll(/^- (\S+): (.*)$/gm)].find((m) => m[2]!.includes(tag) && m[2]!.includes('Islamic Society of Milwaukee'))?.[1] ?? '') : ''
          const out = !tag
            ? reading({ relevance: 'not_relevant', reason: 'Not this test’s article.', incident_types: [], bias_indicators: [], city: null, state_code: null })
            : headline.includes('Gunman kills')
              ? // From its headline alone: the place and what happened, no date.
                reading({ incident_date: null, deaths: null, legal_status: null, legal_status_date: null, summary: 'A gunman killed two people at the Islamic Society of Milwaukee.', public_summary: [], known_incident: known })
              : headline.includes('Congressional Black Caucus')
                ? reading({
                    relevance: 'case_update',
                    incident_date: null,
                    summary: 'The Congressional Black Caucus honored the two men killed protecting worshippers at the Islamic Society of Milwaukee.',
                    statements: [{ speaker: 'Congressional Black Caucus', speaker_role: '', organization: 'Congressional Black Caucus', statement_type: 'official', date: '2026-12-21', quote: '', paraphrase: 'The caucus honored the two men as heroes.' }],
                    // The FBI, named only on its step: reviewing whether it was a hate crime.
                    official_finding: 'under_review',
                    agencies_involved: [],
                    legal_steps: [{ event_type: 'finding_under_review', date: '2026-12-20', description: 'The FBI said it is reviewing whether the attack was a hate crime.', agency: 'FBI' }],
                    known_incident: known,
                  })
                : headline.includes('Vigil')
                  ? // Names no place: before, "No record could be built: the article does not say where in the United States it happened".
                    reading({ incident_date: null, city: null, state_code: null, deaths: null, severity: 1, summary: 'A vigil honored men killed protecting worshippers.', public_summary: [], known_incident: known })
                  : reading()
          return { stop_reason: 'end_turn', parsed_output: out, model: 'claude-opus-5-5', usage }
        }) as unknown as ScanClient['beta']['messages']['parse'],
      },
    },
  }
}

const mine = (tag: string) => or(like(newsCandidates.headline, `%${tag}%`), like(newsCandidates.url, `%${tag}%`))

let editor: SessionUser

beforeAll(async () => {
  editor = await makeUser('editor', `Groups editor ${run}`)
})

// This file's leads, closed by an editor once it is done, so no other file's pass regroups them.
afterAll(async () => {
  const db = adminDb()
  // Its articles left unread too: their lookups, dated from this file's clock, would be due for every later pass.
  await db.update(newsCandidates).set({ status: 'skipped' }).where(and(or(mine(SCAN), mine(REGROUP)), inArray(newsCandidates.status, ['unread', 'pending', 'working'])))
  const rows = await db.select({ leadId: newsCandidates.leadId }).from(newsCandidates).where(or(mine(SCAN), mine(REGROUP)))
  const ids = [...new Set(rows.map((r) => r.leadId).filter((id): id is string => !!id))]
  if (ids.length) await db.update(leads).set({ status: 'out_of_scope', triagedBy: editor.id, triagedAt: new Date(), triageReason: 'A test lead, closed.' }).where(inArray(leads.id, ids))
})

describe('the reports of one incident', () => {
  it('join one lead when read in full: through the known incident their reading names; the headlines alone join nothing, and wait', async () => {
    lookups = []
    const client = model()
    const res = await runNewsScan({ client })
    const found = await adminDb().select().from(newsCandidates).where(mine(SCAN))
    expect(found).toHaveLength(4)
    const at = (url: string) => found.find((c) => c.url === url)!
    const lead = at(URLS.wisn).leadId!
    // One lead, made by the report read first; AFRO's, read in full at its own address, joined it.
    expect([at(URLS.wisn), at(URLS.afro)].every((c) => c.status === 'lead' && c.leadId === lead)).toBe(true)
    expect(res).toMatchObject({ grouped: 1, resolved: 1, held: 2, leads: 1 })
    const [row] = await adminDb().select().from(leads).where(eq(leads.id, lead))
    expect(row).toMatchObject({ status: 'new', url: URLS.wisn, triagedBy: null })

    // AFRO's Google News item was read at AFRO's own address, found by its headline in AFRO's news sitemap.
    const afro = at(URLS.afro)
    expect(afro.assessment?.article).toMatchObject({ from_page: true, found_via: URLS.google('afro') })
    expect(afro.lookup).toMatchObject({ tries: 1, how: 'sitemap', searches: 0 })
    expect(afro.outletSite).toBe('afro.com')
    // Its headline is the publisher's, without the outlet Google News adds.
    expect(afro.headline).toBe(HEADLINES.afro)
    expect(afro.assessment?.match).toMatchObject({ lead_id: lead, outcome: 'grouped', against: at(URLS.wisn).id })
    expect(lookups).toEqual(expect.arrayContaining(['https://afro.com/robots.txt', 'https://afro.com/news-sitemap.xml', 'https://www.jsonline.example/robots.txt', 'https://courier.example/robots.txt']))
    // The paper and the courier: neither's own article was found, so each was read from its headline only, and joined nothing (DECISIONS.md, item 106).
    for (const name of ['journal', 'vigil']) {
      const c = at(URLS.google(name))
      expect(c).toMatchObject({ status: 'unread', leadId: null, attempts: 0 })
      expect(c.assessment?.article?.from_page).toBe(false)
      expect(c.note).toMatch(/^Not read in full \(.*has no sitemap.*\); looked up again tomorrow\. Nothing is decided from its headline\.$/)
      expect(c.lookup).toMatchObject({ tries: 1, how: null, next: expect.any(String) })
    }
    // The courier's reading still named the incident it may report, given it among those found since (item 104): kept for when its article is found.
    const vigil = at(URLS.google('vigil'))
    expect(vigil.assessment).toMatchObject({ state_code: null, known_incident: groupKey(lead) })
    const asked = client.requests.find((r) => r.headline.includes(HEADLINES.vigil))!.text
    expect(asked).toMatch(new RegExp(`<known_incidents_since>[^<]*- ${groupKey(lead)}: [^\\n]*Islamic Society of Milwaukee[\\s\\S]*</known_incidents_since>`))
    expect(asked.indexOf('</known_incidents_since>')).toBeLessThan(asked.indexOf('<article'))
    // The model was told it had only the headline.
    expect(asked).toContain('(Only the headline is available.)')

    // A second pass the same day looks up and reads none of them again.
    const second = model()
    expect(await runNewsScan({ client: second, collect: false })).toMatchObject({ read: 0, lookups: 0 })
    expect(second.reads.filter((h) => h.includes(SCAN))).toEqual([])

    // The inbox lists the lead once, with its two reports.
    const listed = (await listLeads('new')).filter((l) => l.id === lead)
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ reports: 2, headline: HEADLINES.wisn, scan: expect.objectContaining({ state_code: 'WI' }) })

    // The record put to the vote cites both, V2 from the two outlets read in full.
    const view = await leadProposal(editor, row!)
    expect(view?.proposal.kind).toBe('record')
    const built = view!.proposal.kind === 'record' ? view!.proposal.built : null
    const draft = built!.draft!
    expect(draft.sources.map((s) => s.url).sort()).toEqual([URLS.wisn, URLS.afro].sort())
    expect(draft.sources[0]!.url).toBe(URLS.wisn)
    expect(draft.verificationLevel).toBe('V2')
    expect(draft.editorNotes).not.toMatch(/was not read in full/)
    expect(view!.reports.map((r) => [r.article.url, r.readInFull, r.foundVia])).toEqual(expect.arrayContaining([[URLS.afro, true, URLS.google('afro')]]))
    // AFRO's report adds the caucus's statement, citing it.
    const afroSource = draft.sources.find((s) => s.url === URLS.afro)!
    expect(draft.statements).toEqual([expect.objectContaining({ speaker: 'Congressional Black Caucus', sourceId: afroSource.id })])
    // And the FBI's review, a dated official finding with its agency, citing AFRO; the station's investigation, citing the station.
    expect(draft.agenciesInvolved).toEqual(['Milwaukee Police Department', 'FBI'])
    expect(draft.legalEvents.map((e) => [e.eventType, e.date, e.agency, e.sourceId])).toEqual(
      expect.arrayContaining([
        ['under_investigation', '2026-12-19', 'Milwaukee Police Department', draft.sources[0]!.id],
        ['finding_under_review', '2026-12-20', 'FBI', afroSource.id],
      ]),
    )
    // The summary's first sentence cites every report that also reports it.
    expect(draft.summary).toMatch(/^Two men were shot and killed at the Islamic Society of Milwaukee while protecting worshippers, police said\.(\[[1-2]\]){2} Police said they are investigating the attack\.\[1\]$/)
  })
})

describe('regrouping at the start of a pass', () => {
  /** A lead the scan made before this build, with its reading of one article. */
  async function earlierLead(opts: { name: string; reading: StoredAssessment; status?: 'new' | 'out_of_scope'; triagedBy?: string; reason?: string; candidate?: 'lead' | 'closed'; outlet?: string }) {
    const db = adminDb()
    const headline = `${opts.name} ${REGROUP} - ${opts.outlet ?? 'Fictional Wire'}`
    const url = `https://news.google.com/rss/articles/${REGROUP}-${opts.name.replace(/\W+/g, '-').toLowerCase()}`
    const [lead] = await db
      .insert(leads)
      .values({
        source: 'news_monitor',
        headline,
        url,
        outlet: opts.outlet ?? 'Fictional Wire',
        status: opts.status ?? 'new',
        triagedBy: opts.triagedBy ?? null,
        triagedAt: opts.triagedBy ? new Date() : null,
        triageReason: opts.reason ?? null,
      })
      .returning()
    const [candidate] = await db
      .insert(newsCandidates)
      .values({
        url,
        headline,
        outlet: opts.outlet ?? 'Fictional Wire',
        publishedAt: new Date('2026-12-21T14:00:00Z'),
        feed: 'google-1',
        leadSource: 'news_monitor',
        status: opts.candidate ?? 'lead',
        assessment: opts.reading,
        model: 'claude-opus-5-5',
        leadId: lead!.id,
        assessedAt: new Date(),
      })
      .returning()
    return { lead: lead!, candidate: candidate! }
  }

  /** A reading as stored before readings named a known incident. */
  const stored = (over: Partial<NewsAssessment>, article: StoredAssessment['article'] = null): StoredAssessment => {
    const { known_incident: _k, ...old } = NewsAssessmentSchema.parse(reading(over))
    return { ...old, possible_duplicates: [], ...(article ? { article } : {}) }
  }

  it('joins the earlier leads that report an open incident to it, once, and leaves an editor’s alone', async () => {
    // The incident, as a local station reported it: an open lead.
    const group = await earlierLead({
      name: 'Two men killed in shooting at Islamic Society of Milwaukee',
      outlet: 'WISN',
      reading: stored(
        { public_title: `Two men killed in shooting at the Islamic Society of Milwaukee (${REGROUP})` },
        { outlet: 'WISN', title: 'Two men killed in shooting at Islamic Society of Milwaukee', published_date: '2026-12-19', author: null, wire: null, from_page: true },
      ),
    })
    // The caucus's honor, read from its Google News headline: "No record could be built: the article does not say where in the United States it happened."
    const honors = await earlierLead({
      name: 'Congressional Black Caucus honors two Black men killed while protecting muslim worshippers',
      outlet: 'AFRO News',
      reading: stored({ incident_date: null, city: null, state_code: null, deaths: null, severity: 1, public_title: '', public_summary: [], summary: 'The caucus honored two Black men killed while protecting Muslim worshippers.' }),
    })
    // A funeral's headline, closed by the scan for want of a place in the United States.
    const funeral = await earlierLead({
      name: 'Funeral held for men killed protecting worshippers',
      status: 'out_of_scope',
      triagedBy: NEWS_SCAN_ACTOR_ID,
      reason: `${AUTO_CLOSED_REASON_PREFIX}It happened outside the United States.`,
      candidate: 'closed',
      reading: stored({ outside_us: true, incident_date: null, city: null, state_code: null, deaths: null, severity: 1, public_title: '', public_summary: [], summary: 'A funeral was held for men killed protecting worshippers.' }),
    })
    // The same kind of headline, triaged by an editor: never regrouped.
    const triaged = await earlierLead({
      name: 'Mourners remember men killed protecting worshippers',
      status: 'out_of_scope',
      triagedBy: editor.id,
      reason: 'Not an incident.',
      candidate: 'closed',
      reading: stored({ incident_date: null, city: null, state_code: null, public_title: '', public_summary: [], summary: 'Mourners remembered the men.' }),
    })

    const res = await runNewsScan({ collect: false })
    expect(res.regrouped).toBe(2)
    const after = async (id: string) => (await adminDb().select().from(leads).where(eq(leads.id, id)))[0]!
    const reports = await adminDb().select().from(newsCandidates).where(and(mine(REGROUP), eq(newsCandidates.leadId, group.lead.id)))
    expect(reports.map((c) => c.id).sort()).toEqual([group.candidate.id, honors.candidate.id, funeral.candidate.id].sort())
    // The closed lead's article is a report of the open incident now.
    expect(reports.every((c) => c.status === 'lead')).toBe(true)
    for (const id of [honors.lead.id, funeral.lead.id]) {
      expect(await after(id)).toMatchObject({ status: 'duplicate', triagedBy: NEWS_SCAN_ACTOR_ID, triageReason: expect.stringContaining(`Another report of the incident of lead ${group.lead.id}`) })
    }
    expect(await after(group.lead.id)).toMatchObject({ status: 'new', triagedBy: null })
    expect(await after(triaged.lead.id)).toMatchObject({ status: 'out_of_scope', triagedBy: editor.id })
    expect((await adminDb().select().from(newsCandidates).where(eq(newsCandidates.id, triaged.candidate.id)))[0]).toMatchObject({ leadId: triaged.lead.id, status: 'closed' })

    // Looked at once: a second regrouping compares none of them again (other files' leads may still be due).
    const client = model()
    const again = await regroupLeads({ client, model: 'claude-opus-5-5', limits: { timeoutMs: 45_000, maxRetries: 1 }, now: () => NOW, until: NOW.getTime() + 60_000, maxCompare: 50, maxExamine: 400 })
    expect(again).toMatchObject({ grouped: 0, matched: 0 })
    expect(client.compares.filter((h) => h.includes(REGROUP))).toEqual([])
  })

  it('keeps a lead with any relevant report open when the scan closes the leads it read as not relevant', async () => {
    const both = await earlierLead({ name: 'Shooting at Islamic Society of Milwaukee', outlet: 'WISN', reading: stored({ public_title: `Shooting at a Milwaukee mosque (${REGROUP}b)` }) })
    await adminDb()
      .insert(newsCandidates)
      .values({
        url: `https://news.google.com/rss/articles/${REGROUP}-notrelevant`,
        headline: `Milwaukee council meets ${REGROUP}`,
        feed: 'google-1',
        leadSource: 'news_monitor',
        status: 'lead',
        assessment: stored({ relevance: 'not_relevant', reason: 'A council meeting.', incident_types: [], bias_indicators: [] }),
        model: 'claude-opus-5-5',
        leadId: both.lead.id,
        assessedAt: new Date(),
      })
    await runNewsScan({ collect: false, regroup: false })
    expect((await adminDb().select().from(leads).where(eq(leads.id, both.lead.id)))[0]).toMatchObject({ status: 'new', triagedBy: null })
  })
})
