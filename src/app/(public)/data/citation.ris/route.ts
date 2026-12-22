import { datasetCitationFile } from '@/server/public/citation-files'

/** The data set's citation as a file, for a reference manager. */
export async function GET() {
  return datasetCitationFile('ris')
}
