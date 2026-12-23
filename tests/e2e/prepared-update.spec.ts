/**
 * Prepared updates (DECISIONS.md, item 100), from the editor's side and the
 * public's: the box at the top of the leads inbox, the update's page (the
 * record as it will read, field by field, every source and why the others
 * were left out), Approve on an unpublished record, which, after the second
 * editor's review, is published again with the update's public note, and
 * Discard. The demo accounts make two editors, so Approve sends the update to
 * the review queue; the one-editor path, and the database's rules, are tested
 * in tests/db/prepared-updates.test.ts. The e2e server has no model: the
 * updates are prepared by the fixture, with Claude stood in for, and asking
 * the server to prepare one says that it needs Claude.
 *
 * With PREPARED_UPDATE_SHOTS set to a directory, it also saves screenshots of
 * the update's page and of the record page's panel, 1280 and 390 pixels wide.
 */
import { execFileSync } from 'node:child_process'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { e2eEnv } from '../../scripts/lib/e2e-env'
import { appAlert, signIn } from './helpers'

test.describe.configure({ mode: 'serial' })

const NOTE = 'Added the sheriff’s investigation and further reporting.'
const SHOTS = process.env.PREPARED_UPDATE_SHOTS

/** tests/e2e/fixtures/prepared-update.ts, against the e2e database. */
function fixture<T>(...args: string[]): T {
  const out = execFileSync('npx', ['tsx', '--conditions=react-server', 'tests/e2e/fixtures/prepared-update.ts', ...args], { env: e2eEnv(), encoding: 'utf8' })
  return JSON.parse(out.trim().split('\n').at(-1)!) as T
}

let ids: { republish: string; discard: string }

/** As tests/e2e/a11y.spec.ts checks the public pages. */
async function seriousAxeViolations(page: Page) {
  // @axe-core/playwright bundles its own Playwright types; the page object is the same at runtime.
  const results = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')})`)
}

/** Screenshots, when asked for: the whole page, or one part of it, at each width. */
async function shoot(page: Page, name: string, part?: Locator) {
  if (!SHOTS) return
  const size = page.viewportSize()
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await (part ?? page).screenshot({ path: `${SHOTS}/${name}-${width}.png`, ...(part ? {} : { fullPage: true }) })
  }
  if (size) await page.setViewportSize(size)
}

test.beforeAll(() => {
  test.setTimeout(180_000)
  ids = fixture('ready')
})

// The explore specs compare the home page's counts with Explore's, over the demo seed's records: these are taken down after.
test.afterAll(async ({ browser }, testInfo) => {
  if (!ids) return
  testInfo.setTimeout(120_000)
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL })
  page.on('dialog', (d) => d.accept())
  try {
    await signIn(page, 'senior')
    for (const id of [ids.republish, ids.discard]) {
      await page.goto(`/admin/incidents/${id}`)
      const unpublish = page.getByRole('button', { name: 'Unpublish now' })
      if (!(await unpublish.count())) continue
      await page.getByLabel('Reason (legal or factual basis, or a privacy request)').fill('End-to-end test record, removed after the test.')
      await unpublish.click()
      await expect(page).toHaveURL(new RegExp(`/admin/incidents/${id}\\?done=unpublished`))
    }
  } finally {
    await page.close()
    fixture('cleanup', ids.republish, ids.discard)
  }
})

