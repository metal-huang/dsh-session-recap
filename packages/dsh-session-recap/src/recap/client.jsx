/**
 * Client-side session recap:
 * - Native DSH 0.3+ right-margin Session Panel section (`conversation.session.panel.section`, order 300)
 *   + trailing status badge (`conversation.session.panel.section.actions`) sitting directly below
 *   Environment / Change Requests / Subagents (or independently when none of those plugins are active)
 * - Standalone right-margin folded dock (`shell.overlay`) anchored at the exact same right-margin
 *   card position & styling when `ui-session-panel` is absent or disabled (e.g., DSH 0.2.2) — never
 *   placing a status pill in the top-right header bar
 * - Composer quick toggle (`conversation.input.right`, order 25) & sidebar "..." menu item
 */

import React from 'react'
import { relativeTime } from '../shared/time.mjs'

const { useState, useEffect, useCallback, useRef, useSyncExternalStore } = React

const DEFAULT_IDLE_MINUTES = 3
const MIN_IDLE_MS = 1000
const POPUP_SELECTOR = '[role="menu"], [role="listbox"], [role="alertdialog"], [role="dialog"]'
const DEFAULT_DOCK_Z = 40
const DOC_POS_FOLLOWING = 4
const DOCK_MIN_VIEWPORT_WIDTH = 1060
const SAFE_HREF_RE = /^(?:https?:\/\/|mailto:)/i
const INLINE_RE = /(\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\))/g

// ── Shared live session recap & right-margin dock store ─────────────────────

const listeners = new Set()

let storeState = {
  activeSessionId: '',
  activeActivityKey: '',
  peekSessionId: '',
  peekDisplayTitle: '',
  panelHosted: false,
  standaloneFolded: null, // null = follow viewport room; boolean = user-chosen section fold
  panelExpanded: {},
  panelGenerateReq: {},
  readyDots: {},
  generating: {},
  summaries: {},
  recapVersions: {},
}

function emitStore() {
  for (const listener of listeners) listener()
}

function updateStore(patch) {
  storeState = { ...storeState, ...patch }
  emitStore()
}

const recapStore = {
  subscribe(listener) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  getSnapshot() {
    return storeState
  },
}

function clearReadyDot(sessionId) {
  if (!sessionId || !storeState.readyDots[sessionId]) return
  const nextDots = { ...storeState.readyDots }
  delete nextDots[sessionId]
  updateStore({ readyDots: nextDots })
}

function isRecapActivelyViewing(sessionId) {
  if (!sessionId) return false
  return Boolean(storeState.panelExpanded[sessionId])
}

function markReadyDot(sessionId) {
  if (!sessionId || isRecapActivelyViewing(sessionId)) return
  if (storeState.readyDots[sessionId]) return
  updateStore({ readyDots: { ...storeState.readyDots, [sessionId]: true } })
}

function setGenerating(sessionId, active) {
  if (!sessionId) return
  if (Boolean(storeState.generating[sessionId]) === active) return
  const next = { ...storeState.generating }
  if (active) next[sessionId] = true
  else delete next[sessionId]
  updateStore({ generating: next })
}

export function notifyRecapUpdated(sessionId) {
  if (!sessionId) return 0
  const next = (storeState.recapVersions[sessionId] ?? 0) + 1
  updateStore({ recapVersions: { ...storeState.recapVersions, [sessionId]: next } })
  return next
}

function saveSessionSummary(sessionId, info) {
  if (!sessionId || !info) return
  const prev = storeState.summaries[sessionId] ?? {}
  const nextInfo = {
    exists: typeof info.exists === 'boolean' ? info.exists : Boolean(prev.exists),
    stale: typeof info.stale === 'boolean' ? info.stale : Boolean(prev.stale),
    newEventCount:
      typeof info.newEventCount === 'number' ? info.newEventCount : (prev.newEventCount ?? 0),
    isFork: typeof info.isFork === 'boolean' ? info.isFork : Boolean(prev.isFork),
    totalTurns: typeof info.totalTurns === 'number' ? info.totalTurns : (prev.totalTurns ?? 0),
    ownTurns: typeof info.ownTurns === 'number' ? info.ownTurns : (prev.ownTurns ?? 0),
    inheritedTurns:
      typeof info.inheritedTurns === 'number' ? info.inheritedTurns : (prev.inheritedTurns ?? 0),
    headline: typeof info.headline === 'string' ? info.headline : (prev.headline ?? ''),
    parent: info.parent !== undefined ? info.parent : (prev.parent ?? null),
    generatedAt: info.generatedAt ?? prev.generatedAt ?? null,
    title: info.title ?? prev.title ?? '',
  }
  updateStore({ summaries: { ...storeState.summaries, [sessionId]: nextInfo } })
}

function recordRecapResponse(sessionId, res, exists) {
  const nextNew = typeof res.newEventCount === 'number' ? res.newEventCount : 0
  saveSessionSummary(sessionId, {
    exists,
    stale: exists ? nextNew > 0 : true,
    newEventCount: nextNew,
    isFork: Boolean(res.isFork || res.meta?.isFork),
    totalTurns: typeof res.totalTurns === 'number' ? res.totalTurns : res.meta?.totalTurns,
    ownTurns: typeof res.ownTurns === 'number' ? res.ownTurns : res.meta?.ownTurns,
    inheritedTurns:
      typeof res.inheritedTurns === 'number' ? res.inheritedTurns : res.meta?.inheritedTurns,
    headline: exists && res.markdown ? extractHeadline(res.markdown) : '',
    parent: res.parent ?? res.meta?.parent ?? undefined,
    generatedAt: res.meta?.generatedAt ?? null,
    title: res.meta?.title ?? '',
  })
}

function setPanelHosted(hosted) {
  if (storeState.panelHosted === hosted) return
  updateStore({ panelHosted: hosted })
}

function setPanelExpanded(sessionId, expanded) {
  if (!sessionId || Boolean(storeState.panelExpanded[sessionId]) === expanded) return
  updateStore({ panelExpanded: { ...storeState.panelExpanded, [sessionId]: expanded } })
}

function setStandaloneFolded(folded) {
  if (storeState.standaloneFolded === folded) return
  updateStore({ standaloneFolded: folded })
}

function setActiveSessionContext(sessionId, activityKey) {
  const nextId = sessionId || ''
  const nextKey = activityKey || ''
  if (storeState.activeSessionId === nextId && storeState.activeActivityKey === nextKey) return
  const sessionChanged = Boolean(
    nextId && storeState.activeSessionId && storeState.activeSessionId !== nextId,
  )
  const patch = { activeSessionId: nextId, activeActivityKey: nextKey }
  if (storeState.peekSessionId && (storeState.peekSessionId === nextId || sessionChanged)) {
    patch.peekSessionId = ''
    patch.peekDisplayTitle = ''
  }
  updateStore(patch)
}

function clearActiveSessionContext(sessionId) {
  if (!sessionId || storeState.activeSessionId !== sessionId) return
  updateStore({
    activeSessionId: '',
    activeActivityKey: '',
    peekSessionId: '',
    peekDisplayTitle: '',
  })
}

