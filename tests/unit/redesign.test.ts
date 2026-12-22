/**
 * The redesign's pieces with rules of their own: a record's case progress,
 * the shades of the map drawn in diamonds, and the map's grid.
 */
import { describe, expect, it } from 'vitest'
import diamonds from '@/geo/us-diamonds.json'
import { caseProgress, stepDate } from '@/lib/case-progress'
import { describeClasses, diamondClasses, stepOf } from '@/lib/diamonds'
import { US_STATES } from '@/lib/states'

describe('case progress', () => {
  const at = (date: string, event_type: string) => ({ date, event_type }) as never

  it('fills the steps dated events show and says "not yet" after the latest', () => {
    const steps = caseProgress({
      events: [at('2026-12-11', 'reported'), at('2026-12-13', 'arrested'), at('2026-12-16', 'charged')],
      status: 'charged',
      dateStart: '2026-12-11',
    })
    expect(steps.map((s) => [s.label, s.done, s.text])).toEqual([
      ['Reported', true, 'Dec 11'],
      ['Arrest made', true, 'Dec 13'],
      ['Charged', true, 'Dec 16'],
      ['In court', false, 'Not yet'],
      ['Outcome', false, 'Not yet'],
    ])
  })

  it('names the outcome, and a step skipped on the way is "not recorded"', () => {
    const steps = caseProgress({
      events: [at('2026-01-05', 'charged'), at('2027-03-03', 'convicted')],
      status: 'convicted',
      dateStart: '2026-01-02',
    })
    expect(steps.find((s) => s.key === 'arrest')!.text).toBe('Not recorded')
    expect(steps.find((s) => s.key === 'court')!.text).toBe('Not recorded')
    // Another year than the incident's says its year.
    expect(steps.find((s) => s.key === 'outcome')!.text).toBe('Convicted, March 3, 2027')
  })

  it('says why a case stopped: no arrest, charges declined, or closed', () => {
    const noArrest = caseProgress({ events: [at('2026-05-01', 'no_arrest')], status: 'no_arrest', dateStart: '2026-04-30' })
    expect(noArrest.find((s) => s.key === 'arrest')!.text).toBe('No arrest')
    expect(noArrest.find((s) => s.key === 'reported')!.text).toBe('May 1')
    const declined = caseProgress({ events: [at('2026-05-01', 'not_prosecuted')], status: 'not_prosecuted', dateStart: '2026-04-30' })
    expect(declined.find((s) => s.key === 'charged')!.text).toBe('Charges declined')
    expect(declined.find((s) => s.key === 'court')!.text).toBe('None')
  })

  it('falls back to the first source, then the incident date, for "reported"; unknown status is "not known"', () => {
    const steps = caseProgress({ events: [], status: 'unknown', dateStart: '2026-02-10', sourceDates: [null, '2026-02-12', '2026-02-11'] })
    expect(steps[0]!.text).toBe('Feb 11')
    expect(steps.slice(1).every((s) => s.text === 'Not known')).toBe(true)
    expect(caseProgress({ events: [], status: 'reported', dateStart: '2026-02-10' })[0]!.text).toBe('Feb 10')
    expect(stepDate('2025-09-04', '2026')).toBe('Sept 4, 2025')
  })
})

describe('map drawn in diamonds', () => {
  it('keeps the drawn grid: 1,840 diamonds over the 50 states and D.C.', () => {
    const states = diamonds.states as Record<string, string[]>
    const all = Object.values(states).flat()
    expect(all).toHaveLength(1840)
    expect(new Set(all).size).toBe(1840)
    const fips = new Set(US_STATES.filter((s) => !s.territory).map((s) => s.fips))
    expect(new Set(Object.keys(states))).toEqual(fips)
    expect(diamonds.shape).toBe('l5.8-5.4 5 5-5.8 5.4z')
  })

  it('shades states in up to four classes, none the dimmest and the most the brightest', () => {
    expect(diamondClasses(0)).toEqual([])
    expect(diamondClasses(1).map((c) => c.step)).toEqual([4])
    expect(diamondClasses(3).map((c) => [c.min, c.max, c.step])).toEqual([
      [1, 1, 2],
      [2, 2, 3],
      [3, 3, 4],
    ])
    const classes = diamondClasses(120)
    expect(classes).toHaveLength(4)
    expect(classes[0]!.min).toBe(1)
    expect(classes.at(-1)!.max).toBe(120)
    expect(stepOf(0, classes)).toBe(0)
    expect(stepOf(1, classes)).toBe(1)
    expect(stepOf(120, classes)).toBe(4)
    expect(describeClasses(diamondClasses(2))).toBe('From dimmest to brightest: no records, then 1, 2 records.')
  })
})
