/**
 * Client-side session recap:
 * - Composer toolbar icon button (`conversation.input.right`, order 25) with idle auto-recap red dot
 * - Sidebar session "..." menu item (`sidebar.workspaces.session.menu.item`, order 250)
 * - Shared overlay card (`shell.overlay`) with safe Markdown, branch jump links, freshness & failure preservation
 */

import React from 'react'
import { relativeTime } from '../shared/time.mjs'

const { useState, useEffect, useCallback, useRef, useSyncExternalStore } = React

const DEFAULT_IDLE_MINUTES = 3
const MIN_IDLE_MS = 1000
const IDLE_STORAGE_KEY = 'dsh-session-relay.idleMs'
const POPUP_SELECTOR = '[role="menu"], [role="listbox"], [role="alertdialog"], [role="dialog"]'
const DEFAULT_BACKDROP_Z = 1200
const DOC_POS_FOLLOWING = 4
const SAFE_HREF_RE = /^(?:https?:\/\/|mailto:)/i
const INLINE_RE = /(\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\))/g

// ── Shared modal & red-dot store ────────────────────────────────────────────

const listeners = new Set()

let storeState = {
  open: false,
  sessionId: '',
  displayTitle: '',
  readyDots: {},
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

/**
 * Remove the background-ready red dot for a session.
 * @param {string} sessionId
 */
function clearReadyDot(sessionId) {
  if (!sessionId || !storeState.readyDots[sessionId]) return
  const nextDots = { ...storeState.readyDots }
  delete nextDots[sessionId]
  updateStore({ readyDots: nextDots })
}

/**
 * Light up the red dot for a session (never pops open the modal).
 * @param {string} sessionId
 */
function markReadyDot(sessionId) {
  if (!sessionId) return
  if (storeState.open && storeState.sessionId === sessionId) return
  if (storeState.readyDots[sessionId]) return
  updateStore({ readyDots: { ...storeState.readyDots, [sessionId]: true } })
}

/**
 * Open the shared recap overlay for a given session and clear its red dot.
 * @param {string} sessionId
 * @param {string} [displayTitle]
 */
export function openRecapFor(sessionId, displayTitle = '') {
  if (!sessionId) return
  const nextDots = { ...storeState.readyDots }
  delete nextDots[sessionId]
  updateStore({
    open: true,
    sessionId,
    displayTitle: displayTitle || '',
    readyDots: nextDots,
  })
}

/** Close the shared recap overlay. */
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

function computeConfiguredIdleMs(autoRecapIdleMinutes) {
  const minutes = Number(autoRecapIdleMinutes ?? DEFAULT_IDLE_MINUTES)
  const safeMinutes = Number.isFinite(minutes) ? minutes : DEFAULT_IDLE_MINUTES
  return Math.max(MIN_IDLE_MS, safeMinutes * 60_000)
}

function readIdleMs(autoRecapIdleMinutes) {
  try {
    const raw = globalThis.localStorage?.getItem(IDLE_STORAGE_KEY)
    if (raw !== null && raw !== undefined && raw !== '') {
      const parsed = Number(raw)
      if (Number.isFinite(parsed) && parsed > 0) return parsed
    }
  } catch {}
  return computeConfiguredIdleMs(autoRecapIdleMinutes)
}

function extractErrorMessage(res, fallback) {
  if (!res) return fallback
  if (typeof res.error === 'string' && res.error) return res.error
  if (typeof res.error?.message === 'string' && res.error.message) return res.error.message
  return fallback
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
  closeRecap()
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

// ── Shared SVG icon ─────────────────────────────────────────────────────────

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

// ── Idle silent auto-recap hook (Decisions #4 & #5) ─────────────────────────

function useIdleAutoRecap(sessionId, { apiFetch, getLang, enabled, idleMinutes }) {
  useEffect(() => {
    if (!enabled || !sessionId) return undefined
    let timer = null
    let controller = null
    let disposed = false

    const runSilentRecap = async () => {
      if (disposed || (storeState.open && storeState.sessionId === sessionId)) return
      controller?.abort()
      controller = new AbortController()
      const { signal } = controller
      const current = await postJson(
        apiFetch,
        '/api/session-relay/recap/get',
        { sessionId },
        signal,
      )
      const newCount = typeof current?.newEventCount === 'number' ? current.newEventCount : 0
      if (disposed || signal.aborted || !current?.ok || newCount <= 0) return
      if (storeState.open && storeState.sessionId === sessionId) return
      const generated = await postJson(
        apiFetch,
        '/api/session-relay/recap',
        { sessionId, refresh: true, language: getLang() },
        signal,
      )
      if (!disposed && !signal.aborted && generated?.ok) markReadyDot(sessionId)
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

// ── Branch family links section (Decision #9) ───────────────────────────────

function BranchFamilySection({ meta, ctx, t }) {
  const siblings = Array.isArray(meta?.siblings) ? meta.siblings : []
  const parent = meta?.parent && meta.parent.id ? meta.parent : null
  if (!meta?.isFork || (!parent && siblings.length === 0)) return null

  return (
    <section className="dsh-relay-family" data-dsh-relay-family="">
      <div className="dsh-relay-family-title">{t('recap.branchFamily')}</div>
      {parent && (
        <div className="dsh-relay-family-row">
          <span className="dsh-relay-family-label">{t('recap.parentSession')}</span>
          <button
            type="button"
            data-dsh-relay-jump={parent.id}
            onClick={() => jumpToSession(ctx, parent.id)}
          >
            <span>{parent.title || t('recap.untitled')}</span>
            <span aria-hidden="true">↗</span>
          </button>
        </div>
      )}
      {siblings.length > 0 && (
        <div className="dsh-relay-family-row">
          <span className="dsh-relay-family-label">{t('recap.siblingBranches')}</span>
          {siblings.map((sib) => (
            <button
              key={sib.id}
              type="button"
              data-dsh-relay-jump={sib.id}
              onClick={() => jumpToSession(ctx, sib.id)}
            >
              <span>{sib.title || t('recap.untitled')}</span>
              <span aria-hidden="true">↗</span>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

// ── Recap Modal Card (shell.overlay) ────────────────────────────────────────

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
  const ownZ = (cardEl ? getEffectiveZIndex(cardEl, common) : null) ?? DEFAULT_BACKDROP_Z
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

function useRecapModalData(sessionId, { apiFetch, getLang, t }) {
  const [markdown, setMarkdown] = useState('')
  const [meta, setMeta] = useState(null)
  const [newEventCount, setNewEventCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [isRegenerating, setIsRegenerating] = useState(false)
  const [error, setError] = useState('')
  const controllerRef = useRef(null)
  const reqSeqRef = useRef(0)

  const applySuccess = useCallback(
    (res) => {
      setMarkdown(res.markdown ?? '')
      setMeta(res.meta ?? null)
      setNewEventCount(typeof res.newEventCount === 'number' ? res.newEventCount : 0)
      setError('')
      clearReadyDot(sessionId)
    },
    [sessionId],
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
      setError('')

      const res = await postJson(
        apiFetch,
        '/api/session-relay/recap',
        { sessionId, refresh: true, language: getLang() },
        controller.signal,
      )
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      if (res?.ok) applySuccess(res)
      else applyFailure(res)
      setLoading(false)
      setIsRegenerating(false)
    },
    [apiFetch, sessionId, getLang, applySuccess, applyFailure],
  )

  useEffect(() => {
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
        '/api/session-relay/recap/get',
        { sessionId },
        controller.signal,
      )
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      if (saved?.ok && saved.exists) {
        applySuccess(saved)
        setLoading(false)
        return
      }
      const generated = await postJson(
        apiFetch,
        '/api/session-relay/recap',
        { sessionId, refresh: false, language: getLang() },
        controller.signal,
      )
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      if (generated?.ok) applySuccess(generated)
      else applyFailure(generated)
      setLoading(false)
    })()

    return () => controller.abort()
  }, [sessionId, apiFetch, getLang, applySuccess, applyFailure])

  return { markdown, meta, newEventCount, loading, isRegenerating, error, regenerate }
}

function RecapBody({ data, ctx, t, onRetry }) {
  const { loading, markdown, isRegenerating, meta, error } = data
  return (
    <div className="dsh-relay-body">
      {loading && !markdown && <div className="dsh-relay-status">{t('recap.loading')}</div>}
      {loading && markdown && isRegenerating && (
        <div className="dsh-relay-refreshing" role="status">
          {t('recap.refreshing')}
        </div>
      )}
      {markdown && (
        <div className="dsh-relay-md" data-refreshing={isRegenerating ? 'true' : undefined}>
          {renderMarkdown(markdown)}
        </div>
      )}
      {markdown && <BranchFamilySection meta={meta} ctx={ctx} t={t} />}
      {!loading && !markdown && error && (
        <div className="dsh-relay-status" role="alert" data-dsh-relay-error="">
          <div style={{ fontWeight: 600, marginBottom: '6px' }}>{t('recap.failed')}</div>
          <div style={{ marginBottom: '12px' }}>{error}</div>
          <button type="button" className="dsh-relay-btn" onClick={onRetry}>
            {t('recap.retry')}
          </button>
        </div>
      )}
      {!loading && !markdown && !error && (
        <div className="dsh-relay-status">{t('recap.empty')}</div>
      )}
    </div>
  )
}

function RecapModal({ sessionId, displayTitle, ctx, apiFetch, t, getLang }) {
  const cardRef = useRef(null)
  const data = useRecapModalData(sessionId, { apiFetch, getLang, t })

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

  const handleRegenerate = () => {
    void data.regenerate(Boolean(data.markdown))
  }

  const freshnessText = formatFreshness(data.meta, data.newEventCount, getLang(), t)
  const headingSubtitle = data.meta?.title || displayTitle || ''
  const regenDisabled = data.loading || (Boolean(data.markdown) && data.newEventCount === 0)

  return (
    <div
      className="dsh-relay-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) closeRecap()
      }}
    >
      <div
        ref={cardRef}
        data-dsh-relay-card=""
        role="dialog"
        aria-modal="true"
        aria-label={t('recap.title')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dsh-relay-head">
          <div className="dsh-relay-head-left">
            <RecapIcon size={16} />
            <h2 className="dsh-relay-head-title">{t('recap.title')}</h2>
            {headingSubtitle && (
              <span className="dsh-relay-head-sub" title={headingSubtitle}>
                {headingSubtitle}
              </span>
            )}
          </div>
          <button
            type="button"
            className="dsh-relay-close"
            aria-label={t('recap.close')}
            title={t('recap.close')}
            onClick={closeRecap}
          >
            ×
          </button>
        </div>

        <RecapBody data={data} ctx={ctx} t={t} onRetry={handleRegenerate} />

        {data.markdown && data.error && (
          <div className="dsh-relay-error-bar" role="alert" data-dsh-relay-error="">
            <span className="dsh-relay-error-text">{data.error}</span>
            <button
              type="button"
              className="dsh-relay-btn"
              disabled={data.loading}
              onClick={handleRegenerate}
            >
              {t('recap.retry')}
            </button>
          </div>
        )}

        <div className="dsh-relay-foot">
          <span className="dsh-relay-freshness">{freshnessText}</span>
          <div className="dsh-relay-actions">
            <button
              type="button"
              className="dsh-relay-btn"
              data-dsh-relay-keep=""
              onClick={closeRecap}
            >
              {t('recap.keep')}
            </button>
            <button
              type="button"
              className="dsh-relay-btn dsh-relay-btn-primary"
              data-dsh-relay-regen=""
              disabled={regenDisabled}
              title={regenDisabled && !data.loading ? t('recap.noNewTooltip') : undefined}
              onClick={handleRegenerate}
            >
              {t('recap.regenerate')}
            </button>
          </div>
        </div>
      </div>
    </div>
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
 * Mount Recap client slots (`conversation.input.right`, `sidebar.workspaces.session.menu.item`, `shell.overlay`).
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

  function RecapButton({ sessionId }) {
    const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
    useIdleAutoRecap(sessionId, {
      apiFetch,
      getLang,
      enabled: autoRecap,
      idleMinutes: autoRecapIdleMinutes,
    })
    const hasDot = Boolean(sessionId && snap.readyDots[sessionId])
    const label = hasDot ? t('recap.buttonReadyTitle') : t('recap.buttonTitle')

    return (
      <button
        type="button"
        data-dsh-relay-recap-btn=""
        title={label}
        aria-label={label}
        onClick={() => openRecapFor(sessionId, '')}
      >
        <RecapIcon size={16} />
        {hasDot && <span data-dsh-relay-dot="" aria-hidden="true" />}
      </button>
    )
  }

  function RecapMenuItem({ sessionId, displayTitle, useMenuOpenState }) {
    const closeMenu = useCloseMenu(useMenuOpenState)
    const handleClick = (event) => {
      event.stopPropagation()
      closeMenu()
      openRecapFor(sessionId, displayTitle || '')
    }

    return (
      <button type="button" role="menuitem" data-dsh-relay-menu-recap="" onClick={handleClick}>
        <RecapIcon size={14} />
        <span>{t('recap.menuItem')}</span>
      </button>
    )
  }

  function RecapOverlay() {
    const snap = useSyncExternalStore(recapStore.subscribe, recapStore.getSnapshot)
    if (!snap.open || !snap.sessionId) return null
    return (
      <RecapModal
        key={snap.sessionId}
        sessionId={snap.sessionId}
        displayTitle={snap.displayTitle}
        ctx={ctx}
        apiFetch={apiFetch}
        t={t}
        getLang={getLang}
      />
    )
  }

  slots.inject('conversation.input.right', () =>
    slots.register(
      {
        name: 'conversation.input.right',
        id: 'session-relay-recap-button',
        order: 25,
      },
      RecapButton,
    ),
  )

  slots.inject('sidebar.workspaces.session.menu.item', () =>
    slots.register(
      {
        name: 'sidebar.workspaces.session.menu.item',
        id: 'session-relay-recap-menu',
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
        id: 'session-relay-recap-overlay',
        order: 90,
      },
      RecapOverlay,
    ),
  )

  ctx?.effect?.(() => () => closeRecap(), 'session-relay: recap cleanup')
}
