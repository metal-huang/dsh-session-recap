# 会话接力（dsh-session-relay）交接文档

> 本文档是项目的唯一权威需求与设计依据。
> 2026-11-01 初稿；2026-11-01 第二次修订——竞对调研重做、用户逐条裁定 17 个产品问题后更新。
> 决策原文见 [decisions-2026-11-01.md](decisions-2026-11-01.md)；调研依据见 [research-2026-11-01.md](research-2026-11-01.md)。

## 1. 这个项目是什么

一个 DeepSeek Harness（DSH）桌面端插件，解决一个场景：**隔了几天回来，看不懂自己的会话了**。

三个功能，对应三个用户任务：

| 用户任务 | 功能 |
|---|---|
| 「这个会话在干嘛？」 | 一键回顾：总结在做什么、最近进展、未完成事项 |
| 「列表里这一堆会话是什么关系？」 | 分叉可见：fork 会话缩进嵌在父会话下面，肘线表示关系 |
| 「这几个同名分支谁是谁？」 | 分支自动起名：按分支自己的内容起名，代替 `(fork)` 编号 |

**重点只有一条：一次看清「这一族分支各在干嘛、我该回哪一个」。**
其余都是为这句话服务的。裁断新需求时也用这条标准：有利于「一次看清这一族」的做，把我们拉回「只管一个会话」的不做。

用户对这个痛点的原话（2026-11-22）：

> 我从同一个会话 fork 出不同的东西时，在 fork 的那一瞬间，我知道我是为了让他做什么任务。但过一段时间之后，我就完全不知道这几个 fork 之间有什么区别了。

拆开说就是：**意图只存在于 fork 那一秒，而列表里存不下那一秒。** 本插件要做的就是让这一秒的意图在列表和回顾里活下来——靠分支自己的内容推回来，而不是靠人的记性。

## 2. 为什么做（2026-11-01 重做调研后修订）

初稿的结论「没有一家做分支总结和分支命名」**已经不成立**。当前实况：

- **回顾类已有三个同款**（都是 DSH 插件）：`dsh-recap`（lolipop-1x1，斜杠命令 + 闲置自动触发 + 素材没变直接复用）、`dsh-recap`（Howardzhangdqs，每步一句的回顾链）、`dsh-viper-recap`（不调模型的统计复盘 + 输入框上方浮动卡片）。
- **分叉可见已被做过两次**：`dsh-session-tree`（只读谱系树的独立标签页）、`@robiteame/dsh-client-ui-session-tree`（右侧 Git-log 风格谱系图 + 左侧可折叠子菜单）。
- **「按分支自身内容起名」仍是空白**：ChatGPT 用「Branch」前缀，apache/maka 用「Fork · 」，`dsh-autofork` 用计数器 `⑂1 基名`，`@lyxx/dsh-session-autotitle` 与 `dsh-client-ui-tweaks` 只按整会话起名（后者甚至把分支家族折成一行、让分支共用父标题）。机制上最接近的先例在 git 分支那边：factory-factory 在积累 2 条用户消息后按对话内容重命名自动生成的分支。
- **平台自身留了缺口**：官方标题提供方明确写明「fork 继承父标题，且永不再自动改名」。同名问题不会自己消失。
- **没有一家把「关系」和「内容」放进同一次回答**：树插件给结构不给语义，回顾插件给内容不看血统。用户真正的动作——「这几个分支各在干嘛、我该回哪一个」——目前没人能一次回答。

依据：[research-2026-11-01.md](research-2026-11-01.md)（网络调研，含八个同类产品的定位与实现）、`.reference/docs/source-study.md`（八个产品的源码精读与迁移清单，参考代码放 `.reference/`，不入库）。

## 3. 功能边界（用户逐条裁定，见决策记录）

### 做

**1. 回顾**

