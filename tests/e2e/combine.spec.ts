/**
 * Combining two published records of one incident (DECISIONS.md, item 99),
 * from the editor's side and the public's: the pair at the top of the leads
 * inbox, the combine page and its one vote, the retired record's address
 * leading to the kept one, which says so, and "Not the same incident". The
 * demo accounts make two editors, so the combined record is reviewed by the
 * second before it is published; the one-editor path, and the database's
 * rules, are tested in tests/db/combine-records.test.ts.
 */
import { execFileSync } from 'node:child_process'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { e2eEnv } from '../../scripts/lib/e2e-env'
import { signIn } from './helpers'

test.describe.configure({ mode: 'serial' })

type Pair = { keep: string; retire: string }

/** tests/e2e/fixtures/combine.ts, against the e2e database. */
function fixture<T>(...args: string[]): T {
  const out = execFileSync('npx', ['tsx', '--conditions=react-server', 'tests/e2e/fixtures/combine.ts', ...args], { env: e2eEnv(), encoding: 'utf8' })
  return JSON.parse(out.trim().split('\n').at(-1)!) as T
}

let pairs: { combine: Pair; dismiss: Pair }

/** As tests/e2e/a11y.spec.ts checks the public pages. */
async function seriousAxeViolations(page: Page) {
  // @axe-core/playwright bundles its own Playwright types; the page object is the same at runtime.
  const results = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')})`)
}

test.beforeAll(() => {
  pairs = fixture('pairs')
})

// The explore specs compare the home page's counts with Explore's, over the demo seed's records. These records are taken
// down as an editor would, so the public pages that counted them are refreshed too; the fixture takes down anything left.
test.afterAll(async ({ browser }, testInfo) => {
  if (!pairs) return
  testInfo.setTimeout(120_000)
  const ids = [pairs.combine.keep, pairs.combine.retire, pairs.dismiss.keep, pairs.dismiss.retire]
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL })
  page.on('dialog', (d) => d.accept())
  try {
    await signIn(page, 'senior')
    for (const id of ids) {
      await page.goto(`/admin/incidents/${id}`)
      const unpublish = page.getByRole('button', { name: 'Unpublish now' })
      if (!(await unpublish.count())) continue
      await page.getByLabel('Reason (legal or factual basis, or a privacy request)').fill('End-to-end test record, removed after the test.')
      await unpublish.click()
      await expect(page).toHaveURL(new RegExp(`/admin/incidents/${id}\\?done=unpublished`))
    }
  } finally {
    await page.close()
    fixture('cleanup', ...ids)
  }
})

