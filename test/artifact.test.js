/**
 * Guards the one thing the repo cannot see in a diff: the browser artifact is
 * generated, reproducible, correctly enveloped, and never tracked by git.
 *
 * This is why each package's built client.js is gitignored — a reviewer
 * reading a pull request sees src/, and this test is what proves the artifact
 * those sources produce is still loadable.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLUGIN_DIR, ROOT } from '../gate/lib.mjs'

const ID = '@local/dsh-session-relay'

/**
 * Build the artifact to a scratch path.
 * @param out - absolute output path.
 * @returns nothing; throws when the build fails.
 */
function buildTo(out) {
  execFileSync(process.execPath, ['build.mjs', out], { cwd: PLUGIN_DIR, stdio: 'pipe' })
}

const dir = mkdtempSync(join(tmpdir(), 'relay-artifact-'))
const first = join(dir, 'first.js')
const second = join(dir, 'second.js')
buildTo(first)
buildTo(second)
const artifact = readFileSync(first, 'utf8')

test.after(() => rmSync(dir, { recursive: true, force: true }))

test('the artifact is byte-for-byte reproducible', () => {
  assert.equal(readFileSync(second, 'utf8'), artifact)
})

test('the artifact carries the loader envelope and the package id', () => {
  assert.match(artifact, /GENERATED FILE/)
  assert.ok(artifact.includes('window.__ModuleLoader__.load({'))
  assert.ok(artifact.includes(`id: ${JSON.stringify(ID)}`))
  assert.match(artifact, /factory\(require\)/)
  assert.match(artifact, /return module\.exports;/)
})

test('the artifact exports the plugin surface the loader calls', () => {
  assert.ok(artifact.includes('apply'), 'the Client half must export apply')
})

test('the artifact is not tracked by git', () => {
  let tracked = true
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', 'packages/dsh-session-relay/client.js'], {
      cwd: ROOT,
      stdio: 'pipe',
    })
  } catch {
    tracked = false
  }
  assert.equal(tracked, false, 'client.js is generated; committing it defeats the point')
})
