/**
 * 从会话 header 列表构建分叉树。
 *
 * 输入是一组 session summary（含 id、parentSession、title 等），
 * 输出是一个树结构：每个节点有 id、title、children、depth。
 *
 * @param {Array<{ id: string, title?: string, parentSession?: string, createdAt?: number }>} summaries
 * @returns {Array<{ id: string, title: string, children: Array, depth: number }>} 根节点列表
 */
export function buildForkTree(summaries) {
  if (!Array.isArray(summaries)) return []

  const byId = new Map()
  for (const s of summaries) {
    if (!s || typeof s.id !== 'string') continue
    byId.set(s.id, {
      id: s.id,
      title: s.title ?? '',
      parentSession: s.parentSession,
      createdAt: s.createdAt ?? 0,
      children: [],
    })
  }

  const roots = []
  for (const node of byId.values()) {
    if (node.parentSession && byId.has(node.parentSession)) {
      byId.get(node.parentSession).children.push(node)
    } else {
      roots.push(node)
    }
  }

  const sortByTime = (a, b) => a.createdAt - b.createdAt
  roots.sort(sortByTime)
  for (const node of byId.values()) node.children.sort(sortByTime)

  function setDepth(node, depth) {
    node.depth = depth
    for (const child of node.children) setDepth(child, depth + 1)
  }
  for (const root of roots) setDepth(root, 0)

  return roots
}

/**
 * 找出一个会话的所有兄弟分支（同父的其他子会话）。
 * @param {Array} summaries 会话摘要列表
 * @param {string} sessionId 目标会话 id
 * @returns {Array} 兄弟分支列表
 */
export function findSiblings(summaries, sessionId) {
  const target = summaries.find((s) => s.id === sessionId)
  if (!target?.parentSession) return []
  return summaries.filter((s) => s.parentSession === target.parentSession && s.id !== sessionId)
}

/**
 * 找出一个会话的父会话。
 * @param {Array} summaries 会话摘要列表
 * @param {string} sessionId 目标会话 id
 * @returns {object|undefined} 父会话
 */
export function findParent(summaries, sessionId) {
  const target = summaries.find((s) => s.id === sessionId)
  if (!target?.parentSession) return undefined
  return summaries.find((s) => s.id === target.parentSession)
}

/**
 * 从 Host ctx 读取所有会话摘要。
 * @param {any} ctx Host context
 * @returns {Array} 会话摘要列表
 */
export function listSummaries(ctx) {
  const sessions = ctx.sessions
  if (!sessions || typeof sessions.list !== 'function') return []
  const list = sessions.list()
  if (!Array.isArray(list)) return []
  return list
    .filter((s) => s && typeof s.id === 'string')
    .map((s) => ({
      id: s.id,
      title: s.header?.title ?? s.title ?? '',
      parentSession: s.header?.parentSession,
      createdAt: s.header?.createdAt ?? 0,
    }))
}

/**
 * 获取一个会话的血缘信息。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @returns {{ parent: object|undefined, siblings: Array, isFork: boolean }}
 */
export function getLineage(ctx, sessionId) {
  const summaries = listSummaries(ctx)
  const target = summaries.find((s) => s.id === sessionId)
  if (!target) return { parent: undefined, siblings: [], isFork: false }
  const parent = findParent(summaries, sessionId)
  const siblings = findSiblings(summaries, sessionId)
  return { parent, siblings, isFork: !!parent }
}

/**
 * 获取一个会话的事件列表。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @returns {any[]} 事件列表
 */
export function getSessionEvents(ctx, sessionId) {
  const session = ctx.sessions?.get(sessionId)
  if (!session) return []
  return session.events ?? []
}
