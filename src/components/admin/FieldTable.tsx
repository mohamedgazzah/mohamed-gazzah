import type { FieldRow } from '@/server/admin/combine-proposal'

/**
 * A record's fields side by side, before and after a change, with the fields
 * the change touches marked: the combine page (two records and the combined
 * one) and a prepared update (the record now and as proposed).
 */
export function FieldTable({
  rows,
  before,
  after,
  label,
  caption,
  hint,
}: {
  rows: readonly FieldRow[]
  /** The versions shown before the result: each column's heading, and which version of the row it shows. */
  before: readonly { heading: string; field: 'keep' | 'retire' }[]
  /** The result's heading, shown last and marked where it changes. */
  after: string
  /** The scrolling region's name, for screen readers (and tests). */
  label: string
  caption: string
  hint: string
}) {
  return (
    <section aria-labelledby="fields-h" className="card p-4 sm:p-6">
      <h2 id="fields-h" className="text-xl">
        Field by field
      </h2>
      <p className="hint mt-1">{hint}</p>
      <div className="table-scroll mt-3" role="region" aria-label={label} tabIndex={0}>
        {/* Fixed columns: the versions share the width (the result is never pushed out of view); a phone scrolls the table. */}
        <table className={`data-table table-fixed ${before.length > 1 ? 'min-w-[44rem]' : 'min-w-[36rem]'}`}>
          <caption className="sr-only">{caption}</caption>
          <colgroup>
            <col className="w-36" />
            {before.map((b) => (
              <col key={b.heading} />
            ))}
            <col />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Field</th>
              {before.map((b) => (
                <th key={b.heading} scope="col">
                  {b.heading}
                </th>
              ))}
              <th scope="col">{after}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <th scope="row">{r.label}</th>
                {before.map((b) => (
                  <td key={b.heading} className="break-words">
                    {r[b.field]}
                  </td>
                ))}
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
