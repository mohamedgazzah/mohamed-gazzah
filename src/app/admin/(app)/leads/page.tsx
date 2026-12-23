import Link from 'next/link'
import { ActionForm } from '@/components/admin/ActionForm'
import { INCIDENT_TYPE_META, LEAD_SOURCES, LEAD_SOURCE_META, LEAD_STATUSES, LEAD_STATUS_META, type LeadStatus } from '@/db/enums'
import { AUTO_CLOSED_REASON_PREFIX, RELEVANCE_LABELS, leadTitle } from '@/lib/news-assessment'
import { formatDate, formatTimestamp, plural } from '@/lib/format'
import { isRecordId } from '@/lib/slug'
import { stateByFips } from '@/lib/states'
import { STAGE_LABEL, openDuplicatePairs, pairWhy } from '@/server/admin/combine'
import { autoClosedCount, listLeads, type LeadFilter } from '@/server/admin/leads'
import { can } from '@/server/admin/permissions'
import { readyCount, readyProposals } from '@/server/admin/prepared-updates'
import { requireUser } from '@/server/admin/session'
import { addLeadAction } from '../../_actions/manage'

/** Possible duplicate pairs listed at the top of the inbox, the most recent first. */
const PAIRS_SHOWN = 20
/** Prepared updates ready for a vote, listed beside them, the most recent first. */
const UPDATES_SHOWN = 10

export const metadata = { title: 'Leads' }

/** What a vote on a lead did (approveLeadAction, rejectLeadAction). */
function outcome(done: unknown, record: string | null): { text: string; link: boolean } | null {
  const r = record ?? 'the record'
  switch (done) {
    case 'published':
      return { text: `Approved and published ${r}.`, link: true }
    case 'submitted':
      return { text: `Saved ${r} and sent it to the review queue: a second editor must approve it before it is published.`, link: true }
    case 'linked':
      return { text: `Marked a duplicate of ${r}, which already cites the article.`, link: true }
    case 'drafted':
      return { text: `Added the article to ${r}, which is not public yet: publish it from the record when it is ready.`, link: true }
    case 'rejected':
      return { text: 'Lead closed as out of scope.', link: false }
    case 'not_same':
      return { text: 'Noted: not the same incident. The pair will not be proposed again.', link: false }
    default:
      return null
  }
}

