import { authorizedJob } from '@/server/jobs/auth'
import { publishResearchLeads } from '@/server/jobs/research/publish'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Leads looked at in one call, when `limit` is not given; at most MAX_LIMIT. */
const DEFAULT_LIMIT = 25
const MAX_LIMIT = 100
const LEAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Publishes the open research leads whose record is independently reported
 * (V2) or confirmed by authorities (V3) and passes every check
 * (src/server/jobs/research/publish.ts, DECISIONS.md item 108), without any
 * source whose title or address names someone when the rest pass without it
 * (item 117); the rest stay in the leads inbox for the owner's vote. A POST; `?dry=1` works out the same
 * and changes nothing; `?limit=` the leads to look at (default 25); `?after=`
 * the lead to go on after (the last call's `next`); `?leads=` (ids, comma
 * separated, at most 100) only those leads, as a dry run listed them, once an
 * editor has read the records it would publish. No model is called; the pages
 * of a V2 record's news sources are read again, so a call stops taking on
 * leads after 40 seconds and says where to go on.
 */
export async function POST(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  const params = new URL(request.url).searchParams
  const dryRun = params.get('dry') === '1'
  const n = Number(params.get('limit') ?? DEFAULT_LIMIT)
  const limit = Number.isSafeInteger(n) && n > 0 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT
  const after = params.get('after')
  if (after !== null && !LEAD_ID.test(after)) return Response.json({ job: 'research-publish', ok: false, error: '`after` is not a lead id.' }, { status: 400 })
  const listed = params.get('leads')
  const leadIds = listed === null ? undefined : listed.split(',').map((x) => x.trim()).filter(Boolean)
  if (leadIds && (!leadIds.length || leadIds.length > MAX_LIMIT || !leadIds.every((x) => LEAD_ID.test(x)))) {
    return Response.json({ job: 'research-publish', ok: false, error: `\`leads\` is not a list of at most ${MAX_LIMIT} lead ids.` }, { status: 400 })
  }
  const result = await publishResearchLeads({ dryRun, limit: leadIds ? Math.max(limit, leadIds.length) : limit, after, leadIds, deadline: Date.now() + 40_000 })
  console.info(`[research-publish] ${dryRun ? 'dry run: ' : ''}${result.published.length} published, ${result.held.length} held of ${result.considered}`)
  return Response.json({ job: 'research-publish', ok: true, ...result })
}
