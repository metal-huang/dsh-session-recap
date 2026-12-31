// @ts-check
/**
 * 会话血缘识别、前缀指纹推断、权威标题读取与分叉树构建。
 *
 * 位于 shared 层：零本地相对导入、零平台包依赖。
 *
 * DSH 0.2.2-rc.5 契约：普通用户 fork 具有 `header.isSeeded === true`、
 * `header.origin !== 'subagent'`、`inheritedEventCount > 0`，且省略 `header.parentSession`；
 * 其前 `inheritedEventCount` 条事件与来源父会话完全一致，可借前缀指纹恢复直接父会话。
 *
 * 血缘推断结果显式区分为四态：
 * - `authoritative`：来自会话头 `header.parentSession` 或权威持久化 `explicit` 记录
 * - `exact`：唯一最高层候选父会话命中前缀指纹，或已持久化的确定推断结果
 * - `ambiguous`：多个最高层候选父会话同时匹配前缀指纹（绝不静默误归因）
 * - `unknown`：非分叉、无匹配候选、缺失数据或宿主读取失败（由 `reason` 与 `diagnostics` 区分）
 */

/**
 * @typedef {{ seq?: number, time?: number | string, type?: string, data?: { id?: string } & Record<string, unknown> }} SessionEvent
 * @typedef {{
 *   id?: string,
 *   title?: string,
 *   parentSession?: string,
 *   origin?: string,
 *   isSeeded?: boolean,
 *   createdAt?: number,
 *   inheritedEventCount?: number,
 * }} SessionHeader
 * @typedef {{
 *   id: string,
 *   header?: SessionHeader,
 *   inheritedEventCount?: number,
 *   events?: SessionEvent[],
 * }} SessionSnapInput
 * @typedef {{
 *   id: string,
 *   header: SessionHeader,
 *   inheritedEventCount: number,
 *   events: SessionEvent[],
 * }} SessionLogSnapshot
 * @typedef {{ count: number, first: string, cut: string }} PrefixFingerprint
 * @typedef {'authoritative' | 'exact' | 'ambiguous' | 'unknown'} LineageStatus
 * @typedef {
 *   | 'header_parent_session'
 *   | 'persisted_explicit'
 *   | 'persisted_inferred'
 *   | 'prefix_unique'
 *   | 'multiple_candidates'
 *   | 'not_a_fork'
 *   | 'missing_target'
 *   | 'subagent_excluded'
 *   | 'no_candidates'
 *   | 'no_inherited_events'
 *   | 'insufficient_events'
 *   | 'no_matching_candidate'
 *   | 'target_read_failed'
 *   | 'target_missing'
 *   | 'candidate_read_failed'
 *   | 'candidate_missing'
 *   | 'session_not_found'
 * } LineageReason
 * @typedef {{
 *   status: LineageStatus,
 *   parentId: string | undefined,
 *   candidates: string[],
 *   reason: LineageReason,
 * }} LineageOutcome
 * @typedef {'invalid_id' | 'not_found' | 'host_error' | 'service_unavailable'} ReadFailureReason
 * @typedef {{
 *   code: 'session_read_failed' | 'title_read_failed' | 'title_batch_read_failed' | 'session_list_failed',
 *   source: string,
 *   sessionId?: string,
 *   message: string,
 * }} LineageDiagnostic
 * @typedef {{ title: string, source: { kind?: string } | undefined }} TitleInfo
 * @typedef {{
 *   parentId?: string | null,
 *   parentSession?: string | null,
 *   inheritedEventCount?: number,
 *   source?: string,
 *   status?: LineageStatus,
 *   reason?: LineageReason,
 *   candidates?: string[],
 * }} PersistedLineageRecord
 * @typedef {{
 *   id: string,
 *   title: string,
 *   titleSource: { kind?: string } | undefined,
 *   parentSession: string | undefined,
 *   lineageStatus: LineageStatus,
 *   lineageReason: LineageReason,
 *   lineageCandidates: string[],
 *   isSeeded: boolean,
 *   inheritedEventCount: number,
 *   createdAt: number,
 * }} SessionSummary
 * @typedef {{
 *   id: string,
 *   title: string,
 *   parentSession: string | undefined,
 *   isFork: boolean,
 *   inheritedEventCount: number,
 *   createdAt: number,
 *   depth: number,
 *   children: ForkTreeNode[],
 * }} ForkTreeNode
 * @typedef {{
 *   stamp: string,
 *   inheritedEventCount: number,
 *   status: LineageStatus,
 *   reason: LineageReason,
 *   candidates: string[],
 * }} NegativeCacheEntry
 * @typedef {{ id: string, header: SessionHeader, liveInherited?: number }} RawSessionEntry
 * @typedef {{ id: string, createdAt: number, reason: ReadFailureReason }} FailedReadRecord
 */

/**
 * @template T
 * @typedef {{
 *   ok: true,
 *   value: T,
 *   source: 'query' | 'live',
 *   reason: undefined,
 *   diagnostics: LineageDiagnostic[],
 * } | {
 *   ok: false,
 *   value: undefined,
 *   source: undefined,
 *   reason: ReadFailureReason,
 *   diagnostics: LineageDiagnostic[],
 * }} ReadResult
 */

/**
 * @template T
 * @typedef {{
 *   attempted: boolean,
 *   failed: boolean,
 *   value: T | undefined,
 *   diagnostic: LineageDiagnostic | undefined,
 * }} ProbeResult
 */

const DEFAULT_CONCURRENCY = 6

/** @type {WeakMap<object, Map<string, NegativeCacheEntry>>} */
const NEGATIVE_INFERENCE_CACHE = new WeakMap()

/**
 * 提取错误文本，供结构化诊断记录使用。
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
  if (error instanceof Error) return error.message || error.name
  return String(error ?? 'unknown error')
}

/**
 * 计算单条事件的稳定签名。
 * @param {SessionEvent | undefined} event
 * @returns {string}
 */
