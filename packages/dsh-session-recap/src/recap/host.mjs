/**
 * Recap Host 侧：HTTP 路由、结构化回顾生成、新鲜度计算、并发锁与分叉树查询。
 *
 * 四条路由均通过 ctx.connection.fetch.register 注册（POST + streaming）：
 * - POST /api/session-recap/config      读取生效的功能开关与自动回顾配置
 * - POST /api/session-recap/recap       生成或读取回顾卡片（只读会话日志）
 * - POST /api/session-recap/recap/get   读取已持久化卡片与实时新鲜度
 * - POST /api/session-recap/fork-tree   读取分叉树与平铺血缘索引 byId
 */

import { extractText, foldEvents, isUserMessage, splitInheritedAndOwn } from '../shared/extract.mjs'
import {
  buildForkTree,
  getLineage,
  isOrdinaryFork,
  listSessionSummaries,
  readAuthoritativeTitle,
  readSessionLog,
} from '../shared/lineage.mjs'
import {
  drainOptionalJson,
  jsonResponse,
  MAX_REQUEST_BYTES,
  readBoundedJson,
  registerStreamingRoute,
  resolveLlmRoute,
  streamLlmText,
} from '../shared/host_utils.mjs'

const RECAP_TIMEOUT_MS = 90_000
const INHERITED_BUDGET_RATIO = 0.35

/**
 * 归一化显式指定的回顾语言（仅接受 'zh' 或 'en'）。
 * @param {unknown} value
 * @returns {'zh' | 'en' | undefined}
 */
function normalizeExplicitLang(value) {
  return value === 'zh' || value === 'en' ? value : undefined
}

/**
 * 剥离摘录中的角色/工具/省略结构标记，避免英文标签干扰正文语种检测。
 * @param {string} sample
 * @returns {string}
 */
function stripTranscriptFraming(sample) {
  return String(sample ?? '')
    .replace(/^\[(?:User|Assistant|Tool)\]\s*/gm, '')
    .replace(/^\[… omitted \d+ earlier events …\]$/gm, '')
    .replace(/\[tool:\s*[^\]]*\]\s*/g, '')
}

/**
 * 按会话正文内容自动检测语种，无 CJK 且无拉丁字母时回退界面语言。
 * @param {string} sample
 * @param {unknown} uiLanguage
 * @returns {'zh' | 'en'}
 */
function detectSampleLanguage(sample, uiLanguage) {
  const body = stripTranscriptFraming(sample)
  if (/[\u4e00-\u9fff]/.test(body)) return 'zh'
  if (/[A-Za-z]/.test(body)) return 'en'
  return uiLanguage === 'en' ? 'en' : 'zh'
}

/**
 * 解析回顾输出语言：显式请求参数 > 插件配置 language > 正文自动检测 > 界面语言兜底。
 * @param {unknown} requested 请求体显式指定语言
 * @param {unknown} configured 插件配置语言
 * @param {string} sample 用于自动检测的文本摘录
 * @param {unknown} [uiLanguage] 客户端界面语言（仅作 auto 无法判别时的兜底）
 * @returns {'zh' | 'en'}
 */
function resolveLanguage(requested, configured, sample, uiLanguage) {
  return (
    normalizeExplicitLang(requested) ??
    normalizeExplicitLang(configured) ??
    detectSampleLanguage(sample, uiLanguage)
  )
}

/**
 * 判断事件列表是否包含至少一条可抽取的有效正文（排除仅含标题/轮次元事件的空会话）。
 * @param {any[]} events
 * @returns {boolean}
 */
function hasTranscriptContent(events) {
  if (!Array.isArray(events)) return false
  for (const event of events) {
    if (extractText(event).trim() !== '') return true
  }
  return false
}

/**
 * 合并客户端中止信号与服务端超时信号。
 * @param {AbortSignal | undefined} requestSignal
 * @returns {AbortSignal}
 */
function buildRecapSignal(requestSignal) {
  const timeoutSignal = AbortSignal.timeout(RECAP_TIMEOUT_MS)
  if (requestSignal && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([requestSignal, timeoutSignal])
  }
  return requestSignal ?? timeoutSignal
}

/**
 * 计算已保存回顾卡片相对当前会话日志的新鲜度。
 * @param {any} saved 已保存卡片
 * @param {number} currentEventCount 当前事件总数
 * @returns {{ newEventCount: number, stale: boolean }}
 */
