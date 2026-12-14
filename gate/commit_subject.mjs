/** Conventional Commit subject validation shared by commit-msg and PR title gates. */

const TYPES = [
  'feat',
  'fix',
  'refactor',
  'docs',
  'test',
  'chore',
  'perf',
  'ci',
  'build',
  'style',
  'revert',
]

const EXEMPT = /^(Merge |Revert "|fixup! |squash! |amend! )/
const MAX_SUBJECT = 72

function checkPattern(trimmed) {
  const match = /^([a-z]+)(\([^)]*\))?!?: (.+)$/.exec(trimmed)
  if (match === null) return ['subject must look like `type(scope): description`']
  const problems = []
  const [, type, , description] = match
  if (!TYPES.includes(type)) problems.push(`type "${type}" is not one of: ${TYPES.join(', ')}`)
  if (description.trim().length === 0) problems.push('description is empty')
  if (description.endsWith('.')) problems.push('description must not end with a period')
  return problems
}

/**
 * Validate a Conventional Commit subject line.
 * @param {string} subject
 * @param {{ allowGitGenerated?: boolean }} [opts]
 * @returns {string[]}
 */
export function validateCommitSubject(subject, opts = {}) {
  const trimmed = (subject ?? '').trim()
  if (trimmed === '') return ['empty subject']
  if (opts.allowGitGenerated !== false && EXEMPT.test(trimmed)) return []

  const problems = checkPattern(trimmed)
  if (trimmed.length > MAX_SUBJECT) {
    problems.push(`subject is ${trimmed.length} chars, limit is ${MAX_SUBJECT}`)
  }
  return problems
}
