/**
 * The "How can I help" page's links (DECISIONS.md, item 120): each goes where it says, in a form a
 * visitor can follow, and speech input can say what it sees.
 */
import { describe, expect, it } from 'vitest'
import { HELP_LINKS_CHECKED, HELP_SECTIONS } from '@/lib/help-links'

const links = HELP_SECTIONS.flatMap((s) => s.entries.flatMap((e) => e.links.map((l) => ({ section: s.id, entry: e.name, ...l }))))

describe('How can I help', () => {
  it('has its sections in order, each with a lead and at least one entry', () => {
    expect(HELP_SECTIONS.map((s) => s.id)).toEqual(['report', 'support', 'gaza', 'sudan', 'yemen'])
    for (const s of HELP_SECTIONS) {
      expect(s.lead.length, s.id).toBeGreaterThan(20)
      expect(s.entries.length, s.id).toBeGreaterThan(0)
    }
  })
  it('links only to secure sites, phone numbers and this site’s own pages', () => {
    for (const l of links) expect(l.href, `${l.entry}: ${l.label}`).toMatch(/^(https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/|tel:\+1\d{10}$|\/[a-z])/)
  })
  it('gives each link a full name that starts with its visible words', () => {
    for (const l of links) if (l.name) expect(l.name.startsWith(l.label), `${l.entry}: “${l.name}” does not start with “${l.label}”`).toBe(true)
  })
  it('names each organization once in a section, and never links one page twice in it', () => {
    for (const s of HELP_SECTIONS) {
      const names = s.entries.map((e) => e.name)
      expect(new Set(names).size, s.id).toBe(names.length)
      const hrefs = s.entries.flatMap((e) => e.links.map((l) => l.href))
      expect(new Set(hrefs).size, s.id).toBe(hrefs.length)
    }
  })
  it('says when the links were checked', () => {
    expect(HELP_LINKS_CHECKED).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
