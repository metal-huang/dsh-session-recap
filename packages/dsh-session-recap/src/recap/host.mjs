// @ts-check
/**
 * Recap Host 侧：HTTP 路由、结构化回顾生成、新鲜度计算、并发锁与分叉树查询。
 *
 * 四条路由均通过 ctx.connection.fetch.register 注册（POST + streaming）：
 * - POST /api/session-recap/config      读取生效的功能开关与自动回顾配置
 * - POST /api/session-recap/recap       生成或读取回顾卡片（只读会话日志）
 * - POST /api/session-recap/recap/get   读取已持久化卡片与实时新鲜度
 * - POST /api/session-recap/fork-tree   读取分叉树、平铺血缘索引 byId 与结构化诊断
 */

import { extractText, foldEvents, isUserMessage, splitInheritedAndOwn } from '../shared/extract.mjs'
import {
  buildForkTree,
  getLineage,
  isOrdinaryFork,
  listSessionSummariesDetailed,
  readAuthoritativeTitle,
  readSessionLogResult,
} from '../shared/lineage.mjs'
import {
  drainOptionalJson,
  jsonResponse,
  MAX_REQUEST_BYTES,
  readBoundedJson,
  registerStreamingRoute,
  resolveLlmRouteDetailed,
  streamLlmText,
} from '../shared/host_utils.mjs'

/**
 * @typedef {import('../shared/extract.mjs').SessionEvent} SessionEvent
 * @typedef {import('../shared/lineage.mjs').ForkTreeNode} ForkTreeNode
 * @typedef {import('../shared/lineage.mjs').LineageDiagnostic} LineageDiagnostic
 * @typedef {import('../shared/lineage.mjs').LineageReason} LineageReason
 * @typedef {import('../shared/lineage.mjs').LineageStatus} LineageStatus
 * @typedef {import('../shared/lineage.mjs').SessionLogSnapshot} SessionLogSnapshot
 * @typedef {import('../shared/lineage.mjs').SessionSummary} SessionSummary
 * @typedef {import('../shared/host_utils.mjs').LlmRoute} LlmRoute
 * @typedef {import('../shared/host_utils.mjs').RecapStore} RecapStore
 * @typedef {{
 *   isFork: boolean,
 *   parent: SessionSummary | null | undefined,
 *   siblings: SessionSummary[],
 *   lineageStatus?: LineageStatus,
 *   lineageReason?: LineageReason,
 * }} RecapLineageView
 */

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
 * @param {SessionEvent[]} events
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
 * @returns {Promise<{ error: Response } | { error?: undefined, body: Record<string, any>, sessionId: string }>}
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
 * @param {SessionEvent[]} events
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
 * @param {{ text: string, inheritedText: string, ownText: string }} data
 * @param {RecapLineageView} lineage
 * @returns {string[]}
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
 * @param {SessionEvent[]} events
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
    const rawSeq = events[i]?.seq
    const seq = typeof rawSeq === 'number' ? rawSeq : i
    if (seq < cut) inheritedTurns += 1
    else ownTurns += 1
  }
  return { totalTurns: inheritedTurns + ownTurns, ownTurns, inheritedTurns }
}

/**
 * 构建中文结构化回顾提示词（高信息密度工程简报风格）。
 * @param {{ text: string, inheritedText: string, ownText: string }} data
 * @param {RecapLineageView} lineage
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
 * @param {{ text: string, inheritedText: string, ownText: string }} data
 * @param {RecapLineageView} lineage
 * @returns {string[]}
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
 * @param {RecapLineageView} lineage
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
 * @param {SessionLogSnapshot} snap
 * @param {RecapLineageView} lineage
 * @param {LlmRoute} route
 * @returns {Record<string, any>}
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
    lineageStatus: lineage.lineageStatus ?? 'unknown',
    lineageReason: lineage.lineageReason ?? 'not_a_fork',
    parent,
    siblings,
    model: `${route.provider}/${route.model}`,
  }
}

/**
 * 根据语言设置与分叉状态生成最终提示词。
 * @param {SessionEvent[]} events
 * @param {SessionLogSnapshot} snap
 * @param {RecapLineageView} lineage
 * @param {{ config: any, language?: unknown, uiLanguage?: unknown }} opts
 * @returns {string}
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
 * 构造缺失模型路由的错误结果（附带探测诊断）。
 * @param {import('../shared/host_utils.mjs').LlmRouteResolution} routeResolution
 * @returns {Record<string, any>}
 */