function computeFreshness(saved, currentEventCount) {
  if (!saved) return { newEventCount: currentEventCount, stale: true }
  const covered = saved.meta?.eventCount ?? 0
  const newEventCount = Math.max(0, currentEventCount - covered)
  return { newEventCount, stale: newEventCount > 0 }
}

/**
 * 安全读取并校验带 sessionId 的 JSON 请求体。
 * @param {Request} request
 * @returns {Promise<{ body?: any, sessionId?: string, error?: Response }>}
 */
async function parseSessionRequest(request) {
  let body
  try {
    body = await readBoundedJson(request, MAX_REQUEST_BYTES)
  } catch {
    body = undefined
  }
  if (!body || typeof body !== 'object' || typeof body.sessionId !== 'string') {
    return {
      error: jsonResponse(
        { ok: false, code: 'invalid_request', error: '缺少有效的 sessionId' },
        400,
      ),
    }
  }
  const sessionId = body.sessionId.trim()
  if (!sessionId) {
    return {
      error: jsonResponse(
        { ok: false, code: 'invalid_request', error: '缺少有效的 sessionId' },
        400,
      ),
    }
  }
  return { body, sessionId }
}

/**
 * 按普通会话或分叉会话切分并折叠事件摘录。
 * @param {any[]} events
 * @param {number} inheritedEventCount
 * @param {boolean} isFork
 * @param {any} config
 * @returns {{ text: string, inheritedText: string, ownText: string }}
 */
function buildTranscriptData(events, inheritedEventCount, isFork, config) {
  const maxChars = config.maxTranscriptChars ?? 60000
  const maxEventChars = config.maxEventChars ?? 1500
  if (!isFork) {
    const text = foldEvents(events, maxChars, maxEventChars)
    return { text, inheritedText: '', ownText: text }
  }
  const { inherited, own } = splitInheritedAndOwn(events, inheritedEventCount)
  const inheritedBudget = Math.floor(maxChars * INHERITED_BUDGET_RATIO)
  const ownBudget = Math.max(1000, maxChars - inheritedBudget)
  const inheritedText = foldEvents(inherited, inheritedBudget, maxEventChars)
  const ownText = foldEvents(own, ownBudget, maxEventChars)
  return { text: `${inheritedText}\n${ownText}`.trim(), inheritedText, ownText }
}

/**
 * 格式化中文分叉上下文段落。
 */
function formatChineseForkSection(data, lineage) {
  const parentLabel = lineage.parent?.title || lineage.parent?.id || '未知父会话'
  const siblingNames = (lineage.siblings ?? []).map((s) => s.title || s.id)
  const siblingLine =
    siblingNames.length > 0 ? `兄弟分支：${siblingNames.join('、')}` : '兄弟分支：暂无'
  return [
    '## 分支情况',
    '说明本分支从哪个父会话分叉、与继承前缀相比本分支聚焦什么，以及各兄弟分支在做什么。',
    '',
    '【分支信息】',
    `父会话：${parentLabel}`,
    siblingLine,
    '',
    '【分叉前继承历史（仅作背景）】',
    data.inheritedText || '（无）',
    '',
    '【分叉后本分支自己的内容（回顾重点）】',
    data.ownText || '（无）',
  ]
}

/**
 * 统计会话与分叉边界两侧的真实用户轮次数。
 * @param {any[]} events
 * @param {number} inheritedEventCount
 * @returns {{ totalTurns: number, ownTurns: number, inheritedTurns: number }}
 */
function countUserTurns(events, inheritedEventCount) {
  let inheritedTurns = 0
  let ownTurns = 0
  const cut =
    typeof inheritedEventCount === 'number' && inheritedEventCount > 0 ? inheritedEventCount : 0
  for (let i = 0; i < events.length; i += 1) {
    if (!isUserMessage(events[i])) continue
    const seq = typeof events[i]?.seq === 'number' ? events[i].seq : i
    if (seq < cut) inheritedTurns += 1
    else ownTurns += 1
  }
  return { totalTurns: inheritedTurns + ownTurns, ownTurns, inheritedTurns }
}

/**
 * 构建中文结构化回顾提示词（高信息密度工程简报风格）。
 * @param {{ text: string, inheritedText: string, ownText: string }} data
 * @param {any} lineage
 * @returns {string}
 */
