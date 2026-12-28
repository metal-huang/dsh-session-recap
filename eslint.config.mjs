/**
 * Flat config for the gate toolchain.
 *
 * Layering follows the project gate convention: correctness rules stay at
 * `error` (the pre-commit hook blocks on them), while complexity and size
 * rules stay at `warn` and are counted against gate/lint_baseline.json.
 *
 * Two environments live here. Client `.js` files under `src/` are bundled into
 * the browser artifact (`client.js`), while Host `.mjs` modules, `index.js`,
 * `build.mjs`, `gate/`, and `test/` run in Node.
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
      // Third-party read-only sources kept locally; never linted.
      '.reference/**',
      // Scratch space for one-off probes and E2E runs.
      '.tmp/**',
      '.release/**',
      '.agents/worktrees/**',
      'gate/reports/**',
      'coverage/**',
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

  // Host-side .mjs modules run in Node, not browser.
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

  // Host entry, build script, gate scripts, scripts, and tests run in Node.
  {
    files: [
      'packages/*/index.js',
      'packages/*/build.mjs',
      'gate/**/*.mjs',
      'scripts/**/*.mjs',
      'test/**/*.js',
    ],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node },
    },
  },

  js.configs.recommended,

  // `catch {}` is deliberate for best-effort cleanup and optional-service probes.
  {
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },

  // Complexity and size: warnings, frozen in the ratchet baseline.
  {
    files: [
      'packages/*/src/**/*.js',
      'packages/*/src/**/*.mjs',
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

  // Host guardrails: prevent DSH 0.2.2/0.2.3+ runtime & auth regressions.
  {
    files: [
      'packages/*/index.js',
      'packages/*/src/fork/**/*.mjs',
      'packages/*/src/recap/host.mjs',
      'packages/*/src/shared/**/*.mjs',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'MemberExpression[property.name="webServer"], Literal[value="webServer"]',
          message:
            "Use ctx.connection.fetch.register({ path: '/api/...', requestBody: 'streaming', ... }) instead of ctx.webServer.",
        },
        {
          selector: 'MemberExpression[property.name="requestRejection"]',
          message:
            "connection.requestRejection was removed in DSH 0.2.3+; register '/api/...' on ctx.connection.fetch instead.",
        },
        {
          selector: 'Property[key.name="requestBody"][value.value="buffered"]',
          message:
            "Use requestBody: 'streaming' with readBoundedJson() so oversized payloads abort before Host buffers them.",
        },
        {
          selector: 'ImportDeclaration[source.value=/^@deepseek-ai\\//]',
          message:
            'Do not bare-import @deepseek-ai/* in external Host code; consume Cordis services from ctx.get(...) instead.',
        },
      ],
    },
  },

  // Client guardrails: prevent Electron Desktop auth bypass and stray top-level Settings nav tabs.
  {
    files: ['packages/*/src/**/*.js'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'MemberExpression[property.name="streamBaseUrl"]',
          message:
            "Do not fetch streamBaseUrl directly — use transport.fetch or same-origin fetch('/api/...') so Electron Desktop injects cookies.",
        },
        {
          selector: 'Literal[value="settings.section"]',
          message: 'Do not occupy top-level settings.section; use settings.general.item instead.',
        },
      ],
    },
  },

  // Prettier owns formatting: this must stay last.
  prettier,
]
