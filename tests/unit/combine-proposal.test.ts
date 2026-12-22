import { describe, expect, it } from 'vitest'
import type { PublicSource } from '@/db/schema'
import { incidentDraftInput, type IncidentDraftInput } from '@/lib/validation'
import {
  LEGAL_RANK,
  checkCombinedText,
  comparisonRows,
  defaultKeep,
  fallbackSummary,
  knownTexts,
  mergeRecords,
  missingSources,
  namedPeople,
  renderSentences,
  renumberMarkers,
  sourceKey,
  unknownCapitals,
  withText,
  type CombineSide,
} from '@/server/admin/combine-proposal'
import { emptyDraftForTest } from './fixtures'

let n = 0
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

/** Stand-ins for the two Coachella records: one from an advocacy group's roundup, one from a local news headline. */
function coachella(): { keep: CombineSide; retire: CombineSide } {
  const cair = id()
  const patch = id()
  const keep: IncidentDraftInput = {
    ...emptyDraftForTest(),
    id: 'US-2026-0002',
    title: 'Threat at a mosque or Islamic center in Coachella, California',
    summary:
      'A threat was made against a mosque or Islamic center in Coachella, California, according to a roundup of incidents by an advocacy group.[1] A juvenile was taken into custody in connection with the threat, the roundup said.[1]',
    dateStart: '2026-12-22',
    stateFips: '06',
    city: 'Coachella',
    lat: 33.6803,
    lng: -116.1739,
    incidentTypes: ['THRT'],
    targetType: 'mosque_islamic_center',
    severity: 3,
    biasIndicators: ['target_selection'],
    verificationLevel: 'V1',
    legalStatus: 'arrested',
    editorNotes: 'Published from the leads inbox.',
    sources: [
      {
        id: cair,
        url: 'https://www.cair.com/press/roundup-december/',
        outlet: 'CAIR',
        title: 'Roundup of incidents',
        author: null,
        publishedDate: '2026-12-22',
        accessedDate: '2026-12-22',
        sourceType: 'advocacy_org',
        claimAttribution: null,
      },
    ],
    legalEvents: [{ id: id(), date: '2026-12-22', eventType: 'arrested', description: 'A juvenile was taken into custody.', sourceId: cair, caseId: null, agency: null }],
  }
  const retire: IncidentDraftInput = {
    ...emptyDraftForTest(),
    id: 'US-2026-0003',
    title: 'Juvenile taken into custody after threat against mosque in Coachella Valley, California',
    summary:
      'A juvenile was taken into custody after allegedly threatening a mosque in the Coachella Valley, Patch reported.[1] The sheriff’s office said the threat was investigated as a possible hate crime.[1]',
    dateStart: '2026-12-21',
    stateFips: '06',
    city: null,
    locationPrecision: 'state',
    incidentTypes: ['THRT'],
    targetType: 'mosque_islamic_center',
    severity: 3,
    biasIndicators: ['target_selection'],
    verificationLevel: 'V1',
    legalStatus: 'arrested',
    agenciesInvolved: ['Riverside County Sheriff’s Office'],
    editorNotes: 'From a news lead.',
    sources: [
      {
        id: patch,
        url: 'https://patch.com/california/palmdesert/juvenile-custody-threat-mosque',
        outlet: 'Patch',
        title: 'Juvenile Taken Into Custody After Threat Against Mosque',
        author: null,
        publishedDate: '2026-12-21',
        accessedDate: '2026-12-22',
        sourceType: 'news',
        claimAttribution: null,
      },
    ],
    legalEvents: [
      {
        id: id(),
        date: '2026-12-21',
        eventType: 'arrested',
        description: 'A juvenile was taken into custody.',
        sourceId: patch,
        caseId: null,
        agency: 'Riverside County Sheriff’s Office',
      },
    ],
  }
  const live = (d: IncidentDraftInput): PublicSource[] =>
    d.sources.map((s, i) => ({
      n: i + 1,
      outlet: s.outlet,
      title: s.title,
      author: s.author,
      url: s.url,
      archived_url: null,
      published_date: s.publishedDate,
      accessed_date: s.accessedDate,
      source_type: s.sourceType,
      claim_attribution: s.claimAttribution,
    }))
  return { keep: { id: keep.id!, draft: keep, liveSources: live(keep) }, retire: { id: retire.id!, draft: retire, liveSources: live(retire) } }
}

const TODAY = '2026-12-22'

