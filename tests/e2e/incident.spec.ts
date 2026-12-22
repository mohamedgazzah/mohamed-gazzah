import { expect, test } from '@playwright/test'

test('a record page shows facts, case progress, sources, timeline, change log and citations', async ({ page }) => {
  await page.goto('/incidents/DEMO-2026-0002')
  // The id alone redirects to the canonical slug URL.
  await expect(page).toHaveURL(/\/incidents\/DEMO-2026-0002-demo-man-charged/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Man charged with hate crime')
  await expect(page.locator('.record-verification')).toHaveText('Confirmed by court record')
  // The facts name the legal status; the case progress says in words that a charge is not a conviction.
  await expect(page.getByRole('heading', { name: 'Key facts' })).toHaveCount(1)
  const facts = page.locator('.facts')
  await expect(facts).toContainText('Charged — hate crime')
  await expect(facts).toContainText('Charged, not convicted: Demo Defendant A')
  const progress = page.getByRole('region', { name: 'Case progress' })
  await expect(progress.getByRole('listitem')).toHaveCount(5)
  await expect(progress.getByRole('listitem').filter({ hasText: 'Outcome' })).toContainText('Not yet')
  await expect(progress).toContainText('Not convicted. Anyone charged is presumed innocent until a court rules.')
  for (const name of ['Sources', 'Legal timeline', 'Change log']) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Change log' })).toContainText('Published.')
  // Source markers link to the numbered sources.
  await page.getByRole('link', { name: 'Source 2' }).first().click()
  await expect(page).toHaveURL(/#rec-DEMO-2026-0002-source-2$/)
  // Citations.
  await expect(page.getByRole('heading', { name: 'Cite this record' })).toBeVisible()
  await page.locator('summary', { hasText: 'Chicago and BibTeX' }).click()
  await expect(page.getByText(/^@misc\{record_DEMO20260002,/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Request a correction' }).first()).toHaveAttribute('href', '/report?mode=correction&record=DEMO-2026-0002')
})

test('the verification level is explained in words, with a link to the method', async ({ page }) => {
  await page.goto('/incidents/DEMO-2026-0001')
  await expect(page.locator('.record-verification')).toContainText('Confirmed by police')
  const facts = page.locator('.facts')
  await expect(facts).toContainText('Police, prosecutor, or court record confirms the incident occurred.')
  await expect(facts.getByRole('link', { name: 'How we verify' })).toHaveAttribute('href', '/methodology#verification-v3')
  // The method's own section for the level opens at that link.
  await facts.getByRole('link', { name: 'How we verify' }).click()
  await expect(page.locator('#verification-v3')).toBeInViewport()
})

test('every id on a record page is unique, so its links land', async ({ page }) => {
  await page.goto('/incidents/DEMO-2026-0002')
  const dupes = await page.evaluate(() => {
    const seen = new Map<string, number>()
    for (const el of document.querySelectorAll('[id]')) seen.set(el.id, (seen.get(el.id) ?? 0) + 1)
    return [...seen].filter(([, n]) => n > 1).map(([id]) => id)
  })
  expect(dupes).toEqual([])
  await page.goto(`${page.url().split('#')[0]}#rec-DEMO-2026-0002-legal`)
  await expect(page.getByRole('heading', { name: 'Legal timeline' })).toBeInViewport()
})

test('a death or injury is shown plainly, without icons', async ({ page }) => {
  await page.goto('/incidents/DEMO-2026-0003')
  await expect(page.locator('.facts')).toContainText('1 person injured')
  await expect(page.locator('.facts')).toContainText('4 of 5, injury')
})

test('the theme choice overrides the system setting and persists', async ({ page }) => {
  await page.goto('/methodology')
  const theme = () => page.getByRole('combobox', { name: 'Theme' })
  await theme().selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(theme()).toHaveValue('dark')
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(bg).toBe('rgb(14, 23, 18)')
  await theme().selectOption('system')
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/)
})
