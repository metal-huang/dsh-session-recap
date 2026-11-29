/**
 * 分支自动起名。
 *
 * 监听 session/event，fork 分支积累够 2 条用户消息后自动起名。
 * 用 ctx.llm 调模型生成名字，用 ctx.sessionTitle.rename 写标题。
 *
 * 规则：
 * - 只对有 parentSession 的会话生效（fork 分支）
 * - 等满 autoRenameUserMessages 条用户消息才触发
 * - 手动改过的名永远不覆盖（source.kind === 'user' 的标题跳过）
 * - 每个分支只自动起一次
 * - 模型不可用时退而用分叉后第一条用户消息截断当名字
 */
import { isUserMessage, extractText, countUserMessagesAfterFork } from '../shared/extract.mjs'

/** 已处理过的会话（防止重复起名） */
const processed = new Set()

/**
 * 生成分支名。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @param {any} config 插件配置
 * @returns {Promise<string|undefined>} 生成的名字，失败返回 undefined
 */
async function generateBranchName(ctx, sessionId, config) {
  const session = ctx.sessions?.get(sessionId)
  if (!session) return undefined

  const events = session.events ?? []
  const header = session.header ?? {}
  const forkSeq = header.inheritedEventCount ?? 0

  // 取分叉后的用户消息
  const ownMessages = []
  for (const event of events) {
    if (typeof event.seq !== 'number' || event.seq < forkSeq) continue
    if (isUserMessage(event)) {
      const text = extractText(event)
      if (text) ownMessages.push(text)
    }
  }

  if (ownMessages.length === 0) return undefined

  // 用第一条用户消息作为 fallback
  const fallback = ownMessages[0].slice(0, 16).replace(/\n/g, ' ').trim()

  // 尝试用模型生成
  const llm = ctx.get('llm')
  if (!llm) return fallback

  const route = config.model ?? session.requestHeader()?.config
  const provider = route?.provider
  const model = route?.model
  if (!provider || !model) return fallback

  try {
    const { BlockAssembler } = await import('@deepseek-ai/dsh-llm')
    const assembler = new BlockAssembler()
    const prompt = `给这个分支起个简短的名字（16 字以内），概括这个分支在做什么。只返回名字，不要其他内容。\n\n分支的用户消息：\n${ownMessages.join('\n---\n')}`

    for await (const chunk of llm.stream({
      provider,
      model,
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      maxTokens: 64,
      sessionId,
    })) {
      assembler.push(chunk)
      if (chunk.type === 'finish') break
    }

    const text = assembler.text?.trim()
    if (text && text.length <= 32) return text.slice(0, 16)
    return fallback
  } catch {
    return fallback
  }
}

/**
 * 检查一个会话是否需要自动起名。
 * @param {any} ctx Host context
 * @param {string} sessionId 会话 id
 * @param {any} config 插件配置
 * @returns {Promise<boolean>} 是否已处理
 */
export async function checkAndRename(ctx, sessionId, config) {
  if (processed.has(sessionId)) return false
  if (!config.autoRename) return false

  const session = ctx.sessions?.get(sessionId)
  if (!session) return false

  const header = session.header ?? {}
  if (!header.parentSession) return false // 不是 fork 分支

  // 检查是否已有用户钉住的标题
  const currentTitle = ctx.sessionTitle?.get(session)
  if (currentTitle?.source?.kind === 'user') {
    processed.add(sessionId)
    return false // 用户手动改过名，不覆盖
  }

  // 统计分叉后的用户消息数
  const events = session.events ?? []
  const forkSeq = header.inheritedEventCount ?? 0
  const count = countUserMessagesAfterFork(events, forkSeq)
  if (count < (config.autoRenameUserMessages ?? 2)) return false

  processed.add(sessionId)

  const name = await generateBranchName(ctx, sessionId, config)
  if (!name) return false

  try {
    ctx.sessionTitle?.rename(session, name)
    return true
  } catch {
    return false
  }
}

/**
 * 注册自动起名监听。
 * @param {any} ctx Host context
 * @param {any} config 插件配置
 */
export function registerAutoRename(ctx, config) {
  if (!config.autoRename) return

  ctx.on('session/event', (session, event) => {
    if (!isUserMessage(event)) return
    const sessionId = session?.id
    if (typeof sessionId !== 'string') return
    if (processed.has(sessionId)) return

    // 异步检查，不阻塞事件流
    void checkAndRename(ctx, sessionId, config).catch(() => {})
  })
}
