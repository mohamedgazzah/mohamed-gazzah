import { WORKFLOW_STATUS_META, type WorkflowStatus } from '@/db/enums'
import { AUTO_PUBLISHED_LABEL, AUTO_PUBLISHED_SOURCES_LABEL } from '@/lib/auto-publish'

export function StatusPill({ status, live, auto }: { status: WorkflowStatus; live?: number | null; auto?: boolean | null }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className="badge badge-box" title={WORKFLOW_STATUS_META[status].description}>
        {WORKFLOW_STATUS_META[status].label}
      </span>
      {live ? <span className="badge badge-box border-confirmed text-confirmed">Live: revision {live}</span> : null}
      {/* The live version was published without an editor (by the news scan or by research): no editor has reviewed it. */}
      {live && auto ? (
        <span className="badge badge-box border-dashed text-severe" title={`Public label: ${AUTO_PUBLISHED_LABEL} or ${AUTO_PUBLISHED_SOURCES_LABEL}`}>
          Published automatically, not reviewed
        </span>
      ) : null}
    </span>
  )
}