export function escapeCssIdent(value) {
  const raw = String(value ?? '')
  if (typeof globalThis.CSS?.escape === 'function') return globalThis.CSS.escape(raw)
  return raw.replace(/([^\w-])/g, (ch) => {
    const code = ch.charCodeAt(0)
    if (code <= 0x1f || code === 0x7f) return `\\${code.toString(16)} `
    return `\\${ch}`
  })
}

function findNativePanelToggles(sessionId) {
  if (typeof document === 'undefined' || !sessionId) {
    return { panelToggle: null, sectionToggle: null }
  }
  try {
    const panelId = `dsh-session-panel-${sessionId}`
    const escapedPanelId = escapeCssIdent(panelId)
    const panelToggle =
      document.getElementById(`dsh-session-panel-toggle-${sessionId}`) ??
      document.querySelector(`[aria-controls="${escapedPanelId}"]`)
    const sectionToggle = document.querySelector(
      `#${escapedPanelId} [data-session-panel-section="session-recap"][data-section-collapsed] button[aria-expanded="false"]`,
    )
    return { panelToggle, sectionToggle }
  } catch {
    return { panelToggle: null, sectionToggle: null }
  }
}

function isNativeSessionPanelHidden(sessionId) {
  const { panelToggle, sectionToggle } = findNativePanelToggles(sessionId)
  return panelToggle?.getAttribute('aria-expanded') === 'false' || Boolean(sectionToggle)
}

function ensureNativeSessionPanelVisible(sessionId) {
  const { panelToggle, sectionToggle } = findNativePanelToggles(sessionId)
  try {
    if (
      panelToggle?.getAttribute('aria-expanded') === 'false' &&
      typeof panelToggle.click === 'function'
    ) {
      panelToggle.click()
    }
    if (sectionToggle && typeof sectionToggle.click === 'function') {
      sectionToggle.click()
    }
  } catch {}
}

function consumePanelGenerateReq(sessionId) {
  if (!sessionId || !storeState.panelGenerateReq[sessionId]) return
  const next = { ...storeState.panelGenerateReq }
  delete next[sessionId]
  updateStore({ panelGenerateReq: next })
}

function expandRecapInPlace(sessionId, requestGenerate = false) {
  if (!sessionId) return
  if (storeState.panelHosted) ensureNativeSessionPanelVisible(sessionId)
  const nextDots = { ...storeState.readyDots }
  delete nextDots[sessionId]
  const patch = {
    panelExpanded: { ...storeState.panelExpanded, [sessionId]: true },
    standaloneFolded: false,
    readyDots: nextDots,
  }
  if (storeState.peekSessionId && storeState.peekSessionId !== sessionId) {
    patch.peekSessionId = ''
    patch.peekDisplayTitle = ''
  }
  if (requestGenerate) {
    patch.panelGenerateReq = {
      ...storeState.panelGenerateReq,
      [sessionId]: (storeState.panelGenerateReq[sessionId] ?? 0) + 1,
    }
  }
  updateStore(patch)
}

export function toggleActiveRecap(sessionId) {
  if (!sessionId) return
  const isPeekingOther = Boolean(storeState.peekSessionId && storeState.peekSessionId !== sessionId)
  const isExpanded = Boolean(storeState.panelExpanded[sessionId])
  const isHiddenInHost = storeState.panelHosted
    ? isNativeSessionPanelHidden(sessionId)
    : storeState.standaloneFolded === true
  if (!isPeekingOther && isExpanded && !isHiddenInHost && storeState.summaries[sessionId]?.exists) {
    setPanelExpanded(sessionId, false)
    return
  }
  expandRecapInPlace(sessionId, !storeState.summaries[sessionId]?.exists)
}

/**
 * Open or expand the recap for a given session right in the right-margin card.
 * @param {string} sessionId
 * @param {string} [displayTitle]
 * @param {{ autoGenerate?: boolean }} [opts]
 */
export function openRecapFor(sessionId, displayTitle = '', opts = {}) {
  if (!sessionId) return
  const shouldGenerate = opts.autoGenerate !== false && !storeState.summaries[sessionId]?.exists
  if (storeState.activeSessionId === sessionId) {
    if (storeState.peekSessionId) updateStore({ peekSessionId: '', peekDisplayTitle: '' })
    expandRecapInPlace(sessionId, shouldGenerate)
    return
  }
  const nextDots = { ...storeState.readyDots }
  delete nextDots[sessionId]
  const patch = {
    peekSessionId: sessionId,
    peekDisplayTitle: displayTitle || '',
    standaloneFolded: false,
    panelExpanded: { ...storeState.panelExpanded, [sessionId]: true },
    readyDots: nextDots,
  }
  if (shouldGenerate) {
    patch.panelGenerateReq = {
      ...storeState.panelGenerateReq,
      [sessionId]: (storeState.panelGenerateReq[sessionId] ?? 0) + 1,
    }
  }
  updateStore(patch)
}

/** Collapse the expanded recap back to its folded right-margin card state. */
export function closeRecap() {
  const target = storeState.peekSessionId || storeState.activeSessionId
  const patch = {}
  if (storeState.peekSessionId) {
    patch.peekSessionId = ''
    patch.peekDisplayTitle = ''
  }
  if (target && storeState.panelExpanded[target]) {
    patch.panelExpanded = { ...storeState.panelExpanded, [target]: false }
  }
  if (target && storeState.panelGenerateReq[target]) {
    const nextGenReq = { ...storeState.panelGenerateReq }
    delete nextGenReq[target]
    patch.panelGenerateReq = nextGenReq
  }
  if (Object.keys(patch).length > 0) updateStore(patch)
}

// ── Transport & formatting helpers ──────────────────────────────────────────

function fallbackRecapPost(endpoint, payload, signal) {
  const fetcher = globalThis.__DSH_TRANSPORT__?.fetch ?? fetch
  const opts = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  }
  if (signal) opts.signal = signal
  return fetcher(endpoint, opts)
}

async function postJson(apiFetch, endpoint, payload, signal) {
  try {
    const resp =
      typeof apiFetch === 'function'
        ? await apiFetch(endpoint, payload, signal)
        : await fallbackRecapPost(endpoint, payload, signal)
    const data = await resp.json().catch(() => null)
    if (data && typeof data === 'object') return data
    return { ok: false, error: `HTTP ${resp.status}` }
  } catch (error) {
    if (error?.name === 'AbortError') return { ok: false, aborted: true }
    return { ok: false, error: String(error?.message ?? error) }
  }
}

function readIdleMs(autoRecapIdleMinutes) {
  const minutes = Number(autoRecapIdleMinutes ?? DEFAULT_IDLE_MINUTES)
  const safeMinutes = Number.isFinite(minutes) ? minutes : DEFAULT_IDLE_MINUTES
  return Math.max(MIN_IDLE_MS, safeMinutes * 60_000)
}

const ERROR_CODE_KEYS = {
  empty_session: 'recap.errEmptySession',
  no_model: 'recap.errNoModel',
  empty_response: 'recap.errEmptyResponse',
  busy: 'recap.errBusy',
}

