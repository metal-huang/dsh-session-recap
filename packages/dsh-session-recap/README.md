# dsh-session-recap

Fork-aware session recap, sidebar fork tree nesting, and branch auto-naming for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) — **pure Node.js with zero Python or external CLI dependencies**.

- **Native Session Panel & Identical Standalone Right-Margin Dock**: Mounts natively inside DSH 0.3+ right-margin `SessionPanel` (right below Environment / Change Requests / Subagents) with collapsible compact/expanded views, drag reordering, and one-click copy. When optional plugins or `ui-session-panel` are disabled—or on DSH 0.2.2—renders an identical collapsible card in the exact same right-margin position without cluttering the header or blocking typing/scrolling.
- **Fork-Aware Context & Branch Family**: Separates inherited parent history from branch-own progress at `inheritedEventCount`, lists clickable parent and sibling branch links inside the recap card, and skips subagent sessions automatically.
- **Sidebar Fork Tree Nesting**: Nests forked sessions beneath their parent with elbow connectors, collapse/expand toggles, hover lineage hints, and orphan fork indicators (`⑂`).
- **Branch Auto-Naming**: Automatically renames diverged branches after 2 branch-own user messages while strictly preserving manually pinned titles.

## Install

```bash
# Web profile
dsh plugin --profile web add dsh-session-recap

# Desktop profile
dsh plugin --profile desktop add dsh-session-recap
```

Full documentation and configuration reference: https://github.com/metal-huang/dsh-session-recap#readme