function formatChinesePrompt(data, lineage) {
  const lines = [
    '你是一个「会话回顾」助手。用户隔了一段时间回到这个会话，需要一份高信息密度的接手简报。',
    '请直接输出紧凑 Markdown 正文（禁客套话、禁空泛过渡句、禁编造事实），优先保留具体文件名、符号/API、报错码、配置项与已确认结论，严格使用以下小节：',
    '## 在做什么',
    '1 句话精准概括当前目标与所处阶段（不超过 40 字）。',
    '## 最近进展',
    '3 到 6 条高密度要点（最新、最关键在前），统一用「**关键词**：具体动作/结论」格式，附带涉及的文件、接口或验证结果。',
    '## 未完成事项',
    '逐条列出具体待办、待拍板问题或阻塞风险；若无明显遗留写「无明显遗留」。',
  ]
  if (lineage.isFork) {
    lines.push(...formatChineseForkSection(data, lineage))
    return lines.join('\n')
  }
  lines.push('', '【会话摘录】', data.text || '（无）')
  return lines.join('\n')
}

/**
 * 格式化英文分叉上下文段落。
 */
function formatEnglishForkSection(data, lineage) {
  const parentLabel = lineage.parent?.title || lineage.parent?.id || 'Unknown parent'
  const siblingNames = (lineage.siblings ?? []).map((s) => s.title || s.id)
  const siblingLine =
    siblingNames.length > 0
      ? `Sibling branches: ${siblingNames.join(', ')}`
      : 'Sibling branches: none'
  return [
    '## Branch context',
    'Explain which parent session this branch forked from, what this branch focuses on separately from the inherited prefix, and note sibling branches.',
    '',
    '[Branch Metadata]',
    `Parent session: ${parentLabel}`,
    siblingLine,
    '',
    '[Inherited Prefix (Background Only)]',
    data.inheritedText || '(none)',
    '',
    '[Branch Own Events (Primary Focus)]',
    data.ownText || '(none)',
  ]
}

/**
 * 构建英文结构化回顾提示词（高信息密度工程简报风格）。
 * @param {{ text: string, inheritedText: string, ownText: string }} data
 * @param {any} lineage
 * @returns {string}
 */
function formatEnglishPrompt(data, lineage) {
  const lines = [
    'You are a session recap assistant producing a high-density engineering brief for quick resumption.',
    'Output tight Markdown strictly grounded in the provided facts (no preamble, no filler, no fabrication). Preserve concrete filenames, APIs/symbols, error codes, test results, and settled decisions using these exact sections:',
    "## What it's doing",
    'One crisp sentence stating the current goal and stage (under 20 words).',
    '## Recent progress',
    '3-6 dense bullets (most recent first) formatted as `**Topic**: concrete action/outcome` with key files, routes, or verification outcomes.',
    '## Open items',
    'Concrete remaining todos, open decisions, or blockers; write "None" if nothing remains open.',
  ]
  if (lineage.isFork) {
    lines.push(...formatEnglishForkSection(data, lineage))
    return lines.join('\n')
  }
  lines.push('', '[Session Transcript]', data.text || '(none)')
  return lines.join('\n')
}

/**
 * 构造持久化与响应共享的元信息对象。
 * @param {any} snap
 * @param {any} lineage
 * @param {{ provider: string, model: string }} route
 * @returns {object}
 */
function buildRecapMeta(snap, lineage, route) {
  const events = snap.events
  const latestSeq = events.at(-1)?.seq ?? -1
  const inheritedEventCount = snap.inheritedEventCount ?? 0
  const turns = countUserTurns(events, inheritedEventCount)
  const parent = lineage.parent
    ? { id: lineage.parent.id, title: lineage.parent.title ?? '' }
    : null
  const siblings = (lineage.siblings ?? []).map((s) => ({
    id: s.id,
    title: s.title ?? '',
  }))
  return {
    generatedAt: Date.now(),
    eventCount: events.length,
    ownEventCount: Math.max(0, events.length - inheritedEventCount),
    totalTurns: turns.totalTurns,
    ownTurns: turns.ownTurns,
    inheritedTurns: turns.inheritedTurns,
    coveredSeq: latestSeq,
    isFork: Boolean(lineage.isFork),
    inheritedEventCount,
    parent,
    siblings,
    model: `${route.provider}/${route.model}`,
  }
}

