/**
 * Client-side fork visibility (Decisions #10-#13):
 * - Official DSH row slots (`sidebar.session.row.leading`, `sidebar.session.row.hover`)
 * - Parent-child nesting under `[data-row-key^="session:"]` with elbow connectors & collapse toggle
 * - Orphan forks (archived/unloaded parent) stay flat with a leading `⑂` symbol
 */

import React from 'react'

const ROW_KEY_ATTR = 'data-row-key'
const SESSION_PREFIX = 'session:'
const COLLAPSED_STORAGE_KEY = 'dsh-session-recap.collapsedParents'
const HEARTBEAT_INTERVAL_MS = 60_000
const SYNC_DEBOUNCE_MS = 100
const MAX_VISUAL_DEPTH = 4
const FORK_META_TIMEOUT_MS = 1500
const FORK_WRAPPED = Symbol('dsh-session-recap.forkWrapped')

// ── Collapsed state persistence ─────────────────────────────────────────────

function loadCollapsedSet() {
  try {
    const raw = globalThis.localStorage?.getItem(COLLAPSED_STORAGE_KEY)
    if (!raw) return new Set()
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return new Set(parsed.filter((id) => typeof id === 'string'))
  } catch {}
  return new Set()
}

function saveCollapsedSet(set) {
  try {
    globalThis.localStorage?.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...set]))
  } catch {}
}

// ── Fork tree normalization & family metrics ────────────────────────────────

function toFlatForkNode(node, parent, siblingCount) {
  const children = Array.isArray(node.children) ? node.children : []
  const fallbackDepth = parent ? (parent.depth ?? 0) + 1 : 0
  return {
    id: node.id,
    title: node.title ?? '',
    parentId: parent ? parent.id : null,
    parentTitle: parent ? (parent.title ?? '') : null,
    isFork: Boolean(parent),
    depth: typeof node.depth === 'number' ? node.depth : fallbackDepth,
    siblingCount: parent ? siblingCount : 0,
    childrenIds: children.map((c) => c?.id).filter((id) => typeof id === 'string'),
  }
}

function walkTreeToById(nodes, parent, out) {
  if (!Array.isArray(nodes)) return
  const siblingCount = Math.max(0, nodes.length - 1)
  for (const node of nodes) {
    if (!node || typeof node.id !== 'string') continue
    out[node.id] = toFlatForkNode(node, parent, siblingCount)
    walkTreeToById(node.children, node, out)
  }
}

function normalizeForkPayload(data) {
  if (!data?.ok) return null
  const tree = Array.isArray(data.tree) ? data.tree : []
  if (data.byId && typeof data.byId === 'object') {
    return { tree, byId: data.byId }
  }
  const byId = {}
  walkTreeToById(tree, null, byId)
  return { tree, byId }
}

function findFamilyRoot(byId, startId) {
  let curr = startId
  const seen = new Set([curr])
  while (curr && byId[curr]?.parentId) {
    const next = byId[curr].parentId
    if (!byId[next] || seen.has(next)) break
    seen.add(next)
    curr = next
  }
  return curr
}

function countFamilyMembers(byId, sessionId) {
  const rootId = findFamilyRoot(byId, sessionId)
  const visited = new Set()
  const queue = [rootId]
  while (queue.length > 0) {
    const id = queue.shift()
    if (!id || visited.has(id) || !byId[id]) continue
    visited.add(id)
    const kids = byId[id].childrenIds
    if (Array.isArray(kids)) {
      for (const kid of kids) queue.push(kid)
    }
  }
  const node = byId[sessionId]
  const sibFloor = typeof node?.siblingCount === 'number' ? node.siblingCount + 1 : 1
  return Math.max(visited.size, sibFloor)
}

