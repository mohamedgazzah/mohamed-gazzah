/**
 * Records for tests/e2e/combine.spec.ts, made through the real workflow as the
 * demo seed makes its own (author drafts, the second editor reviews, the senior
 * editor publishes). Always against the e2e database (scripts/lib/e2e-env.ts,
 * E2E_DATABASE_NAME), whoever runs it:
 *
 *   npx tsx --conditions=react-server tests/e2e/fixtures/combine.ts pairs
 *     Two pairs of published demonstration records in Montana, each pair one
 *     incident told twice, like the two Coachella records: the first record
 *     names the city, the second, a day earlier, does not. Prints
 *     {"combine": {"keep", "retire"}, "dismiss": {"keep", "retire"}}.
 *   npx tsx --conditions=react-server tests/e2e/fixtures/combine.ts review <id>
 *     The demo reviewer approves <id>, as the second editor.
 *   npx tsx --conditions=react-server tests/e2e/fixtures/combine.ts cleanup <id>...
 *     The demo senior editor unpublishes each of them that is still live, so
 *     the specs after this one see the demo seed's public records only.
 */
import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { DEMO_USERS } from '../../../scripts/lib/demo-data'
import { e2eEnv } from '../../../scripts/lib/e2e-env'
import { isProductionEnv } from '../../../scripts/lib/env'

// e2eEnv() reads .env and points every database address at the e2e database.
Object.assign(process.env, e2eEnv())
if (isProductionEnv()) {
  console.error('Refusing to write test records in production.')
  process.exit(1)
}

const { adminDb } = await import('@/db/admin')
const { publishedIncidents, users } = await import('@/db/schema')
const wf = await import('@/server/admin/incidents')
type Draft = ReturnType<typeof wf.emptyDraft>
type SessionUser = Parameters<typeof wf.saveIncident>[0]

const CHECKLIST = { chkSourcesCited: true, chkAllegationsLabelled: true, chkVictimPrivacy: true, chkLocationPrecision: true, chkTaxonomyCorrect: true }

async function demoUser(n: number): Promise<SessionUser> {
  const [u] = await adminDb().select().from(users).where(eq(users.email, DEMO_USERS[n]!.email))
  if (!u) throw new Error(`Demo account ${DEMO_USERS[n]!.email} is missing: seed the database first.`)
  return u
}

function pair(tag: string, day: number): { kept: Draft; retired: Draft } {
  const date = (d: number) => `2026-11-${String(d).padStart(2, '0')}`
  const place = 'Fixture Falls'
  const k = randomUUID()
  const r = randomUUID()
  const base = { ...wf.emptyDraft(), stateFips: '30', incidentTypes: ['THRT'] as Draft['incidentTypes'], targetType: 'mosque_islamic_center' as const, severity: 3 }
  const kept: Draft = {
    ...base,
    title: `DEMO: Threat at a mosque in ${place}, Montana`,
    summary: `A fictional threat was made against a mosque in ${place}, Montana, according to a roundup of incidents by an advocacy group.[1] A juvenile was taken into custody in connection with the threat, the roundup said.[1]`,
    dateStart: date(day + 1),
    city: place,
    lat: 46.59,
    lng: -112.04,
    locationPrecision: 'city',
    biasIndicators: ['target_selection'],
    verificationLevel: 'V1',
    legalStatus: 'arrested',
    sources: [
      {
        id: k,
        url: `https://example.org/demo/${tag}/roundup/`,
        outlet: 'Demo Advocacy Group',
        title: 'Roundup of incidents',
        author: null,
        publishedDate: date(day + 1),
        accessedDate: date(day + 1),
        sourceType: 'advocacy_org',
        claimAttribution: null,
      },
    ],
    legalEvents: [{ id: randomUUID(), date: date(day + 1), eventType: 'arrested', description: 'A juvenile was taken into custody.', sourceId: k, caseId: null, agency: null }],
  }
  const retired: Draft = {
    ...base,
    title: `DEMO: Juvenile taken into custody after threat against a mosque in Montana`,
    summary: `A juvenile was taken into custody after allegedly threatening a mosque in Montana, a fictional newspaper reported.[1] The county sheriff’s office said the threat was investigated as a possible hate crime.[1]`,
    dateStart: date(day),
    city: null,
    locationPrecision: 'state',
    biasIndicators: ['target_selection'],
    verificationLevel: 'V1',
    legalStatus: 'arrested',
    agenciesInvolved: ['Demo County Sheriff’s Office'],
    sources: [
      {
        id: r,
        url: `https://example.org/demo/${tag}/juvenile-custody`,
        outlet: 'Demo Valley News',
        title: 'Juvenile taken into custody after threat against mosque',
        author: null,
        publishedDate: date(day),
        accessedDate: date(day + 1),
        sourceType: 'news',
        claimAttribution: null,
      },
    ],
    legalEvents: [
      {
        id: randomUUID(),
        date: date(day),
        eventType: 'arrested',
        description: 'A juvenile was taken into custody.',
        sourceId: r,
        caseId: null,
        agency: 'Demo County Sheriff’s Office',
      },
      {
        id: randomUUID(),
        date: date(day),
        eventType: 'finding_under_review',
        description: 'Authorities said they were reviewing whether it was a hate crime.',
        sourceId: r,
        caseId: null,
        agency: 'Demo County Sheriff’s Office',
      },
    ],
  }
  return { kept, retired }
}

async function publish(d: Draft): Promise<string> {
  const [author, reviewer, senior] = [await demoUser(0), await demoUser(1), await demoUser(2)]
  const { id } = await wf.saveIncident(author, d, 'e2e fixture: initial draft', { idPrefix: 'DEMO' })
  await wf.submitForReview(author, id)
  await wf.reviewIncident(reviewer, id, 'approved', CHECKLIST, 'e2e fixture review.')
  await wf.publishIncident(senior, id, 'Published.')
  return id
}

const [cmd, ...args] = process.argv.slice(2)
const arg = args[0]
if (cmd === 'pairs') {
  const tag = randomUUID().slice(0, 8)
  const a = pair(`${tag}-a`, 1)
  const b = pair(`${tag}-b`, 20)
  const out = {
    combine: { keep: await publish(a.kept), retire: await publish(a.retired) },
    dismiss: { keep: await publish(b.kept), retire: await publish(b.retired) },
  }
  console.log(JSON.stringify(out))
} else if (cmd === 'review' && arg) {
  await wf.reviewIncident(await demoUser(1), arg, 'approved', CHECKLIST, 'Same incident: the combined record reads right.')
  console.log(JSON.stringify({ reviewed: arg }))
} else if (cmd === 'cleanup' && args.length) {
  const senior = await demoUser(2)
  const live = await adminDb().select({ id: publishedIncidents.id }).from(publishedIncidents).where(inArray(publishedIncidents.id, args))
  for (const { id } of live) await wf.unpublishIncident(senior, id, 'End-to-end test record, removed after the test.')
  console.log(JSON.stringify({ unpublished: live.map((r) => r.id) }))
} else {
  console.error('Usage: combine.ts pairs | review <id> | cleanup <id>...')
  process.exit(1)
}
process.exit(0)
