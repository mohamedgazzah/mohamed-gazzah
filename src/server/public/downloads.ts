/**
 * What Explore's downloads and the API read: the matching records in the
 * list's order with the chosen columns, and the data set's version. Built on
 * the same view, WHERE clause and sort as the page, so a download holds
 * exactly the records the page counts, in the order it lists them.
 */
import 'server-only'
import { getViewSelectedFields } from 'drizzle-orm'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { PgColumn } from 'drizzle-orm/pg-core'
import { publicDb } from '@/db/public'
import { publicIncidents as pi } from '@/db/schema'
import { DICTIONARY, EXPORT_FIELDS, type DictionaryField } from '@/lib/dictionary'
import type { Filters, Sort } from '@/lib/filters'
import { isoTimestamp } from '@/lib/format'
import type { ExportRow } from '@/lib/record-formats'
import { lastUpdated, orderBy, whereClause } from './incidents'
import { listReleases } from './releases'

const allColumns = getViewSelectedFields(pi) as Record<string, PgColumn>
const byColumn = new Map(DICTIONARY.map((f) => [f.column, f]))

/** The chosen columns' dictionary entries, in the chosen order; every column when none is chosen. */
export function exportFields(columns: readonly string[] | null): DictionaryField[] {
  if (!columns) return EXPORT_FIELDS
  return columns.map((c) => byColumn.get(c)).filter((f): f is DictionaryField => !!f && f.exported)
}

const isTimestamp = (f: DictionaryField) => /timestamp|datetime/.test(f.type)

/**
 * Matching records, keyed by column name, in the list's order. `extra` adds
 * columns a format needs whatever was chosen (a point's coordinates, a
 * citation's title); `limit` and `offset` page through them (the API).
 */
export async function recordsForDownload(
  f: Filters,
  opts: { sort: Sort; fields: readonly DictionaryField[]; extra?: readonly string[]; limit?: number; offset?: number },
  db: NodePgDatabase = publicDb(),
): Promise<ExportRow[]> {
  const wanted = new Map<string, DictionaryField>()
  for (const field of [...opts.fields, ...(opts.extra ?? []).map((c) => byColumn.get(c)).filter((x): x is DictionaryField => !!x)]) wanted.set(field.column, field)
  const select = Object.fromEntries([...wanted.values()].map((field) => [field.column, allColumns[field.key]!]))
  let query = db
    .select(select)
    .from(pi)
    .where(whereClause(f))
    .orderBy(...orderBy(opts.sort))
    .$dynamic()
  if (opts.limit !== undefined) query = query.limit(opts.limit)
  if (opts.offset) query = query.offset(opts.offset)
  const rows = (await query) as ExportRow[]
  for (const row of rows)
    for (const field of wanted.values()) {
      const v = row[field.column]
      if (typeof v === 'string' && isTimestamp(field)) row[field.column] = isoTimestamp(v)
    }
  return rows
}

/** The latest nightly release and the last change to any published record, for a download's provenance. */
export async function datasetInfo(): Promise<{ version: string | null; updatedAt: string | null }> {
  const [[latest], updated] = await Promise.all([listReleases(1), lastUpdated()])
  return { version: latest?.version ?? null, updatedAt: updated ? isoTimestamp(updated) : null }
}
