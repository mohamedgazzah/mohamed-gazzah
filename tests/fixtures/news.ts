import type { NewsAssessment } from '@/lib/news-assessment'

/** The fields of a reading an article leaves unstated, for building test readings. */
export const NOT_STATED = {
  outside_us: false,
  roundup: false,
  complete: true,
  incident_end_date: null,
  county: null,
  target_attributes: [],
  deaths: null,
  injuries: null,
  property_damage: 'unknown',
  perpetrator_type: 'unknown',
  perpetrator_count: null,
  charged_names: [],
  agencies_involved: [],
  official_finding: 'no_statement',
  legal_steps: [],
  statements: [],
  known_incident: '',
} satisfies Partial<NewsAssessment>

/** A message's content as the model is sent it: the text, or blocks (the known incidents come before the article, in blocks of their own). */
export type MessageContent = string | readonly { type?: string; text?: string }[]

/** A message's text, its blocks joined, for a stand-in model to read. */
export function messageText(content: MessageContent): string {
  return typeof content === 'string' ? content : content.map((b) => b.text ?? '').join('\n')
}
