/**
 * Counting a V2 research record's independent news outlets on its pages read
 * again (DECISIONS.md, item 108): a news agency's story counts as the
 * agency's, two pages that carry the same story or the same reporter's count
 * once, and a page that could not be read again, or whose byline is in
 * capitals as an agency's is on the stories other outlets carry, is not counted.
 */
import { describe, expect, it } from 'vitest'
import type { IncidentDraftInput } from '@/lib/validation'
import { bylinePeople, citedUrl, outletsOnPages, sameStory, undatedNote, undatedSteps, type PageRead } from '@/server/jobs/research/publish'

const VOCABULARY = 'the mosque fire police said night investigators city members community damage door window imam worshipers morning arson hate crime report officers neighbors building leaders federal agents county sheriff smoke'.split(' ')
/** A story of its own for each seed: no two seeds share an eight-word run. */
function story(seed: number, n = 160): string {
  const w: string[] = []
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) >>> 0
    w.push(VOCABULARY[seed % VOCABULARY.length]!)
  }
  return w.join(' ')
}

type Src = { url: string; outlet: string; author?: string | null; claimAttribution?: string | null; sourceType?: string }
const draftOf = (sources: Src[]) => ({ sources: sources.map((s) => ({ sourceType: 'news', author: null, claimAttribution: null, ...s })) }) as unknown as IncidentDraftInput
const page = (text: string, over: Partial<PageRead> = {}): PageRead => ({ text, author: null, wire: null, unread: false, ...over })

describe('a V2 record’s pages read again', () => {
  it('counts two outlets with stories of their own, and a wire story as the agency’s', () => {
    const d = draftOf([
      { url: 'https://one.example/a', outlet: 'One' },
      { url: 'https://two.example/b', outlet: 'Two' },
    ])
    expect(outletsOnPages(d, new Map([[d.sources[0]!.url, page(story(1))], [d.sources[1]!.url, page(story(2))]]))).toMatchObject({ outlets: 2, why: [] })
    // One page carries an AP story, the other's own: still two (the agency's and the outlet's).
    const ap = outletsOnPages(d, new Map([[d.sources[0]!.url, page(story(1), { wire: 'Associated Press' })], [d.sources[1]!.url, page(story(2))]]))
    expect(ap.outlets).toBe(2)
    expect([...ap.wires]).toEqual([['https://one.example/a', 'Associated Press']])
    expect(ap.why).toEqual(['source [1] (One) carries the Associated Press’s story'])
  })

  it('counts once two pages that carry one agency’s story, the same story, or the same reporter’s', () => {
    const three = draftOf([
      { url: 'https://one.example/a', outlet: 'One', claimAttribution: 'Associated Press' },
      { url: 'https://two.example/b', outlet: 'Two' },
      { url: 'https://three.example/c', outlet: 'Three' },
    ])
    const urls = three.sources.map((s) => s.url)
    // [2]'s page carries AP's story too, and [3] the same story as [2]: one outlet.
    const copy = `Updated. ${story(2)}`
    const out = outletsOnPages(three, new Map([[urls[0]!, page(story(1))], [urls[1]!, page(story(2), { wire: 'Associated Press' })], [urls[2]!, page(copy)]]))
    expect(out.outlets).toBe(1)
    expect(out.why).toEqual(['source [2] (Two) carries the Associated Press’s story', 'sources [2] and [3] carry the same story'])
    // The same reporter on two sites, whatever else the byline names.
    const reporter = outletsOnPages(three, new Map([[urls[0]!, page(story(1))], [urls[1]!, page(story(2), { author: 'By Jane Q. Doe' })], [urls[2]!, page(story(3), { author: 'Sam Roe and Jane Q. Doe' })]]))
    expect(reporter.outlets).toBe(2)
    expect(reporter.why).toEqual(['sources [2] and [3] carry the same reporter’s story (Jane Q. Doe)'])
  })

  it('does not count a page it could not read again, or one bylined in capitals, but counts the rest', () => {
    const d = draftOf([
      { url: 'https://one.example/a', outlet: 'One' },
      { url: 'https://two.example/b', outlet: 'Two' },
      { url: 'https://three.example/c', outlet: 'Three' },
    ])
    const urls = d.sources.map((s) => s.url)
    const unread = outletsOnPages(d, new Map([[urls[0]!, page('', { unread: true })], [urls[1]!, page(story(2))], [urls[2]!, page(story(3))]]))
    expect(unread).toMatchObject({ outlets: 2, why: ['the page of source [1] (One) could not be read again, so it is not counted'] })
    const capitals = outletsOnPages(d, new Map([[urls[0]!, page(story(1), { author: 'TRAVIS LOLLER' })], [urls[1]!, page(story(2), { author: 'NBC NEWS' })], [urls[2]!, page(story(3))]]))
    expect(capitals.outlets).toBe(1)
    expect(capitals.why).toEqual([
      'the byline of source [1] (TRAVIS LOLLER) is in capitals, as a news agency’s is on the stories other outlets carry, so it is not counted',
      'the byline of source [2] (NBC NEWS) is in capitals, as a news agency’s is on the stories other outlets carry, so it is not counted',
    ])
    // Sources of other kinds are not news outlets, and are not read again.
    const release = draftOf([{ url: 'https://www.justice.gov/x', outlet: 'DOJ', sourceType: 'prosecutor' }, { url: 'https://one.example/a', outlet: 'One' }])
    expect(outletsOnPages(release, new Map([['https://one.example/a', page(story(1))]]))).toMatchObject({ outlets: 1, why: [] })
  })

  it('tells the same story from two that quote the same statement', () => {
    const quote = 'investigators said the fire at the mosque was set deliberately and they are treating it as a hate crime'
    expect(sameStory(`${story(1)} ${quote}`, `${story(2)} ${quote}`)).toBe(false)
    expect(sameStory(story(1), `Breaking. ${story(1, 140)} Copyright 2026.`)).toBe(true)
    // Too short to tell.
    expect(sameStory(story(1, 20), story(1, 20))).toBe(false)
  })

  it('reads the people a byline names, and none in an outlet’s own', () => {
    expect(bylinePeople('Ray Villeda and John Chandler')).toEqual(['Ray Villeda', 'John Chandler'])
    expect(bylinePeople('By Kevin Murphy')).toEqual(['Kevin Murphy'])
    expect(bylinePeople('https://www.kcur.org/people/nadya-faulx')).toEqual(['nadya faulx'])
    for (const outlet of ['NBC News', 'KESQ News Team', 'FOX 32 Digital Staff', '1010 WINS Newsroom', 'City News Service', 'Associated Press', 'Bay City News', null, '']) expect(bylinePeople(outlet), String(outlet)).toEqual([])
  })
})