function eventSig(event) {
  return `${event?.seq}:${event?.time ?? ''}:${event?.type ?? ''}:${event?.data?.id ?? ''}`
}

/**
 * 判断一条会话是否属于普通用户分叉（排除 subagent）。
 * @param {SessionHeader | null | undefined} header 会话头
 * @param {number} [inheritedEventCount=0] 继承事件数
 * @returns {boolean}
 */
export function isOrdinaryFork(header, inheritedEventCount = 0) {
  if (header?.origin === 'subagent') return false
  const inherited = typeof inheritedEventCount === 'number' && inheritedEventCount > 0
  return Boolean(header?.parentSession) || (header?.isSeeded === true && inherited) || inherited
}

/**
 * 为继承前缀构造指纹（首条事件 + 切点末条事件）。
 * @param {SessionEvent[] | undefined} events 事件数组
 * @param {number | undefined} inheritedEventCount 继承事件数
 * @returns {PrefixFingerprint | undefined}
 */
export function prefixFingerprint(events, inheritedEventCount) {
  if (
    !Array.isArray(events) ||
    typeof inheritedEventCount !== 'number' ||
    inheritedEventCount <= 0 ||
    events.length < inheritedEventCount
  ) {
    return undefined
  }
  return {
    count: inheritedEventCount,
    first: eventSig(events[0]),
    cut: eventSig(events[inheritedEventCount - 1]),
  }
}

/**
 * 判断候选父会话的事件前缀是否与给定指纹一致。
 * @param {SessionEvent[] | undefined} parentEvents 候选父会话事件数组
 * @param {PrefixFingerprint | undefined} fp 前缀指纹
 * @returns {boolean}
 */
export function matchesPrefix(parentEvents, fp) {
  if (!fp || fp.count <= 0 || !Array.isArray(parentEvents) || parentEvents.length < fp.count) {
    return false
  }
  return eventSig(parentEvents[0]) === fp.first && eventSig(parentEvents[fp.count - 1]) === fp.cut
}

/**
 * 读取快照创建时间。
 * @param {SessionSnapInput | null | undefined} snap
 * @param {number} [fallback=0]
 * @returns {number}
 */
function createdAtOf(snap, fallback = 0) {
  const header = snap?.header
  return header && typeof header.createdAt === 'number' ? header.createdAt : fallback
}

/**
 * 读取快照继承事件数。
 * @param {SessionSnapInput | null | undefined} snap
 * @returns {number}
 */
function inheritedCountOf(snap) {
  return snap && typeof snap.inheritedEventCount === 'number' ? snap.inheritedEventCount : 0
}

/**
 * 确定性排序候选父会话（按 `createdAt` 升序，同时间按 `id` 字典序）。
 * @param {SessionSnapInput} a
 * @param {SessionSnapInput} b
 * @returns {number}
 */
