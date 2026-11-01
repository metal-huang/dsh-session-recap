/**
 * Import-direction gate, CLI half.
 *
 * Reads every hand-written source and asks gate/import_layers.mjs whether the
 * module layering still holds. Runs in pre-commit and in check:fast.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { analyze, layerOf } from './import_layers.mjs'
import { heading, ROOT, sourceFiles } from './lib.mjs'

const sources = new Map()
for (const file of sourceFiles()) {
  try {
    sources.set(file, readFileSync(join(ROOT, file), 'utf8'))
  } catch {
    /* a file listed from a stale scan is simply not analysed */
  }
}

const { violations, cycles } = analyze(sources)
const ruled = [...sources.keys()].filter((file) => layerOf(file) !== undefined).length

heading('import direction')
console.log(`  scanned: ${ruled} layered file(s)`)

if (violations.length === 0 && cycles.length === 0) {
  console.log('  ok')
} else {
  for (const violation of violations) console.log(`  ${violation}`)
  for (const cycle of cycles) console.log(`  cycle: ${cycle}`)
  console.error(
    '\nimport gate failed: fix the direction, or extend ALLOWED in gate/import_layers.mjs',
  )
  process.exit(1)
}
