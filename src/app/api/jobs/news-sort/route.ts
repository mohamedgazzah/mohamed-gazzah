import { after } from 'next/server'
import { authorizedJob } from '@/server/jobs/auth'
import { DEFAULT_SCAN_MODEL } from '@/server/jobs/news/assess'
import { scanClientFromEnv } from '@/server/jobs/news/scan'
import { sortInbox } from '@/server/jobs/news/sort'

export const dynamic = 'force-dynamic'
// Five minutes: the sort is one model call over the whole inbox, which may take a minute or two.
export const maxDuration = 300

/**
 * Sorts the inbox into incidents now (src/server/jobs/news/sort.ts), as the
 * morning scan does when a lead was made since the last sort. It answers at
 * once (202) and sorts after the answer, so a call through Cloudflare, which
 * cuts a request at 100 s, is not cut; the outcome is in the audit log
 * (inbox.sorted). `?dry=1` works out the plan and changes nothing; `?all=1`
 * sorts even when no lead was made since the last sort.
 */
export async function GET(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  const client = scanClientFromEnv()
  if (!client) return Response.json({ job: 'news-sort', ok: false, error: 'No model is configured (ANTHROPIC_API_KEY).' }, { status: 503 })
  const params = new URL(request.url).searchParams
  const dryRun = params.get('dry') === '1'
  const force = params.get('all') === '1' || dryRun
  const model = process.env.NEWS_SCAN_MODEL ?? DEFAULT_SCAN_MODEL
  after(async () => {
    try {
      const r = await sortInbox({ client, model, now: () => new Date(), limits: { timeoutMs: 270_000, maxRetries: 0 }, force, dryRun })
      console.info(`[news-sort] ${dryRun ? 'dry run: ' : ''}listed ${r.listed}, merged ${r.merged}, matched ${r.matched}, set aside ${r.setAside}${r.error ? `; not sorted: ${r.error}` : ''}`)
    } catch (e) {
      console.error('[news-sort]', (e as Error).message)
    }
  })
  return Response.json({ job: 'news-sort', ok: true, started: true, dryRun, force, model }, { status: 202 })
}
