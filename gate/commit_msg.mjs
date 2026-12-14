/** commit-msg gate: Conventional Commits. */

import { readFileSync } from 'node:fs'
import { validateCommitSubject } from './commit_subject.mjs'

const file = process.argv[2]
if (file === undefined) {
  console.error('usage: node gate/commit_msg.mjs <commit-msg-file>')
  process.exit(1)
}

const lines = readFileSync(file, 'utf8')
  .split('\n')
  .filter((line) => !line.startsWith('#'))

const subject = (lines[0] ?? '').trim()
const problems = validateCommitSubject(subject)
if (problems.length > 0) {
  console.error('commit-msg failed:')
  for (const problem of problems) console.error(`  - ${problem}`)
  console.error(`\nsubject: ${subject}`)
  process.exit(1)
}