describe('sourceKey', () => {
  it('treats http and https, www., a fragment and a trailing slash as one address', () => {
    const k = sourceKey('https://www.Example.com/a/b/?x=1#frag')
    expect(k).toBe('example.com/a/b?x=1')
    expect(sourceKey('http://example.com/a/b?x=1')).toBe(k)
    expect(sourceKey('https://m.example.com')).toBe('example.com')
    expect(sourceKey('https://amp.example.com/a')).toBe('example.com/a')
    expect(sourceKey('  https://example.com/a///  ')).toBe('example.com/a')
  })
  it('keeps the query and the path as they are', () => {
    expect(sourceKey('https://example.com/A?b=2&a=1')).toBe('example.com/A?b=2&a=1')
    expect(sourceKey('https://example.com/a?b=2')).not.toBe(sourceKey('https://example.com/a?b=3'))
  })
  it('leaves something that is not an address as it is', () => {
    expect(sourceKey('not a url')).toBe('not a url')
  })
  it('finds the sources one list does not cite', () => {
    expect(missingSources([{ url: 'https://a.com/x/' }], [{ url: 'http://www.a.com/x' }, { url: 'https://b.com/y' }])).toEqual(['https://b.com/y'])
  })
})

describe('defaultKeep', () => {
  it('keeps the record published first, then the lower number', () => {
    const a = { id: 'US-2026-0003', firstPublishedAt: '2026-12-20T10:00:00Z' }
    const b = { id: 'US-2026-0002', firstPublishedAt: '2026-12-21T10:00:00Z' }
    expect(defaultKeep(a, b)[0].id).toBe('US-2026-0003')
    const c = { id: 'US-2026-0002', firstPublishedAt: '2026-12-20T10:00:00Z' }
    expect(defaultKeep(a, c)[0].id).toBe('US-2026-0002')
    expect(defaultKeep({ id: 'US-2026-0010', firstPublishedAt: null }, { id: 'US-2026-0009', firstPublishedAt: null })[0].id).toBe('US-2026-0009')
  })
})

