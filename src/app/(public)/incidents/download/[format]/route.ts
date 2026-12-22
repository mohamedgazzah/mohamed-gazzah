import type { NextRequest } from 'next/server'
import { exportChartNumbers, exportCsv, exportRecords, exportSummary } from '../records'

/**
 * Explore downloads by format, all reading the page's own parameters:
 *   /incidents/download/csv | xlsx | json | geojson | bib | ris   the matching records (fields=, sort=)
 *   /incidents/download/summary-csv | summary-tidy-csv | summary-xlsx   the summary table (by=, by2=)
 *   /incidents/download/chart-csv                                       a chart's numbers (by=, by2=)
 * (/incidents/download is the records CSV, and /incidents/download/states the totals by state.)
 */
export async function GET(request: NextRequest, ctx: RouteContext<'/incidents/download/[format]'>) {
  const { format } = await ctx.params
  const params = request.nextUrl.searchParams
  switch (format) {
    case 'csv':
      return exportCsv(params)
    case 'xlsx':
    case 'json':
    case 'geojson':
    case 'bib':
    case 'ris':
      return exportRecords(params, format)
    case 'summary-csv':
      return exportSummary(params, 'csv')
    case 'summary-tidy-csv':
      return exportSummary(params, 'tidy-csv')
    case 'summary-xlsx':
      return exportSummary(params, 'xlsx')
    case 'chart-csv':
      return exportChartNumbers(params)
    default:
      return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }
}