- 两个**按钮**入口：当前会话输入框工具行的「回顾」按钮；会话列表每个会话「…」菜单里的「回顾会话」。**不做斜杠命令。**
- 内容三段式：在做什么 / 最近进展 / 未完成事项。fork 会话额外一节「分支情况」：从哪分叉、本分支做什么、每个兄弟分支一句话。
- 卡片是**独立浮层**，不进聊天流、不占主内容区。
- 卡片**持久保留**：带两个戳（生成时间、覆盖到的事件位置），底部标新鲜度「生成于 3 天前 · 此后新增 23 条动态」；无新动态时「重新生成」置灰，但仍可打开看旧卡片。
- **当前打开的会话闲置一段时间后后台自动生成一次**，不弹窗，只在入口按钮上出现一个小红点。
- 生成失败时**保留旧卡片**，底部写明原因并提供重试；**绝不因失败清空已有内容**。
- 卡片里「分支情况」中的**父会话与兄弟分支名可点击**，点了直接切过去。

**2. 分叉可见**

- 会话列表里，fork 会话**缩进嵌在父会话下面**，用肘形连接线表示关系；父会话行带展开/收起，**默认展开**。
- 分叉行显示**它自己的名字**，不加 `(fork)` 后缀。
- 父会话不在列表里时（已归档、未加载等），分叉平铺显示，名字前加一个小分叉符号。

**3. 分支自动起名**

- fork 后积累够分支自己的用户消息（默认 2 条）时自动起名。
  - **不看第一条消息是不是实质内容，一律等满 2 条**（2026-11-22 复决）。曾考虑过「fork 后第一条消息若有实质内容就立刻起名并记为分叉意图」，用户否决：宁可晚一步、名字更准，也不要在第一条还说不全时就钉下一个名字。
- **只写分支自己的名字**（约 16 字）：不加「父标题 · 」前缀、不加 `(fork)`——族关系已由缩进与符号表达，加前缀在列表里会被截断。
- **手动改过的名永远不覆盖**；每个分支只自动起一次。
- 模型不可用或起出垃圾时，**退而用「分叉后第一条用户消息」截断当名字**。
- 可用配置整体关掉。

### 不做（明确排除）

| 不做 | 原因 |
|---|---|
| 批量回顾所有会话的日报 | 相邻但不同的需求（会话资产管理），留给以后 |
| 分支间逐条差异对比 | 那是调试工具，我们要的是「看懂」 |
| 跨会话搜索 | 平台已有 |
| 创建/删除 fork | 平台已有能力 |
| 独立的分支树面板/标签页 | 已有两个插件在做；我们只做「列表里一眼看到」，不做第二个看树的地方 |
| 「3 个会话一周没动」之类提醒 | 属于提醒域，不属于理解域 |

### 总原则

**插件只帮人「看懂」会话，不向会话里创造内容。** 唯一例外是自动起名的那一次标题写入（功能核心，且可用配置关闭）。

## 4. 核心设计原则（用户定的，不可违反）

1. **总结绝不进入会话上下文**：总结从会话日志读出、在会话外生成、只给用户看。全程不向会话日志追加任何事件。
2. **总结以独立卡片呈现**：弹层卡片，不进聊天消息流、不占主内容区。两个入口弹出同一张卡片。
3. **卡片可留存，用户决定去留**：
   - 每张卡片带两个戳：**生成时间**、**覆盖到的事件位置**（生成时会话的最后一条记录序号）；
   - 打开已有卡片时标注新鲜度，例如「生成于 3 天前 · 此后会话新增 23 条动态」；
   - 用户自己决定：**保留**（关掉继续用）或**重新生成**（新卡片覆盖旧卡片）；无新动态时「重新生成」置灰；
   - 卡片存储在插件自己的存储区（storage domain，见第 6 节），**一个字节不写进会话日志**；跨重启保留；每个会话存一张。
4. **自动生成不打断**：后台可以自动生成，但卡片**永不自动弹出**，只用一个红点提示。
5. **失败不毁已有内容**：生成失败只追加错误说明，绝不清空已经给用户看过的卡片。
6. **手动命名优先**：标题事件的来源是用户手动改名的，自动起名永远跳过。
   ⚠️ `sessionTitle.rename` 写入的来源标记**就是 user**，和手动改名在日志里一模一样。必须另建**标题归属台账**（见第 6 节），否则这条规则会静默退化成「每个会话只自动起一次名」，而且不报错。

## 5. 架构形态

**一个插件、三个内部模块、功能各自可开关。**