/**
 * 根据语言设置与分叉状态生成最终提示词。
 */
function buildRecapPrompt(events, snap, lineage, opts) {
  const data = buildTranscriptData(
    events,
    snap.inheritedEventCount ?? 0,
    lineage.isFork,
    opts.config,
  )
  const lang = resolveLanguage(opts.language, opts.config.language, data.text, opts.uiLanguage)
  return lang === 'en' ? formatEnglishPrompt(data, lineage) : formatChinesePrompt(data, lineage)
}

/**
 * 调用模型生成回顾 Markdown（只读会话，绝不向会话日志追加任何事件）。
 * @param {any} ctx
 * @param {{ sessionId: string, snap: any, config: any, store: any, signal: AbortSignal, language?: string, uiLanguage?: string }} opts
 * @returns {Promise<object>}
 */
async function generateRecap(ctx, opts) {
  const { sessionId, snap, config, store, signal, language, uiLanguage } = opts
  const events = Array.isArray(snap?.events) ? snap.events : []
  if (!hasTranscriptContent(events)) {
    return { ok: false, code: 'empty_session', error: '会话没有内容' }
  }

  const resolvedLineage = await getLineage(
    ctx,
    sessionId,
    store.mapOf('lineage'),
    config.maxSiblings,
  )
  const lineage = resolvedLineage ?? { isFork: false, parent: null, siblings: [] }

  const route = await resolveLlmRoute(ctx, sessionId, config.model)
  if (!route?.provider || !route?.model) {
    return { ok: false, code: 'no_model', error: '没有可用的模型路由' }
  }

  const prompt = buildRecapPrompt(events, snap, lineage, { config, language, uiLanguage })
  return runRecapModel(ctx, { sessionId, snap, lineage, route, prompt, config, store, signal })
}

/**
 * 执行流式模型调用并落盘。
 * @param {any} ctx
 * @param {any} params
 * @returns {Promise<object>}
 */
async function runRecapModel(ctx, params) {
  const { sessionId, snap, lineage, route, prompt, config, store, signal } = params
  try {
    const raw = await streamLlmText(ctx, {
      provider: route.provider,
      model: route.model,
      prompt,
      maxTokens: config.maxOutputTokens ?? 4096,
      signal,
      reasoningEffort: 'off',
    })
    const markdown = typeof raw === 'string' ? raw.trim() : ''
    if (!markdown) {
      return { ok: false, code: 'empty_response', error: '模型没有返回内容' }
    }
    const meta = buildRecapMeta(snap, lineage, route)
    await store.put('recaps', sessionId, { markdown, meta })
    return { ok: true, cached: false, markdown, meta, newEventCount: 0, stale: false }
  } catch (error) {
    const code = typeof error?.code === 'string' && error.code ? error.code : 'llm_error'
    return { ok: false, code, error: String(error?.message ?? error) }
  }
}

/**
 * 执行受并发锁保护的回顾生成，并在失败时保留已有卡片。
 * @param {any} ctx
 * @param {any} opts
 * @returns {Promise<Response>}
 */
async function runLockedRecap(ctx, opts) {
  const {
    sessionId,
    snap,
    saved,
    freshness,
    config,
    store,
    inflight,
    request,
    language,
    uiLanguage,
  } = opts
  if (inflight.has(sessionId)) {
    const extra = saved ? { saved, ...freshness } : {}
    return jsonResponse(
      { ok: false, code: 'busy', error: '该会话正在生成回顾，请稍候', ...extra },
      429,
    )
  }

  inflight.add(sessionId)
  try {
    const signal = buildRecapSignal(request.signal)
    const result = await generateRecap(ctx, {
      sessionId,
      snap,
      config,
      store,
      signal,
      language,
      uiLanguage,
    })
    if (!result.ok && saved) {
      return jsonResponse({ ...result, saved, ...freshness }, 200)
    }
    return jsonResponse(result, 200)
  } finally {
    inflight.delete(sessionId)
  }
}

/**
 * 构建 POST /api/session-recap/recap 处理器。
 */
