import { recordCitation } from '@/server/public/citation-files'

/** One record's citation as a file, for a reference manager. */
export async function GET(_request: Request, ctx: RouteContext<'/incidents/[record]/citation.bib'>) {
  const { record } = await ctx.params
  return recordCitation(record, 'bib')
}
