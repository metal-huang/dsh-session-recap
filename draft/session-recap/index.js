/**
 * @local/dsh-session-recap — host half.
 *
 * One HTTP route and one event listener, both read-only against the session
 * corpus except for the explicit branch rename:
 *
 *   POST /session-recap   { sessionId } -> { ok, markdown, meta }
 *       Reads the session log through ctx.sessionQuery, separates inherited
 *       (pre-fork) events from the branch's own events, collects sibling
 *       branches of the same parent, and asks the configured/default model
 *       for a Markdown recap. Nothing is ever appended to the session log:
 *       the recap is derived from the log, not part of it.
 *
 *   session/event listener (turn/end)
 *       When a forked session has accumulated enough own user messages and
 *       has no user-pinned title yet, generates a branch name from the
 *       branch's own messages and pins it via sessionTitle.rename, so fork
 *       lists stop showing N copies of the parent title.
 *
 * Browser trust fence mirrors the /api gateway posture: loopback or a
 * deployment-trusted authority, and no cross-site browser requests.
 */

export const name = '@local/dsh-session-recap'
export const inject = ['webServer', 'sessionQuery', 'llm']

const DEFAULTS = {
  maxTranscriptChars: 60000,
  maxEventChars: 1500,
  maxSiblings: 5,
  maxOutputTokens: 4096,
  language: 'auto',
  model: null,
  autoRename: true,
  autoRenameUserMessages: 2,
  autoRenameParentPrefix: true,
}

// ── small helpers ───────────────────────────────────────────────────────────

function safeGet(ctx, key) {
  try { return typeof ctx.get === 'function' ? ctx.get(key) : ctx[key] } catch { return undefined }
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

function clip(s, n) {
  s = (s || '').trim()
  return s.length > n ? s.slice(0, n) + ' …' : s
}

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
}

/** One transcript line per meaningful event; null for events we skip. */
function eventLine(event, maxEventChars) {
  if (event.type === 'user/message') {
    const t = textOfContent(event.data?.content)
    return t ? `[用户] ${clip(t, maxEventChars)}` : null
  }
  if (event.type === 'assistant/message') {
    const t = textOfContent(event.data?.content)
    return t ? `[助手] ${clip(t, maxEventChars)}` : null
  }
  return null
}

/**
 * Events -> bounded transcript. Over budget keeps the opening (what the
 * session set out to do) plus the tail (where it stopped), dropping middle.
 */
function buildTranscript(events, cfg, maxChars) {
  const lines = []
  for (const e of events) {
    const line = eventLine(e, cfg.maxEventChars)
    if (line) lines.push(line)
  }
  const total = lines.reduce((n, l) => n + l.length + 1, 0)
  if (total <= maxChars) return lines.join('\n')
  const head = lines.slice(0, 2)
  const tail = []
  let used = head.reduce((n, l) => n + l.length + 1, 0) + 40
  for (let i = lines.length - 1; i >= 2; i--) {
    const need = lines[i].length + 1
    if (used + need > maxChars) break
    tail.unshift(lines[i])
    used += need
  }
  return [...head, '……（中间内容省略）……', ...tail].join('\n')
}

// ── browser-trust fence (same posture as the shipped media plugin) ─────────

function parseAuthority(authority) {
  try { return new URL(`http://${authority}`) } catch { return undefined }
}

function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  return parts.length === 4 && parts[0] === '127'
    && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

function trustedHostsOf(ctx) {
  for (const service of ['webStartup', 'webRuntime']) {
    const value = safeGet(ctx, service)
    if (Array.isArray(value?.trustedHosts)) return value.trustedHosts
  }
  return []
}

