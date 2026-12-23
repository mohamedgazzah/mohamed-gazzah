import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ActionForm } from '@/components/admin/ActionForm'
import { FieldTable } from '@/components/admin/FieldTable'
import { PreparationProgress } from '@/components/admin/PreparationProgress'
import { IncidentView } from '@/components/IncidentView'
import { REVIEW_CHECKLIST, SOURCE_TYPE_META, WORKFLOW_STATUS_META, type SourceType } from '@/db/enums'
import { draftToView } from '@/lib/draft-view'
import { formatDate, formatNumber, formatTimestamp, plural } from '@/lib/format'
import { MAX_CANDIDATES, MAX_GIVEN_URLS, UPDATE_PHASE_LABELS, UPDATE_PHASES, UPDATE_STATUS_LABELS, type ChangeLine } from '@/lib/prepared-update'
import { caseOptions } from '@/server/admin/cases'
import { updateView, type SourceRow, type UpdateView } from '@/server/admin/prepared-updates'
import { requireUser } from '@/server/admin/session'
import { LIST_PRICES_NAME, listPriceCost } from '@/server/jobs/news/cost'
import { approveUpdateAction, discardUpdateAction, prepareUpdateAction } from '../../../../_actions/prepared-updates'

export const metadata = { title: 'Prepared update' }
// Its actions carry a prepared update on in parts of about 80 seconds (src/app/admin/_actions/prepared-updates.ts), and the rewrite after the response.
export const maxDuration = 300

/**
 * A prepared update of a published record (DECISIONS.md, item 100): the
 * record as it will read, field by field against the record now, every
 * source with how it was read, what changed and why, and what the editor
 * should know; then Approve or Discard. While it is being prepared, its
 * progress. Any editor.
 */
