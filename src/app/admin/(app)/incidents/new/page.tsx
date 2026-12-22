import { RecordEditor } from '@/components/admin/RecordEditor'
import { SINGLE_EDITOR_LABEL } from '@/lib/single-editor'
import { caseOptions } from '@/server/admin/cases'
import { emptyDraft, soleEditorId } from '@/server/admin/incidents'
import { requireUser } from '@/server/admin/session'

export const metadata = { title: 'New record' }

export default async function NewRecordPage() {
  const me = await requireUser('contributor')
  const [cases, soleEditor] = await Promise.all([caseOptions(), soleEditorId()])
  return (
    <>
      <h1 className="mb-2 text-2xl">Draft a new record</h1>
      <p className="mb-6 hint">
        {soleEditor === me.id
          ? `Drafts are private. You are the only editor (one-editor mode), so you review and publish your own records; each says “${SINGLE_EDITOR_LABEL}” Once a second account can review, a second editor reviews every record again.`
          : 'Drafts are private. A second editor reviews every record before a senior editor publishes it.'}
      </p>
      <RecordEditor initial={emptyDraft()} cases={cases} isNew />
    </>
  )
}
