/**
 * 会话血缘识别、前缀指纹推断、权威标题读取与分叉树构建。
 *
 * 位于 shared 层：零本地相对导入、零平台包依赖。
 *
 * DSH 0.2.2-rc.5 契约：普通用户 fork 具有 `header.isSeeded === true`、
 * `header.origin !== 'subagent'`、`inheritedEventCount > 0`，且省略 `header.parentSession`；
 * 其前 `inheritedEventCount` 条事件与来源父会话完全一致，可借前缀指纹恢复直接父会话。
 */

const DEFAULT_CONCURRENCY = 6

/**
 * 计算单条事件的稳定签名。
 * @param {any} event
 * @returns {string}
 */
function eventSig(event) {
  return `${event?.seq}:${event?.time ?? ''}:${event?.type ?? ''}:${event?.data?.id ?? ''}`
}

/**
 * 判断一条会话是否属于普通用户分叉（排除 subagent）。
 * @param {any} header 会话头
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
 * @param {any[]} events 事件数组
 * @param {number} inheritedEventCount 继承事件数
 * @returns {{ count: number, first: string, cut: string } | undefined}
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
 * @param {any[]} parentEvents 候选父会话事件数组
 * @param {{ count: number, first: string, cut: string } | undefined} fp 前缀指纹
 * @returns {boolean}
 */
export function matchesPrefix(parentEvents, fp) {
  if (!fp || fp.count <= 0 || !Array.isArray(parentEvents) || parentEvents.length < fp.count) {
    return false
  }
  return eventSig(parentEvents[0]) === fp.first && eventSig(parentEvents[fp.count - 1]) === fp.cut
}

/**
 * 比较候选父会话优先级：优先选 `createdAt` 更大的直接祖先，同时间按字典序较早的 id 决胜。
 * @param {any} candidate
 * @param {any} currentBest
 * @returns {boolean}
 */
function isBetterParent(candidate, currentBest) {
  if (!currentBest) return true
  const candTime = candidate.header?.createdAt ?? 0
  const bestTime = currentBest.header?.createdAt ?? 0
  if (candTime !== bestTime) return candTime > bestTime
  return String(candidate.id) < String(currentBest.id)
}

/**
 * 判断候选快照是否可作为目标快照的父会话。
 * @param {any} candidate
 * @param {any} targetSnap
 * @param {{ count: number, first: string, cut: string }} fp
 * @returns {boolean}
 */
function isCandidateParent(candidate, targetSnap, fp) {
  if (!candidate || candidate.id === targetSnap.id) return false
  if (candidate.header?.origin === 'subagent') return false
  const candCreated = candidate.header?.createdAt ?? 0
  const targetCreated = targetSnap.header?.createdAt ?? Infinity
  if (candCreated > targetCreated) return false
  return matchesPrefix(candidate.events, fp)
}

/**
 * 在候选快照列表中查找最佳父会话 id。
 * @param {any} targetSnap
 * @param {Array<any>} candidateSnaps
 * @param {{ count: number, first: string, cut: string }} fp
 * @returns {string | undefined}
 */
function selectBestParentId(targetSnap, candidateSnaps, fp) {
  let best
  for (const candidate of candidateSnaps) {
    if (isCandidateParent(candidate, targetSnap, fp) && isBetterParent(candidate, best)) {
      best = candidate
    }
  }
  return best ? best.id : undefined
}

/**
 * 为普通 fork 会话推断直接父会话 id。
 * @param {{ id: string, header?: any, inheritedEventCount?: number, events?: any[] }} targetSnap
 * @param {Array<{ id: string, header?: any, inheritedEventCount?: number, events?: any[] }>} candidateSnaps
 * @returns {string | undefined}
 */
