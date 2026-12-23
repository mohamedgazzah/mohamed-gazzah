/**
 * Records for tests/e2e/prepared-update.spec.ts: published demonstration
 * records made through the real workflow (author drafts, the second editor
 * reviews, the senior editor publishes), each with a prepared update made by
 * the real preparation, with the web and Claude stood in for
 * (tests/fixtures/prepared-update.ts), since the e2e server has no model.
 * Always against the e2e database (scripts/lib/e2e-env.ts,
 * E2E_DATABASE_NAME), whoever runs it:
 *
 *   npx tsx --conditions=react-server tests/e2e/fixtures/prepared-update.ts ready
 *     Two records in North Dakota, a Muslim community confronted and then
 *     threatened in a fictional town. The first is unpublished ("Needs to be
 *     updated") and its update prepared by the job; the second stays live and
 *     its update is prepared by an editor. Prints {"republish": id, "discard": id}.
 *   npx tsx --conditions=react-server tests/e2e/fixtures/prepared-update.ts review <id>
 *     The demo reviewer approves <id>, as the second editor.
 *   npx tsx --conditions=react-server tests/e2e/fixtures/prepared-update.ts cleanup <id>...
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
const { NEWS_SCAN_ACTOR_ID, publishedIncidents, users } = await import('@/db/schema')
const wf = await import('@/server/admin/incidents')
const { advancePreparation, startPreparation } = await import('@/server/admin/prepared-updates')
const { fakeClaude, recordFields, world } = await import('../../fixtures/prepared-update')
type Draft = ReturnType<typeof wf.emptyDraft>
type SessionUser = Parameters<typeof wf.saveIncident>[0]

const CHECKLIST = { chkSourcesCited: true, chkAllegationsLabelled: true, chkVictimPrivacy: true, chkLocationPrecision: true, chkTaxonomyCorrect: true }
const GDELT = { waits: [0, 0, 0], gapMs: 0 }

async function demoUser(n: number): Promise<SessionUser> {
  const [u] = await adminDb().select().from(users).where(eq(users.email, DEMO_USERS[n]!.email))
  if (!u) throw new Error(`Demo account ${DEMO_USERS[n]!.email} is missing: seed the database first.`)
  return u
}

async function publish(d: Draft): Promise<string> {
  const [author, reviewer, senior] = [await demoUser(0), await demoUser(1), await demoUser(2)]
  const { id } = await wf.saveIncident(author, d, 'e2e fixture: initial draft', { idPrefix: 'DEMO' })
  await wf.submitForReview(author, id)
  await wf.reviewIncident(reviewer, id, 'approved', CHECKLIST, 'e2e fixture review.')
  await wf.publishIncident(senior, id, 'Published.')
  return id
}

/** A published record and its prepared update, ready, prepared by `by` (the job's account, or an editor). */
async function recordWithUpdate(tag: string, town: string, opts: { by: string; unpublish?: boolean }): Promise<string> {
  const w = world({ town, state: 'North Dakota', stateCode: 'ND', sheriff: 'Demo County Sheriff’s Office', host: (kind) => `https://${kind}.example/demo/${tag}`, prefix: 'Demo ' })
  const fields = recordFields(w, randomUUID())
  const id = await publish({ ...wf.emptyDraft(), ...fields, title: `DEMO: ${fields.title}`, stateFips: '38', lat: 46.81, lng: -100.78 })
  if (opts.unpublish) await wf.unpublishIncident(await demoUser(2), id, 'Needs to be updated')
  const ai = fakeClaude(w, () => id)
  const p = await startPreparation(opts.by, id, { urls: [w.urls.reprint], client: ai.client })
  for (let i = 0; i < 8; i++) {
    const out = await advancePreparation(p.id, { client: ai.client, fetchImpl: w.fetchImpl, gdelt: GDELT })
    if (out.next === 'done') {
      if (out.status !== 'ready') throw new Error(`The update of ${id} is ${out.status}: ${out.message}`)
      return id
    }
  }
  throw new Error(`The update of ${id} did not finish.`)
}

const [cmd, ...args] = process.argv.slice(2)
const arg = args[0]
if (cmd === 'ready') {
  const tag = randomUUID().slice(0, 8)
  const out = {
    republish: await recordWithUpdate(`${tag}-a`, 'Fixture Prairie', { by: NEWS_SCAN_ACTOR_ID, unpublish: true }),
    discard: await recordWithUpdate(`${tag}-b`, 'Fixture Coulee', { by: (await demoUser(0)).id }),
  }
  console.log(JSON.stringify(out))
} else if (cmd === 'review' && arg) {
  await wf.reviewIncident(await demoUser(1), arg, 'approved', CHECKLIST, 'Read the prepared update: it reads right.')
  console.log(JSON.stringify({ reviewed: arg }))
} else if (cmd === 'cleanup' && args.length) {
  const senior = await demoUser(2)
  const live = await adminDb().select({ id: publishedIncidents.id }).from(publishedIncidents).where(inArray(publishedIncidents.id, args))
  for (const { id } of live) await wf.unpublishIncident(senior, id, 'End-to-end test record, removed after the test.')
  console.log(JSON.stringify({ unpublished: live.map((r) => r.id) }))
} else {
  console.error('Usage: prepared-update.ts ready | review <id> | cleanup <id>...')
  process.exit(1)
}
process.exit(0)
