# dsh-session-recap（会话回顾）

[English](../README.md)

面向 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 的**分叉感知会话回顾**插件：**纯 Node.js 零 Python/外部 CLI 依赖**，在 DSH 0.3+ 原生接入右侧 `SessionPanel`（DSH 0.2.2 或关闭面板时自动同位降级），提供只读回顾卡片、侧栏分叉树嵌套与分支自动起名。

与偏重 Token/费用统计或依赖 `python3 + zstd` 的跨 Agent 总结插件不同，`dsh-session-recap` 专注 **DSH 原生分叉工作流**：精准切分继承历史与本分支自有进展、在侧栏以树形折叠展示分叉血缘、分支发散后自动起名，并在原生会话面板内提供可直达父/兄弟分支的只读回顾卡。

## 核心能力

- **原生 Session Panel 接续分区与同位独立右侧卡片**：在 DSH 0.3+ 中直接挂载至正文右侧原生会话面板（`conversation.session.panel.section`，接续在「环境 / 变更请求 / 子智能体」卡片下方），原生支持分区折叠、拖拽调序与 `⌄ 展开 / ^ 收起` 舒展切换；即使未开启变更请求/子智能体等插件、甚至关闭 `ui-session-panel` 本身或运行在 DSH 0.2.2 上，也会在完全相同的右侧卡片原位以一致样式折叠展示（绝不挤占右上角顶栏），不阻断打字滚动，也绝不向原会话写入任何消息。
- **分叉感知与分支关系**：按 `inheritedEventCount` 切分继承历史与本分支自有进展，在回顾卡片底部展示可点击跳转的父会话与兄弟分支列表，并自动排除 subagent 会话。
- **侧栏分叉树嵌套**：在侧栏会话列表中将普通 fork 折叠嵌套至父会话下方，配单折肘线、展开/收起按钮与悬停血缘提示；父会话已归档或不在列表时以 `⑂` 标识平铺展示。
- **分支自动起名**：普通 fork 在本分支内积累足够的用户消息后（默认 2 条），自动根据分支自身主题重命名，替换 `(1)` / `(fork)` 编号后缀；用户手动设定的标题始终受到保护、不会被自动覆盖。

## 安装

在 DeepSeek Harness 插件市场搜索 `dsh-session-recap` 安装，或通过 DSH CLI 安装：

```bash
# Web profile
dsh plugin --profile web add dsh-session-recap

# Desktop profile
dsh plugin --profile desktop add dsh-session-recap
```

安装后重启桌面端（或刷新网页端）即可生效。

## 配置项

在 `cordis.patch.yml`（`id: session-recap`）下可按需调整：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `features.fork` | `true` | 开关侧栏分叉树嵌套、血缘记录与分支自动起名 |
| `features.recap` | `true` | 开关输入框/侧栏回顾入口与回顾卡片 |
| `maxTranscriptChars` | `60000` | 单次回顾送入模型的总字符预算 |
| `maxEventChars` | `1500` | 单条消息摘录字符上限 |
| `maxSiblings` | `5` | 兄弟分支最多参与对比的数量 |
| `maxOutputTokens` | `4096` | 回顾输出 token 上限 |
| `language` | `"auto"` | 输出语言：`auto`（跟随会话）、`zh` 或 `en` |
| `model` | `null` | 指定 `{ provider, model }`，为 `null` 时跟随当前/默认模型 |
| `autoRecap` | `true` | 当前打开会话闲置后静默后台生成回顾 |
| `autoRecapIdleMinutes` | `3` | 触发静默后台回顾的闲置分钟数 |
| `autoRename` | `true` | 开关分叉分支自动起名 |
| `autoRenameUserMessages` | `2` | 触发自动起名所需的分支自有用户消息条数 |
| `autoRenameMaxChars` | `16` | 自动起名的最大字符数 |

## 关于 DSH v4 分叉血缘的说明

DSH v4 普通分叉在磁盘头中不记录 `header.parentSession`。插件运行期间会在 UI 创建分叉时同步记录精确父子关系与 `increaseTitle` 来源（`POST /api/session-recap/fork-meta`），包括尚未发消息的空父分支再分叉场景；安装插件前已存在的历史分叉则通过继承事件前缀指纹自动回溯匹配。

## 开发与验证

若直接从本地源码目录安装或加载插件，请先执行 `npm run build` 生成 `packages/dsh-session-recap/client.js`（发布到 npm 的包会通过 `prepublishOnly` 自动打包该产物）。

```bash
npm install
npm run build
npm run check:full
npm run e2e:api
npm run e2e
```

## 许可证

[MIT](../LICENSE)
