/**
 * Client-side session recap:
 * - Native DSH 0.3.0+ right-margin Session Panel section (`conversation.session.panel.section`, order 300)
 *   + trailing status count (`conversation.session.panel.section.actions`) sitting right below Environment / PRs / Subagents
 * - Graceful DSH 0.2.2 fallback: top-right resident header status pill (`conversation.session.header.utilities`)
 *   + non-modal top-right anchored floating inspector card (`shell.overlay`)
 * - Composer quick toggle (`conversation.input.right`, order 25) & sidebar "..." menu item
 */

import React from 'react'
import { relativeTime } from '../shared/time.mjs'

const { useState, useEffect, useCallback, useRef, useSyncExternalStore } = React

const DEFAULT_IDLE_MINUTES = 3
const MIN_IDLE_MS = 1000
const POPUP_SELECTOR = '[role="menu"], [role="listbox"], [role="alertdialog"], [role="dialog"]'
const DEFAULT_CARD_Z = 900
const DOC_POS_FOLLOWING = 4
const SAFE_HREF_RE = /^(?:https?:\/\/|mailto:)/i
const INLINE_RE = /(\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\))/g

// ── Shared non-modal card & live session status store ───────────────────────

const listeners = new Set()

let storeState = {
  open: false,
  sessionId: '',
  displayTitle: '',
  autoGenerate: true,
  followActive: true,
  activeSessionId: '',
  panelHosted: false,
  panelExpanded: {},
  panelGenerateReq: {},
  readyDots: {},
  generating: {},
  summaries: {},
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
  if (storeState.open && storeState.sessionId === sessionId) return true
  return Boolean(storeState.panelHosted && storeState.panelExpanded[sessionId])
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

function ensureNativeSessionPanelVisible(sessionId) {
  if (typeof document === 'undefined' || !sessionId) return
  try {
    const toggle =
      document.getElementById(`dsh-session-panel-toggle-${sessionId}`) ??
      document.querySelector(`[aria-controls="dsh-session-panel-${sessionId}"]`)
    if (toggle?.getAttribute('aria-expanded') === 'false' && typeof toggle.click === 'function') {
      toggle.click()
    }
    const sectionToggle = document.querySelector(
      `#dsh-session-panel-${sessionId} [data-session-panel-section="session-recap"][data-section-collapsed] button[aria-expanded="false"]`,
    )
    if (sectionToggle && typeof sectionToggle.click === 'function') {
      sectionToggle.click()
    }
  } catch {}
}

function expandSessionPanelRecap(sessionId, requestGenerate = false) {
  if (!sessionId) return
  ensureNativeSessionPanelVisible(sessionId)
  const nextDots = { ...storeState.readyDots }
  delete nextDots[sessionId]
  const patch = {
    panelExpanded: { ...storeState.panelExpanded, [sessionId]: true },
    readyDots: nextDots,
  }
  if (requestGenerate) {
    patch.panelGenerateReq = {
      ...storeState.panelGenerateReq,
      [sessionId]: (storeState.panelGenerateReq[sessionId] ?? 0) + 1,
    }
  }
  updateStore(patch)
}

function toggleSessionPanelRecap(sessionId) {
  if (!sessionId) return
  const isExpanded = Boolean(storeState.panelExpanded[sessionId])
  if (isExpanded && storeState.summaries[sessionId]?.exists) {
    setPanelExpanded(sessionId, false)
    return
  }
  expandSessionPanelRecap(sessionId, !storeState.summaries[sessionId]?.exists)
}

function syncActiveSession(sessionId) {
  if (!sessionId || storeState.activeSessionId === sessionId) return
  const patch = { activeSessionId: sessionId }
  if (storeState.open && storeState.followActive && storeState.sessionId !== sessionId) {
    patch.sessionId = sessionId
    patch.displayTitle = ''
    patch.autoGenerate = false
  }
  updateStore(patch)
}

/**
 * Open the non-modal floating recap card for a given session.
 * @param {string} sessionId
 * @param {string} [displayTitle]
 * @param {{ autoGenerate?: boolean, followActive?: boolean }} [opts]
 */
export function openRecapFor(sessionId, displayTitle = '', opts = {}) {
  if (!sessionId) return
  const nextDots = { ...storeState.readyDots }
  delete nextDots[sessionId]
  updateStore({
    open: true,
    sessionId,
    displayTitle: displayTitle || '',
    autoGenerate: opts.autoGenerate !== false,
    followActive: opts.followActive !== false,
    readyDots: nextDots,
  })
}

/**
 * Toggle the non-modal floating recap card for the active session.
 * @param {string} sessionId
 */
export function toggleRecapFor(sessionId) {
  if (!sessionId) return
  if (storeState.open && storeState.sessionId === sessionId) {
    closeRecap()
    return
  }
  openRecapFor(sessionId, '', { autoGenerate: true, followActive: true })
}

/** Collapse the non-modal floating recap card back into the resident header status pill. */
export function closeRecap() {
  if (!storeState.open) return
  updateStore({ open: false })
}

// ── Transport & helpers ─────────────────────────────────────────────────────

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

function extractErrorMessage(res, fallback) {
  if (!res) return fallback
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

function jumpToSession(ctx, targetId, syncFloating = true) {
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
  if (syncFloating && !storeState.panelHosted) {
    openRecapFor(targetId, '', { autoGenerate: false, followActive: true })
  } else {
    closeRecap()
  }
}

function fallbackTranslator(key) {
  return key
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

  const heading = /^(#{1,4})\s+(.*)$/.exec(line)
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

function ChevronDownIcon() {
  return <ChevronIcon up={false} />
}

// ── Header status hydration & idle silent auto-recap ────────────────────────

function useSessionRecapSummary(sessionId, { apiFetch, activityKey }) {
  useEffect(() => {
    if (!sessionId) return undefined
    let disposed = false
    let controller = null

    const probe = async () => {
      controller?.abort()
      controller = new AbortController()
      const res = await postJson(
        apiFetch,
        '/api/session-recap/recap/get',
        { sessionId },
        controller.signal,
      )
      if (disposed || controller.signal.aborted || !res?.ok) return
      recordRecapResponse(sessionId, res, Boolean(res.exists))
    }

    void probe()
    const onFocus = () => void probe()
    globalThis.addEventListener?.('focus', onFocus)

    return () => {
      disposed = true
      controller?.abort()
      globalThis.removeEventListener?.('focus', onFocus)
    }
  }, [sessionId, apiFetch, activityKey])
}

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
      if (disposed || signal.aborted || !current?.ok || newCount <= 0) return
      if (isRecapActivelyViewing(sessionId)) return
      const generated = await postJson(
        apiFetch,
        '/api/session-recap/recap',
        { sessionId, refresh: true, language: getLang() },
        signal,
      )
      if (!disposed && !signal.aborted && generated?.ok) {
        recordRecapResponse(sessionId, generated, true)
        markReadyDot(sessionId)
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

// ── Pinned compact branch lineage strip ─────────────────────────────────────

function LineageStrip({ parent, siblings, ctx, t, className, syncFloating }) {
  const sibList = Array.isArray(siblings) ? siblings : []
  const parentRef = parent && parent.id ? parent : null
  if (!parentRef && sibList.length === 0) return null

  return (
    <div className={className} data-dsh-recap-family="">
      {parentRef && (
        <div className="dsh-recap-family-group">
          <span className="dsh-recap-family-label">⑂ {t('recap.lineageParent')}</span>
          <button
            type="button"
            data-dsh-recap-jump={parentRef.id}
            title={parentRef.title || t('recap.untitled')}
            onClick={() => jumpToSession(ctx, parentRef.id, syncFloating)}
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
              onClick={() => jumpToSession(ctx, sib.id, syncFloating)}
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

function BranchFamilyStrip({ meta, ctx, t }) {
  if (!meta?.isFork) return null
  return (
    <LineageStrip
      parent={meta.parent}
      siblings={meta.siblings}
      ctx={ctx}
      t={t}
      className="dsh-recap-family"
      syncFloating={true}
    />
  )
}

// ── Esc layering & anchor positioning helpers ───────────────────────────────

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
  const ownZ = (cardEl ? getEffectiveZIndex(cardEl, common) : null) ?? DEFAULT_CARD_Z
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

function computeAnchorPosition() {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { top: 52, right: 20 }
  }
  const pill = document.querySelector('[data-dsh-recap-pill]')
  if (!pill) return { top: 52, right: 20 }
  const rect = pill.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return { top: 52, right: 20 }
  const top = Math.max(12, Math.round(rect.bottom + 8))
  const right = Math.max(16, Math.round(window.innerWidth - rect.right))
  return { top, right }
}

function useTopRightAnchor() {
  const [pos, setPos] = useState(computeAnchorPosition)

  useEffect(() => {
    const sync = () => {
      const next = computeAnchorPosition()
      setPos((prev) => (prev.top === next.top && prev.right === next.right ? prev : next))
    }
    sync()
    globalThis.addEventListener?.('resize', sync)

    let ro = null
    if (typeof ResizeObserver === 'function' && typeof document !== 'undefined') {
      const pill = document.querySelector('[data-dsh-recap-pill]')
      const observeTarget = pill?.closest('header') ?? pill?.parentElement ?? document.body
      if (observeTarget) {
        ro = new ResizeObserver(sync)
        ro.observe(observeTarget)
      }
    }

    return () => {
      globalThis.removeEventListener?.('resize', sync)
      ro?.disconnect()
    }
  }, [])

  return pos
}

// ── Non-modal floating recap card data & view ───────────────────────────────

function useRecapCardData(
  sessionId,
  { autoGenerate, apiFetch, getLang, t, liveSync, activityKey },
) {
  const [markdown, setMarkdown] = useState('')
  const [meta, setMeta] = useState(null)
  const [newEventCount, setNewEventCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [isRegenerating, setIsRegenerating] = useState(false)
  const [error, setError] = useState('')
  const controllerRef = useRef(null)
  const reqSeqRef = useRef(0)
  const mountedKeyRef = useRef('')

  const applySuccess = useCallback(
    (res, clearDot = true) => {
      const nextNew = typeof res.newEventCount === 'number' ? res.newEventCount : 0
      setMarkdown(res.markdown ?? '')
      setMeta(res.meta ?? null)
      setNewEventCount(nextNew)
      setError('')
      if (clearDot) clearReadyDot(sessionId)
      recordRecapResponse(sessionId, res, true)
    },
    [sessionId],
  )

  const applyProbe = useCallback(
    (saved, clearDot = false) => {
      if (!saved?.ok) return
      if (saved.exists) {
        applySuccess(saved, clearDot)
        return
      }
      recordRecapResponse(sessionId, saved, false)
      setNewEventCount(typeof saved.newEventCount === 'number' ? saved.newEventCount : 0)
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
      setError(extractErrorMessage(res, t('recap.failed')))
    },
    [t],
  )

  const regenerate = useCallback(
    async (hasExisting) => {
      controllerRef.current?.abort()
      const controller = new AbortController()
      controllerRef.current = controller
      const seq = ++reqSeqRef.current
      setLoading(true)
      setIsRegenerating(hasExisting)
      setGenerating(sessionId, true)
      setError('')

      const res = await postJson(
        apiFetch,
        '/api/session-recap/recap',
        { sessionId, refresh: hasExisting, language: getLang() },
        controller.signal,
      )
      setGenerating(sessionId, false)
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      if (res?.ok) applySuccess(res, true)
      else applyFailure(res)
      setLoading(false)
      setIsRegenerating(false)
    },
    [apiFetch, sessionId, getLang, applySuccess, applyFailure],
  )

  useEffect(() => {
    mountedKeyRef.current = `${sessionId}:${activityKey ?? ''}`
    controllerRef.current?.abort()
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
        applySuccess(saved, !liveSync)
        setLoading(false)
        return
      }
      if (saved?.ok) recordRecapResponse(sessionId, saved, false)
      if (!autoGenerate) {
        setMarkdown('')
        setMeta(null)
        setNewEventCount(typeof saved?.newEventCount === 'number' ? saved.newEventCount : 0)
        setLoading(false)
        return
      }
      setGenerating(sessionId, true)
      const generated = await postJson(
        apiFetch,
        '/api/session-recap/recap',
        { sessionId, refresh: false, language: getLang() },
        controller.signal,
      )
      setGenerating(sessionId, false)
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      if (generated?.ok) applySuccess(generated, true)
      else applyFailure(generated)
      setLoading(false)
    })()

    return () => {
      setGenerating(sessionId, false)
      controller.abort()
    }
  }, [sessionId, autoGenerate, liveSync, apiFetch, getLang, applySuccess, applyFailure])

  useEffect(() => {
    if (!liveSync || !sessionId) return undefined
    let disposed = false
    let probeController = null

    const silentProbe = async () => {
      probeController?.abort()
      probeController = new AbortController()
      const saved = await postJson(
        apiFetch,
        '/api/session-recap/recap/get',
        { sessionId },
        probeController.signal,
      )
      if (disposed || probeController.signal.aborted) return
      applyProbe(saved, false)
    }

    const currentKey = `${sessionId}:${activityKey ?? ''}`
    if (mountedKeyRef.current !== currentKey) {
      mountedKeyRef.current = currentKey
      void silentProbe()
    }
    const onFocus = () => void silentProbe()
    globalThis.addEventListener?.('focus', onFocus)

    return () => {
      disposed = true
      probeController?.abort()
      globalThis.removeEventListener?.('focus', onFocus)
    }
  }, [liveSync, sessionId, activityKey, apiFetch, applyProbe])

  return {
    markdown,
    meta,
    newEventCount,
    loading,
    isRegenerating,
    error,
    regenerate,
    applyExternal: applySuccess,
  }
}

function RecapBody({ data, t, onGenerate }) {
  const { loading, markdown, isRegenerating, error } = data
  return (
    <div className="dsh-recap-body">
      {loading && !markdown && <div className="dsh-recap-status">{t('recap.loading')}</div>}
      {loading && markdown && isRegenerating && (
        <div className="dsh-recap-refreshing" role="status">
          {t('recap.refreshing')}
        </div>
      )}
      {markdown && (
        <div className="dsh-recap-md" data-refreshing={isRegenerating ? 'true' : undefined}>
          {renderMarkdown(markdown)}
        </div>
      )}
      {!loading && !markdown && error && (
        <div className="dsh-recap-status" role="alert" data-dsh-recap-error="">
          <div style={{ fontWeight: 600, marginBottom: '6px' }}>{t('recap.failed')}</div>
          <div style={{ marginBottom: '10px' }}>{error}</div>
          <button type="button" className="dsh-recap-btn" onClick={onGenerate}>
            {t('recap.retry')}
          </button>
        </div>
      )}
      {!loading && !markdown && !error && (
        <div className="dsh-recap-status">
          <div style={{ marginBottom: '10px' }}>{t('recap.unsavedHint')}</div>
          <button
            type="button"
            className="dsh-recap-btn dsh-recap-btn-primary"
            onClick={onGenerate}
          >
            {t('recap.generate')}
          </button>
        </div>
      )}
    </div>
  )
}

function useCopyFeedback(text) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef(null)

  useEffect(() => () => clearTimeout(timerRef.current), [])

  const copy = useCallback(() => {
    if (!text) return
    void globalThis.navigator?.clipboard?.writeText?.(text).then(() => {
      setCopied(true)
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 1500)
    })
  }, [text])

  return { copied, copy }
}

function RecapFloatingCard({ sessionId, displayTitle, autoGenerate, ctx, apiFetch, t, getLang }) {
  const cardRef = useRef(null)
  const pos = useTopRightAnchor()
  const data = useRecapCardData(sessionId, { autoGenerate, apiFetch, getLang, t })
  const { copied, copy } = useCopyFeedback(data.markdown)

  useEffect(() => {
    const onKeyDown = (event) => {
      if (!shouldHandleEscape(event, cardRef.current)) return
      event.preventDefault()
      event.stopPropagation()
      closeRecap()
    }
    globalThis.addEventListener?.('keydown', onKeyDown, true)
    return () => globalThis.removeEventListener?.('keydown', onKeyDown, true)
  }, [])

  const handleGenerate = () => {
    void data.regenerate(Boolean(data.markdown))
  }

  const freshnessText =
    formatFreshness(data.meta, data.newEventCount, getLang(), t) ||
    (!data.loading ? t('recap.statusUnsaved') : '')
  const headingSubtitle = data.meta?.title || displayTitle || ''
  const hasMarkdown = Boolean(data.markdown)
  const regenDisabled = data.loading || (hasMarkdown && data.newEventCount === 0)
  const turnsLabel = formatTurnsLabel(data.meta, t)
  const modelLabel = shortModelName(data.meta?.model)

  return (
    <aside
      ref={cardRef}
      data-dsh-recap-card=""
      data-dsh-recap-session={sessionId}
      role="region"
      aria-label={t('recap.title')}
      style={{
        '--dsh-recap-card-top': `${pos.top}px`,
        '--dsh-recap-card-right': `${pos.right}px`,
      }}
    >
      <div className="dsh-recap-head">
        <div className="dsh-recap-head-left">
          <RecapIcon size={14} />
          <h2 className="dsh-recap-head-title">{t('recap.title')}</h2>
          {headingSubtitle && (
            <span className="dsh-recap-head-sub" title={headingSubtitle}>
              {headingSubtitle}
            </span>
          )}
          {(turnsLabel || modelLabel) && (
            <span className="dsh-recap-telemetry" data-dsh-recap-telemetry="">
              {turnsLabel && <span className="dsh-recap-chip">{turnsLabel}</span>}
              {modelLabel && (
                <span className="dsh-recap-chip dsh-recap-chip-mono" title={data.meta?.model}>
                  {modelLabel}
                </span>
              )}
            </span>
          )}
        </div>
        <div className="dsh-recap-head-right">
          {hasMarkdown && (
            <button
              type="button"
              className="dsh-recap-icon-btn"
              data-dsh-recap-copy=""
              title={t('recap.copy')}
              onClick={copy}
            >
              {copied ? t('recap.copied') : t('recap.copy')}
            </button>
          )}
          <button
            type="button"
            className="dsh-recap-close"
            aria-label={t('recap.close')}
            title={t('recap.close')}
            onClick={closeRecap}
          >
            ×
          </button>
        </div>
      </div>

      <BranchFamilyStrip meta={data.meta} ctx={ctx} t={t} />

      <RecapBody data={data} t={t} onGenerate={handleGenerate} />

      {hasMarkdown && data.error && (
        <div className="dsh-recap-error-bar" role="alert" data-dsh-recap-error="">
          <span className="dsh-recap-error-text">{data.error}</span>
          <button
            type="button"
            className="dsh-recap-btn"
            disabled={data.loading}
            onClick={handleGenerate}
          >
            {t('recap.retry')}
          </button>
        </div>
      )}

      <div className="dsh-recap-foot" data-dsh-recap-statusbar="">
        <span className="dsh-recap-freshness">{freshnessText}</span>
        <div className="dsh-recap-actions">
          <button
            type="button"
            className="dsh-recap-btn"
            data-dsh-recap-keep=""
            onClick={closeRecap}
          >
            {t('recap.keep')}
          </button>
          <button
            type="button"
            className="dsh-recap-btn dsh-recap-btn-primary"
            data-dsh-recap-regen=""
            disabled={regenDisabled}
            title={regenDisabled && !data.loading ? t('recap.noNewTooltip') : undefined}
            onClick={handleGenerate}
          >
            {hasMarkdown ? t('recap.regenerate') : t('recap.generate')}
          </button>
        </div>
      </div>
    </aside>
  )
}

// ── Native DSH 0.3.0+ SessionPanel embedded recap section ───────────────────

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
      <LineageStrip
        parent={data.meta?.parent}
        siblings={data.meta?.siblings}
        ctx={ctx}
        t={t}
        className="dsh-recap-panel-lineage"
        syncFloating={false}
      />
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
        <span>{modelLabel ? `${freshness} · ${modelLabel}` : freshness}</span>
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
        <LineageStrip
          parent={parent}
          siblings={null}
          ctx={ctx}
          t={t}
          className="dsh-recap-panel-lineage"
          syncFloating={false}
        />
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
      <LineageStrip
        parent={parent}
        siblings={data.meta?.siblings}
        ctx={ctx}
        t={t}
        className="dsh-recap-panel-lineage"
        syncFloating={false}
      />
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
  useSession,
  ctx,
  apiFetch,
  t,
  getLang,
  autoRecap,
  autoRecapIdleMinutes,
}) {
  const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
  const activityKey = readSessionActivityKey(useSession)
  const data = useRecapCardData(sessionId, {
    autoGenerate: false,
    liveSync: true,
    activityKey,
    apiFetch,
    getLang,
    t,
  })
  const lastGenReqRef = useRef(snap.panelGenerateReq[sessionId] ?? 0)

  useEffect(() => {
    syncActiveSession(sessionId)
  }, [sessionId])

  const handleAutoGenerated = useCallback(
    (generated) => {
      data.applyExternal(generated, false)
    },
    [data],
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
    if (genReq === lastGenReqRef.current) return
    lastGenReqRef.current = genReq
    if (!data.loading && !data.markdown) {
      void data.regenerate(false)
    }
  }, [genReq, data])

  if (!sessionId) return null
  const expanded = Boolean(snap.panelExpanded[sessionId])
  const summary = snap.summaries[sessionId]
  const handleGenerate = () => {
    setPanelExpanded(sessionId, true)
    void data.regenerate(Boolean(data.markdown))
  }

  return (
    <div className="dsh-recap-panel" data-dsh-recap-panel="" data-dsh-recap-session={sessionId}>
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

// ── Header status pill label & badge helpers (DSH 0.2.2 fallback) ───────────

function formatPillState({ isGenerating, hasDot, summary, lang, t }) {
  if (isGenerating) return { label: t('recap.pillLoading'), badge: '', stale: false }
  if (summary?.exists) {
    const label = summary.headline || (hasDot ? t('recap.pillReady') : t('recap.pillRecapped'))
    if (summary.newEventCount > 0) {
      return { label, badge: `+${summary.newEventCount}`, stale: true }
    }
    const ts = parseTimestamp(summary.generatedAt)
    const badge = hasDot
      ? t('recap.pillReady')
      : ts !== null
        ? relativeTime(ts, Date.now(), lang)
        : ''
    return { label, badge, stale: Boolean(hasDot) }
  }
  if (summary?.isFork && (summary.totalTurns ?? 0) > 0) {
    return {
      label: t('recap.pillForkTurns', {
        own: summary.ownTurns ?? 0,
        inherited: summary.inheritedTurns ?? 0,
      }),
      badge: '',
      stale: false,
    }
  }
  if ((summary?.totalTurns ?? 0) > 0) {
    return {
      label: t('recap.pillIdleTurns', { count: summary.totalTurns }),
      badge: '',
      stale: false,
    }
  }
  return { label: t('recap.pillIdle'), badge: '', stale: false }
}

function readSessionActivityKey(useSession) {
  if (typeof useSession !== 'function') return ''
  try {
    return useSession((s) => `${s?.openState ?? ''}:${s?.running ? 1 : 0}:${s?.seq ?? ''}`)
  } catch {
    return ''
  }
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
 * - `conversation.session.header.utilities` (resident top-right status pill)
 * - `conversation.input.right` (composer quick toggle)
 * - `sidebar.workspaces.session.menu.item` (session "..." menu entry)
 * - `shell.overlay` (non-modal top-right anchored floating card)
 * @param {any} ctx
 * @param {{
 *   t?: Function,
 *   lang?: string,
 *   getLang?: Function,
 *   apiFetch?: Function,
 *   autoRecap?: boolean,
 *   autoRecapIdleMinutes?: number,
 * }} [options]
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

  function HeaderRecapPill({ sessionId, useSession }) {
    const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
    const activityKey = readSessionActivityKey(useSession)
    const fallbackActive = !snap.panelHosted

    useEffect(() => {
      syncActiveSession(sessionId)
    }, [sessionId])

    useSessionRecapSummary(fallbackActive ? sessionId : '', { apiFetch, activityKey })
    useIdleAutoRecap(fallbackActive ? sessionId : '', {
      apiFetch,
      getLang,
      enabled: autoRecap && fallbackActive,
      idleMinutes: autoRecapIdleMinutes,
    })

    if (!sessionId || snap.panelHosted) return null
    const expanded = Boolean(snap.open && snap.sessionId === sessionId)
    const hasDot = Boolean(snap.readyDots[sessionId])
    const isGenerating = Boolean(snap.generating[sessionId])
    const summary = snap.summaries[sessionId]
    const pillState = formatPillState({ isGenerating, hasDot, summary, lang: getLang(), t })
    const title = expanded ? t('recap.pillCollapseTitle') : t('recap.pillExpandTitle')

    return (
      <button
        type="button"
        data-dsh-recap-pill=""
        aria-expanded={expanded ? 'true' : 'false'}
        aria-label={title}
        title={summary?.headline ? `${summary.headline} — ${title}` : title}
        onClick={() => toggleRecapFor(sessionId)}
      >
        <RecapIcon size={13} />
        {hasDot && <span className="dsh-recap-pill-dot" aria-hidden="true" />}
        {summary?.isFork && (
          <span className="dsh-recap-pill-fork" aria-hidden="true">
            ⑂
          </span>
        )}
        <span className="dsh-recap-pill-label">{pillState.label}</span>
        {pillState.badge && (
          <span className="dsh-recap-pill-badge" data-stale={pillState.stale ? 'true' : undefined}>
            {pillState.badge}
          </span>
        )}
        <ChevronDownIcon />
      </button>
    )
  }

  function SessionPanelRecapSection({ sessionId, useSession }) {
    return (
      <SessionPanelRecapBody
        key={sessionId || 'none'}
        sessionId={sessionId}
        useSession={useSession}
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

  function RecapButton({ sessionId }) {
    const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
    const hasDot = Boolean(sessionId && snap.readyDots[sessionId])
    const active = snap.panelHosted
      ? Boolean(sessionId && snap.panelExpanded[sessionId])
      : Boolean(sessionId && snap.open && snap.sessionId === sessionId)
    const label = hasDot ? t('recap.buttonReadyTitle') : t('recap.buttonTitle')

    return (
      <button
        type="button"
        data-dsh-recap-btn=""
        data-active={active ? 'true' : undefined}
        title={label}
        aria-label={label}
        onClick={() => {
          if (snap.panelHosted) toggleSessionPanelRecap(sessionId)
          else toggleRecapFor(sessionId)
        }}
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
      if (storeState.panelHosted && storeState.activeSessionId === sessionId) {
        expandSessionPanelRecap(sessionId, !storeState.summaries[sessionId]?.exists)
        return
      }
      openRecapFor(sessionId, displayTitle || '', { autoGenerate: true, followActive: false })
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
    if (!snap.open || !snap.sessionId) return null
    return (
      <RecapFloatingCard
        key={snap.sessionId}
        sessionId={snap.sessionId}
        displayTitle={snap.displayTitle}
        autoGenerate={snap.autoGenerate}
        ctx={ctx}
        apiFetch={apiFetch}
        t={t}
        getLang={getLang}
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
        id: 'session-recap-header-status',
        order: -10,
      },
      HeaderRecapPill,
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