function compareCandidates(a, b) {
  const ta = createdAtOf(a, 0)
  const tb = createdAtOf(b, 0)
  if (ta !== tb) return ta - tb
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * 判断候选快照是否可作为目标快照的父会话。
 * 候选必须满足 `inheritedEventCount < target.inheritedEventCount`（同切点兄弟不包含切点自有事件，排除）。
 * @param {SessionSnapInput | null | undefined} candidate
 * @param {SessionSnapInput} targetSnap
 * @param {PrefixFingerprint} fp
 * @returns {candidate is SessionSnapInput}
 */
function isCandidateParent(candidate, targetSnap, fp) {
  if (!candidate || candidate.id === targetSnap.id) return false
  if (candidate.header?.origin === 'subagent') return false
  if (inheritedCountOf(candidate) >= fp.count) return false
  if (createdAtOf(candidate, 0) > createdAtOf(targetSnap, Infinity)) return false
  return matchesPrefix(candidate.events, fp)
}

/**
 * 构造无父会话的推断结果对象。
 * @param {'ambiguous' | 'unknown'} status
 * @param {LineageReason} reason
 * @param {string[]} [candidates=[]]
 * @returns {LineageOutcome}
 */
function unresolvedOutcome(status, reason, candidates = []) {
  return { status, parentId: undefined, candidates, reason }
}

/**
 * 从所有前缀匹配的候选中筛选最高 `inheritedEventCount` 层；
 * 仅当最高层存在唯一候选时返回 `exact`，多个并列候选时诚实返回 `ambiguous`。
 * @param {SessionSnapInput} targetSnap
 * @param {SessionSnapInput[]} candidateSnaps
 * @param {PrefixFingerprint} fp
 * @returns {LineageOutcome}
 */
function resolveMatchedCandidates(targetSnap, candidateSnaps, fp) {
  let maxInherited = -1
  /** @type {SessionSnapInput[]} */
  let topTier = []
  for (const candidate of candidateSnaps) {
    if (!isCandidateParent(candidate, targetSnap, fp)) continue
    const count = inheritedCountOf(candidate)
    if (count > maxInherited) {
      maxInherited = count
      topTier = [candidate]
    } else if (count === maxInherited) {
      topTier.push(candidate)
    }
  }
  if (topTier.length === 0) return unresolvedOutcome('unknown', 'no_matching_candidate')
  topTier.sort(compareCandidates)
  if (topTier.length === 1) {
    return {
      status: 'exact',
      parentId: topTier[0].id,
      candidates: [topTier[0].id],
      reason: 'prefix_unique',
    }
  }
  return unresolvedOutcome(
    'ambiguous',
    'multiple_candidates',
    topTier.map((c) => c.id),
  )
}

/**
 * 为普通 fork 会话推断直接父会话并返回显式四态结果（`authoritative` / `exact` / `ambiguous` / `unknown`）。
 *
 * 离线仅凭日志的回退推断要求 `candidate.inheritedEventCount < fp.count`；
 * 当最高层候选并列超过 1 个时，返回 `ambiguous` 且 `parentId` 为 `undefined`，绝不静默误归因。
 *
 * @param {SessionSnapInput | null | undefined} targetSnap
 * @param {SessionSnapInput[] | undefined} candidateSnaps
 * @returns {LineageOutcome}
 */
export function inferParent(targetSnap, candidateSnaps) {
  if (!targetSnap) return unresolvedOutcome('unknown', 'missing_target')
  const header = targetSnap.header
  if (header?.origin === 'subagent') return unresolvedOutcome('unknown', 'subagent_excluded')
  if (typeof header?.parentSession === 'string' && header.parentSession) {
    return {
      status: 'authoritative',
      parentId: header.parentSession,
      candidates: [header.parentSession],
      reason: 'header_parent_session',
    }
  }
  if (!Array.isArray(candidateSnaps)) return unresolvedOutcome('unknown', 'no_candidates')

  const inherited = inheritedCountOf(targetSnap)
  if (inherited <= 0) return unresolvedOutcome('unknown', 'no_inherited_events')
  const fp = prefixFingerprint(targetSnap.events, inherited)
  if (!fp) return unresolvedOutcome('unknown', 'insufficient_events')
  return resolveMatchedCandidates(targetSnap, candidateSnaps, fp)
}

/**
 * 为普通 fork 会话推断直接父会话 id（仅在 `authoritative` 或 `exact` 时返回 id，歧义/未知返回 `undefined`）。
 *
 * @param {SessionSnapInput | null | undefined} targetSnap
 * @param {SessionSnapInput[] | undefined} candidateSnaps
 * @returns {string | undefined}
 */
export function inferParentId(targetSnap, candidateSnaps) {
  return inferParent(targetSnap, candidateSnaps).parentId
}

/**
 * 安全获取 Cordis 服务。
 * @param {any} ctx
 * @param {string} name
 * @returns {any}
 */
function getService(ctx, name) {
  return ctx?.get?.(name) ?? ctx?.[name]
}

/**
 * 组合两次主/备读取探针的结果与结构化诊断，区分缺失、服务不可用与宿主错误。
 * @template T
 * @param {ProbeResult<T>} primary
 * @param {ProbeResult<T>} fallback
 * @returns {ReadResult<T>}
 */
function combineReadProbes(primary, fallback) {
  /** @type {LineageDiagnostic[]} */
  const diagnostics = []
  if (primary.diagnostic) diagnostics.push(primary.diagnostic)
  if (fallback.diagnostic) diagnostics.push(fallback.diagnostic)

  if (primary.value !== undefined) {
    return { ok: true, value: primary.value, source: 'query', reason: undefined, diagnostics }
  }
  if (fallback.value !== undefined) {
    return { ok: true, value: fallback.value, source: 'live', reason: undefined, diagnostics }
  }
  const reason =
    primary.failed || fallback.failed
      ? 'host_error'
      : primary.attempted || fallback.attempted
        ? 'not_found'
        : 'service_unavailable'
  return { ok: false, value: undefined, source: undefined, reason, diagnostics }
}

/**
 * 构造未尝试读取的探针结果（宿主服务缺失）。
 * @template T
 * @returns {ProbeResult<T>}
 */
function unattemptedProbe() {
  return { attempted: false, failed: false, value: undefined, diagnostic: undefined }
}

/**
 * 构造已尝试但明确未找到目标的探针结果。
 * @template T
 * @returns {ProbeResult<T>}
 */
function missingProbe() {
  return { attempted: true, failed: false, value: undefined, diagnostic: undefined }
}

/**
 * 构造无异常探针结果（命中值或明确缺失）。
 * @template T
 * @param {T | undefined} value
 * @returns {ProbeResult<T>}
 */
function okProbe(value) {
  return { attempted: true, failed: false, value, diagnostic: undefined }
}

/**
 * 构造宿主异常探针结果。
 * @template T
 * @param {LineageDiagnostic['code']} code
 * @param {string} source
 * @param {string} sessionId
 * @param {unknown} error
 * @returns {ProbeResult<T>}
 */
function failedProbe(code, source, sessionId, error) {
  return {
    attempted: true,
    failed: true,
    value: undefined,
    diagnostic: { code, source, sessionId, message: errorMessage(error) },
  }
}

/**
 * 归一化标题服务返回为 `{ title, source }`。
 * @param {any} res
 * @returns {TitleInfo | undefined}
 */
function toTitleInfo(res) {
  return typeof res?.title === 'string' ? { title: res.title, source: res.source } : undefined
}

/**
 * 尝试通过 `sessionQuery.readSession` 读取快照并保留失败诊断。
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {Promise<ProbeResult<SessionLogSnapshot>>}
 */
async function probeLogFromQuery(ctx, sessionId) {
  const query = getService(ctx, 'sessionQuery')
  if (typeof query?.readSession !== 'function') return unattemptedProbe()
  try {
    const snap = await query.readSession(sessionId)
    if (!snap) return missingProbe()
    return okProbe({
      id: sessionId,
      header: snap.session ?? snap.header ?? {},
      inheritedEventCount:
        typeof snap.inheritedEventCount === 'number' ? snap.inheritedEventCount : 0,
      events: Array.isArray(snap.events) ? snap.events : [],
    })
  } catch (error) {
    return failedProbe('session_read_failed', 'sessionQuery.readSession', sessionId, error)
  }
}

/**
 * 回退从活会话 `ctx.sessions.get` 读取快照并保留失败诊断。
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {ProbeResult<SessionLogSnapshot>}
 */
function probeLogFromLive(ctx, sessionId) {
  const sessions = getService(ctx, 'sessions')
  if (typeof sessions?.get !== 'function') return unattemptedProbe()
  try {
    const live = sessions.get(sessionId)
    if (!live) return missingProbe()
    const header = live.header ?? {}
    const inheritedEventCount =
      typeof live.inheritedEventCount === 'number'
        ? live.inheritedEventCount
        : (header.inheritedEventCount ?? 0)
    const rawEvents =
      typeof live.snapshotEvents === 'function' ? [...live.snapshotEvents()] : live.events
    return okProbe({
      id: sessionId,
      header,
      inheritedEventCount,
      events: Array.isArray(rawEvents) ? rawEvents : [],
    })
  } catch (error) {
    return failedProbe('session_read_failed', 'sessions.get', sessionId, error)
  }
}

/**
 * 读取会话完整日志快照并返回结构化结果（区分命中、缺失、服务缺席与宿主读取失败）。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @returns {Promise<ReadResult<SessionLogSnapshot>>}
 */
export async function readSessionLogResult(ctx, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) {
    return {
      ok: false,
      value: undefined,
      source: undefined,
      reason: 'invalid_id',
      diagnostics: [],
    }
  }
  const primary = await probeLogFromQuery(ctx, sessionId)
  if (primary.value !== undefined) {
    return { ok: true, value: primary.value, source: 'query', reason: undefined, diagnostics: [] }
  }
  const fallback = probeLogFromLive(ctx, sessionId)
  return combineReadProbes(primary, fallback)
}

