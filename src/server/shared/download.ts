/**
 * File downloads: text formats are streamed in pieces as they are written,
 * so a large export never sits in memory as one string; binary files (.xlsx)
 * are sent whole. Public data, cached briefly like the other downloads.
 */
import 'server-only'

const CHUNK = 64 * 1024

/** A stream of UTF-8 bytes from pieces of text, read only as fast as the client takes them. */
export function textStream(pieces: Iterable<string>): ReadableStream<Uint8Array> {
  const it = pieces[Symbol.iterator]()
  const enc = new TextEncoder()
  return new ReadableStream({
    pull(controller) {
      let buffered = ''
      for (;;) {
        const next = it.next()
        if (next.done) {
          if (buffered) controller.enqueue(enc.encode(buffered))
          controller.close()
          return
        }
        buffered += next.value
        if (buffered.length >= CHUNK) break
      }
      controller.enqueue(enc.encode(buffered))
    },
    cancel() {
      it.return?.()
    },
  })
}

export const MIME = {
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
  geojson: 'application/geo+json; charset=utf-8',
  bib: 'application/x-bibtex; charset=utf-8',
  ris: 'application/x-research-info-systems; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const

export function fileResponse(body: Iterable<string> | Uint8Array | string, type: string, name: string, cache = 'public, max-age=300, s-maxage=300'): Response {
  const payload =
    typeof body === 'string' ? body : body instanceof Uint8Array ? new Blob([new Uint8Array(body)], { type }) : textStream(body)
  return new Response(payload, {
    headers: {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`,
      'Cache-Control': cache,
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
