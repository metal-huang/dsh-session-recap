# 会话接力（dsh-session-relay）交接文档

> 本文档是项目的唯一权威需求与设计依据。写作日期：2026-11-01。来源：用户与 Agent 在 DSH 会话中的完整设计讨论，所有边界都经用户逐项确认。

## 1. 这个项目是什么

一个 DeepSeek Harness（DSH）桌面端插件，解决一个场景：**隔了几天回来，看不懂自己的会话了**。

三个功能，对应三个用户任务：

| 用户任务 | 功能 |
|---|---|
| 「这个会话在干嘛？」 | 一键回顾：总结在做什么、最近进展、未完成事项 |
| 「列表里这一堆会话是什么关系？」 | 分叉可见：fork 会话带标记，能查父会话和兄弟分支 |
| 「这几个同名分支谁是谁？」 | 分支自动起名：按分支自己的内容起名，代替 (fork) 编号 |

## 2. 为什么做（调研结论，已核实）

- **DSH 内部**：扫过全部 214 个已组合插件条目（官方 + 用户已装的第三方），没有任何会话回顾或 fork 管理功能。平台底层有完整的分叉血统数据（每个会话记录父会话是谁），但没有任何展示。
- **外部产品**：ChatGPT、Claude、LibreChat 等都止步于「能分叉」；第三方工具（Claude Branch Viewer、forkmind）做到「能看分支差异」；**没有一家做分支总结和分支命名**。用户提供的 Claude Desktop 截图显示其最好水平也只是标题加「(fork)」后缀——可区分但无信息量。
- 来源：[LibreChat fork 文档](https://www.librechat.ai/es/docs/features/fork)、[ChatGPT 更新日志](https://help.openai.com/mn-mn/articles/6825453-chatgpt-release-notes#10)、[Claude Code 会话文档](https://code.claude.com/docs/en/agent-sdk/sessions#1)、[Claude Branch Viewer](https://chromewebstore.google.com/detail/claude-branch-viewer/agflidkkhgfpiknnpneoigmdjpcofeol#1)、[forkmind](https://www.npmjs.com/package/forkmind?activeTab=code#1)。

## 3. 功能边界（用户逐项确认过）

### 做

1. **回顾**：两个入口——当前会话输入框工具行的「回顾」按钮；会话列表每个会话「…」菜单里的「回顾会话」。内容三段式：在做什么 / 最近进展 / 未完成事项。fork 会话额外一节「分支情况」：继承历史一句话、本分支进展、每个兄弟分支一句话。
2. **分叉可见**：会话列表里 fork 会话带分叉标记；能查看出身（父会话是谁、兄弟分支有谁）。
3. **分支自动起名**：fork 后积累够分支自己的用户消息（默认 2 条）时自动起名，格式「父标题 · 分支名」。**手动改过的名永远不覆盖**；每个分支只自动起一次；可用配置整体关掉。

### 不做（明确排除）

| 不做 | 原因 |
|---|---|
| 批量回顾所有会话的日报 | 相邻但不同的需求（会话资产管理），留给以后 |
| 分支间逐条差异对比 | 那是调试工具，我们要的是「看懂」 |
| 跨会话搜索 | 平台已有 |
| 创建/删除 fork | 平台已有能力 |
| 分支树可视化 | 另一个量级的功能，价值存疑 |
| 「3 个会话一周没动」之类提醒 | 属于提醒域，不属于理解域 |

### 总原则

**插件只帮人「看懂」会话，不向会话里创造内容。** 唯一例外是自动起名的那一次标题写入（功能核心，且可用配置关闭）。

## 4. 核心设计原则（用户定的，不可违反）

1. **总结绝不进入会话上下文**：总结从会话日志读出、在会话外生成、只给用户看。全程不向会话日志追加任何事件。
2. **总结以独立卡片呈现**：弹层卡片，不进聊天消息流、不占主内容区。两个入口弹出同一张卡片。
3. **卡片可留存，用户决定去留**（2026-11-01 修订，取代早期的「阅后即焚」方案）：
   - 每张卡片带两个戳：**生成时间**、**覆盖到的事件位置**（生成时会话的最后一条记录序号）；
   - 打开已有卡片时标注新鲜度，例如「生成于 3 天前 · 此后会话新增 23 条动态」；
   - 用户自己决定：**保留**（关掉继续用）或**重新生成**（新卡片覆盖旧卡片）；无新动态时「重新生成」置灰；
   - 卡片存储在插件自己的存储区（用平台的 storage domain 服务，见第 6 节），**一个字节不写进会话日志**；跨重启保留；每个会话存一张。
4. **手动命名优先**：标题事件的来源是用户手动改名的，自动起名永远跳过。

## 5. 架构形态（用户反复权衡后拍板）

**一个插件、两个模块、功能各自可开关。**

```
@local/dsh-session-relay（一个 bundle）
├─ shared/   读血统数据、调模型、卡片数据存取   ← 唯一的共享内核，保持极小
├─ fork/     列表分叉标记、出身信息、自动起名   ← 两个模块之间不互相 import
└─ recap/    两个入口按钮、回顾卡片
```

- 配置里有功能开关：`features: { fork: true, recap: true }`，关掉的模块零渲染、零模型调用。用户要「轻」就靠开关，不靠拆包。
- **依赖不成环三规则**（防止以后拆包时扯皮）：① 模块/插件只许向下依赖平台，不许横向互相调用；② 将来若拆成两个插件，组合只能走「中立触发点」（浏览器自定义事件，发了就完事，对方在不在都不报错）；③ 公共代码多到值得共享时，下沉成第三个基础包，依赖方向永远是一棵树。
- 模块边界保持干净，是为了把「拆成两个包」的权利保留给未来，现在不拆。

## 6. 已验证的技术契约（2026-11-01 在运行中的 DSH desktop profile 逐一核实）

> 以下都以 `cordis_inspect_query` 复核为准——运行中的 Harness 是唯一权威。

**Host 侧（插件 index.js）：**

- `ctx.sessionQuery.readSession(sessionId)` → `{ session: SessionHeader, inheritedEventCount, events: SessionEvent[] }`。`session.parentSession` 非空即 fork；`events.slice(0, inheritedEventCount)` 是继承部分，剩下是分支自己的内容。冷会话（没打开的）也能读。
- `ctx.sessionQuery.filterSessions([{ kind: 'parent', values: [父会话id] }])` → 同一父会话的全部子分支（找兄弟用，注意排除自己、排除 `header.origin === 'subagent'` 的子代理会话）。
- `ctx.sessionQuery.readTitle(sessionId)` → `{ title, source } | undefined`；`source.kind === 'user'` 表示手动命名。
- `ctx.llm.stream({ provider, model, system, messages, maxTokens, signal })` → 异步迭代 chunk；收集 `text-delta`，`finish` 的 reason 为 `error`/`aborted` 时取 `failure.message` 抛错。
- `ctx.agentDefaultModel.currentSelection()` → `{ provider, model, ... }`，作为默认模型路由（可选服务，用 `ctx.get` 判空）。
- `ctx.sessionTitle.rename(session, title)` → 给**活着的**会话定标题（写入 `session/title` 事件，来源标记为 user，之后平台不再自动改）。可选服务。
- `ctx.on('session/event', (session, event) => …)` → 所有会话的追加事件流；监听 `turn/end` 做自动起名触发。`session.ownEvents()` 拿分支自己的事件。
- `ctx.webServer.register({ kind: 'prefix', path: '/session-recap', handler })` → 注册 HTTP 路由给浏览器端调。**必须带浏览器信任校验**（Host 头是本机或受信地址、拒绝跨站请求）——完整可用的参考实现：用户已装插件 `dsh-media-viewer` 的 `index.js`（`<dsh-profile>/node_modules/@vibedev-si/dsh-media-viewer/index.js`）里的 `trusted()` 函数。
- 卡片持久化：用 storage domain 服务（`ctx.storage` / `ctx.storageDomain`，已确认存在但**具体 open/spec 写法尚未核实**，动手时先 `cordis_inspect_query` 查 `storageDomain` 的精确契约）。存储键按会话 id，值含：markdown、生成时间、生成时事件序号、模型、分支信息。

**Client 侧（插件 client.js，浏览器端，无构建步骤）：**

- 模块格式：`window.__ModuleLoader__.load({ id: 包名, factory(require) { … } })`，React 从 `require('react')` 拿。完整样例：`dsh-media-viewer` 的 `client.js`，以及 skill 模板 `templates/decoration/client.js`。
- 槽位注册：`ctx.slots.inject(槽位名, () => ctx.slots.register({ name, id, order, label }, 组件))`。
- 三个槽位（均已核实存在、允许插件注册）：
  - `conversation.input.left`（会话作用域）：组件 props 直接带 `sessionId`；
  - `sidebar.workspaces.session.menu.item`（根作用域）：组件 props 带 `sessionId` 和 `displayTitle`；已有内置行 pin(100)/rename(200)/fork(300)/archive(400)/session-id(450)，我们放 order 250；
  - `shell.overlay`（根作用域）：回顾卡片本体挂这里。
- 样式只用主题变量（`--dsw-alias-*`），参考 media-viewer 里的色板定义；不要写死颜色。
- 文案走客户端 locale 服务：`ctx.locale.register('session-relay', 'zh', 词典)` + `bind`，中英双语；locale 服务不在就退回浏览器语言判断。

## 7. 草稿现状与待改清单

`draft/session-recap/` 是讨论早期的**单插件草稿**（还叫 session-recap），已包含：HTTP 路由 + 信任校验、回顾生成（含分支感知）、自动起名、两个入口 + 弹层卡片、双语文案、图标。**它没装过、没运行过。**

与定稿设计的差距（接手后要改的）：

1. **改名**：包名改为 `@local/dsh-session-relay`，路由、槽位 id、locale 命名空间同步改；
2. **补第 1 层分叉可见**：草稿完全没有——列表分叉标记 + 出身信息（槽位候选：`sidebar.session.row.leading`、`sidebar.session.row.hover`，动手前先查它们的 props）；
3. **卡片持久化**：草稿是阅后即焚，要改成「storage domain 存取 + 生成时间戳 + 事件位置戳 + 新鲜度标注 + 保留/重新生成」；
4. **模块拆分**：按第 5 节拆成 shared / fork / recap 三个内部模块，加 `features` 开关；
5. 草稿的弹窗从列表菜单打开时菜单不收起（已知小瑕疵），顺手可修。

可复用的部分：回顾提示词（中文、三段式 + 分支情况）、事件摘录与裁剪逻辑、LLM 流式收集、自动起名逻辑、信任校验。

## 8. 配置项（cordis.patch.yml 的 config，已有草案）

`maxTranscriptChars`(60000) · `maxEventChars`(1500) · `maxSiblings`(5) · `maxOutputTokens`(4096) · `language`(auto/zh/en) · `model`(null=跟随默认) · `autoRename`(true) · `autoRenameUserMessages`(2) · `autoRenameParentPrefix`(true) · 新增 `features.fork` / `features.recap`（均 true）

## 9. 实施与验收

**安装**：`plugin_manager` 的 `install_bundle`，target 传本仓库根的绝对路径。装完用 `cordis_inspect_query` 确认行已激活，再到浏览器实测。

**验收清单**：

1. 普通会话：两个入口都能弹出卡片，三段式内容合理；
2. fork 会话：卡片多出「分支情况」，继承与本分支分开，兄弟分支各一句话；
3. 会话上下文零变化：生成回顾后，该会话日志里没有新增任何事件；
4. 卡片留存：关掉重开看到旧卡片 + 正确的新鲜度标注；会话有新动态后「重新生成」可用；
5. 自动起名：fork 后聊满 2 条自己的消息，名字变成「父标题 · 分支内容」；手动改名过的会话不被碰；
6. 功能开关：关掉 fork 模块后列表标记消失、回顾照常；关掉 recap 模块反之；
7. 插件管理页里标题、描述、图标正常显示（中英）。

## 10. 开放问题（动手时解决）

- storage domain 的确切 API 形状未核实；
- 自动起名与平台自带标题服务的先后竞态：平台可能在分支第 1 条消息就起一个不带区分度的名，我们的阈值是第 2 条——若实测撞车，把阈值降到 1 或改为「覆盖来源是 provider 的标题」；
- 分叉标记的具体视觉形态（图标还是文字小签）留给实现时按列表行高现实决定。