```
@local/dsh-session-relay（一个 bundle，源码在 packages/dsh-session-relay/）
├─ shared/   纯逻辑：事件折叠、水位、切分继承段、文本裁剪、标题判据   ← 唯一的共享内核，保持极小
├─ fork/     列表嵌套与出身、自动起名                               ← 与 recap 不互相 import
└─ recap/    两个入口按钮、回顾卡片、持久化
```

- 配置里有功能开关：`features: { fork: true, recap: true }`，关掉的模块零渲染、零模型调用。
- **依赖方向由门禁强制**（`gate/import_layers.mjs`）：`client → shared|fork|recap`，`fork → shared`，`recap → shared`，`host → shared`，`shared` 不依赖本包任何模块。`fork` 与 `recap` 互不 import。
- 保留「将来拆成两个插件」的权利：拆包只能走中立触发点（浏览器自定义事件），公共代码多到值得共享时下沉成第三个包，依赖方向永远是一棵树。

## 6. 已验证的技术契约（2026-11-01 在运行中的 DSH desktop profile 核实）

> 运行中的 Harness 是唯一权威。标「已核实」的是本次 `cordis_inspect_query` 直接查到签名的；标「源码实证」的是从同类插件源码里读到的、**本机尚未复验**的。

**Host 侧（`packages/dsh-session-relay/index.js`）：**

- `ctx.sessionQuery.readSession(sessionId)` → `{ session: SessionHeader, inheritedEventCount, events: SessionEvent[] }`。`session.parentSession` 非空即 fork；`events.slice(0, inheritedEventCount)` 是继承部分，剩下是分支自己的内容。冷会话（没打开的）也能读。（已核实）
  **`inheritedEventCount` 是唯一可靠的 fork 切点**，不许从首条 seq 或别处推算。（源码实证）
- `ctx.sessionQuery.filterSessions([{ kind: 'parent', values: [父会话id] }])` → 同一父会话的全部子分支。要排除自己，并排除 `header.origin === 'subagent'` 的子代理会话。（已核实）
- `ctx.sessionQuery.readTitle(sessionId)` → `{ title, source } | undefined`；`source.kind === 'user'` 表示已钉住。（已核实）
- **标题真值只有一个来源**：`readTitle` / `session/title` 事件。侧栏槽位给的 `displayTitle` 在会话没打开过时会**退化成工作区目录名**，且看不出异常——只许用于显示，**永不许当起名基准、永不许落盘**。（源码实证，已发生过真实事故）
- `ctx.sessionTitle.rename(session, title)` → 给**活着的**会话定标题：追加 `source.kind === 'user'` 的 `session/title` 事件并**永久钉住**，之后平台不再自动改名。解钉只有 `sessionTitle.refresh()` 一个口子。可选服务，失败一律降级成「不起名」，不影响主流程。（已核实 + 源码实证）
- `ctx.llm.stream({ provider, model, system, messages, maxTokens, signal })` → 异步迭代 chunk；收集 `text-delta`；`finish` 的 `reason` 为 `error` / `aborted` 时取 `failure.message` 抛错。（已核实）
  - 标题调用**必须给足输出预算**（4096）：平台的标题生成器默认只有 64，思考型模型会把预算全花在思考上、只回 thinking 块，而且**失败是静默的**。（源码实证）
  - 显式传 `reasoningEffort: 'off'` 省钱；被拒（`UNSUPPORTED_REASONING_EFFORT`）就去掉字段重试一次。（源码实证）
- `ctx.agentDefaultModel.currentSelection()` → `{ provider, model, … }`，作为默认模型路由（可选服务，用 `ctx.get` 判空）。（已核实）
- `ctx.on('session/event', (session, event) => …)` → 所有会话的追加事件流；监听 `turn/end` 做自动起名触发。`session.ownEvents()` 拿分支自己的事件。（已核实）
  - `turn/end` 的 `reason.kind === 'forked'` 能精确标出「第几轮被 fork」，可用于分叉可见与分支说明。（源码实证）
