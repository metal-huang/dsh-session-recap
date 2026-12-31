/**
 * Build the browser half from src/client.js.
 *
 * Kept as a gate script so the repo has one entry point for "produce the
 * artifact": `pnpm run build`. The plugin package keeps its own build.mjs, and
 * this wrapper just points at it from the repo root.
 */

import { execFileSync } from 'node:child_process'
import { heading, PLUGIN_DIR } from './lib.mjs'

heading('build')
const output = execFileSync(process.execPath, ['build.mjs'], {
  cwd: PLUGIN_DIR,
  encoding: 'utf8',
})
console.log(`  ${output.trim()}`)
