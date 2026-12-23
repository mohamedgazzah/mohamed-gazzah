import { after } from 'next/server'
import { authorizedJob } from '@/server/jobs/auth'
import { archivePending } from '@/server/jobs/archive'
import { runNewsScan } from '@/server/jobs/news/scan'
import { startSort } from '@/server/jobs/news/sort-soon'

export const dynamic = 'force-dynamic'
// Five minutes: the most Vercel's free plan allows (with its default fluid compute).
export const maxDuration = 300

/** The shortest and longest `budget` a pass is given, in seconds. */
const BUDGET_SECONDS = { min: 30, max: 270 }

/**
 * The morning news scan (src/server/jobs/news/scan.ts). `?collect=0` skips
 * fetching the feeds and only reads articles still waiting from earlier.
 * `?budget=85` answers within 85 seconds, all work done, for a call through
 * Cloudflare, which cuts a request at 100 s (the scheduled workflow's passes);
 * the caller calls again while `remaining` is above 0. Without it a pass
 * starts no new article after about 270 s (Vercel's own cron, not proxied).
 */
export async function GET(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  const params = new URL(request.url).searchParams
  const collect = params.get('collect') !== '0'
  const budget = Number(params.get('budget') ?? '')
  const budgetMs = Number.isFinite(budget) && budget > 0 ? Math.min(Math.max(budget, BUDGET_SECONDS.min), BUDGET_SECONDS.max) * 1000 : undefined
  const result = await runNewsScan(budgetMs ? { collect, budgetMs } : { collect, deadline: Date.now() + 270_000 })
  // Sources of records the scan published or added to are archived after the response, as an editor's save does; the scheduled job retries.
  const sourceIds = [...result.publishedRecords, ...result.updatedRecords].flatMap((r) => r.sourceIds)
  if (sourceIds.length) after(() => archivePending({ ids: sourceIds }).catch((e) => console.error('[archive]', (e as Error).message)))
  // A pass that made a lead starts the sort of the inbox, so a lead of an incident that has one is joined to it the same morning
  // (DECISIONS.md, item 104): the morning's first pass, and a later one once nothing is left to read now (the passes before it would each sort).
  if (result.leads > 0 && (!budgetMs || result.remaining === 0 || result.stoppedAt === 'daily_limit')) after(() => startSort())
  // A run that could reach no source, or could not use the model at all (aiError), reports failure, so the scheduler shows it;
  // one stopped by the day's limit on model spending does not (stoppedAt spend_limit): what waits is read tomorrow.
  return Response.json({ job: 'news-scan', ...result }, { status: result.ok ? 200 : 502 })
}