test('a senior editor combines the pair from the leads inbox, in one vote after the second editor’s review', async ({ page }) => {
  const { keep, retire } = pairs.combine
  await signIn(page, 'senior')
  await page.goto('/admin/leads')
  const inbox = page.getByRole('region', { name: /Possible duplicates/ })
  const item = inbox.getByRole('listitem').filter({ hasText: keep }).filter({ hasText: retire })
  await expect(item).toContainText(/1 day apart, .* gives no city/)
  await item.getByRole('link', { name: 'Combine' }).click()

  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${keep}/combine/${retire}$`))
  // The page's own heading (the preview below shows the record's title as its page will).
  await expect(page.getByRole('heading', { level: 1, name: `Combine ${retire} into ${keep}` })).toBeVisible()
  // The combined record, field by field: the earlier date and the other's source, the city kept, the sheriff's finding added.
  const table = page.getByRole('region', { name: 'The two records and the combined record, field by field' }).getByRole('table')
  await expect(table.getByRole('row', { name: /^Date/ })).toContainText('Changed')
  await expect(table.getByRole('row', { name: /^Place/ })).not.toContainText('Changed')
  await expect(table.getByRole('row', { name: /^Sources/ })).toContainText('[2] Demo Valley News')
  await expect(table.getByRole('row', { name: /^Official bias finding/ })).toContainText('Under review')
  await expect(page.getByText('Claude is not set up on this server')).toBeVisible()
  const vote = page.getByRole('complementary', { name: 'Your vote' })
  await expect(vote).toContainText('sends it to the review queue')
  expect(await seriousAxeViolations(page)).toEqual([])
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await seriousAxeViolations(page)).toEqual([])
  await page.emulateMedia({ colorScheme: 'light' })

  await vote.getByRole('button', { name: 'Approve' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${keep}\\?done=combine_submitted`))
  await expect(page.getByRole('status').filter({ hasText: 'waiting for a second editor’s review' })).toBeVisible()

  // The second editor approves the combined revision; then Approve publishes it and retires the other.
  fixture('review', keep)
  await page.goto(`/admin/incidents/${keep}/combine/${retire}`)
  await expect(vote).toContainText(`saved and approved. Approve publishes it and retires ${retire}`)
  await vote.getByRole('button', { name: 'Approve' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${keep}\\?done=combined`))
  await expect(page.getByRole('status').filter({ hasText: `${retire} now leads to this record` })).toBeVisible()
  // The kept record says what was combined into it. Separating publishes both records at once, so for now only in
  // one-editor mode (separateRecords()): with a second editor, the note offers no button.
  await expect(page.getByRole('note').filter({ hasText: `Combined from ${retire}` })).toBeVisible()
  await expect(page.getByRole('button', { name: `Separate ${retire}: not the same incident` })).toHaveCount(0)

  // The retired record is frozen, and the pair is no longer proposed.
  await page.goto(`/admin/incidents/${retire}`)
  await expect(page.getByText(`This record was combined into ${keep} and can no longer be edited.`)).toBeVisible()
  await page.goto('/admin/leads')
  await expect(page.getByRole('region', { name: /Possible duplicates/ }).getByText(retire)).toHaveCount(0)
})

test('the retired record’s address leads to the kept record, which says it was combined', async ({ page, request }) => {
  const { keep, retire } = pairs.combine
  for (const path of [`/incidents/${retire}`, `/incidents/${retire}-any-old-slug`]) {
    const res = await request.get(path, { maxRedirects: 0 })
    expect(res.status()).toBe(308)
    expect(res.headers().location).toMatch(new RegExp(`/incidents/${keep}-[a-z0-9-]+$`))
  }
  const cite = await request.get(`/incidents/${retire}/citation.bib`, { maxRedirects: 0 })
  expect(cite.status()).toBe(308)
  expect(cite.headers().location).toMatch(new RegExp(`/incidents/${keep}-[a-z0-9-]+/citation\\.bib$`))

  await page.goto(`/incidents/${retire}`)
  await expect(page).toHaveURL(new RegExp(`/incidents/${keep}-`))
  await expect(page.getByRole('note').filter({ hasText: `${retire} was combined into this record on` })).toContainText(
    'because both described the same incident.',
  )
  await expect(page.getByText('Combined from', { exact: true })).toBeVisible()
  await expect(page.getByText(`Combined with ${retire}, which described the same incident.`)).toBeVisible()

  // Every export says which records were combined into it.
  const csv = await (await request.get('/incidents/download?state=MT')).text()
  const [header, ...rows] = csv.trim().split('\r\n')
  expect(header!.split(',')).toContain('combined_ids')
  expect(rows.find((r) => r.startsWith(`${keep},`))).toContain(retire)
  expect(rows.some((r) => r.startsWith(`${retire},`))).toBe(false)
})

test('“Not the same incident” leaves both records as they are, and the pair is not proposed again', async ({ page }) => {
  const { keep, retire } = pairs.dismiss
  await signIn(page, 'senior')
  await page.goto(`/admin/incidents/${keep}/combine/${retire}`)
  await page.getByLabel('Note (optional)').fill('Two different threats.')
  await page.getByRole('button', { name: 'Not the same incident' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${keep}\\?done=not_same`))
  await expect(page.getByRole('status').filter({ hasText: `${retire} is not the same incident` })).toBeVisible()
  await page.goto('/admin/leads')
  await expect(page.getByRole('region', { name: /Possible duplicates/ }).getByText(retire)).toHaveCount(0)
  const res = await page.request.get(`/incidents/${retire}`, { maxRedirects: 0 })
  expect(res.status()).not.toBe(404)
})

test('an editor who is not a senior editor cannot open the combine page', async ({ page }) => {
  const { keep, retire } = pairs.dismiss
  await signIn(page, 'author')
  await page.goto(`/admin/incidents/${keep}/combine/${retire}`)
  await expect(page).toHaveURL(/\/admin\?denied=1/)
  await page.goto('/admin/leads')
  await expect(page.getByRole('region', { name: /Possible duplicates/ })).toHaveCount(0)
})