export default async function LeadsPage(props: PageProps<'/admin/leads'>) {
  const me = await requireUser('editor')
  const sp = await props.searchParams
  const filter: LeadFilter =
    typeof sp.status === 'string' && (LEAD_STATUSES as readonly string[]).includes(sp.status) ? (sp.status as LeadStatus) : sp.status === 'all' ? 'all' : sp.status === 'auto_closed' ? 'auto_closed' : 'new'
  // Published records that may be one incident, for those who may combine them (senior editors; in one-editor mode, the only editor).
  // One more pair than is shown, to say when there are more (each one combined or set aside makes room for the next).
  const [rows, autoClosed, pairs, updates, updatesReady] = await Promise.all([
    listLeads(filter),
    autoClosedCount(),
    can.publish(me.role) ? openDuplicatePairs({ limit: PAIRS_SHOWN + 1 }) : [],
    readyProposals(UPDATES_SHOWN),
    readyCount(),
  ])
  const record = typeof sp.record === 'string' && isRecordId(sp.record) ? sp.record : null
  const done = outcome(sp.done, record)
  const tabs: { value: LeadFilter; label: string }[] = [
    ...(['new', ...LEAD_STATUSES.filter((s) => s !== 'new')] as const).map((s) => ({ value: s, label: LEAD_STATUS_META[s].label })),
    { value: 'all', label: 'All' },
    { value: 'auto_closed', label: `Closed automatically (${autoClosed})` },
  ]
  return (
    <>
      <h1 className="text-2xl">Leads inbox</h1>
      <p className="mt-2 hint">
        Public submissions and monitor matches. Nothing here is public. For each article the morning scan has read, Claude proposes the record, or the
        record it adds to; read it and vote Approve or Reject.
      </p>
      {done ? (
        <p role="status" className="mt-3 font-semibold text-confirmed">
          {done.text}
          {done.link && record ? (
            <>
              {' '}
              <Link href={`/admin/incidents/${record}`}>Open {record}</Link>
            </>
          ) : null}
        </p>
      ) : null}
      <p className="mt-2 text-base">
        <Link href="/admin/leads/scan">Morning news scan: every article read, including the ones it skipped</Link>
      </p>
      {updates.length ? (
        <section aria-labelledby="updates-h" className="card mt-4 p-4">
          <h2 id="updates-h" className="text-lg">
            Prepared updates: {updatesReady} ready
          </h2>
          <p className="hint mt-1">
            Published records read again from their sources and the coverage found since, and written again whole. Open one to read it field by field, then
            approve it or discard it.
          </p>
          <ul className="mt-2 space-y-3 text-base">
            {updates.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-rule pt-3">
                <span className="min-w-0">
                  <Link href={`/admin/incidents/${u.incidentId}`}>{u.incidentId}</Link> — {u.title}
                  {u.readyAt ? <span className="block text-sm text-muted">Ready since {formatTimestamp(u.readyAt)}</span> : null}
                </span>
                <Link href={`/admin/incidents/${u.incidentId}/update`} className="btn min-h-9">
                  Read the update
                </Link>
              </li>
            ))}
          </ul>
          {updatesReady > updates.length ? <p className="hint mt-2">The {UPDATES_SHOWN} most recent are listed; each one decided makes room for the next.</p> : null}
        </section>
      ) : null}
      {pairs.length ? (
        <section aria-labelledby="pairs-h" className="card mt-4 p-4">
          <h2 id="pairs-h" className="text-lg">
            Possible duplicates: {pairs.length > PAIRS_SHOWN ? `the ${PAIRS_SHOWN} most recent of more than ${PAIRS_SHOWN} pairs` : plural(pairs.length, 'pair')} of
            published records
          </h2>
          <p className="hint mt-1">
            Two published records that may describe the same incident. Open a pair to read both records and the combined one, then approve it, or say they are
            not the same incident.
          </p>
          <ul className="mt-2 space-y-3 text-base">
            {pairs.slice(0, PAIRS_SHOWN).map((p) => (
              <li key={`${p.keep.id}-${p.retire.id}`} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-rule pt-3">
                <span className="min-w-0">
                  {[p.keep, p.retire].map((r) => (
                    <span key={r.id} className="block">
                      <Link href={`/admin/incidents/${r.id}`}>{r.id}</Link> — {r.title}{' '}
                      <span className="text-sm text-muted">
                        ({formatDate(r.dateStart, r.datePrecision)}
                        {r.city ? `, ${r.city}` : ''}, {r.stateCode})
                      </span>
                    </span>
                  ))}
                  <span className="block text-sm text-muted">{pairWhy(p)}</span>
                </span>
                <Link href={`/admin/incidents/${p.keep.id}/combine/${p.retire.id}`} className="btn min-h-9">
                  {STAGE_LABEL[p.stage]}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <nav aria-label="Lead status" className="mt-4 flex flex-wrap gap-2">
        {tabs.map((t) => (
          <Link key={t.value} href={`/admin/leads?status=${t.value}`} aria-current={filter === t.value ? 'page' : undefined} className={filter === t.value ? 'btn' : 'btn btn-secondary'}>
            {t.label}
          </Link>
        ))}
      </nav>
      {filter === 'auto_closed' ? (
        <p className="mt-3 hint">
          Leads the morning scan closed by itself, with its reason: out of scope (no anti-Muslim element, a roundup of headlines, or outside the
          United States), or another report of a record already on the site that adds nothing to it. They are listed only here.
        </p>
      ) : (filter === 'out_of_scope' || filter === 'all') && autoClosed ? (
        <p className="mt-3 hint">
          Not listed: {autoClosed} {autoClosed === 1 ? 'lead' : 'leads'} the scan closed by itself.{' '}
          <Link href="/admin/leads?status=auto_closed">Closed automatically</Link>
        </p>
      ) : null}
      <ul className="mt-6 space-y-3">
        {rows.map((l) => {
          // The incident, as the scan titles it; the article's own headline is listed with it as its report.
          const title = leadTitle(l.headline, l.scan)
          return (
            <li key={l.id} className="card p-4">
              <p className="text-sm text-muted tabular">
                {LEAD_SOURCE_META[l.source].label} · received {formatTimestamp(l.createdAt)}
                {l.publishedDate ? ` · date ${formatDate(l.publishedDate)}` : ''}
                {l.city ? ` · ${l.city}${l.stateFips ? `, ${stateByFips(l.stateFips)?.code}` : ''}` : ''} · {LEAD_STATUS_META[l.status].label}
                {l.incidentId ? ` · ${l.incidentId}` : ''}
              </p>
              <p className="mt-1 font-semibold">
                <Link href={`/admin/leads/${l.id}`}>{title}</Link>
              </p>
              {title !== l.headline ? (
                <p className="mt-1 text-sm text-muted">
                  {l.reports > 1 ? 'Best-informed report' : 'Report'}: {l.headline}
                </p>
              ) : null}
              {l.reports > 1 ? (
                <p className="mt-1 text-sm">
                  {l.reports} {l.source === 'research' ? 'sources' : 'news reports'} of this incident
                </p>
              ) : null}
              {filter === 'auto_closed' && l.triageReason ? (
                <p className="mt-1 text-sm">Closed: {l.triageReason.slice(AUTO_CLOSED_REASON_PREFIX.length)}</p>
              ) : l.scan ? (
                <p className="mt-1 text-sm">
                  {/* Research's reading of a research lead's source (DECISIONS.md, item 107), not the scan's. */}
                  {l.source === 'research' ? 'Research' : 'Scan'}: {RELEVANCE_LABELS[l.scan.relevance]} ({l.scan.confidence} confidence)
                  {l.scan.city || l.scan.state_code ? ` · ${[l.scan.city, l.scan.state_code].filter(Boolean).join(', ')}` : ''}
                  {l.scan.incident_types.length ? ` · ${l.scan.incident_types.map((t) => INCIDENT_TYPE_META[t].label).join(', ')}` : ''}
                  {l.scan.possible_duplicates.length ? ` · possible duplicate of ${l.scan.possible_duplicates.join(', ')}` : ''}
                </p>
              ) : l.scanNote ? (
                <p className="mt-1 text-sm text-muted">Scan: {l.scanNote}</p>
              ) : null}
            </li>
          )
        })}
      </ul>
      {rows.length === 0 ? <p className="card mt-6 p-4">{filter === 'auto_closed' ? 'The scan has closed no leads by itself.' : 'No leads with this status.'}</p> : null}
      <details className="mt-8 max-w-xl">
        <summary className="cursor-pointer font-semibold">Add a lead by hand</summary>
        <ActionForm action={addLeadAction} submitLabel="Add lead" className="mt-3 space-y-3">
          <div>
            <label htmlFor="headline" className="label">
              Headline
            </label>
            <input id="headline" name="headline" required className="control" />
          </div>
          <div>
            <label htmlFor="url" className="label">
              Link
            </label>
            <input id="url" name="url" type="url" className="control" />
          </div>
          <div>
            <label htmlFor="outlet" className="label">
              Outlet
            </label>
            <input id="outlet" name="outlet" className="control" />
          </div>
          <div>
            <label htmlFor="source" className="label">
              Where it came from
            </label>
            <select id="source" name="source" className="control" defaultValue="manual">
              {LEAD_SOURCES.filter((s) => s !== 'submission').map((s) => (
                <option key={s} value={s}>
                  {LEAD_SOURCE_META[s].label}
                </option>
              ))}
            </select>
          </div>
        </ActionForm>
      </details>
    </>
  )
}