function buildHoverLabel(node, byId, t) {
  if (!node?.isFork) return ''
  const parentTitle = node.parentTitle || (node.parentId && byId[node.parentId]?.title) || ''
  if (!parentTitle) return t('fork.hoverFallback')
  const count = countFamilyMembers(byId, node.id)
  if (count > 1) return t('fork.hoverWithFamily', { parent: parentTitle, count })
  return t('fork.hoverSingle', { parent: parentTitle })
}

// ── Reactive store ──────────────────────────────────────────────────────────

function setsEqual(a, b) {
  if (a.size !== b.size) return false
  for (const item of a) {
    if (!b.has(item)) return false
  }
  return true
}

function createForkStore() {
  const listeners = new Set()
  let snapshot = {
    tree: [],
    byId: {},
    nestedIds: new Set(),
    collapsed: loadCollapsedSet(),
  }

  const emit = () => {
    for (const listener of listeners) listener()
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot() {
      return snapshot
    },
    setTreeData(tree, byId) {
      snapshot = { ...snapshot, tree, byId }
      emit()
    },
    setNestedIds(nextNested) {
      if (setsEqual(snapshot.nestedIds, nextNested)) return
      snapshot = { ...snapshot, nestedIds: nextNested }
      emit()
    },
    toggleCollapsed(parentId) {
      const next = new Set(snapshot.collapsed)
      if (next.has(parentId)) next.delete(parentId)
      else next.add(parentId)
      saveCollapsedSet(next)
      snapshot = { ...snapshot, collapsed: next }
      emit()
    },
  }
}

// ── Transport ───────────────────────────────────────────────────────────────

function defaultForkPost(path, body, signal) {
  const transport = globalThis.__DSH_TRANSPORT__
  const init = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  }
  return typeof transport?.fetch === 'function' ? transport.fetch(path, init) : fetch(path, init)
}

async function fetchForkTree(apiFetch) {
  try {
    const run = typeof apiFetch === 'function' ? apiFetch : defaultForkPost
    const resp = await run('/api/session-recap/fork-tree', {})
    if (!resp?.ok) return null
    const data = await resp.json().catch(() => null)
    return normalizeForkPayload(data)
  } catch {
    return null
  }
}