/**
 * 读取会话完整日志快照：优先 `sessionQuery.readSession`，回退到活会话 `ctx.sessions.get`。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @returns {Promise<SessionLogSnapshot | undefined>}
 */
export async function readSessionLog(ctx, sessionId) {
  return (await readSessionLogResult(ctx, sessionId)).value
}

/**
 * 从 `sessionQuery.readTitle` 读取权威标题并保留失败诊断。
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {Promise<ProbeResult<TitleInfo>>}
 */
async function probeTitleFromQuery(ctx, sessionId) {
  const query = getService(ctx, 'sessionQuery')
  if (typeof query?.readTitle !== 'function') return unattemptedProbe()
  try {
    return okProbe(toTitleInfo(await query.readTitle(sessionId)))
  } catch (error) {
    return failedProbe('title_read_failed', 'sessionQuery.readTitle', sessionId, error)
  }
}

/**
 * 从活会话的 `sessionTitle.get` 读取权威标题并保留失败诊断。
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {ProbeResult<TitleInfo>}
 */
function probeTitleFromLive(ctx, sessionId) {
  const sessions = getService(ctx, 'sessions')
  const titleService = getService(ctx, 'sessionTitle')
  if (typeof sessions?.get !== 'function' || typeof titleService?.get !== 'function') {
    return unattemptedProbe()
  }
  try {
    const live = sessions.get(sessionId)
    return okProbe(live ? toTitleInfo(titleService.get(live)) : undefined)
  } catch (error) {
    return failedProbe('title_read_failed', 'sessionTitle.get', sessionId, error)
  }
}

/**
 * 读取权威标题并返回结构化结果（永不读取侧栏 `displayTitle`）。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @returns {Promise<ReadResult<TitleInfo>>}
 */
export async function readAuthoritativeTitleResult(ctx, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) {
    return {
      ok: false,
      value: undefined,
      source: undefined,
      reason: 'invalid_id',
      diagnostics: [],
    }
  }
  const primary = await probeTitleFromQuery(ctx, sessionId)
  if (primary.value !== undefined) {
    return { ok: true, value: primary.value, source: 'query', reason: undefined, diagnostics: [] }
  }
  const fallback = probeTitleFromLive(ctx, sessionId)
  return combineReadProbes(primary, fallback)
}

/**
 * 读取权威标题：优先 `sessionQuery.readTitle`，回退到 `sessionTitle.get(live)`。
 * 永不读取侧栏 `displayTitle`。
 *
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @returns {Promise<TitleInfo | undefined>}
 */
export async function readAuthoritativeTitle(ctx, sessionId) {
  return (await readAuthoritativeTitleResult(ctx, sessionId)).value
}

/**
 * 受限并发异步映射工具。
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
async function mapWithLimit(items, limit, worker) {
  /** @type {R[]} */
  const results = new Array(items.length)
  let nextIndex = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex
      nextIndex += 1
      results[idx] = await worker(items[idx])
    }
  })
  await Promise.all(runners)
  return results
}

/**
 * 归一化单条原始会话记录（排除 subagent）。
 * @param {any} rec
 * @returns {RawSessionEntry | undefined}
 */
function normalizeRawRecord(rec) {
  const header = rec?.header ?? {}
  const id = typeof header.id === 'string' ? header.id : rec?.id
  if (typeof id !== 'string' || !id || header.origin === 'subagent') return undefined
  const liveInherited =
    typeof rec?.inheritedEventCount === 'number' ? rec.inheritedEventCount : undefined
  return { id, header, liveInherited }
}

/**
 * 尝试通过 `sessions.list()` 读取活会话列表，失败时写入诊断。
 * @param {any} ctx
 * @param {LineageDiagnostic[]} diagnostics
 * @returns {any[] | undefined}
 */
function listLiveRecords(ctx, diagnostics) {
  const sessions = getService(ctx, 'sessions')
  if (typeof sessions?.list !== 'function') return undefined
  try {
    return sessions.list()
  } catch (error) {
    diagnostics.push({
      code: 'session_list_failed',
      source: 'sessions.list',
      message: errorMessage(error),
    })
    return undefined
  }
}

/**
 * 列出原始非 subagent 会话条目并收集宿主读取诊断。
 * @param {any} ctx
 * @param {LineageDiagnostic[]} diagnostics
 * @returns {Promise<RawSessionEntry[]>}
 */
