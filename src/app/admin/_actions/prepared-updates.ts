'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { after } from 'next/server'
import { z } from 'zod'
import type { ActionState } from '@/components/admin/ActionForm'
import { friendlyDbError } from '@/server/admin/errors'
import { WorkflowError } from '@/server/admin/incidents'
import {
  advancePreparation,
  approveUpdate,
  discardUpdate,
  PrepareRefused,
  startPreparation,
  updatePage,
  type PrepareOutcome,
  type UpdateVoteResult,
} from '@/server/admin/prepared-updates'
import { requireUser } from '@/server/admin/session'
import { parseGivenUrls } from '@/server/admin/update-proposal'
import { archivePending } from '@/server/jobs/archive'
import { scanClientFromEnv } from '@/server/jobs/news/scan'

function fail(err: unknown): ActionState {
  if (err instanceof WorkflowError || err instanceof PrepareRefused) return { error: err.message }
  if (err instanceof z.ZodError) return { error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' ') }
  return { error: friendlyDbError(err) }
}
const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim()
const recordId = (fd: FormData) => {
  const id = str(fd, 'id')
  if (!/^(US|DEMO)-\d{4}-\d{4,}$/.test(id)) throw new WorkflowError('Record not found.')
  return id
}

/**
 * "Prepare an update", on the record's page: starts the preparation (or finds
 * the one already under way) and does its first part; the update's page
 * carries on while it is open. Any editor.
 */
export async function prepareUpdateAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requireUser('editor')
  let id: string
  try {
    id = recordId(fd)
    const given = parseGivenUrls(str(fd, 'urls'))
    if (given.problems.length) return { error: given.problems.join(' ') }
    const client = scanClientFromEnv(process.env, 'prepare-update')
    const p = await startPreparation(me.id, id, { urls: given.urls, restart: str(fd, 'restart') === '1', client })
    await advancePreparation(p.id, { client, background: (task) => after(task) })
  } catch (err) {
    return fail(err)
  }
  revalidatePath(`/admin/incidents/${id}`)
  redirect(updatePage(id))
}

/** One more part of a preparation, from its page (the Continue button, or the page itself while it is open). */
export async function continueUpdate(incidentId: string, proposalId: string): Promise<{ ok: true; outcome: PrepareOutcome } | { ok: false; error: string }> {
  await requireUser('editor')
  try {
    const outcome = await advancePreparation(proposalId, { client: scanClientFromEnv(process.env, 'prepare-update'), background: (task) => after(task) })
    if (outcome.incidentId !== incidentId) return { ok: false, error: 'Prepared update not found.' }
    return { ok: true, outcome }
  } catch (err) {
    return { ok: false, error: fail(err).error ?? 'The preparation stopped on an error.' }
  }
}

export async function continueUpdateAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const res = await continueUpdate(str(fd, 'id'), str(fd, 'proposal'))
  if (!res.ok) return { error: res.error }
  revalidatePath(updatePage(res.outcome.incidentId))
  return { ok: true, message: res.outcome.message }
}

/** Approve, on the update's page: see approveUpdate(). */
export async function approveUpdateAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requireUser('editor')
  let out: UpdateVoteResult
  try {
    out = await approveUpdate(me, recordId(fd), str(fd, 'proposal'), str(fd, 'fingerprint'))
  } catch (err) {
    return fail(err)
  }
  if (out.newSourceIds.length) after(() => archivePending({ ids: out.newSourceIds }).catch((e) => console.error('[archive]', (e as Error).message)))
  revalidatePath('/admin/leads')
  revalidatePath(`/admin/incidents/${out.id}`)
  if (out.result === 'stopped') redirect(`/admin/incidents/${out.id}?done=update_stopped&step=${out.step}&why=${encodeURIComponent(out.why ?? '')}`)
  redirect(`/admin/incidents/${out.id}?done=${out.result === 'submitted' ? 'update_submitted' : out.wasLive ? 'update_published' : 'update_republished'}`)
}

/** Discard, on the update's page: kept with the note; the record does not change. */
export async function discardUpdateAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requireUser('editor')
  let id: string
  try {
    id = recordId(fd)
    await discardUpdate(me, id, str(fd, 'proposal'), str(fd, 'note'))
  } catch (err) {
    return fail(err)
  }
  revalidatePath('/admin/leads')
  revalidatePath(`/admin/incidents/${id}`)
  redirect(`/admin/incidents/${id}?done=update_discarded`)
}
