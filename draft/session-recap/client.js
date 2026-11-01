/**
 * @local/dsh-session-recap — client half (browser bundle, no build step).
 *
 * Three slot registrations sharing one tiny store:
 *   conversation.input.left                 a compact 「回顾」 button (current session)
 *   sidebar.workspaces.session.menu.item    a 「回顾会话」 row in each session's "..." menu
 *   shell.overlay                           the recap modal itself
 *
 * Clicking either entry POSTs the session id to the host route and renders
 * the returned Markdown in the overlay. The recap never enters the session.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-session-recap',
  factory(require) {
    'use strict'
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useSyncExternalStore } = React

    // ── dictionaries ────────────────────────────────────────────────────────

    const EN = {
      button: 'Recap',
      buttonTitle: 'Summarize what this session is doing, recent progress and leftover work',
      menuLabel: 'Recap session',
      recapTitle: 'Session recap',
      loading: 'Reading the session and summarizing…',
      retry: 'Retry',
      refresh: 'Regenerate',
      copy: 'Copy',
      copied: 'Copied',
      close: 'Close',
      forkFrom: 'Forked from',
      siblings: 'Sibling branches',
      errorTitle: 'Recap failed',
      untitled: 'Untitled session',
    }
    const ZH = {
      button: '回顾',
      buttonTitle: '总结这个会话在做什么、最近进展和未完成事项',
      menuLabel: '回顾会话',
      recapTitle: '会话回顾',
      loading: '正在读取会话并生成回顾…',
      retry: '重试',
      refresh: '重新生成',
      copy: '复制',
      copied: '已复制',
      close: '关闭',
      forkFrom: '分叉自',
      siblings: '兄弟分支',
      errorTitle: '生成失败',
      untitled: '未命名会话',
    }
    const browserZh = typeof navigator !== 'undefined' && String(navigator.language || '').toLowerCase().startsWith('zh')
    let dict = browserZh ? ZH : EN
    const t = (key) => dict[key] || EN[key] || key

    // ── store ───────────────────────────────────────────────────────────────

    const store = {
      state: { open: false, loading: false, error: null, markdown: '', meta: null, sessionId: '', title: '' },
      listeners: new Set(),
      set(patch) {
        this.state = { ...this.state, ...patch }
        this.listeners.forEach((fn) => fn())
      },
      subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) },
      get() { return this.state },
    }

    function openRecap(sessionId, title) {
      if (!sessionId) return
      store.set({ open: true, loading: true, error: null, markdown: '', meta: null, sessionId, title: title || '' })
      fetch('/session-recap', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      })
        .then((r) => r.json().then((j) => {
          if (!r.ok || !j.ok) throw new Error((j && j.error && j.error.message) || `HTTP ${r.status}`)
          if (store.state.sessionId === sessionId) store.set({ loading: false, markdown: j.markdown, meta: j.meta })
        }))
        .catch((e) => {
          if (store.state.sessionId === sessionId) store.set({ loading: false, error: String((e && e.message) || e) })
        })
    }

    // ── styling (host theme tokens only) ────────────────────────────────────

    const C = {
      bg: 'var(--dsw-alias-bg-base, #fff)',
      layer: 'var(--dsw-alias-bg-layer-1, #fff)',
      fg: 'var(--dsw-alias-label-primary, #1b1d24)',
      muted: 'var(--dsw-alias-label-secondary, #6c7080)',
      brand: 'var(--dsw-alias-brand-primary, #2f6fe0)',
      line: 'rgba(127,127,127,.28)',
      soft: 'rgba(127,127,127,.10)',
    }

    const S = {
      iconBtn: {
        display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 8px',
        fontSize: '12px', lineHeight: '18px', borderRadius: '6px', cursor: 'pointer',
        border: 'none', background: 'transparent', color: C.muted, whiteSpace: 'nowrap', flex: 'none',
      },
      menuItem: {
        display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '6px 10px',
        fontSize: '13px', lineHeight: '20px', border: 'none', background: 'transparent',
        color: 'inherit', cursor: 'pointer', textAlign: 'left', borderRadius: '6px',
      },
      backdrop: {
        position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,.45)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px',
      },
      panel: {
        width: '720px', maxWidth: '100%', maxHeight: '82vh', display: 'flex', flexDirection: 'column',
        background: C.layer, color: C.fg, borderRadius: '12px', border: `1px solid ${C.line}`,
        boxShadow: '0 12px 40px rgba(0,0,0,.35)', overflow: 'hidden',
      },
      head: {
        display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px',
        borderBottom: `1px solid ${C.line}`, flex: 'none', fontSize: '13px',
      },
      body: { flex: '1 1 auto', minHeight: 0, overflow: 'auto', padding: '14px 18px', fontSize: '13px', lineHeight: 1.75 },
      foot: {
        display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 14px',
        borderTop: `1px solid ${C.line}`, flex: 'none', fontSize: '12px', color: C.muted, flexWrap: 'wrap',
      },
      h2: { fontSize: '15px', fontWeight: 700, margin: '14px 0 6px' },
      h3: { fontSize: '13.5px', fontWeight: 700, margin: '12px 0 4px' },
      p: { margin: '6px 0' },
      list: { margin: '6px 0', paddingLeft: '22px' },
      li: { margin: '2px 0' },
      pre: {
        margin: '8px 0', padding: '10px', borderRadius: '8px', background: C.soft,
        fontSize: '12px', lineHeight: 1.55, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      },
      code: { background: C.soft, borderRadius: '4px', padding: '0 4px', fontSize: '12px' },
      center: { padding: '36px 10px', textAlign: 'center', color: C.muted, fontSize: '13px', lineHeight: 1.8 },
    }

    function hoverable(style) {
      return {
        ...style,
        onMouseEnter: (e) => { e.currentTarget.style.background = C.soft },
        onMouseLeave: (e) => { e.currentTarget.style.background = 'transparent' },
      }
    }

    function Icon(size) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none',
        xmlns: 'http://www.w3.org/2000/svg', style: { flex: 'none' }, 'aria-hidden': true,
      }, [
        h('circle', { key: 'a', cx: 8, cy: 8, r: 6.2, stroke: 'currentColor', strokeWidth: 1.4 }),
        h('path', { key: 'b', d: 'M8 4.8V8l2.1 1.4', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }),
      ])
    }

    // ── markdown (minimal: headings, lists, bold, code, paragraphs) ─────────

    function inline(text) {
      const parts = []
      const re = /(\*\*([^*]+)\*\*|`([^`]+)`)/g
      let m
      let last = 0
      let k = 0
      while ((m = re.exec(text))) {
        if (m.index > last) parts.push(text.slice(last, m.index))
        if (m[2] != null) parts.push(h('strong', { key: k++ }, m[2]))
        else parts.push(h('code', { key: k++, style: S.code }, m[3]))
        last = re.lastIndex
      }
      if (last < text.length) parts.push(text.slice(last))
      return parts
    }

    function renderMarkdown(md) {
      const lines = String(md || '').split('\n')
      const out = []
      let list = null
      let para = []
      let code = null
      let key = 0
      const flushPara = () => { if (para.length) { out.push(h('p', { key: `p${key++}`, style: S.p }, inline(para.join(' ')))); para = [] } }
      const flushList = () => {
        if (list) {
          out.push(h(list.ordered ? 'ol' : 'ul', { key: `l${key++}`, style: S.list },
            list.items.map((it, i) => h('li', { key: i, style: S.li }, inline(it)))))
          list = null
        }
      }
      for (const raw of lines) {
        const line = raw.replace(/\s+$/, '')
        if (code) {
          if (/^```/.test(line)) { out.push(h('pre', { key: `c${key++}`, style: S.pre }, code.join('\n'))); code = null } else code.push(raw)
          continue
        }
        if (/^```/.test(line)) { flushPara(); flushList(); code = []; continue }
        const mH = /^(#{1,4})\s+(.*)$/.exec(line)
        if (mH) { flushPara(); flushList(); out.push(h('div', { key: `h${key++}`, style: mH[1].length <= 2 ? S.h2 : S.h3 }, inline(mH[2]))); continue }
        const mUl = /^\s*[-*]\s+(.*)$/.exec(line)
        if (mUl) { flushPara(); if (!list || list.ordered) { flushList(); list = { ordered: false, items: [] } } list.items.push(mUl[1]); continue }
        const mOl = /^\s*\d+[.、]\s*(.*)$/.exec(line)
        if (mOl) { flushPara(); if (!list || !list.ordered) { flushList(); list = { ordered: true, items: [] } } list.items.push(mOl[1]); continue }
        if (line.trim() === '') { flushPara(); flushList(); continue }
        flushList()
        para.push(line.trim())
      }
      flushPara()
      flushList()
      if (code) out.push(h('pre', { key: `c${key++}`, style: S.pre }, code.join('\n')))
      return out
    }

    // ── components ──────────────────────────────────────────────────────────

    function RecapButton(props) {
      return h('button', {
        type: 'button',
        title: t('buttonTitle'),
        onClick: () => openRecap(props.sessionId, ''),
        style: S.iconBtn,
        ...hoverable({}),
      }, [Icon(14), h('span', { key: 'x' }, t('button'))])
    }

    function RecapMenuItem(props) {
      return h('button', {
        type: 'button',
        role: 'menuitem',
        onClick: () => openRecap(props.sessionId, props.displayTitle || ''),
        style: S.menuItem,
        ...hoverable({}),
      }, [Icon(14), h('span', { key: 'x' }, t('menuLabel'))])
    }

    function RecapOverlay() {
      const state = useSyncExternalStore(store.subscribe.bind(store), store.get.bind(store))
      const [copied, setCopied] = useState(false)

      useEffect(() => {
        if (!state.open) return undefined
        const onKey = (e) => { if (e.key === 'Escape') { store.set({ open: false }); e.stopPropagation() } }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
      }, [state.open])

      useEffect(() => { if (!state.loading) setCopied(false) }, [state.loading])

      if (!state.open) return null

      const meta = state.meta
      const heading = (meta && meta.title) || state.title || t('recapTitle')
      const copy = () => {
        try {
          navigator.clipboard.writeText(state.markdown).then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 2000)
          })
        } catch { /* clipboard unavailable */ }
      }

      return h('div', {
        style: S.backdrop,
        onMouseDown: (e) => { if (e.target === e.currentTarget) store.set({ open: false }) },
      }, h('div', { style: S.panel, role: 'dialog', 'aria-modal': 'true', 'aria-label': t('recapTitle') }, [
        h('div', { key: 'head', style: S.head }, [
          Icon(15),
          h('span', { key: 't', style: { fontWeight: 700, flex: 'none' } }, t('recapTitle')),
          h('span', {
            key: 'st', title: heading,
            style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: C.muted },
          }, heading),
          state.markdown ? h('button', { key: 're', type: 'button', onClick: () => openRecap(state.sessionId, state.title), style: S.iconBtn, ...hoverable({}) }, t('refresh')) : null,
          state.markdown ? h('button', { key: 'cp', type: 'button', onClick: copy, style: S.iconBtn, ...hoverable({}) }, copied ? t('copied') : t('copy')) : null,
          h('button', { key: 'x', type: 'button', autoFocus: true, onClick: () => store.set({ open: false }), style: S.iconBtn, ...hoverable({}) }, t('close')),
        ]),
        h('div', { key: 'body', style: S.body },
          state.loading
            ? h('div', { style: S.center }, t('loading'))
            : state.error
              ? h('div', { style: S.center }, [
                  h('div', { key: 't', style: { fontWeight: 700, color: C.fg } }, t('errorTitle')),
                  h('div', { key: 'd' }, state.error),
                  h('button', { key: 'r', type: 'button', onClick: () => openRecap(state.sessionId, state.title), style: { ...S.iconBtn, marginTop: '10px', border: `1px solid ${C.line}` }, ...hoverable({}) }, t('retry')),
                ])
              : renderMarkdown(state.markdown)),
        meta && (meta.isFork || (meta.siblings && meta.siblings.length))
          ? h('div', { key: 'foot', style: S.foot }, [
              meta.isFork ? h('span', { key: 'f' }, `${t('forkFrom')}：${meta.parentTitle || meta.parentId || '?'}`) : null,
              meta.siblings && meta.siblings.length
                ? h('span', { key: 's' }, `${t('siblings')}：${meta.siblings.map((s) => s.title || t('untitled')).join('、')}`)
                : null,
              meta.model ? h('span', { key: 'm', style: { marginLeft: 'auto' } }, meta.model) : null,
            ])
          : null,
      ]))
    }

    // ── registration ────────────────────────────────────────────────────────

    return {
      inject: ['slots'],
      apply(ctx) {
        try {
          const locale = typeof ctx.get === 'function' ? ctx.get('locale') : ctx.locale
          if (locale && typeof locale.register === 'function' && typeof locale.bind === 'function') {
            ctx.effect(() => {
              const d1 = locale.register('session-recap', 'en', EN)
              const d2 = locale.register('session-recap', 'zh', ZH)
              return () => { d1(); d2() }
            })
            const bound = locale.bind('session-recap')
            dict = new Proxy({}, { get: (_, key) => bound(key) || (browserZh ? ZH : EN)[key] || EN[key] || key })
          }
        } catch { /* locale service absent: browser-language fallback */ }

        ctx.slots.inject('conversation.input.left', () => ctx.slots.register(
          { name: 'conversation.input.left', id: 'session-recap', order: 50 }, RecapButton))
        ctx.slots.inject('sidebar.workspaces.session.menu.item', () => ctx.slots.register(
          { name: 'sidebar.workspaces.session.menu.item', id: 'session-recap', order: 250, label: () => t('menuLabel') }, RecapMenuItem))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          { name: 'shell.overlay', id: 'session-recap-overlay', order: 90 }, RecapOverlay))
      },
    }
  },
})