describe('mergeRecords', () => {
  it('combines the Coachella records: every source, the earlier date, the more precise place', () => {
    const { keep, retire } = coachella()
    const m = mergeRecords(keep, retire, { today: TODAY })
    expect(m.problems).toEqual([])
    const d = m.draft
    expect(d.id).toBe('US-2026-0002')
    // The kept record's source keeps number 1; the other's is added as 2.
    expect(d.sources.map((s) => s.outlet)).toEqual(['CAIR', 'Patch'])
    expect(d.sources[0]!.id).toBe(keep.draft.sources[0]!.id)
    expect(m.renumber.get(1)).toBe(2)
    expect(m.added).toHaveLength(1)
    // The earlier date (December 21), and the city, which only the kept record gives.
    expect(d.dateStart).toBe('2026-12-21')
    expect(d.city).toBe('Coachella')
    expect(d.locationPrecision).toBe('city')
    expect(d.lat).toBe(33.6803)
    expect(d.agenciesInvolved).toEqual(['Riverside County Sheriff’s Office'])
    // One arrest, reported by both within a day: listed once, dated by the earlier report.
    expect(d.legalEvents).toHaveLength(1)
    expect(d.legalEvents[0]!.date).toBe('2026-12-21')
    expect(d.legalEvents[0]!.sourceId).toBe(d.sources[1]!.id)
    expect(d.legalStatus).toBe('arrested')
    // One news outlet and one advocacy group: still V1.
    expect(d.verificationLevel).toBe('V1')
    expect(d.editorNotes).toContain('Published from the leads inbox.')
    expect(d.editorNotes).toContain('From US-2026-0003:\nFrom a news lead.')
    expect(d.editorNotes).toContain('Combined from US-2026-0003 on 2026-12-22')
    expect(incidentDraftInput.safeParse(withText(m, { title: d.title, summary: d.summary })).success).toBe(true)
  })

  it('does not add a source the kept record already cites at another spelling of its address', () => {
    const { keep, retire } = coachella()
    retire.draft.sources.push({ ...keep.draft.sources[0]!, id: id(), url: 'http://cair.com/press/roundup-december#top' })
    const m = mergeRecords(keep, retire, { today: TODAY })
    expect(m.draft.sources).toHaveLength(2)
    expect(m.renumber.get(2)).toBe(1)
    expect(m.notes.join(' ')).toMatch(/already cited/)
  })

  it('keeps a source only the retired record’s live version cites', () => {
    const { keep, retire } = coachella()
    const gone: PublicSource = { ...retire.liveSources[0]!, n: 2, url: 'https://example.org/removed-since', outlet: 'Gone', archived_url: 'https://web.archive.org/x' }
    retire.liveSources = [...retire.liveSources, gone]
    const m = mergeRecords(keep, retire, { today: TODAY })
    expect(m.draft.sources.map((s) => s.url)).toContain('https://example.org/removed-since')
    expect(m.added.find((a) => a.url === 'https://example.org/removed-since')?.fromId).toBeNull()
    expect(missingSources(m.draft.sources, retire.liveSources)).toEqual([])
  })

  it('takes the furthest legal status, the higher severity and every type, target and step', () => {
    const { keep, retire } = coachella()
    retire.draft.legalStatus = 'charged'
    retire.draft.severity = 4
    retire.draft.incidentTypes = ['THRT', 'HARS']
    retire.draft.legalEvents.push({ id: id(), date: '2026-12-23', eventType: 'charged', description: 'Charged.', sourceId: retire.draft.sources[0]!.id, caseId: null, agency: null })
    retire.draft.perpetratorType = 'individual'
    retire.draft.perpetratorCount = 1
    const m = mergeRecords(keep, retire, { today: TODAY })
    expect(m.draft.legalStatus).toBe('charged')
    expect(m.draft.severity).toBe(4)
    expect(m.draft.incidentTypes).toEqual(['THRT', 'HARS'])
    expect(m.draft.legalEvents.map((e) => e.eventType)).toEqual(['arrested', 'charged'])
    expect(m.draft.perpetratorType).toBe('individual')
    expect(m.draft.perpetratorCount).toBe(1)
    expect(LEGAL_RANK.sentenced).toBeGreaterThan(LEGAL_RANK.convicted)
  })

  it('makes it V2 when two independent news outlets now report it', () => {
    const { keep, retire } = coachella()
    keep.draft.sources[0] = { ...keep.draft.sources[0]!, url: 'https://www.desertsun.com/story/news/2026/12/22/mosque-threat/', outlet: 'The Desert Sun', sourceType: 'news' }
    keep.liveSources = keep.liveSources.map((s) => ({ ...s, url: keep.draft.sources[0]!.url }))
    const m = mergeRecords(keep, retire, { today: TODAY })
    expect(m.draft.verificationLevel).toBe('V2')
    expect(m.notes.join(' ')).toMatch(/2 independent news outlets/)
  })

  it('leaves names out unless the combined status is charged or later', () => {
    const { keep, retire } = coachella()
    retire.draft.legalStatus = 'charged'
    retire.draft.perpetratorNames = ['Jane Roe']
    expect(mergeRecords(keep, retire, { today: TODAY }).draft.perpetratorNames).toEqual(['Jane Roe'])
    retire.draft.legalStatus = 'arrested'
    const m = mergeRecords(keep, { ...retire, draft: { ...retire.draft, perpetratorNames: [] } }, { today: TODAY })
    expect(m.draft.perpetratorNames).toEqual([])
  })

  it('prefers a finer date the coarser one contains over an earlier coarse one', () => {
    const { keep, retire } = coachella()
    retire.draft.dateStart = '2026-12-01'
    retire.draft.datePrecision = 'month'
    const m = mergeRecords(keep, retire, { today: TODAY })
    expect(m.draft.dateStart).toBe('2026-12-22')
    expect(m.draft.datePrecision).toBe('day')
  })

  it('refuses more than fifty sources', () => {
    const { keep, retire } = coachella()
    retire.draft.sources = Array.from({ length: 50 }, (_, i) => ({ ...retire.draft.sources[0]!, id: id(), url: `https://example.org/${i}` }))
    retire.liveSources = []
    const m = mergeRecords(keep, retire, { today: TODAY })
    expect(m.problems.join(' ')).toMatch(/at most 50/)
  })
})