function createRecapHandler(ctx, config, store, inflight) {
  return async (request) => {
    const parsed = await parseSessionRequest(request)
    if (parsed.error) return parsed.error
    const { body, sessionId } = parsed

    await store.ready
    const snap = await readSessionLog(ctx, sessionId)
    const currentEventCount = snap?.events?.length ?? 0
    const saved = store.get('recaps', sessionId)
    const freshness = computeFreshness(saved, currentEventCount)

    if (!body.refresh && saved) {
      return jsonResponse(
        { ok: true, cached: true, markdown: saved.markdown, meta: saved.meta, ...freshness },
        200,
      )
    }

    return runLockedRecap(ctx, {
      sessionId,
      snap,
      saved,
      freshness,
      config,
      store,
      inflight,
      request,
      language: body.language,
      uiLanguage: body.uiLanguage,
    })
  }
}

/**
 * 解析分叉会话的已知父会话摘要（仅查头或持久化血缘，不触发全量扫描）。
 */
async function resolveKnownParentRef(ctx, store, sessionId, snap) {
  const parentId = snap?.header?.parentSession ?? store?.get?.('lineage', sessionId)?.parentId
  if (!parentId) return null
  const info = await readAuthoritativeTitle(ctx, parentId)
  return { id: parentId, title: info?.title ?? '' }
}

async function pickRecapParent({ ctx, store, sessionId, snap, saved, isFork }) {
  if (saved?.meta?.parent) return saved.meta.parent
  if (!isFork) return null
  return resolveKnownParentRef(ctx, store, sessionId, snap)
}

/**
 * 构建单个会话的回顾查询载荷（无回顾时同样返回最新轮次与已知父会话）。
 */
async function buildRecapGetPayload(ctx, store, sessionId) {
  const saved = store.get('recaps', sessionId)
  const snap = await readSessionLog(ctx, sessionId)
  const events = Array.isArray(snap?.events) ? snap.events : []
  const hasContent = hasTranscriptContent(events)
  const freshness = computeFreshness(saved, events.length)
  const isFork = Boolean(snap && isOrdinaryFork(snap.header, snap.inheritedEventCount))
  const turns = countUserTurns(events, snap?.inheritedEventCount ?? 0)
  const parent = await pickRecapParent({ ctx, store, sessionId, snap, saved, isFork })
  const base = {
    ok: true,
    exists: Boolean(saved),
    hasContent,
    isFork,
    parent,
    ...turns,
    ...freshness,
  }
  return saved ? { ...base, markdown: saved.markdown, meta: saved.meta } : base
}

/**
 * 构建 POST /api/session-recap/recap/get 处理器。
 */
function createRecapGetHandler(ctx, store) {
  return async (request) => {
    const parsed = await parseSessionRequest(request)
    if (parsed.error) return parsed.error

    await store.ready
    return jsonResponse(await buildRecapGetPayload(ctx, store, parsed.sessionId), 200)
  }
}

/**
 * 迭代遍历分叉树，提取每个节点的深度与直接子节点列表。
 * @param {any[]} tree
 * @returns {Map<string, { depth: number, childrenIds: string[] }>}
 */
function collectTreeMeta(tree) {
  const treeMeta = new Map()
  const stack = Array.isArray(tree) ? tree.map((node) => ({ node, depth: node?.depth ?? 0 })) : []
  while (stack.length > 0) {
    const { node, depth } = stack.pop()
    if (!node || typeof node.id !== 'string') continue
    const children = Array.isArray(node.children) ? node.children : []
    treeMeta.set(node.id, {
      depth: typeof node.depth === 'number' ? node.depth : depth,
      childrenIds: children.map((c) => c.id),
    })
    for (const child of children) {
      stack.push({ node: child, depth: depth + 1 })
    }
  }
  return treeMeta
}

/**
 * 索引摘要表与同父分组，供 byId 查询复用。
 */
function indexSummaries(summaries) {
  const summaryById = new Map()
  const siblingsByParent = new Map()
  for (const s of summaries) {
    if (!s || typeof s.id !== 'string') continue
    summaryById.set(s.id, s)
    if (!s.parentSession) continue
    const list = siblingsByParent.get(s.parentSession) ?? []
    list.push(s.id)
    siblingsByParent.set(s.parentSession, list)
  }
  return { summaryById, siblingsByParent }
}

/**
 * 判断一条摘要记录是否代表分叉会话（含孤儿分叉与 seeded 分叉）。
 */
function isSummaryFork(s, parentId) {
  if (s.isFork || parentId || s.isSeeded) return true
  return typeof s.inheritedEventCount === 'number' && s.inheritedEventCount > 0
}

