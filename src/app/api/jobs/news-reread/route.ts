import { after } from 'next/server'
import { authorizedJob } from '@/server/jobs/auth'
import { DEFAULT_SCAN_MODEL } from '@/server/jobs/news/assess'
import { hasListPrices } from '@/server/jobs/news/cost'
import { MAX_READS, rereadLeads } from '@/server/jobs/news/reread'
import { scanClientFromEnv } from '@/server/jobs/news/scan'
import { TRIAL_MAX, searchTrial } from '@/server/jobs/news/search-trial'
import { searchClientFromEnv } from '@/server/jobs/news/websearch'

export const dynamic = 'force-dynamic'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DOMAIN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i
// Five minutes: GDELT is asked once every eight seconds or more, and each article found is read by the model.
export const maxDuration = 300

/**
 * Reads again in full, at a pace GDELT allows, articles of the open leads the
 * scan read from their headline only (src/server/jobs/news/reread.ts). It
 * answers at once (202) and works after the answer, for about four and a half
 * minutes, so a call through Cloudflare, which cuts a request at 100 s, is not
 * cut; each run's outcome is in the audit log (inbox.reread). Called again, it
 * goes on with the articles left.
 * - `?dry=1` answers with what would be looked up, by lead, and how many
 *   articles wait to be looked up again later, and changes nothing.
 * - `?max=N` reads N articles at most in this run (MAX_READS by default).
 * - `?trial=1&ids=a,b` tries the web search lookup (DECISIONS.md, item 105)
 *   on those articles (TRIAL_MAX at most) and answers with what it found,
 *   read and cost, changing nothing. `&model=` has another model search, one
 *   whose list prices are known (src/server/jobs/news/cost.ts); the scan's
 *   searches otherwise. `&domains=` gives each article's outlet domain, in the
 *   order of the ids (empty for none): its search is then of that site only.
 */
export async function GET(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  const client = scanClientFromEnv()
  if (!client) return Response.json({ job: 'news-reread', ok: false, error: 'No model is configured (ANTHROPIC_API_KEY).' }, { status: 503 })
  const params = new URL(request.url).searchParams
  const model = process.env.NEWS_SCAN_MODEL ?? DEFAULT_SCAN_MODEL
  const max = params.get('max') === null ? MAX_READS : Number(params.get('max'))
  if (!Number.isSafeInteger(max) || max < 1 || max > 200) return Response.json({ job: 'news-reread', ok: false, error: 'max takes a whole number from 1 to 200.' }, { status: 400 })
  const start = Date.now()
  if (params.get('trial') === '1') {
    const search = searchClientFromEnv()
    if (!search) return Response.json({ job: 'news-reread', ok: false, error: 'No model is configured (ANTHROPIC_API_KEY).' }, { status: 503 })
    const ids = (params.get('ids') ?? '').split(',').filter(Boolean)
    if (!ids.length || ids.length > TRIAL_MAX || !ids.every((id) => UUID.test(id)))
      return Response.json({ job: 'news-reread', ok: false, error: `ids takes 1 to ${TRIAL_MAX} article ids, separated by commas.` }, { status: 400 })
    const asked = params.get('model')
    if (asked !== null && !hasListPrices(asked))
      return Response.json({ job: 'news-reread', ok: false, error: 'model takes a model whose list prices are known (src/server/jobs/news/cost.ts).' }, { status: 400 })
    const searcher = asked ?? model
    const given = params.get('domains')?.split(',').map((d) => d.trim().toLowerCase())
    if (given && (given.length !== ids.length || !given.every((d) => d === '' || DOMAIN.test(d))))
      return Response.json({ job: 'news-reread', ok: false, error: 'domains takes one domain or nothing for each id, in their order, separated by commas.' }, { status: 400 })
    const domains = given ? Object.fromEntries(ids.flatMap((id, i) => (given[i] ? [[id, given[i]!]] : []))) : undefined
    const r = await searchTrial({ client: search, model: searcher, ids, domains, limits: { timeoutMs: 50_000, maxRetries: 0 }, pageTimeoutMs: 12_000 })
    return Response.json({ job: 'news-reread', ok: true, trial: true, model: searcher, ...r })
  }
  const limits = { timeoutMs: 90_000, maxRetries: 0 }
  if (params.get('dry') === '1') {
    const r = await rereadLeads({ client, model, now: () => new Date(), endBy: start, limits, dryRun: true })
    return Response.json({ job: 'news-reread', ok: true, dryRun: true, leads: r.leads, queued: r.queued, later: r.later, byLead: r.byLead })
  }
  after(async () => {
    try {
      const r = await rereadLeads({ client, model, now: () => new Date(), endBy: start + 270_000, limits, maxReads: max })
      console.info(
        `[news-reread] looked up ${r.looked}, read ${r.read}, not found ${r.notFound}, no answer ${r.noAnswer}, same article ${r.sameArticle}, failed ${r.failed}, closed ${r.closed}; ${r.remaining} left now, ${r.later} later (${r.stoppedAt})${r.setupError ? `; ${r.setupError}` : ''}`,
      )
    } catch (e) {
      console.error('[news-reread]', (e as Error).message)
    }
  })
  return Response.json({ job: 'news-reread', ok: true, started: true, max, model }, { status: 202 })
}
