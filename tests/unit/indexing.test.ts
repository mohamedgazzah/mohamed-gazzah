import { afterEach, describe, expect, it } from 'vitest'
import nextConfig from '../../next.config'
import robots from '@/app/robots'

async function siteWideHeaders() {
  const rules = await nextConfig.headers!()
  return rules.find((r) => r.source === '/:path*')!.headers
}

describe('pre-launch mode', () => {
  afterEach(() => {
    delete process.env.SITE_INDEXING
  })

  it('keeps every page out of search engines until launch', async () => {
    delete process.env.SITE_INDEXING
    expect(await siteWideHeaders()).toContainEqual({ key: 'X-Robots-Tag', value: 'noindex, nofollow' })
    expect(robots().sitemap).toBeUndefined()
  })

  it('allows indexing once SITE_INDEXING=on', async () => {
    process.env.SITE_INDEXING = 'on'
    expect((await siteWideHeaders()).some((h) => h.key === 'X-Robots-Tag')).toBe(false)
    expect(robots().sitemap).toMatch(/\/sitemap\.xml$/)
  })
})

describe('records published automatically (owner, December 27, 2026)', () => {
  it('are indexed and listed in the sitemap like every other record', async () => {
    const { readFile } = await import('node:fs/promises')
    const page = await readFile(new URL('../../src/app/(public)/incidents/[record]/page.tsx', import.meta.url), 'utf8')
    const sitemap = await readFile(new URL('../../src/app/sitemap.ts', import.meta.url), 'utf8')
    expect(page).not.toMatch(/autoPublished \? \{ index: false/)
    expect(sitemap).not.toMatch(/filter\(\(r\) => !r\.autoPublished\)/)
  })
})
