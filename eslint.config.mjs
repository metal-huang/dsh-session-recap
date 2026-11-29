/**
 * Flat config for the gate toolchain.
 *
 * Layering follows the project gate convention: correctness rules stay at
 * `error` (the pre-commit hook blocks on them), while complexity and size
 * rules stay at `warn` and are counted against gate/lint_baseline.json.
 *
 * Two environments live here. Everything under the package's src tree is
 * bundled into the browser artifact and runs in the page, so Node globals
 * there are a real bug. The Host half, the build script and the gate scripts
 * run in Node.
 */

import js from '@eslint/js'
import globals from 'globals'
import prettier from 'eslint-config-prettier'

export default [
  {
    ignores: [
      '**/node_modules/**',
      // Built browser artifact: generated from src/client.js by build.mjs.
      'packages/*/client.js',
      // Early draft kept for reference; it is rewritten into the package, not
      // maintained in place. See AGENTS.md.
      'draft/**',
      // Third-party sources kept only as a reference library. The lint gate runs
      // `lintFiles(['.'])`, the one gate that would otherwise sweep them in and
      // blow up the warning baseline.
      '.reference/**',
      // Scratch space for one-off probes; not part of the project.
      '.tmp/**',
      '.release/**',
      // Each worktree manages its own contents.
      '.agents/worktrees/**',
      'gate/reports/**',
      'coverage/**',
      'docs/**',
    ],
  },

  // Hand-written client source runs in the browser page.
  {
    files: ['packages/*/src/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.browser },
    },
  },

  // Host-side .mjs modules (fork/rename, recap/host) run in Node, not browser.
  {
    files: [
      'packages/*/src/fork/**/*.mjs',
      'packages/*/src/recap/host.mjs',
      'packages/*/src/shared/**/*.mjs',
    ],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },

  // Host half, build script and gate scripts run in Node.
  {
    files: ['packages/*/index.js', 'packages/*/build.mjs', 'gate/**/*.mjs', 'test/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },

  js.configs.recommended,

  // `catch {}` is deliberate throughout: every empty catch is a best-effort
  // cleanup or an optional-service probe whose failure must not break loading.
  {
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // Complexity and size: warnings, frozen in the ratchet baseline.
  {
    files: [
      'packages/*/src/**/*.js',
      'packages/*/index.js',
      'packages/*/build.mjs',
      'gate/**/*.mjs',
      'test/**/*.js',
    ],
    rules: {
      complexity: ['warn', 10],
      'max-depth': ['warn', 4],
      'max-lines-per-function': ['warn', { max: 150, skipBlankLines: true, skipComments: true }],
      'max-params': ['warn', 4],
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    },
  },

  // Prettier owns formatting: this must stay last.
  prettier,
]