describe('agencies and official findings', () => {
  type Event = IncidentDraftInput['legalEvents'][number]
  const event = (side: CombineSide, over: Partial<Event>): Event => ({
    id: id(),
    date: '2026-12-22',
    eventType: 'arrested',
    description: '',
    sourceId: side.draft.sources[0]!.id,
    caseId: null,
    agency: null,
    ...over,
  })

  it('lists one step both records give once, as the report that names the agency gives it', () => {
    const { keep, retire } = coachella()
    const m = mergeRecords(keep, retire, { today: TODAY })
    expect(m.draft.legalEvents).toEqual([
      expect.objectContaining({ id: keep.draft.legalEvents[0]!.id, date: '2026-12-21', eventType: 'arrested', agency: 'Riverside County Sheriff’s Office', sourceId: m.draft.sources[1]!.id }),
    ])
    expect(m.notes.join(' ')).toMatch(/One legal step both records give is listed once/)
  })

  it('keeps each agency’s finding, and every agency, once', () => {
    const { keep, retire } = coachella()
    keep.draft.legalEvents.push(event(keep, { eventType: 'finding_under_review', date: '2026-12-22', agency: 'Riverside County Sheriff’s Office' }))
    retire.draft.legalEvents.push(
      event(retire, { eventType: 'finding_under_review', date: '2026-12-23', agency: 'riverside county  sheriff’s office' }),
      event(retire, { eventType: 'finding_under_review', date: '2026-12-21', agency: 'FBI' }),
    )
    retire.draft.agenciesInvolved = ['RIVERSIDE COUNTY SHERIFF’S OFFICE', 'FBI']
    const m = mergeRecords(keep, retire, { today: TODAY })
    const findings = m.draft.legalEvents.filter((e) => e.eventType === 'finding_under_review')
    // The sheriff's statement, given by both, once (the earlier report's); the FBI's, another agency's, kept.
    expect(findings.map((e) => [e.date, e.agency])).toEqual([
      ['2026-12-21', 'FBI'],
      ['2026-12-22', 'Riverside County Sheriff’s Office'],
    ])
    expect(findings[1]!.sourceId).toBe(keep.draft.sources[0]!.id)
    expect(m.draft.agenciesInvolved).toEqual(['RIVERSIDE COUNTY SHERIFF’S OFFICE', 'FBI'])
    const rows = Object.fromEntries(comparisonRows(keep.draft, retire.draft, m.draft).map((r) => [r.label, r]))
    expect(rows['Investigating agencies']!.keep).toBe('Riverside County Sheriff’s Office')
    expect(rows['Investigating agencies']!.combined).toBe('RIVERSIDE COUNTY SHERIFF’S OFFICE, FBI')
    expect(rows['Official bias finding']!.combined).toBe('Under review, Dec 22, 2026, Riverside County Sheriff’s Office [1]')
    expect(rows['Legal steps']!.combined).toContain('Official finding: under review, Dec 21, 2026, FBI [2]')
  })

  it('takes the later finding the other record dates, with the bias indicator in step', () => {
    const { keep, retire } = coachella()
    keep.draft.legalEvents.push(event(keep, { eventType: 'finding_under_review', date: '2026-12-22', agency: 'Riverside County Sheriff’s Office' }))
    retire.draft.legalEvents.push(event(retire, { eventType: 'finding_hate_crime', date: '2026-12-29', agency: 'Riverside County District Attorney' }))
    const m = mergeRecords(keep, retire, { today: '2026-12-30' })
    expect(m.problems).toEqual([])
    expect(m.draft.biasIndicators).toEqual(['target_selection', 'official_finding'])
    expect(m.notes).toContain('Bias indicator: adds official finding, as authorities say it was a hate crime.')
    expect(m.notes).toContain('Official bias finding: hate crime, as US-2026-0003 records it (US-2026-0002 says under review).')
    expect(knownTexts(keep.draft, retire.draft)).toContain('Riverside County District Attorney')
  })

  it('leaves a bias indicator the kept record’s editor set against its own finding as it is', () => {
    const { keep, retire } = coachella()
    keep.draft.biasIndicators = ['target_selection', 'official_finding']
    keep.draft.legalEvents.push(event(keep, { eventType: 'finding_under_review', date: '2026-12-22' }))
    retire.draft.legalEvents.push(event(retire, { eventType: 'finding_not_hate_crime', date: '2026-12-23' }))
    expect(mergeRecords(keep, retire, { today: TODAY }).draft.biasIndicators).toEqual(['target_selection', 'official_finding'])
  })

  it('matches each of the kept record’s steps to one of the other’s at most', () => {
    const { keep, retire } = coachella()
    retire.draft.legalEvents = [event(retire, { date: '2026-12-20' }), event(retire, { date: '2026-12-23' })]
    const m = mergeRecords(keep, retire, { today: TODAY })
    expect(m.draft.legalEvents.map((e) => e.date)).toEqual(['2026-12-20', '2026-12-23'])
    expect(m.draft.legalEvents[0]!.id).toBe(keep.draft.legalEvents[0]!.id)
  })
})

