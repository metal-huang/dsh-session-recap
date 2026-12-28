# dsh-session-recap

English | [简体中文](https://github.com/metal-huang/dsh-session-recap/blob/main/docs/README.zh-CN.md)

Fork-aware session recap, sidebar fork tree nesting, and branch auto-naming for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) — **pure Node.js with zero Python or external CLI dependencies**, mounting natively inside DSH 0.3+ `SessionPanel` (with an identical right-margin dock fallback for DSH 0.2.2 or disabled panels). Part of the [DeepSeek Harness Open-Source Ecosystem](https://metal-huang.github.io/dsh/) and verified with [dsh-plugin-toolchain](https://metal-huang.github.io/dsh/toolchain/).

Unlike token-cost dashboards or Python/zstd-dependent cross-agent summarizers, `dsh-session-recap` focuses on **DSH fork-tree workflows**: separating inherited parent history from branch-own work, nesting forked branches in the sidebar, auto-naming diverged branches, and surfacing clickable parent/sibling links right inside DSH's native Session Panel.

## Features

- **Native Session Panel Section & Identical Standalone Right-Margin Dock**: On DSH 0.3+, mounts natively inside DSH's floating right-margin `SessionPanel` (`conversation.session.panel.section`, right below Environment / Change Requests / Subagents), supporting native section collapse, drag-and-drop reordering, and inline expand/collapse. When optional plugins or `ui-session-panel` are disabled — or on DSH 0.2.2 — renders an identical collapsible right-margin card in the exact same position without cluttering the header or mutating the session log.
- **Fork-Aware Context & Branch Family**: Separates a forked branch's own progress from inherited parent history at `inheritedEventCount`, lists clickable links to the parent session and sibling branches inside the recap card, and skips subagent sessions automatically.
- **Sidebar Fork Tree Nesting**: Nests ordinary forked sessions directly beneath their parent with elbow connectors, expand/collapse toggles, hover lineage hints, and orphan fork indicators (`⑂`) when a parent is archived or unlisted.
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

## Key Configuration (`cordis.patch.yml`, `id: session-recap`)

| Key | Default | Description |
| --- | --- | --- |
| `features.fork` | `true` | Enable sidebar fork nesting, lineage capture, and branch auto-naming |
| `features.recap` | `true` | Enable recap entries and right-margin recap cards |
| `language` | `"auto"` | Output language: `auto`, `zh`, or `en` |
| `model` | `null` | Explicit `{ provider, model }` route, or `null` to follow session/default model |
| `autoRecap` / `autoRecapIdleMinutes` | `true` / `3` | Quiet background recap when the open session stays idle |
| `autoRename` / `autoRenameUserMessages` | `true` / `2` | Auto-rename diverged branches while preserving manually pinned titles |

## FAQ

- **Does it require Python or external CLI binaries?** No — pure Node.js with zero Python or external `zstd` CLI dependencies.
- **Does it write into my conversation log?** No — recaps are strictly read-only side calls rendered in the right-margin Session Panel.
- **Will auto-naming overwrite titles I set manually?** No — pinned user titles are never overwritten.

## Documentation & Companion Plugins

Full documentation, configuration table, and source code: [github.com/metal-huang/dsh-session-recap](https://github.com/metal-huang/dsh-session-recap).

Companion DSH plugins: [dsh-workspace-split](https://github.com/metal-huang/dsh-workspace-split) · [dsh-prompt-wit](https://github.com/metal-huang/dsh-prompt-wit) · [dsh-plugin-toolchain](https://github.com/metal-huang/dsh-plugin-toolchain).

## License

[MIT](https://github.com/metal-huang/dsh-session-recap/blob/main/LICENSE)
