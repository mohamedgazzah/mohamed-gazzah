import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/admin/ActionForm'
import { IncidentView } from '@/components/IncidentView'
import { REVIEW_CHECKLIST, WORKFLOW_STATUS_META } from '@/db/enums'
import { draftToView } from '@/lib/draft-view'
import { formatDate, formatDateRange, formatPlace, plural, todayIso } from '@/lib/format'
import { incidentPath } from '@/lib/slug'
import { stateByFips } from '@/lib/states'
import { caseOptions } from '@/server/admin/cases'
import { combineView, pairWhy, type CombineSideView, type CombineView } from '@/server/admin/combine'
import { WorkflowError } from '@/server/admin/incidents'
import { requireUser } from '@/server/admin/session'
import { combineAction, dismissPairAction } from '../../../../../_actions/combine'

export const metadata = { title: 'Combine records' }

/**
 * Two published records of one incident, combined in one vote (DECISIONS.md,
 * item 99): the two records, the combined record field by field and as it
 * will read, and Approve or "Not the same incident". Senior editors only; in
 * one-editor mode, the only editor (who is one).
 */
export default async function CombinePage(props: PageProps<'/admin/incidents/[id]/combine/[other]'>) {
  const me = await requireUser('senior_editor')
  const { id, other } = await props.params
  let view: CombineView
  try {
    view = await combineView(me, id, other)
  } catch (err) {
    if (err instanceof WorkflowError) notFound()
    throw err
  }
  const { keep, retire, state } = view
  const cases = view.combined?.caseIds.length ? await caseOptions() : []

  return (
    <>
      <p className="text-sm">
        <Link href="/admin/leads">Leads inbox</Link> · <Link href={`/admin/incidents/${keep.id}`}>{keep.id}</Link> ·{' '}
        <Link href={`/admin/incidents/${retire.id}`}>{retire.id}</Link>
      </p>
      <h1 className="mt-1 text-2xl">
        Combine {retire.id} into {keep.id}
      </h1>
      <p className="mt-1 text-base">
        {pairWhy(view.match)}{' '}
        {state.kind === 'proposal' ? (
          <Link href={`/admin/incidents/${retire.id}/combine/${keep.id}`} className="whitespace-nowrap">
            Keep {retire.id} instead
          </Link>
        ) : null}
      </p>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-4">
          <section aria-labelledby="pair-h" className="card p-4 sm:p-6">
            <h2 id="pair-h" className="text-xl">
              The two records
            </h2>
            <div className="mt-4 grid gap-6 md:grid-cols-2">
              <RecordBox side={keep} role="Kept" />
              <RecordBox side={retire} role={state.kind === 'combined' ? 'Combined into it' : 'To combine into it'} />
            </div>
          </section>

          {state.kind === 'proposal' && view.combined && view.text ? (
            <>
              <section aria-labelledby="combined-h" className="card p-4 sm:p-6">
                <h2 id="combined-h" className="text-xl">
                  The combined record
                </h2>
                <p className="hint mt-1">
                  {view.text.by === 'claude'
                    ? `Title and summary rewritten by Claude (${view.text.model}) from both records, and checked: every sentence cites its sources, and it names no one.`
                    : view.text.reason}{' '}
                  Every other field is combined by fixed rules, and {keep.id}’s sources keep their numbers.
                </p>
                {view.merged?.notes.length ? (
                  <ul className="mt-3 list-disc ps-5 text-base">
                    {view.merged.notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                ) : null}
                <p className="hint mt-4">{keep.id} as it will read once combined:</p>
                <div className="mt-2">
                  <IncidentView data={{ ...draftToView(view.combined, cases), combined: [{ id: retire.id, date: todayIso() }] }} preview />
                </div>
              </section>
              <FieldTable view={view} />
            </>
          ) : null}

          {(state.kind === 'in_progress' || state.kind === 'ready') && view.combined ? (
            <section aria-labelledby="combined-h" className="card p-4 sm:p-6">
              <h2 id="combined-h" className="text-xl">
                {state.kind === 'ready' ? `${keep.id} as published` : `The combined record, saved as ${keep.id}’s working copy`}
              </h2>
              <div className="mt-4">
                <IncidentView data={{ ...draftToView(view.combined, cases), combined: [{ id: retire.id, date: todayIso() }] }} preview />
              </div>
            </section>
          ) : null}
        </div>

        <aside aria-labelledby="vote-h" className="card h-fit space-y-4 p-4 xl:sticky xl:top-4">
          <h2 id="vote-h" className="text-xl">
            Your vote
          </h2>
          <Vote view={view} />
        </aside>
      </div>
    </>
  )
}

function RecordBox({ side, role }: { side: CombineSideView; role: string }) {
  const d = side.draft
  const state = stateByFips(d.stateFips)
  return (
    <div className="min-w-0 border-t-2 border-accent pt-3">
      <p className="text-sm text-muted">{role}</p>
      <h3 className="mt-1 text-lg">
        <Link href={`/admin/incidents/${side.id}`}>{side.id}</Link> — {d.title}
      </h3>
      <dl className="mt-2 space-y-1 text-base">
        <div>
          <dt className="inline text-muted">Date: </dt>
          <dd className="inline">{formatDateRange(d.dateStart, d.dateEnd, d.datePrecision)}</dd>
        </div>
        <div>
          <dt className="inline text-muted">Place: </dt>
          <dd className="inline">{formatPlace(d.city, state?.code) || state?.name || 'Not set'}</dd>
        </div>
        <div>
          <dt className="inline text-muted">Sources: </dt>
          <dd className="inline">{plural(side.live?.sources.length ?? d.sources.length, 'source')}</dd>
        </div>
        <div>
          <dt className="inline text-muted">Status: </dt>
          <dd className="inline">
            {side.live ? `Published ${formatDate(side.live.publishedAt.toISOString().slice(0, 10))}` : WORKFLOW_STATUS_META[side.incident.workflowStatus].label}
            {side.unpublishedChanges ? ', with changes not yet published' : ''}
            {side.live ? (
              <>
                {' · '}
                <Link href={incidentPath(side.id, side.live.slug)} target="_blank">
                  Public page
                </Link>
              </>
            ) : null}
          </dd>
        </div>
      </dl>
      <p className="mt-2 text-base">{d.summary}</p>
    </div>
  )
}

function FieldTable({ view }: { view: CombineView }) {
  return (
    <section aria-labelledby="fields-h" className="card p-4 sm:p-6">
      <h2 id="fields-h" className="text-xl">
        Field by field
      </h2>
      <p className="hint mt-1">Fields the combination changes in {view.keep.id} are marked.</p>
      <div className="table-scroll mt-3" role="region" aria-label="The two records and the combined record, field by field" tabIndex={0}>
        {/* Fixed columns: the three versions share the width (the combined one is never pushed out of view); a phone scrolls the table. */}
        <table className="data-table min-w-[44rem] table-fixed">
          <caption className="sr-only">Each field in the two records and in the combined record</caption>
          <colgroup>
            <col className="w-36" />
            <col />
            <col />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Field</th>
              <th scope="col">{view.keep.id}</th>
              <th scope="col">{view.retire.id}</th>
              <th scope="col">Combined</th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((r) => (
              <tr key={r.label}>
                <th scope="row">{r.label}</th>
                <td className="break-words">{r.keep}</td>
                <td className="break-words">{r.retire}</td>
                <td className="break-words">
                  {r.changed ? (
                    <>
                      <span className="font-semibold">{r.combined}</span> <span className="text-sm text-accent">Changed</span>
                    </>
                  ) : (
                    r.combined
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function Vote({ view }: { view: CombineView }) {
  const { keep, retire, state, oneEditor } = view
  if (state.kind === 'combined') {
    return (
      <p className="text-base">
        Already combined: {retire.id}’s address leads to <Link href={`/admin/incidents/${keep.id}`}>{keep.id}</Link>.
      </p>
    )
  }
  if (state.kind === 'unavailable' || view.blockers.length) {
    return (
      <div className="text-base">
        <p className="font-semibold">These records can’t be combined as they are:</p>
        <ul className="list-disc ps-5">
          {view.blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      </div>
    )
  }

  // The vote is the review when the only editor approves a combined revision that is then published.
  const voteIsReview = oneEditor && (state.kind === 'proposal' || (state.kind === 'in_progress' && state.status !== 'approved'))
  let approveText: string
  if (state.kind === 'ready') {
    approveText = `${keep.id}’s published version already includes ${retire.id}. Approve retires ${retire.id}: it is unpublished, and its address leads to ${keep.id}.`
  } else if (state.kind === 'in_progress') {
    const status = WORKFLOW_STATUS_META[state.status].label.toLowerCase()
    approveText = oneEditor
      ? `The combined record is saved (${status}). Approve publishes it and retires ${retire.id}. You are the only editor, so your vote is its review (one-editor mode).`
      : state.status === 'approved'
        ? `The combined record is saved and approved. Approve publishes it and retires ${retire.id}.`
        : `The combined record is saved (${status}). A second editor must approve it in the review queue; then approve here again to publish it and retire ${retire.id}.`
  } else {
    approveText = oneEditor
      ? `Approve saves the combined record as ${keep.id}’s next revision, publishes it with the note “Combined with ${retire.id}, which described the same incident.”, and retires ${retire.id}: it is unpublished, and its address leads to ${keep.id}. You are the only editor, so your vote is its review (one-editor mode).`
      : `Approve saves the combined record as ${keep.id}’s next revision and sends it to the review queue. Once a second editor approves it there, approve here again to publish it and retire ${retire.id}.`
  }
  const canApprove = state.kind === 'ready' || state.kind === 'proposal' || (state.kind === 'in_progress' && (oneEditor || state.status === 'approved'))

  return (
    <>
      {view.warnings.length ? (
        <ul className="list-disc ps-5 text-base">
          {view.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      <div className="space-y-3">
        <p className="text-base">{approveText}</p>
        {voteIsReview ? (
          <div className="text-base">
            <p className="font-semibold">Approving confirms that:</p>
            <ul className="list-disc ps-5">
              {REVIEW_CHECKLIST.map((c) => (
                <li key={c.key}>{c.label}</li>
              ))}
            </ul>
            <p className="hint mt-1">Your vote is recorded as the review, with each of these checked.</p>
          </div>
        ) : null}
        {canApprove ? (
          <ActionForm action={combineAction} submitLabel="Approve" pendingLabel="Combining…" className="space-y-2">
            <input type="hidden" name="keep" value={keep.id} />
            <input type="hidden" name="retire" value={retire.id} />
            <input type="hidden" name="fingerprint" value={view.fingerprint} />
            {state.kind === 'proposal' && view.text ? (
              <>
                <input type="hidden" name="title" value={view.text.title} />
                <input type="hidden" name="summary" value={view.text.summary} />
                <input type="hidden" name="by" value={view.text.by} />
              </>
            ) : null}
          </ActionForm>
        ) : null}
      </div>
      {state.kind === 'proposal' ? (
        <ActionForm action={dismissPairAction} submitLabel="Not the same incident" pendingLabel="Saving…" buttonClassName="btn btn-secondary" className="space-y-2">
          <input type="hidden" name="a" value={keep.id} />
          <input type="hidden" name="b" value={retire.id} />
          <div>
            <label htmlFor="dismiss-note" className="label">
              Note (optional)
            </label>
            <input id="dismiss-note" name="note" maxLength={300} className="control" aria-describedby="dismiss-hint" />
            <p id="dismiss-hint" className="hint mt-1">
              Both records stay as they are, and this pair is not proposed again.
            </p>
          </div>
        </ActionForm>
      ) : null}
    </>
  )
}
