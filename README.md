# 会话接力（dsh-session-relay）

一个 DeepSeek Harness（DSH）插件，帮人**看懂已有的会话**：

- **回顾**：一键总结任意会话「在做什么 / 最近进展 / 未完成事项」，在独立卡片里展示，不写进会话；
- **分叉可见**：会话列表里能看出谁是 fork、从谁分出、兄弟分支有谁（DSH 目前完全没有这层）；
- **分支起名**：fork 分支按自己的内容自动起能区分的名字，代替「(fork)」「(fork 2)」式的编号。

详细设计与交接信息见 [docs/handover.md](docs/handover.md)。
