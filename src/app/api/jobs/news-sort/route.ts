import { after } from 'next/server'
import { authorizedJob } from '@/server/jobs/auth'
import { DEFAULT_SCAN_MODEL } from '@/server/jobs/news/assess'
import { scanClientFromEnv } from '@/server/jobs/news/scan'
import { dryRunAnswer, sortInbox, type SortOptions } from '@/server/jobs/news/sort'

export const dynamic = 'force-dynamic'
// Five minutes: the sort is one model call over the whole inbox, which may take a minute or two.
export const maxDuration = 300

/**
 * Sorts the inbox into incidents now (src/server/jobs/news/sort.ts), as the
 * morning scan does when a lead was made since the last sort. It answers at
 * once (202) and sorts after the answer, so a call through Cloudflare, which
 * cuts a request at 100 s, is not cut; the outcome is in the audit log
 * (inbox.sorted).
 * - `?dry=1` works out the plan and changes nothing; the plan and the
 *   model's answer are kept in the audit entry.
 * - `?apply=<id>` applies the answer of that dry run (its audit entry, at
 *   most a day old), checked again against the inbox: what changes is the
 *   plan that was checked, with no new call.
 * - `?all=1` sorts even when no lead was made since the last sort.
 */
export async function GET(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  const client = scanClientFromEnv(process.env, 'news-sort')
  if (!client) return Response.json({ job: 'news-sort', ok: false, error: 'No model is configured (ANTHROPIC_API_KEY).' }, { status: 503 })
  const params = new URL(request.url).searchParams
  const dryRun = params.get('dry') === '1'
  const model = process.env.NEWS_SCAN_MODEL ?? DEFAULT_SCAN_MODEL
  let answer: SortOptions['answer']
  const apply = params.get('apply')
  if (apply !== null) {
    const id = Number(apply)
    if (dryRun || !Number.isSafeInteger(id) || id <= 0) return Response.json({ job: 'news-sort', ok: false, error: 'apply takes the id of a dry run’s audit entry, without dry=1.' }, { status: 400 })
    const found = await dryRunAnswer(id, new Date())
    if (!found.ok) return Response.json({ job: 'news-sort', ok: false, error: found.error }, { status: 409 })
    answer = found.answer
  }
  const force = params.get('all') === '1' || dryRun || !!answer
  after(async () => {
    try {
      const r = await sortInbox({ client, model, now: () => new Date(), limits: { timeoutMs: 270_000, maxRetries: 0 }, force, dryRun, answer })
      const what = dryRun ? 'dry run: ' : answer ? `dry run ${answer.from} applied: ` : ''
      console.info(`[news-sort] ${what}listed ${r.listed}, merged ${r.merged}, matched ${r.matched}, set aside ${r.setAside}${r.error ? `; not sorted: ${r.error}` : ''}`)
    } catch (e) {
      console.error('[news-sort]', (e as Error).message)
    }
  })
  return Response.json({ job: 'news-sort', ok: true, started: true, dryRun, applying: answer?.from ?? null, force, model }, { status: 202 })
}
