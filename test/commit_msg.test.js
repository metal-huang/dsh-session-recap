/**
 * The commit-msg gate is the only thing standing between the repo and a
 * history nobody can grep, so its rules get tests rather than trust.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT } from '../gate/lib.mjs'

/**
 * Run the gate over one subject line.
 * @param subject - the commit subject to validate.
 * @returns whether it passed, plus stderr when it did not.
 */
function check(subject) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-commit-'))
  const file = join(dir, 'msg')
  writeFileSync(file, `${subject}\n`)
  try {
    execFileSync(process.execPath, [join(ROOT, 'gate', 'commit_msg.mjs'), file], {
      encoding: 'utf8',
      stdio: 'pipe',
    })
    return { ok: true }
  } catch (error) {
    return { ok: false, stderr: String(error.stderr ?? '') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('accepts the shapes this repo already uses', () => {
  assert.equal(check('docs: 项目交接文档 + 早期单插件草稿入库').ok, true)
  assert.equal(check('feat(recap): add the recap card overlay').ok, true)
  assert.equal(check('fix: stop the fork marker from wrapping').ok, true)
})

test('accepts merge and fixup subjects untouched', () => {
  assert.equal(check("Merge branch 'main' into worktree-fork").ok, true)
  assert.equal(check('fixup! feat: add recap card').ok, true)
})

test('rejects a subject without a type', () => {
  const result = check('update stuff')
  assert.equal(result.ok, false)
  assert.match(result.stderr, /type\(scope\): description/)
})

test('rejects an unknown type', () => {
  const result = check('wip: half-finished')
  assert.equal(result.ok, false)
  assert.match(result.stderr, /not one of/)
})

test('rejects a trailing period', () => {
  const result = check('feat: add the card.')
  assert.equal(result.ok, false)
  assert.match(result.stderr, /must not end with a period/)
})

test('rejects a subject over the length limit', () => {
  const result = check(`feat: ${'x'.repeat(80)}`)
  assert.equal(result.ok, false)
  assert.match(result.stderr, /limit is 72/)
})
