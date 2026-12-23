/**
 * An article page's text, and whether it is the whole article (DECISIONS.md,
 * item 106). The text is found with Mozilla Readability (the reader view of
 * Firefox) in the page as a browser would parse it (jsdom; no script is run
 * and nothing else is loaded), which keeps an article's paragraphs and leaves
 * out its site's menus, links and lists of other stories. Its paragraphs are
 * kept apart, and nothing is cut short but a very long page (MAX_TEXT).
 *
 * The text counts as the whole article only when none of these says it is not:
 *  - a video's page (its address, or the page says it is a video);
 *  - wording that the rest of the article is elsewhere or behind a sign-in or
 *    a subscription ("continue reading", "read full article", "already a
 *    subscriber": GATE);
 *  - less than STATED_SHARE of the length the page states (JSON-LD wordCount);
 *  - a paywalled page (JSON-LD isAccessibleForFree false) giving less than
 *    that, or than TEASER_WORDS when it states none.
 * The careful model then says too whether the text is the whole article for
 * its headline (`complete`, ./assess.ts). A short page is not taken for part
 * of an article by its length alone: a brief is often short, and the model
 * tells it from a teaser.
 */
import 'server-only'
import { Readability } from '@mozilla/readability'
import { JSDOM, VirtualConsole } from 'jsdom'
import { MIN_ARTICLE_WORDS, STATED_SHARE, TEASER_WORDS, articleSignals, articleText, decodeEntities } from './parse'

/** The most text given to the model: a page longer than this (a live blog, say) is cut here. */
export const MAX_TEXT = 50_000

/** Elements that end a paragraph, so their text is not run together with the next. */
const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figcaption, td, th, dt, dd, div, section, article, header, footer, tr, ul, ol, table, figure'

/** What a page's text is, found with Readability: paragraphs apart, spaces folded. */
export function readableText(html: string, url: string): string {
  // Scripts, styles and drawings say nothing of the article, and jsdom would parse them.
  const lean = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|svg|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  let dom: JSDOM | null = null
  try {
    dom = new JSDOM(lean, { url, virtualConsole: new VirtualConsole() })
    const doc = dom.window.document
    const parsed = new Readability<Node>(doc, { serializer: (el) => el }).parse()
    const root = parsed?.content
    if (!root || !(root instanceof dom.window.Element)) return ''
    for (const el of root.querySelectorAll(BLOCKS)) el.append(doc.createTextNode('\n\n'))
    for (const br of root.querySelectorAll('br')) br.replaceWith(doc.createTextNode('\n'))
    return tidy(root.textContent ?? '')
  } catch {
    return ''
  } finally {
    dom?.window.close()
  }
}

function tidy(text: string): string {
  return text
    .replace(/[ \t\f\v\u00a0\u200b]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const wordsOf = (text: string): number => text.split(/\s+/).filter(Boolean).length

/**
 * Wording that the article goes on elsewhere, or behind a sign-in or a
 * subscription. A newsletter's "sign up" is not among it: many whole
 * articles ask for that. Nor is a note that the article was first published
 * elsewhere ("originally appeared in"): a whole article republished says so.
 */
export const GATE =
  /(complete|full|entire|rest of (?:the|this|my)) (?:article|story|post|piece)[^.]{0,40}\b(?:here|at|on)\b|continue reading|read (?:the )?(?:full|complete|entire|rest|more) (?:article|story)|subscribe (?:now )?to (?:continue|read)|this (?:article|story|content) is (?:for|only available to) (?:subscribers|members)|already a subscriber|to read this article/i

/** A video's page: by its address, or as the page describes itself. */
export function isVideoPage(html: string, url: string): boolean {
  try {
    if (/\/videos?\//i.test(new URL(url).pathname)) return true
  } catch {
    return false
  }
  const head = html.slice(0, 300_000)
  const ogType = /<meta\b[^>]*(?:property|name)=["']og:type["'][^>]*content=["']([^"']+)["']/i.exec(head) ?? /<meta\b[^>]*content=["']([^"']+)["'][^>]*(?:property|name)=["']og:type["']/i.exec(head)
  if (ogType && /^video/i.test(decodeEntities(ogType[1]!).trim())) return true
  // A page that describes a video and no article.
  return /"@type"\s*:\s*\[?\s*"VideoObject"/.test(head) && !/"@type"\s*:\s*\[?\s*"(?:News|Reportage|Analysis|Opinion)?Article"|"@type"\s*:\s*\[?\s*"BlogPosting"/.test(head)
}

export type PageText = {
  /** The article's text for the model: all of it, or what the page gives. */
  text: string
  /** The page's article words, all of them (before the cut at MAX_TEXT). */
  words: number
  /** Why this is not the whole article, in a few words for the scan log; null when nothing says it is not. */
  partial: string | null
}

/**
 * A page's article text (Readability's, or, when it finds less, the
 * paragraphs the scan read before: ./parse.ts, articleText), and why it is
 * not the whole article, if anything says so (see the top of this file).
 */
export function pageText(html: string, url: string): PageText {
  let text = readableText(html, url)
  if (wordsOf(text) < MIN_ARTICLE_WORDS) {
    const before = articleText(html, Number.POSITIVE_INFINITY)
    if (wordsOf(before) > wordsOf(text)) text = before
  }
  // The page's own length, before the scan's cut: a page longer than MAX_TEXT is not, for that, less than it states.
  const words = wordsOf(text)
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}…`
  return { text, words, partial: partialWhy(html, url, text, words) }
}

function partialWhy(html: string, url: string, text: string, words: number): string | null {
  if (isVideoPage(html, url)) return 'a video’s page, not an article'
  const gate = GATE.exec(text)
  if (gate) return `the page says “${gate[0].slice(0, 60)}”: the rest of the article is elsewhere or behind a sign-in`
  const s = articleSignals(html)
  if (s.paywalled && words < (s.statedWords ? STATED_SHARE * s.statedWords : TEASER_WORDS)) return 'behind a paywall: the page gives only the start of the article'
  if (s.statedWords && words < STATED_SHARE * s.statedWords) return `${words} of the ${s.statedWords} words the page says the article has`
  return null
}
