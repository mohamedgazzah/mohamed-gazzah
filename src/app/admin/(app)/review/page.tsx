import Link from 'next/link'
import { formatDate, formatTimestamp } from '@/lib/format'
import { SINGLE_EDITOR_LABEL } from '@/lib/single-editor'
import { reviewQueue, soleEditorId } from '@/server/admin/incidents'
import { requireUser } from '@/server/admin/session'

export const metadata = { title: 'Review queue' }

export default async function ReviewQueuePage() {
  const me = await requireUser('editor')
  const [rows, soleEditor] = await Promise.all([reviewQueue(me), soleEditorId()])
  const alone = soleEditor === me.id
  return (
    <>
      <h1 className="text-2xl">Review queue</h1>
      <p className="mt-2 hint">
        {alone
          ? `Drafts waiting for review. You are the only editor (one-editor mode), so you can review your own records too; each one you approve and publish says “${SINGLE_EDITOR_LABEL}” This ends as soon as a second account that can review exists.`
          : 'Drafts waiting for a second editor. You cannot review a record you wrote, or a revision you edited.'}
      </p>
      {rows.length === 0 ? (
        <p className="card mt-6 p-4">Nothing is waiting for review.</p>
      ) : (
        <ul className="mt-6 space-y-3">
          {rows.map((r) => (
            <li key={r.id} className="card flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <p className="font-semibold">{r.title}</p>
                <p className="text-sm text-muted tabular">
                  {r.id} · {formatDate(r.dateStart)} · revision {r.revision} · by {r.author} · updated {formatTimestamp(r.updatedAt)}
                </p>
              </div>
              {r.canReview ? (
                <span className="flex items-center gap-3">
                  {r.ownWork ? <span className="text-sm text-muted">Your own work (one-editor mode)</span> : null}
                  <Link href={`/admin/review/${r.id}`} className="btn">
                    Review
                  </Link>
                </span>
              ) : (
                <span className="text-sm text-muted">{r.whyNot}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