export default async function UpdatePage(props: PageProps<'/admin/incidents/[id]/update'>) {
  const me = await requireUser('editor')
  const { id } = await props.params
  const view = await updateView(me, id)
  if (!view) notFound()
  const { proposal: p, current } = view
  const proposed = p.proposed
  const cases = proposed?.caseIds.length || current.caseIds.length ? await caseOptions() : []
  const showProposal = !!proposed && (p.status === 'ready' || p.status === 'approved' || p.status === 'discarded' || p.status === 'stale')

  return (
    <>
      <p className="text-sm">
        <Link href="/admin/leads">Leads inbox</Link> · <Link href={`/admin/incidents/${id}`}>{id}</Link>
      </p>
      <h1 className="mt-1 text-2xl">Prepared update of {id}</h1>
      <p className="mt-1 text-base">
        {current.title}.{' '}
        <span className="text-muted">
          {view.live ? 'Live on the site' : WORKFLOW_STATUS_META[view.incident.workflowStatus].label}
          {view.live ? '' : view.incident.firstPublishedAt ? ': published before, not public now' : ''}. Prepared by {view.preparedBy}, {formatTimestamp(p.createdAt)}, from revision {p.baseRevision}.
        </span>
      </p>

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-4">
          {p.status === 'preparing' ? <Progress view={view} /> : null}
          {p.status === 'failed' ? (
            <section aria-labelledby="stopped-h" className="card p-4 sm:p-6">
              <h2 id="stopped-h" className="text-xl">
                The preparation stopped
              </h2>
              <p className="mt-2 text-base">{p.error ?? 'It stopped on an error.'}</p>
              <p className="hint mt-1">Nothing in the record changed. Prepare it again once the cause is fixed.</p>
            </section>
          ) : null}
          {p.status === 'stale' ? (
            <p role="note" className="card p-4 text-base">
              <span className="font-semibold">Out of date.</span> {id} changed after this update was prepared (it was prepared from revision {p.baseRevision}; the record is at revision{' '}
              {view.incident.revision}), so it can no longer be approved. Prepare it again to start from the record as it is now.
            </p>
          ) : null}

          {showProposal && proposed ? (
            <>
              <section aria-labelledby="updated-h" className="card p-4 sm:p-6">
                <h2 id="updated-h" className="text-xl">
                  The updated record
                </h2>
                <p className="hint mt-1">
                  {p.writtenBy === 'claude'
                    ? `Written again by Claude (${p.model}) from the record and the full text of every source, and checked: every sentence cites its sources, claims are attributed, and it names no private person. Existing sources keep their numbers.`
                    : `Not rewritten: ${p.fallbackReason ?? 'the rewrite could not be used.'} The new sources are added and cited where they report what the record says, and nothing else changes.`}
                </p>
                <p className="hint mt-4">{id} as the public page will show it once approved and published:</p>
                <div className="mt-2">
                  <IncidentView data={{ ...draftToView(proposed, cases), changeLog: view.changeLog }} preview />
                </div>
              </section>

              <section aria-labelledby="why-h" className="card p-4 sm:p-6">
                <h2 id="why-h" className="text-xl">
                  What changed and why
                </h2>
                {p.changes.length ? (
                  <ul className="mt-3 space-y-2 text-base">
                    {p.changes.map((c, i) => (
                      <li key={i} className="border-t border-rule pt-2">
                        <ChangeText line={c} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-base">{view.nothingChanges ? 'Nothing: the sources say nothing the record does not already say.' : 'No change was described.'}</p>
                )}
                {p.publicNote ? (
                  <p className="mt-4 text-base">
                    <span className="text-muted">Public change-log note: </span>
                    <q>{p.publicNote}</q>
                  </p>
                ) : null}
              </section>

              <section aria-labelledby="notes-h" className="card p-4 sm:p-6">
                <h2 id="notes-h" className="text-xl">
                  For the editor
                </h2>
                <p className="hint mt-1">Conflicts between sources, what no source says, and what was left out and why. Not public; kept in the record’s editor notes.</p>
                {p.editorNotes.length ? (
                  <ul className="mt-3 list-disc space-y-1 ps-5 text-base">
                    {p.editorNotes.map((n, i) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-base">Nothing to note.</p>
                )}
              </section>

              {view.rows ? (
                <FieldTable
                  rows={view.rows}
                  before={[{ heading: 'Now', field: 'keep' }]}
                  after="Updated"
                  label="The record now and as updated, field by field"
                  caption="Each field of the record now and as updated"
                  hint="Fields the update changes are marked."
                />
              ) : null}
            </>
          ) : null}

          <SourcesTable view={view} />
          <Searches view={view} />
        </div>

        <aside aria-labelledby="vote-h" className="card h-fit space-y-4 p-4 xl:sticky xl:top-4">
          <h2 id="vote-h" className="text-xl">
            Your vote
          </h2>
          <Vote view={view} />
          <Cost view={view} />
        </aside>
      </div>
    </>
  )
}

/** A line with its source numbers: "Adds the date of the arrest [3]." */
function ChangeText({ line }: { line: ChangeLine }) {
  return (
    <>
      {line.text}
      {line.sources.length ? <span className="tabular text-muted"> {line.sources.map((n) => `[${n}]`).join('')}</span> : null}
    </>
  )
}

function Progress({ view }: { view: UpdateView }) {
  const p = view.proposal
  const at = UPDATE_PHASES.indexOf(p.phase)
  return (
    <section aria-labelledby="progress-h" className="card p-4 sm:p-6">
      <h2 id="progress-h" className="text-xl">
        Being prepared
      </h2>
      <ol className="mt-3 grid gap-2 text-base sm:grid-cols-2">
        {UPDATE_PHASES.filter((ph) => ph !== 'done').map((ph, i) => (
          <li key={ph} className={`border-t-2 pt-2 ${i < at ? 'border-confirmed' : i === at ? 'border-accent' : 'border-rule'}`}>
            <span className="tabular text-muted">{i + 1}. </span>
            {UPDATE_PHASE_LABELS[ph]}
            <span className="block text-sm text-muted">{i < at ? 'Done' : i === at ? 'Now' : 'Next'}</span>
          </li>
        ))}
      </ol>
      <div className="mt-4">
        <PreparationProgress incidentId={p.incidentId} proposalId={p.id} next={view.outcome.next} message={view.outcome.message} />
      </div>
    </section>
  )
}

const typeLabel = (t: string | null) => (t ? (SOURCE_TYPE_META[t as SourceType]?.label ?? t) : 'Not sorted')

function SourceCells({ s }: { s: SourceRow }) {
  return (
    <>
      <td className="break-words">
        <a href={s.url} target="_blank" rel="noreferrer">
          {s.title}
        </a>
        <span className="block text-sm text-muted">{s.outlet}</span>
        {s.note ? <span className="block text-sm">{s.note}</span> : null}
        {s.copy ? <span className="block text-sm font-semibold">Copy or reprint: {s.copy} Cited, not counted as independent reporting.</span> : null}
        {s.harassment ? <span className="block text-sm font-semibold">Part of the harassment, never a source: {s.harassment}</span> : null}
      </td>
      <td>{typeLabel(s.type)}</td>
      <td className="tabular">{s.published ? formatDate(s.published) : '—'}</td>
      <td>{s.readInFull ? 'In full' : 'Snippet only'}</td>
    </>
  )
}

function SourcesTable({ view }: { view: UpdateView }) {
  const proposedSources = !!view.proposal.proposed
  return (
    <section aria-labelledby="sources-h" className="card p-4 sm:p-6">
      <h2 id="sources-h" className="text-xl">
        Sources
      </h2>
      <p className="hint mt-1">
        {proposedSources
          ? 'Every source of the updated record, with its number. Existing sources keep their numbers; new ones are added after them, and none is dropped.'
          : 'The record’s sources, read again so far.'}
      </p>
      <div className="table-scroll mt-3" role="region" aria-label="Sources of the updated record" tabIndex={0}>
        <table className="data-table min-w-[40rem] table-fixed">
          <caption className="sr-only">Each source, with its number, kind, date and how it was read</caption>
          <colgroup>
            <col className="w-14" />
            <col />
            <col className="w-36" />
            <col className="w-28" />
            <col className="w-28" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">No.</th>
              <th scope="col">Source</th>
              <th scope="col">Kind</th>
              <th scope="col">Date</th>
              <th scope="col">Read</th>
            </tr>
          </thead>
          <tbody>
            {view.sources.map((s) => (
              <tr key={`${s.n}-${s.url}`}>
                <th scope="row" className="tabular">
                  [{s.n}]{s.isNew ? <span className="block text-sm text-accent">New</span> : null}
                </th>
                <SourceCells s={s} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {view.others.length ? (
        <>
          <h3 className="mt-6 text-lg">Also read, not added</h3>
          <p className="hint mt-1">Articles the searches or the addresses given found, with why each was left out.</p>
          <div className="table-scroll mt-3" role="region" aria-label="Articles read and not added" tabIndex={0}>
            <table className="data-table min-w-[40rem] table-fixed">
              <caption className="sr-only">Each article read and not added, with why</caption>
              <colgroup>
                <col className="w-14" />
                <col />
                <col className="w-36" />
                <col className="w-28" />
                <col className="w-28" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">No.</th>
                  <th scope="col">Article</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Date</th>
                  <th scope="col">Read</th>
                </tr>
              </thead>
              <tbody>
                {view.others.map((s) => (
                  <tr key={s.url}>
                    <th scope="row" className="text-muted">
                      —
                    </th>
                    <SourceCells s={s} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  )
}

function Searches({ view }: { view: UpdateView }) {
  const s = view.proposal.state
  if (!s.queries && !view.proposal.urls.length) return null
  return (
    <section aria-labelledby="searches-h" className="card p-4 sm:p-6">
      <h2 id="searches-h" className="text-xl">
        How more coverage was looked for
      </h2>
      <dl className="mt-3 space-y-2 text-base">
        {s.queries ? (
          <div>
            <dt className="text-muted">Searches on Google News and GDELT{s.queriesFrom === 'record' ? ' (from the record’s own words: Claude proposed none)' : ', proposed by Claude'}</dt>
            <dd>
              <ul className="list-disc ps-5">
                {s.queries.map((q) => (
                  <li key={q}>
                    <code>{q}</code>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
        {s.window ? (
          <div>
            <dt className="inline text-muted">Dates searched: </dt>
            <dd className="inline">
              {formatDate(s.window.start)} to {formatDate(s.window.end)}
            </dd>
          </div>
        ) : null}
        {view.proposal.urls.length ? (
          <div>
            <dt className="text-muted">Addresses given</dt>
            <dd>
              <ul className="list-disc ps-5">
                {view.proposal.urls.map((u) => (
                  <li key={u} className="break-all">
                    {u}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
        {s.feedErrors?.length ? (
          <div>
            <dt className="text-muted">Not answered</dt>
            <dd>
              <ul className="list-disc ps-5">
                {s.feedErrors.map((e, i) => (
                  <li key={i}>
                    {e.feed}: {e.error}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        ) : null}
        {s.dropped?.length ? (
          <div>
            <dt className="inline text-muted">Found and not read: </dt>
            <dd className="inline">
              {plural(s.dropped.length, 'article')} (already among the sources, a second copy, or past the {plural(MAX_CANDIDATES, 'article')} one preparation reads).
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  )
}

function Cost({ view }: { view: UpdateView }) {
  const u = view.proposal.usage ?? view.proposal.state.calls?.reduce(
    (t, c) => ({
      input_tokens: t.input_tokens + c.input_tokens,
      output_tokens: t.output_tokens + c.output_tokens,
      cache_read_input_tokens: t.cache_read_input_tokens + c.cache_read_input_tokens,
      cache_creation_input_tokens: t.cache_creation_input_tokens + c.cache_creation_input_tokens,
    }),
    { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  )
  if (!u || u.input_tokens + u.output_tokens === 0) return null
  const t = { input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens }
  const model = view.proposal.model ?? view.proposal.state.calls?.[0]?.model ?? null
  const cost = listPriceCost(model, t)
  return (
    <p className="border-t border-rule pt-3 text-sm text-muted tabular">
      Claude’s work on it: {plural(view.proposal.state.calls?.length ?? 0, 'call')}; tokens: {formatNumber(t.input)} input, {formatNumber(t.cacheRead)} cached input read,{' '}
      {formatNumber(t.cacheWrite)} written to cache, {formatNumber(t.output)} output
      {cost !== null ? ` · about $${cost.toFixed(2)} at ${LIST_PRICES_NAME}` : ''}.
    </p>
  )
}

function PrepareAgain({ view, label }: { view: UpdateView; label: string }) {
  return (
    <ActionForm action={prepareUpdateAction} submitLabel={label} pendingLabel="Starting…" className="space-y-2" buttonClassName="btn btn-secondary">
      <input type="hidden" name="id" value={view.proposal.incidentId} />
      <div>
        <label htmlFor="again-urls" className="label">
          Article addresses to read as well (optional, up to {MAX_GIVEN_URLS}, one per line)
        </label>
        <textarea id="again-urls" name="urls" rows={3} className="control" defaultValue={view.proposal.urls.join('\n')} />
      </div>
    </ActionForm>
  )
}

function Vote({ view }: { view: UpdateView }) {
  const p = view.proposal
  const id = p.incidentId
  if (p.status === 'approved') {
    return (
      <p className="text-base">
        Approved by {view.decidedBy ?? 'an editor'}, {formatTimestamp(p.decidedAt)}, and saved as revision {p.savedRevision ?? '—'} of <Link href={`/admin/incidents/${id}`}>{id}</Link>.
      </p>
    )
  }
  if (p.status === 'discarded') {
    return (
      <div className="space-y-3">
        <p className="text-base">
          Discarded by {view.decidedBy ?? 'an editor'}, {formatTimestamp(p.decidedAt)}
          {p.decisionNote ? `: ${p.decisionNote}` : '.'} The record did not change.
        </p>
        <PrepareAgain view={view} label="Prepare again" />
      </div>
    )
  }
  if (p.status === 'stale' || p.status === 'failed') return <PrepareAgain view={view} label="Prepare again" />
  if (p.status === 'preparing') {
    return (
      <div className="space-y-3">
        <p className="text-base">Nothing to vote on yet: the update is being prepared. Nothing in the record changes until it is ready and approved.</p>
        <Discard view={view} label="Set it aside" hint="The preparation stops and is kept; you can prepare another." />
      </div>
    )
  }

  // Ready.
  const republish = !view.live
  const status = UPDATE_STATUS_LABELS[p.status]
  let approveText: string
  if (view.oneEditor) {
    approveText = `Approve saves the updated record as ${id}’s next revision and ${republish ? 'publishes it again' : 'publishes it'}, with the public note “${p.publicNote ?? ''}”. You are the only editor, so your vote is its review (one-editor mode).`
  } else {
    approveText = `Approve saves the updated record as ${id}’s next revision and sends it to the review queue. Once a second editor approves it, ${republish ? 'publishing it again' : 'publishing it'} from the record’s page uses the public note “${p.publicNote ?? ''}”, filled in there.`
  }
  return (
    <>
      <p className="text-sm text-muted">{status}.</p>
      {republish ? (
        <p role="note" className="border-s-4 border-accent ps-3 text-base">
          <span className="font-semibold">{id} is not public now.</span> Approving {view.oneEditor ? 'publishes it again at once' : 'leads to its being published again, once reviewed'}.
        </p>
      ) : null}
      {view.nothingChanges && view.live ? (
        <p className="text-base">This update changes nothing in the record, so there is nothing to approve. Discard it.</p>
      ) : (
        <div className="space-y-3">
          <p className="text-base">{approveText}</p>
          {view.oneEditor ? (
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
          {view.fingerprint ? (
            <ActionForm action={approveUpdateAction} submitLabel="Approve" pendingLabel="Saving…" className="space-y-2">
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="proposal" value={p.id} />
              <input type="hidden" name="fingerprint" value={view.fingerprint} />
            </ActionForm>
          ) : null}
        </div>
      )}
      <Discard view={view} label="Discard" hint="The record stays as it is. This update is kept, with your note, and you can prepare another." />
    </>
  )
}

function Discard({ view, label, hint }: { view: UpdateView; label: string; hint: string }) {
  return (
    <ActionForm action={discardUpdateAction} submitLabel={label} pendingLabel="Saving…" buttonClassName="btn btn-secondary" className="space-y-2">
      <input type="hidden" name="id" value={view.proposal.incidentId} />
      <input type="hidden" name="proposal" value={view.proposal.id} />
      <div>
        <label htmlFor="discard-note" className="label">
          Note (optional)
        </label>
        <input id="discard-note" name="note" maxLength={1000} className="control" aria-describedby="discard-hint" />
        <p id="discard-hint" className="hint mt-1">
          {hint}
        </p>
      </div>
    </ActionForm>
  )
}
