/**
 * The morning news scan from the editor's side: a lead it read is put to the
 * editor as the complete record Claude built, to approve or reject (no form to
 * fill in); skipped articles are listed with the reason; leads the scan closed
 * by itself are listed only under "Closed automatically"; "Same incident as"
 * files a lead's articles under the lead of its incident. (The scan itself is
 * tested in tests/db/news-scan.test.ts, the votes in tests/db/lead-votes.test.ts,
 * the sort and "Same incident as" in tests/db/news-sort.test.ts.)
 */
import { randomUUID } from 'node:crypto'
import AxeBuilder from '@axe-core/playwright'
import pg from 'pg'
import { expect, test, type Page } from '@playwright/test'
import { e2eEnv } from '../../scripts/lib/e2e-env'
import { signIn } from './helpers'

test.describe.configure({ mode: 'serial' })

const tag = randomUUID().slice(0, 8)
const headline = `Fictional mosque spray-painted in test town ${tag}`
const summary = `A fictional mosque was spray-painted with an anti-Muslim slur (${tag}).`
const closedHeadline = `Fictional attack abroad ${tag}`
const duplicateHeadline = `Fictional headline for a recorded incident ${tag}`
const NEWS_SCAN_ACTOR_ID = '00000000-0000-4000-8000-000000000001'
// Two leads for one incident: the vandalism, and a vigil after it that the sort was unsure of.
const vandalismHeadline = `Fictional mosque in test town vandalized again ${tag}`
const vigilHeadline = `Fictional vigil held after the test town mosque vandalism ${tag}`
// How the scan titles the vandalism: the lead is called by its incident, its article listed as its report.
const vandalismTitle = `Fictional mosque in Testville, Michigan, vandalized again (${tag})`
const keyOf = (leadId: string) => `LEAD-${leadId.replace(/-/g, '').slice(0, 8).toUpperCase()}`
let vandalismLead = ''
let vigilLead = ''