describe('a source’s address as a record cites it', () => {
  const names = ['Alicia Choucair', 'Dana Nessel']
  it('leaves out the passage research adds when it names someone, and keeps the page’s own address', () => {
    expect(citedUrl('https://wwjnewsradio.example/article/2-charged#:~:text=Alicia%20Choucair%20of%20Roseville%20was%20arraigned', names)).toBe(
      'https://wwjnewsradio.example/article/2-charged',
    )
    expect(citedUrl('https://news.example/vigil#:~:text=Imam%20Said%20Shaker%20spoke%20at%20the%20vigil', names)).toBe('https://news.example/vigil')
    // A passage that names no one stays, as does an address without one.
    expect(citedUrl('https://wwjnewsradio.example/article/2-charged#:~:text=The%20woman%20called%20the%20dispatch', names)).toBe(
      'https://wwjnewsradio.example/article/2-charged#:~:text=The%20woman%20called%20the%20dispatch',
    )
    expect(citedUrl('https://news.example/choucair-charged', names)).toBe('https://news.example/choucair-charged')
  })
})

describe('a legal step no source dates, on a record research publishes (item 124)', () => {
  const step = (id: string, description: string) => ({ id, eventType: 'charged', date: '2026-03-05', description })
  const undated = { id: 'b', kind: 'step' as const, eventType: 'charged' as const, label: 'charged', how: 'article' as const, date: '2026-03-05', by: '2026-03-05' }

  it('says so in its description, and leaves the dated steps as they are', () => {
    const out = undatedSteps([step('a', 'Charged with arson.'), step('b', 'Charged with a hate crime')], [undated])
    expect(out[0]!.description).toBe('Charged with arson.')
    expect(out[1]!.description).toBe('Charged with a hate crime. ' + undatedNote(undated))
    expect(undatedNote(undated)).toMatch(/^No source says when; dated the day the source reporting it was published/)
  })

  it('says it once, however often it is built', () => {
    const once = undatedSteps([step('b', '')], [undated])
    expect(undatedSteps(once, [undated])).toEqual(once)
    expect(once[0]!.description).toBe(undatedNote(undated))
  })

  it('says how a step dated the day of the incident was dated', () => {
    expect(undatedNote({ how: 'incident' })).toBe('No source says when; dated the day of the incident.')
  })
})
