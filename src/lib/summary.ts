/**
 * Summaries are 2–4 neutral sentences, each ending in a source marker like
 * [1] or [1][3] that points at the numbered sources list.
 */
export type SummarySegment = { kind: 'text'; text: string } | { kind: 'marker'; n: number }

const MARKER = /\[(\d{1,3})\]/g

export function parseSummary(summary: string): SummarySegment[] {
  const out: SummarySegment[] = []
  let last = 0
  for (const m of summary.matchAll(MARKER)) {
    if (m.index! > last) out.push({ kind: 'text', text: summary.slice(last, m.index) })
    out.push({ kind: 'marker', n: Number(m[1]) })
    last = m.index! + m[0].length
  }
  if (last < summary.length) out.push({ kind: 'text', text: summary.slice(last) })
  return out
}

/** Plain text without markers, for cards, meta descriptions and search. */
export function stripMarkers(summary: string): string {
  return summary.replace(MARKER, '').replace(/\s+([.,;:])/g, '$1').replace(/\s{2,}/g, ' ').trim()
}

export function firstSentence(summary: string): string {
  const first = splitSentences(summary)[0]
  return first ? stripMarkers(first) : stripMarkers(summary)
}

// Words a period follows inside a sentence: months, titles and ranks, street, place and company words.
const ABBREVIATIONS = new Set(
  (
    'Jan Feb Mar Apr Jun Jul Aug Sep Sept Oct Nov Dec Mr Mrs Ms Dr Prof Rev Fr St Ste Mt Ft Jr Sr No Nos Gov Sen Rep ' +
    'Lt Sgt Capt Col Gen Maj Cpl Det Insp Supt Hon Ave Blvd Rd Hwy Rte Dept Univ Co Corp Inc Ltd Bros vs etc approx'
  ).split(' '),
)

/** Whether the period that ends `text` belongs to an abbreviation ("Nov.", "St.", "U.S.", "J."), not to the sentence. */
function abbreviationEnds(text: string): boolean {
  const word = /([\p{L}.]+)\.$/u.exec(text)?.[1]
  if (!word) return false
  return ABBREVIATIONS.has(word) || /^(?:\p{L}\.)+\p{L}$/u.test(word) || /^\p{Lu}$/u.test(word)
}

// The end of a sentence: . ! or ?, then any closing quotes or brackets and the source markers, then a space and a new sentence.
const SENTENCE_END = /([.!?])(["”’)\]]*)((?:\[\d{1,3}\])*)(\s+)(?=[\p{Lu}0-9“"(])/gu

/**
 * Split into sentences, keeping trailing markers with the sentence they end.
 * A source marker always ends a sentence. Without one, a period after an
 * abbreviation does not ("Nov. 5", "the U.S. Attorney", "St. Louis"), nor
 * does punctuation inside quotation marks ("yelled, "Go back! Get out!"").
 */
export function splitSentences(summary: string): string[] {
  const text = summary.trim()
  if (!text) return []
  // Quotation marks are followed only when they pair up; otherwise one left open would join the rest.
  const straight = (text.match(/"/g) ?? []).length
  const quotesPair = straight % 2 === 0 && (text.match(/“/g) ?? []).length === (text.match(/”/g) ?? []).length
  const quoted = (upTo: string) => quotesPair && ((upTo.match(/"/g) ?? []).length % 2 === 1 || (upTo.match(/“/g) ?? []).length > (upTo.match(/”/g) ?? []).length)
  const out: string[] = []
  let start = 0
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = m.index! + m[1]!.length + m[2]!.length + m[3]!.length
    if (!m[3]) {
      if (m[1] === '.' && !m[2] && abbreviationEnds(text.slice(start, m.index! + 1))) continue
      if (quoted(text.slice(0, end))) continue
    }
    out.push(text.slice(start, end).trim())
    start = end + m[4]!.length
  }
  out.push(text.slice(start).trim())
  return out.filter(Boolean)
}

export type SummaryIssue = { kind: 'sentence_without_marker' | 'unknown_source' | 'sentence_count'; detail: string }

/** Checks the review checklist relies on: every sentence cites a source that exists. */
export function lintSummary(summary: string, sourceCount: number): SummaryIssue[] {
  const issues: SummaryIssue[] = []
  const sentences = splitSentences(summary)
  if (sentences.length < 2 || sentences.length > 4) {
    issues.push({ kind: 'sentence_count', detail: `The summary has ${sentences.length} sentence(s); the standard is 2–4.` })
  }
  for (const s of sentences) {
    if (!/(\[\d{1,3}\])+$/.test(s)) {
      issues.push({ kind: 'sentence_without_marker', detail: `No source marker at the end of: “${s.slice(0, 80)}”` })
    }
  }
  for (const m of summary.matchAll(MARKER)) {
    const n = Number(m[1])
    if (n < 1 || n > sourceCount) issues.push({ kind: 'unknown_source', detail: `Marker [${n}] does not match a source.` })
  }
  return issues
}
