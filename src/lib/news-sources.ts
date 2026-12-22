/**
 * Counting independent news outlets (DECISIONS.md, item 92). A record the news
 * scan published moves from V1 (single-source report) to V2 (independently
 * reported) once two or more independent news outlets are among its sources.
 *
 * A source's publisher is the registered domain of its address (washingtonpost.com
 * for www.washingtonpost.com/…), except a wire story that another outlet carries:
 * that counts as the news agency's (claim attribution "Associated Press",
 * "Reuters" or "Agence France-Presse"), so the same AP report on ten local sites
 * counts once. Only news sources count; advocacy releases and social-media posts
 * are sources, but not outlets.
 *
 * Mirrors record.registered_domain(), record.source_publisher() and
 * record.independent_outlets() in drizzle/0008_news_coverage.sql, which the
 * database checks every record the scan publishes against
 * (tests/db/news-coverage.test.ts keeps the two in sync). Pure, no dependencies.
 */

/** The news agencies whose stories other outlets carry, as the scan names them in claim attribution. */
export const WIRE_SERVICES = [
  { name: 'Associated Press', key: 'apnews.com' },
  { name: 'Reuters', key: 'reuters.com' },
  { name: 'Agence France-Presse', key: 'afp.com' },
] as const
export type WireService = (typeof WIRE_SERVICES)[number]['name']

const HOST = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/(?:[^/?#@]*@)?([^/?#:]+)/
/** Second-level labels under a country code that are not a publisher of their own (bbc.co.uk, abc.net.au). */
const MULTI_PART_SUFFIX = /\.(com|co|org|net|gov|edu|ac|or|ne|go)\.[a-z]{2}$/

/** The registered domain of an address: its host without www./m./amp./mobile., cut to the name a publisher registers. */
export function registeredDomain(url: string | null | undefined): string | null {
  const m = url ? HOST.exec(url) : null
  if (!m) return null
  const host = m[1]!
    .toLowerCase()
    .replace(/\.+$/, '')
    .replace(/^(www|m|amp|mobile)\./, '')
  if (!host.includes('.')) return null
  const labels = host.split('.')
  return labels.slice(MULTI_PART_SUFFIX.test(host) ? -3 : -2).join('.')
}

const ATTRIBUTION: Record<string, string> = {
  'associated press': 'apnews.com',
  'the associated press': 'apnews.com',
  ap: 'apnews.com',
  'ap news': 'apnews.com',
  reuters: 'reuters.com',
  'agence france-presse': 'afp.com',
  'agence france presse': 'afp.com',
  afp: 'afp.com',
}

/** Who published a source, for counting outlets: the news agency for a wire story, else the registered domain. */
export function sourcePublisher(url: string | null | undefined, claimAttribution: string | null | undefined): string | null {
  const wire = ATTRIBUTION[(claimAttribution ?? '').trim().toLowerCase()]
  if (wire) return wire
  const domain = registeredDomain(url)
  return domain === 'ap.org' ? 'apnews.com' : domain
}

type SourceLike = {
  url: string
  /** Either spelling: a public snapshot's source, or an editor's draft source. */
  source_type?: string
  sourceType?: string
  claim_attribution?: string | null
  claimAttribution?: string | null
}

/** The independent news outlets among a record's sources. */
export function independentOutlets(sources: readonly SourceLike[]): number {
  const keys = new Set<string>()
  for (const s of sources) {
    if ((s.source_type ?? s.sourceType) !== 'news') continue
    const key = sourcePublisher(s.url, s.claim_attribution ?? s.claimAttribution)
    if (key) keys.add(key)
  }
  return keys.size
}

/** V2 once two or more independent news outlets report it; V1 before. */
export function levelFromNews(sources: readonly SourceLike[]): 'V1' | 'V2' {
  return independentOutlets(sources) >= 2 ? 'V2' : 'V1'
}

/**
 * The news agency whose story a page carries, when another outlet publishes it:
 * its dateline ("WASHINGTON (AP) —", "(Reuters) -"), its credit line ("Copyright
 * 2026 The Associated Press"), or a byline naming the agency. Null on the
 * agency's own site (its domain already says so) and when nothing says so.
 */
export function wireServiceOf(page: { url: string; text: string; author?: string | null }): WireService | null {
  const own = registeredDomain(page.url)
  const head = page.text.slice(0, 600)
  const author = (page.author ?? '').trim()
  const found: WireService | null =
    /\(AP\)\s*[—–-]/.test(head) || /Copyright \d{4} The Associated Press/i.test(page.text) || /^(by )?(the )?associated press$/i.test(author)
      ? 'Associated Press'
      : /\(Reuters\)\s*[—–-]/.test(head) || /^(by )?reuters$/i.test(author)
        ? 'Reuters'
        : /\(AFP\)\s*[—–-]/.test(head) || /^(by )?(afp|agence france-presse)$/i.test(author)
          ? 'Agence France-Presse'
          : null
  if (!found) return null
  const key = WIRE_SERVICES.find((w) => w.name === found)!.key
  return own === key || (key === 'apnews.com' && own === 'ap.org') ? null : found
}
