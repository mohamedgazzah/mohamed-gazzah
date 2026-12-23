import 'server-only'
import { SITE } from '@/lib/site'

/**
 * Starts the sort of the inbox now (the news-sort job, src/app/api/jobs/news-sort),
 * in a function of its own with its own five minutes, as a scheduler would:
 * the job answers at once and sorts after its answer, and only if a lead was
 * made since the last sort (DECISIONS.md, item 104). Called after a pass that
 * made a lead, so that its leads are sorted the same morning, not the next.
 * Never throws: false when it could not be started (the morning's first pass
 * sorts what is left).
 */
export async function startSort(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  try {
    const res = await fetchImpl(`${SITE.url}/api/jobs/news-sort`, { headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(20_000) })
    if (res.status !== 202) console.warn(`[news-sort] not started: HTTP ${res.status}`)
    return res.status === 202
  } catch (e) {
    console.warn(`[news-sort] not started: ${(e as Error).message}`)
    return false
  }
}
