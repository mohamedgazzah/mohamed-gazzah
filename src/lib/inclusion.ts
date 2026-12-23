/**
 * The inclusion criteria (Methodology, "What is included") as text. The
 * methodology page renders them from here and the morning news scan gives
 * them to the model word for word, so the scan screens articles against
 * exactly the published rules. Changing them is a methodology change.
 */
export const INCLUSION_UNIT =
  'The unit of this record is one incident: a single event, at one time and place, that targets a person, a group or a property because the victim is, or is perceived to be, Muslim. One incident can have many sources, legal events and statements. Several incidents can belong to one court case or one perpetrator.'

export const INCLUSION_CRITERIA = [
  'It happened in the United States or its territories, on or after January 1, 2020. Earlier records may be added only as a separate, labelled backfill.',
  'At least one public source describes an anti-Muslim element: a slur, a stated motive, a target that is a Muslim institution, a hate-crime charge, or an official statement calling it bias-motivated.',
  'It is either a crime (assault, threat, vandalism, arson, homicide and others) or a non-criminal act that is concrete and targeted, such as harassment of named people, threats to a mosque, or slurs by a public official acting in office.',
] as const

export const INCLUSION_EXCLUSIONS = [
  'General online speech not aimed at a specific target.',
  'Opinion pieces.',
  'Policy disputes.',
  'Incidents where the investigating agency clearly ruled out an anti-Muslim element. These are kept internally as “excluded”, with the reason.',
] as const

export const INCLUSION_POLICY_NOTE =
  'Government actions such as detentions, designations of organizations and travel restrictions are tracked separately as policy and litigation, not counted as incidents. This keeps incident counts comparable from year to year.'

/**
 * The tag of a record of an incident before January 1, 2020: an earlier record
 * may be added only as a separate, labelled backfill (inclusion criterion 1), and
 * the database publishes one only with this tag (record.publish_blockers()).
 */
export const BACKFILL_TAG = 'backfill'

/**
 * What the public pages say of a backfill record: the record's regular coverage
 * starts with the inclusion window, so the years before it are not complete.
 */
export const BACKFILL_LABEL = 'Backfill, before 2020: those years are not fully covered.'
export const BACKFILL_NOTE =
  'This incident happened before January 1, 2020, when the record’s regular coverage begins. It was added later from published sources, such as prosecutors’ releases, court records, reports and news archives. The record of those years is not complete, so their counts are not comparable with later years.'

/** The earliest day the backfill reaches (research of published sources from 2000 on): the explorer's date fields start there. */
export const BACKFILL_FROM = '2000-01-01'
