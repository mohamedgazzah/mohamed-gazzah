import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { ReactNode } from 'react'
import { ActionForm } from '@/components/admin/ActionForm'
import { SubmissionDetails } from '@/components/admin/SubmissionDetails'
import { IncidentView } from '@/components/IncidentView'
import {
  BIAS_INDICATOR_META,
  INCIDENT_TYPES,
  INCIDENT_TYPE_META,
  LEAD_SOURCE_META,
  LEAD_STATUS_META,
  LEGAL_EVENT_META,
  LEGAL_STATUS_META,
  LOCATION_PRECISION_META,
  PERPETRATOR_TYPE_META,
  REVIEW_CHECKLIST,
  SEVERITY_META,
  SOURCE_TYPE_META,
  STATEMENT_TYPE_META,
  TARGET_ATTRIBUTE_META,
  TARGET_TYPE_META,
  VERIFICATION_META,
  WORKFLOW_STATUS_META,
} from '@/db/enums'
import { NEWS_SCAN_ACTOR_ID } from '@/db/schema'
import { draftToView, type CaseOption } from '@/lib/draft-view'
import { formatDate, formatDateRange, formatPlace, plural, todayIso } from '@/lib/format'
import { AUTO_CLOSED_REASON_PREFIX, OFFICIAL_FINDING_LABELS, RELEVANCE_LABELS, isAutoClosedLead, leadTitle, type StoredAssessment } from '@/lib/news-assessment'
import { US_STATES, stateByCode, stateByFips } from '@/lib/states'
import { lintSummary } from '@/lib/summary'
import type { IncidentDraftInput } from '@/lib/validation'
import { caseOptions } from '@/server/admin/cases'
import { findDuplicates } from '@/server/admin/incidents'
import type { LeadReport, ReportAdded } from '@/server/admin/lead-group'
import { defaultRejectReason, type BuiltRecord, type RecordMatch } from '@/server/admin/lead-proposal'
import { getLead, leadProposal, leadReports, sameIncidentOptions, type LeadProposal, type SameIncidentOffer } from '@/server/admin/leads'
import { scanReadingForLead } from '@/server/admin/news'
import { requireUser } from '@/server/admin/session'
import { groupKey, isOpenLead } from '@/server/jobs/news/groups'
import { approveLeadAction, editLeadAction, rejectLeadAction, sameIncidentAction, triageAction } from '../../../_actions/manage'

export const metadata = { title: 'Lead' }

/** Reasons editors give most often, offered as suggestions in the manual form. */
const COMMON_REASONS = [
  'Outside the United States.',
  'No anti-Muslim element is reported (inclusion criterion 2).',
  'Before January 1, 2020 (inclusion criterion 1).',
  'Not an incident: commentary, an event or a policy debate.',
]

const DECISION_HELP: Record<'new_incident' | 'update' | 'duplicate' | 'out_of_scope', string> = {
  new_incident: 'Not in the record yet. Makes a draft record from the lead for you to complete and submit.',
  update: 'A new development (an arrest, charge or verdict) in a case already recorded. Links the lead to that record; add the development there.',
  duplicate: 'Already recorded, or the same as another lead. Links it to the record if you give its id, and closes the lead.',
  out_of_scope: 'Outside the inclusion criteria: outside the US, before 2020, no anti-Muslim element, or not an incident. Closes the lead with your reason.',
}

export default async function LeadPage(props: PageProps<'/admin/leads/[id]'>) {
  const me = await requireUser('editor')
  const { id } = await props.params
  const sp = await props.searchParams
  const data = await getLead(me, id)
  if (!data) notFound()
  const { lead, sub } = data
  const scan = lead.source !== 'submission' ? await scanReadingForLead(lead.id) : null
  const a = scan?.assessment ?? null
  const view = a && lead.status === 'new' ? await leadProposal(me, lead) : null
  const cases = view?.proposal.kind === 'attach' ? await caseOptions() : []
  const reports = view ? view.reports : scan ? await leadReports(lead) : []
  // Other open leads it may share its incident with, for "Same incident as" (an open lead the news scan made).
  const same = view && isOpenLead(lead) ? await sameIncidentOptions(lead) : null

  return (
    <>
      <p className="text-sm">
        <Link href="/admin/leads">Leads inbox</Link>
      </p>
      {/* The incident, as the scan titles it; its reports, the articles with their own headlines, are listed below. */}
      <h1 className="mt-1 text-2xl">{leadTitle(lead.headline, a)}</h1>
      <p className="mt-1 text-sm text-muted">
        <span className="tabular">{groupKey(lead.id)}</span> · {LEAD_SOURCE_META[lead.source].label} · {LEAD_STATUS_META[lead.status].label}
        {lead.incidentId ? (
          <>
            {' · '}
            <Link href={`/admin/incidents/${lead.incidentId}`}>{lead.incidentId}</Link>
          </>
        ) : null}
        {lead.triageReason && !isAutoClosedLead(lead, NEWS_SCAN_ACTOR_ID) ? <> · {withLeadLinks(lead.triageReason)}</> : null}
      </p>
      {sp.done === 'filed' ? (
        <p role="status" className="mt-3 font-semibold text-confirmed">
          Filed: the other lead’s articles are listed here now, as reports of this incident.
        </p>
      ) : null}
      {isAutoClosedLead(lead, NEWS_SCAN_ACTOR_ID) ? (
        <p role="note" className="card mt-3 p-3 text-base">
          <span className="font-semibold">Closed automatically by the news scan.</span> {withLeadLinks(lead.triageReason!.slice(AUTO_CLOSED_REASON_PREFIX.length))}
        </p>
      ) : lead.triagedBy === NEWS_SCAN_ACTOR_ID && lead.status === 'update' && lead.incidentId ? (
        <p role="note" className="card mt-3 p-3 text-base">
          <span className="font-semibold">Added automatically by the news scan</span> to <Link href={`/admin/incidents/${lead.incidentId}`}>{lead.incidentId}</Link>, a
          record it published, as a further source. {lead.triageReason}
        </p>
      ) : null}
      {view ? (
        <Vote leadId={lead.id} view={view} cases={cases} same={same} />
      ) : (
        <Manual lead={lead} sub={sub} reading={a} model={scan?.model ?? null} note={scan?.note ?? null} reports={reports} />
      )}
    </>
  )
}

