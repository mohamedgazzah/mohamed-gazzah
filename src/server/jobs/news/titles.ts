/**
 * Matching an article found somewhere (a sitemap, a web search) to a Google
 * News item: by its headline (titleCloseness) and by its outlet
 * (outletMatches). Google News adds " - Outlet" to a headline
 * (publisherHeadline).
 */
import 'server-only'
import { WIRE_SERVICES, registeredDomain } from '@/lib/news-sources'
import { sourceTitle } from './autopublish'

/** Words, folded: lower case, no accents, letters and digits only. */
export function titleWords(s: string): string[] {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
}

/** The headline as the publisher wrote it: Google News adds " - Outlet". */
export function publisherHeadline(headline: string, outlet: string | null): string {
  return outlet?.trim() ? sourceTitle(headline, outlet.trim()) : headline.trim()
}

/** A title without a trailing " | Site" or " - Site" of a few words, as a page's title often ends. */
function withoutSiteName(title: string): string {
  const m = /^(.*\S)\s+[|\-–—]\s+([^|\-–—]+)$/.exec(title.trim())
  return m && m[2]!.trim().split(/\s+/).length <= 6 ? m[1]! : title
}

/**
 * How closely two titles match, 0 to 1: shared words over all words (the Dice
 * coefficient), with or without a site name at the end; 0.9 when the shorter,
 * of six words or more, is how the longer begins (a feed that cut it short).
 */
export function titleCloseness(headline: string, title: string): number {
  const score = (a: string[], b: string[]) => {
    if (!a.length || !b.length) return 0
    const left = new Map<string, number>()
    for (const w of a) left.set(w, (left.get(w) ?? 0) + 1)
    let shared = 0
    for (const w of b) {
      const n = left.get(w) ?? 0
      if (n > 0) {
        shared += 1
        left.set(w, n - 1)
      }
    }
    const [short, long] = a.length <= b.length ? [a, b] : [b, a]
    const begins = short.length >= 6 && short.every((w, i) => long[i] === w)
    return Math.max((2 * shared) / (a.length + b.length), begins ? 0.9 : 0)
  }
  const h = titleWords(headline)
  return Math.max(score(h, titleWords(title)), score(h, titleWords(withoutSiteName(title))))
}

/** A title this close or closer is the same article's. */
export const TITLE_MATCH = 0.85

/** Words that name no outlet in particular, so they do not match one alone. */
const GENERIC = new Set(
  'the news daily weekly online media network today local live digital report reports world post press times herald tribune journal star sun gazette observer channel radio tv com org net magazine'.split(
    ' ',
  ),
)

/** The news agencies, by the names Google News gives them, and their own domains. */
const WIRE_NAMES: Record<string, string> = Object.fromEntries([
  ...WIRE_SERVICES.map((w) => [titleWords(w.name).join(' '), w.key]),
  ['the associated press', 'apnews.com'],
  ['ap', 'apnews.com'],
  ['ap news', 'apnews.com'],
  ['afp', 'afp.com'],
])

/**
 * The outlet Google News named is the one at this address (its domain: AFRO
 * News at afro.com, WISN at wisn.com, Wisconsin Public Radio at wpr.org), or
 * that names itself so on its page (its site name: Milwaukee Journal Sentinel
 * at jsonline.com). A news agency only at its own domain.
 */
export function outletMatches(outlet: string | null, at: { url?: string | null; siteName?: string | null }): boolean {
  const name = titleWords(outlet ?? '')
  if (!name.length) return false
  const compact = name.join('')
  const distinctive = name.filter((w) => w.length >= 4 && !GENERIC.has(w))
  const wire = WIRE_NAMES[name.join(' ')]
  const domain = at.url ? registeredDomain(at.url) : null
  if (wire) return domain === wire || (wire === 'apnews.com' && domain === 'ap.org')
  if (domain) {
    const label = domain.split('.')[0]!
    const initials = name.filter((w) => w !== 'the' && w !== 'of' && w !== 'and').map((w) => w[0]).join('')
    if (label.length >= 3 && compact === label) return true
    if (compact.length >= 4 && !GENERIC.has(compact) && label.includes(compact)) return true
    if (label.length >= 4 && !GENERIC.has(label) && compact.includes(label)) return true
    if (distinctive.some((w) => label.includes(w))) return true
    if (initials.length >= 3 && label.startsWith(initials)) return true
  }
  const site = titleWords(at.siteName ?? '')
  if (site.length) {
    const sc = site.join('')
    if (sc === compact) return true
    if (compact.length >= 4 && !GENERIC.has(compact) && sc.includes(compact)) return true
    if (sc.length >= 4 && !GENERIC.has(sc) && compact.includes(sc)) return true
    if (distinctive.some((w) => site.includes(w))) return true
  }
  return false
}
