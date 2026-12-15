# dsh-session-recap

Fork-aware session recap, sidebar fork tree nesting, and branch auto-naming for DeepSeek Harness (DSH).

- **Native Session Panel Integration (DSH 0.3+) & Non-Modal Fallback (DSH 0.2.2)**: Mounts directly below Environment / Change Requests / Subagents in DSH's right-margin Session Panel with collapsible compact/expanded views, drag reordering, and one-click copy; automatically falls back to a top-right header pill + non-modal floating card on DSH 0.2.2 without any modal backdrop.
- **Fork Tree Visibility**: Nest forked sessions under their parent in the sidebar with elbow connectors, collapse/expand toggles, hover lineage hints, and clickable parent/sibling links inside the recap card.
- **Branch Auto-Naming**: Automatically rename diverged branches after 2 branch-own user messages while strictly preserving user-pinned titles.

Full documentation and configuration reference: https://github.com/metal-huang/dsh-session-recap#readme
