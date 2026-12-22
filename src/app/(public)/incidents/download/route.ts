import type { NextRequest } from 'next/server'
import { exportCsv } from './records'

/**
 * "Download these results": the current Explore filters as CSV, in the list's
 * order, with the chosen columns (`fields=`) or every column. CSV stays plain
 * data; the other formats carry their provenance (./[format]/route.ts).
 */
export async function GET(request: NextRequest) {
  return exportCsv(request.nextUrl.searchParams)
}
