/**
 * Host 侧公共基础设施：有界 JSON 请求读取、响应构造、模型路由解析、
 * 无依赖 LLM 流式收集与基于 DSH JSON KvUnit 的持久化存储封装。
 *
 * 位于 shared 层：零本地相对导入、零 `@deepseek-ai/*` 裸导入。
 */

export const MAX_REQUEST_BYTES = 64 * 1024

const STORE_TABLES = ['recaps', 'titles', 'lineage']

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

/**
 * 合并多个 Uint8Array 分片。
 * @param {Uint8Array[]} chunks
 * @param {number} totalLength
 * @returns {Uint8Array}
 */
function concatBytes(chunks, totalLength) {
  const out = new Uint8Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/**
 * 从 ReadableStream 有界读取字节；超限时立刻 cancel 并返回 undefined。
 * @param {ReadableStream<Uint8Array>} body
 * @param {number} maxBytes
 * @returns {Promise<Uint8Array | undefined>}
 */
async function readBoundedBytes(body, maxBytes) {
  const reader = body.getReader()
  const chunks = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value)
      total += bytes.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return undefined
      }
      chunks.push(bytes)
    }
    return concatBytes(chunks, total)
  } catch {
    return undefined
  } finally {
    try {
      reader.releaseLock()
    } catch {}
  }
}

/**
 * 检查请求头 `content-length` 是否超过上限。
 * @param {any} request
 * @param {number} maxBytes
 * @returns {boolean}
 */
function exceedsDeclaredLength(request, maxBytes) {
  const headers = request.headers
  const raw = headers && typeof headers.get === 'function' ? headers.get('content-length') : null
  if (raw === null || raw === undefined) return false
  const declared = Number(raw)
  return Number.isFinite(declared) && declared > maxBytes
}

/**
 * 解析文本为纯非数组 JSON 对象。
 * @param {string} text
 * @returns {Record<string, any> | undefined}
 */
function parsePlainJsonObject(text) {
  if (text === '') return {}
  try {
    const parsed = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
  } catch {}
  return undefined
}

/**
 * 有界读取 HTTP 请求体并解析为纯 JSON 对象（非数组）。
 * 优先校验 `content-length` 头，并在流式读取时超限立刻取消。
 *
 * @param {Request} request
 * @param {number} [maxBytes=MAX_REQUEST_BYTES]
 * @returns {Promise<Record<string, any> | undefined>}
 */
export async function readBoundedJson(request, maxBytes = MAX_REQUEST_BYTES) {
  if (!request || exceedsDeclaredLength(request, maxBytes)) return undefined
  if (request.body === null || request.body === undefined) return {}

  const bytes = await readBoundedBytes(request.body, maxBytes)
  if (bytes === undefined) return undefined

  const text = new TextDecoder('utf-8').decode(bytes).trim()
  return parsePlainJsonObject(text)
}

/**
 * 构造无缓存 UTF-8 JSON 响应。
 * @param {unknown} data
 * @param {number} [status=200]
 * @returns {Response}
 */
export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS })
}

/**
 * 排空并校验可选 JSON 请求体（空体或合法纯 JSON 对象返回 `null`，非法或超限返回 400 响应）。
 * @param {Request} request
 * @param {number} [maxBytes=MAX_REQUEST_BYTES]
 * @returns {Promise<Response | null>}
 */
export async function drainOptionalJson(request, maxBytes = MAX_REQUEST_BYTES) {
  try {
    const body = await readBoundedJson(request, maxBytes)
    if (body && typeof body === 'object') return null
  } catch {}
  return jsonResponse({ ok: false, code: 'invalid_request', error: '请求体非法' }, 400)
}

/**
 * 在具备 `connection.fetch` 的宿主作用域上挂载流式 POST 路由并绑定 effect 释放器。
 * @param {any} host
 * @param {string} path
 * @param {(request: Request) => Promise<Response>} safeHandler
 * @param {string | undefined} label
 * @returns {any}
 */
function mountStreamingRoute(host, path, safeHandler, label) {
  const fetchApi = host?.connection?.fetch
  if (!fetchApi || typeof fetchApi.register !== 'function') return undefined
  const dispose = fetchApi.register({
    path,
    methods: ['POST'],
    requestBody: 'streaming',
    fetch: safeHandler,
  })
  if (typeof host.effect === 'function' && typeof dispose === 'function') {
    host.effect(
      () => () => {
        void Promise.resolve()
          .then(() => dispose())
          .catch(() => {})
      },
      label ?? `session-relay: POST ${path}`,
    )
  }
  return dispose
}

