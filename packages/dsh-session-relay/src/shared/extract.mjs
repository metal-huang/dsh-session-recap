/**
 * 从会话事件里抽取纯文本。
 *
 * 用户消息和助手回复都有 `content` 数组（text blocks）。
 * 工具调用只看 name + input 摘要。
 * 其他事件（turn/start、turn/end 等）返回空串。
 *
 * @param {any} event 会话事件
 * @returns {string} 纯文本，可能为空
 */
export function extractText(event) {
  if (!event || typeof event !== 'object') return ''
  const data = event.data
  if (!data || typeof data !== 'object') return ''

  if (event.type === 'user/message' || event.type === 'assistant/message') {
    const content = Array.isArray(data.content) ? data.content : []
    return content
      .filter((b) => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n')
  }

  if (event.type === 'tool/call') {
    const name = typeof data.name === 'string' ? data.name : ''
    const input = typeof data.input === 'string' ? data.input : JSON.stringify(data.input ?? '')
    return `[tool: ${name}] ${input}`
  }

  return ''
}

/**
 * 判断一条事件是否是用户主动发的消息。
 * @param {any} event 会话事件
 * @returns {boolean}
 */
export function isUserMessage(event) {
  return event?.type === 'user/message' && event?.data?.source?.kind === 'user'
}

/**
 * 从事件列表里统计分叉后的用户消息数。
 * @param {any[]} events 会话事件列表
 * @param {number} forkSeq 分叉点的事件序号（inheritedEventCount）
 * @returns {number}
 */
export function countUserMessagesAfterFork(events, forkSeq) {
  let count = 0
  for (const event of events) {
    if (typeof event.seq !== 'number' || event.seq < forkSeq) continue
    if (isUserMessage(event)) count++
  }
  return count
}

/**
 * 按预算折叠事件列表为文本摘录。
 *
 * 保留头尾，中间截断。每条事件抽取文本后拼接，总字符数不超过预算。
 *
 * @param {any[]} events 会话事件列表
 * @param {number} maxChars 总字符预算
 * @param {number} maxEventChars 单条事件上限
 * @returns {string} 摘录文本
 */
export function foldEvents(events, maxChars, maxEventChars) {
  const lines = []
  let total = 0

  for (const event of events) {
    const text = extractText(event)
    if (!text) continue
    const truncated = text.length > maxEventChars ? text.slice(0, maxEventChars) + '…' : text
    if (total + truncated.length > maxChars) break
    lines.push(truncated)
    total += truncated.length
  }

  return lines.join('\n---\n')
}