- **HTTP 路由用 `ctx.connection.fetch.register`，不要自己写信任校验**（已核实）：
  ```
  register(route: { path, methods: ('GET'|'HEAD'|'POST')[], requestBody: 'buffered'|'streaming',
                    fetch(request: Request): Promise<Response> }): () => Promise<void>
  ```
  认证与 Host/Origin 校验由平台 Connection 层负责。若确实要挂到普通 Web 路由上，用 `ctx.connection.requestRejection(request)` 复用同一套校验。
  ⚠️ 初稿写的 `ctx.webServer.register` + 自写 `trusted()` 方案作废。
- **卡片持久化用 storage domain**（已核实签名，源码已实证完整用法）：
  ```
  ctx.storageDomain.open(spec): Promise<Domain>   // 不阻塞
  ctx.storageDomain.get(name) / closeAll()
  ```
  `spec` 用 `defineDomain({ name, version, layout: 'per-record', invalidRecords: 'backup-and-skip', tables })`，每表 `domainTable(schema)`。`domain.table(name)` 提供 `put / get / delete / update / entries`。
  纪律：**同一个域名不能同时 open 两次**；要看别的进程写的，只能 `close` 再 `open`；域句柄必须自己 `close`（facility 不绑 fiber）；写路径先写内存再落盘、失败只记日志（它们是派生数据）。表里存：卡片（markdown、生成时间、覆盖到的 seq、模型、分支信息）、标题台账。
- **标题归属台账**（源码实证）：一张表，一个会话一个键，记 `{ title, via, at }`。判据是「最后一条 `session/title` 的来源是 user、但文本与台账不同」才算用户手改。**先记账再 rename**，否则中间失败会把自家标题认成用户手改。

**Client 侧（`packages/dsh-session-relay/src/client.js`，无构建步骤，源码手写、产物由 `build.mjs` 生成）：**

- 手写 `src/client.js`（普通 ES 模块，导出 `apply`）；`client.js` 是 esbuild 产出的 `window.__ModuleLoader__.load({ id, factory })` 信封，**不入 git**，装到 profile 前必须先 `npm run build`。
- 槽位注册：`ctx.slots.inject(槽位名, () => ctx.slots.register({ name, id, order, label }, 组件))`。
- **注册前必须探测**：`ctx.slots.spec(槽位名)`。运行时允许一个子槽全局只有一个声明条目，重复声明会在 `register` 时**同步抛错**，后果是**整个插件条目加载失败**，不是本插件降级。（源码实证）
- **`sidebar` 那组槽位是单占的**：替换它会把内置的 workspace 与 settings 入口弄没。只能用附加渲染。（源码实证）
- 三个目标槽位：
  - `conversation.input.left`（会话作用域）：props 带 `sessionId`；
  - `sidebar.workspaces.session.menu.item`（根作用域）：props 带 `sessionId` 和 `displayTitle`；内置行 pin(100)/rename(200)/fork(300)/archive(400)/session-id(450)，我们放 order 250；
  - `shell.overlay`（根作用域）：回顾卡片本体。
  - ⚠️ 三个槽位的 props 与新槽位候选（列表行嵌套要用）**本次尚未复验**，动手前先 `Slots.listSubTree` 查。
- 样式只用主题变量（`--dsw-alias-*`），不写死颜色。
- 文案走客户端 locale 服务。**注意 `locale.register` 存在两种写法**（`register(ns, lang, 词典)` 与 `register(ns, {zh, en})`），动手前查实。
- 条目崩溃会被错误边界静默弃用、什么都不渲染——注册后要挂 `ctx.slots.onEntryError` 把错误打到 console。（源码实证）

## 7. 草稿现状与待改清单

`draft/session-recap/` 是讨论早期的**单插件草稿**（还叫 session-recap），已包含：HTTP 路由 + 信任校验、回顾生成（含分支感知）、自动起名、两个入口 + 弹层卡片、双语文案、图标。**它没装过、没运行过。** 已排除在所有门禁之外，命运是被改造进 `packages/`。

与定稿设计的差距：

