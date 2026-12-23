/**
 * A research lead from the editor's side (DECISIONS.md, item 107): the
 * incidents research found in published sources, sent to the import, are in
 * the inbox as research leads, and each lead's page puts to the editor the
 * record built from its sources: confirmed by authorities when a
 * prosecutor's release read in full reports it, a labelled backfill before
 * 2020, every source listed with its kind and the passages quoted from it.
 * (The import itself is tested in tests/db/research-import.test.ts.)
 */
import { randomUUID } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { CRON_SECRET, signIn } from './helpers'

test.describe.configure({ mode: 'serial' })

const tag = randomUUID().slice(0, 8)
const title = `Arson at a fictional mosque in Testville, Montana (${tag})`
const quote = `admitted that he set fire to the fictional mosque because of the religion of its members (${tag})`
const passage = `Montana | September 12, 2017 | Religion (${tag})`

const reading = (over: Record<string, unknown> = {}) => ({
  relevance: 'new_incident',
  known_incident: '',
  confidence: 'high',
  reason: `A fictional man set fire to a fictional mosque and admitted he chose it because its members are Muslim (${tag}).`,
  outside_us: false,
  roundup: false,
  complete: true,
  incident_date: '2016-11-04',
  incident_end_date: null,
  date_precision: 'day',
  city: 'Testville',
  county: null,
  state_code: 'MT',
  incident_types: ['ARSN'],
  target_type: 'mosque_islamic_center',
  target_attributes: [],
  bias_indicators: ['target_selection', 'hate_crime_charge'],
  severity: 3,
  deaths: null,
  injuries: null,
  property_damage: 'yes',
  perpetrator_type: 'individual',
  perpetrator_count: 1,
  legal_status: 'sentenced',
  legal_status_date: '2017-09-12',
  hate_crime_charged: 'yes',
  official_finding: 'no_statement',
  agencies_involved: [],
  legal_steps: [],
  statements: [],
  person_names: [],
  charged_names: [],
  summary: `A fictional man set fire to a fictional mosque in Testville and later pleaded guilty to a federal hate crime (${tag}).`,
  public_title: title,
  public_summary: ['A man set fire to a mosque in Testville, prosecutors said.', 'He pleaded guilty to a federal hate crime and was sentenced, prosecutors said.'],
  ...over,
})

const checked = { at: '2026-12-23T20:00:00Z', words: 900 }

test.beforeAll(async ({ request }) => {
  const res = await request.post('/api/jobs/research-import', {
    headers: { authorization: `Bearer ${CRON_SECRET}` },
    data: {
      incidents: [
        {
          key: 'e2e-0001',
          sources: [
            {
              url: `https://prosecutor.invalid/${tag}/case-examples`,
              source_type: 'prosecutor',
              publisher: 'Fictional Prosecutor’s Office',
              title: `Hate crime case examples (${tag})`,
              published_date: '2017-09-12',
              author: null,
              passage,
              quotes: [quote],
              reading: reading(),
              checked,
            },
            {
              url: `https://news.invalid/${tag}/mosque-fire`,
              source_type: 'news',
              publisher: 'Fictional Tribune',
              title: `Fire damages Testville mosque (${tag})`,
              published_date: '2016-11-05',
              author: 'Jane Doe',
              passage: null,
              quotes: [`Fire investigators said the blaze at the mosque was set deliberately (${tag})`],
              reading: reading({ legal_status: 'under_investigation', legal_status_date: '2016-11-05', hate_crime_charged: 'unknown', bias_indicators: ['target_selection'] }),
              checked,
            },
          ],
        },
      ],
    },
  })
  expect(res.status()).toBe(200)
  const body = await res.json()
  expect(body).toMatchObject({ job: 'research-import', ok: true, dryRun: false, skipped: [] })
  expect(body.created).toHaveLength(1)
})

async function seriousAxeViolations(page: Page) {
  // @axe-core/playwright bundles its own Playwright types; the page object is the same at runtime.
  const results = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')})`)
}

test('a research lead is in the inbox as research, with its sources', async ({ page }) => {
  await signIn(page, 'author')
  await page.goto('/admin/leads')
  const item = page.locator('li', { hasText: title })
  await expect(item).toContainText('Research · received')
  await expect(item).toContainText('Research: Possible new incident (high confidence) · Testville, MT · Arson')
  await expect(item).toContainText('2 sources of this incident')
})

test('its page puts to the editor a backfill record confirmed by authorities, each source with its kind and the passages quoted', async ({ page }) => {
  await signIn(page, 'author')
  await page.goto('/admin/leads')
  await page.locator('li', { hasText: title }).getByRole('link', { name: title }).click()
  await expect(page.getByRole('heading', { name: 'The record Claude built' })).toBeVisible()
  await expect(page.getByText('From the readings of its sources', { exact: false })).toBeVisible()
  // Filled in: the backfill tag, and V3 from the prosecutor's release.
  await expect(page.getByText('Tag: backfill, as it happened before January 1, 2020', { exact: false }).first()).toBeVisible()
  await expect(page.getByText('Verification: V1 → V3 (confirmed by authorities), as a prosecutor’s release read in full (Fictional Prosecutor’s Office) reports it.').first()).toBeVisible()
  // Every source, its kind first, read in full, with the passage and the quotes checked against it.
  const reports = page.getByRole('region', { name: /Reports of this incident/ })
  await expect(reports).toContainText('Research found these sources of this incident. Each was read in full')
  await expect(reports).toContainText('Fictional Prosecutor’s Office')
  await expect(reports).toContainText('read in full')
  await expect(reports).toContainText(`The passage about this incident starts: “${passage}”`)
  await expect(reports).toContainText(`“${quote}”`)
  await expect(reports.getByRole('link', { name: `Hate crime case examples (${tag})` })).toHaveAttribute('href', /^https:\/\/prosecutor\.invalid\/.+#:~:text=/)
  await page.getByText('The research reading of its main source, field by field').click()
  expect(await seriousAxeViolations(page)).toEqual([])
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await seriousAxeViolations(page)).toEqual([])
})
