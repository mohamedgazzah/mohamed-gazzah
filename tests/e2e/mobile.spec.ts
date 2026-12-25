/** Mobile: the menu and More filters open as sheets; no page scrolls sideways. */
import { expect, test } from '@playwright/test'

test('the menu lists the site’s pages', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Methodology' })).toBeHidden()
  await page.locator('.site-menu > summary').click()
  await page.locator('.menu-sheet').getByRole('link', { name: 'Methodology' }).click()
  await expect(page).toHaveURL(/\/methodology$/)
})

test('More filters opens as a sheet and closes with Escape', async ({ page }) => {
  await page.goto('/incidents')
  const open = page.getByRole('button', { name: /^More filters/ })
  await expect(open).toBeVisible()
  await expect(page.getByRole('button', { name: 'Apply filters' })).toBeHidden()
  await open.click()
  const sheet = page.getByRole('dialog', { name: 'More filters' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await expect(open).toBeFocused()
})

test('no page scrolls horizontally; the list fits the screen', async ({ page }) => {
  for (const url of [
    '/',
    '/incidents',
    '/incidents?view=map',
    '/incidents?state=CA&view=map',
    '/incidents?view=trends',
    '/incidents?view=summary',
    '/incidents?view=chart',
    '/incidents/DEMO-2026-0002',
    '/incidents/print',
    '/incidents/fbi',
    '/report',
    '/help',
    '/methodology',
    '/about',
  ]) {
    await page.goto(url)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow, url).toBeLessThanOrEqual(0)
  }
  // Each row folds its columns into two lines, so it fits the screen without scrolling the page.
  await page.goto('/incidents')
  const row = page.locator('.record-list [data-record-id]').first()
  expect(await row.evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth)).toBe(true)
  await expect(row).toContainText(/Confirmed|Independently reported|Single source/)
})