async function listRawEntries(ctx, diagnostics) {
  const query = getService(ctx, 'sessionQuery')
  let records
  if (typeof query?.listSessions === 'function') {
    try {
      records = await query.listSessions()
    } catch (error) {
      diagnostics.push({
        code: 'session_list_failed',
        source: 'sessionQuery.listSessions',
        message: errorMessage(error),
      })
    }
  }
  if (!Array.isArray(records)) records = listLiveRecords(ctx, diagnostics)
  if (!Array.isArray(records)) return []
  return records.map(normalizeRawRecord).filter(
    /** @returns {item is RawSessionEntry} */
    (item) => Boolean(item),
  )
}

/**
 * 从单条 `readTitleSnapshots` 结果中提取 `{ title, source }`。
 * @param {any} result
 * @returns {TitleInfo | undefined}
 */
function parseTitleObservation(result) {
  if (result?.status !== 'fulfilled') return undefined
  const raw = result.value?.title
  if (typeof raw === 'string') return { title: raw, source: result.value?.source }
  if (raw && typeof raw.title === 'string') return { title: raw.title, source: raw.source }
  return undefined
}

/**
 * 处理单条 `readTitleSnapshots` 返回项并写入标题映射或诊断数组。
 * @param {any} r
 * @param {Map<string, TitleInfo>} map
 * @param {LineageDiagnostic[]} diagnostics
 */
function applyTitleSnapshotItem(r, map, diagnostics) {
  if (r?.status === 'rejected') {
    diagnostics.push({
      code: 'title_read_failed',
      source: 'sessionQuery.readTitleSnapshots',
      sessionId: typeof r.sessionId === 'string' ? r.sessionId : undefined,
      message: errorMessage(r.reason),
    })
    return
  }
  const parsed = parseTitleObservation(r)
  if (parsed && typeof r.sessionId === 'string') map.set(r.sessionId, parsed)
}

/**
 * 尝试通过 `sessionQuery.readTitleSnapshots` 批量获取标题并收集失败诊断。
 * @param {any} ctx
 * @param {string[]} ids
 * @param {LineageDiagnostic[]} diagnostics
 * @returns {Promise<Map<string, TitleInfo> | undefined>}
 */
async function readTitleBatchFromQuery(ctx, ids, diagnostics) {
  const query = getService(ctx, 'sessionQuery')
  if (typeof query?.readTitleSnapshots !== 'function') return undefined
  try {
    const results = await query.readTitleSnapshots(ids)
    if (!Array.isArray(results)) return undefined
    /** @type {Map<string, TitleInfo>} */
    const map = new Map()
    for (const r of results) applyTitleSnapshotItem(r, map, diagnostics)
    return map
  } catch (error) {
    diagnostics.push({
      code: 'title_batch_read_failed',
      source: 'sessionQuery.readTitleSnapshots',
      message: errorMessage(error),
    })
    return undefined
  }
}

/**
 * 批量读取会话权威标题并收集宿主读取诊断。
 * @param {any} ctx
 * @param {string[]} ids
 * @param {LineageDiagnostic[]} diagnostics
 * @returns {Promise<Map<string, TitleInfo>>}
 */
async function batchReadTitles(ctx, ids, diagnostics) {
  if (ids.length === 0) return new Map()
  const fromBatch = await readTitleBatchFromQuery(ctx, ids, diagnostics)
  if (fromBatch) return fromBatch

  /** @type {Map<string, TitleInfo>} */
  const map = new Map()
  const resolved = await mapWithLimit(ids, DEFAULT_CONCURRENCY, async (id) => ({
    id,
    result: await readAuthoritativeTitleResult(ctx, id),
  }))
  for (const item of resolved) {
    if (item.result.diagnostics.length > 0) diagnostics.push(...item.result.diagnostics)
    if (item.result.ok) map.set(item.id, item.result.value)
  }
  return map
}

/**
 * 基于当前非 subagent 会话集合计算轻量语料指纹（数量 + 最大时间戳 + 排序 id 哈希）。
 * @param {Array<{ id: string, createdAt: number }>} summaries
 * @returns {string}
 */
function computeCorpusStamp(summaries) {
  const keys = summaries.map((s) => `${s.id}:${s.createdAt}`).sort()
  let maxCreatedAt = 0
  for (const s of summaries) {
    if (s.createdAt > maxCreatedAt) maxCreatedAt = s.createdAt
  }
  let hash = 2166136261
  for (const key of keys) {
    for (let i = 0; i < key.length; i += 1) {
      hash ^= key.charCodeAt(i)
      hash = Math.imul(hash, 16777619)
    }
  }
  return `${summaries.length}:${maxCreatedAt}:${(hash >>> 0).toString(16)}`
}

/**
 * 获取或初始化指定 ctx 的负向推断缓存。
 * @param {unknown} ctx
 * @returns {Map<string, NegativeCacheEntry> | undefined}
 */
function getNegativeCache(ctx) {
  if (!ctx || typeof ctx !== 'object') return undefined
  let cache = NEGATIVE_INFERENCE_CACHE.get(ctx)
  if (!cache) {
    cache = new Map()
    NEGATIVE_INFERENCE_CACHE.set(ctx, cache)
  }
  return cache
}

/**
 * 清除指定 ctx 的孤儿/歧义 fork 负向推断缓存。
 * @param {unknown} ctx Host context
 */
export function clearInferenceCache(ctx) {
  if (ctx && typeof ctx === 'object') {
    NEGATIVE_INFERENCE_CACHE.delete(ctx)
  }
}

/**
 * 筛选需要本轮执行父会话推断的 seeded 会话，跳过在当前语料指纹下已确认结果的条目并恢复其状态。
 * @param {SessionSummary[]} summaries
 * @param {Map<string, NegativeCacheEntry> | undefined} negCache
 * @param {string} stamp
 * @returns {SessionSummary[]}
 */
