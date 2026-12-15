# dsh-session-recap

[中文文档](./README.zh-CN.md)

Fork-aware session recap, sidebar fork tree nesting, and branch auto-naming for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness).

## Features

- **Native Session Panel Section (DSH 0.3+) & Non-Modal Fallback (DSH 0.2.2)**: Mounts natively inside DSH's floating right-margin Session Panel (`conversation.session.panel.section`, right below Environment / Change Requests / Subagents), supporting native section collapse, drag-and-drop reordering, and inline compact/expanded toggling (`⌄ Expand` / `^ Collapse`) with one-click copy and refresh. On older DSH 0.2.2 hosts without Session Panel, gracefully falls back to a top-right header status pill + non-modal floating inspector card—never blocking scrolling or typing. Also accessible from the composer toggle and sidebar `...` session menu without ever mutating the session log.
- **Fork-Aware Context & Branch Family**: Separates a forked branch's own progress from inherited parent history at `inheritedEventCount`, lists clickable links to the parent session and sibling branches inside the recap card, and skips subagent sessions automatically.
- **Sidebar Fork Tree Nesting**: Nests ordinary forked sessions directly beneath their parent with clean elbow connectors, expand/collapse toggles, hover lineage hints, and orphan fork indicators (`⑂`) when a parent is archived or not listed.
- **Branch Auto-Naming**: Automatically names forked branches after their own content once they accumulate enough branch-specific user messages (default: 2), replacing generic `(1)` / `(fork)` suffixes while strictly preserving manually pinned user titles.

## Install

Install from npm inside DeepSeek Harness Plugins Manager, or via CLI:

```bash
npm install dsh-session-recap
```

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

## Notes on DSH v4 Fork Lineage

DSH v4 ordinary forks omit `header.parentSession` on disk. While `dsh-session-recap` is loaded, it records exact parent-child lineage and DSH `increaseTitle` provenance when forks are created through the UI (`POST /api/session-recap/fork-meta`), including nested empty-parent forks. For pre-existing forks created before the plugin was installed, lineage falls back to inherited event-prefix matching.

## Development

```bash
npm install
npm run check:full
npm run e2e:api
npm run e2e
```

## License

[MIT](./LICENSE)
