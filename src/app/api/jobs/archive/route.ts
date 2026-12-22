import { authorizedJob } from '@/server/jobs/auth'
import { archivePending } from '@/server/jobs/archive'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  // Answers within 50 s: Vercel stops it at 60, and a call through Cloudflare must answer within 100.
  const result = await archivePending({ limit: 25, deadline: Date.now() + 50_000 })
  return Response.json({ ok: true, job: 'archive', ...result })
}
