import { eq } from 'drizzle-orm'
import { adminDb } from '@/db/admin'
import { users } from '@/db/schema'
import { dbErrorCode, friendlyDbError } from '@/server/admin/errors'
import { soleEditorId, WorkflowError } from '@/server/admin/incidents'
import { approveUpdate, latestProposal, proposalFingerprint } from '@/server/admin/prepared-updates'
import { separateRecords } from '@/server/admin/separate'
import { authorizedJob } from '@/server/jobs/auth'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * One-off, December 23, 2026, removed once it has run (DECISIONS.md, item 101).
 * The owner, the only editor, asked for two things to be put right without
 * their vote or clicks, as their account:
 *
 *   1. US-2026-0004 (Urbana, Illinois) and US-2026-0005 (Dearborn Heights,
 *      Michigan) were combined into US-2026-0002 (Coachella, California) by
 *      mistake. They are separated: US-2026-0002 goes back to what it was
 *      before (revision 2), and both are published again as they were.
 *   2. The prepared update of US-2026-0006 that the owner approved on its page
 *      had not gone through. That same proposal, and only it, is approved.
 *
 * Every reason, review comment and audit entry says it was done by Claude at
 * the owner's request. Running it again does nothing twice.
 */
const VIA = 'recorded by Claude at the owner’s request on December 23, 2026: the owner said they had approved it on its page, and the vote had not been recorded'
const KEEP = 'US-2026-0002'
const RETIRED = ['US-2026-0004', 'US-2026-0005']
const UPDATE_RECORD = 'US-2026-0006'
const UPDATE_PROPOSAL = 'ff961305-c751-4f5f-9d69-3e68888c54f7'

export async function GET(request: Request) {
  if (!authorizedJob(request)) return new Response('Unauthorized', { status: 401 })
  const ownerId = await soleEditorId()
  if (!ownerId) return Response.json({ ok: false, error: 'Not in one-editor mode.' }, { status: 409 })
  const [owner] = await adminDb()
    .select({ id: users.id, email: users.email, displayName: users.displayName, role: users.role, mustChangePassword: users.mustChangePassword, totpEnabledAt: users.totpEnabledAt })
    .from(users)
    .where(eq(users.id, ownerId))
  if (!owner) return Response.json({ ok: false, error: 'The only editor was not found.' }, { status: 409 })

  const out: Record<string, unknown> = {}
  const fail = (err: unknown) => {
    if (err instanceof WorkflowError) return err.message
    if (dbErrorCode(err)) return friendlyDbError(err)
    console.error('[owner-fix]', err)
    return 'Stopped on an error; see the server log.'
  }

  try {
    out.separated = await separateRecords(owner, KEEP, RETIRED, { via: `separated by Claude at the owner’s request on December 23, 2026` })
  } catch (err) {
    out.separated = { error: fail(err) }
  }

  try {
    const p = await latestProposal(UPDATE_RECORD)
    if (!p || p.id !== UPDATE_PROPOSAL) out.update = { error: `The prepared update of ${UPDATE_RECORD} is not the one the owner approved.` }
    else if (p.status === 'approved') out.update = { already: 'approved', savedRevision: p.savedRevision }
    else {
      const fp = proposalFingerprint(p)
      out.update = fp ? await approveUpdate(owner, UPDATE_RECORD, p.id, fp, { via: VIA }) : { error: `The prepared update is ${p.status}, not ready.` }
    }
  } catch (err) {
    out.update = { error: fail(err) }
  }

  const ok = !Object.values(out).some((v) => v && typeof v === 'object' && 'error' in v)
  return Response.json({ ok, ...out }, { status: ok ? 200 : 502 })
}