test('an editor reads the update of an unpublished record, approves it, and once reviewed it is published again with its note', async ({ page }) => {
  const id = ids.republish
  await signIn(page, 'senior')
  await page.goto('/admin/leads')
  const box = page.getByRole('region', { name: /^Prepared updates: \d+ ready$/ })
  await box.getByRole('listitem').filter({ hasText: id }).getByRole('link', { name: 'Read the update' }).click()

  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${id}/update$`))
  await expect(page.getByRole('heading', { level: 1, name: `Prepared update of ${id}` })).toBeVisible()
  // Field by field: the summary and the legal status change, the title does not.
  const table = page.getByRole('region', { name: 'The record now and as updated, field by field' }).getByRole('table')
  await expect(table.getByRole('row', { name: /^Summary/ })).toContainText('Changed')
  await expect(table.getByRole('row', { name: /^Legal status/ })).toContainText('Changed')
  await expect(table.getByRole('row', { name: /^Title/ })).not.toContainText('Changed')
  // Every source with its number, and the reprint cited but not counted; the harassment never a source.
  const sources = page.getByRole('region', { name: 'Sources of the updated record' })
  await expect(sources.getByRole('row').filter({ hasText: 'Demo Prairie Herald' })).toContainText('[2]New')
  await expect(sources.getByRole('row').filter({ hasText: 'Demo Daily World' })).toContainText('Cited, not counted as independent reporting')
  const others = page.getByRole('region', { name: 'Articles read and not added' })
  await expect(others.getByRole('row').filter({ hasText: 'What really happened' })).toContainText('Part of the harassment, never a source')
  await expect(page.getByRole('region', { name: 'What changed and why' })).toContainText('Adds that the sheriff’s office is investigating')
  await expect(page.getByRole('region', { name: 'For the editor' })).toContainText('Verification stays V1')
  // Before the click, the vote says what it will do: the review queue, then published again.
  const vote = page.getByRole('complementary', { name: 'Your vote' })
  await expect(vote).toContainText(`${id} is not public now.`)
  await expect(vote).toContainText('sends it to the review queue')
  await expect(vote).toContainText(`publishing it again from the record’s page uses the public note “${NOTE}”`)
  expect(await seriousAxeViolations(page)).toEqual([])
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await seriousAxeViolations(page)).toEqual([])
  await page.emulateMedia({ colorScheme: 'light' })
  await shoot(page, 'update-page')

  await vote.getByRole('button', { name: 'Approve' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${id}\\?done=update_submitted`))
  await expect(page.getByRole('status').filter({ hasText: 'Saved the prepared update and sent it to the review queue' })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Prepared update' })).toContainText('The last one was approved')

  // The second editor approves the revision; publishing it fills in the update's note.
  fixture('review', id)
  await page.goto(`/admin/incidents/${id}`)
  await expect(page.getByLabel('Public change-log note (one line)')).toHaveValue(NOTE)
  await page.getByRole('button', { name: 'Publish update' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${id}\\?done=published`))

  // Public again: the updated record, with the note in its change log.
  await page.goto(`/incidents/${id}`)
  await expect(page.getByText('The sheriff’s office said it is investigating the threats', { exact: false })).toBeVisible()
  await expect(page.getByText(NOTE)).toBeVisible()
  await expect(page.getByRole('link', { name: /Demo Prairie Herald/ }).first()).toBeVisible()
})

test('Discard leaves the record as it is; another can be prepared, and without Claude the server says so', async ({ page }) => {
  const id = ids.discard
  // Any editor may prepare and decide one.
  await signIn(page, 'author')
  await page.goto(`/admin/incidents/${id}`)
  const panel = page.getByRole('region', { name: 'Prepared update' })
  await expect(panel).toContainText('Ready to read and vote on')
  await shoot(page, 'record-panel', panel)
  await panel.getByRole('link', { name: 'Read the prepared update' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${id}/update$`))
  const vote = page.getByRole('complementary', { name: 'Your vote' })
  await expect(vote).not.toContainText('is not public now')
  await vote.getByLabel('Note (optional)').fill('Wait for the sheriff’s own statement.')
  await vote.getByRole('button', { name: 'Discard' }).click()

  await expect(page).toHaveURL(new RegExp(`/admin/incidents/${id}\\?done=update_discarded`))
  await expect(page.getByRole('status').filter({ hasText: 'Discarded the prepared update. The record did not change' })).toBeVisible()
  await expect(panel).toContainText('Wait for the sheriff’s own statement.')
  await shoot(page, 'record-panel-discarded', panel)
  await panel.getByLabel(/Article addresses to read as well/).fill('https://example.org/demo/another-report')
  await panel.getByRole('button', { name: 'Prepare an update' }).click()
  await expect(appAlert(page)).toContainText('Preparing an update needs Claude')
  // The record is as it was, and still public.
  const res = await page.request.get(`/incidents/${id}`)
  expect(res.status()).toBe(200)
})
