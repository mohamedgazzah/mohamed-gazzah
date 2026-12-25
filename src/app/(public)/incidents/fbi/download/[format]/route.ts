import type { NextRequest } from 'next/server'
import { fbiDownload } from '@/server/public/fbi-files'

/**
 * The FBI layer's downloads, reading the page's own parameters:
 *   /incidents/fbi/download/csv | xlsx | json   the incidents, with the FBI's columns as published
 *   /incidents/fbi/download/years-csv           incidents by year
 *   /incidents/fbi/download/states-csv          incidents by state
 */
export async function GET(request: NextRequest, ctx: RouteContext<'/incidents/fbi/download/[format]'>) {
  const { format } = await ctx.params
  return (
    fbiDownload(request.nextUrl.searchParams, format) ?? new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  )
}