async function postForkMetaWithTimeout(apiFetch, payload, timeoutMs = FORK_META_TIMEOUT_MS) {
  const run = typeof apiFetch === 'function' ? apiFetch : defaultForkPost
  const controller = typeof AbortController === 'function' ? new AbortController() : null
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      controller?.abort()
      resolve()
    }, timeoutMs)
  })
  const request = Promise.resolve()
    .then(() => run('/api/session-recap/fork-meta', payload, controller?.signal))
    .catch(() => {})
  try {
    await Promise.race([request, timeout])
  } catch {
    // Best-effort metadata sync; never block or fail sessions.fork().
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

// ── DOM attribute helpers ───────────────────────────────────────────────────

function setAttrIfChanged(el, name, value) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

function removeAttrIfPresent(el, name) {
  if (el.hasAttribute(name)) el.removeAttribute(name)
}

function resolveItemWrapper(row) {
  const parent = row.parentElement
  if (!parent) return { itemEl: row, container: null }
  const grand = parent.parentElement
  if (parent.children.length === 1 && grand) {
    const siblings = grand.querySelectorAll(`[${ROW_KEY_ATTR}^="${SESSION_PREFIX}"]`)
    if (siblings.length > 1) return { itemEl: parent, container: grand }
  }
  return { itemEl: row, container: parent }
}

function groupRowsByContainer() {
  const groups = new Map()
  if (typeof document === 'undefined') return groups
  const rows = document.querySelectorAll(`[${ROW_KEY_ATTR}^="${SESSION_PREFIX}"]`)
  for (const row of rows) {
    const key = row.getAttribute(ROW_KEY_ATTR) ?? ''
    const sessionId = key.slice(SESSION_PREFIX.length)
    if (!sessionId) continue
    const { itemEl, container } = resolveItemWrapper(row)
    if (!container) continue
    if (!groups.has(container)) groups.set(container, [])
    groups.get(container).push({ sessionId, row, itemEl })
  }
  return groups
}

// ── Tree layout & ordering within one list container ────────────────────────

function orderChildren(parentId, rawChildren, byId) {
  const orderIds = byId[parentId]?.childrenIds
  if (!Array.isArray(orderIds) || orderIds.length === 0) return rawChildren
  const rank = new Map(orderIds.map((id, index) => [id, index]))
  return [...rawChildren].sort((a, b) => {
    const ra = rank.has(a.sessionId) ? rank.get(a.sessionId) : Number.MAX_SAFE_INTEGER
    const rb = rank.has(b.sessionId) ? rank.get(b.sessionId) : Number.MAX_SAFE_INTEGER
    return ra - rb
  })
}

function buildContainerRelations(entries, byId) {
  const entryMap = new Map(entries.map((entry) => [entry.sessionId, entry]))
  const nested = new Set()
  const rawChildren = new Map()

  for (const entry of entries) {
    const node = byId[entry.sessionId]
    const parentId = node?.isFork ? node.parentId : null
    if (!parentId || parentId === entry.sessionId || !entryMap.has(parentId)) continue
    nested.add(entry.sessionId)
    if (!rawChildren.has(parentId)) rawChildren.set(parentId, [])
    rawChildren.get(parentId).push(entry)
  }

  const childrenByParent = new Map()
  for (const [parentId, list] of rawChildren) {
    childrenByParent.set(parentId, orderChildren(parentId, list, byId))
  }
  return { entryMap, nested, childrenByParent }
}

function placeSubtree(container, parentEntry, childrenByParent, placed) {
  let anchor = parentEntry.itemEl
  const children = childrenByParent.get(parentEntry.sessionId)
  if (!children) return anchor

  for (const child of children) {
    if (placed.has(child.sessionId)) continue
    placed.add(child.sessionId)
    const canMove = child.itemEl.style.position !== 'absolute'
    if (canMove && anchor.nextElementSibling !== child.itemEl) {
      container.insertBefore(child.itemEl, anchor.nextElementSibling)
    }
    anchor = placeSubtree(container, child, childrenByParent, placed)
  }
  return anchor
}

function reorderContainerRows(container, entries, relations) {
  const placed = new Set()
  for (const entry of entries) {
    if (relations.nested.has(entry.sessionId)) continue
    if (!relations.childrenByParent.has(entry.sessionId)) continue
    placed.add(entry.sessionId)
    placeSubtree(container, entry, relations.childrenByParent, placed)
  }
}

function computeVisibleDepth(sessionId, byId, entryMap) {
  let depth = 0
  let curr = sessionId
  const seen = new Set([curr])
  while (curr) {
    const parentId = byId[curr]?.parentId
    if (!parentId || !entryMap.has(parentId) || seen.has(parentId)) break
    seen.add(parentId)
    depth += 1
    curr = parentId
  }
  return Math.min(depth, MAX_VISUAL_DEPTH)
}

function hasCollapsedAncestor(sessionId, byId, entryMap, collapsed) {
  let curr = sessionId
  const seen = new Set([curr])
  while (curr) {
    const parentId = byId[curr]?.parentId
    if (!parentId || !entryMap.has(parentId) || seen.has(parentId)) return false
    if (collapsed.has(parentId)) return true
    seen.add(parentId)
    curr = parentId
  }
  return false
}

// ── Toggle button & fallback DOM lead sync ──────────────────────────────────

function stopEvent(event) {
  event.preventDefault()
  event.stopPropagation()
}

function createChevronIcon() {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 12 12')
  svg.setAttribute('width', '12')
  svg.setAttribute('height', '12')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', 'M3 4.5L6 7.5L9 4.5')
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.6')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.appendChild(path)
  return svg
}

function syncToggleButton(row, sessionId, isCollapsed, actions) {
  let btn = row.querySelector('[data-dsh-recap-toggle]')
  if (!btn) {
    btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'dsh-recap-toggle'
    btn.appendChild(createChevronIcon())
    btn.addEventListener('pointerdown', stopEvent)
    btn.addEventListener('mousedown', stopEvent)
    btn.addEventListener('click', (event) => {
      stopEvent(event)
      actions.onToggle(btn.getAttribute('data-dsh-recap-toggle'))
    })
    row.appendChild(btn)
  }
  setAttrIfChanged(btn, 'data-dsh-recap-toggle', sessionId)
  setAttrIfChanged(btn, 'aria-expanded', isCollapsed ? 'false' : 'true')
  const label = isCollapsed ? actions.t('fork.expand') : actions.t('fork.collapse')
  if (btn.title !== label) btn.title = label
  setAttrIfChanged(btn, 'aria-label', label)
}

function removeDomChild(row, selector) {
  const existing = row.querySelector(selector)
  if (existing) existing.remove()
}

function syncFallbackLead(row, isOrphan, slotActive) {
  if (slotActive || !isOrphan || row.querySelector('[data-dsh-recap-slot-lead]')) {
    removeDomChild(row, '[data-dsh-recap-dom-lead]')
    return
  }
  let el = row.querySelector('[data-dsh-recap-dom-lead]')
  if (!el) {
    el = document.createElement('span')
    el.className = 'dsh-recap-fork-lead'
    el.setAttribute('data-dsh-recap-dom-lead', '')
    el.setAttribute('aria-hidden', 'true')
    row.insertBefore(el, row.firstChild)
  }
  setAttrIfChanged(el, 'data-kind', 'orphan')
  if (el.textContent !== '⑂') el.textContent = '⑂'
}

function collectLastChildIds(childrenByParent) {
  const lastIds = new Set()
  for (const children of childrenByParent.values()) {
    const last = children[children.length - 1]
    if (last) lastIds.add(last.sessionId)
  }
  return lastIds
}

function applyNestedAttributes(row, sessionId, state, relations) {
  const depth = String(computeVisibleDepth(sessionId, state.byId, relations.entryMap))
  setAttrIfChanged(row, 'data-dsh-recap-child', 'true')
  if (row.style.getPropertyValue('--dsh-recap-depth') !== depth) {
    row.style.setProperty('--dsh-recap-depth', depth)
  }
  if (relations.lastChildIds.has(sessionId)) {
    setAttrIfChanged(row, 'data-dsh-recap-last-child', 'true')
  } else {
    removeAttrIfPresent(row, 'data-dsh-recap-last-child')
  }
  removeAttrIfPresent(row, 'data-dsh-recap-orphan')
}

function applyFlatAttributes(row, isOrphan) {
  removeAttrIfPresent(row, 'data-dsh-recap-child')
  removeAttrIfPresent(row, 'data-dsh-recap-last-child')
  if (row.style.getPropertyValue('--dsh-recap-depth')) {
    row.style.removeProperty('--dsh-recap-depth')
  }
  if (isOrphan) setAttrIfChanged(row, 'data-dsh-recap-orphan', 'true')
  else removeAttrIfPresent(row, 'data-dsh-recap-orphan')
}

function syncParentToggle(row, sessionId, state, relations) {
  if (relations.childrenByParent.has(sessionId)) {
    setAttrIfChanged(row, 'data-dsh-recap-parent', 'true')
    syncToggleButton(row, sessionId, state.collapsed.has(sessionId), relations.actions)
    return
  }
  removeAttrIfPresent(row, 'data-dsh-recap-parent')
  removeDomChild(row, '[data-dsh-recap-toggle]')
}

function applyRowDecorations(entry, state, relations) {
  const { sessionId, row, itemEl } = entry
  const node = state.byId[sessionId]
  const isNested = relations.nested.has(sessionId)
  const isOrphan = Boolean(node?.isFork && !isNested)

  if (isNested) applyNestedAttributes(row, sessionId, state, relations)
  else applyFlatAttributes(row, isOrphan)

  const hidden =
    isNested && hasCollapsedAncestor(sessionId, state.byId, relations.entryMap, state.collapsed)
  if (hidden) setAttrIfChanged(itemEl, 'data-dsh-recap-hidden', 'true')
  else removeAttrIfPresent(itemEl, 'data-dsh-recap-hidden')

  syncParentToggle(row, sessionId, state, relations)
  syncFallbackLead(row, isOrphan, relations.actions.slotLeadingActive())
}

function cleanupSidebarDom() {
  if (typeof document === 'undefined') return
  const attrs = [
    'data-dsh-recap-child',
    'data-dsh-recap-last-child',
    'data-dsh-recap-orphan',
    'data-dsh-recap-parent',
    'data-dsh-recap-hidden',
  ]
  for (const attr of attrs) {
    for (const el of document.querySelectorAll(`[${attr}]`)) {
      el.removeAttribute(attr)
      el.style.removeProperty('--dsh-recap-depth')
    }
  }
  for (const el of document.querySelectorAll(
    '[data-dsh-recap-toggle], [data-dsh-recap-dom-lead]',
  )) {
    el.remove()
  }
}

// ── Sidebar observer & session subscription helpers ─────────────────────────

function isDocumentVisible() {
  return typeof document !== 'undefined' && document.visibilityState === 'visible'
}

function readDomSessionIdsSignature() {
  if (typeof document === 'undefined') return ''
  const rows = document.querySelectorAll(`[${ROW_KEY_ATTR}^="${SESSION_PREFIX}"]`)
  const ids = new Set()
  for (const row of rows) {
    const key = row.getAttribute(ROW_KEY_ATTR) ?? ''
    const sessionId = key.slice(SESSION_PREFIX.length)
    if (sessionId) ids.add(sessionId)
  }
  return [...ids].sort().join(',')
}

function findSidebarRoot() {
  if (typeof document === 'undefined') return null
  const firstRow = document.querySelector(`[${ROW_KEY_ATTR}^="${SESSION_PREFIX}"]`)
  if (!firstRow) return null
  return firstRow.closest('aside, nav, [role="tree"], [role="list"]') ?? firstRow.parentElement
}

function readSessionsSignature(sessions) {
  try {
    const snap = sessions?.list?.getSnapshot?.()
    if (!snap) return ''
    if (Array.isArray(snap.ids)) return snap.ids.join(',')
    if (snap.byId && typeof snap.byId === 'object') return Object.keys(snap.byId).join(',')
  } catch {}
  return ''
}

function subscribeSessionChanges(ctx, onChanged) {
  try {
    const sessions = typeof ctx?.get === 'function' ? ctx.get('sessions') : undefined
    if (typeof sessions?.list?.subscribe !== 'function') return null
    let lastSig = readSessionsSignature(sessions)
    return sessions.list.subscribe(() => {
      const nextSig = readSessionsSignature(sessions)
      if (nextSig !== lastSig) {
        lastSig = nextSig
        onChanged()
      }
    })
  } catch {
    return null
  }
}

function readSlotSessionId(props) {
  return props?.sessionId ?? props?.session?.id ?? ''
}

function registerForkSlots(slots, store, t, onLeadingState) {
  if (typeof slots?.inject !== 'function' || typeof slots?.register !== 'function') return

  function ForkRowLeading(props) {
    const snap = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    const id = readSlotSessionId(props)
    const node = snap.byId[id]
    if (!node?.isFork || snap.nestedIds.has(id)) return null
    return React.createElement(
      'span',
      {
        className: 'dsh-recap-fork-lead',
        'data-dsh-recap-slot-lead': '',
        'data-kind': 'orphan',
        'aria-hidden': 'true',
        title: buildHoverLabel(node, snap.byId, t),
      },
      '⑂',
    )
  }

  function ForkRowHover(props) {
    const snap = React.useSyncExternalStore(store.subscribe, store.getSnapshot)
    const id = readSlotSessionId(props)
    const node = snap.byId[id]
    if (!node?.isFork) return null
    const label = buildHoverLabel(node, snap.byId, t)
    if (!label) return null
    return React.createElement(
      'span',
      { className: 'dsh-recap-fork-hover', 'data-dsh-recap-hover': '' },
      label,
    )
  }

  slots.inject('sidebar.session.row.leading', () => {
    onLeadingState(true)
    const dispose = slots.register(
      { name: 'sidebar.session.row.leading', id: 'session-recap-fork-leading', order: 20 },
      ForkRowLeading,
    )
    return () => {
      onLeadingState(false)
      dispose?.()
    }
  })

  slots.inject('sidebar.session.row.hover', () =>
    slots.register(
      { name: 'sidebar.session.row.hover', id: 'session-recap-fork-hover', order: 20 },
      ForkRowHover,
    ),
  )
}

function resolveSessionsService(targetCtx) {
  try {
    if (typeof targetCtx?.get === 'function') {
      const svc = targetCtx.get('sessions')
      if (svc) return svc
    }
    return targetCtx?.sessions
  } catch {
    return undefined
  }
}

function disposeInjectHandle(handle) {
  try {
    if (typeof handle === 'function') handle()
    else if (typeof handle?.dispose === 'function') handle.dispose()
  } catch {}
}

function wrapSessionsFork(sessions, apiFetch, onMetaRecorded) {
  if (!sessions || typeof sessions !== 'object') return null
  const origFork = sessions.fork
  if (typeof origFork !== 'function' || origFork[FORK_WRAPPED]) return null

  const wrappedFork = async function recapWrappedFork(opts, ...rest) {
    const parentId = typeof opts?.sessionId === 'string' ? opts.sessionId.trim() : ''
    const increaseTitle = Boolean(opts?.increaseTitle)
    const childId = await origFork.call(this, opts, ...rest)
    if (typeof childId === 'string' && childId && parentId && childId !== parentId) {
      await postForkMetaWithTimeout(
        apiFetch,
        { sessionId: childId, parentId, increaseTitle },
        FORK_META_TIMEOUT_MS,
      )
      try {
        onMetaRecorded?.()
      } catch {}
    }
    return childId
  }
  wrappedFork[FORK_WRAPPED] = true

  try {
    sessions.fork = wrappedFork
    if (sessions.fork !== wrappedFork) return null
  } catch {
    return null
  }

  return () => {
    try {
      if (sessions.fork === wrappedFork) sessions.fork = origFork
    } catch {}
  }
}

function installForkInterceptor(ctx, apiFetch, onMetaRecorded) {
  let disposed = false
  let restore = null
  let injectHandle = null

  const initialSessions = resolveSessionsService(ctx)
  if (initialSessions) {
    restore = wrapSessionsFork(initialSessions, apiFetch, onMetaRecorded)
  } else if (typeof ctx?.inject === 'function') {
    try {
      injectHandle = ctx.inject(['sessions'], (child) => {
        if (disposed || restore) return
        const sessions = resolveSessionsService(child)
        if (sessions) restore = wrapSessionsFork(sessions, apiFetch, onMetaRecorded)
      })
    } catch {}
  }

  return () => {
    disposed = true
    disposeInjectHandle(injectHandle)
    injectHandle = null
    const fn = restore
    restore = null
    fn?.()
  }
}

function fallbackTranslator(key) {
  return key
}

/**
 * Mount Fork visibility slots and sidebar tree nesting observer.
 * @param {any} ctx
 * @param {{ t?: Function, lang?: string, apiFetch?: Function }} [options]
 */
export function applyForkClient(ctx, options = {}) {
  const t = typeof options.t === 'function' ? options.t : fallbackTranslator
  const apiFetch = options.apiFetch
  const store = createForkStore()

  let slotLeadingActive = false
  let syncing = false
  let disposed = false
  let debounceTimer = null
  let pendingDomCheck = false
  let lastDomSessionSig = readDomSessionIdsSignature()
  let refreshSeq = 0
  let observedTarget = null
  let observer = null

  const actions = {
    t,
    slotLeadingActive: () => slotLeadingActive,
    onToggle(parentId) {
      if (!parentId) return
      store.toggleCollapsed(parentId)
      syncSidebarForks()
    },
  }

  function attachObserver() {
    if (disposed || typeof MutationObserver === 'undefined' || typeof document === 'undefined') {
      return
    }
    const target = findSidebarRoot() ?? document.body
    if (!target || target === observedTarget) return
    observer?.disconnect()
    observedTarget = target
    observer = new MutationObserver(() => {
      if (!syncing) scheduleSync(true)
    })
    observer.observe(target, { childList: true, subtree: true })
  }

  function syncSidebarForks() {
    if (disposed || syncing) return
    syncing = true
    try {
      const state = store.getSnapshot()
      const allNested = new Set()
      for (const [container, entries] of groupRowsByContainer()) {
        const relations = buildContainerRelations(entries, state.byId)
        relations.lastChildIds = collectLastChildIds(relations.childrenByParent)
        relations.actions = actions
        reorderContainerRows(container, entries, relations)
        for (const entry of entries) applyRowDecorations(entry, state, relations)
        for (const id of relations.nested) allNested.add(id)
      }
      store.setNestedIds(allNested)
      if (observedTarget && !observedTarget.isConnected) observedTarget = null
      attachObserver()
    } finally {
      syncing = false
    }
  }

  function refreshIfDomSessionsChanged() {
    const nextSig = readDomSessionIdsSignature()
    if (nextSig === lastDomSessionSig) return
    lastDomSessionSig = nextSig
    void refreshForkTree()
  }

  function scheduleSync(checkDomSessions = false) {
    if (disposed) return
    if (checkDomSessions) pendingDomCheck = true
    if (debounceTimer !== null) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      const shouldCheck = pendingDomCheck
      pendingDomCheck = false
      syncSidebarForks()
      if (shouldCheck) refreshIfDomSessionsChanged()
    }, SYNC_DEBOUNCE_MS)
  }

  async function refreshForkTree() {
    const seq = ++refreshSeq
    const payload = await fetchForkTree(apiFetch)
    if (disposed || !payload || seq !== refreshSeq) return
    store.setTreeData(payload.tree, payload.byId)
    syncSidebarForks()
  }

  registerForkSlots(ctx?.slots, store, t, (active) => {
    slotLeadingActive = active
    scheduleSync(false)
  })

  attachObserver()
  void refreshForkTree()

  const triggerVisibleRefresh = () => {
    if (!isDocumentVisible()) return
    void refreshForkTree()
  }
  const triggerSessionRefresh = () => {
    void refreshForkTree()
  }
  const heartbeatId = setInterval(triggerVisibleRefresh, HEARTBEAT_INTERVAL_MS)
  globalThis.addEventListener?.('focus', triggerVisibleRefresh)
  const unsubSessions = subscribeSessionChanges(ctx, triggerSessionRefresh)
  const unsubForkInterceptor = installForkInterceptor(ctx, apiFetch, () => {
    if (!disposed) void refreshForkTree()
  })

  ctx?.effect?.(() => {
    return () => {
      disposed = true
      clearInterval(heartbeatId)
      if (debounceTimer !== null) clearTimeout(debounceTimer)
      observer?.disconnect()
      globalThis.removeEventListener?.('focus', triggerVisibleRefresh)
      unsubSessions?.()
      unsubForkInterceptor?.()
      cleanupSidebarDom()
    }
  }, 'session-recap: fork tree cleanup')
}