1. **改名与搬家**：包名 `@local/dsh-session-relay`，落 `packages/dsh-session-relay/`；客户端改写成 `src/client.js`（构建入口）而不是直接写信封。
2. **HTTP 换成 `connection.fetch.register`**，删掉自写 `trusted()`。
3. **补分叉可见**：草稿完全没有——列表缩进嵌套 + 肘线 + 展开/收起 + 平铺符号。
4. **卡片持久化 + 新鲜度**：草稿是阅后即焚，要改成 storage domain 存取 + 两个戳 + 置灰判定 + 失败保留旧卡。
5. **自动生成 + 小红点**：草稿没有。
6. **起名格式改短**：从「父标题 · 分支名」改成「只有分支名」（≤16 字），并加标题归属台账与「用第一条用户消息兜底」。
7. **模块拆分**：按第 5 节拆成 shared / fork / recap，加 `features` 开关。

可复用的部分：回顾提示词（中文、三段式 + 分支情况）、事件摘录与裁剪逻辑、LLM 流式收集、自动起名骨架。

## 8. 配置项（`packages/dsh-session-relay/cordis.patch.yml` 的 config）

`features.fork`(true) · `features.recap`(true) · `maxTranscriptChars`(60000) · `maxEventChars`(1500) · `maxSiblings`(5) · `maxOutputTokens`(4096) · `language`(auto/zh/en) · `model`(null=跟随默认) · `autoRecap`(true) · `autoRecapIdleMinutes`(3) · `autoRename`(true) · `autoRenameUserMessages`(2) · `autoRenameMaxChars`(16)

> 已删除 `autoRenameParentPrefix`：定稿不再给分支名加父标题前缀。

## 9. 实施与验收

**安装**：`plugin_manager` 的 `install_bundle`，target 传 `packages/dsh-session-relay` 的绝对路径。
⚠️ **装之前先验一件事**：有同类插件的工程笔记记录，用本地目录安装会生成 `link:` 依赖，Node 用插件真实路径做 parent-walk，走不到 profile 的 `node_modules`，启动报 `Cannot find package '@deepseek-ai/dsh-llm'`。若 `install_bundle` 也是 link，则**宿主半侧不能 import 任何 `@deepseek-ai/*`**，只能从 `ctx` 上取服务。装完用 `cordis_inspect_query` 确认行已激活，再到浏览器实测。

**验收清单**：

1. 普通会话：两个按钮入口都能弹出卡片，三段式内容合理。
2. fork 会话：卡片多出「分支情况」，继承与本分支分开，兄弟分支各一句话；父会话与兄弟分支名可点，点了切过去。
3. 会话上下文零变化：生成回顾后，该会话日志里没有新增任何事件。
4. 卡片留存：关掉重开看到旧卡片 + 正确的新鲜度标注；有新动态后「重新生成」可用、无新动态时置灰但能看到旧卡。
5. 失败不毁内容：断网或限流时，旧卡片仍在，底部显示原因与重试。
6. 自动生成：当前会话闲置后自动生成，入口出现小红点，**没有弹窗**。
7. 分叉可见：列表里 fork 缩进嵌在父会话下、有肘线、默认展开、可收起；父会话不在时平铺带小分叉符号。
8. 自动起名：fork 后聊满 2 条自己的消息，名字变成约 16 字的、能区分的分支名，不带 `(fork)`、不带父标题前缀；手动改名过的会话不被碰；模型不可用时退化成第一条用户消息。
9. 功能开关：关掉 fork 模块后列表不再嵌套、回顾照常；关掉 recap 模块反之。
10. 插件管理页里标题、描述、图标正常显示（中英）。

## 10. 开放问题（动手时解决）

- **列表行嵌套怎么落地**：`sidebar` 那组槽位是单占的，不能替换。要查清楚有没有行级槽位能做缩进/肘线，或者只能走 `shell.overlay` 附加渲染。
- **三个目标槽位的真实 props** 与 `slots.register` 的选项（`order` / `label` / `locale` / `inject`）尚未复验。
- **`locale.register` 的写法**有两种，未定。
- **本 profile 的标题提供方是谁**：官方 first-prompt provider 明确不碰 fork，但本机装的是 `dsh-experimental-session-titles-bundle`，要确认里面有没有会在 fork 上抢先起名的 provider，再定阈值与竞态防御。
- **`storageDomain` 的 `DomainSpec` 完整字段**（`compatibleVersions` / `global` 是否存在）未查。
- **`install_bundle` 是拷贝还是 link**（见第 9 节）。
