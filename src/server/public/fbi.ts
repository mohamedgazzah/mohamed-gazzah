/**
 * The FBI layer's data, read once: the FBI's incident-level reports of
 * anti-Muslim hate crime (src/data/fbi-anti-muslim.json, built by
 * scripts/build-fbi.mjs). A static file in the build, never in the database,
 * so nothing here can reach this record's own counts.
 */
import 'server-only'
import data from '@/data/fbi-anti-muslim.json'
import { decodeFbi, fbiChoices, type FbiData } from '@/lib/fbi-rows'

const file = data as unknown as FbiData

export const FBI_FILE = file.about
export const FBI_COLUMNS: readonly string[] = file.columns
export const FBI_ROWS = decodeFbi(file)
export const FBI_CHOICES = fbiChoices(FBI_ROWS, FBI_FILE)
