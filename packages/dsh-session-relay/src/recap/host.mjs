/**
 * Recap Host 侧：HTTP 路由 + 模型调用 + 卡片持久化。
 *
 * POST /session-relay/recap { sessionId } -> { ok, markdown, meta }
 * 读会话事件 → 构建摘录 → 调模型 → 返回 Markdown。
 * 卡片持久化到内存 Map（后续可迁移到 storageDomain）。
 */
import { foldEvents } from '../shared/extract.mjs'
import { buildForkTree, listSummaries, getLineage, getSessionEvents } from '../shared/lineage.mjs'

/** 卡片存储 */
const RECAP_STORE = new Map()

const JSON_HEADERS = { 'Content-Type': 'application/json' }

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS })
}

function badRequest(message) {
  return jsonResponse({ ok: false, error: message }, 400)
}

function serverError(error) {
  return jsonResponse({ ok: false, error: String(error?.message ?? error) }, 500)
}

/**
 * 生成回顾。
 */
async function generateRecap(ctx, sessionId, config) {
  const events = getSessionEvents(ctx, sessionId)
  if (events.length === 0) return { ok: false, error: '会话没有内容' }

  const lineage = getLineage(ctx, sessionId)
  const transcript = foldEvents(
    events,
    config.maxTranscriptChars ?? 60000,
    config.maxEventChars ?? 1500,
  )

  const parts = ['总结这个会话。格式：在做什么 / 最近进展 / 未完成事项。用简洁的中文回答。']
  if (lineage.isFork) {
    parts.push(`\n这是一个 fork 分支，从「${lineage.parent?.title ?? '未知'}」分叉出来。`)
    if (lineage.siblings.length > 0) {
      parts.push(`兄弟分支：${lineage.siblings.map((s) => s.title).join('、')}。`)
    }
  }
  parts.push(`\n会话内容：\n${transcript}`)

  const llm = ctx.get('llm')
  if (!llm) return { ok: false, error: '模型服务不可用' }

  const session = ctx.sessions?.get(sessionId)
  const route = config.model ?? session?.requestHeader()?.config
  const provider = route?.provider
  const model = route?.model
  if (!provider || !model) return { ok: false, error: '没有可用的模型路由' }

  try {
    const { BlockAssembler } = await import('@deepseek-ai/dsh-llm')
    const assembler = new BlockAssembler()

    for await (const chunk of llm.stream({
      provider,
      model,
      messages: [{ role: 'user', content: [{ type: 'text', text: parts.join('\n') }] }],
      maxTokens: config.maxOutputTokens ?? 4096,
      sessionId,
    })) {
      assembler.push(chunk)
      if (chunk.type === 'finish') break
    }

    const markdown = assembler.text?.trim()
    if (!markdown) return { ok: false, error: '模型没有返回内容' }

    const meta = {
      generatedAt: Date.now(),
      eventCount: events.length,
      coveredSeq: events[events.length - 1]?.seq ?? 0,
      isFork: lineage.isFork,
      parentTitle: lineage.parent?.title,
      siblings: lineage.siblings.map((s) => ({ id: s.id, title: s.title })),
    }

    RECAP_STORE.set(sessionId, { markdown, meta })
    return { ok: true, markdown, meta }
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) }
  }
}

/**
 * 注册 HTTP 路由。
 */
export function registerRecapRoutes(ctx, config) {
  ctx.inject(['connection'], (child) => {
    // 生成/获取回顾
    child.connection.fetch.register({
      path: '/api/session-relay/recap',
      methods: ['POST'],
      requestBody: 'streaming',
      fetch: async (request) => {
        try {
          const body = await request.json()
          const sessionId = body?.sessionId
          if (typeof sessionId !== 'string') return badRequest('缺少 sessionId')

          if (!body?.refresh) {
            const saved = RECAP_STORE.get(sessionId)
            if (saved) return jsonResponse({ ok: true, ...saved })
          }

          const result = await generateRecap(ctx, sessionId, config)
          return jsonResponse(result)
        } catch (error) {
          return serverError(error)
        }
      },
    })

    // 获取已保存的卡片
    child.connection.fetch.register({
      path: '/api/session-relay/recap/get',
      methods: ['POST'],
      requestBody: 'streaming',
      fetch: async (request) => {
        try {
          const body = await request.json()
          const sessionId = body?.sessionId
          if (typeof sessionId !== 'string') return badRequest('缺少 sessionId')

          const saved = RECAP_STORE.get(sessionId)
          if (!saved) return jsonResponse({ ok: false, error: '没有保存的回顾' })
          return jsonResponse({ ok: true, ...saved })
        } catch (error) {
          return serverError(error)
        }
      },
    })

    // 获取分叉树
    child.connection.fetch.register({
      path: '/api/session-relay/fork-tree',
      methods: ['POST'],
      requestBody: 'streaming',
      fetch: async () => {
        try {
          const summaries = listSummaries(ctx)
          const tree = buildForkTree(summaries)
          return jsonResponse({ ok: true, tree })
        } catch (error) {
          return serverError(error)
        }
      },
    })
  })
}