export function inferParentId(targetSnap, candidateSnaps) {
  if (!targetSnap) return undefined
  const header = targetSnap.header
  if (header && header.origin === 'subagent') return undefined
  if (header && typeof header.parentSession === 'string' && header.parentSession) {
    return header.parentSession
  }
  if (!Array.isArray(candidateSnaps)) return undefined

  const fp = prefixFingerprint(targetSnap.events, targetSnap.inheritedEventCount)
  if (!fp) return undefined
  return selectBestParentId(targetSnap, candidateSnaps, fp)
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
 * 尝试通过 `sessionQuery.readSession` 读取快照。
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {Promise<{ id: string, header: any, inheritedEventCount: number, events: any[] } | undefined>}
 */
async function readLogFromQuery(ctx, sessionId) {
  const query = getService(ctx, 'sessionQuery')
  if (typeof query?.readSession !== 'function') return undefined
  try {
    const snap = await query.readSession(sessionId)
    if (!snap) return undefined
    return {
      id: sessionId,
      header: snap.session ?? snap.header ?? {},
      inheritedEventCount:
        typeof snap.inheritedEventCount === 'number' ? snap.inheritedEventCount : 0,
      events: Array.isArray(snap.events) ? snap.events : [],
    }
  } catch {
    return undefined
  }
}

/**
 * 回退从活会话 `ctx.sessions.get` 读取快照。
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {{ id: string, header: any, inheritedEventCount: number, events: any[] } | undefined}
 */
function readLogFromLive(ctx, sessionId) {
  const live = getService(ctx, 'sessions')?.get?.(sessionId)
  if (!live) return undefined
  const header = live.header ?? {}
  const inheritedEventCount =
    typeof live.inheritedEventCount === 'number'
      ? live.inheritedEventCount
      : (header.inheritedEventCount ?? 0)
  const rawEvents =
    typeof live.snapshotEvents === 'function' ? [...live.snapshotEvents()] : live.events
  return {
    id: sessionId,
    header,
    inheritedEventCount,
    events: Array.isArray(rawEvents) ? rawEvents : [],
  }
}

/**
 * 读取会话完整日志快照：优先 `sessionQuery.readSession`，回退到活会话 `ctx.sessions.get`。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @returns {Promise<{ id: string, header: any, inheritedEventCount: number, events: any[] } | undefined>}
 */
export async function readSessionLog(ctx, sessionId) {
  if (!sessionId) return undefined
  return (await readLogFromQuery(ctx, sessionId)) ?? readLogFromLive(ctx, sessionId)
}

/**
 * 从 `sessionQuery.readTitle` 读取权威标题。
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {Promise<{ title: string, source: any } | undefined>}
 */
async function readTitleFromQuery(ctx, sessionId) {
  const query = getService(ctx, 'sessionQuery')
  if (typeof query?.readTitle !== 'function') return undefined
  try {
    const res = await query.readTitle(sessionId)
    return typeof res?.title === 'string' ? { title: res.title, source: res.source } : undefined
  } catch {
    return undefined
  }
}

/**
 * 从活会话的 `sessionTitle.get` 读取权威标题。
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {{ title: string, source: any } | undefined}
 */
function readTitleFromLive(ctx, sessionId) {
  const sessions = getService(ctx, 'sessions')
  const live = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined
  const titleService = getService(ctx, 'sessionTitle')
  if (!live || typeof titleService?.get !== 'function') return undefined
  try {
    const res = titleService.get(live)
    return typeof res?.title === 'string' ? { title: res.title, source: res.source } : undefined
  } catch {
    return undefined
  }
}

/**
 * 读取权威标题：优先 `sessionQuery.readTitle`，回退到 `sessionTitle.get(live)`。
 * 永不读取侧栏 `displayTitle`。
 *
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @returns {Promise<{ title: string, source: any } | undefined>}
 */
export async function readAuthoritativeTitle(ctx, sessionId) {
  if (!sessionId) return undefined
  return (await readTitleFromQuery(ctx, sessionId)) ?? readTitleFromLive(ctx, sessionId)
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
 * @returns {{ id: string, header: any, liveInherited?: number } | undefined}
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
 * 列出原始非 subagent 会话条目。
 * @param {any} ctx
 * @returns {Promise<Array<{ id: string, header: any, liveInherited?: number }>>}
 */
async function listRawEntries(ctx) {
  const query = getService(ctx, 'sessionQuery')
  let records
  if (typeof query?.listSessions === 'function') {
    try {
      records = await query.listSessions()
    } catch {}
  }
  if (!Array.isArray(records)) {
    const sessions = getService(ctx, 'sessions')
    records = typeof sessions?.list === 'function' ? sessions.list() : []
  }
  if (!Array.isArray(records)) return []
  return records.map(normalizeRawRecord).filter(Boolean)
}

/**
 * 从单条 `readTitleSnapshots` 结果中提取 `{ title, source }`。
 * @param {any} result
 * @returns {{ title: string, source: any } | undefined}
 */
function parseTitleObservation(result) {
  if (result?.status !== 'fulfilled') return undefined
  const raw = result.value?.title
  if (typeof raw === 'string') return { title: raw, source: result.value?.source }
  if (raw && typeof raw.title === 'string') return { title: raw.title, source: raw.source }
  return undefined
}

/**
 * 尝试通过 `sessionQuery.readTitleSnapshots` 批量获取标题。
 * @param {any} ctx
 * @param {string[]} ids
 * @returns {Promise<Map<string, { title: string, source: any }> | undefined>}
 */
async function readTitleBatchFromQuery(ctx, ids) {
  const query = getService(ctx, 'sessionQuery')
  if (typeof query?.readTitleSnapshots !== 'function') return undefined
  try {
    const results = await query.readTitleSnapshots(ids)
    if (!Array.isArray(results)) return undefined
    const map = new Map()
    for (const r of results) {
      const parsed = parseTitleObservation(r)
      if (parsed && typeof r.sessionId === 'string') map.set(r.sessionId, parsed)
    }
    return map
  } catch {
    return undefined
  }
}

/**
 * 批量读取会话权威标题。
 * @param {any} ctx
 * @param {string[]} ids
 * @returns {Promise<Map<string, { title: string, source: any }>>}
 */
async function batchReadTitles(ctx, ids) {
  if (ids.length === 0) return new Map()
  const fromBatch = await readTitleBatchFromQuery(ctx, ids)
  if (fromBatch) return fromBatch

  const map = new Map()
  const resolved = await mapWithLimit(ids, DEFAULT_CONCURRENCY, async (id) => ({
    id,
    info: await readAuthoritativeTitle(ctx, id),
  }))
  for (const item of resolved) {
    if (item.info) map.set(item.id, item.info)
  }
  return map
}

/**
 * 为缺失 `parentSession` 的 seeded 会话按需读取日志并推断直接父会话。
 * @param {any} ctx
 * @param {Array<any>} summaries
 * @returns {Promise<void>}
 */
async function recoverMissingParents(ctx, summaries) {
  const needInference = summaries.filter((s) => s.isSeeded && !s.parentSession)
  if (needInference.length === 0) return

  let maxTargetTime = 0
  for (const item of needInference) {
    if (item.createdAt > maxTargetTime) maxTargetTime = item.createdAt
  }
  const toRead = summaries.filter(
    (s) => (s.isSeeded && !s.parentSession) || s.createdAt <= maxTargetTime,
  )
  const snaps = (
    await mapWithLimit(toRead, DEFAULT_CONCURRENCY, (s) => readSessionLog(ctx, s.id))
  ).filter(Boolean)

  const snapById = new Map(snaps.map((snap) => [snap.id, snap]))
  for (const item of needInference) {
    const snap = snapById.get(item.id)
    if (!snap) continue
    item.inheritedEventCount = snap.inheritedEventCount
    const parentId = inferParentId(snap, snaps)
    if (parentId) item.parentSession = parentId
  }
}

/**
 * 解析会话摘要的已知父会话 id。
 * @param {any} header
 * @param {any} saved
 * @returns {string | undefined}
 */
function resolveKnownParent(header, saved) {
  if (header.parentSession) return header.parentSession
  if (!saved) return undefined
  return saved.parentId || saved.parentSession || undefined
}

/**
 * 解析会话摘要的已知继承事件数。
 * @param {{ header: any, liveInherited?: number }} entry
 * @param {any} saved
 * @returns {number}
 */
function resolveInheritedCount(entry, saved) {
  if (typeof entry.liveInherited === 'number') return entry.liveInherited
  if (saved && typeof saved.inheritedEventCount === 'number') return saved.inheritedEventCount
  return entry.header.inheritedEventCount ?? 0
}

/**
 * 将单条原始记录与持久化血缘/权威标题组装为会话摘要。
 * @param {{ id: string, header: any, liveInherited?: number }} entry
 * @param {{ title: string, source: any } | undefined} titleInfo
 * @param {any} saved
 */
function buildSummaryEntry(entry, titleInfo, saved) {
  const header = entry.header
  return {
    id: entry.id,
    title: titleInfo ? titleInfo.title : '',
    titleSource: titleInfo ? titleInfo.source : undefined,
    parentSession: resolveKnownParent(header, saved),
    isSeeded: Boolean(header.isSeeded),
    inheritedEventCount: resolveInheritedCount(entry, saved),
    createdAt: header.createdAt ?? 0,
  }
}

/**
 * 列出全部非 subagent 会话摘要，含权威标题与推断后的父会话关系。
 * @param {any} ctx Host context
 * @param {Map<string, any>} [persistedLineage] 持久化血缘表
 * @returns {Promise<Array<{ id: string, title: string, titleSource: any, parentSession: string | undefined, isSeeded: boolean, inheritedEventCount: number, createdAt: number }>>}
 */
export async function listSessionSummaries(ctx, persistedLineage = new Map()) {
  const entries = await listRawEntries(ctx)
  if (entries.length === 0) return []

  const titles = await batchReadTitles(
    ctx,
    entries.map((e) => e.id),
  )

  const summaries = entries.map((e) => {
    const saved =
      persistedLineage && typeof persistedLineage.get === 'function'
        ? persistedLineage.get(e.id)
        : undefined
    return buildSummaryEntry(e, titles.get(e.id), saved)
  })

  await recoverMissingParents(ctx, summaries)
  return summaries
}

/**
 * 确定性节点排序：按 `createdAt` 升序，同时间按 `id` 字典序。
 * @param {any} a
 * @param {any} b
 * @returns {number}
 */
function compareNodes(a, b) {
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * 追踪从某节点出发的父链，若命中环则返回环上最早节点 id。
 * @param {any} start
 * @param {Map<string, any>} byId
 * @param {Map<string, number>} state
 * @returns {string | undefined}
 */
function traceCycleBreak(start, byId, state) {
  const path = []
  const indexInPath = new Map()
  let cur = start
  while (cur && !state.has(cur.id)) {
    state.set(cur.id, 1)
    indexInPath.set(cur.id, path.length)
    path.push(cur)
    const pid = cur.parentSession
    cur = pid && pid !== cur.id ? byId.get(pid) : undefined
  }

  let breakId
  if (cur && state.get(cur.id) === 1 && indexInPath.has(cur.id)) {
    const cycle = path.slice(indexInPath.get(cur.id))
    const earliest = cycle.reduce((best, node) => (compareNodes(node, best) < 0 ? node : best))
    breakId = earliest.id
  }
  for (const node of path) state.set(node.id, 2)
  return breakId
}

/**
 * 找出所有环中需要提升为根的节点集合，防止孤立环整块丢失或死循环。
 * @param {Map<string, any>} byId
 * @returns {Set<string>}
 */
function findCycleBreaks(byId) {
  const breaks = new Set()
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
 * @param {any} node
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
 * @param {Array<any>} summaries
 * @returns {Map<string, any>}
 */
function createTreeNodes(summaries) {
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
 * @param {Array<any>} summaries
 * @returns {Array<{ id: string, title: string, parentSession: string | undefined, isFork: boolean, inheritedEventCount: number, createdAt: number, depth: number, children: Array<any> }>}
 */
export function buildForkTree(summaries) {
  if (!Array.isArray(summaries)) return []

  const byId = createTreeNodes(summaries)
  const cycleBreaks = findCycleBreaks(byId)
  const roots = []
  for (const node of byId.values()) {
    const pid = node.parentSession
    const attach = pid && pid !== node.id && !cycleBreaks.has(node.id) && byId.has(pid)
    if (attach) byId.get(pid).children.push(node)
    else roots.push(node)
  }

  roots.sort(compareNodes)
  const visited = new Set()
  for (const root of roots) assignDepth(root, 0, visited)
  return roots
}

/**
 * 查找指定会话的直接父会话摘要。
 * @param {Array<any>} summaries
 * @param {string} sessionId
 * @returns {any | undefined}
 */
export function findParent(summaries, sessionId) {
  if (!Array.isArray(summaries)) return undefined
  const target = summaries.find((s) => s?.id === sessionId)
  if (!target?.parentSession) return undefined
  return summaries.find((s) => s?.id === target.parentSession)
}

/**
 * 查找指定会话的同父兄弟分支列表（按 `createdAt` 升序截断至 `maxSiblings`）。
 * @param {Array<any>} summaries
 * @param {string} sessionId
 * @param {number} [maxSiblings=5]
 * @returns {Array<any>}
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
 * 获取目标会话的完整血缘信息。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @param {Map<string, any>} [persistedLineage] 持久化血缘表
 * @param {number} [maxSiblings=5] 最多返回兄弟数
 * @returns {Promise<{ target: any | undefined, parent: any | undefined, siblings: Array<any>, isFork: boolean, inheritedEventCount: number }>}
 */
export async function getLineage(ctx, sessionId, persistedLineage = new Map(), maxSiblings = 5) {
  const summaries = await listSessionSummaries(ctx, persistedLineage)
  const target = summaries.find((s) => s.id === sessionId)
  if (!target) {
    return {
      target: undefined,
      parent: undefined,
      siblings: [],
      isFork: false,
      inheritedEventCount: 0,
    }
  }
  const parent = findParent(summaries, sessionId)
  const siblings = findSiblings(summaries, sessionId, maxSiblings)
  const inheritedEventCount = target.inheritedEventCount ?? 0
  const isFork = Boolean(target.parentSession || target.isSeeded || inheritedEventCount > 0)
  return { target, parent, siblings, isFork, inheritedEventCount }
}