test.beforeAll(async () => {
  const db = new pg.Client({ connectionString: e2eEnv().DATABASE_URL })
  await db.connect()
  try {
    const lead = await db.query<{ id: string }>(
      `insert into record.leads (source, headline, url, outlet) values ('news_monitor', $1, $2, 'Fictional Daily') returning id`,
      [headline, `https://news.invalid/${tag}/mosque`],
    )
    // A reading stored before the scan wrote text for publishing: the lead page fills the rest in.
    const reading = {
      relevance: 'new_incident',
      confidence: 'high',
      reason: 'A mosque was vandalized with a slur.',
      incident_date: '2026-10-20',
      date_precision: 'day',
      city: 'Testville',
      state_code: 'MI',
      incident_types: ['VAND'],
      target_type: 'mosque_islamic_center',
      bias_indicators: ['slur'],
      legal_status: 'under_investigation',
      hate_crime_charged: 'unknown',
      summary,
      possible_duplicates: [],
    }
    await db.query(
      `insert into record.news_candidates (url, headline, outlet, feed, lead_source, status, assessment, model, lead_id, assessed_at)
       values ($1, $2, 'Fictional Daily', 'gdelt', 'news_monitor', 'lead', $3, 'claude-opus-5-5', $4, now())`,
      [`https://news.invalid/${tag}/mosque`, headline, JSON.stringify(reading), lead.rows[0]!.id],
    )
    await db.query(
      `insert into record.news_candidates (url, headline, outlet, feed, lead_source, status, assessment, model, assessed_at)
       values ($1, $2, 'Fictional Daily', 'google-1', 'news_monitor', 'skipped', $3, 'claude-opus-5-5', now())`,
      [
        `https://news.invalid/${tag}/dinner`,
        `Fictional mosque hosts interfaith dinner ${tag}`,
        JSON.stringify({ ...reading, relevance: 'not_relevant', reason: `A community event, not an incident (${tag}).`, incident_types: [] }),
      ],
    )
    const scanned = async (title: string, path: string, assessment: Record<string, unknown>) => {
      const made = await db.query<{ id: string }>(`insert into record.leads (source, headline, url, outlet) values ('news_monitor', $1, $2, 'Fictional Daily') returning id`, [title, `https://news.invalid/${tag}/${path}`])
      await db.query(
        `insert into record.news_candidates (url, headline, outlet, feed, lead_source, status, assessment, model, lead_id, assessed_at)
         values ($1, $2, 'Fictional Daily', 'gdelt', 'news_monitor', 'lead', $3, 'claude-opus-5-5', $4, now())`,
        [`https://news.invalid/${tag}/${path}`, title, JSON.stringify(assessment), made.rows[0]!.id],
      )
      return made.rows[0]!.id
    }
    vandalismLead = await scanned(vandalismHeadline, 'again', { ...reading, public_title: vandalismTitle, summary: `A fictional mosque was vandalized again (${tag}).` })
    vigilLead = await scanned(vigilHeadline, 'vigil', {
      ...reading,
      summary: `A vigil was held after a fictional mosque was vandalized (${tag}).`,
      sort_check: { at: new Date().toISOString(), maybe: { id: keyOf(vandalismLead), reason: `Perhaps a vigil after the vandalism (${tag}).` } },
    })
    await db.query(
      `insert into record.leads (source, headline, url, status, triaged_by, triaged_at, triage_reason)
       values ('news_monitor', $1, $2, 'out_of_scope', $3, now(), $4)`,
      [closedHeadline, `https://news.invalid/${tag}/abroad`, NEWS_SCAN_ACTOR_ID, `Closed automatically by the news scan: It happened outside the United States (${tag}).`],
    )
    // Another report of a record already on the site, which the scan could add nothing to: closed as its duplicate.
    await db.query(
      `insert into record.leads (source, headline, url, status, triaged_by, triaged_at, triage_reason)
       values ('news_monitor', $1, $2, 'duplicate', $3, now(), $4)`,
      [duplicateHeadline, `https://news.invalid/${tag}/again`, NEWS_SCAN_ACTOR_ID, `Closed automatically by the news scan: Reports a record already on the site (${tag}).`],
    )
  } finally {
    await db.end()
  }
})

test('a scanned lead is put to the editor as the record Claude built, to approve or reject', async ({ page }) => {
  await signIn(page, 'author')
  await page.goto('/admin/leads')
  const item = page.locator('li', { hasText: headline })
  await expect(item).toContainText('Scan: Possible new incident (high confidence) · Testville, MI · Vandalism')
  await item.getByRole('link', { name: headline }).click()
  await expect(page.getByRole('heading', { name: 'The record Claude built' })).toBeVisible()
  // The title and summary are written from the reading's fields, naming no one.
  await expect(page.getByRole('heading', { name: 'Vandalism at a mosque or Islamic center in Testville, Michigan' })).toBeVisible()
  await expect(page.getByText('was reported by Fictional Daily.').first()).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Filled in automatically' })).toBeVisible()
  // The demo project has several editors, so Approve sends the record to the review queue.
  await expect(page.getByText('Approve saves this record and sends it to the review queue')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reject', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Edit before approving' })).toBeVisible()
  // No triage form to fill in.
  await expect(page.getByLabel('State (for a new incident)')).toHaveCount(0)
  // The scan's own reading is one click away.
  await page.getByText('The morning scan’s reading, field by field').click()
  await expect(page.getByText(summary, { exact: true })).toBeVisible()
  expect(await seriousAxeViolations(page)).toEqual([])
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await seriousAxeViolations(page)).toEqual([])
})

test('a lead is called by its incident, with its article listed as its report', async ({ page }) => {
  await signIn(page, 'author')
  await page.goto('/admin/leads')
  const item = page.locator('li', { hasText: vandalismTitle })
  await expect(item).toContainText(`Report: ${vandalismHeadline}`)
  await item.getByRole('link', { name: vandalismTitle }).click()
  // The page's own heading (the record Claude built, below, has the same title: one incident).
  await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(vandalismTitle)
  await expect(page.getByText(vandalismHeadline).first()).toBeVisible()
  // A reading that gives no title (one stored before the scan wrote them): the lead is called by its headline.
  await page.goto('/admin/leads')
  await expect(page.locator('li', { hasText: headline }).getByRole('link', { name: headline })).toBeVisible()
})

