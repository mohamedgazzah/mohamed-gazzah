import { authorizedJob } from '@/server/jobs/auth'
import { importResearch, MAX_RESEARCH_INCIDENTS, ResearchImportSchema } from '@/server/jobs/research/import'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Files incidents found by research as leads for the editors to vote on
 * (src/server/jobs/research/import.ts, DECISIONS.md item 107): a POST of
 * `{ "incidents": [...] }`, at most MAX_RESEARCH_INCIDENTS at a time, each with
 * its sources read in full and checked. An incident marked `add_to_lead` adds
 * its new sources to the open research lead that holds its key, and a source of
 * it marked `revise`, one that lead holds already, read again, takes the place of
 * the reading held while no person has acted on the lead (item 118). `?dry=1`
 * works out the same and changes nothing. Nothing is published and no model is
 * called.
 */
export async function POST(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ job: 'research-import', ok: false, error: 'The body is not JSON.' }, { status: 400 })
  }
  const parsed = ResearchImportSchema.safeParse(body)
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 20).map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`)
    return Response.json({ job: 'research-import', ok: false, error: `Not a valid import (at most ${MAX_RESEARCH_INCIDENTS} incidents).`, issues }, { status: 400 })
  }
  const dryRun = new URL(request.url).searchParams.get('dry') === '1'
  const result = await importResearch(parsed.data.incidents, { now: new Date(), dryRun })
  console.info(`[research-import] ${dryRun ? 'dry run: ' : ''}${result.created.length} leads, ${result.added.length} with further sources or sources read again, ${result.skipped.length} skipped`)
  return Response.json({ job: 'research-import', ok: true, ...result })
}
