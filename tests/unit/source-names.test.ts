import { describe, expect, it } from 'vitest'
import { isLink, outletName, sourceInput } from '@/lib/validation'

const source = {
  id: '0b0c3c2e-8f1a-4d7e-9a51-2a1f0e6b9c11',
  url: 'https://www.wrdw.com/2026/12/01/story/',
  outlet: 'WRDW',
  title: 'A title',
  author: 'Willie Daniely',
  publishedDate: '2026-12-01',
  accessedDate: '2026-12-24',
  sourceType: 'news',
  claimAttribution: null,
}

describe('a source’s outlet and byline are names, not links', () => {
  it('tells a link from a name', () => {
    for (const v of ['https://www.wrdw.com', 'http://wrdw.com/news', 'www.facebook.com/KRGVNews2', ' https://www.kjzz.org/people/matthew-casey ']) {
      expect(isLink(v), v).toBe(true)
    }
    for (const v of ['WRDW', 'wrdw.com', 'cair.com', 'Matthew Casey', 'By Jane Doe, https://example.com']) expect(isLink(v), v).toBe(false)
  })

  it('names an outlet given as its address by its site', () => {
    expect(outletName('https://www.azfamily.com')).toBe('azfamily.com')
    expect(outletName('www.wbng.com/news')).toBe('wbng.com')
    expect(outletName('KJZZ')).toBe('KJZZ')
  })

  it('saves the site’s name for an address, and no byline for a link, and saving again changes nothing', () => {
    const saved = sourceInput.parse({ ...source, outlet: 'https://www.wrdw.com', author: 'https://www.facebook.com/KRGVNews2' })
    expect(saved).toMatchObject({ outlet: 'wrdw.com', author: null })
    expect(sourceInput.parse(saved)).toEqual(saved)
    expect(sourceInput.parse(source)).toMatchObject({ outlet: 'WRDW', author: 'Willie Daniely' })
  })
})
