# dsh-session-recap

English | [简体中文](./docs/README.zh-CN.md)

Fork-aware session recap, sidebar fork tree nesting, and branch auto-naming for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) — **pure Node.js with zero Python or external CLI dependencies**, mounting natively inside DSH 0.3+ `SessionPanel` (with an identical right-margin dock fallback for DSH 0.2.2 or disabled panels). Part of the [DeepSeek Harness Open-Source Ecosystem](https://metal-huang.github.io/dsh/) and verified with [dsh-plugin-toolchain](https://metal-huang.github.io/dsh/toolchain/).

Unlike token-cost dashboards or Python/zstd-dependent cross-agent summarizers, `dsh-session-recap` focuses on **DSH fork-tree workflows**: separating inherited parent history from branch-own work, nesting forked branches in the sidebar, auto-naming diverged branches, and surfacing clickable parent/sibling links right inside DSH's native Session Panel.

## Features

- **Native Session Panel Section & Identical Standalone Right-Margin Dock**: On DSH 0.3+, mounts natively inside DSH's floating right-margin Session Panel (`conversation.session.panel.section`, right below Environment / Change Requests / Subagents), supporting native section collapse, drag-and-drop reordering, and inline `⌄ Expand` / `^ Collapse` toggling. Even when optional plugins (Change Requests, Subagents, Git) or `ui-session-panel` itself are disabled—or on DSH 0.2.2—the plugin renders an identical collapsible right-margin card in the exact same position without cluttering the top-right header bar or blocking typing/scrolling, and never mutates the session log.
- **Fork-Aware Context & Branch Family**: Separates a forked branch's own progress from inherited parent history at `inheritedEventCount`, lists clickable links to the parent session and sibling branches inside the recap card, and skips subagent sessions automatically.
- **Sidebar Fork Tree Nesting**: Nests ordinary forked sessions directly beneath their parent with clean elbow connectors, expand/collapse toggles, hover lineage hints, and orphan fork indicators (`⑂`) when a parent is archived or not listed.
- **Branch Auto-Naming**: Automatically names forked branches after their own content once they accumulate enough branch-specific user messages (default: 2), replacing generic `(1)` / `(fork)` suffixes while strictly preserving manually pinned user titles.

## Install

Install from the DeepSeek Harness Plugins Manager (search `dsh-session-recap`), or via the DSH CLI:

```bash
# Web profile
dsh plugin --profile web add dsh-session-recap

# Desktop profile
dsh plugin --profile desktop add dsh-session-recap
```

Restart the app (or reload the web page) after installing.

## Configuration

All options live under `cordis.patch.yml` (`id: session-recap`):

| Key | Default | Description |
| --- | --- | --- |
| `features.fork` | `true` | Enable sidebar fork nesting, lineage capture, and branch auto-naming |
| `features.recap` | `true` | Enable composer/menu recap entries and overlay recap cards |
| `maxTranscriptChars` | `60000` | Character budget sent to the model per recap |
| `maxEventChars` | `1500` | Per-message excerpt budget |
| `maxSiblings` | `5` | Max sibling branches compared in a fork recap |
| `maxOutputTokens` | `4096` | Model output token cap |
| `language` | `"auto"` | Output language: `auto`, `zh`, or `en` |
| `model` | `null` | Explicit `{ provider, model }` route, or `null` to follow session/default model |
| `autoRecap` | `true` | Quiet background recap when the open session stays idle |
| `autoRecapIdleMinutes` | `3` | Idle minutes before background recap triggers |
| `autoRename` | `true` | Auto-rename forked branches once they diverge |
| `autoRenameUserMessages` | `2` | Branch-own user messages required before auto-renaming |
| `autoRenameMaxChars` | `16` | Character cap for generated branch names |

## FAQ

- **Does `dsh-session-recap` require Python or external CLI tools?**
  No. It runs in pure Node.js inside DSH with zero Python or external `zstd` CLI dependencies.
- **Does generating a recap modify or append messages to my session log?**
  No. Recaps run read-only via a side call and render inside the right-margin `SessionPanel` (or identical standalone right-margin card on DSH 0.2.2 / when `ui-session-panel` is disabled).
- **How is it different from generic token/cost dashboards or cross-agent log summarizers?**
  `dsh-session-recap` is built specifically for DSH fork trees: it splits inherited parent history from branch-own work at `inheritedEventCount`, nests forked sessions in the sidebar with elbow connectors, surfaces clickable parent/sibling links, and auto-names diverged branches without overwriting pinned titles.
- **Will branch auto-naming overwrite a session title I set manually?**
  No. Manually pinned titles are strictly preserved; only default/unrenamed fork suffixes like `(1)` or `(fork)` are auto-named once the branch accumulates enough user messages (default: 2).

## Notes on DSH v4 Fork Lineage

DSH v4 ordinary forks omit `header.parentSession` on disk. While `dsh-session-recap` is loaded, it records exact parent-child lineage and DSH `increaseTitle` provenance when forks are created through the UI (`POST /api/session-recap/fork-meta`), including nested empty-parent forks. For pre-existing forks created before the plugin was installed, lineage falls back to inherited event-prefix matching.

## Development

When installing or loading this plugin directly from a local source checkout, run `npm run build` first so `packages/dsh-session-recap/client.js` is generated (the published npm tarball already includes it via `prepublishOnly`).

```bash
npm install
npm run build
npm run check:full
npm run e2e:api
npm run e2e
```

## License

[MIT](./LICENSE)
