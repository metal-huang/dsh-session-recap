# dsh-session-recap

Fork-aware session recap, sidebar fork tree nesting, and branch auto-naming for DeepSeek Harness (DSH).

- **Native Session Panel & Identical Standalone Right-Margin Card**: Mounts directly below Environment / Change Requests / Subagents in DSH's right-margin Session Panel with collapsible compact/expanded views, drag reordering, and one-click copy. When optional plugins or `ui-session-panel` are disabled (or on DSH 0.2.2), renders an identical collapsible card in the exact same right-margin position without blocking scrolling or typing.
- **Fork Tree Visibility**: Nest forked sessions under their parent in the sidebar with elbow connectors, collapse/expand toggles, hover lineage hints, and clickable parent/sibling links inside the recap card.
- **Branch Auto-Naming**: Automatically rename diverged branches after 2 branch-own user messages while strictly preserving user-pinned titles.

Full documentation and configuration reference: https://github.com/metal-huang/dsh-session-recap#readme
