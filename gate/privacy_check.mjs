/**
 * Privacy & lockfile hygiene gate: prevents local paths, personal emails,
 * private proxy names, secrets, local ../ symlink deps, and non-npmjs mirror
 * URLs from entering commits or CI.
 *
 * Usage:
 *   node gate/privacy_check.mjs           # scan all tracked files (CI / pnpm run check)
 *   node gate/privacy_check.mjs --staged  # scan staged files + git user.email (pre-commit)
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { git, heading, PLUGIN_NAME, ROOT } from './lib.mjs'

const SKIP_BINARY = /\.(?:png|jpg|jpeg|webp|ico|woff2?|ttf|zip|tgz)$/i

/** Build forbidden patterns dynamically so this file does not trip itself. */
const FORBIDDEN_TEXT = [
  {
    name: 'windows-user-path',
    re: new RegExp('[A-Za-z]:[\\\\/](?:Users|Proj|Programs)[\\\\/]', 'i'),
    fix: 'replace local machine paths with repo-relative paths',
  },
  {
    name: 'personal-email-or-handle',
    re: new RegExp('(?:fox' + 'mail\\.com|hqa\\.96|\\bMETAL-H\\b|\\bAdmini' + 'strator\\b)'),
    fix: 'use Metal Heart <37770893+metal-huang@users.noreply.github.com>',
  },
  {
    name: 'private-proxy-name',
    re: new RegExp('\\b(?:mag' + 'pie|work' + 'buddy)\\b', 'i'),
    fix: 'replace private proxy names with generic terms',
  },
  {
    name: 'secret-token',
    re: /\b(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{16,})\b/,
    fix: 'remove hardcoded credentials and read from environment/secrets',
  },
  {
    name: 'local-sibling-dep',
    re: /\.\.[\\/]dsh-devtools\b/i,
    fix: 'depend on the published npm version of dsh-plugin-e2e instead of a local path',
  },
]

const MIRROR_HOST = new RegExp('registry\\.(?:npm' + 'mirror|npm\\.taobao)\\.', 'i')

/** Scan a single text file for privacy/local-environment leaks. */
export function scanTextContent(relFile, text) {
  const issues = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    for (const rule of FORBIDDEN_TEXT) {
      if (rule.re.test(line)) {
        issues.push(`${relFile}:${i + 1} [${rule.name}] -> ${rule.fix}`)
      }
    }
  }
  return issues
}

function lockEntryIssue(pkgPath, entry) {
  if (entry?.link === true && entry?.resolved !== `packages/${PLUGIN_NAME}`) {
    return `package-lock.json [${pkgPath}] has local link -> reinstall from https://registry.npmjs.org/`
  }
  if (typeof entry?.resolved === 'string' && MIRROR_HOST.test(entry.resolved)) {
    return `package-lock.json [${pkgPath}] uses local mirror -> rewrite resolved URLs to https://registry.npmjs.org/`
  }
  return undefined
}

/** Scan package-lock.json for local symlink deps or non-npmjs mirror registries. */
export function scanLockfileContent(text) {
  let lock
  try {
    lock = JSON.parse(text)
  } catch {
    return ['package-lock.json: invalid JSON']
  }
  const issues = []
  for (const [pkgPath, entry] of Object.entries(lock?.packages ?? {})) {
    const issue = lockEntryIssue(pkgPath, entry)
    if (issue !== undefined) {
      issues.push(issue)
      if (issues.length >= 5) break
    }
  }
  return issues
}

/** Scan pnpm-lock.yaml for local leaks or non-npmjs mirror registries. */
export function scanPnpmLockfileContent(text) {
  const issues = scanTextContent('pnpm-lock.yaml', text)
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    if (MIRROR_HOST.test(lines[i])) {
      issues.push(
        `pnpm-lock.yaml:${i + 1} uses local mirror -> reinstall from https://registry.npmjs.org/`,
      )
      if (issues.length >= 5) break
    }
  }
  return issues
}

function listFiles(stagedOnly) {
  const args = stagedOnly
    ? ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '--diff-filter=ACMR']
    : ['-c', 'core.quotepath=false', 'ls-files']
  return git(args)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !SKIP_BINARY.test(line))
}

function checkGitAuthorEmail() {
  let email = ''
  try {
    email = git(['config', 'user.email'])
  } catch {
    return []
  }
  if (email !== '' && /foxmail\.com|qq\.com/i.test(email)) {
    return [
      `git user.email (${email}) is a personal address -> use GitHub noreply via ~/.gitconfig-github`,
    ]
  }
  return []
}

function runCli() {
  const stagedOnly = process.argv.includes('--staged')
  heading('privacy')
  const files = listFiles(stagedOnly)
  const issues = stagedOnly ? checkGitAuthorEmail() : []
  for (const rel of files) {
    const abs = join(ROOT, rel)
    if (!existsSync(abs)) continue
    const text = readFileSync(abs, 'utf8')
    if (rel === 'package-lock.json') {
      issues.push(...scanLockfileContent(text))
    } else if (rel === 'pnpm-lock.yaml') {
      issues.push(...scanPnpmLockfileContent(text))
    } else {
      issues.push(...scanTextContent(rel, text))
    }
  }
  if (issues.length > 0) {
    for (const item of issues.slice(0, 20)) console.error(`  ${item}`)
    console.error(`\nprivacy gate failed: ${issues.length} issue(s) found`)
    process.exit(1)
  }
  console.log(`  checked ${files.length} file(s)\n  ok`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli()
}
