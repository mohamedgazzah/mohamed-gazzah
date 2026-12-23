/**
 * The packages the server loads with Node's own require() at run time (Next.js
 * leaves them out of its bundles: jsdom, with Readability, for the news scan's
 * reading), loaded as Vercel's runtime loads them: without require() of an ES
 * module. A dependency that needs that fails here, at the build, instead of
 * taking down every page and job that imports the news scan once deployed, the
 * admin among them: jsdom 31 did, on December 23, 2026 (DECISIONS.md, item 106).
 *
 * build:vercel runs it first. It runs itself again with require() of ES
 * modules turned off (--no-experimental-require-module) when started without.
 */
'use strict'

const FLAG = '--no-experimental-require-module'
if (!process.execArgv.includes(FLAG)) {
  const { spawnSync } = require('node:child_process')
  const { status } = spawnSync(process.execPath, [FLAG, __filename], { stdio: 'inherit' })
  process.exit(status ?? 1)
}

const { JSDOM, VirtualConsole } = require('jsdom')
const { Readability } = require('@mozilla/readability')

const paragraph = '<p>The mosque on Main Street was spray-painted overnight, police said, and worshippers found it at dawn prayers.</p>'
const html = `<html><head><title>A test page</title></head><body><nav>Menu</nav><article><h1>A test page</h1>${paragraph.repeat(6)}</article></body></html>`
const dom = new JSDOM(html, { url: 'https://example.org/story', virtualConsole: new VirtualConsole() })
const parsed = new Readability(dom.window.document).parse()
dom.window.close()
if (!parsed || !parsed.textContent.includes('spray-painted overnight')) {
  console.error('Runtime check: Readability read nothing from the test page.')
  process.exit(1)
}
console.log(`Runtime check: jsdom ${require('jsdom/package.json').version} and Readability load and read a page without require() of an ES module.`)