function noModelResult(routeResolution) {
  const extra =
    routeResolution.diagnostics.length > 0 ? { diagnostics: routeResolution.diagnostics } : {}
  return { ok: false, code: 'no_model', error: '没有可用的模型路由', ...extra }
}

/**
 * 调用模型生成回顾 Markdown（只读会话，绝不向会话日志追加任何事件）。
 * @param {any} ctx
 * @param {{ sessionId: string, snap: SessionLogSnapshot | undefined, config: any, store: RecapStore, signal: AbortSignal, language?: unknown, uiLanguage?: unknown }} opts
 * @returns {Promise<Record<string, any>>}
 */
async function generateRecap(ctx, opts) {
  const { sessionId, snap, config, store, signal, language, uiLanguage } = opts
  const events = Array.isArray(snap?.events) ? snap.events : []
  if (!snap || !hasTranscriptContent(events)) {
    return { ok: false, code: 'empty_session', error: '会话没有内容' }
  }

  const lineage = await getLineage(ctx, sessionId, store.mapOf('lineage'), config.maxSiblings)
  const routeResolution = resolveLlmRouteDetailed(ctx, sessionId, config.model)
  const route = routeResolution.route
  if (!route) return noModelResult(routeResolution)

  const prompt = buildRecapPrompt(events, snap, lineage, { config, language, uiLanguage })
  return runRecapModel(ctx, { sessionId, snap, lineage, route, prompt, config, store, signal })
}

/**
 * 格式化 LLM 调用失败响应。
 * @param {unknown} error
 * @returns {Record<string, any>}
 */
function formatLlmFailure(error) {
  const errObj =
    error && typeof error === 'object'
      ? /** @type {{ code?: unknown, message?: unknown }} */ (error)
      : null
  const code = typeof errObj?.code === 'string' && errObj.code ? errObj.code : 'llm_error'
  return { ok: false, code, error: String(errObj?.message ?? error) }
}

/**
 * 执行流式模型调用并落盘。
 * @param {any} ctx
 * @param {{ sessionId: string, snap: SessionLogSnapshot, lineage: RecapLineageView, route: LlmRoute, prompt: string, config: any, store: RecapStore, signal: AbortSignal }} params
 * @returns {Promise<Record<string, any>>}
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
    const markdown = raw.trim()
    if (!markdown) {
      return { ok: false, code: 'empty_response', error: '模型没有返回内容' }
    }
    const meta = buildRecapMeta(snap, lineage, route)
    await store.put('recaps', sessionId, { markdown, meta })
    return { ok: true, cached: false, markdown, meta, newEventCount: 0, stale: false }
  } catch (error) {
    return formatLlmFailure(error)
  }
}

/**
 * 执行受并发锁保护的回顾生成，并在失败时保留已有卡片。
 * @param {any} ctx
 * @param {{
 *   sessionId: string,
 *   snap: SessionLogSnapshot | undefined,
 *   saved: any,
 *   freshness: { newEventCount: number, stale: boolean },
 *   config: any,
 *   store: RecapStore,
 *   inflight: Set<string>,
 *   request: Request,
 *   language?: unknown,
 *   uiLanguage?: unknown,
 * }} opts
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
 * 构造会话日志读取宿主异常时的响应（保留已有卡片）。
 * @param {LineageDiagnostic[]} diagnostics
 * @param {any} saved
 * @param {{ newEventCount: number, stale: boolean }} freshness
 * @returns {Response}
 */
function sessionReadFailureResponse(diagnostics, saved, freshness) {
  const extra = saved ? { saved, ...freshness } : {}
  return jsonResponse(
    {
      ok: false,
      code: 'session_read_failed',
      error: diagnostics[0]?.message || '读取会话日志失败',
      diagnostics,
      ...extra,
    },
    200,
  )
}

/**
 * 构建 POST /api/session-recap/recap 处理器。
 * @param {any} ctx
 * @param {any} config
 * @param {RecapStore} store
 * @param {Set<string>} inflight
 * @returns {(request: Request) => Promise<Response>}
 */
