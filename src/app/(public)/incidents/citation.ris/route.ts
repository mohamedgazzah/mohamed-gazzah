import type { NextRequest } from 'next/server'
import { viewCitation } from '@/server/public/citation-files'

/** "Cite this view" as a file: the data set, this view's permanent address and the access date. */
export async function GET(request: NextRequest) {
  return viewCitation(request.nextUrl.searchParams, 'ris')
}