function filterInferenceTargets(summaries, negCache, stamp) {
  /** @type {SessionSummary[]} */
  const targets = []
  for (const item of summaries) {
    if (!item.isSeeded || item.parentSession) continue
    const cached = negCache?.get(item.id)
    if (cached && cached.stamp === stamp) {
      if (item.inheritedEventCount === 0 && cached.inheritedEventCount > 0) {
        item.inheritedEventCount = cached.inheritedEventCount
      }
      item.lineageStatus = cached.status
      item.lineageReason = cached.reason
      item.lineageCandidates = [...cached.candidates]
      continue
    }
    targets.push(item)
  }
  return targets
}

/**
 * 检查是否存在早于或等于目标创建时间的候选日志读取失败，并区分宿主错误与缺失数据。
 * @param {FailedReadRecord[]} failedReads
 * @param {{ id: string, createdAt: number }} item
 * @returns {LineageReason | undefined}
 */
function incompleteCandidatesReason(failedReads, item) {
  const blocking = failedReads.filter((s) => s.id !== item.id && s.createdAt <= item.createdAt)
  if (blocking.length === 0) return undefined
  return blocking.some((s) => s.reason === 'host_error')
    ? 'candidate_read_failed'
    : 'candidate_missing'
}

/**
 * 将推断结果写回单条摘要并更新负向缓存（候选不完整或读取失败时绝不写入负向缓存）。
 * @param {SessionSummary} item
 * @param {SessionLogSnapshot[]} snaps
 * @param {{
 *   snapById: Map<string, SessionLogSnapshot>,
 *   readResultsById: Map<string, ReadResult<SessionLogSnapshot>>,
 *   negCache: Map<string, NegativeCacheEntry> | undefined,
 *   stamp: string,
 *   failedReads: FailedReadRecord[],
 * }} state
 */
function applyInferredParentForItem(item, snaps, state) {
  const snap = state.snapById.get(item.id)
  if (!snap) {
    const readRes = state.readResultsById.get(item.id)
    item.lineageStatus = 'unknown'
    item.lineageReason =
      readRes && !readRes.ok && readRes.reason === 'host_error'
        ? 'target_read_failed'
        : 'target_missing'
    item.lineageCandidates = []
    return
  }

  item.inheritedEventCount = snap.inheritedEventCount
  const blockedReason = incompleteCandidatesReason(state.failedReads, item)
  if (blockedReason) {
    item.lineageStatus = 'unknown'
    item.lineageReason = blockedReason
    item.lineageCandidates = []
    return
  }

  const outcome = inferParent(snap, snaps)
  item.lineageStatus = outcome.status
  item.lineageReason = outcome.reason
  item.lineageCandidates = [...outcome.candidates]
  if (outcome.parentId) {
    item.parentSession = outcome.parentId
    state.negCache?.delete(item.id)
  } else {
    state.negCache?.set(item.id, {
      stamp: state.stamp,
      inheritedEventCount: snap.inheritedEventCount,
      status: outcome.status,
      reason: outcome.reason,
      candidates: [...outcome.candidates],
    })
  }
}

/**
 * 为缺失 `parentSession` 的 seeded 会话按需读取日志并推断直接父会话。
 * 同一语料指纹下已判定无法解析或歧义的 fork 命中负向缓存，避免重复全量扫描；
 * 若候选日志存在读取失败或缺失，则跳过推断与负向缓存以防止误选较远祖先并在恢复后自动重试。
 * @param {any} ctx
 * @param {SessionSummary[]} summaries
 * @param {LineageDiagnostic[]} diagnostics
 * @returns {Promise<void>}
 */
async function recoverMissingParents(ctx, summaries, diagnostics) {
  if (!summaries.some((s) => s.isSeeded && !s.parentSession)) return

  const stamp = computeCorpusStamp(summaries)
  const negCache = getNegativeCache(ctx)
  const needInference = filterInferenceTargets(summaries, negCache, stamp)
  if (needInference.length === 0) return

  let maxTargetTime = 0
  /** @type {Set<string>} */
  const targetIds = new Set()
  for (const item of needInference) {
    targetIds.add(item.id)
    if (item.createdAt > maxTargetTime) maxTargetTime = item.createdAt
  }
  const toRead = summaries.filter((s) => targetIds.has(s.id) || s.createdAt <= maxTargetTime)
  const readResults = await mapWithLimit(toRead, DEFAULT_CONCURRENCY, (s) =>
    readSessionLogResult(ctx, s.id),
  )

  /** @type {SessionLogSnapshot[]} */
  const snaps = []
  /** @type {Map<string, SessionLogSnapshot>} */
  const snapById = new Map()
  /** @type {Map<string, ReadResult<SessionLogSnapshot>>} */
  const readResultsById = new Map()
  /** @type {FailedReadRecord[]} */
  const failedReads = []

  for (let i = 0; i < toRead.length; i += 1) {
    const summary = toRead[i]
    const res = readResults[i]
    readResultsById.set(summary.id, res)
    if (res.diagnostics.length > 0) diagnostics.push(...res.diagnostics)
    if (res.ok) {
      snaps.push(res.value)
      snapById.set(summary.id, res.value)
    } else {
      failedReads.push({ id: summary.id, createdAt: summary.createdAt, reason: res.reason })
    }
  }

  const state = { snapById, readResultsById, negCache, stamp, failedReads }
  for (const item of needInference) {
    applyInferredParentForItem(item, snaps, state)
  }
}

/**
 * 从持久化血缘记录构造已知父会话状态。
 * @param {PersistedLineageRecord | undefined} saved
 * @returns {{
 *   parentSession: string,
 *   lineageStatus: LineageStatus,
 *   lineageReason: LineageReason,
 *   lineageCandidates: string[],
 * } | undefined}
 */