/**
 * 注册受保护的流式 POST HTTP 路由：未捕获异常自动转为 500 JSON，优先直挂 `ctx.connection.fetch`，
 * 否则通过 `ctx.inject(['connection'], ...)` 挂载并绑定 `host.effect` 清理。
 *
 * @param {any} ctx Host context
 * @param {string} path 路由路径
 * @param {(request: Request) => Promise<Response> | Response} handler 请求处理器
 * @param {string} [label] effect 调试标签
 * @returns {any}
 */
export function registerStreamingRoute(ctx, path, handler, label) {
  async function safeHandler(request) {
    try {
      return await handler(request)
    } catch (error) {
      const msg = error && error.message !== undefined ? error.message : error
      return jsonResponse({ ok: false, code: 'internal_error', error: String(msg) }, 500)
    }
  }

  if (ctx?.connection?.fetch) {
    return mountStreamingRoute(ctx, path, safeHandler, label)
  }
  if (typeof ctx?.inject === 'function') {
    return ctx.inject(['connection'], (child) => {
      mountStreamingRoute(child, path, safeHandler, label)
    })
  }
  return undefined
}

/**
 * 归一化模型路由对象。
 * @param {any} candidate
 * @returns {{ provider: string, model: string, reasoningEffort?: string } | undefined}
 */
function normalizeRoute(candidate) {
  if (!candidate || typeof candidate !== 'object') return undefined
  const { provider, model, reasoningEffort } = candidate
  if (typeof provider !== 'string' || !provider || typeof model !== 'string' || !model) {
    return undefined
  }
  const route = { provider, model }
  if (typeof reasoningEffort === 'string' && reasoningEffort) {
    route.reasoningEffort = reasoningEffort
  }
  return route
}

/**
 * 安全查找 Cordis 服务。
 * @param {any} ctx
 * @param {string} name
 * @returns {any}
 */
function lookupService(ctx, name) {
  if (!ctx) return undefined
  if (typeof ctx.get === 'function') {
    const found = ctx.get(name)
    if (found !== undefined) return found
  }
  return ctx[name]
}

/**
 * 从活会话的 requestHeader 读取模型路由。
 * @param {any} session
 * @returns {{ provider: string, model: string, reasoningEffort?: string } | undefined}
 */
function routeFromRequestHeader(session) {
  if (typeof session.requestHeader !== 'function') return undefined
  try {
    const hdr = session.requestHeader()
    return normalizeRoute(hdr ? hdr.config : undefined)
  } catch {
    return undefined
  }
}

/**
 * 从 `sessionProjections` 的 `modelSelection` 读取模型路由。
 * @param {any} ctx
 * @param {any} session
 * @returns {{ provider: string, model: string, reasoningEffort?: string } | undefined}
 */
function routeFromProjection(ctx, session) {
  const projections = lookupService(ctx, 'sessionProjections')
  if (typeof projections?.stateOf !== 'function') return undefined
  try {
    const state = projections.stateOf(session, 'modelSelection')
    if (!state) return undefined
    return normalizeRoute(state.pending) ?? normalizeRoute(state.lastUsed)
  } catch {
    return undefined
  }
}

/**
 * 从活会话对象及其投影状态中解析模型路由。
 * @param {any} ctx
 * @param {string | undefined} sessionId
 * @returns {{ provider: string, model: string, reasoningEffort?: string } | undefined}
 */
function resolveSessionRoute(ctx, sessionId) {
  if (!sessionId) return undefined
  const sessions = lookupService(ctx, 'sessions')
  const session = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined
  if (!session) return undefined
  return routeFromRequestHeader(session) ?? routeFromProjection(ctx, session)
}

/**
 * 按优先级解析可用 LLM 路由：
 * 1. 插件显式配置 `configModel`
 * 2. 活会话 `requestHeader().config`
 * 3. `sessionProjections` 的 `modelSelection`（`pending ?? lastUsed`）
 * 4. `agentDefaultModel.currentSelection()`
 *
 * @param {any} ctx Host context
 * @param {string} [sessionId]
 * @param {any} [configModel]
 * @returns {{ provider: string, model: string, reasoningEffort?: string } | undefined}
 */
export function resolveLlmRoute(ctx, sessionId, configModel) {
  const fromConfig = normalizeRoute(configModel)
  if (fromConfig) return fromConfig

  const fromSession = resolveSessionRoute(ctx, sessionId)
  if (fromSession) return fromSession

  try {
    const defaultModel = ctx?.get?.('agentDefaultModel') ?? ctx?.agentDefaultModel
    return normalizeRoute(defaultModel?.currentSelection?.())
  } catch {
    return undefined
  }
}

/**
 * 提取 `finish` chunk 中的失败详情对象。
 * @param {any} chunk
 * @returns {any}
 */
function extractFinishFailure(chunk) {
  if (chunk.failure) return chunk.failure
  if (chunk.reason && typeof chunk.reason === 'object') return chunk.reason.failure
  return undefined
}

