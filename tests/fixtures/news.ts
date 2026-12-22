import type { NewsAssessment } from '@/lib/news-assessment'

/** The fields of a reading an article leaves unstated, for building test readings. */
export const NOT_STATED = {
  outside_us: false,
  roundup: false,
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
