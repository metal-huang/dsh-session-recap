/**
 * Client 侧：回顾按钮 + 浮层卡片。
 *
 * 两个入口：
 * - conversation.input.right 的「回顾」按钮
 * - sidebar.workspaces.session.menu.item 的「回顾会话」菜单项
 *
 * 点击后调 Host 的 POST /api/session-relay/recap，在 shell.overlay 里展示卡片。
 */

import { useState, useCallback } from 'react'

/** 调 Host API */
async function fetchRecap(sessionId, refresh = false) {
  const transport = globalThis.__DSH_TRANSPORT__
  if (!transport?.fetch) return { ok: false, error: 'transport 不可用' }
  try {
    const resp = await transport.fetch('/api/session-relay/recap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, refresh }),
    })
    return await resp.json()
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/** 获取已保存的回顾 */
async function getSavedRecap(sessionId) {
  const transport = globalThis.__DSH_TRANSPORT__
  if (!transport?.fetch) return { ok: false, error: 'transport 不可用' }
  try {
    const resp = await transport.fetch('/api/session-relay/recap/get', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    })
    return await resp.json()
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/**
 * 回顾卡片组件。
 * 在 shell.overlay 里展示，不占聊天区。
 */
function RecapCard({ sessionId, onClose }) {
  const [markdown, setMarkdown] = useState('')
  const [meta, setMeta] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true)
      setError('')
      const result = await fetchRecap(sessionId, refresh)
      if (result.ok) {
        setMarkdown(result.markdown ?? '')
        setMeta(result.meta ?? null)
      } else {
        setError(result.error ?? '生成失败')
      }
      setLoading(false)
    },
    [sessionId],
  )

  // 首次加载：先试已保存的，没有再生成
  const [loaded, setLoaded] = useState(false)
  if (!loaded) {
    setLoaded(true)
    void (async () => {
      const saved = await getSavedRecap(sessionId)
      if (saved.ok) {
        setMarkdown(saved.markdown ?? '')
        setMeta(saved.meta ?? null)
      } else {
        await load(false)
      }
    })()
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0,0,0,0.4)',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        style={{
          width: 'min(640px, 90vw)',
          maxHeight: '80vh',
          overflow: 'auto',
          background: 'var(--dsw-alias-surface-elevated, #1e1e2e)',
          color: 'var(--dsw-alias-text, #cdd6f4)',
          borderRadius: '12px',
          padding: '24px',
          boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '16px',
          }}
        >
          <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 600 }}>会话回顾</h2>
          <button
            onClick={onClose}
            style={{
              background: 'none',
              border: 'none',
              color: 'var(--dsw-alias-text-secondary, #a6adc8)',
              cursor: 'pointer',
              fontSize: '20px',
              padding: '4px',
            }}
          >
            ×
          </button>
        </div>

        {/* 加载中 */}
        {loading && (
          <div style={{ padding: '20px', textAlign: 'center', opacity: 0.7 }}>生成中…</div>
        )}

        {/* 错误 */}
        {error && !loading && (
          <div
            style={{
              padding: '12px',
              background: 'rgba(243,139,168,0.1)',
              borderRadius: '8px',
              marginBottom: '12px',
            }}
          >
            {error}
          </div>
        )}

        {/* 内容 */}
        {markdown && !loading && (
          <div style={{ lineHeight: 1.7, whiteSpace: 'pre-wrap', fontSize: '14px' }}>
            {markdown}
          </div>
        )}

        {/* 底部：时间戳 + 操作 */}
        <div
          style={{
            marginTop: '16px',
            paddingTop: '12px',
            borderTop: '1px solid var(--dsw-alias-border, #313244)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: '12px',
            color: 'var(--dsw-alias-text-secondary, #a6adc8)',
          }}
        >
          <span>
            {meta?.generatedAt ? `生成于 ${new Date(meta.generatedAt).toLocaleString()}` : ''}
          </span>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              onClick={() => load(true)}
              disabled={loading}
              style={{
                padding: '6px 12px',
                borderRadius: '6px',
                border: '1px solid var(--dsw-alias-border, #313244)',
                background: 'var(--dsw-alias-surface, #181825)',
                color: 'var(--dsw-alias-text, #cdd6f4)',
                cursor: loading ? 'default' : 'pointer',
                opacity: loading ? 0.5 : 1,
                fontSize: '12px',
              }}
            >
              重新生成
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * 回顾按钮组件。
 * 挂在 conversation.input.right。
 */
function RecapButton() {
  const [open, setOpen] = useState(false)
  const [sessionId, setSessionId] = useState('')

  // 从全局状态获取当前会话 id
  const getCurrentSessionId = () => {
    // DSH 的会话 id 在 URL hash 里：#/session/<id>
    const hash = globalThis.location?.hash ?? ''
    const match = hash.match(/\/session\/([^/]+)/)
    return match?.[1] ?? ''
  }

  const handleClick = () => {
    const id = getCurrentSessionId()
    if (!id) return
    setSessionId(id)
    setOpen(true)
  }

  return (
    <>
      <button
        onClick={handleClick}
        title="回顾当前会话"
        style={{
          padding: '6px 10px',
          borderRadius: '6px',
          border: '1px solid var(--dsw-alias-border, #313244)',
          background: 'var(--dsw-alias-surface, #181825)',
          color: 'var(--dsw-alias-text-secondary, #a6adc8)',
          cursor: 'pointer',
          fontSize: '12px',
          display: 'flex',
          alignItems: 'center',
          gap: '4px',
        }}
      >
        <span style={{ fontSize: '14px' }}>&#x1F4CB;</span>
        回顾
      </button>
      {open && <RecapCard sessionId={sessionId} onClose={() => setOpen(false)} />}
    </>
  )
}

/**
 * 注册 Client 侧槽位。
 * @param ctx Client context
 */
export function applyRecapClient(ctx) {
  // 输入框右侧的回顾按钮
  ctx.slots.inject('conversation.input.right', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.right',
        id: 'session-relay-recap-button',
        order: 100,
      },
      RecapButton,
    ),
  )
}