function createRecapHandler(ctx, config, store, inflight) {
  return async (request) => {
    const parsed = await parseSessionRequest(request)
    if (parsed.error) return parsed.error
    const { body, sessionId } = parsed

    await store.ready
    const logResult = await readSessionLogResult(ctx, sessionId)
    const snap = logResult.ok ? logResult.value : undefined
    const saved = store.get('recaps', sessionId)
    const freshness = computeFreshness(saved, snap ? snap.events.length : 0)

    if (!body.refresh && saved) {
      return jsonResponse(
        { ok: true, cached: true, markdown: saved.markdown, meta: saved.meta, ...freshness },
        200,
      )
    }
    if (!logResult.ok && logResult.reason === 'host_error') {
      return sessionReadFailureResponse(logResult.diagnostics, saved, freshness)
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
 * @param {any} ctx
 * @param {RecapStore} store
 * @param {string} sessionId
 * @param {SessionLogSnapshot | undefined} snap
 * @returns {Promise<{ id: string, title: string } | null>}
 */
async function resolveKnownParentRef(ctx, store, sessionId, snap) {
  const parentId = snap?.header?.parentSession ?? store?.get?.('lineage', sessionId)?.parentId
  if (!parentId) return null
  const info = await readAuthoritativeTitle(ctx, parentId)
  return { id: parentId, title: info?.title ?? '' }
}

/**
 * 选择回顾查询响应中的父会话引用。
 * @param {{ ctx: any, store: RecapStore, sessionId: string, snap: SessionLogSnapshot | undefined, saved: any, isFork: boolean }} opts
 * @returns {Promise<{ id: string, title: string } | null>}
 */
async function pickRecapParent({ ctx, store, sessionId, snap, saved, isFork }) {
  if (saved?.meta?.parent) return saved.meta.parent
  if (!isFork) return null
  return resolveKnownParentRef(ctx, store, sessionId, snap)
}

/**
 * 构建单个会话的回顾查询载荷（无回顾时同样返回最新轮次、已知父会话与读取诊断）。
 * @param {any} ctx
 * @param {RecapStore} store
 * @param {string} sessionId
 * @returns {Promise<Record<string, any>>}
 */
async function buildRecapGetPayload(ctx, store, sessionId) {
  const saved = store.get('recaps', sessionId)
  const logResult = await readSessionLogResult(ctx, sessionId)
  const snap = logResult.ok ? logResult.value : undefined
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
    sessionReadStatus: logResult.ok ? 'ok' : logResult.reason,
    diagnostics: logResult.diagnostics,
    ...turns,
    ...freshness,
  }
  return saved ? { ...base, markdown: saved.markdown, meta: saved.meta } : base
}

/**
 * 构建 POST /api/session-recap/recap/get 处理器。
 * @param {any} ctx
 * @param {RecapStore} store
 * @returns {(request: Request) => Promise<Response>}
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
 * @param {ForkTreeNode[]} tree
 * @returns {Map<string, { depth: number, childrenIds: string[] }>}
 */
function collectTreeMeta(tree) {
  /** @type {Map<string, { depth: number, childrenIds: string[] }>} */
  const treeMeta = new Map()
  const stack = Array.isArray(tree) ? tree.map((node) => ({ node, depth: node?.depth ?? 0 })) : []
  while (stack.length > 0) {
    const item = stack.pop()
    if (!item) continue
    const { node, depth } = item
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
 * @param {SessionSummary[]} summaries
 * @returns {{ summaryById: Map<string, SessionSummary>, siblingsByParent: Map<string, string[]> }}
 */
function indexSummaries(summaries) {
  /** @type {Map<string, SessionSummary>} */
  const summaryById = new Map()
  /** @type {Map<string, string[]>} */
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
 * @param {SessionSummary} s
 * @param {string | null} parentId
 * @returns {boolean}
 */
function isSummaryFork(s, parentId) {
  if (parentId || s.isSeeded) return true
  return typeof s.inheritedEventCount === 'number' && s.inheritedEventCount > 0
}

/**
 * 解析父会话标题与同父兄弟数。
 * @param {string | null} parentId
 * @param {{ summaryById: Map<string, SessionSummary>, siblingsByParent: Map<string, string[]> }} index
 * @returns {{ parentTitle: string | null, siblingCount: number }}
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
 * 构造单条平铺血缘索引项（含显式血缘状态、原因与歧义候选列表）。
 * @param {SessionSummary} s
 * @param {{ summaryById: Map<string, SessionSummary>, siblingsByParent: Map<string, string[]> }} index
 * @param {Map<string, { depth: number, childrenIds: string[] }>} treeMeta
 * @returns {Record<string, any>}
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
    lineageStatus: s.lineageStatus ?? 'unknown',
    lineageReason: s.lineageReason ?? 'not_a_fork',
    lineageCandidates: Array.isArray(s.lineageCandidates) ? [...s.lineageCandidates] : [],
    depth: meta.depth,
    siblingCount,
    childrenIds: meta.childrenIds,
  }
}

/**
 * 从会话摘要与分叉树构建平铺索引 byId（保留孤儿分叉标记、血缘状态与同父兄弟计数）。
 * @param {SessionSummary[]} summaries
 * @param {ForkTreeNode[]} tree
 * @returns {Record<string, Record<string, any>>}
 */
function buildForkLookup(summaries, tree) {
  const index = indexSummaries(summaries)
  const treeMeta = collectTreeMeta(tree)
  /** @type {Record<string, Record<string, any>>} */
  const byId = {}
  for (const [id, s] of index.summaryById) {
    byId[id] = buildLookupEntry(s, index, treeMeta)
  }
  return byId
}

/**
 * 构造配置路由响应体（提前归一化开关与默认值）。
 * @param {any} config
 * @returns {Record<string, any>}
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
 * @param {any} config
 * @returns {(request: Request) => Promise<Response>}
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
 * 收集存储层的真实故障诊断（排除正常的纯内存不可用降级提示）。
 * @param {RecapStore} store
 * @returns {Array<Record<string, any>>}
 */
function collectStoreFailureDiagnostics(store) {
  const snap = typeof store.getDiagnostics === 'function' ? store.getDiagnostics() : undefined
  if (!snap || !Array.isArray(snap.diagnostics)) return []
  return snap.diagnostics.filter((entry) => entry.code !== 'storage_unavailable')
}

/**
 * 执行一次完整的分叉树、平铺索引与诊断信息构建。
 * @param {any} ctx
 * @param {RecapStore} store
 * @returns {Promise<{ ok: true, tree: ForkTreeNode[], byId: Record<string, Record<string, any>>, diagnostics: Array<Record<string, any>> }>}
 */
async function buildForkTreePayload(ctx, store) {
  await store.ready
  const { summaries, diagnostics } = await listSessionSummariesDetailed(ctx, store.mapOf('lineage'))
  const tree = buildForkTree(summaries)
  const byId = buildForkLookup(summaries, tree)
  const storeFailures = collectStoreFailureDiagnostics(store)
  return { ok: true, tree, byId, diagnostics: [...diagnostics, ...storeFailures] }
}

/**
 * 构建 POST /api/session-recap/fork-tree 处理器（并发请求共享单次在途扫描）。
 * @param {any} ctx
 * @param {RecapStore} store
 * @returns {(request: Request) => Promise<Response>}
 */
function createForkTreeHandler(ctx, store) {
  /** @type {Promise<Record<string, any>> | null} */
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
 * @param {RecapStore | undefined} store 持久化存储实例
 */
export function registerRecapRoutes(ctx, config, store) {
  const recapEnabled = config?.features?.recap !== false
  const forkEnabled = config?.features?.fork !== false

  /** @type {Set<string>} */
  const inflight = new Set()
  registerStreamingRoute(ctx, '/api/session-recap/config', createConfigHandler(config))
  if (recapEnabled && store) {
    registerStreamingRoute(
      ctx,
      '/api/session-recap/recap',
      createRecapHandler(ctx, config, store, inflight),
    )
    registerStreamingRoute(ctx, '/api/session-recap/recap/get', createRecapGetHandler(ctx, store))
  }
  if (forkEnabled && store) {
    registerStreamingRoute(ctx, '/api/session-recap/fork-tree', createForkTreeHandler(ctx, store))
  }
}