function trusted(req, trustedHosts) {
  const host = typeof req.headers.host === 'string' ? req.headers.host : undefined
  if (host === undefined) return false
  const hostUrl = parseAuthority(host)
  if (hostUrl === undefined) return false
  if (!isLoopbackHostname(hostUrl.hostname)) {
    const ok = trustedHosts.some((entry) => {
      const entryUrl = parseAuthority(entry)
      return entryUrl !== undefined && (entryUrl.port === '' ? entryUrl.hostname === hostUrl.hostname : entryUrl.host === hostUrl.host)
    })
    if (!ok) return false
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try { return new URL(origin).hostname === hostUrl.hostname } catch { return false }
}

function readBody(req, cap = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let n = 0
    req.on('data', (c) => {
      n += c.length
      if (n > cap) { reject(new HttpError(413, 'body too large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body))
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
  })
  res.end(buf)
}

// ── model calls ─────────────────────────────────────────────────────────────

function resolveRoute(ctx, cfg) {
  if (cfg.model && cfg.model.provider && cfg.model.model) return cfg.model
  const sel = safeGet(ctx, 'agentDefaultModel')?.currentSelection?.()
  if (sel && sel.provider && sel.model) {
    const route = { provider: sel.provider, model: sel.model }
    if (sel.reasoningEffort) route.reasoningEffort = sel.reasoningEffort
    return route
  }
  throw new Error('没有可用的模型：请在插件配置里设置 model.provider / model.model，或先在设置里配置默认模型')
}

async function llmText(ctx, route, system, userText, maxTokens, signal) {
  const options = {
    provider: route.provider,
    model: route.model,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
    maxTokens,
    signal,
  }
  if (route.reasoningEffort) options.reasoningEffort = route.reasoningEffort
  let text = ''
  let failure = null
  for await (const chunk of ctx.llm.stream(options)) {
    if (chunk.type === 'text-delta') text += chunk.text
    else if (chunk.type === 'finish') {
      const reason = chunk.reason
      if (reason && (reason.kind === 'error' || reason.kind === 'aborted')) failure = reason.failure
    }
  }
  if (failure) throw new Error(failure.message || '模型调用失败')
  return text.trim()
}

// ── recap ───────────────────────────────────────────────────────────────────

function recapSystem(lang) {
  const langRule = lang === 'zh'
    ? '用简体中文输出。'
    : lang === 'en'
      ? 'Write in English.'
      : '用与会话内容一致的语言输出（会话主要是中文就用中文，主要是英文就用英文）。'
  return [
    '你是一个「会话回顾」助手。用户隔了几天重新打开一个 AI 协作会话，需要一份能快速接手的回顾。',
    langRule,
    '输出 Markdown，严格用以下小节（不要加别的大标题）：',
    '## 在做什么 —— 一到三句话概括这个会话的目标。',
    '## 最近进展 —— 3~8 条要点，最近的、最重要的在前；说结论，不要复述工具调用细节。',
    '## 未完成事项 —— 列出还没做完的事、用户还没回答的问题、悬而未决的提议；确实没有就写「无明显遗留」。',
    '如果输入里包含【分支信息】，再加一节：## 分支情况 —— 说明这个会话从哪分叉、本分支专注什么、每个兄弟分支各自在做什么（一个分支一句话）。',
    '要求：基于给出的事实，不要编造；总长度控制在 600 字以内（分支情况除外）；直接输出正文，不要客套话。',
  ].join('\n')
}

function ownUserMessages(events, inheritedCount) {
  return events.slice(inheritedCount)
    .filter((e) => e.type === 'user/message')
    .map((e) => textOfContent(e.data?.content))
    .filter(Boolean)
}

async function recap(ctx, cfg, sessionId, signal) {
  const snap = await ctx.sessionQuery.readSession(sessionId)
  const header = snap.session
  const events = snap.events || []
  const inheritedCount = Math.min(Math.max(snap.inheritedEventCount || 0, 0), events.length)
  const isFork = Boolean(header.parentSession) && header.origin !== 'subagent'

  let lineage = null
  if (isFork) {
    const parentId = header.parentSession
    const [parentTitleSnap, children] = await Promise.all([
      ctx.sessionQuery.readTitle(parentId).catch(() => undefined),
      ctx.sessionQuery.filterSessions([{ kind: 'parent', values: [parentId] }]).catch(() => []),
    ])
    const siblingRecords = (children || [])
      .filter((r) => r.header.id !== header.id && r.header.origin !== 'subagent')
      .slice(0, cfg.maxSiblings)
    const siblings = []
    for (const record of siblingRecords) {
      try {
        const [sibSnap, sibTitle] = await Promise.all([
          ctx.sessionQuery.readSession(record.header.id),
          ctx.sessionQuery.readTitle(record.header.id).catch(() => undefined),
        ])
        const sibInherited = Math.min(Math.max(sibSnap.inheritedEventCount || 0, 0), (sibSnap.events || []).length)
        siblings.push({
          sessionId: record.header.id,
          title: sibTitle?.title || '',
          userSamples: ownUserMessages(sibSnap.events || [], sibInherited).slice(0, 3).map((t) => clip(t, 160)),
        })
      } catch { /* a sibling that cannot be read is skipped, not fatal */ }
    }
    lineage = {
      parentId,
      parentTitle: parentTitleSnap?.title || '',
      siblings,
    }
  }

  let transcript
  if (isFork) {
    const inheritedPart = buildTranscript(events.slice(0, inheritedCount), cfg, Math.floor(cfg.maxTranscriptChars * 0.35))
    const ownPart = buildTranscript(events.slice(inheritedCount), cfg, Math.floor(cfg.maxTranscriptChars * 0.65))
    transcript = [
      '【分叉前继承的历史（仅作背景，不是本分支自己的进展）】',
      inheritedPart || '（无）',
      '',
      '【分叉后本分支自己的内容（回顾重点）】',
      ownPart || '（无）',
    ].join('\n')
  } else {
    transcript = buildTranscript(events, cfg, cfg.maxTranscriptChars)
  }
  if (!transcript.replace(/【[^】]*】/g, '').replace(/（无）/g, '').trim()) {
    throw new HttpError(409, '这个会话还没有可总结的内容')
  }

  const metaLines = [`会话标题：${(await ctx.sessionQuery.readTitle(sessionId).catch(() => undefined))?.title || '（无）'}`]
  if (lineage) {
    metaLines.push('', '【分支信息】', `本分支分叉自父会话：${lineage.parentTitle || lineage.parentId}`)
    for (const sib of lineage.siblings) {
      metaLines.push(`兄弟分支「${sib.title || sib.sessionId}」分叉后的用户消息摘录：${sib.userSamples.join(' ／ ') || '（暂无新消息）'}`)
    }
  }

  const userText = `${metaLines.join('\n')}\n\n【会话事件摘录】\n${transcript}`
  const route = resolveRoute(ctx, cfg)
  const markdown = await llmText(ctx, route, recapSystem(cfg.language), userText, cfg.maxOutputTokens, signal)

  return {
    markdown,
    meta: {
      title: (await ctx.sessionQuery.readTitle(sessionId).catch(() => undefined))?.title || '',
      isFork,
      parentTitle: lineage?.parentTitle || '',
      siblings: (lineage?.siblings || []).map((s) => ({ sessionId: s.sessionId, title: s.title })),
      model: `${route.provider}/${route.model}`,
    },
  }
}

// ── branch auto-naming ──────────────────────────────────────────────────────

function titleSystem() {
  return [
    '你为一个会话分支起名字。这个会话是从另一个会话分叉出来的，输入是分叉之后这个分支自己的用户消息。',
    '输出一个不超过 16 个字的短语，概括这个分支在做什么，让它能在列表里和其他分支区分开。',
    '只输出名称本身：不要引号、不要句号结尾、不要解释、不要换行。',
  ].join('\n')
}

function sanitizeTitle(raw) {
  return (raw || '')
    .split('\n')[0]
    .replace(/^[\s"'「『]+|[\s"'」』。．.，,、；;：:！!？?]+$/g, '')
    .slice(0, 24)
    .trim()
}

function watchForkNaming(ctx, cfg) {
  const inFlight = new Set()
  ctx.on('session/event', (session, event) => {
    try {
      if (event?.type !== 'turn/end') return
      const header = session?.header
      if (!header?.parentSession || header.origin === 'subagent') return
      if (inFlight.has(header.id)) return
      const own = session.ownEvents()
      // A user-pinned title (manual rename, or one we pinned) is respected forever.
      const pinned = own.some((e) => e.type === 'session/title' && e.data?.source?.kind === 'user')
      if (pinned) return
      const userTexts = own
        .filter((e) => e.type === 'user/message')
        .map((e) => textOfContent(e.data?.content))
        .filter(Boolean)
      if (userTexts.length < Math.max(1, cfg.autoRenameUserMessages)) return
      const sessionTitle = safeGet(ctx, 'sessionTitle')
      if (!sessionTitle) return

      inFlight.add(header.id)
      ;(async () => {
        const route = resolveRoute(ctx, cfg)
        const parentTitle = cfg.autoRenameParentPrefix
          ? (await ctx.sessionQuery.readTitle(header.parentSession).catch(() => undefined))?.title || ''
          : ''
        const sample = userTexts.slice(0, 6).map((t, i) => `${i + 1}. ${clip(t, 300)}`).join('\n')
        const name = sanitizeTitle(await llmText(ctx, route, titleSystem(), sample, 80, undefined))
        if (!name) return
        const finalTitle = parentTitle ? clip(`${parentTitle} · ${name}`, 60) : name
        sessionTitle.rename(session, finalTitle)
      })()
        .catch((error) => console.warn('[dsh-session-recap] branch naming failed:', error?.message || error))
        .finally(() => inFlight.delete(header.id))
    } catch { /* naming is best-effort and must never disturb the turn */ }
  })
}

// ── plugin body ─────────────────────────────────────────────────────────────

export function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...(config || {}) }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/session-recap',
    handler: async (req, res) => {
      try {
        if (!trusted(req, trustedHostsOf(ctx))) throw new HttpError(403, 'forbidden')
        if (req.method !== 'POST') throw new HttpError(405, 'method not allowed')
        let payload
        try { payload = JSON.parse(await readBody(req)) } catch { throw new HttpError(400, 'invalid JSON body') }
        const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId : ''
        if (!sessionId) throw new HttpError(400, 'sessionId is required')
        const result = await recap(ctx, cfg, sessionId, undefined)
        sendJson(res, 200, { ok: true, ...result })
      } catch (error) {
        const status = error instanceof HttpError ? error.status : 500
        sendJson(res, status, { ok: false, error: { message: error?.message || String(error) } })
      }
    },
  }), 'dsh-session-recap: POST /session-recap')

  if (cfg.autoRename !== false) watchForkNaming(ctx, cfg)
}