/**
 * 解析父会话标题与同父兄弟数。
 */
function resolveParentStats(parentId, index) {
  if (!parentId) return { parentTitle: null, siblingCount: 0 }
  const parentSummary = index.summaryById.get(parentId)
  const siblings = index.siblingsByParent.get(parentId)
  return {
    parentTitle: parentSummary ? (parentSummary.title ?? '') : null,
    siblingCount: siblings ? Math.max(0, siblings.length - 1) : 0,
  }
}

/**
 * 构造单条平铺血缘索引项。
 */
function buildLookupEntry(s, index, treeMeta) {
  const parentId = s.parentSession ?? null
  const { parentTitle, siblingCount } = resolveParentStats(parentId, index)
  const meta = treeMeta.get(s.id) ?? { depth: 0, childrenIds: [] }
  return {
    id: s.id,
    title: s.title ?? '',
    parentId,
    parentTitle,
    isFork: isSummaryFork(s, parentId),
    depth: meta.depth,
    siblingCount,
    childrenIds: meta.childrenIds,
  }
}

/**
 * 从会话摘要与分叉树构建平铺索引 byId（保留孤儿分叉标记与同父兄弟计数）。
 * @param {any[]} summaries
 * @param {any[]} tree
 * @returns {Record<string, object>}
 */
function buildForkLookup(summaries, tree) {
  const index = indexSummaries(summaries)
  const treeMeta = collectTreeMeta(tree)
  const byId = {}
  for (const [id, s] of index.summaryById) {
    byId[id] = buildLookupEntry(s, index, treeMeta)
  }
  return byId
}

/**
 * 构造配置路由响应体（提前归一化开关与默认值）。
 */
function buildConfigPayload(config) {
  const features = config && typeof config === 'object' ? config.features : undefined
  return {
    ok: true,
    features: {
      fork: features?.fork !== false,
      recap: features?.recap !== false,
    },
    autoRecap: config?.autoRecap !== false,
    autoRecapIdleMinutes: config?.autoRecapIdleMinutes ?? 3,
    language: config?.language ?? 'auto',
  }
}

/**
 * 构建 POST /api/session-recap/config 处理器（始终暴露生效的功能开关与自动回顾配置）。
 */
function createConfigHandler(config) {
  const payload = buildConfigPayload(config)
  return async (request) => {
    const err = await drainOptionalJson(request)
    if (err) return err
    return jsonResponse(payload, 200)
  }
}

/**
 * 执行一次完整的分叉树与平铺索引构建。
 */
async function buildForkTreePayload(ctx, store) {
  await store.ready
  const summaries = (await listSessionSummaries(ctx, store.mapOf('lineage'))) ?? []
  const tree = buildForkTree(summaries)
  const byId = buildForkLookup(summaries, tree)
  return { ok: true, tree, byId }
}

/**
 * 构建 POST /api/session-recap/fork-tree 处理器（并发请求共享单次在途扫描）。
 */
function createForkTreeHandler(ctx, store) {
  let pendingForkTree = null
  return async (request) => {
    const err = await drainOptionalJson(request)
    if (err) return err
    if (!pendingForkTree) {
      pendingForkTree = buildForkTreePayload(ctx, store).finally(() => {
        pendingForkTree = null
      })
    }
    const payload = await pendingForkTree
    return jsonResponse(payload, 200)
  }
}

/**
 * 注册配置、回顾与分叉树 HTTP 路由（config 始终暴露，其余路由遵循 features 开关）。
 * @param {any} ctx Host context
 * @param {any} config 插件配置
 * @param {any} store 持久化存储实例
 */
export function registerRecapRoutes(ctx, config, store) {
  const recapEnabled = config?.features?.recap !== false
  const forkEnabled = config?.features?.fork !== false

  const inflight = new Set()
  registerStreamingRoute(ctx, '/api/session-recap/config', createConfigHandler(config))
  if (recapEnabled) {
    registerStreamingRoute(
      ctx,
      '/api/session-recap/recap',
      createRecapHandler(ctx, config, store, inflight),
    )
    registerStreamingRoute(ctx, '/api/session-recap/recap/get', createRecapGetHandler(ctx, store))
  }
  if (forkEnabled) {
    registerStreamingRoute(ctx, '/api/session-recap/fork-tree', createForkTreeHandler(ctx, store))
  }
}
