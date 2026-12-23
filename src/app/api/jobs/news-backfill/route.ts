import { after } from 'next/server'
import { authorizedJob } from '@/server/jobs/auth'
import { archivePending } from '@/server/jobs/archive'
import { CHUNK_MS, runBackfillChunk } from '@/server/jobs/news/backfill'
import { startSort } from '@/server/jobs/news/sort-soon'

export const dynamic = 'force-dynamic'
// A chunk answers within about 85 s (Cloudflare cuts a proxied request at 100 s); the limit is only a backstop.
export const maxDuration = 300

/**
 * One chunk of the one-time backfill of past news (src/server/jobs/news/backfill.ts).
 * Call it again and again until it answers `"done": true`; each call carries on
 * where the last stopped, and once done a call only reports it. `?days=N` sets
 * how far back a new run reaches (at most 90, the default); `?restart=1` sets
 * the last run aside and starts a new one. Answers 409 while another chunk is
 * running, 503 without a model, and 502 if the model could not be used (not
 * when the day's limit on model spending stopped it: 200, and the run goes on
 * the next day).
 */
export async function GET(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  const params = new URL(request.url).searchParams
  const days = Number(params.get('days') ?? '')
  const result = await runBackfillChunk({
    days: Number.isFinite(days) && days > 0 ? days : undefined,
    restart: params.get('restart') === '1',
    deadline: Date.now() + CHUNK_MS,
  })
  // Sources of records published or added to are archived after the response, as an editor's save does; the scheduled job retries.
  const sourceIds = [...result.publishedRecords, ...result.updatedRecords].flatMap((r) => r.sourceIds)
  if (sourceIds.length) after(() => archivePending({ ids: sourceIds }).catch((e) => console.error('[archive]', (e as Error).message)))
  // The run's last chunk starts the sort of the inbox, so the leads the backfill made are sorted into their incidents (DECISIONS.md, item 104).
  if (result.ok && result.done && result.chunk.read > 0) after(() => startSort())
  const status = result.busy ? 409 : result.error ? 503 : result.ok ? 200 : 502
  return Response.json(result, { status })
}
