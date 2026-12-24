'use server'

import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { after } from 'next/server'
import { z } from 'zod'
import type { ActionState } from '@/components/admin/ActionForm'
import { combineRecords, dismissPair, type CombineResult } from '@/server/admin/combine'
import { friendlyDbError } from '@/server/admin/errors'
import { WorkflowError } from '@/server/admin/incidents'
import { separateRecords } from '@/server/admin/separate'
import { requireUser } from '@/server/admin/session'
import { archivePending } from '@/server/jobs/archive'

function fail(err: unknown): ActionState {
  if (err instanceof WorkflowError) return { error: err.message }
  if (err instanceof z.ZodError) return { error: err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' ') }
  return { error: friendlyDbError(err) }
}
const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim()

/** Approve, on the combine page: see combineRecords(). Senior editors only (in one-editor mode, the only editor is one). */
export async function combineAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requireUser('senior_editor')
  const keep = str(fd, 'keep')
  const retire = str(fd, 'retire')
  const by = str(fd, 'by')
  let out: CombineResult
  try {
    out = await combineRecords(me, keep, retire, {
      fingerprint: str(fd, 'fingerprint'),
      text: by ? { title: String(fd.get('title') ?? ''), summary: String(fd.get('summary') ?? ''), by } : null,
    })
  } catch (err) {
    return fail(err)
  }
  if (out.newSourceIds.length) after(() => archivePending({ ids: out.newSourceIds }).catch((e) => console.error('[archive]', (e as Error).message)))
  revalidatePath('/admin/leads')
  revalidatePath(`/admin/incidents/${keep}`)
  revalidatePath(`/admin/incidents/${retire}`)
  if (out.result === 'stopped') redirect(`/admin/incidents/${keep}?done=combine_stopped&step=${out.step}&why=${encodeURIComponent(out.why ?? '')}&other=${retire}`)
  redirect(`/admin/incidents/${keep}?done=${out.result === 'submitted' ? 'combine_submitted' : 'combined'}&other=${retire}`)
}

/**
 * "Combined by mistake", on the kept record's page: the record combined into it is published again
 * as it was, and the kept one as it was before: see separateRecords(). Senior editors only, in
 * one-editor mode for now.
 */
export async function separateAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requireUser('senior_editor')
  const keep = str(fd, 'keep')
  const retire = str(fd, 'retire')
  try {
    await separateRecords(me, keep, [retire], { via: 'separated on the record page' })
  } catch (err) {
    return fail(err)
  }
  revalidatePath('/admin/leads')
  revalidatePath(`/admin/incidents/${keep}`)
  revalidatePath(`/admin/incidents/${retire}`)
  redirect(`/admin/incidents/${keep}?done=separated&other=${retire}`)
}

/** "Not the same incident": the pair is remembered and not proposed again. */
export async function dismissPairAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requireUser('senior_editor')
  const a = str(fd, 'a')
  const b = str(fd, 'b')
  try {
    await dismissPair(me, a, b, str(fd, 'note'))
  } catch (err) {
    return fail(err)
  }
  revalidatePath('/admin/leads')
  revalidatePath(`/admin/incidents/${a}`)
  revalidatePath(`/admin/incidents/${b}`)
  redirect(str(fd, 'back') === 'leads' ? '/admin/leads?done=not_same' : `/admin/incidents/${a}?done=not_same&other=${b}`)
}
