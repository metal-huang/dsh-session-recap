# dsh-session-recap（会话回顾）

[English](../README.md)

面向 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 的**分叉感知会话回顾**插件：**纯 Node.js 零 Python/外部 CLI 依赖**，在提供 `conversation.session.panel.section` 插槽的 DSH（如 0.3+ 及启用 `ui-session-panel` 的 0.2.3-alpha+）原生接入右侧 `SessionPanel`，当原生面板不可用或被关闭时（如 DSH 0.2.2 预发布版）自动降级为同位右侧卡片，提供只读回顾、侧栏分叉树嵌套与分支自动起名。属于 [DeepSeek Harness 开源生态](https://metal-huang.github.io/dsh/)，并经由 [dsh-plugin-toolchain](https://metal-huang.github.io/dsh/toolchain/) 验证。

与偏重 Token/费用统计或依赖 `python3 + zstd` 的跨 Agent 总结插件不同，`dsh-session-recap` 专注 **DSH 原生分叉工作流**：精准切分继承历史与本分支自有进展、在侧栏以树形折叠展示分叉血缘、分支发散后自动起名，并在原生会话面板内提供可直达父/兄弟分支的只读回顾卡。

## 核心能力

- **原生 Session Panel 分区与同位独立右侧卡片**：当宿主提供 `conversation.session.panel.section`（如 DSH 0.3+ 或启用 `ui-session-panel` 的 0.2.3-alpha+）时，以 `order: 300` 原生挂载为右侧会话面板分区（位于子智能体之后，具体相邻项取决于 Shared tasks / Background jobs 等其他启用分区及用户拖拽排序），支持原生折叠、拖拽调序与 `⌄ 展开 / ^ 收起` 切换。仅当 `ui-session-panel` / `conversation.session.panel.section` 本身不可用或被关闭（如 DSH 0.2.2 预发布版）时，才降级为同位置的独立右侧折叠卡片；关闭变更请求/子智能体/Git 等同级可选插件只会减少面板内其他分区，不会触发独立降级卡片。回顾生成绝不挤占顶栏、不阻断打字滚动，也绝不向会话写入对话消息。
- **分叉感知与分支关系**：按 `inheritedEventCount` 切分继承历史与本分支自有进展，在回顾卡片底部展示可点击跳转的父会话与兄弟分支列表，并自动排除 subagent 会话。
- **侧栏分叉树嵌套**：在侧栏会话列表中将普通 fork 折叠嵌套至父会话下方，配单折肘线、展开/收起按钮与悬停血缘提示；父会话已归档或不在列表时以 `⑂` 标识平铺展示。
- **分支自动起名**：普通 fork 在本分支内累计满阈值条自有用户消息后（默认 2 条）自动起名一次；用户手动设定的标题始终受保护、不会被覆盖；当模型不可用或输出无效时，自动以本分支首条自有用户消息截断兜底。

## 安装

- **DeepSeek Harness Desktop（桌面版）**：请在桌面应用内置的插件管理界面中搜索并安装/启用 `dsh-session-recap`（外部终端 `dsh plugin` CLI 会拒绝修改由 Electron 独占管理的 `desktop` profile）。
- **`dsh web`（`web` profile）**：

```bash
dsh plugin --profile web add dsh-session-recap
```

安装后重启 `dsh web`（或刷新网页端）即可生效。

## 配置项

在 `cordis.patch.yml`（`id: session-recap`）下可按需调整：

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `features.fork` | `true` | 开关侧栏分叉树嵌套、血缘记录与分支自动起名 |
| `features.recap` | `true` | 开关会话回顾 UI（原生 SessionPanel 回顾分区、输入框右侧回顾按钮、侧栏 `…` 菜单入口，以及无原生面板时的右侧独立降级卡片） |
| `maxTranscriptChars` | `60000` | 会话摘录字符预算（不含提示词模板与分支元数据） |
| `maxEventChars` | `1500` | 单条事件/工具调用摘录字符上限 |
| `maxSiblings` | `5` | 回顾提示词与卡片分支导航中最多列出的兄弟分支标题/跳转链接数（不读取兄弟分支正文） |
| `maxOutputTokens` | `4096` | 回顾生成与分支自动起名共用的模型输出 token 上限 |
| `language` | `"auto"` | 输出语言：`auto`（按会话正文检测中/英文：含中文判 `zh`、含拉丁字母判 `en`，无法判别时回退界面语言）、`zh` 或 `en` |
| `model` | `null` | 指定 `{ provider, model }`，为 `null` 时跟随当前/默认模型 |
| `autoRecap` | `true` | 当前打开会话闲置后静默后台生成回顾（仅在回顾主体已挂载且未展开查看、存在新增事件，且无键盘输入达设定分钟数时触发；独立卡片折叠时不触发） |
| `autoRecapIdleMinutes` | `3` | 触发静默后台回顾的无键盘输入闲置分钟数 |
| `autoRename` | `true` | 开关分叉分支自动起名 |
| `autoRenameUserMessages` | `2` | 触发自动起名所需的分支自有用户消息条数 |
| `autoRenameMaxChars` | `16` | 自动起名的最大字符数 |

## 常见问题

- **`dsh-session-recap` 需要 Python 或外部命令行工具吗？**
  不需要。它以纯 Node.js 在 DSH 内运行，零 Python 与外部 `zstd` CLI 依赖。
- **生成回顾会修改或向会话日志追加对话消息吗？**
  不会。回顾生成通过只读旁路调用完成，并渲染在右侧 `SessionPanel`（或无原生面板时的同位独立右侧卡片）中，绝不追加对话轮次；可选的分支自动起名会另外通过 `session/title` 元数据事件更新会话标题。
- **它与通用 Token/费用面板或跨 Agent 日志总结工具有什么区别？**
  `dsh-session-recap` 专为 DSH 分叉树工作流打造：按 `inheritedEventCount` 切分继承历史与本分支自有工作、在侧栏以折线嵌套分叉会话、提供父/兄弟分支直达链接，并在不覆盖用户手动标题的前提下自动为发散分支起名。
- **分支自动起名会覆盖我手动改过的标题吗？**
  不会。用户手动设定的标题严格受保护；每个普通 fork 仅在累计满设定条数自有用户消息后自动起名一次（默认 2 条），模型不可用或输出无效时以首条自有用户消息截断兜底。

## 关于 DSH v4 分叉血缘的说明

DSH v4 普通分叉在磁盘头中不记录 `header.parentSession`。插件运行期间会在 UI 创建分叉时尽力同步上报父子关系与 `increaseTitle` 来源（`POST /api/session-recap/fork-meta`，1.5s 超时，失败不阻塞创建分叉），包括尚未发消息的空父分支再分叉场景；安装插件前已存在的历史分叉或未成功上报的场景，由 `session/created` 事件与继承事件前缀指纹推断兜底。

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
