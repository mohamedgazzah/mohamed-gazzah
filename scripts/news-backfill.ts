/**
 * Run the one-time backfill of past news from the command line, chunk after
 * chunk until it is done (or a chunk fails):
 *   npm run news:backfill            # a new run covers the last 90 days
 *   npm run news:backfill -- 30      # or the last 30
 * Uses DATABASE_URL and ANTHROPIC_API_KEY from .env. The same chunks run from
 * /api/jobs/news-backfill (docs/DEPLOY.md, step 8.5.9).
 */
import { loadEnv } from './lib/env'

loadEnv()
const { runBackfillChunk } = await import('@/server/jobs/news/backfill')
const days = Number(process.argv[2] ?? '') || undefined
for (let chunk = 1; ; chunk++) {
  const res = await runBackfillChunk({ days })
  console.log(`chunk ${chunk}: ${res.phase}${res.done ? ' (done)' : ''}`, JSON.stringify(res.chunk), JSON.stringify(res.totals))
  if (res.busy) {
    await new Promise((r) => setTimeout(r, 60_000))
    continue
  }
  if (!res.ok || res.done) {
    if (res.error || res.aiError) console.error(res.error ?? res.aiError)
    process.exit(res.ok ? 0 : 1)
  }
}
