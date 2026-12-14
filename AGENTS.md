# AGENTS.md

Engineering rules and verification gates for `dsh-session-recap`.

## Repository Layout

- `packages/dsh-session-recap/` — Publishable DSH plugin package
  - `index.js` — Host entry (Cordis lifecycle, config defaults, route & fork tracker wiring)
  - `src/client.js` — Client entry (styles, i18n, config loader, feature mount)
  - `src/shared/` — Pure shared helpers (`extract`, `lineage`, `host_utils`, `time`); zero local imports
  - `src/fork/` — Fork tree UI (`client.js`) and branch auto-rename + explicit fork-meta route (`rename.mjs`)
  - `src/recap/` — Recap card UI (`client.jsx`) and recap/config/fork-tree HTTP routes (`host.mjs`)
  - `build.mjs` — Deterministic esbuild bundler producing untracked `client.js`
- `gate/` — Lint, import layering, duplication, formatting, privacy, commit-msg, and build gates
- `test/` — `node --test` unit and artifact contract tests
- `e2e/` — Real DSH HTTP API and browser end-to-end suites (`dsh-plugin-e2e`)

## Runtime Guardrails (Enforced by ESLint & Gates)

| Rule | Why |
| --- | --- |
| Never bare-import `@deepseek-ai/*` in Host code | External plugin directories fail parent-walk resolution; consume services via `ctx.get(...)` |
| Always use `ctx.connection.fetch.register({ path: '/api/...', requestBody: 'streaming' })` | Works across Web & Electron Desktop with automatic DSH auth and bounded streaming reads |
| Drain streaming POST bodies via `readBoundedJson` / `drainOptionalJson` | Returning before consuming a streaming body causes DSH bridge socket resets |
| Never fetch `streamBaseUrl` directly in Client code | Bypasses Electron Desktop `forwardWebRequest` cookie injection; use `transport.fetch` or same-origin `fetch('/api/...')` |
| Respect module layers (`client -> shared|fork|recap`, `fork/recap -> shared`, `shared -> none`) | Enforced by `gate/import_rules.mjs`; `fork` and `recap` never import each other |
| Keep `gate/privacy_check.mjs` clean | Blocks personal emails, local machine paths, private proxies, and non-npmjs lockfile mirrors |

## Gates

```bash
npm run check          # lint + import layers + duplication + format + privacy + unit tests
npm run check:fast     # static gates without unit tests
npm run build          # rebuild packages/dsh-session-recap/client.js
npm run check:full     # check + build
npm run e2e:api        # real DSH headless HTTP E2E
npm run e2e            # real DSH browser E2E
```

## Commit Discipline

- Conventional Commits (`type(scope): description`), subject <= 72 chars, no trailing period.
- Stage explicit paths (`git add <paths>`); never commit untracked build artifacts (`packages/dsh-session-recap/client.js`) or `.tmp/`.
