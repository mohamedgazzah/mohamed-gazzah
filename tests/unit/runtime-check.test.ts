/**
 * The build's runtime check (scripts/check-runtime.cjs, run first by
 * build:vercel): the packages the server loads with Node's own require() load,
 * and read a page, as on Vercel's runtime, which does not load an ES module
 * with require(). And the check can fail: on this Node, the flag it runs with
 * does stop require() of an ES module.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const node = (args: string[]) => spawnSync(process.execPath, args, { encoding: 'utf8' })

describe('the runtime check', () => {
  it('loads jsdom and Readability without require() of an ES module, and reads a page with them', () => {
    const run = node(['scripts/check-runtime.cjs'])
    expect(run.status, run.stderr).toBe(0)
    expect(run.stdout).toMatch(/^Runtime check: jsdom [\d.]+ and Readability load and read a page/)
  })

  it('runs where require() of an ES module is refused, as on the runtime', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runtime-check-'))
    try {
      const esm = join(dir, 'module.mjs')
      writeFileSync(esm, 'export default 1\n')
      const run = node(['--no-experimental-require-module', '-e', `require(${JSON.stringify(esm)})`])
      expect(run.status).not.toBe(0)
      expect(run.stderr).toContain('ERR_REQUIRE_ESM')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
