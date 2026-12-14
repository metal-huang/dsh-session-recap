/**
 * The layering rules themselves, kept separate from the CLI so tests can feed
 * synthetic sources through them.
 *
 * `docs/handover.md` §5 splits the browser half into `shared` / `fork` /
 * `recap` and forbids two things: the feature modules importing each other, and
 * any dependency running back up towards the entry. The rule exists so that
 * "split this into two plugins later" stays a packaging decision instead of a
 * refactor.
 *
 *   client  → shared | fork | recap
 *   fork    → shared
 *   recap   → shared
 *   host    → shared
 *   shared  → (nothing local)
 *   tool    → (nothing local)
 */

import { posix } from 'node:path'

const PKG = 'packages/dsh-session-recap'

/** Allowed local targets per layer. Anything absent from a layer's set is banned. */
const ALLOWED = {
  client: new Set(['shared', 'fork', 'recap']),
  fork: new Set(['shared']),
  recap: new Set(['shared']),
  host: new Set(['shared', 'fork', 'recap']),
  shared: new Set(),
  tool: new Set(),
}

const RULED_LAYERS = new Set(['client', 'fork', 'recap', 'host', 'shared', 'tool'])

/** Layers this module knows about; anything else is outside the rule set. */
export const KNOWN_LAYERS = [...RULED_LAYERS]

/**
 * Which layer a package-relative path belongs to.
 * @param path - repo-relative path.
 * @returns layer name, or undefined when the file is outside the rules.
 */
export function layerOf(path) {
  if (path === `${PKG}/index.js`) return 'host'
  if (path === `${PKG}/build.mjs`) return 'tool'
  if (!path.startsWith(`${PKG}/src/`)) return undefined
  const rest = path.slice(`${PKG}/src/`.length)
  const head = rest.split('/')[0]
  if (head === 'shared' || head === 'fork' || head === 'recap') return head
  if (rest === 'client.js') return 'client'
  return undefined
}

/** One pass over a line finds a static import/export or a dynamic import. */
const SPECIFIER =
  /(?:^|[^\w$])(?:import|export)\s[^'"()]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s*['"]([^'"]+)['"]/

/**
 * Every module specifier a source pulls in, with the line it sits on.
 * @param text - file contents.
 * @returns pairs of specifier and 1-based line.
 */
function specifiersOf(text) {
  const out = []
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const match = SPECIFIER.exec(lines[index])
    if (match === null) continue
    const specifier = match[1] ?? match[2] ?? match[3]
    if (specifier !== undefined) out.push({ specifier, line: index + 1 })
  }
  return out
}

/**
 * Resolve a relative specifier against the importing file, trying the suffixes
 * this package actually uses.
 * @param fromPath - repo-relative importer.
 * @param specifier - raw specifier.
 * @param known - set of repo-relative files that exist.
 * @returns repo-relative target, or undefined for a bare platform specifier.
 */
function resolveLocal(fromPath, specifier, known) {
  if (!specifier.startsWith('.')) return undefined
  const base = posix.normalize(posix.join(posix.dirname(fromPath), specifier))
  for (const candidate of [base, `${base}.js`, `${base}.mjs`, `${base}/index.js`]) {
    if (known.has(candidate)) return candidate
  }
  return base
}

/**
 * Check one file's outgoing edges.
 * @param path - repo-relative importer.
 * @param layer - the importer's layer.
 * @param text - file contents.
 * @param known - set of repo-relative files that exist.
 * @returns the local targets it reaches, and any rule breaches found on the way.
 */
function edgesOf(path, layer, text, known) {
  const targets = []
  const problems = []
  for (const { specifier, line } of specifiersOf(text)) {
    const target = resolveLocal(path, specifier, known)
    if (target === undefined) continue
    if (!target.startsWith(`${PKG}/`)) {
      problems.push(`${path}:${line} imports outside the package: ${specifier}`)
      continue
    }
    const targetLayer = layerOf(target)
    if (targetLayer === undefined) continue
    targets.push(target)
    if (!ALLOWED[layer].has(targetLayer)) {
      const allowed = [...ALLOWED[layer]].join(', ') || '(nothing local)'
      problems.push(
        `${path}:${line} ${layer} → ${targetLayer} (${specifier}) — layer "${layer}" may only import: ${allowed}`,
      )
    }
  }
  return { targets, problems }
}

/**
 * Run the rules over an in-memory set of sources.
 * @param sources - map of repo-relative path to file contents.
 * @returns violations and cycles, both human-readable strings.
 */
export function analyze(sources) {
  const known = new Set(sources.keys())
  const violations = []
  const edges = new Map()

  for (const [path, text] of sources) {
    const layer = layerOf(path)
    if (layer === undefined) continue
    const { targets, problems } = edgesOf(path, layer, text, known)
    violations.push(...problems)
    edges.set(path, targets)
  }

  return { violations, cycles: findCycles(edges) }
}

/**
 * Depth-first search over the local graph; a back edge to a grey node is a
 * cycle, which makes the layer order meaningless even when every single edge
 * looks legal on its own.
 * @param edges - adjacency map of repo-relative paths.
 * @returns one readable path per cycle found.
 */
function findCycles(edges) {
  const cycles = []
  const state = new Map()
  const stack = []
  const visit = (node) => {
    state.set(node, 'grey')
    stack.push(node)
    for (const next of edges.get(node) ?? []) {
      if (state.get(next) === 'grey') {
        cycles.push([...stack.slice(stack.indexOf(next)), next].join(' → '))
      } else if (state.get(next) !== 'black') {
        visit(next)
      }
    }
    stack.pop()
    state.set(node, 'black')
  }
  for (const node of edges.keys()) if (state.get(node) === undefined) visit(node)
  return cycles
}