function persistedLineageState(saved) {
  if (!saved) return undefined
  const parent = saved.parentId || saved.parentSession
  if (typeof parent !== 'string' || !parent) return undefined
  const isAuth = saved.source === 'explicit' || saved.source === 'authoritative'
  return {
    parentSession: parent,
    lineageStatus: isAuth ? 'authoritative' : 'exact',
    lineageReason: isAuth ? 'persisted_explicit' : 'persisted_inferred',
    lineageCandidates: [parent],
  }
}

/**
 * 解析会话摘要的已知父会话与初始血缘状态。
 * @param {SessionHeader} header
 * @param {PersistedLineageRecord | undefined} saved
 * @returns {{
 *   parentSession: string | undefined,
 *   lineageStatus: LineageStatus,
 *   lineageReason: LineageReason,
 *   lineageCandidates: string[],
 * }}
 */
function resolveKnownLineage(header, saved) {
  if (typeof header.parentSession === 'string' && header.parentSession) {
    return {
      parentSession: header.parentSession,
      lineageStatus: 'authoritative',
      lineageReason: 'header_parent_session',
      lineageCandidates: [header.parentSession],
    }
  }
  const fromSaved = persistedLineageState(saved)
  if (fromSaved) return fromSaved
  return {
    parentSession: undefined,
    lineageStatus: 'unknown',
    lineageReason: header.isSeeded ? 'no_matching_candidate' : 'not_a_fork',
    lineageCandidates: [],
  }
}

/**
 * 解析会话摘要的已知继承事件数。
 * @param {RawSessionEntry} entry
 * @param {PersistedLineageRecord | undefined} saved
 * @returns {number}
 */
function resolveInheritedCount(entry, saved) {
  if (typeof entry.liveInherited === 'number') return entry.liveInherited
  if (saved && typeof saved.inheritedEventCount === 'number') return saved.inheritedEventCount
  return entry.header.inheritedEventCount ?? 0
}

/**
 * 将单条原始记录与持久化血缘/权威标题组装为会话摘要。
 * @param {RawSessionEntry} entry
 * @param {TitleInfo | undefined} titleInfo
 * @param {PersistedLineageRecord | undefined} saved
 * @returns {SessionSummary}
 */
function buildSummaryEntry(entry, titleInfo, saved) {
  const header = entry.header
  const lineage = resolveKnownLineage(header, saved)
  return {
    id: entry.id,
    title: titleInfo ? titleInfo.title : '',
    titleSource: titleInfo ? titleInfo.source : undefined,
    parentSession: lineage.parentSession,
    lineageStatus: lineage.lineageStatus,
    lineageReason: lineage.lineageReason,
    lineageCandidates: lineage.lineageCandidates,
    isSeeded: Boolean(header.isSeeded),
    inheritedEventCount: resolveInheritedCount(entry, saved),
    createdAt: header.createdAt ?? 0,
  }
}

/**
 * 列出全部非 subagent 会话摘要及宿主读取诊断信息。
 * @param {any} ctx Host context
 * @param {Map<string, PersistedLineageRecord>} [persistedLineage] 持久化血缘表
 * @returns {Promise<{ summaries: SessionSummary[], diagnostics: LineageDiagnostic[] }>}
 */
export async function listSessionSummariesDetailed(ctx, persistedLineage = new Map()) {
  /** @type {LineageDiagnostic[]} */
  const diagnostics = []
  const entries = await listRawEntries(ctx, diagnostics)
  if (entries.length === 0) return { summaries: [], diagnostics }

  const titles = await batchReadTitles(
    ctx,
    entries.map((e) => e.id),
    diagnostics,
  )

  const summaries = entries.map((e) => {
    const saved =
      persistedLineage && typeof persistedLineage.get === 'function'
        ? persistedLineage.get(e.id)
        : undefined
    return buildSummaryEntry(e, titles.get(e.id), saved)
  })

  await recoverMissingParents(ctx, summaries, diagnostics)
  return { summaries, diagnostics }
}

/**
 * 列出全部非 subagent 会话摘要，含权威标题与推断后的父会话关系。
 * @param {any} ctx Host context
 * @param {Map<string, PersistedLineageRecord>} [persistedLineage] 持久化血缘表
 * @returns {Promise<SessionSummary[]>}
 */
export async function listSessionSummaries(ctx, persistedLineage = new Map()) {
  return (await listSessionSummariesDetailed(ctx, persistedLineage)).summaries
}

/**
 * 确定性节点排序：按 `createdAt` 升序，同时间按 `id` 字典序。
 * @param {{ createdAt: number, id: string }} a
 * @param {{ createdAt: number, id: string }} b
 * @returns {number}
 */
