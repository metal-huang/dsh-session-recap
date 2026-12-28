# Security Policy

## Scope

`dsh-session-recap` is a pure Node.js DeepSeek Harness (DSH) plugin for fork-aware session recaps, sidebar fork-tree nesting, and branch auto-naming.

- Recaps run strictly read-only via DSH's configured model provider and never append turns to the underlying session log.
- Fork lineage metadata is stored locally inside your DSH environment; no third-party telemetry is sent.
- Zero Python or native binary runtime dependencies.

## Supported Versions

Only the latest published version on npm receives security fixes.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities (such as unauthorized local API access, path traversal, or XSS in rendered recap cards).

Report privately via [GitHub Security Advisories](https://github.com/metal-huang/dsh-session-recap/security/advisories/new) with affected version, reproduction steps, and expected vs. actual behavior. We aim to respond within 72 hours.
