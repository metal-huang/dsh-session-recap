/**
 * Shared helpers for the gate scripts.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const GATE_DIR = join(ROOT, 'gate')
export const REPORTS_DIR = join(GATE_DIR, 'reports')
export const PLUGIN_NAME = 'dsh-session-recap'
export const PLUGIN_DIR = join(ROOT, 'packages', PLUGIN_NAME)

/** Path relative to the repo root, with forward slashes for stable baselines. */
export function relPath(absolute) {
  return relative(ROOT, absolute).split('\\').join('/')
}

/**
 * Run a git command and return its trimmed stdout.
 * @param args - git arguments.
 * @returns trimmed stdout.
 */
export function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
}

/** Print a gate header. */
export function heading(text) {
  console.log(`\n=== ${text} ===`)
}

/**
 * Read a JSON baseline, or undefined when the file does not exist yet.
 * @param file - absolute path.
 * @returns parsed baseline, or undefined.
 */
export function readBaseline(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * Collect .js/.mjs files under one directory, recursively.
 *
 * A missing directory yields an empty list rather than throwing: the module
 * skeletons under `src/` start out empty, and a gate that crashes on an empty
 * tree teaches people to skip it.
 * @param relativeDir - directory relative to the repo root.
 * @returns repo-relative file paths with forward slashes.
 */
export function walk(relativeDir) {
  const out = []
  let entries
  try {
    entries = readdirSync(join(ROOT, relativeDir), { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const child = `${relativeDir}/${entry.name}`
    if (entry.isDirectory()) out.push(...walk(child))
    else if (/\.(js|mjs)$/.test(entry.name)) out.push(child)
  }
  return out
}

/** Directories the format, duplication and import gates walk, in order. */
export const SCAN_ROOTS = ['packages/dsh-session-recap/src', 'gate', 'test']

/** Single files the same gates include alongside the roots. */
export const SCAN_FILES = [`packages/${PLUGIN_NAME}/index.js`, `packages/${PLUGIN_NAME}/build.mjs`]

/** Every hand-written source file the gates measure, artifact excluded. */
export function sourceFiles() {
  return [...SCAN_ROOTS.flatMap(walk), ...SCAN_FILES]
}
