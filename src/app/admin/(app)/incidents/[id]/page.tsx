import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/admin/ActionForm'
import { RecordEditor } from '@/components/admin/RecordEditor'
import { StatusPill } from '@/components/admin/StatusPill'
import { RESEARCH_ACTOR_ID } from '@/db/schema'
import { autoPublishedLabel } from '@/lib/auto-publish'
import { formatDate, formatPlace, formatTimestamp } from '@/lib/format'
import { MAX_GIVEN_URLS } from '@/lib/prepared-update'
import { SINGLE_EDITOR_LABEL } from '@/lib/single-editor'
import { incidentPath } from '@/lib/slug'
import { stateByFips } from '@/lib/states'
import { caseOptions } from '@/server/admin/cases'
import { STAGE_LABEL, combinedAt, combinedFrom, orientPairs, pairWhy } from '@/server/admin/combine'
import { BLOCKER_MESSAGES, codeMessage } from '@/server/admin/errors'
import { findDuplicates, loadDraft, loadWorkflowContext, type DuplicateCandidate } from '@/server/admin/incidents'
import { can } from '@/server/admin/permissions'
import { latestProposal, outcomeOf, updatePage, type UpdateProposal } from '@/server/admin/prepared-updates'
import { requireUser } from '@/server/admin/session'
import { separateAction } from '../../../_actions/combine'
import { prepareUpdateAction } from '../../../_actions/prepared-updates'
import {
  excludeAction,
  publishAction,
  restoreAction,
  retryArchiveAction,
  submitAction,
  unpublishAction,
  withdrawAction,
} from '../../../_actions/records'

export const metadata = { title: 'Record' }
// Its actions carry a prepared update on in parts of about 80 seconds (src/app/admin/_actions/prepared-updates.ts), and the rewrite after the response.
export const maxDuration = 300

const DONE: Record<string, string> = {
  submitted: 'Submitted for review. A second editor will check it.',
  withdrawn: 'Withdrawn. The record is a draft again.',
  published: 'Published. The public page is updating now.',
  unpublished: 'Unpublished. The record is no longer public.',
  excluded: 'Marked as excluded, with the reason kept.',
  restored: 'Restored to draft.',
  lead_drafted: 'Drafted from the lead. Read it, fix what needs fixing, then submit it for review.',
  lead_attached: 'The lead’s article was added to this record’s working copy. Read it, then submit it for review.',
  update_published: 'Approved the prepared update and published it. The public page is updating now.',
  update_republished: 'Approved the prepared update and published the record again. The public page is back and updating now.',
  update_submitted:
    'Saved the prepared update and sent it to the review queue: a second editor must approve it before it is published. Its public change-log note is filled in below for publishing.',
  update_discarded: 'Discarded the prepared update. The record did not change; you can prepare another.',
}

/** After a vote on the combine page (src/app/admin/_actions/combine.ts), naming the other record. */
const COMBINE_DONE: Record<string, (other: string) => string> = {
  combined: (other) => `Combined. ${other} now leads to this record, and the combined record is public.`,
  separated: (other) => `Separated. ${other} is published again as it was, and this record is back to how it was before ${other} was combined into it.`,
  combine_submitted: (other) =>
    `The combined record is saved and waiting for a second editor’s review. Once they approve it, approve the combination again to publish it and retire ${other}.`,
  not_same: (other) => `Noted: ${other} is not the same incident. The pair will not be proposed again.`,
}

/** Where an approval from the leads inbox or the combine page stopped (approveLead(), combineRecords()). */
const STOPPED_AT: Record<string, string> = {
  save: 'saving the combined record',
  submit: 'submitting it for review',
  approve: 'approving it',
  publish: 'publishing it',
  retire: 'retiring the other record',
}

function stoppedMessage(step: unknown, why: unknown, where = 'in the leads inbox'): string {
  const at = (typeof step === 'string' && STOPPED_AT[step]) || 'publishing it'
  const code = typeof why === 'string' ? why : ''
  const reason =
    code === 'approval_blocked' || code === 'publish_blocked' ? 'It does not meet every publishing precondition yet: what is missing is listed under Workflow.' : (codeMessage(code) ?? 'Open the workflow below to continue.')
  return `Approved ${where}${step === 'save' ? '' : ' and saved'}, but it stopped before ${at}. ${reason}`
}