/**
 * 检查 `finish` chunk 是否表示失败或中止。
 * 兼容 DSH v4 结构化 `{ kind, failure }` 以及扁平字符串 reason。
 * @param {any} chunk
 */
function assertFinishOk(chunk) {
  const reason = chunk.reason
  const kind = typeof reason === 'string' ? reason : reason ? reason.kind : undefined
  if (kind !== 'error' && kind !== 'aborted') return
  const failure = extractFinishFailure(chunk)
  const err = new Error(failure?.message || kind)
  if (failure?.code) err.code = failure.code
  throw err
}

/**
 * 判断错误是否为 `UNSUPPORTED_REASONING_EFFORT`。
 * @param {any} error
 * @returns {boolean}
 */
function isUnsupportedEffort(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const msg = typeof error?.message === 'string' ? error.message : String(error ?? '')
  return (
    code.includes('UNSUPPORTED_REASONING_EFFORT') || msg.includes('UNSUPPORTED_REASONING_EFFORT')
  )
}

/**
 * 构造传给 `llm.stream()` 的请求参数。
 * @param {any} options
 * @param {boolean} includeEffort
 * @returns {Record<string, any>}
 */
function buildStreamPayload(options, includeEffort) {
  const {
    provider,
    model,
    system,
    prompt,
    maxTokens = 4096,
    signal,
    reasoningEffort = 'off',
  } = options
  return {
    provider,
    model,
    ...(system ? { system } : {}),
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    maxTokens,
    ...(includeEffort && reasoningEffort ? { reasoningEffort } : {}),
    ...(signal ? { signal } : {}),
  }
}

/**
 * 提取文本分片内容。
 * @param {any} chunk
 * @returns {string | undefined}
 */
function textFromChunk(chunk) {
  if (typeof chunk.text === 'string') return chunk.text
  return typeof chunk.delta === 'string' ? chunk.delta : undefined
}

/**
 * 提取 block-end 中的文本块内容。
 * @param {any} chunk
 * @returns {string | undefined}
 */
function textFromBlockEnd(chunk) {
  if (chunk.type !== 'block-end') return undefined
  const block = chunk.block
  return block && block.type === 'text' && typeof block.text === 'string' ? block.text : undefined
}

/**
 * 分类单个流分片。
 * @param {any} chunk
 * @returns {{ kind: 'delta' | 'block' | 'finish' | 'ignore', text?: string }}
 */
function classifyChunk(chunk) {
  if (!chunk || typeof chunk !== 'object') return { kind: 'ignore' }
  if (chunk.type === 'finish') return { kind: 'finish' }
  if (chunk.type === 'text-delta' || chunk.type === 'text') {
    const text = textFromChunk(chunk)
    return text !== undefined ? { kind: 'delta', text } : { kind: 'ignore' }
  }
  const blockText = textFromBlockEnd(chunk)
  return blockText !== undefined ? { kind: 'block', text: blockText } : { kind: 'ignore' }
}

/**
 * 消费一次 `llm.stream()` 异步迭代并返回拼接后的纯文本。
 * @param {AsyncIterable<any>} stream
 * @returns {Promise<string>}
 */
async function collectStreamText(stream) {
  const parts = []
  const fallbackParts = []
  for await (const chunk of stream) {
    const item = classifyChunk(chunk)
    if (item.kind === 'delta') parts.push(item.text)
    else if (item.kind === 'block') fallbackParts.push(item.text)
    else if (item.kind === 'finish') {
      assertFinishOk(chunk)
      break
    }
  }
  return (parts.length > 0 ? parts : fallbackParts).join('').trim()
}

/**
 * 调用 `ctx.get('llm').stream()` 并收集纯文本，零 `@deepseek-ai/dsh-llm` 导入。
 * 若首次调用因 `UNSUPPORTED_REASONING_EFFORT` 失败，自动去掉 `reasoningEffort` 重试一次。
 *
 * @param {any} ctx Host context
 * @param {{ provider: string, model: string, system?: string, prompt: string, maxTokens?: number, signal?: AbortSignal, reasoningEffort?: string | null }} options
 * @returns {Promise<string>}
 */
export async function streamLlmText(ctx, options) {
  const llm = lookupService(ctx, 'llm')
  if (!llm || typeof llm.stream !== 'function') {
    throw new Error('LLM service unavailable')
  }

  const effort = options.reasoningEffort === undefined ? 'off' : options.reasoningEffort
  try {
    const stream = await llm.stream(buildStreamPayload(options, Boolean(effort)))
    return await collectStreamText(stream)
  } catch (error) {
    if (effort && isUnsupportedEffort(error)) {
      const retryStream = await llm.stream(buildStreamPayload(options, false))
      return await collectStreamText(retryStream)
    }
    throw error
  }
}

