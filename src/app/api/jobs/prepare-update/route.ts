import { after } from 'next/server'
import { NEWS_SCAN_ACTOR_ID } from '@/db/schema'
import { dbErrorCode, friendlyDbError } from '@/server/admin/errors'
import { advancePreparation, PREPARE_CHUNK_MS, PrepareRefused, startPreparation } from '@/server/admin/prepared-updates'
import { parseGivenUrls } from '@/server/admin/update-proposal'
import { authorizedJob } from '@/server/jobs/auth'
import { scanClientFromEnv } from '@/server/jobs/news/scan'

export const dynamic = 'force-dynamic'
// A call answers within about 80 s (Cloudflare cuts a proxied request at 100 s); the rewrite runs after the response, within this limit.
export const maxDuration = 300

/**
 * Prepares an update of a published record, live or unpublished
 * (src/server/admin/prepared-updates.ts; DECISIONS.md, item 100), as the news
 * scan's account: `?id=US-2026-0012`, and optionally `&urls=` with up to five
 * article addresses, separated by commas, for it to read as well. Call it
 * again and again until it answers `"next": "done"`; each call carries on
 * where the last stopped ("wait": another call or the rewrite is working on
 * it, so call again in about 15 seconds). Once ready, it answers so, and the
 * editor reads and votes on it at `page`. `&restart=1` sets the open one aside
 * and prepares it again. Nothing in the record changes until an editor
 * approves it. Answers 400 for a bad id or address, 404 for an unknown
 * record, 409 for one that cannot have one, 503 without a model, and 502 if
 * it stopped.
 */
export async function GET(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  const started = Date.now()
  const params = new URL(request.url).searchParams
  const id = (params.get('id') ?? '').trim()
  if (!/^(US|DEMO)-\d{4}-\d{4,}$/.test(id)) return Response.json({ ok: false, error: 'Give the record’s id, as in ?id=US-2026-0012.' }, { status: 400 })
  const given = parseGivenUrls(params.get('urls'))
  if (given.problems.length) return Response.json({ ok: false, error: given.problems.join(' ') }, { status: 400 })
  const client = scanClientFromEnv(process.env, 'prepare-update')
  try {
    const p = await startPreparation(NEWS_SCAN_ACTOR_ID, id, { urls: given.urls, restart: params.get('restart') === '1', client })
    const out = await advancePreparation(p.id, { client, deadline: started + PREPARE_CHUNK_MS, background: (task) => after(task) })
    return Response.json({ ok: out.status !== 'failed', ...out }, { status: out.status === 'failed' ? 502 : 200 })
  } catch (err) {
    if (err instanceof PrepareRefused) return Response.json({ ok: false, error: err.message }, { status: err.status })
    if (dbErrorCode(err)?.startsWith('update_')) return Response.json({ ok: false, error: friendlyDbError(err) }, { status: 409 })
    console.error('[prepare-update]', err)
    return Response.json({ ok: false, error: 'The preparation stopped on an error; see the server log. Call again to carry on.' }, { status: 502 })
  }
}
