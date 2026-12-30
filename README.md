# dsh-session-recap

English | [简体中文](./docs/README.zh-CN.md)

Fork-aware session recap, sidebar fork tree nesting, and branch auto-naming for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) — **pure Node.js with zero Python or external CLI dependencies**, mounting natively inside `SessionPanel` wherever `conversation.session.panel.section` is available (e.g. DSH 0.3+ and 0.2.3-alpha+ with `ui-session-panel` enabled), with an identical right-margin dock fallback when the panel slot is unavailable or disabled (such as DSH 0.2.2 prereleases). Part of the [DeepSeek Harness Open-Source Ecosystem](https://metal-huang.github.io/dsh/) and verified with [dsh-plugin-toolchain](https://metal-huang.github.io/dsh/toolchain/).

Unlike token-cost dashboards or Python/zstd-dependent cross-agent summarizers, `dsh-session-recap` focuses on **DSH fork-tree workflows**: separating inherited parent history from branch-own work, nesting forked branches in the sidebar, auto-naming diverged branches, and surfacing clickable parent/sibling links right inside DSH's native Session Panel.

## Features

- **Native Session Panel Section & Identical Standalone Right-Margin Dock**: Whenever DSH provides `conversation.session.panel.section` (e.g. DSH 0.3+ or 0.2.3-alpha+ with `ui-session-panel` enabled), mounts natively inside the floating right-margin Session Panel at `order: 300` (placed after Subagents; exact adjacent sections depend on other enabled sections such as Shared tasks or Background jobs and any user drag-and-drop order), supporting native section collapse, drag-and-drop reordering, and inline `⌄ Expand` / `^ Collapse` toggling. Only when `ui-session-panel` / `conversation.session.panel.section` itself is unavailable or disabled (such as DSH 0.2.2 prereleases) does it fall back to an identical collapsible standalone right-margin card in the same position — disabling sibling optional plugins (Change Requests, Subagents, Git) only removes those other sections and keeps the recap natively mounted. Recap generation never blocks typing/scrolling and never mutates or appends turns to the session log.
- **Fork-Aware Context & Branch Family**: Separates a forked branch's own progress from inherited parent history at `inheritedEventCount`, lists clickable links to the parent session and sibling branches inside the recap card, and skips subagent sessions automatically.
- **Sidebar Fork Tree Nesting**: Nests ordinary forked sessions directly beneath their parent with clean elbow connectors, expand/collapse toggles, hover lineage hints, and orphan fork indicators (`⑂`) when a parent is archived or not listed.
- **Branch Auto-Naming**: Automatically names each ordinary forked branch once after it accumulates enough branch-own user messages (default: 2), strictly preserving titles manually set by the user; if the model is unavailable or returns invalid output, it falls back to truncating the branch's first own user message.

## Install

- **DeepSeek Harness Desktop**: install and enable `dsh-session-recap` from the Desktop app's built-in Plugins Manager (the external `dsh plugin` CLI refuses to modify the Electron-managed `desktop` profile).
- **`dsh web` (`web` profile)**:

```bash
dsh plugin --profile web add dsh-session-recap
```

Restart `dsh web` (or reload the web page) after installing.

## Configuration

All options live under `cordis.patch.yml` (`id: session-recap`):

| Key | Default | Description |
| --- | --- | --- |
| `features.fork` | `true` | Enable sidebar fork nesting, lineage capture, and branch auto-naming |
| `features.recap` | `true` | Toggle recap UI (native SessionPanel recap section, composer-right recap button, sidebar `…` menu entry, and standalone right-margin fallback card when no native panel is present) |
| `maxTranscriptChars` | `60000` | Session transcript excerpt character budget per recap (excludes prompt template and branch metadata) |
| `maxEventChars` | `1500` | Per-message / tool-call excerpt character cap |
| `maxSiblings` | `5` | Max sibling branch titles / jump links listed in the recap prompt and card navigation (does not read sibling transcripts) |
| `maxOutputTokens` | `4096` | Model output token cap (shared by recap generation and branch auto-naming) |
| `language` | `"auto"` | Output language: `auto` (detects `zh` on CJK or `en` on Latin transcript content, falling back to UI language when inconclusive), `zh`, or `en` |
| `model` | `null` | Explicit `{ provider, model }` route, or `null` to follow session/default model |
| `autoRecap` | `true` | Quiet background recap when the open session stays idle (triggers only while the recap body is mounted and not expanded for active viewing, new events exist, and no `keydown` activity occurs for the idle window; does not run while the standalone card is folded) |
| `autoRecapIdleMinutes` | `3` | Idle minutes (without keyboard input) before background recap triggers |
| `autoRename` | `true` | Auto-rename forked branches once they diverge |
| `autoRenameUserMessages` | `2` | Branch-own user messages required before auto-renaming |
| `autoRenameMaxChars` | `16` | Character cap for generated branch names |

## FAQ

- **Does `dsh-session-recap` require Python or external CLI tools?**
  No. It runs in pure Node.js inside DSH with zero Python or external `zstd` CLI dependencies.
- **Does generating a recap modify or append messages to my session log?**
  No. Recap generation runs read-only via a side call and renders inside the right-margin `SessionPanel` (or the identical standalone right-margin card when `ui-session-panel` is unavailable or disabled). Optional branch auto-naming separately updates session titles via `session/title` metadata events.
- **How is it different from generic token/cost dashboards or cross-agent log summarizers?**
  `dsh-session-recap` is built specifically for DSH fork trees: it splits inherited parent history from branch-own work at `inheritedEventCount`, nests forked sessions in the sidebar with elbow connectors, surfaces clickable parent/sibling links, and auto-names diverged branches without overwriting manually set titles.
- **Will branch auto-naming overwrite a session title I set manually?**
  No. User-set titles are strictly preserved; each ordinary fork is auto-named at most once after accumulating enough branch-own user messages (default: 2), with first-own-message truncation as fallback if the model is unavailable or returns invalid output.

## Notes on DSH v4 Fork Lineage

DSH v4 ordinary forks omit `header.parentSession` on disk. While `dsh-session-recap` is loaded, it records parent-child lineage and DSH `increaseTitle` provenance on a best-effort basis when forks are created through the UI (`POST /api/session-recap/fork-meta`, with a 1.5s timeout so failures never block fork creation), including nested empty-parent forks. For pre-existing forks or cases where UI reporting did not complete, lineage falls back to `session/created` events and inherited event-prefix matching.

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
