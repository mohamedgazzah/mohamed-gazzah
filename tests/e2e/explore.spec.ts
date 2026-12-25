/**
 * Acceptance: every filter combination produces a shareable URL, and
 * reloading it gives identical results. The home page, Explore's views and
 * the CSV agree.
 */
import { expect, test } from '@playwright/test'
import { tabTo, tableIds } from './helpers'

const combos = [
  '/incidents',
  '/incidents?v=1,2,3',
  '/incidents?type=VAND',
  '/incidents?state=CA,IL&v=1,2,3',
  '/incidents?from=2026-01-01&to=2026-08-31&v=1,2,3',
  '/incidents?sev=2,3,4&sort=severity',
  '/incidents?status=charged&hc=yes',
  '/incidents?q=grafiti',
  '/incidents?src=police,court_record&sort=oldest',
  '/incidents?target=mosque_islamic_center&perp=individual,unknown',
  '/incidents?city=Riverside',
  '/incidents?v=1',
]

test.describe('Explore URLs', () => {
  for (const url of combos) {
    test(`reloading ${url} gives identical results, and the CSV matches`, async ({ page, request }) => {
      await page.goto(url)
      const first = await tableIds(page)
      const heading = await page.locator('#results-heading').innerText()
      await page.reload()
      expect(await tableIds(page)).toEqual(first)
      expect(await page.locator('#results-heading').innerText()).toBe(heading)
      // Shared with someone else: a brand-new browser context sees the same.
      const other = await page.context().browser()!.newContext()
      const p2 = await other.newPage()
      await p2.goto(page.url())
      expect(await tableIds(p2)).toEqual(first)
      await other.close()
      // The CSV download has exactly the listed records.
      // The downloads are in the Export menu.
      await page.locator('summary', { hasText: 'Export' }).click()
      const href = await page.getByRole('link', { name: 'CSV file of these incidents' }).getAttribute('href')
      const csv = await (await request.get(href!)).text()
      const rows = csv.trim().split('\r\n').slice(1)
      expect(rows.length).toBe(first.length)
      for (const id of first) expect(csv).toContain(id)
    })
  }

  test('loose or repeated parameters redirect to one canonical URL', async ({ page }) => {
    await page.goto('/incidents?type=VAND&type=THRT&v=3,2&state=ca&utm_source=x')
    await expect(page).toHaveURL(/\/incidents\?state=CA&type=THRT,VAND&v=2,3$/)
  })

  test('a choice in the filter row applies at once; More filters holds the rest', async ({ page }) => {
    await page.goto('/incidents')
    const type = page.getByRole('combobox', { name: 'Type' })
    await type.selectOption('THRT')
    await expect(page).toHaveURL(/\/incidents\?type=THRT$/)
    expect(await tableIds(page)).toEqual(['DEMO-2026-0002'])
    await expect(type).toHaveValue('THRT')
    // The other filters are in a sheet; its form keeps the type.
    await page.getByRole('button', { name: 'More filters' }).click()
    const sheet = page.getByRole('dialog', { name: 'More filters' })
    await sheet.getByLabel('Single source (V1)').uncheck()
    await sheet.getByRole('button', { name: 'Apply filters' }).click()
    await expect(page).toHaveURL(/\/incidents\?type=THRT&v=2,3$/)
    await expect(page.getByRole('button', { name: 'More filters (2)' })).toBeVisible()
    // Each chip removes only its own filter, and the form shows the change.
    await page.getByRole('link', { name: 'Remove filter: Independently reported' }).click()
    await expect(page).toHaveURL(/\/incidents\?type=THRT&v=3$/)
    await expect(page.getByRole('combobox', { name: 'Type' })).toHaveValue('THRT')
    await page.getByRole('link', { name: 'Clear all filters' }).click()
    await expect(page).toHaveURL(/\/incidents$/)
  })

  test('date presets and a custom range set the dates', async ({ page }) => {
    await page.goto('/incidents')
    const when = page.getByRole('combobox', { name: 'When' })
    await expect(when).toHaveValue('all')
    await when.selectOption({ label: 'Last 12 months' })
    await expect(page).toHaveURL(/from=\d{4}-\d{2}-\d{2}&to=\d{4}-\d{2}-\d{2}/)
    await expect(page.getByRole('combobox', { name: 'When' })).toHaveValue('12m')
    // "Custom range" shows two date fields; nothing changes until they are applied.
    await page.getByRole('combobox', { name: 'When' }).selectOption('custom')
    await page.getByLabel('From', { exact: true }).fill('2026-06-01')
    await page.getByLabel('To', { exact: true }).fill('2026-08-31')
    await page.getByRole('button', { name: 'Apply dates' }).click()
    await expect(page).toHaveURL(/\/incidents\?from=2026-06-01&to=2026-08-31$/)
    expect((await tableIds(page)).sort()).toEqual(['DEMO-2026-0002', 'DEMO-2026-0003'])
    await expect(page.getByRole('combobox', { name: 'When' })).toHaveValue('custom')
  })

  test('the map view zooms into a state, with its cities and records', async ({ page }) => {
    await page.goto('/incidents?view=map')
    // The 50 states and D.C. are drawn; the list beside the map is the keyboard's way into a state.
    await expect(page.locator('.diamond-map a[data-state]')).toHaveCount(51)
    const states = page.getByRole('list', { name: 'Records by state' })
    const n = Number(await states.locator('li', { hasText: 'California' }).locator('.tabular').innerText())
    await states.getByRole('link', { name: 'California' }).click()
    await expect(page).toHaveURL(/\/incidents\?state=CA&view=map$/)
    await expect(page.getByRole('heading', { name: 'Most records in California' })).toBeVisible()
    await expect(page.locator('#results-heading')).toHaveText(`${n} record${n === 1 ? '' : 's'}`)
    await expect(page.locator('.map-bubbles a')).toHaveCount(1)
    await page.getByRole('list', { name: 'Records by city in California' }).getByRole('link', { name: 'Riverside' }).click()
    await expect(page).toHaveURL(/\/incidents\?state=CA&city=Riverside&view=map$/)
    await page.getByRole('link', { name: 'All states' }).click()
    await expect(page).toHaveURL(/\/incidents\?view=map$/)
  })

  test('clicking a state on the map opens it without reloading the page', async ({ page }) => {
    await page.goto('/incidents?view=map')
    await page.evaluate(() => ((window as unknown as { mark: number }).mark = 1))
    const tx = page.locator('.diamond-map a[data-state="TX"] path')
    await tx.scrollIntoViewIfNeeded()
    const at = await diamondCentre(tx)
    await page.mouse.move(at.x, at.y)
    await expect(page.locator('.chart-tip')).toContainText('Texas')
    await page.mouse.click(at.x, at.y)
    await expect(page).toHaveURL(/\/incidents\?state=TX&view=map$/)
    await expect(page.getByRole('heading', { name: 'Most records in Texas' })).toBeVisible()
    expect(await page.evaluate(() => (window as unknown as { mark?: number }).mark)).toBe(1)
  })

  test('the printable version and the state totals cover every matching record', async ({ page, request }) => {
    await page.goto('/incidents')
    const ids = await tableIds(page)
    await page.locator('summary', { hasText: 'Export' }).click()
    await page.getByRole('link', { name: 'Print or save as PDF' }).click()
    await expect(page).toHaveURL(/\/incidents\/print$/)
    await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible()
    const printed = await page.locator('table.print-table tbody tr[data-record-id]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-record-id')!))
    expect(printed.sort()).toEqual([...ids].sort())
    // Each printed row names its record id, so a reader of the paper can find it.
    for (const id of ids) await expect(page.locator(`table.print-table tr[data-record-id="${id}"]`)).toContainText(id)
    const csv = await (await request.get('/incidents/download/states')).text()
    const total = csv
      .trim()
      .split('\r\n')
      .slice(1)
      .reduce((sum, line) => sum + Number(line.split(',').pop()), 0)
    expect(total).toBe(ids.length)
  })

  test('each row gives the date, place, verification and legal status, and opens the record', async ({ page }) => {
    await page.goto('/incidents')
    const row = page.locator('.record-list [data-record-id="DEMO-2026-0002"]')
    await expect(row).toContainText('Aug 1–2, 2026')
    await expect(row).toContainText('Riverside, CA')
    await expect(row).toContainText('Confirmed by court record')
    await expect(row).toContainText('Charged — hate crime')
    // A key under the list says what each mark means.
    await expect(page.locator('.verification-key')).toContainText('Confirmed by authorities')
    await expect(page.locator('.verification-key')).toContainText('Single source')
    await row.click()
    await expect(page).toHaveURL(/\/incidents\/DEMO-2026-0002-/)
  })

  test('an empty result explains itself', async ({ page }) => {
    await page.goto('/incidents?from=2020-01-01&to=2020-01-02')
    // The count says there are none; the panel's heading says what to change, and offers it.
    await expect(page.locator('#results-heading')).toHaveText('No records')
    await expect(page.getByRole('heading', { name: 'Try other dates', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Show all dates' })).toBeVisible()
  })

  test('every view of the same filters counts the same records', async ({ page }) => {
    await page.goto('/incidents?type=THRT,VAND')
    const n = (await tableIds(page)).length
    expect(n).toBeGreaterThan(1)
    for (const view of ['map', 'trends', 'summary', 'chart']) {
      await page.goto(`/incidents?type=THRT,VAND&view=${view}`)
      await expect(page.locator('#results-heading'), view).toHaveText(`${n} records`)
    }
  })
})

test.describe('home', () => {
  test('the year’s count matches the records “See the trends” opens, and says how many are verified', async ({ page }) => {
    await page.goto('/')
    const sentence = await page.locator('.stat-sentence').innerText()
    const n = Number(/^([\d,]+) incidents? recorded/.exec(sentence)![1]!.replace(/,/g, ''))
    expect(n).toBeGreaterThan(0)
    const note = await page.locator('.stat-box p.t-small').innerText()
    expect(note).toMatch(
      /^(All independently verified\.|Independently verified\.|All single-source reports so far, labelled on each record\.|A single-source report, labelled on its record\.|[\d,]+ independently verified; [\d,]+ single-source, labelled on each record\.)$/,
    )
    await page.getByRole('link', { name: 'See the trends' }).click()
    await expect(page).toHaveURL(/\/incidents\?from=\d{4}-01-01&to=\d{4}-\d{2}-\d{2}&view=trends$/)
    await expect(page.locator('#results-heading')).toHaveText(`${n} record${n === 1 ? '' : 's'}`)
    // The note's split adds up to the count, and its verified part matches Explore's V2 and V3 filter.
    const split = /^([\d,]+) independently verified; ([\d,]+) single-source/.exec(note)
    if (split) {
      const v = Number(split[1]!.replace(/,/g, ''))
      expect(v + Number(split[2]!.replace(/,/g, ''))).toBe(n)
      await page.goto(`${page.url().replace(/&view=trends$/, '')}&v=2,3&view=trends`)
      await expect(page.locator('#results-heading')).toHaveText(`${v} verified record${v === 1 ? '' : 's'}`)
    }
  })

  test('the latest records open their pages', async ({ page }) => {
    await page.goto('/')
    const rows = page.getByRole('region', { name: 'Latest records' }).locator('[data-record-id]')
    expect(await rows.count()).toBeGreaterThan(0)
    const id = await rows.first().getAttribute('data-record-id')
    await rows.first().click()
    await expect(page).toHaveURL(new RegExp(`/incidents/${id}-`))
  })

  test('a state on the home map opens Explore’s map of it, with the same count', async ({ page }) => {
    await page.goto('/')
    const ca = page.locator('.hero .diamond-map a[data-state="CA"]')
    const n = Number(/^(\d+)/.exec((await ca.getAttribute('data-tip-value'))!)![1])
    const at = await diamondCentre(ca.locator('path'))
    await page.mouse.click(at.x, at.y)
    // The home map counts the records since 2020 (the backfill before it is not complete), and so does the map it opens.
    await expect(page).toHaveURL(/\/incidents\?from=2020-01-01&state=CA&view=map$/)
    await expect(page.getByRole('heading', { name: 'Most records in California' })).toBeVisible()
    await expect(page.locator('#results-heading')).toHaveText(`${n} record${n === 1 ? '' : 's'}`)
  })
})

test.describe('keyboard', () => {
  test('filters can be set and applied with the keyboard alone', async ({ page }) => {
    await page.goto('/incidents')
    const type = page.getByRole('combobox', { name: 'Type' })
    await tabTo(page, type)
    // Typing a letter picks the first type that starts with it, and the list follows at once.
    await page.keyboard.press('P')
    await expect(page).toHaveURL(/\/incidents\?type=ASLT$/)
    await expect(page.getByRole('combobox', { name: 'Type' })).toBeFocused()
    await tabTo(page, page.getByRole('button', { name: 'More filters' }))
    await page.keyboard.press('Enter')
    const sheet = page.getByRole('dialog', { name: 'More filters' })
    await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused()
    await tabTo(page, sheet.locator('summary', { hasText: 'Severity' }))
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await expect(sheet.getByLabel(/^1, verbal or written/)).toBeFocused()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Space')
    await tabTo(page, sheet.getByRole('button', { name: 'Apply filters' }))
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/incidents\?type=ASLT&sev=2$/)
  })

  test('arrow keys move between the rows of the list', async ({ page }) => {
    await page.goto('/incidents')
    const rows = page.locator('.record-list [data-record-id]')
    // The keys work once the list's script has run, which can be a moment after the page has loaded; the list says when.
    await expect(page.locator('[data-arrow-keys] > .record-list')).toBeAttached()
    await rows.first().focus()
    await page.keyboard.press('ArrowDown')
    await expect(rows.nth(1)).toBeFocused()
    await page.keyboard.press('End')
    await expect(rows.last()).toBeFocused()
    await page.keyboard.press('Home')
    await expect(rows.first()).toBeFocused()
  })

  test('skip link jumps to the content', async ({ page }) => {
    await page.goto('/incidents')
    await page.keyboard.press('Tab')
    const skip = page.getByRole('link', { name: 'Skip to content' })
    await expect(skip).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/#main$/)
  })
})

/** The middle of a state's first diamond on a map drawn in diamonds, in page coordinates for the mouse. */
async function diamondCentre(path: import('@playwright/test').Locator): Promise<{ x: number; y: number }> {
  await path.scrollIntoViewIfNeeded()
  return path.evaluate((p: SVGPathElement) => {
    const [, x, y] = /^M([\d.]+) ([\d.]+)/.exec(p.getAttribute('d')!)!
    const centre = new DOMPoint(Number(x) + 5.4, Number(y) - 0.2).matrixTransform(p.getScreenCTM()!)
    return { x: centre.x, y: centre.y }
  })
}
