import { after } from 'next/server'
import { authorizedJob } from '@/server/jobs/auth'
import { archivePending } from '@/server/jobs/archive'
import { runNewsScan } from '@/server/jobs/news/scan'

export const dynamic = 'force-dynamic'
// Five minutes: the most Vercel's free plan allows (with its default fluid compute).
export const maxDuration = 300

/**
 * The morning news scan (src/server/jobs/news/scan.ts). `?collect=0` skips
 * fetching the feeds and only reads articles still waiting from earlier.
 */
export async function GET(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  const collect = new URL(request.url).searchParams.get('collect') !== '0'
  const result = await runNewsScan({ collect, deadline: Date.now() + 270_000 })
  // Sources of records the scan published or added to are archived after the response, as an editor's save does; the scheduled job retries.
  const sourceIds = [...result.publishedRecords, ...result.updatedRecords].flatMap((r) => r.sourceIds)
  if (sourceIds.length) after(() => archivePending({ ids: sourceIds }).catch((e) => console.error('[archive]', (e as Error).message)))
  // A run that could reach no source, or could not use the model at all (aiError), reports failure, so the scheduler shows it.
  return Response.json({ job: 'news-scan', ...result }, { status: result.ok ? 200 : 502 })
}