/**
 * 尝试向宿主 logger 输出警告日志，绝不抛出异常。
 * @param {any} ctx
 * @param {string} message
 * @param {unknown} error
 */
function logStoreWarning(ctx, message, error) {
  try {
    const logger = typeof ctx?.logger === 'function' ? ctx.logger('dsh-session-relay') : ctx?.logger
    logger?.warn?.(message, error)
  } catch {}
}

/**
 * 将磁盘全量快照回填到内存表，跳过启动期间已被同步写入/删除的键。
 * @param {Map<string, Map<string, any>>} tables
 * @param {Set<string>} touched
 * @param {any} snapshot
 */
function hydrateTables(tables, touched, snapshot) {
  const diskTables = snapshot?.tables
  if (!diskTables || typeof diskTables !== 'object') return
  for (const [tableName, records] of Object.entries(diskTables)) {
    if (!records || typeof records !== 'object') continue
    let map = tables.get(tableName)
    if (!map) {
      map = new Map()
      tables.set(tableName, map)
    }
    for (const [key, value] of Object.entries(records)) {
      if (!touched.has(`${tableName}\0${key}`)) {
        map.set(key, value)
      }
    }
  }
}

/**
 * 从宿主 storage 服务查找 JSON KV facet 并打开指定域。
 * @param {any} ctx
 * @param {string} domainName
 * @returns {Promise<any>}
 */
async function openJsonKvUnit(ctx, domainName) {
  const storage = lookupService(ctx, 'storage')
  const jsonBackend = typeof storage?.get === 'function' ? storage.get('json') : undefined
  const kv = jsonBackend ? jsonBackend.kv : undefined
  if (!kv || typeof kv.open !== 'function') return null
  return kv.open({
    name: domainName,
    version: 1,
    tables: [...STORE_TABLES],
    hasGlobal: false,
    layout: 'per-record',
  })
}

/**
 * 打开基于 DSH `storage.get('json').kv.open()` 的持久化存储；
 * 存储服务缺席或打开失败时自动降级为纯内存 Map。
 *
 * 写路径先同步更新内存，再经单条串行写链异步落盘，磁盘错误仅记录不抛出。
 *
 * @param {any} ctx Host context
 * @param {string} [domainName='session_relay']
 * @returns {{ ready: Promise<void>, get: (table: string, key: string) => any, put: (table: string, key: string, value: any) => Promise<void>, delete: (table: string, key: string) => Promise<void>, entries: (table: string) => Array<[string, any]>, mapOf: (table: string) => Map<string, any>, close: () => Promise<void> }}
 */
export function openRelayStore(ctx, domainName = 'session_relay') {
  const tables = new Map(STORE_TABLES.map((name) => [name, new Map()]))
  const touched = new Set()
  let unit = null
  let closing = false
  let closed = false
  let hydrated = false

  const ready = (async () => {
    try {
      const opened = await openJsonKvUnit(ctx, domainName)
      unit = opened
      if (opened && !closing && typeof opened.loadAll === 'function') {
        hydrateTables(tables, touched, await opened.loadAll())
      }
    } catch (error) {
      logStoreWarning(ctx, `[session-relay] storage open failed for ${domainName}`, error)
      unit = null
    } finally {
      hydrated = true
      touched.clear()
    }
  })()

  let writeChain = ready

  function enqueueWrite(label, task) {
    if (closing) return Promise.resolve()
    const next = writeChain.then(async () => {
      if (closed || !unit) return
      try {
        await task(unit)
      } catch (error) {
        logStoreWarning(ctx, `[session-relay] storage ${label} failed`, error)
      }
    })
    writeChain = next
    return next
  }

  function ensureMap(table) {
    let map = tables.get(table)
    if (!map) {
      map = new Map()
      tables.set(table, map)
    }
    return map
  }

  return {
    ready,
    get(table, key) {
      return tables.get(table)?.get(key)
    },
    put(table, key, value) {
      if (!hydrated) touched.add(`${table}\0${key}`)
      ensureMap(table).set(key, value)
      return enqueueWrite(`put(${table}/${key})`, (u) => u.putRecord(table, key, value))
    },
    delete(table, key) {
      if (!hydrated) touched.add(`${table}\0${key}`)
      tables.get(table)?.delete(key)
      return enqueueWrite(`delete(${table}/${key})`, (u) => u.deleteRecord(table, key))
    },
    entries(table) {
      return Array.from(tables.get(table)?.entries() ?? [])
    },
    mapOf(table) {
      return ensureMap(table)
    },
    async close() {
      closing = true
      await writeChain
      closed = true
      const current = unit
      unit = null
      if (current && typeof current.close === 'function') {
        try {
          await current.close()
        } catch (error) {
          logStoreWarning(ctx, '[session-relay] storage close failed', error)
        }
      }
    },
  }
}