describe('the combined text', () => {
  it('renumbers the retired record’s markers', () => {
    expect(renumberMarkers('One.[1] Two.[1][2]', new Map([[1, 3], [2, 4]]))).toBe('One.[3] Two.[3][4]')
  })

  it('puts both records’ sentences together when the model is not used', () => {
    const { keep, retire } = coachella()
    const m = mergeRecords(keep, retire, { today: TODAY })
    const s = fallbackSummary(keep.draft.summary, retire.draft.summary, m.renumber)
    expect(s).toBe(
      'A threat was made against a mosque or Islamic center in Coachella, California, according to a roundup of incidents by an advocacy group.[1] A juvenile was taken into custody in connection with the threat, the roundup said.[1] A juvenile was taken into custody after allegedly threatening a mosque in the Coachella Valley, Patch reported.[2] The sheriff’s office said the threat was investigated as a possible hate crime.[2]',
    )
    const problems = checkCombinedText({ title: keep.draft.title, summary: s }, { sourceCount: 2, status: 'arrested', known: knownTexts(keep.draft, retire.draft), names: [] })
    expect(problems).toEqual([])
  })

  it('keeps at most four sentences, at least one of them the retired record’s', () => {
    const map = new Map([[1, 2]])
    const s = fallbackSummary('A.[1] B.[1] C.[1] D.[1]', 'E.[1] F.[1]', map)
    expect(s).toBe('A.[1] B.[1] C.[1] E.[2]')
    expect(fallbackSummary('A.[1] B.[1]', 'A.[1] B.[1]', map)).toBe('A.[1] B.[1]')
  })

  it('renders the model’s cited sentences', () => {
    expect(renderSentences([{ text: 'A threat was made', sources: [2, 1] }, { text: 'Deputies said it was investigated.[2]', sources: [] }])).toBe(
      'A threat was made.[1][2] Deputies said it was investigated.[2]',
    )
  })

  it('passes a careful rewrite and refuses names, invented facts and a missing “allegedly”', () => {
    const { keep, retire } = coachella()
    const ctx = { sourceCount: 2, status: 'arrested' as const, known: knownTexts(keep.draft, retire.draft), names: namedPeople(keep.draft, retire.draft) }
    const good = {
      title: 'Juvenile taken into custody after threat against a mosque in Coachella, California',
      summary:
        'A juvenile was taken into custody after allegedly threatening a mosque in Coachella, California, Patch reported.[2] An advocacy group’s roundup of incidents also reported the threat.[1] The sheriff’s office said the threat was investigated as a possible hate crime.[2]',
    }
    expect(checkCombinedText(good, ctx)).toEqual([])
    expect(checkCombinedText({ ...good, summary: good.summary.replace('allegedly ', '') }, ctx).join(' ')).toMatch(/allegedly/)
    expect(checkCombinedText({ ...good, summary: `${good.summary} Sheriff Bianco said more.[2]` }, ctx).join(' ')).toMatch(/by title/)
    expect(checkCombinedText({ ...good, summary: good.summary.replace('a mosque in Coachella', 'the Islamic Society of Palm Springs') }, ctx).join(' ')).toMatch(/Society|Palm|Springs/)
    expect(checkCombinedText({ ...good, summary: 'One sentence only.[1]' }, ctx).join(' ')).toMatch(/2–4/)
    expect(checkCombinedText({ ...good, summary: good.summary.replace('[2] An', '[3] An') }, ctx).join(' ')).toMatch(/does not match a source/)
    expect(checkCombinedText({ ...good, title: `${good.title} [1]` }, ctx).join(' ')).toMatch(/marker/)
    expect(checkCombinedText({ ...good, summary: `${good.summary.replace('A juvenile', 'Jane Roe')}` }, { ...ctx, names: ['Jane Roe'] }).join(' ')).toMatch(/names a person/)
  })

  it('finds capitalised words the records do not use', () => {
    expect(unknownCapitals(['Police in Coachella said a Muslim family was threatened in December.'], ['Coachella police'])).toEqual([])
    expect(unknownCapitals(['A man named John Smith was arrested.'], ['A man was arrested.'])).toEqual(['John', 'Smith'])
  })
})

describe('comparisonRows', () => {
  it('shows each field of both records and the combined one, marking what changes', () => {
    const { keep, retire } = coachella()
    const m = mergeRecords(keep, retire, { today: TODAY })
    const rows = comparisonRows(keep.draft, retire.draft, withText(m, { title: keep.draft.title, summary: keep.draft.summary }))
    const by = Object.fromEntries(rows.map((r) => [r.label, r]))
    expect(by.Date!.changed).toBe(true)
    expect(by.Date!.combined).toBe('Dec 21, 2026')
    expect(by.Place!.changed).toBe(false)
    expect(by.Sources!.combined).toContain('[2] Patch')
    expect(by.Title!.changed).toBe(false)
  })
})