test('"Same incident as" files a lead’s articles under the lead of its incident', async ({ page }) => {
  await signIn(page, 'author')
  await page.goto(`/admin/leads/${vigilLead}`)
  // The lead's id, for naming it on another lead's page.
  await expect(page.getByText(keyOf(vigilLead), { exact: true })).toBeVisible()
  const offer = page.getByRole('region', { name: 'Another lead reports this incident?' })
  await expect(offer).toContainText(`The sort of the inbox thought it may be the same incident, but was unsure: Perhaps a vigil after the vandalism (${tag}).`)
  await offer.getByLabel(new RegExp(`^${keyOf(vandalismLead)}: `)).check()
  expect(await seriousAxeViolations(page)).toEqual([])
  await offer.screenshot({ path: 'test-results/same-incident.png' })
  await offer.getByRole('button', { name: 'Same incident' }).click()
  await expect(page).toHaveURL(new RegExp(`/admin/leads/${vandalismLead}\\?done=filed`))
  await expect(page.getByRole('status')).toContainText('Filed: the other lead’s articles are listed here now, as reports of this incident.')
  await expect(page.getByText(vigilHeadline).first()).toBeVisible()
  // The vigil's lead is closed as its duplicate, by the editor.
  await page.goto(`/admin/leads/${vigilLead}`)
  await expect(page.getByText('an editor filed its articles there.')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Another lead reports this incident?' })).toHaveCount(0)
})

/** As tests/e2e/a11y.spec.ts checks the public pages. */
async function seriousAxeViolations(page: Page) {
  // @axe-core/playwright bundles its own Playwright types; the page object is the same at runtime.
  const results = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(', ')})`)
}

test('Reject closes the lead, with a note', async ({ page }) => {
  await signIn(page, 'author')
  await page.goto('/admin/leads')
  await page.locator('li', { hasText: headline }).getByRole('link', { name: headline }).click()
  await page.getByLabel('Note if you reject (optional)').fill(`A fictional test lead (${tag}).`)
  await page.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(page).toHaveURL(/\/admin\/leads\?done=rejected/)
  await expect(page.getByText('Lead closed as out of scope.')).toBeVisible()
  await expect(page.locator('li', { hasText: headline })).toHaveCount(0)
})

test('leads the scan closed by itself are listed only under "Closed automatically"', async ({ page }) => {
  await signIn(page, 'author')
  await page.goto('/admin/leads?status=out_of_scope')
  await expect(page.locator('li', { hasText: closedHeadline })).toHaveCount(0)
  await page.goto('/admin/leads?status=duplicate')
  await expect(page.locator('li', { hasText: duplicateHeadline })).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Lead status' }).getByRole('link', { name: /^Closed automatically/ }).click()
  await expect(page.locator('li', { hasText: closedHeadline })).toContainText(`Closed: It happened outside the United States (${tag}).`)
  await expect(page.locator('li', { hasText: duplicateHeadline })).toContainText(`Closed: Reports a record already on the site (${tag}).`)
})

test('skipped articles are listed with the reason', async ({ page }) => {
  await signIn(page, 'author')
  await page.goto('/admin/leads')
  await page.getByRole('link', { name: /Morning news scan/ }).click()
  await expect(page.getByRole('heading', { name: 'Morning news scan', level: 1 })).toBeVisible()
  // The test server has no API key.
  await expect(page.getByText('No Anthropic API key is set')).toBeVisible()
  await page.getByRole('navigation', { name: 'Filter by outcome' }).getByRole('link', { name: 'Skipped' }).click()
  await expect(page.getByText(`A community event, not an incident (${tag}).`)).toBeVisible()
  await expect(page.getByText(headline)).toHaveCount(0)
})
