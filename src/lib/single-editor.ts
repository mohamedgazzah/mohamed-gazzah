/**
 * One-editor mode (DECISIONS.md, item 86): while the project has a single
 * editor, that editor may review and publish their own work. The database
 * decides when it applies (record.sole_editor(), drizzle/0007_single_editor_rules.sql)
 * and marks each record published that way (`single_editor_review`); it ends
 * by itself once a second account that can review exists.
 */

/** Shown on the record page of a record one editor approved and published alone. */
export const SINGLE_EDITOR_LABEL = 'Reviewed and published by one editor.'