function compareNodes(a, b) {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * 追踪从某节点出发的父链，若命中环则返回环上最早节点 id。
 * @param {ForkTreeNode} start
 * @param {Map<string, ForkTreeNode>} byId
 * @param {Map<string, number>} state
 * @returns {string | undefined}
 */
function traceCycleBreak(start, byId, state) {
  /** @type {ForkTreeNode[]} */
  const path = []
  /** @type {Map<string, number>} */
  const indexInPath = new Map()
  /** @type {ForkTreeNode | undefined} */
  let cur = start
  while (cur && !state.has(cur.id)) {
    state.set(cur.id, 1)
    indexInPath.set(cur.id, path.length)
    path.push(cur)
    /** @type {string | undefined} */
    const pid = cur.parentSession
    cur = pid && pid !== cur.id ? byId.get(pid) : undefined
  }

  let breakId
  const cycleStart = cur ? indexInPath.get(cur.id) : undefined
  if (cur && state.get(cur.id) === 1 && cycleStart !== undefined) {
    const cycle = path.slice(cycleStart)
    const earliest = cycle.reduce((best, node) => (compareNodes(node, best) < 0 ? node : best))
    breakId = earliest.id
  }
  for (const node of path) state.set(node.id, 2)
  return breakId
}

/**
 * 找出所有环中需要提升为根的节点集合，防止孤立环整块丢失或死循环。
 * @param {Map<string, ForkTreeNode>} byId
 * @returns {Set<string>}
 */
function findCycleBreaks(byId) {
  /** @type {Set<string>} */
  const breaks = new Set()
  /** @type {Map<string, number>} */
  const state = new Map()
  for (const node of byId.values()) {
    if (state.has(node.id)) continue
    const breakId = traceCycleBreak(node, byId, state)
    if (breakId) breaks.add(breakId)
  }
  return breaks
}

/**
 * 安全赋值每个节点的嵌套深度（带 visited 防环）。
 * @param {ForkTreeNode} node
 * @param {number} depth
 * @param {Set<string>} visited
 */
function assignDepth(node, depth, visited) {
  if (visited.has(node.id)) return
  visited.add(node.id)
  node.depth = depth
  node.children.sort(compareNodes)
  for (const child of node.children) {
    assignDepth(child, depth + 1, visited)
  }
}

/**
 * 从会话摘要构造树节点索引表。
 * @param {Array<Partial<SessionSummary> & { id?: string }>} summaries
 * @returns {Map<string, ForkTreeNode>}
 */
function createTreeNodes(summaries) {
  /** @type {Map<string, ForkTreeNode>} */
  const byId = new Map()
  for (const s of summaries) {
    if (!s || typeof s.id !== 'string') continue
    const inheritedEventCount = s.inheritedEventCount ?? 0
    byId.set(s.id, {
      id: s.id,
      title: s.title ?? '',
      parentSession: s.parentSession,
      isFork: Boolean(s.parentSession || s.isSeeded || inheritedEventCount > 0),
      inheritedEventCount,
      createdAt: s.createdAt ?? 0,
      depth: 0,
      children: [],
    })
  }
  return byId
}

/**
 * 从会话摘要列表构建防环分叉森林。
 * @param {Array<Partial<SessionSummary> & { id?: string }>} summaries
 * @returns {ForkTreeNode[]}
 */
export function buildForkTree(summaries) {
  if (!Array.isArray(summaries)) return []

  const byId = createTreeNodes(summaries)
  const cycleBreaks = findCycleBreaks(byId)
  /** @type {ForkTreeNode[]} */
  const roots = []
  for (const node of byId.values()) {
    const pid = node.parentSession
    const parentNode = pid && pid !== node.id && !cycleBreaks.has(node.id) ? byId.get(pid) : null
    if (parentNode) parentNode.children.push(node)
    else roots.push(node)
  }

  roots.sort(compareNodes)
  /** @type {Set<string>} */
  const visited = new Set()
  for (const root of roots) assignDepth(root, 0, visited)
  return roots
}

/**
 * 查找指定会话的直接父会话摘要。
 * @template {{ id?: string, parentSession?: string }} T
 * @param {T[]} summaries
 * @param {string} sessionId
 * @returns {T | undefined}
 */
export function findParent(summaries, sessionId) {
  if (!Array.isArray(summaries)) return undefined
  const target = summaries.find((s) => s?.id === sessionId)
  if (!target?.parentSession) return undefined
  return summaries.find((s) => s?.id === target.parentSession)
}

/**
 * 查找指定会话的同父兄弟分支列表（按 `createdAt` 升序截断至 `maxSiblings`）。
 * @template {{ id?: string, parentSession?: string, createdAt?: number }} T
 * @param {T[]} summaries
 * @param {string} sessionId
 * @param {number} [maxSiblings=5]
 * @returns {T[]}
 */
export function findSiblings(summaries, sessionId, maxSiblings = 5) {
  if (!Array.isArray(summaries)) return []
  const target = summaries.find((s) => s?.id === sessionId)
  if (!target?.parentSession) return []
  const limit = typeof maxSiblings === 'number' && maxSiblings >= 0 ? maxSiblings : 5
  return summaries
    .filter((s) => s?.parentSession === target.parentSession && s?.id !== sessionId)
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    .slice(0, limit)
}

/**
 * 获取目标会话的完整血缘信息与诊断状态。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @param {Map<string, PersistedLineageRecord>} [persistedLineage] 持久化血缘表
 * @param {number} [maxSiblings=5] 最多返回兄弟数
 * @returns {Promise<{
 *   target: SessionSummary | undefined,
 *   parent: SessionSummary | undefined,
 *   siblings: SessionSummary[],
 *   isFork: boolean,
 *   inheritedEventCount: number,
 *   lineageStatus: LineageStatus,
 *   lineageReason: LineageReason,
 *   lineageCandidates: string[],
 *   diagnostics: LineageDiagnostic[],
 * }>}
 */
export async function getLineage(ctx, sessionId, persistedLineage = new Map(), maxSiblings = 5) {
  const { summaries, diagnostics } = await listSessionSummariesDetailed(ctx, persistedLineage)
  const target = summaries.find((s) => s.id === sessionId)
  if (!target) {
    return {
      target: undefined,
      parent: undefined,
      siblings: [],
      isFork: false,
      inheritedEventCount: 0,
      lineageStatus: 'unknown',
      lineageReason: 'session_not_found',
      lineageCandidates: [],
      diagnostics,
    }
  }
  const parent = findParent(summaries, sessionId)
  const siblings = findSiblings(summaries, sessionId, maxSiblings)
  const inheritedEventCount = target.inheritedEventCount ?? 0
  const isFork = Boolean(target.parentSession || target.isSeeded || inheritedEventCount > 0)
  return {
    target,
    parent,
    siblings,
    isFork,
    inheritedEventCount,
    lineageStatus: target.lineageStatus,
    lineageReason: target.lineageReason,
    lineageCandidates: [...target.lineageCandidates],
    diagnostics,
  }
}
