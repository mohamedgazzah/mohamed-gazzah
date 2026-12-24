/**
 * Counting independent news outlets (DECISIONS.md, item 93). A record the news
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

/** The name a byline gives: without "By", and for a profile address ("https://www.kbia.org/people/associated-press") its last part, in words. */
export function bylineName(author: string | null | undefined): string {
  const a = (author ?? '').trim()
  if (!/^https?:\/\//i.test(a)) return a.replace(/^by\s+/i, '').trim()
  const last = a.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() ?? ''
  return last.replace(/[-_+]+/g, ' ').trim()
}

/** Null for a news agency's story on its own site: its domain already says so. */
function onOwnSite(url: string, found: WireService | null): WireService | null {
  if (!found) return null
  const own = registeredDomain(url)
  const key = WIRE_SERVICES.find((w) => w.name === found)!.key
  return own === key || (key === 'apnews.com' && own === 'ap.org') ? null : found
}

/**
 * The news agency whose story a page carries, when another outlet publishes it:
 * its dateline ("WASHINGTON (AP) —", "(Reuters) -"), its credit line ("Copyright
 * 2026 The Associated Press", or CBS News's "/ CBS/AP" under the date), or a
 * byline naming the agency ("By Jane Doe, Associated Press Writer"). A story
 * an outlet wrote with the agency's ("CBS/AP") counts as the agency's: it is
 * not reporting of its own. Null on the agency's own site (its domain already
 * says so) and when nothing says so.
 */
export function wireServiceOf(page: { url: string; text: string; author?: string | null }): WireService | null {
  const head = page.text.slice(0, 600)
  const author = bylineName(page.author)
  const found: WireService | null =
    /\(AP\)\s*[—–-]/.test(head) ||
    /^\/\s*(?:[^/\n]{1,40}\/)?AP\s*$/m.test(head) ||
    /Copyright \d{4} The Associated Press/i.test(page.text) ||
    /\bBy [^\n]{2,80}, Associated Press [Ww]riters?\b/.test(page.text) ||
    /^(by )?(the )?associated press$/i.test(author)
      ? 'Associated Press'
      : /\(Reuters\)\s*[—–-]/.test(head) || /^\/\s*(?:[^/\n]{1,40}\/)?Reuters\s*$/m.test(head) || /^(by )?reuters$/i.test(author)
        ? 'Reuters'
        : /\(AFP\)\s*[—–-]/.test(head) || /^(by )?(afp|agence france-presse)$/i.test(author)
          ? 'Agence France-Presse'
          : null
  return onOwnSite(page.url, found)
}

/**
 * The news agency whose story a source found by research carries, as the
 * research recorded it: in the outlet's name ("The Vindicator (AP)", "Reuters
 * (via Yahoo News)"), in its byline, or in what its reading says of it ("CBS
 * News (AP) reports…"). Null on the agency's own site, and when none says so;
 * its page may still say so (wireServiceOf()).
 */
export function wireNamed(source: { url: string; outlet?: string | null; author?: string | null; reason?: string | null }): WireService | null {
  const outlet = (source.outlet ?? '').trim()
  const author = bylineName(source.author)
  const said = `${outlet} ${source.reason ?? ''}`
  const found: WireService | null =
    /\((?:the )?(?:AP|Associated Press)\)/i.test(said) || /^(?:the )?Associated Press\b/i.test(outlet) || /^(by )?(the )?(associated press|AP)$/i.test(author)
      ? 'Associated Press'
      : /\(Reuters\)/i.test(said) || /^Reuters\b/i.test(outlet) || /^(by )?reuters$/i.test(author)
        ? 'Reuters'
        : /\((?:AFP|Agence France-Presse)\)/i.test(said) || /^(?:AFP|Agence France-Presse)\b/i.test(outlet) || /^(by )?(afp|agence france-presse)$/i.test(author)
          ? 'Agence France-Presse'
          : null
  return onOwnSite(source.url, found)
}