const placeLine = (d: Pick<DuplicateCandidate, 'dateStart' | 'city' | 'stateFips'>) =>
  `${formatDate(d.dateStart)}, ${formatPlace(d.city, stateByFips(d.stateFips)?.code) || stateByFips(d.stateFips)?.name || ''}`

export default async function RecordPage(props: PageProps<'/admin/incidents/[id]'>) {
  const me = await requireUser()
  const { id } = await props.params
  const sp = await props.searchParams
  const [loaded, ctx, cases] = await Promise.all([loadDraft(id), loadWorkflowContext(id), caseOptions()])
  if (!loaded || !ctx) notFound()
  const inc = ctx.incident
  const isAuthor = inc.createdBy === me.id
  const editedThisRevision = ctx.editorsOfRevision.some((e) => e.actorId === me.id)
  const canEdit = can.editAnyRecord(me.role) || (isAuthor && !inc.firstPublishedAt)
  const status = inc.workflowStatus
  const liveIsCurrent = ctx.live?.revision === inc.revision
  // One-editor mode: the only editor may review and publish their own work.
  const alone = ctx.soleEditorId === me.id
  const other = typeof sp.other === 'string' && /^(US|DEMO)-\d{4}-\d+$/.test(sp.other) ? sp.other : ''
  const done =
    sp.done === 'submitted' && alone
      ? 'Submitted for review. You are the only editor, so you can review it yourself.'
      : typeof sp.done === 'string'
        ? (DONE[sp.done] ?? (other ? COMBINE_DONE[sp.done]?.(other) : undefined))
        : undefined
  const stopped =
    sp.done === 'lead_stopped'
      ? stoppedMessage(sp.step, sp.why)
      : sp.done === 'combine_stopped'
        ? stoppedMessage(sp.step, sp.why, 'on the combine page')
        : sp.done === 'update_stopped'
          ? stoppedMessage(sp.step, sp.why, 'on the prepared update')
          : undefined
  // Combining: a record combined into another is frozen; a live one may have duplicates to combine (senior editors only),
  // in its own state: one incident happens in one place (DECISIONS.md, item 101).
  const retiredInto = inc.combinedInto
  const [retiredAt, keptFrom] = await Promise.all([retiredInto ? combinedAt(inc.id) : null, combinedFrom(inc.id)])
  const mayCombine = can.publish(me.role) && !!ctx.live && !retiredInto
  const dupes = mayCombine
    ? (await findDuplicates({ id: inc.id, dateStart: inc.dateStart, stateFips: inc.stateFips, city: inc.city, lat: inc.lat, lng: inc.lng, text: `${inc.title} ${inc.summary}` })).filter(
        (d) => d.live && d.stateFips === inc.stateFips,
      )
    : []
  const pairs = await orientPairs(
    inc.id,
    dupes.map((d) => d.id),
  )
  // A prepared update (DECISIONS.md, item 100): for a record published at least once, live or not, and not combined into another.
  const mayPrepare = can.review(me.role) && !!inc.firstPublishedAt && !retiredInto && status !== 'excluded'
  const prepared = inc.firstPublishedAt ? await latestProposal(inc.id) : null
  const preparedNote = prepared?.status === 'approved' && prepared.savedRevision === inc.revision ? prepared.publicNote : null

  return (
    <>
      <p className="text-sm">
        <Link href="/admin/incidents">All records</Link>
      </p>
      <h1 className="mt-1 text-2xl">{inc.title}</h1>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
        <span className="tabular">{inc.id}</span>
        <StatusPill status={status} live={ctx.live?.revision} auto={ctx.live?.autoPublished} />
        <span>Working revision {inc.revision}</span>
        <span>Author: {ctx.authorName}</span>
        <span>Edited this revision: {ctx.editorsOfRevision.map((e) => e.name).join(', ') || '—'}</span>
        {ctx.live ? (
          <Link href={incidentPath(inc.id, ctx.live.slug)} target="_blank">
            View public page
          </Link>
        ) : null}
      </div>
      {sp.saved ? (
        <p role="status" className="mt-3 font-semibold text-confirmed">
          Draft saved.
        </p>
      ) : null}
      {done ? (
        <p role="status" className="mt-3 font-semibold text-confirmed">
          {done}
        </p>
      ) : null}
      {stopped ? (
        <p role="alert" className="card mt-3 p-3 font-semibold">
          {stopped}
        </p>
      ) : null}
      {sp.reviewed ? (
        <p role="status" className="mt-3 font-semibold text-confirmed">
          Review recorded: {sp.reviewed === 'approved' ? 'approved' : 'returned with comments'}.
        </p>
      ) : null}
      {retiredInto ? (
        <p role="note" className="card mt-3 p-3 text-base">
          <span className="font-semibold">
            Combined into <Link href={`/admin/incidents/${retiredInto}`}>{retiredInto}</Link>
            {retiredAt ? ` on ${formatDate(retiredAt.toISOString().slice(0, 10), 'day', 'long')}` : ''}
          </span>
          , because both described the same incident. Its sources are among {retiredInto}’s, its public address leads there, and it can no longer be changed.
        </p>
      ) : null}
      {keptFrom.length ? (
        <div role="note" className="mt-3 space-y-2 text-base">
          <p>
            Combined from{' '}
            {keptFrom.map((k, i) => (
              <span key={k.id}>
                {i ? ', ' : ''}
                <Link href={`/admin/incidents/${k.id}`}>{k.id}</Link>
                {k.at ? <span className="text-muted"> ({formatDate(k.at.toISOString().slice(0, 10))})</span> : null}
              </span>
            ))}
            : {keptFrom.length === 1 ? 'it described' : 'they described'} the same incident, and {keptFrom.length === 1 ? 'its address leads' : 'their addresses lead'} here.
          </p>
          {mayCombine && alone
            ? keptFrom.map((k) => (
                <ActionForm
                  key={k.id}
                  action={separateAction}
                  submitLabel={`Separate ${k.id}: not the same incident`}
                  buttonClassName="btn btn-secondary"
                  className="space-y-2"
                  confirm={`Separate ${k.id} from ${inc.id}? ${inc.id} goes back to how it was before ${k.id} was combined into it, and both are published again as separate records.`}
                >
                  <input type="hidden" name="keep" value={inc.id} />
                  <input type="hidden" name="retire" value={k.id} />
                </ActionForm>
              ))
            : null}
        </div>
      ) : null}

      {dupes.length ? (
        <section aria-labelledby="dupes-h" className="card mt-6 space-y-3 p-4 sm:p-5">
          <h2 id="dupes-h" className="text-xl">
            Possible duplicates
          </h2>
          <p className="hint">
            Published records in the same state that may describe the same incident. Combine shows the two records and the combined one, field by field, for you to
            approve or to mark as not the same incident.
          </p>
          <ul className="space-y-3 text-base">
            {dupes.map((d) => {
              const pair = pairs.get(d.id)
              return (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-rule pt-3">
                  <span className="min-w-0">
                    <Link href={`/admin/incidents/${d.id}`}>{d.id}</Link> — {d.title}
                    <span className="block text-sm text-muted">
                      {placeLine(d)} · {pairWhy({
                        days: d.days,
                        sameState: d.stateFips === inc.stateFips,
                        sameCity: d.sameCity,
                        cityMissing: d.cityMissing ? (d.city ? inc.id : d.id) : null,
                        textScore: d.textScore,
                        km: d.km,
                      })}
                    </span>
                  </span>
                  {pair ? (
                    <Link href={`/admin/incidents/${pair.keep}/combine/${pair.retire}`} className="btn min-h-9">
                      {STAGE_LABEL[pair.stage]}
                    </Link>
                  ) : null}
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      {mayPrepare ? <PreparedUpdatePanel incidentId={inc.id} proposal={prepared} live={!!ctx.live} /> : null}

      <section aria-labelledby="wf-h" className="card mt-6 space-y-4 p-4 sm:p-5">
        <h2 id="wf-h" className="text-xl">
          Workflow
        </h2>
        {ctx.live?.autoPublished && inc.createdBy === RESEARCH_ACTOR_ID ? (
          <p className="text-base">
            <strong>Published automatically by research</strong> from the sources it cites, each read in full, with no editor’s review: it is
            independently reported or confirmed by authorities, and was published without the people charged and the statements (the editor notes
            list them). The public page says <q>{autoPublishedLabel(ctx.live.sourceTypes)}</q> To confirm it, check every fact against its sources, add
            what was left out where the sources bear it out, fix what needs fixing, save and submit it: once it is approved (by a second editor, or by
            you while you are the only editor) and published, the label goes away. If it should not be public, unpublish it.
          </p>
        ) : ctx.live?.autoPublished ? (
          <p className="text-base">
            <strong>Published automatically by the news scan</strong> from one news article, with no editor’s review. The public page says{' '}
            <q>{autoPublishedLabel(ctx.live.sourceTypes)}</q> To confirm it, check every fact against the article, fix what needs fixing (at least the
            map position), save and submit it: once it is approved (by a second editor, or by you while you are the only editor) and published, the
            label goes away. If it should not be public, unpublish it.
          </p>
        ) : null}
        {ctx.live?.singleEditorReview ? (
          <p className="text-base">
            <strong>Reviewed and published by one editor</strong> (one-editor mode): the public page says <q>{SINGLE_EDITOR_LABEL}</q> A later revision
            approved by a second editor and published replaces it.
          </p>
        ) : null}
        {ctx.live && !liveIsCurrent ? (
          <p className="text-base">
            The public page shows revision {ctx.live.revision}. Changes in revision {inc.revision} are not public until reviewed and published.
          </p>
        ) : null}
        {retiredInto ? null : ctx.blockers.length ? (
          <div>
            <p className="font-semibold">Before this can be approved or published:</p>
            <ul className="list-disc ps-5 text-base">
              {ctx.blockers.map((b) => (
                <li key={b}>{BLOCKER_MESSAGES[b] ?? b}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-base text-confirmed">Meets every publishing precondition checked by the database.</p>
        )}
        {status === 'excluded' ? <p className="text-base">Excluded: {inc.exclusionReason}</p> : null}

        {retiredInto ? null : (
          <div className="flex flex-wrap gap-6">
          {(status === 'draft' || status === 'returned' || status === 'unpublished') && canEdit ? (
            <ActionForm action={submitAction} submitLabel="Submit for review" className="space-y-2">
              <input type="hidden" name="id" value={inc.id} />
            </ActionForm>
          ) : null}
          {(status === 'in_review' || status === 'approved') && canEdit ? (
            <ActionForm action={withdrawAction} submitLabel="Withdraw from review" buttonClassName="btn btn-secondary" className="space-y-2">
              <input type="hidden" name="id" value={inc.id} />
            </ActionForm>
          ) : null}
          {status === 'in_review' && can.review(me.role) ? (
            (isAuthor || editedThisRevision) && !alone ? (
              <p className="max-w-sm text-base">
                {isAuthor ? 'You wrote this record' : 'You edited this revision'}, so another editor must review it.
              </p>
            ) : (
              <div className="max-w-sm space-y-2">
                <Link href={`/admin/review/${inc.id}`} className="btn">
                  Review this record
                </Link>
                {isAuthor || editedThisRevision ? (
                  <p className="text-base">
                    {isAuthor ? 'You wrote this record' : 'You edited this revision'}. You are the only editor, so you may review it yourself (one-editor mode).
                  </p>
                ) : null}
              </div>
            )
          ) : null}
          {status === 'approved' && can.publish(me.role) && ctx.approvalLapsed ? (
            <p className="max-w-md text-base">
              This revision was approved by one editor alone, while they were the only editor. Another account can review now, so a second editor
              must approve it before it is published: withdraw it from review and submit it again.
            </p>
          ) : null}
          {status === 'approved' && can.publish(me.role) && !ctx.approvalLapsed ? (
            <ActionForm action={publishAction} submitLabel={ctx.publications.length ? 'Publish update' : 'Publish'} className="w-full max-w-md space-y-2">
              <input type="hidden" name="id" value={inc.id} />
              {ctx.publications.some((p) => p.action !== 'unpublished') ? (
                <div>
                  <label htmlFor="note" className="label">
                    Public change-log note (one line)
                  </label>
                  <input
                    id="note"
                    name="note"
                    required
                    className="control"
                    placeholder="Updated legal status after arraignment."
                    defaultValue={preparedNote ?? undefined}
                    aria-describedby={preparedNote ? 'note-hint' : undefined}
                  />
                  {preparedNote ? (
                    <p id="note-hint" className="hint mt-1">
                      From the prepared update approved for this revision.
                    </p>
                  ) : null}
                </div>
              ) : (
                <p className="hint">The first public change-log entry will read “Published.”</p>
              )}
              {ctx.approval?.singleEditorReview ? (
                <p className="hint">Approved by you alone, as the only editor: the public page will say “{SINGLE_EDITOR_LABEL}”</p>
              ) : null}
            </ActionForm>
          ) : null}
          {ctx.live && can.publish(me.role) ? (
            <ActionForm action={unpublishAction} submitLabel="Unpublish now" buttonClassName="btn btn-secondary" className="w-full max-w-md space-y-2" confirm="Take this record off the public site now?">
              <input type="hidden" name="id" value={inc.id} />
              <label htmlFor="reason" className="label">
                Reason (legal or factual basis, or a privacy request)
              </label>
              <input id="reason" name="reason" required className="control" />
            </ActionForm>
          ) : null}
          {!ctx.live && status !== 'excluded' && can.review(me.role) ? (
            <details className="w-full max-w-md">
              <summary className="cursor-pointer font-semibold">Mark out of scope (excluded)</summary>
              <ActionForm action={excludeAction} submitLabel="Exclude" buttonClassName="btn btn-secondary" className="mt-2 space-y-2">
                <input type="hidden" name="id" value={inc.id} />
                <label htmlFor="ex-reason" className="label">
                  Reason, e.g. agency ruled out an anti-Muslim element
                </label>
                <input id="ex-reason" name="reason" required className="control" />
              </ActionForm>
            </details>
          ) : null}
          {status === 'excluded' && can.review(me.role) ? (
            <ActionForm action={restoreAction} submitLabel="Restore to draft" buttonClassName="btn btn-secondary">
              <input type="hidden" name="id" value={inc.id} />
            </ActionForm>
          ) : null}
          </div>
        )}
      </section>

      <div className="mt-8">
        {retiredInto ? (
          <p className="card p-4">
            This record was combined into <Link href={`/admin/incidents/${retiredInto}`}>{retiredInto}</Link> and can no longer be edited. Make any change there.
          </p>
        ) : canEdit ? (
          <RecordEditor key={`${inc.id}-${inc.revision}`} initial={loaded.draft} cases={cases} isNew={false} />
        ) : (
          <p className="card p-4">You can view this record but not edit it. Ask an editor to make changes.</p>
        )}
      </div>

      <section aria-labelledby="archive-h" className="mt-10">
        <h2 id="archive-h" className="mb-3 text-xl">
          Source archiving
        </h2>
        <ul className="space-y-2 text-base">
          {ctx.archive.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3">
              <span className="break-all">{s.url}</span>
              <span className={s.status === 'archived' ? 'text-confirmed' : s.status === 'failed' ? 'text-severe' : 'text-reported'}>
                {s.status === 'archived' ? 'Archived' : s.status === 'failed' ? 'Failed' : 'Pending'}
              </span>
              {s.archivedUrl ? (
                <a href={s.archivedUrl} target="_blank" rel="noopener noreferrer">
                  Archived copy
                </a>
              ) : null}
              {s.error ? <span className="text-sm text-muted">{s.error}</span> : null}
              {s.status !== 'archived' ? (
                <ActionForm action={retryArchiveAction} submitLabel="Try now" buttonClassName="btn btn-quiet min-h-9" className="inline-flex items-center gap-2">
                  <input type="hidden" name="id" value={inc.id} />
                  <input type="hidden" name="sourceId" value={s.id} />
                </ActionForm>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="reviews-h" className="mt-10">
        <h2 id="reviews-h" className="mb-3 text-xl">
          Reviews
        </h2>
        {ctx.reviews.length ? (
          <ul className="space-y-2 text-base">
            {ctx.reviews.map((r) => (
              <li key={r.id}>
                <span className="tabular text-muted">{formatTimestamp(r.createdAt)}</span> — revision {r.revision}: <strong>{r.decision}</strong> by {r.reviewer}
                {r.singleEditorReview ? <span className="text-muted"> (one-editor mode: the only editor, with no second person)</span> : null}
                {r.comments ? <span className="block ps-4">“{r.comments}”</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">No reviews yet.</p>
        )}
      </section>

      <section aria-labelledby="pubs-h" className="mt-10">
        <h2 id="pubs-h" className="mb-3 text-xl">
          Public change log
        </h2>
        {ctx.publications.length ? (
          <ul className="space-y-1 text-base">
            {ctx.publications.map((p) => (
              <li key={p.id}>
                <span className="tabular text-muted">{formatTimestamp(p.createdAt)}</span> — {p.action}, revision {p.revision}: {p.publicNote}
                {p.changedFields.length ? <span className="text-muted"> ({p.changedFields.join(', ')})</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted">Not published yet.</p>
        )}
      </section>

      <section aria-labelledby="log-h" className="mt-10">
        <h2 id="log-h" className="mb-3 text-xl">
          Internal change log
        </h2>
        <div className="table-scroll card" role="region" aria-label="Internal change log" tabIndex={0}>
          <table className="data-table">
            <caption className="sr-only">Every edit: who, when, which field, and why</caption>
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col" className="num">
                  Revision
                </th>
                <th scope="col">Who</th>
                <th scope="col">Field</th>
                <th scope="col">Reason</th>
              </tr>
            </thead>
            <tbody>
              {ctx.changeLog.map((c) => (
                <tr key={c.id}>
                  <td className="whitespace-nowrap tabular">{formatTimestamp(c.createdAt)}</td>
                  <td className="num">{c.revision}</td>
                  <td>{c.actor ?? 'System'}</td>
                  <td>{c.field}</td>
                  <td>{c.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  )
}

/**
 * A prepared update of this record (DECISIONS.md, item 100): where the latest
 * one stands, with a link to it, and the form to prepare one. Editors.
 */
function PreparedUpdatePanel({ incidentId, proposal: p, live }: { incidentId: string; proposal: UpdateProposal | null; live: boolean }) {
  const open = p?.status === 'preparing' || p?.status === 'ready'
  let line: string
  if (!p) line = 'None prepared yet.'
  else if (p.status === 'preparing') line = `Being prepared: ${outcomeOf(p).message}`
  else if (p.status === 'ready')
    line = `Ready to read and vote on${p.writtenBy === 'sources_only' ? ' (the new sources added, not rewritten)' : ''}, since ${formatTimestamp(p.readyAt)}.`
  else if (p.status === 'approved') line = `The last one was approved ${formatTimestamp(p.decidedAt)}.`
  else if (p.status === 'discarded') line = `The last one was discarded ${formatTimestamp(p.decidedAt)}${p.decisionNote ? `: ${p.decisionNote}` : '.'}`
  else if (p.status === 'stale') line = 'The last one is out of date: the record changed after it was prepared.'
  else line = `The last one stopped: ${p.error ?? 'on an error'}.`
  return (
    <section aria-labelledby="prepared-h" className="card mt-6 space-y-3 p-4 sm:p-5">
      <h2 id="prepared-h" className="text-xl">
        Prepared update
      </h2>
      <p className="hint">
        The record read again from its sources, with the coverage found since, and written again whole: for you to read, field by field, and vote on. Nothing
        changes until you approve it{live ? '' : '; once it is approved and published, the record is public again'}.
      </p>
      <p className="text-base">{line}</p>
      {p ? (
        <p>
          <Link href={updatePage(incidentId)} className={open ? 'btn min-h-9' : ''}>
            {p.status === 'ready' ? 'Read the prepared update' : p.status === 'preparing' ? 'Open the preparation' : 'Open the last prepared update'}
          </Link>
        </p>
      ) : null}
      {open ? null : (
        <ActionForm action={prepareUpdateAction} submitLabel="Prepare an update" pendingLabel="Starting…" className="max-w-xl space-y-2">
          <input type="hidden" name="id" value={incidentId} />
          <div>
            <label htmlFor="prepare-urls" className="label">
              Article addresses to read as well (optional, up to {MAX_GIVEN_URLS}, one per line)
            </label>
            <textarea id="prepare-urls" name="urls" rows={3} className="control" aria-describedby="prepare-hint" />
            <p id="prepare-hint" className="hint mt-1">
              Its sources are read again, Google News and GDELT are searched from three days before the incident to now, and Claude writes the record again
              from every source. It takes a few minutes; its page carries it on while open.
            </p>
          </div>
        </ActionForm>
      )}
    </section>
  )
}
