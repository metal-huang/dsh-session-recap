/**
 * The layering rules are the only thing enforcing docs/handover.md §5's "the
 * three modules never call each other", so the rule engine itself is tested
 * against synthetic sources instead of the real tree (which starts empty).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyze, layerOf } from '../gate/import_layers.mjs'

const PKG = 'packages/dsh-session-relay'

/**
 * Build a source map from a path-to-text object.
 * @param entries - path/text pairs.
 * @returns a Map the analyzer accepts.
 */
function sourcesOf(entries) {
  return new Map(Object.entries(entries).map(([path, text]) => [`${PKG}/${path}`, text]))
}

test('maps each path to its layer', () => {
  assert.equal(layerOf(`${PKG}/index.js`), 'host')
  assert.equal(layerOf(`${PKG}/build.mjs`), 'tool')
  assert.equal(layerOf(`${PKG}/src/client.js`), 'client')
  assert.equal(layerOf(`${PKG}/src/shared/transcript.js`), 'shared')
  assert.equal(layerOf(`${PKG}/src/fork/marker.js`), 'fork')
  assert.equal(layerOf(`${PKG}/src/recap/card.js`), 'recap')
  assert.equal(layerOf(`${PKG}/package.json`), undefined)
})

test('allows the downward edges', () => {
  const { violations, cycles } = analyze(
    sourcesOf({
      'src/client.js': "import { a } from './fork/branch-name.js'",
      'src/fork/branch-name.js': "import { b } from '../shared/transcript.js'",
      'src/recap/card.js': "import { b } from '../shared/transcript.js'",
      'src/shared/transcript.js': 'export const b = 1\n',
      'index.js': "import { c } from './src/shared/transcript.js'",
    }),
  )
  assert.deepEqual(violations, [])
  assert.deepEqual(cycles, [])
})

test('forbids the two feature modules from importing each other', () => {
  const forward = analyze(
    sourcesOf({
      'src/fork/branch-name.js': "import { card } from '../recap/card.js'",
      'src/recap/card.js': 'export const card = 1\n',
    }),
  )
  assert.equal(forward.violations.length, 1)
  assert.match(forward.violations[0], /fork → recap/)

  const backward = analyze(
    sourcesOf({
      'src/recap/card.js': "import { marker } from '../fork/marker.js'",
      'src/fork/marker.js': 'export const marker = 1\n',
    }),
  )
  assert.equal(backward.violations.length, 1)
  assert.match(backward.violations[0], /recap → fork/)
})

test('forbids shared from depending on anything of ours', () => {
  const { violations } = analyze(
    sourcesOf({
      'src/shared/transcript.js': "import { marker } from '../fork/marker.js'",
      'src/fork/marker.js': 'export const marker = 1\n',
    }),
  )
  assert.equal(violations.length, 1)
  assert.match(violations[0], /shared → fork/)
})

test('forbids a feature module from reaching the entry', () => {
  const { violations } = analyze(
    sourcesOf({
      'src/fork/marker.js': "import { apply } from '../client.js'",
      'src/client.js': 'export function apply() {}\n',
    }),
  )
  assert.equal(violations.length, 1)
  assert.match(violations[0], /fork → client/)
})

test('reports a cycle even when every edge is legal on its own', () => {
  const { cycles } = analyze(
    sourcesOf({
      'src/shared/a.js': "import { b } from './b.js'",
      'src/shared/b.js': "import { a } from './a.js'",
    }),
  )
  assert.equal(cycles.length, 1)
  assert.match(cycles[0], /shared\/a\.js → .*shared\/b\.js/)
})

test('ignores platform specifiers', () => {
  const { violations } = analyze(
    sourcesOf({
      'src/recap/card.js': "import React from 'react'\nimport { z } from 'zod'",
    }),
  )
  assert.deepEqual(violations, [])
})
