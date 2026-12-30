# dsh-session-recap

English | [简体中文](https://github.com/metal-huang/dsh-session-recap/blob/main/docs/README.zh-CN.md)

Fork-aware session recap, sidebar fork tree nesting, and branch auto-naming for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) — **pure Node.js with zero Python or external CLI dependencies**, mounting natively inside `SessionPanel` wherever `conversation.session.panel.section` is available (e.g. DSH 0.3+ and 0.2.3-alpha+ with `ui-session-panel` enabled), with an identical right-margin dock fallback when the panel slot is unavailable or disabled (such as DSH 0.2.2 prereleases). Part of the [DeepSeek Harness Open-Source Ecosystem](https://metal-huang.github.io/dsh/) and verified with [dsh-plugin-toolchain](https://metal-huang.github.io/dsh/toolchain/).

Unlike token-cost dashboards or Python/zstd-dependent cross-agent summarizers, `dsh-session-recap` focuses on **DSH fork-tree workflows**: separating inherited parent history from branch-own work, nesting forked branches in the sidebar, auto-naming diverged branches, and surfacing clickable parent/sibling links right inside DSH's native Session Panel.

## Features

- **Native Session Panel Section & Identical Standalone Right-Margin Dock**: Whenever DSH provides `conversation.session.panel.section` (e.g. DSH 0.3+ or 0.2.3-alpha+ with `ui-session-panel` enabled), mounts natively inside the floating right-margin `SessionPanel` at `order: 300` (placed after Subagents; exact adjacent sections depend on other enabled sections such as Shared tasks or Background jobs and any user drag-and-drop order), supporting native section collapse, drag-and-drop reordering, and inline expand/collapse. Only when `ui-session-panel` / `conversation.session.panel.section` itself is unavailable or disabled (such as DSH 0.2.2 prereleases) does it fall back to an identical collapsible standalone right-margin card in the same position — disabling sibling optional plugins (Change Requests, Subagents, Git) only removes those other sections and keeps the recap natively mounted.
- **Fork-Aware Context & Branch Family**: Separates a forked branch's own progress from inherited parent history at `inheritedEventCount`, lists clickable links to the parent session and sibling branches inside the recap card, and skips subagent sessions automatically.
- **Sidebar Fork Tree Nesting**: Nests ordinary forked sessions directly beneath their parent with elbow connectors, expand/collapse toggles, hover lineage hints, and orphan fork indicators (`⑂`) when a parent is archived or unlisted.
- **Branch Auto-Naming**: Automatically names each ordinary forked branch once after it accumulates enough branch-own user messages (default: 2), strictly preserving titles manually set by the user; if the model is unavailable or returns invalid output, falls back to truncating the branch's first own user message.

## Install

- **DeepSeek Harness Desktop**: install and enable `dsh-session-recap` from the Desktop app's built-in Plugins Manager (the external `dsh plugin` CLI refuses to modify the Electron-managed `desktop` profile).
- **`dsh web` (`web` profile)**:

```bash
dsh plugin --profile web add dsh-session-recap
```

Restart `dsh web` (or reload the web page) after installing.

## Key Configuration (`cordis.patch.yml`, `id: session-recap`)

| Key | Default | Description |
| --- | --- | --- |
| `features.fork` | `true` | Enable sidebar fork nesting, lineage capture, and branch auto-naming |
| `features.recap` | `true` | Toggle recap UI (native SessionPanel recap section, composer-right recap button, sidebar `…` menu entry, and standalone right-margin fallback card when no native panel is present) |
| `language` | `"auto"` | Output language: `auto` (detects `zh` on CJK or `en` on Latin transcript content, falling back to UI language when inconclusive), `zh`, or `en` |
| `model` | `null` | Explicit `{ provider, model }` route, or `null` to follow session/default model |
| `autoRecap` / `autoRecapIdleMinutes` | `true` / `3` | Quiet background recap when idle without keyboard input (only while the recap body is mounted, not expanded for viewing, and new events exist; inactive while standalone card is folded) |
| `autoRename` / `autoRenameUserMessages` | `true` / `2` | Auto-rename each diverged branch once while preserving manually set titles (falls back to first-own-message truncation if the model fails) |

## FAQ

- **Does it require Python or external CLI binaries?** No — pure Node.js with zero Python or external `zstd` CLI dependencies.
- **Does it write into my conversation log?** Recap generation is strictly read-only for conversation turns (renders in the right-margin Session Panel); optional branch auto-naming separately updates session titles via `session/title` metadata events.
- **Will auto-naming overwrite titles I set manually?** No — user-set titles are never overwritten.

## Documentation & Companion Plugins

Full documentation, configuration table, and source code: [github.com/metal-huang/dsh-session-recap](https://github.com/metal-huang/dsh-session-recap).

Companion DSH plugins: [@metal-huang/dsh-workspace-split](https://github.com/metal-huang/dsh-workspace-split) · [dsh-prompt-wit](https://github.com/metal-huang/dsh-prompt-wit) · [dsh-plugin-toolchain](https://github.com/metal-huang/dsh-plugin-toolchain).

## License

[MIT](https://github.com/metal-huang/dsh-session-recap/blob/main/LICENSE)
