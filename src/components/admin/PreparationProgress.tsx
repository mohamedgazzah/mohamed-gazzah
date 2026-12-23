'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { continueUpdate, continueUpdateAction } from '@/app/admin/_actions/prepared-updates'
import { ActionForm } from './ActionForm'

/** While another call or the rewrite is working on it, the page asks again after this long. */
const WAIT_MS = 15_000

/**
 * A prepared update being prepared: it carries on by itself, one part after
 * another, while the page is open (each part answers within about 80
 * seconds), or with the Continue button. The page is refreshed after each
 * part, so what it shows is what was saved.
 */
export function PreparationProgress({ incidentId, proposalId, next, message }: { incidentId: string; proposalId: string; next: 'continue' | 'wait' | 'done'; message: string }) {
  const router = useRouter()
  const [auto, setAuto] = useState(true)
  const [status, setStatus] = useState(message)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [round, setRound] = useState(0)
  const nextRef = useRef(next)
  nextRef.current = next

  useEffect(() => setStatus(message), [message])

  useEffect(() => {
    if (!auto || nextRef.current === 'done') return
    let cancelled = false
    const timer = setTimeout(
      async () => {
        setBusy(true)
        const res = await continueUpdate(incidentId, proposalId).catch((e: unknown) => ({ ok: false as const, error: (e as Error).message || 'The page could not reach the server.' }))
        setBusy(false)
        if (cancelled) return
        if (!res.ok) {
          setError(res.error)
          setAuto(false)
          return
        }
        setError(null)
        setStatus(res.outcome.message)
        nextRef.current = res.outcome.next
        router.refresh()
        if (res.outcome.next !== 'done') setRound((r) => r + 1)
      },
      round === 0 && next === 'continue' ? 500 : nextRef.current === 'wait' ? WAIT_MS : 1_000,
    )
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // Each round schedules the next: `round` is what moves it on (`next` is read through its ref).
  }, [auto, round, incidentId, proposalId, next, router])

  return (
    <div className="space-y-3">
      <p role="status" aria-live="polite" className="text-base">
        {status}
        {busy ? ' Working on it…' : ''}
      </p>
      {error ? (
        <p role="alert" className="field-error">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-start gap-4">
        <ActionForm action={continueUpdateAction} submitLabel="Continue" pendingLabel="Working…" className="space-y-2" buttonClassName="btn btn-secondary">
          <input type="hidden" name="id" value={incidentId} />
          <input type="hidden" name="proposal" value={proposalId} />
        </ActionForm>
        <button type="button" className="btn btn-secondary" aria-pressed={auto} onClick={() => setAuto((a) => !a)}>
          {auto ? 'Stop continuing by itself' : 'Continue by itself'}
        </button>
      </div>
      <p className="hint">
        {auto
          ? 'It carries on by itself while this page is open, one part at a time; the job (/api/jobs/prepare-update) can carry it on as well.'
          : 'Paused on this page. Continue does the next part; the job (/api/jobs/prepare-update) can carry it on as well.'}
      </p>
    </div>
  )
}