export function extractErrorMessage(res, t) {
  const fallback = typeof t === 'function' ? t('recap.failed') : String(t ?? '')
  if (!res) return fallback
  const codeKey = typeof res.code === 'string' ? ERROR_CODE_KEYS[res.code] : undefined
  if (codeKey && typeof t === 'function') {
    const localized = t(codeKey)
    if (localized && localized !== codeKey) return localized
  }
  if (typeof res.error === 'string' && res.error) return res.error
  if (typeof res.error?.message === 'string' && res.error.message) return res.error.message
  return fallback
}

function extractHeadline(markdown) {
  const lines = String(markdown ?? '').split('\n')
  for (const raw of lines) {
    const trimmed = raw.trim()
    if (!trimmed || /^#{1,6}\s/.test(trimmed) || /^```/.test(trimmed)) continue
    const clean = trimmed
      .replace(/^\s*(?:[-*•·]|\d+[.、])\s+/, '')
      .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, '$1')
      .replace(/[*`]/g, '')
      .trim()
    if (clean) return clean
  }
  return ''
}

function shortModelName(model) {
  if (typeof model !== 'string' || !model) return ''
  const slash = model.lastIndexOf('/')
  return slash >= 0 ? model.slice(slash + 1) : model
}

function formatTurnsLabel(meta, t) {
  if (!meta) return ''
  const total = typeof meta.totalTurns === 'number' ? meta.totalTurns : 0
  if (total <= 0) return ''
  if (meta.isFork) {
    const own = typeof meta.ownTurns === 'number' ? meta.ownTurns : 0
    const inherited = typeof meta.inheritedTurns === 'number' ? meta.inheritedTurns : 0
    return t('recap.turnsFork', { own, inherited })
  }
  return t('recap.turnsTotal', { count: total })
}

function parseTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function formatFreshness(meta, newEventCount, lang, t) {
  const ts = parseTimestamp(meta?.generatedAt)
  if (ts === null) return ''
  const rel = relativeTime(ts, Date.now(), lang)
  const displayTime = lang === 'zh' && /^\d/.test(rel) ? ` ${rel}` : rel
  if (newEventCount > 0) {
    return t('recap.freshnessWithNew', { time: displayTime, count: newEventCount })
  }
  return t('recap.freshnessNoNew', { time: displayTime })
}

function jumpToSession(ctx, targetId) {
  if (!targetId) return
  try {
    const uiWorkspace = typeof ctx?.get === 'function' ? ctx.get('uiWorkspace') : ctx?.uiWorkspace
    if (typeof uiWorkspace?.openSession === 'function') {
      uiWorkspace.openSession(targetId)
    } else {
      const sessions = typeof ctx?.get === 'function' ? ctx.get('sessions') : ctx?.sessions
      sessions?.open?.(targetId)
    }
  } catch {}
  updateStore({
    peekSessionId: '',
    peekDisplayTitle: '',
    panelExpanded: { ...storeState.panelExpanded, [targetId]: true },
  })
}

function fallbackTranslator(key) {
  return key
}

function readSessionActivityKey(useSession) {
  if (typeof useSession !== 'function') return ''
  try {
    return useSession((s) => `${s?.openState ?? ''}:${s?.running ? 1 : 0}:${s?.seq ?? ''}`)
  } catch {
    return ''
  }
}

// ── Safe lightweight Markdown renderer (no dangerouslySetInnerHTML) ─────────

function renderInlineMatch(match, key) {
  if (match[2] !== undefined) return <strong key={key}>{match[2]}</strong>
  if (match[3] !== undefined) return <code key={key}>{match[3]}</code>
  const label = match[4]
  const href = match[5]
  if (SAFE_HREF_RE.test(href)) {
    return (
      <a key={key} href={href} target="_blank" rel="noopener noreferrer">
        {label}
      </a>
    )
  }
  return label
}

function renderInline(text) {
  const source = String(text ?? '')
  const parts = []
  let lastIndex = 0
  let key = 0
  INLINE_RE.lastIndex = 0
  let match = INLINE_RE.exec(source)
  while (match !== null) {
    if (match.index > lastIndex) parts.push(source.slice(lastIndex, match.index))
    parts.push(renderInlineMatch(match, `i${key++}`))
    lastIndex = INLINE_RE.lastIndex
    match = INLINE_RE.exec(source)
  }
  if (lastIndex < source.length) parts.push(source.slice(lastIndex))
  return parts
}

function pushListItem(state, ordered, itemText) {
  state.flushPara()
  if (!state.list || state.list.ordered !== ordered) {
    state.flushList()
    state.list = { ordered, items: [] }
  }
  state.list.items.push(itemText)
}

function handleCodeFence(raw, line, state) {
  if (state.code !== null) {
    if (/^```/.test(line)) {
      state.out.push(<pre key={`c${state.nextKey()}`}>{state.code.join('\n')}</pre>)
      state.code = null
    } else {
      state.code.push(raw)
    }
    return true
  }
  if (/^```/.test(line)) {
    state.flushPara()
    state.flushList()
    state.code = []
    return true
  }
  return false
}

function processMarkdownLine(raw, state) {
  const line = raw.replace(/\s+$/, '')
  if (handleCodeFence(raw, line, state)) return

  const heading = /^(#{1,6})\s+(.*)$/.exec(line)
  if (heading) {
    state.flushPara()
    state.flushList()
    const Tag = heading[1].length <= 2 ? 'h3' : 'h4'
    state.out.push(<Tag key={`h${state.nextKey()}`}>{renderInline(heading[2])}</Tag>)
    return
  }

  const bullet = /^\s*(?:[-*•·])\s+(.*)$/.exec(line)
  if (bullet) {
    pushListItem(state, false, bullet[1])
    return
  }

  const ordered = /^\s*\d+[.、]\s+(.*)$/.exec(line)
  if (ordered) {
    pushListItem(state, true, ordered[1])
    return
  }

  if (line.trim() === '') {
    state.flushPara()
    state.flushList()
    return
  }

  state.flushList()
  state.para.push(line.trim())
}

function renderMarkdown(markdown) {
  const lines = String(markdown ?? '').split('\n')
  let keySeq = 0
  const state = {
    out: [],
    list: null,
    para: [],
    code: null,
    nextKey: () => keySeq++,
    flushPara() {
      if (state.para.length === 0) return
      state.out.push(<p key={`p${state.nextKey()}`}>{renderInline(state.para.join(' '))}</p>)
      state.para = []
    },
    flushList() {
      if (!state.list) return
      const Tag = state.list.ordered ? 'ol' : 'ul'
      state.out.push(
        <Tag key={`l${state.nextKey()}`}>
          {state.list.items.map((item, idx) => (
            <li key={idx}>{renderInline(item)}</li>
          ))}
        </Tag>,
      )
      state.list = null
    },
  }

  for (const raw of lines) processMarkdownLine(raw, state)
  state.flushPara()
  state.flushList()
  if (state.code !== null) {
    state.out.push(<pre key={`c${state.nextKey()}`}>{state.code.join('\n')}</pre>)
  }
  return state.out
}

// ── Shared SVG icons ────────────────────────────────────────────────────────

function RecapIcon({ size = 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ flex: 'none', display: 'block' }}
    >
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M8 4.8V8.1L10.3 9.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ChevronIcon({ up = false }) {
  return (
    <svg
      className="dsh-recap-pill-chevron"
      viewBox="0 0 12 12"
      width="12"
      height="12"
      fill="none"
      aria-hidden="true"
    >
      <path
        d={up ? 'M3 7.5L6 4.5L9 7.5' : 'M3 4.5L6 7.5L9 4.5'}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

// ── Esc layering & right-margin dock geometry helpers ───────────────────────

function isVisiblePopup(el) {
  if (!el || typeof el.getClientRects !== 'function') return false
  if (el.getClientRects().length === 0) return false
  const style = globalThis.getComputedStyle?.(el)
  if (!style) return true
  return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'
}

function findCommonAncestor(a, b) {
  if (!a || !b) return null
  const ancestors = new Set()
  for (let node = a; node; node = node.parentElement) ancestors.add(node)
  for (let node = b; node; node = node.parentElement) {
    if (ancestors.has(node)) return node
  }
  return null
}

function getEffectiveZIndex(el, stopAncestor) {
  let result = null
  let curr = el
  while (curr && curr !== stopAncestor && curr.nodeType === 1) {
    const raw = globalThis.getComputedStyle?.(curr)?.zIndex
    const parsed = Number.parseInt(raw, 10)
    if (Number.isFinite(parsed)) result = parsed
    curr = curr.parentElement
  }
  return result
}

function isAfterInDom(cardEl, el) {
  if (!cardEl || typeof cardEl.compareDocumentPosition !== 'function') return false
  const mask = globalThis.Node?.DOCUMENT_POSITION_FOLLOWING ?? DOC_POS_FOLLOWING
  return Boolean(cardEl.compareDocumentPosition(el) & mask)
}

function isPopupAboveCard(el, cardEl) {
  if (!isVisiblePopup(el)) return false
  if (cardEl && cardEl.contains(el)) return true
  const common = findCommonAncestor(cardEl, el)
  const ownZ = (cardEl ? getEffectiveZIndex(cardEl, common) : null) ?? DEFAULT_DOCK_Z
  const popupZ = getEffectiveZIndex(el, common)
  if (popupZ === null) return false
  if (popupZ > ownZ) return true
  return popupZ === ownZ && isAfterInDom(cardEl, el)
}

function hasOverlayingPopup(cardEl) {
  if (typeof document === 'undefined') return false
  const popups = document.querySelectorAll(POPUP_SELECTOR)
  for (const el of popups) {
    if (el === cardEl || (cardEl && el.contains(cardEl))) continue
    if (isPopupAboveCard(el, cardEl)) return true
  }
  return false
}

function shouldHandleEscape(event, cardEl) {
  if (event.key !== 'Escape' || event.defaultPrevented) return false
  return !hasOverlayingPopup(cardEl)
}

function measureHeaderBottom(container) {
  const header = container?.querySelector?.('header') ?? document.querySelector('main header')
  const tablist = container?.querySelector?.('[role="tablist"]')
  const headerBottom = header ? header.getBoundingClientRect().bottom : 0
  const tabBottom = tablist ? tablist.getBoundingClientRect().bottom : 0
  return Math.max(76, Math.round(Math.max(headerBottom, tabBottom)))
}

function computeDockGeometry() {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { top: 88, right: 12, maxHeight: 560, fitsDocked: true }
  }
  const scroll = document.querySelector('[data-conversation-scroll]')
  const container =
    scroll ??
    document.querySelector('[data-conversation-content]') ??
    document.querySelector('main')
  if (!container)
    return { top: 88, right: 12, maxHeight: 560, fitsDocked: window.innerWidth >= 1280 }

  const rect = container.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) {
    return { top: 88, right: 12, maxHeight: 560, fitsDocked: window.innerWidth >= 1280 }
  }
  const top =
    scroll && rect.top >= 48 ? Math.round(rect.top + 12) : measureHeaderBottom(container) + 12
  const right = Math.max(8, Math.round(window.innerWidth - rect.right + 12))
  const maxHeight = Math.max(220, Math.round(rect.bottom - top - 168))
  const fitsDocked = rect.width >= DOCK_MIN_VIEWPORT_WIDTH
  return { top, right, maxHeight, fitsDocked }
}

function useRightMarginDockGeometry(sessionId) {
  const [geo, setGeo] = useState(computeDockGeometry)

  useEffect(() => {
    const sync = () => {
      const next = computeDockGeometry()
      setGeo((prev) =>
        prev.top === next.top &&
        prev.right === next.right &&
        prev.maxHeight === next.maxHeight &&
        prev.fitsDocked === next.fitsDocked
          ? prev
          : next,
      )
    }
    sync()
    globalThis.addEventListener?.('resize', sync)

    let ro = null
    if (typeof ResizeObserver === 'function' && typeof document !== 'undefined') {
      const target =
        document.querySelector('[data-conversation-scroll]') ??
        document.querySelector('[data-conversation-content]') ??
        document.querySelector('main') ??
        document.body
      if (target) {
        ro = new ResizeObserver(sync)
        ro.observe(target)
      }
    }

    return () => {
      globalThis.removeEventListener?.('resize', sync)
      ro?.disconnect()
    }
  }, [sessionId])

  return geo
}

function useStandaloneGutterReserve(active, sessionId) {
  useEffect(() => {
    if (!active || typeof document === 'undefined') return undefined
    const content = document.querySelector(
      '[data-conversation-content]:not([data-conversation-variant="embedded"])',
    )
    if (!content) return undefined
    const prev = content.style.getPropertyValue('--dsh-chat-end-reserve')
    content.style.setProperty('--dsh-chat-end-reserve', '348px')
    return () => {
      if (prev) content.style.setProperty('--dsh-chat-end-reserve', prev)
      else content.style.removeProperty('--dsh-chat-end-reserve')
    }
  }, [active, sessionId])
}

// ── Live data hydration, idle auto-recap & copy feedback ────────────────────

function useIdleAutoRecap(sessionId, { apiFetch, getLang, enabled, idleMinutes, onGenerated }) {
  const onGeneratedRef = useRef(onGenerated)
  onGeneratedRef.current = onGenerated

  useEffect(() => {
    if (!enabled || !sessionId) return undefined
    let timer = null
    let controller = null
    let disposed = false

    const runSilentRecap = async () => {
      if (disposed || isRecapActivelyViewing(sessionId)) return
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      const current = await postJson(
        apiFetch,
        '/api/session-recap/recap/get',
        { sessionId },
        signal,
      )
      const newCount = typeof current?.newEventCount === 'number' ? current.newEventCount : 0
      if (
        disposed ||
        signal.aborted ||
        !current?.ok ||
        newCount <= 0 ||
        current.hasContent === false
      ) {
        return
      }
      if (isRecapActivelyViewing(sessionId)) return
      const generated = await postJson(
        apiFetch,
        '/api/session-recap/recap',
        { sessionId, refresh: true, uiLanguage: getLang() },
        signal,
      )
      if (!disposed && !signal.aborted && generated?.ok) {
        recordRecapResponse(sessionId, generated, true)
        markReadyDot(sessionId)
        notifyRecapUpdated(sessionId)
        onGeneratedRef.current?.(generated)
      }
    }

    const schedule = () => {
      if (disposed) return
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        void runSilentRecap()
      }, readIdleMs(idleMinutes))
    }

    schedule()
    const onActivity = () => schedule()
    globalThis.addEventListener?.('keydown', onActivity)

    return () => {
      disposed = true
      if (timer !== null) clearTimeout(timer)
      controller?.abort()
      globalThis.removeEventListener?.('keydown', onActivity)
    }
  }, [enabled, sessionId, apiFetch, getLang, idleMinutes])
}

function useRecapCardData(sessionId, { apiFetch, getLang, t, activityKey, recapVersion = 0 }) {
  const [markdown, setMarkdown] = useState('')
  const [meta, setMeta] = useState(null)
  const [newEventCount, setNewEventCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [isRegenerating, setIsRegenerating] = useState(false)
  const [error, setError] = useState('')
  const controllerRef = useRef(null)
  const probeControllerRef = useRef(null)
  const generatingRef = useRef(false)
  const errorCodeRef = useRef('')
  const reqSeqRef = useRef(0)
  const mountedKeyRef = useRef('')
  const seenVersionRef = useRef(recapVersion)

  const applySuccess = useCallback(
    (res, clearDot = true) => {
      const nextNew = typeof res.newEventCount === 'number' ? res.newEventCount : 0
      errorCodeRef.current = ''
      setMarkdown(res.markdown ?? '')
      setMeta(res.meta ?? null)
      setNewEventCount(nextNew)
      setError('')
      if (clearDot) clearReadyDot(sessionId)
      recordRecapResponse(sessionId, res, true)
    },
    [sessionId],
  )

  const applyExternal = useCallback(
    (res, clearDot = false) => {
      if (generatingRef.current) return
      probeControllerRef.current?.abort()
      reqSeqRef.current += 1
      seenVersionRef.current = Math.max(
        seenVersionRef.current,
        storeState.recapVersions[sessionId] ?? 0,
      )
      applySuccess(res, clearDot)
    },
    [sessionId, applySuccess],
  )

  const applyProbe = useCallback(
    (saved) => {
      if (!saved?.ok) return
      if (saved.exists) {
        applySuccess(saved, false)
        return
      }
      recordRecapResponse(sessionId, saved, false)
      setNewEventCount(typeof saved.newEventCount === 'number' ? saved.newEventCount : 0)
      if (errorCodeRef.current === 'empty_session' && saved.hasContent) {
        errorCodeRef.current = ''
        setError('')
      }
    },
    [sessionId, applySuccess],
  )

  const applyFailure = useCallback(
    (res) => {
      if (res?.saved?.markdown) {
        setMarkdown((prev) => prev || res.saved.markdown)
        setMeta((prev) => prev || res.saved.meta || null)
      }
      if (typeof res?.newEventCount === 'number') setNewEventCount(res.newEventCount)
      errorCodeRef.current = typeof res?.code === 'string' ? res.code : ''
      setError(extractErrorMessage(res, t))
    },
    [t],
  )

  const regenerate = useCallback(
    async (hasExisting) => {
      controllerRef.current?.abort()
      probeControllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      const seq = ++reqSeqRef.current
      generatingRef.current = true
      errorCodeRef.current = ''
      setLoading(true)
      setIsRegenerating(hasExisting)
      setGenerating(sessionId, true)
      setError('')

      const res = await postJson(
        apiFetch,
        '/api/session-recap/recap',
        { sessionId, refresh: hasExisting, uiLanguage: getLang() },
        controller.signal,
      )
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      setGenerating(sessionId, false)
      generatingRef.current = false
      if (res?.ok) {
        applySuccess(res, true)
        seenVersionRef.current = notifyRecapUpdated(sessionId)
      } else {
        applyFailure(res)
      }
      setLoading(false)
      setIsRegenerating(false)
    },
    [apiFetch, sessionId, getLang, applySuccess, applyFailure],
  )

  useEffect(() => {
    mountedKeyRef.current = `${sessionId}:${activityKey ?? ''}`
    seenVersionRef.current = storeState.recapVersions[sessionId] ?? 0
    controllerRef.current?.abort()
    probeControllerRef.current?.abort()
    generatingRef.current = false
    errorCodeRef.current = ''
    const controller = new AbortController()
    controllerRef.current = controller
    const seq = ++reqSeqRef.current
    setLoading(true)
    setIsRegenerating(false)
    setError('')

    void (async () => {
      const saved = await postJson(
        apiFetch,
        '/api/session-recap/recap/get',
        { sessionId },
        controller.signal,
      )
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      if (saved?.ok && saved.exists) {
        applySuccess(saved, false)
        setLoading(false)
        return
      }
      if (saved?.ok) recordRecapResponse(sessionId, saved, false)
      setMarkdown('')
      setMeta(null)
      setNewEventCount(typeof saved?.newEventCount === 'number' ? saved.newEventCount : 0)
      setLoading(false)
    })()

    return () => {
      const wasGenerating = generatingRef.current
      generatingRef.current = false
      reqSeqRef.current += 1
      controller.abort()
      if (controllerRef.current && controllerRef.current !== controller) {
        controllerRef.current.abort()
      }
      controllerRef.current = null
      if (wasGenerating) setGenerating(sessionId, false)
    }
  }, [sessionId, apiFetch, applySuccess])

  useEffect(() => {
    if (!sessionId) return undefined
    let disposed = false

    const silentProbe = async () => {
      if (generatingRef.current) return
      probeControllerRef.current?.abort()
      const probeController = new AbortController()
      probeControllerRef.current = probeController
      const probeSeq = reqSeqRef.current
      const saved = await postJson(
        apiFetch,
        '/api/session-recap/recap/get',
        { sessionId },
        probeController.signal,
      )
      if (
        disposed ||
        probeController.signal.aborted ||
        generatingRef.current ||
        probeSeq !== reqSeqRef.current
      ) {
        return
      }
      applyProbe(saved)
    }

    const versionChanged = recapVersion > seenVersionRef.current
    if (versionChanged) seenVersionRef.current = recapVersion
    const currentKey = `${sessionId}:${activityKey ?? ''}`
    if (mountedKeyRef.current !== currentKey || versionChanged) {
      mountedKeyRef.current = currentKey
      void silentProbe()
    }
    const onFocus = () => void silentProbe()
    globalThis.addEventListener?.('focus', onFocus)

    return () => {
      disposed = true
      probeControllerRef.current?.abort()
      globalThis.removeEventListener?.('focus', onFocus)
    }
  }, [sessionId, activityKey, recapVersion, apiFetch, applyProbe])

  return {
    markdown,
    meta,
    newEventCount,
    loading,
    isRegenerating,
    error,
    regenerate,
    applyExternal,
  }
}

export async function copyTextToClipboard(text) {
  if (!text) return false
  try {
    if (typeof globalThis.navigator?.clipboard?.writeText === 'function') {
      await globalThis.navigator.clipboard.writeText(text)
      return true
    }
  } catch {}
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false
  let textarea = null
  let activeEl = null
  try {
    activeEl = document.activeElement
    textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    textarea.style.opacity = '0'
    document.body?.appendChild(textarea)
    textarea.focus({ preventScroll: true })
    textarea.select()
    return Boolean(document.execCommand('copy'))
  } catch {
    return false
  } finally {
    try {
      textarea?.remove?.()
    } catch {}
    if (activeEl && typeof activeEl.focus === 'function') {
      try {
        activeEl.focus({ preventScroll: true })
      } catch {}
    }
  }
}

function useCopyFeedback(text) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimeout(timerRef.current)
    }
  }, [])

  const copy = useCallback(() => {
    if (!text) return
    void copyTextToClipboard(text).then((ok) => {
      if (!ok || !mountedRef.current) return
      setCopied(true)
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopied(false)
      }, 1500)
    })
  }, [text])

  return { copied, copy }
}

// ── Unified SessionPanel / Right-Margin Card UI ─────────────────────────────

function LineageStrip({ parent, siblings, ctx, t }) {
  const sibList = Array.isArray(siblings) ? siblings : []
  const parentRef = parent && parent.id ? parent : null
  if (!parentRef && sibList.length === 0) return null

  return (
    <div className="dsh-recap-panel-lineage" data-dsh-recap-family="">
      {parentRef && (
        <div className="dsh-recap-family-group">
          <span className="dsh-recap-family-label">⑂ {t('recap.lineageParent')}</span>
          <button
            type="button"
            data-dsh-recap-jump={parentRef.id}
            title={parentRef.title || t('recap.untitled')}
            onClick={() => jumpToSession(ctx, parentRef.id)}
          >
            <span>{parentRef.title || t('recap.untitled')}</span>
            <span aria-hidden="true">↗</span>
          </button>
        </div>
      )}
      {sibList.length > 0 && (
        <div className="dsh-recap-family-group">
          <span className="dsh-recap-family-label">{t('recap.lineageSiblings')}</span>
          {sibList.map((sib) => (
            <button
              key={sib.id}
              type="button"
              data-dsh-recap-jump={sib.id}
              title={sib.title || t('recap.untitled')}
              onClick={() => jumpToSession(ctx, sib.id)}
            >
              <span>{sib.title || t('recap.untitled')}</span>
              <span aria-hidden="true">↗</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function formatPanelBadge({ isGenerating, hasDot, summary, t }) {
  if (isGenerating) return { text: '…', stale: false }
  if (summary?.exists && summary.newEventCount > 0) {
    return { text: `+${summary.newEventCount}`, stale: true }
  }
  if (hasDot) return { text: t('recap.pillReady'), stale: true }
  if (summary?.isFork && (summary.totalTurns ?? 0) > 0) {
    return {
      text: `⑂ ${summary.ownTurns ?? 0}/${summary.inheritedTurns ?? 0}`,
      stale: false,
    }
  }
  if (summary?.exists && (summary.totalTurns ?? 0) > 0) {
    return { text: t('recap.turnsTotal', { count: summary.totalTurns }), stale: false }
  }
  return { text: '', stale: false }
}

function PanelFoldRow({ expanded, onToggle, t }) {
  return (
    <div data-session-panel-row="fold">
      <button
        type="button"
        data-row-part="body"
        data-dsh-recap-panel-toggle=""
        aria-expanded={expanded ? 'true' : 'false'}
        onClick={onToggle}
      >
        <span data-row-part="icon" aria-hidden="true">
          <ChevronIcon up={expanded} />
        </span>
        <span data-row-part="content">
          {expanded ? t('recap.panelCollapse') : t('recap.panelExpand')}
        </span>
      </button>
    </div>
  )
}

function PanelExpandedContent({ data, ctx, t, getLang, onGenerate, onCollapse }) {
  const { copied, copy } = useCopyFeedback(data.markdown)
  const freshness = formatFreshness(data.meta, data.newEventCount, getLang(), t)
  const modelLabel = shortModelName(data.meta?.model)
  const regenDisabled = data.loading || data.newEventCount === 0

  return (
    <div className="dsh-recap-panel-expanded" data-dsh-recap-panel-expanded="">
      <LineageStrip parent={data.meta?.parent} siblings={data.meta?.siblings} ctx={ctx} t={t} />
      {data.loading && data.isRegenerating && (
        <div className="dsh-recap-refreshing" role="status">
          {t('recap.refreshing')}
        </div>
      )}
      <div className="dsh-recap-md" data-refreshing={data.isRegenerating ? 'true' : undefined}>
        {renderMarkdown(data.markdown)}
      </div>
      {data.error && (
        <div className="dsh-recap-panel-error" role="alert" data-dsh-recap-error="">
          {data.error}
        </div>
      )}
      <div className="dsh-recap-panel-bar" data-dsh-recap-statusbar="">
        <span>{[freshness, modelLabel].filter(Boolean).join(' · ')}</span>
        <div className="dsh-recap-panel-btns">
          <button
            type="button"
            className="dsh-recap-panel-btn"
            data-dsh-recap-copy=""
            onClick={copy}
          >
            {copied ? t('recap.copied') : t('recap.copy')}
          </button>
          <button
            type="button"
            className="dsh-recap-panel-btn dsh-recap-panel-btn-primary"
            data-dsh-recap-regen=""
            disabled={regenDisabled}
            title={regenDisabled && !data.loading ? t('recap.noNewTooltip') : undefined}
            onClick={onGenerate}
          >
            {t('recap.regenerate')}
          </button>
        </div>
      </div>
      <PanelFoldRow expanded={true} onToggle={onCollapse} t={t} />
    </div>
  )
}

function PanelCompactSummary({ data, summary, ctx, t, getLang, onExpand, onGenerate }) {
  const hasMarkdown = Boolean(data.markdown)
  const parent = data.meta?.parent ?? summary?.parent ?? null
  const turnsLabel =
    formatTurnsLabel(data.meta, t) ||
    formatTurnsLabel(
      summary
        ? {
            isFork: summary.isFork,
            totalTurns: summary.totalTurns,
            ownTurns: summary.ownTurns,
            inheritedTurns: summary.inheritedTurns,
          }
        : null,
      t,
    )

  if (data.loading && !hasMarkdown) {
    return (
      <div className="dsh-recap-panel-loading" role="status">
        {t('recap.loading')}
      </div>
    )
  }

  if (!hasMarkdown) {
    return (
      <>
        <LineageStrip parent={parent} siblings={null} ctx={ctx} t={t} />
        <div data-session-panel-row="">
          <button
            type="button"
            data-row-part="body"
            data-dsh-recap-panel-gen=""
            onClick={onGenerate}
          >
            <span data-row-part="icon" aria-hidden="true">
              <RecapIcon size={15} />
            </span>
            <span data-row-part="content">{t('recap.panelGenerate')}</span>
          </button>
          {turnsLabel && <span data-row-part="trailing">{turnsLabel}</span>}
        </div>
        {data.error && (
          <div className="dsh-recap-panel-error" role="alert" data-dsh-recap-error="">
            {data.error}
          </div>
        )}
      </>
    )
  }

  const headline = extractHeadline(data.markdown) || t('recap.pillRecapped')
  const freshness = formatFreshness(data.meta, data.newEventCount, getLang(), t)

  return (
    <>
      <LineageStrip parent={parent} siblings={data.meta?.siblings} ctx={ctx} t={t} />
      <div data-session-panel-row="">
        <button
          type="button"
          data-row-part="body"
          data-dsh-recap-panel-preview=""
          aria-expanded="false"
          title={headline}
          onClick={onExpand}
        >
          <span data-row-part="icon" aria-hidden="true">
            <RecapIcon size={15} />
          </span>
          <span data-row-part="lines">
            <span data-row-part="content">{headline}</span>
            {freshness && (
              <span
                data-row-part="detail"
                className="dsh-recap-panel-detail"
                data-stale={data.newEventCount > 0 ? 'true' : undefined}
              >
                {freshness}
              </span>
            )}
          </span>
        </button>
      </div>
      <PanelFoldRow expanded={false} onToggle={onExpand} t={t} />
    </>
  )
}

function SessionPanelRecapBody({
  sessionId,
  activityKey,
  ctx,
  apiFetch,
  t,
  getLang,
  autoRecap,
  autoRecapIdleMinutes,
}) {
  const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
  const panelRef = useRef(null)
  const recapVersion = snap.recapVersions[sessionId] ?? 0
  const data = useRecapCardData(sessionId, { activityKey, recapVersion, apiFetch, getLang, t })
  const { applyExternal, loading, markdown, regenerate } = data
  const expanded = Boolean(sessionId && snap.panelExpanded[sessionId])

  const handleAutoGenerated = useCallback(
    (generated) => {
      applyExternal(generated, false)
    },
    [applyExternal],
  )

  useIdleAutoRecap(sessionId, {
    apiFetch,
    getLang,
    enabled: autoRecap,
    idleMinutes: autoRecapIdleMinutes,
    onGenerated: handleAutoGenerated,
  })

  const genReq = snap.panelGenerateReq[sessionId] ?? 0
  useEffect(() => {
    if (!genReq || loading) return
    consumePanelGenerateReq(sessionId)
    if (!markdown) {
      void regenerate(false)
    }
  }, [genReq, loading, markdown, regenerate, sessionId])

  useEffect(() => {
    if (!expanded || !sessionId) return undefined
    const onKeyDown = (event) => {
      if (!shouldHandleEscape(event, panelRef.current)) return
      event.preventDefault()
      event.stopPropagation()
      setPanelExpanded(sessionId, false)
      if (storeState.peekSessionId === sessionId) {
        updateStore({ peekSessionId: '', peekDisplayTitle: '' })
      }
    }
    globalThis.addEventListener?.('keydown', onKeyDown, true)
    return () => globalThis.removeEventListener?.('keydown', onKeyDown, true)
  }, [expanded, sessionId])

  if (!sessionId) return null
  const summary = snap.summaries[sessionId]
  const handleGenerate = () => {
    setPanelExpanded(sessionId, true)
    void data.regenerate(Boolean(data.markdown))
  }

  return (
    <div
      ref={panelRef}
      className="dsh-recap-panel"
      data-dsh-recap-panel=""
      data-dsh-recap-session={sessionId}
    >
      {expanded && data.markdown ? (
        <PanelExpandedContent
          data={data}
          ctx={ctx}
          t={t}
          getLang={getLang}
          onGenerate={handleGenerate}
          onCollapse={() => setPanelExpanded(sessionId, false)}
        />
      ) : (
        <PanelCompactSummary
          data={data}
          summary={summary}
          ctx={ctx}
          t={t}
          getLang={getLang}
          onExpand={() => {
            clearReadyDot(sessionId)
            setPanelExpanded(sessionId, true)
          }}
          onGenerate={handleGenerate}
        />
      )}
    </div>
  )
}

function PanelTrailingBadge({ sessionId, t }) {
  const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
  if (!sessionId) return null
  const hasDot = Boolean(snap.readyDots[sessionId])
  const isGenerating = Boolean(snap.generating[sessionId])
  const summary = snap.summaries[sessionId]
  const badge = formatPanelBadge({ isGenerating, hasDot, summary, t })
  if (!badge.text && !hasDot) return null
  return (
    <span
      className="dsh-recap-panel-count"
      data-stale={badge.stale ? 'true' : undefined}
      data-dsh-recap-panel-count=""
    >
      {hasDot && <span className="dsh-recap-pill-dot" aria-hidden="true" />}
      <span>{badge.text}</span>
    </span>
  )
}

function StandaloneRecapDock({
  sessionId,
  activityKey,
  isPeeking,
  peekTitle,
  ctx,
  apiFetch,
  t,
  getLang,
  autoRecap,
  autoRecapIdleMinutes,
}) {
  const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
  const dockRef = useRef(null)
  const geo = useRightMarginDockGeometry(sessionId)
  const isExpanded = Boolean(snap.panelExpanded[sessionId])
  const sectionFolded =
    !isPeeking &&
    !isExpanded &&
    (snap.standaloneFolded !== null ? snap.standaloneFolded : !geo.fitsDocked)

  useStandaloneGutterReserve(!snap.panelHosted && geo.fitsDocked && !sectionFolded, sessionId)

  useEffect(() => {
    if (!isPeeking || isExpanded) return undefined
    const onKeyDown = (event) => {
      if (!shouldHandleEscape(event, dockRef.current)) return
      event.preventDefault()
      event.stopPropagation()
      closeRecap()
    }
    globalThis.addEventListener?.('keydown', onKeyDown, true)
    return () => globalThis.removeEventListener?.('keydown', onKeyDown, true)
  }, [isExpanded, isPeeking])

  const toggleSectionFold = () => {
    if (sectionFolded) {
      setStandaloneFolded(false)
    } else {
      if (isExpanded) setPanelExpanded(sessionId, false)
      setStandaloneFolded(true)
    }
  }

  return (
    <aside
      ref={dockRef}
      data-dsh-recap-standalone=""
      data-dsh-recap-session={sessionId}
      data-dsh-recap-compact={sectionFolded ? 'true' : undefined}
      role="region"
      aria-label={t('recap.title')}
      style={{
        '--dsh-recap-dock-top': `${geo.top}px`,
        '--dsh-recap-dock-right': `${geo.right}px`,
        '--dsh-recap-dock-max-h': `${geo.maxHeight}px`,
      }}
    >
      <section className="dsh-recap-standalone-section">
        <div className="dsh-recap-standalone-head">
          <button
            type="button"
            className="dsh-recap-standalone-toggle"
            data-dsh-recap-standalone-fold=""
            aria-expanded={!sectionFolded ? 'true' : 'false'}
            onClick={toggleSectionFold}
          >
            <span>{t('recap.title')}</span>
            <span
              className="dsh-recap-standalone-chev"
              data-collapsed={sectionFolded ? 'true' : undefined}
              aria-hidden="true"
            >
              <ChevronIcon up={false} />
            </span>
          </button>
          {isPeeking && peekTitle && (
            <span className="dsh-recap-standalone-sub" title={peekTitle}>
              {peekTitle}
            </span>
          )}
          <div className="dsh-recap-standalone-trailing">
            <PanelTrailingBadge sessionId={sessionId} t={t} />
            {isPeeking && (
              <button
                type="button"
                className="dsh-recap-standalone-close"
                aria-label={t('recap.backToActive')}
                title={t('recap.backToActive')}
                onClick={closeRecap}
              >
                ×
              </button>
            )}
          </div>
        </div>
        {!sectionFolded && (
          <SessionPanelRecapBody
            key={sessionId}
            sessionId={sessionId}
            activityKey={activityKey}
            ctx={ctx}
            apiFetch={apiFetch}
            t={t}
            getLang={getLang}
            autoRecap={autoRecap && !isPeeking}
            autoRecapIdleMinutes={autoRecapIdleMinutes}
          />
        )}
      </section>
    </aside>
  )
}

// ── Slot component factories ────────────────────────────────────────────────

function useCloseMenu(useMenuOpenState) {
  const menuState = typeof useMenuOpenState === 'function' ? useMenuOpenState() : undefined
  return useCallback(() => {
    if (Array.isArray(menuState) && typeof menuState[1] === 'function') {
      menuState[1](false)
    } else if (menuState && typeof menuState.setOpen === 'function') {
      menuState.setOpen(false)
    }
  }, [menuState])
}

/**
 * Mount Recap client slots:
 * - `conversation.session.panel.section` + `.actions` (native right-margin Session Panel on DSH 0.3+)
 * - `shell.overlay` (identical right-margin standalone dock when `ui-session-panel` is absent/disabled)
 * - `conversation.session.header.utilities` (zero-DOM active session context tracker)
 * - `conversation.input.right` (composer quick toggle)
 * - `sidebar.workspaces.session.menu.item` (sidebar "..." menu entry)
 */
export function applyRecapClient(ctx, options = {}) {
  const slots = ctx?.slots
  if (typeof slots?.inject !== 'function' || typeof slots?.register !== 'function') return

  const t = typeof options.t === 'function' ? options.t : fallbackTranslator
  const getLang =
    typeof options.getLang === 'function' ? options.getLang : () => options.lang || 'zh'
  const apiFetch = options.apiFetch
  const autoRecap = options.autoRecap !== false
  const autoRecapIdleMinutes = options.autoRecapIdleMinutes ?? DEFAULT_IDLE_MINUTES

  function SessionContextTracker({ sessionId, useSession }) {
    const activityKey = readSessionActivityKey(useSession)
    useEffect(() => {
      if (!sessionId) return undefined
      setActiveSessionContext(sessionId, activityKey)
      return undefined
    }, [sessionId, activityKey])

    useEffect(() => {
      if (!sessionId) return undefined
      return () => clearActiveSessionContext(sessionId)
    }, [sessionId])

    return null
  }

  function SessionPanelRecapSection({ sessionId, useSession }) {
    const activityKey = readSessionActivityKey(useSession)
    return (
      <SessionPanelRecapBody
        key={sessionId || 'none'}
        sessionId={sessionId}
        activityKey={activityKey}
        ctx={ctx}
        apiFetch={apiFetch}
        t={t}
        getLang={getLang}
        autoRecap={autoRecap}
        autoRecapIdleMinutes={autoRecapIdleMinutes}
      />
    )
  }

  function SessionPanelRecapActions({ sessionId }) {
    return <PanelTrailingBadge sessionId={sessionId} t={t} />
  }

  function RecapButton({ sessionId }) {
    const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
    const hasDot = Boolean(sessionId && snap.readyDots[sessionId])
    const active = Boolean(
      sessionId &&
      snap.panelExpanded[sessionId] &&
      (!snap.peekSessionId || snap.peekSessionId === sessionId),
    )
    const label = hasDot ? t('recap.buttonReadyTitle') : t('recap.buttonTitle')

    return (
      <button
        type="button"
        data-dsh-recap-btn=""
        data-active={active ? 'true' : undefined}
        title={label}
        aria-label={label}
        onClick={() => toggleActiveRecap(sessionId)}
      >
        <RecapIcon size={16} />
        {hasDot && <span data-dsh-recap-dot="" aria-hidden="true" />}
      </button>
    )
  }

  function RecapMenuItem({ sessionId, displayTitle, useMenuOpenState }) {
    const closeMenu = useCloseMenu(useMenuOpenState)
    const handleClick = (event) => {
      event.stopPropagation()
      closeMenu()
      openRecapFor(sessionId, displayTitle || '', { autoGenerate: true })
    }

    return (
      <button type="button" role="menuitem" data-dsh-recap-menu-recap="" onClick={handleClick}>
        <RecapIcon size={14} />
        <span>{t('recap.menuItem')}</span>
      </button>
    )
  }

  function RecapOverlay() {
    const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
    const isPeeking = Boolean(snap.peekSessionId && snap.peekSessionId !== snap.activeSessionId)
    if (!isPeeking && (snap.panelHosted || !snap.activeSessionId)) return null
    const targetSessionId = isPeeking ? snap.peekSessionId : snap.activeSessionId
    return (
      <StandaloneRecapDock
        sessionId={targetSessionId}
        activityKey={isPeeking ? '' : snap.activeActivityKey}
        isPeeking={isPeeking}
        peekTitle={snap.peekDisplayTitle}
        ctx={ctx}
        apiFetch={apiFetch}
        t={t}
        getLang={getLang}
        autoRecap={autoRecap}
        autoRecapIdleMinutes={autoRecapIdleMinutes}
      />
    )
  }

  slots.inject('conversation.session.panel.section', () => {
    setPanelHosted(true)
    const dispose = slots.register(
      {
        name: 'conversation.session.panel.section',
        id: 'session-recap',
        order: 300,
        label: () => t('recap.title'),
      },
      SessionPanelRecapSection,
    )
    return () => {
      setPanelHosted(false)
      dispose?.()
    }
  })

  slots.inject('conversation.session.panel.section.actions', () =>
    slots.register(
      {
        name: 'conversation.session.panel.section.actions',
        key: 'session-recap',
      },
      SessionPanelRecapActions,
    ),
  )

  slots.inject('conversation.session.header.utilities', () =>
    slots.register(
      {
        name: 'conversation.session.header.utilities',
        id: 'session-recap-session-tracker',
        order: -10,
      },
      SessionContextTracker,
    ),
  )

  slots.inject('conversation.input.right', () =>
    slots.register(
      {
        name: 'conversation.input.right',
        id: 'session-recap-recap-button',
        order: 25,
      },
      RecapButton,
    ),
  )

  slots.inject('sidebar.workspaces.session.menu.item', () =>
    slots.register(
      {
        name: 'sidebar.workspaces.session.menu.item',
        id: 'session-recap-recap-menu',
        order: 250,
        label: () => t('recap.menuItem'),
      },
      RecapMenuItem,
    ),
  )

  slots.inject('shell.overlay', () =>
    slots.register(
      {
        name: 'shell.overlay',
        id: 'session-recap-recap-overlay',
        order: 90,
      },
      RecapOverlay,
    ),
  )

  ctx?.effect?.(() => {
    return () => {
      closeRecap()
    }
  }, 'session-recap: overlay cleanup')
}