const LEAD_ID = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/

/** A reason the scan gave, with the leads it names linked. */
function withLeadLinks(text: string): ReactNode {
  return text.split(LEAD_ID).map((part, i) =>
    i % 2 ? (
      <Link key={i} href={`/admin/leads/${part}`}>
        {groupKey(part)}
      </Link>
    ) : (
      part
    ),
  )
}

/**
 * Every article the scan linked to the lead as a report of its incident, the
 * best-informed first: outlet, headline (linked), date, whether it was read in
 * full, and, beside a record, the source it is there and what it adds.
 */
function Reports({ reports, added }: { reports: readonly LeadReport[]; added?: readonly ReportAdded[] }) {
  const by = new Map((added ?? []).map((x) => [x.id, x]))
  const research = reports.some((r) => r.article.leadSource === 'research')
  // In the record's source order when it cites them; those it does not, after.
  const listed = [...reports].sort((x, y) => (by.get(x.id)?.source ?? Number.MAX_SAFE_INTEGER) - (by.get(y.id)?.source ?? Number.MAX_SAFE_INTEGER))
  return (
    <section aria-labelledby="reports-h" className="card p-4">
      <h2 id="reports-h" className="text-lg">
        Reports of this incident ({reports.length})
      </h2>
      <p className="hint mt-1">
        {research
          ? 'Research found these sources of this incident. Each was read in full, and the passages quoted below were found in it word for word.'
          : 'The news scan linked these articles to this lead as reports of one incident.'}
        {added ? ' The record above cites each one it could add, with the source number shown.' : ''}
      </p>
      <ol className="mt-3 space-y-3 text-base">
        {listed.map((r) => {
          const x = by.get(r.id)
          const date = r.article.publishedAt ? formatDate(todayIso(r.article.publishedAt)) : 'undated'
          return (
            <li key={r.id} className="border-t border-rule pt-3 first:border-t-0 first:pt-0">
              <p>
                {x?.source ? <span className="tabular">[{x.source}] </span> : null}
                <a href={r.article.url} target="_blank" rel="noopener noreferrer nofollow" className="break-words">
                  {r.article.headline}
                </a>
              </p>
              <p className="text-sm text-muted">
                {[
                  r.article.sourceType ? SOURCE_TYPE_META[r.article.sourceType].label : null,
                  r.article.outlet ?? 'outlet not given',
                  date,
                  r.readInFull ? 'read in full' : 'headline only, not read in full',
                  r.foundVia ? 'found through Google News; the publisher’s own address came from GDELT' : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {r.reading.research ? (
                <div className="mt-1 text-sm">
                  {r.reading.research.passage ? <p className="text-muted">The passage about this incident starts: “{r.reading.research.passage}”</p> : null}
                  <ul className="mt-1 list-disc ps-5">
                    {r.reading.research.quotes.map((q) => (
                      <li key={q}>“{q}”</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {x && x.source !== 1 && x.changes.length ? (
                <ul className="mt-1 list-disc ps-5 text-sm">
                  {x.changes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
              ) : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

// ---------------------------------------------------------------------------
// A lead the scan has read: read the proposal, then vote
// ---------------------------------------------------------------------------

function matchLine(m: RecordMatch) {
  const state = stateByFips(m.stateFips)?.code
  const status = m.live ? (m.autoPublished ? 'live, published automatically' : 'live') : WORKFLOW_STATUS_META[m.workflowStatus].label.toLowerCase()
  return `${formatDate(m.dateStart, m.datePrecision)}${m.city || state ? `, ${formatPlace(m.city, state)}` : ''} · ${status}`
}

function Vote({ leadId, view, cases, same }: { leadId: string; view: LeadProposal; cases: CaseOption[]; same: SameIncidentOffer | null }) {
  const { proposal: p, reading: a, oneEditor } = view
  const built: BuiltRecord | null = p.built
  const draft = built?.draft ?? null
  const blocked = p.kind === 'record' && (!draft || built!.missing.length > 0)
  const canApprove = p.kind === 'attach' || (p.kind === 'record' && !blocked)
  const changes = p.kind === 'attach' ? p.attachment.changes : []
  // The vote is the review when the only editor approves something that is then published.
  const voteIsReview = oneEditor && (p.kind === 'record' || (p.kind === 'attach' && changes.length > 0 && p.match.live))
  const nearby = p.kind === 'close' ? [] : p.nearby
  const research = view.reports.some((r) => r.article.leadSource === 'research')

  const suggestion =
    p.kind === 'record'
      ? 'Claude suggests a new record.'
      : p.kind === 'close'
        ? 'Claude suggests closing this lead.'
        : !changes.length
          ? `Claude suggests marking it a duplicate of ${p.match.id}.`
          : p.decision === 'update'
            ? `Claude suggests adding this article to ${p.match.id}, the case it updates.`
            : `Claude suggests adding this article to ${p.match.id}, as another report of the same incident.`

  let approveText = ''
  if (p.kind === 'record') {
    approveText = oneEditor
      ? 'Approve saves this record and publishes it. You are the only editor, so your vote is its review (one-editor mode).'
      : 'Approve saves this record and sends it to the review queue: a second editor must approve it before it is published.'
  } else if (p.kind === 'attach') {
    const id = p.match.id
    if (!changes.length) approveText = `${id} already cites this article. Approve marks this lead a duplicate of it; nothing else changes.`
    else if (!p.match.live) approveText = `${id} is not public yet. Approve adds this to its working copy, to publish with it from the record.`
    else if (oneEditor) {
      approveText = `Approve adds this to ${id} and publishes the update. You are the only editor, so your vote is its review (one-editor mode).`
      if (p.match.autoPublished) approveText += ` ${id} was published automatically and no editor has reviewed it yet, so your vote covers the whole record shown here.`
    } else approveText = `Approve adds this to ${id} and sends the update to the review queue for a second editor.`
  }

  return (
    <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="min-w-0 space-y-4">
        {p.kind === 'record' && draft ? (
          <>
            <section aria-labelledby="record-h" className="card p-4 sm:p-6">
              <h2 id="record-h" className="text-xl">
                The record Claude built
              </h2>
              <p className="hint mt-1">
                {research ? 'From the readings of its sources' : 'From the article alone'}, the way the news scan builds the records it publishes. This is what the public page will show once published.
              </p>
              <div className="mt-4">
                <IncidentView data={draftToView(draft, [])} preview />
              </div>
            </section>
            <RecordDetails draft={draft} built={built!} />
          </>
        ) : null}
        {p.kind === 'record' && !draft ? (
          <section aria-labelledby="record-h" className="card p-4">
            <h2 id="record-h" className="text-xl">
              No record could be built
            </h2>
            <ul className="mt-2 list-disc ps-5 text-base">
              {built!.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </section>
        ) : null}
        {p.kind === 'attach' ? (
          <section aria-labelledby="record-h" className="card p-4 sm:p-6">
            <h2 id="record-h" className="text-xl">
              {changes.length ? `${p.match.id} with this article added` : `${p.match.id} already has this article`}
            </h2>
            <p className="mt-1 text-base">
              <Link href={`/admin/incidents/${p.match.id}`}>{p.match.title}</Link> <span className="text-muted">({matchLine(p.match)})</span>
            </p>
            <p className="hint mt-1">
              {p.byScan ? 'The scan matched the article to this record. ' : ''}Why this record: {p.why}
            </p>
            {changes.length ? (
              <>
                <h3 className="mt-4 font-semibold">What changes</h3>
                <ul className="list-disc ps-5 text-base">
                  {changes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
                {p.attachment.statusChanged ? (
                  <p className="hint mt-1">The summary is not rewritten. If it describes an earlier stage of the case, use “Edit before approving” to bring it up to date.</p>
                ) : null}
              </>
            ) : null}
            {p.attachment.skipped.length ? (
              <>
                <h3 className="mt-4 font-semibold">Not added</h3>
                <ul className="list-disc ps-5 text-base">
                  {p.attachment.skipped.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </>
            ) : null}
            <p className="hint mt-4">The record as it will read{changes.length && p.match.live ? ' once the update is published' : ''}:</p>
            <div className="mt-2">
              <IncidentView data={draftToView(p.attachment.draft, cases)} preview />
            </div>
          </section>
        ) : null}
        {p.kind === 'close' ? (
          <section aria-labelledby="record-h" className="card p-4">
            <h2 id="record-h" className="text-xl">
              Why Claude would close it
            </h2>
            <p className="mt-2 text-base">{p.reason}</p>
          </section>
        ) : null}

        {view.reports.length > 1 || research ? (
          <Reports reports={view.reports} added={p.kind === 'attach' ? p.attachment.reports : p.built?.reports} />
        ) : (
          <p className="text-base">
            Article:{' '}
            <a href={view.article.url} target="_blank" rel="noopener noreferrer nofollow" className="break-all">
              {view.article.headline}
            </a>
            {view.article.outlet ? <span className="text-muted"> · {view.article.outlet}</span> : null}
            {view.reports[0] && !view.reports[0].readInFull ? <span className="text-muted"> · headline only, not read in full</span> : null}
          </p>
        )}

        {nearby.length ? (
          <section aria-labelledby="nearby-h" className="card p-4">
            <h2 id="nearby-h" className="text-lg">
              {p.kind === 'record' ? 'Records nearby, in case one is the same incident' : 'Other records nearby'}
            </h2>
            <ul className="mt-2 space-y-2 text-base">
              {nearby.map((m) => (
                <li key={m.id} className="flex flex-wrap items-center gap-x-3">
                  <span>
                    <Link href={`/admin/incidents/${m.id}`}>{m.id}</Link> — {m.title} <span className="text-sm text-muted">({matchLine(m)})</span>
                  </span>
                  <ActionForm action={editLeadAction} submitLabel={`Add the article to ${m.id} instead`} buttonClassName="btn btn-quiet min-h-9" className="inline-flex">
                    <input type="hidden" name="id" value={leadId} />
                    <input type="hidden" name="mode" value="attach" />
                    <input type="hidden" name="recordId" value={m.id} />
                  </ActionForm>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <details className="card p-4">
          <summary className="cursor-pointer font-semibold">{research ? 'The research reading of its main source, field by field' : 'The morning scan’s reading, field by field'}</summary>
          <ScanReadingList a={a} model={view.model} />
        </details>
      </div>

      <aside aria-labelledby="vote-h" className="card h-fit space-y-4 p-4 xl:sticky xl:top-4">
        <h2 id="vote-h" className="text-xl">
          Your vote
        </h2>
        <div className="space-y-1">
          <p className="font-semibold">{suggestion}</p>
          <p className="text-sm text-muted">
            Its reading: {RELEVANCE_LABELS[a.relevance]} · {a.confidence} confidence
          </p>
          <p className="text-base">{a.reason}</p>
        </div>
        {blocked ? (
          <div className="text-base">
            <p className="font-semibold">It can’t be approved as it is:</p>
            <ul className="list-disc ps-5">
              {built!.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {canApprove ? (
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
            <ActionForm action={approveLeadAction} submitLabel="Approve" pendingLabel="Approving…" className="space-y-2">
              <input type="hidden" name="id" value={leadId} />
              <input type="hidden" name="fingerprint" value={view.fingerprint} />
            </ActionForm>
          </div>
        ) : null}
        <ActionForm action={rejectLeadAction} submitLabel="Reject" pendingLabel="Closing…" buttonClassName={canApprove ? 'btn btn-secondary' : 'btn'} className="space-y-2">
          <input type="hidden" name="id" value={leadId} />
          <div>
            <label htmlFor="reject-note" className="label">
              Note if you reject (optional)
            </label>
            <input id="reject-note" name="note" maxLength={300} className="control" aria-describedby="reject-hint" />
            <p id="reject-hint" className="hint mt-1">
              Reject closes the lead as out of scope. Without a note, the reason kept is: “{defaultRejectReason(a)}”
            </p>
          </div>
        </ActionForm>
        <div className="space-y-1 border-t border-rule pt-3 text-sm">
          {p.kind === 'record' && draft ? (
            <QuietEdit leadId={leadId} mode="record" label="Edit before approving" hint="Saves this record as a draft and opens it in the editor." />
          ) : null}
          {p.kind === 'attach' ? (
            <QuietEdit leadId={leadId} mode="attach" recordId={p.match.id} label="Edit before approving" hint={`Adds the article to ${p.match.id}’s working copy and opens it in the editor.`} />
          ) : null}
          {p.kind !== 'record' && draft ? (
            <QuietEdit
              leadId={leadId}
              mode="record"
              label={p.kind === 'attach' ? 'Not the same incident? Make it a new record' : 'Claude is wrong? Make it a record'}
              hint="Saves the record built from the reading as a draft and opens it in the editor."
            />
          ) : null}
          {p.kind === 'close' && !draft ? (
            <p className="text-muted">
              If Claude is wrong, <Link href="/admin/incidents/new">draft the record by hand</Link>, then reject this lead with a note.
            </p>
          ) : null}
        </div>
        {same ? <SameIncident leadId={leadId} offer={same} /> : null}
      </aside>
    </div>
  )
}

/**
 * "Same incident as" (DECISIONS.md, item 104): another open lead reports this
 * lead's incident, so this lead's articles are filed under it, as further
 * reports of that incident, and this lead is closed as its duplicate.
 */
function SameIncident({ leadId, offer }: { leadId: string; offer: SameIncidentOffer }) {
  const options = offer.leads
  return (
    <section aria-labelledby="same-h" className="space-y-2 border-t border-rule pt-3">
      {offer.record ? (
        <p role="note" className="card p-3 text-base">
          <span className="font-semibold">It may report a record already on the site:</span> <Link href={`/admin/incidents/${offer.record.id}`}>{offer.record.id}</Link>. The sort of the inbox thought so, but was unsure: {offer.record.reason}
        </p>
      ) : null}
      <h3 id="same-h" className="font-semibold">
        Another lead reports this incident?
      </h3>
      <p className="hint">
        Files this lead’s articles under that lead, as further reports of its incident, and closes this one as its duplicate. The record is then built from all of them.
      </p>
      <ActionForm action={sameIncidentAction} submitLabel="Same incident" pendingLabel="Filing…" buttonClassName="btn btn-secondary" className="space-y-3">
        <input type="hidden" name="id" value={leadId} />
        {options.length ? (
          <fieldset className="space-y-2">
            <legend className="label">Leads that may report it</legend>
            {options.map((o) => (
              <div key={o.id} className="flex items-start gap-2 text-base">
                <input id={`same-${o.id}`} type="radio" name="other" value={o.id} className="mt-1.5" />
                <div>
                  <label htmlFor={`same-${o.id}`}>
                    {o.key}: {o.title}
                  </label>{' '}
                  <Link href={`/admin/leads/${o.id}`} className="text-sm">
                    Open
                  </Link>
                  <p className="text-sm text-muted">{[o.place, o.date ? formatDate(o.date) : null, plural(o.reports, 'report')].filter(Boolean).join(' · ')}</p>
                  <p className="text-sm text-muted">{o.why}</p>
                </div>
              </div>
            ))}
          </fieldset>
        ) : null}
        <div>
          <label htmlFor="same-other" className="label">
            {options.length ? 'Or the id of another lead' : 'The id of the lead that reports it'}
          </label>
          <input id="same-other" name="otherKey" maxLength={300} placeholder="LEAD-3F2A9C1E" autoComplete="off" spellCheck={false} className="control" aria-describedby="same-other-hint" />
          <p id="same-other-hint" className="hint mt-1">
            As shown at the top of that lead’s page (or paste its address).
          </p>
        </div>
      </ActionForm>
    </section>
  )
}

function QuietEdit({ leadId, mode, recordId, label, hint }: { leadId: string; mode: 'record' | 'attach'; recordId?: string; label: string; hint: string }) {
  return (
    <div>
      <ActionForm action={editLeadAction} submitLabel={label} buttonClassName="btn btn-quiet min-h-9" className="">
        <input type="hidden" name="id" value={leadId} />
        <input type="hidden" name="mode" value={mode} />
        {recordId ? <input type="hidden" name="recordId" value={recordId} /> : null}
      </ActionForm>
      <p className="hint ps-2.5">{hint}</p>
    </div>
  )
}

/** The rest of the record: what the public page does not show, how the gaps were filled, and the summary checks. */
function RecordDetails({ draft, built }: { draft: IncidentDraftInput; built: BuiltRecord }) {
  const lint = lintSummary(draft.summary, draft.sources.length)
  return (
    <section aria-labelledby="details-h" className="card p-4">
      <h2 id="details-h" className="text-lg">
        Also in the record
      </h2>
      <dl className="mt-3 grid gap-x-4 gap-y-2 text-base sm:grid-cols-[11rem_minmax(0,1fr)]">
        <dt className="font-semibold">Verification</dt>
        <dd>
          {draft.verificationLevel} — {VERIFICATION_META[draft.verificationLevel].label}
        </dd>
        <dt className="font-semibold">Location shown at</dt>
        <dd>{LOCATION_PRECISION_META[draft.locationPrecision].label}</dd>
        <dt className="font-semibold">Map position</dt>
        <dd className="tabular">{draft.lat !== null && draft.lng !== null ? `${draft.lat}, ${draft.lng}` : 'None: the map shows it by state'}</dd>
        <dt className="font-semibold">County (FIPS)</dt>
        <dd className="tabular">{draft.countyFips ?? 'None'}</dd>
        <dt className="font-semibold">Editor notes (private)</dt>
        <dd className="whitespace-pre-wrap break-words">{draft.editorNotes}</dd>
      </dl>
      {built.filled.length ? (
        <>
          <h3 className="mt-4 font-semibold">Filled in automatically</h3>
          <ul className="list-disc ps-5 text-base">
            {built.filled.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </>
      ) : null}
      {built.empty.length ? (
        <>
          <h3 className="mt-4 font-semibold">Left empty or left out</h3>
          <ul className="list-disc ps-5 text-base">
            {built.empty.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </>
      ) : null}
      {lint.length ? (
        <>
          <h3 className="mt-4 font-semibold">Summary checks</h3>
          <ul className="list-disc ps-5 text-base">
            {lint.map((l, i) => (
              <li key={i}>{l.detail}</li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}

/** A field of the reading; a reading stored before the scan asked for it says so. */
function asked<T>(v: T | undefined, show: (v: T) => ReactNode): ReactNode {
  return v === undefined ? <span className="text-muted">Not asked (read before the scan asked for it)</span> : show(v)
}

const or = (s: string | null | undefined, none: string) => (s?.trim() ? s : none)

/** The scan's reading of the article, field by field: everything it holds, as the model returned it. */
function ScanReadingList({ a, model }: { a: StoredAssessment; model: string | null }) {
  const state = a.state_code ? (stateByCode(a.state_code)?.name ?? a.state_code) : null
  const date = a.incident_date && /^\d{4}-\d{2}-\d{2}$/.test(a.incident_date) ? a.incident_date : null
  const end = a.incident_end_date && /^\d{4}-\d{2}-\d{2}$/.test(a.incident_end_date) ? a.incident_end_date : null
  const page = a.article
  const m = a.match
  return (
    <>
      <p className="hint mt-2">From {model ?? 'the model'}, from the article as published.</p>
      <dl className="mt-3 grid gap-x-4 gap-y-2 text-base sm:grid-cols-[11rem_minmax(0,1fr)]">
        <dt className="font-semibold">Judgment</dt>
        <dd>
          {RELEVANCE_LABELS[a.relevance]} · {a.confidence} confidence
          {a.roundup ? ' · a roundup of several stories' : ''}
          {a.outside_us ? ' · outside the United States' : ''}
        </dd>
        <dt className="font-semibold">Why</dt>
        <dd>{a.reason}</dd>
        <dt className="font-semibold">Summary</dt>
        <dd>{a.summary}</dd>
        <dt className="font-semibold">When</dt>
        <dd>{date ? (end ? formatDateRange(date, end, a.date_precision ?? 'day') : formatDate(date, a.date_precision ?? 'day')) : 'Not stated'}</dd>
        <dt className="font-semibold">Where</dt>
        <dd>{[a.city, a.county, state].filter(Boolean).join(', ') || 'Not stated'}</dd>
        <dt className="font-semibold">Type</dt>
        <dd>{a.incident_types.length ? a.incident_types.map((t) => INCIDENT_TYPE_META[t].label).join(', ') : 'None given'}</dd>
        <dt className="font-semibold">Target</dt>
        <dd>
          {a.target_type ? TARGET_TYPE_META[a.target_type].label : 'Not stated'}
          {a.target_attributes?.length ? `: ${a.target_attributes.map((t) => TARGET_ATTRIBUTE_META[t].label).join(', ')}` : ''}
        </dd>
        <dt className="font-semibold">Anti-Muslim element</dt>
        <dd>{a.bias_indicators.length ? a.bias_indicators.map((b) => BIAS_INDICATOR_META[b].label).join(', ') : 'None stated'}</dd>
        <dt className="font-semibold">Official bias finding</dt>
        <dd>{asked(a.official_finding, (f) => OFFICIAL_FINDING_LABELS[f])}</dd>
        <dt className="font-semibold">Severity</dt>
        <dd>{asked(a.severity, (v) => (v ? `${v} of 5, ${SEVERITY_META[v].label.toLowerCase()}` : 'Not stated'))}</dd>
        <dt className="font-semibold">Injuries and deaths</dt>
        <dd>
          {asked(a.deaths, (d) => (d === null ? 'Deaths not stated' : plural(d, 'death')))}
          {'; '}
          {asked(a.injuries, (i) => (i === null ? 'injuries not stated' : plural(i, 'person injured', 'people injured')))}
        </dd>
        <dt className="font-semibold">Property damage</dt>
        <dd>{asked(a.property_damage, (v) => (v === 'unknown' ? 'Not stated' : v === 'yes' ? 'Yes' : 'None, the article says'))}</dd>
        <dt className="font-semibold">Perpetrator</dt>
        <dd>
          {asked(a.perpetrator_type, (t) => (t === 'unknown' ? 'Not stated' : PERPETRATOR_TYPE_META[t].label))}
          {a.perpetrator_count ? `, ${plural(a.perpetrator_count, 'person', 'people')}` : ''}
        </dd>
        <dt className="font-semibold">Charged, as named</dt>
        <dd>{asked(a.charged_names, (n) => (n.length ? n.join(', ') : 'No one named as charged'))}</dd>
        <dt className="font-semibold">Investigating agency</dt>
        <dd>{asked(a.agencies_involved, (n) => (n.length ? n.join('; ') : 'None named'))}</dd>
        <dt className="font-semibold">Legal status</dt>
        <dd>
          {a.legal_status ? LEGAL_STATUS_META[a.legal_status].label : 'Not stated'}
          {a.legal_status_date ? `, ${formatDate(a.legal_status_date)}` : ''} · hate-crime charge: {a.hate_crime_charged}
        </dd>
        <dt className="font-semibold">Legal steps</dt>
        <dd>
          {asked(a.legal_steps, (steps) =>
            steps.length ? (
              <ul className="list-disc ps-5">
                {steps.map((st, i) => (
                  <li key={i}>
                    {LEGAL_EVENT_META[st.event_type].label}, {/^\d{4}-\d{2}-\d{2}$/.test(st.date) ? formatDate(st.date) : 'undated'}
                    {st.agency ? `, ${st.agency}` : ''}
                    {st.description ? `: ${st.description}` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              'None reported'
            ),
          )}
        </dd>
        <dt className="font-semibold">Statements</dt>
        <dd>
          {asked(a.statements, (list) =>
            list.length ? (
              <ul className="list-disc ps-5">
                {list.map((st, i) => (
                  <li key={i}>
                    {st.speaker}
                    {st.speaker_role ? `, ${st.speaker_role}` : ''}
                    {st.organization ? ` (${st.organization})` : ''} · {STATEMENT_TYPE_META[st.statement_type].label}
                    {st.date ? `, ${formatDate(st.date)}` : ''}: {st.quote ? `“${st.quote}”` : st.paraphrase}
                  </li>
                ))}
              </ul>
            ) : (
              'None reported'
            ),
          )}
        </dd>
        <dt className="font-semibold">The article’s page</dt>
        <dd>
          {page
            ? [or(page.outlet, 'outlet not given'), page.title ? `“${page.title}”` : null, page.published_date ? formatDate(page.published_date) : 'undated', page.author ? `by ${page.author}` : null, page.wire ? `a ${page.wire} story` : null]
                .filter(Boolean)
                .join(' · ')
            : 'Not recorded'}
        </dd>
        <dt className="font-semibold">Possible duplicates</dt>
        <dd>
          {a.possible_duplicates.length
            ? a.possible_duplicates.map((d, i) => (
                <span key={d}>
                  {i ? ', ' : ''}
                  <Link href={`/admin/incidents/${d}`}>{d}</Link>
                </span>
              ))
            : 'None in the same place within a week'}
        </dd>
        {a.possible_groups?.length ? (
          <>
            <dt className="font-semibold">Leads nearby</dt>
            <dd>
              {a.possible_groups.map((g, i) => (
                <span key={g}>
                  {i ? ', ' : ''}
                  <Link href={`/admin/leads/${g}`}>{groupKey(g)}</Link>
                </span>
              ))}
              : other leads in the same place within a week, which other articles reported
            </dd>
          </>
        ) : null}
        {m ? (
          <>
            <dt className="font-semibold">{m.groups?.length ? 'Compared with records and leads' : 'Compared with records'}</dt>
            <dd>
              {m.incident_id ? (
                <>
                  The same incident as <Link href={`/admin/incidents/${m.incident_id}`}>{m.incident_id}</Link>
                </>
              ) : m.lead_id ? (
                <>
                  The same incident as lead <Link href={`/admin/leads/${m.lead_id}`}>{groupKey(m.lead_id)}</Link>, which other articles reported
                </>
              ) : (
                `None of ${[...m.candidates, ...(m.groups ?? []).map((g) => `lead ${groupKey(g)}`)].join(', ') || 'the records nearby'}`
              )}{' '}
              ({m.confidence} confidence): {m.reason}
              {m.supported_sentences.length ? ` It reports sentence${m.supported_sentences.length === 1 ? '' : 's'} ${m.supported_sentences.join(', ')} of its summary.` : ''}
              {m.new_information ? ' It reports something the record does not.' : ''}
              {m.why ? ` Not added by itself: ${m.why}.` : ''}
            </dd>
          </>
        ) : null}
      </dl>
    </>
  )
}

// ---------------------------------------------------------------------------
// A lead with no reading (a public submission, the keyword rule, a failed
// reading), or one already triaged: the details, and triage by hand
// ---------------------------------------------------------------------------

type LeadData = NonNullable<Awaited<ReturnType<typeof getLead>>>

async function Manual({
  lead,
  sub,
  reading: a,
  model,
  note,
  reports,
}: {
  lead: LeadData['lead']
  sub: LeadData['sub']
  reading: StoredAssessment | null
  model: string | null
  note: string | null
  reports: readonly LeadReport[]
}) {
  const s = sub?.submission
  const suggestedFips = a?.state_code ? stateByCode(a.state_code)?.fips : undefined
  const scanDay = a?.incident_date && /^\d{4}-\d{2}-\d{2}$/.test(a.incident_date) ? a.incident_date : null
  const check = s?.incidentDate && s.stateFips ? { date: s.incidentDate, fips: s.stateFips, city: s.city, text: s.whatHappened } : scanDay && suggestedFips ? { date: scanDay, fips: suggestedFips, city: a?.city ?? null, text: `${lead.headline} ${a?.summary ?? ''}` } : null
  const dupes = check ? await findDuplicates({ id: null, dateStart: check.date, stateFips: check.fips, city: check.city, lat: null, lng: null, text: check.text }) : []

  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <div className="min-w-0 space-y-4">
        {sub ? <SubmissionDetails data={sub} /> : null}
        {lead.source !== 'submission' && (a || note) ? (
          <section aria-labelledby="scan-h" className="card p-4">
            <h2 id="scan-h" className="text-lg">
              The morning scan’s reading
            </h2>
            {a ? <ScanReadingList a={a} model={model} /> : <p className="mt-2">{note}</p>}
          </section>
        ) : null}
        {reports.length > 1 ? <Reports reports={reports} /> : null}
        {lead.url ? (
          <p>
            Link:{' '}
            <a href={lead.url} target="_blank" rel="noopener noreferrer nofollow" className="break-all">
              {lead.url}
            </a>
          </p>
        ) : null}
        <section aria-labelledby="dupes-h" className="card p-4">
          <h2 id="dupes-h" className="mb-2 text-lg">
            Possible duplicates (±3 days, same city or similar text)
          </h2>
          {dupes.length ? (
            <ul className="space-y-1 text-base">
              {dupes.map((d) => (
                <li key={d.id}>
                  <Link href={`/admin/incidents/${d.id}`}>{d.id}</Link> — {d.title}{' '}
                  <span className="text-sm text-muted">
                    ({formatDate(d.dateStart)}
                    {d.sameCity ? ', same city' : ''})
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">{check ? 'None found.' : 'Needs a date and state to check.'}</p>
          )}
        </section>
      </div>
      {lead.status === 'new' ? (
        <aside aria-labelledby="triage-h" className="card h-fit p-4">
          <h2 id="triage-h" className="mb-1 text-xl">
            Triage
          </h2>
          <p className="hint mb-3">
            {lead.source === 'submission'
              ? 'A report sent through the site. Decide what it is; a new incident becomes a draft for you to complete.'
              : 'Claude has not read this article (see the scan’s note), so there is no record to vote on. Decide what it is.'}
          </p>
          <ActionForm action={triageAction} submitLabel="Save triage decision" className="space-y-3">
            <input type="hidden" name="id" value={lead.id} />
            <fieldset className="space-y-2">
              <legend className="label">Decision</legend>
              {(['new_incident', 'update', 'duplicate', 'out_of_scope'] as const).map((d) => (
                <div key={d} className="flex items-start gap-2">
                  <input id={`decision-${d}`} type="radio" name="decision" value={d} required className="mt-1.5 h-4 w-4 shrink-0 accent-accent" aria-describedby={`help-${d}`} />
                  <div>
                    <label htmlFor={`decision-${d}`} className="text-base font-semibold">
                      {LEAD_STATUS_META[d].label}
                    </label>
                    <p id={`help-${d}`} className="hint">
                      {DECISION_HELP[d]}
                    </p>
                  </div>
                </div>
              ))}
            </fieldset>
            <div>
              <label htmlFor="incidentId" className="label">
                Existing record id (for update or duplicate)
              </label>
              <input id="incidentId" name="incidentId" className="control tabular" defaultValue={dupes[0]?.id ?? ''} aria-describedby="incidentId-hint" />
              <p id="incidentId-hint" className="hint mt-1">
                {dupes[0] ? `Filled in with the closest match, ${dupes[0].id}: “${dupes[0].title}”.` : 'For example US-2026-0412.'}
              </p>
            </div>
            <div>
              <label htmlFor="stateFips" className="label">
                State (for a new incident)
              </label>
              <select id="stateFips" name="stateFips" className="control" defaultValue={s?.stateFips ?? suggestedFips ?? ''}>
                <option value="">Choose</option>
                {US_STATES.map((st) => (
                  <option key={st.fips} value={st.fips}>
                    {st.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="incidentType" className="label">
                Incident type (for a new incident)
              </label>
              <select id="incidentType" name="incidentType" className="control" defaultValue={a?.incident_types[0] ?? ''}>
                <option value="">Choose</option>
                {INCIDENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t} — {INCIDENT_TYPE_META[t].label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="reason" className="label">
                Reason (required for out of scope)
              </label>
              <input id="reason" name="reason" className="control" list="common-reasons" />
              <datalist id="common-reasons">
                {COMMON_REASONS.map((r) => (
                  <option key={r} value={r} />
                ))}
              </datalist>
            </div>
          </ActionForm>
        </aside>
      ) : null}
    </div>
  )
}
