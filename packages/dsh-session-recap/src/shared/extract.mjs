// @ts-check
/**
 * 会话事件文本抽取、消息过滤、分叉切分与头尾折叠。
 *
 * 位于 shared 层：零本地相对导入、零平台包依赖。
 */

/**
 * @typedef {{ type?: string, text?: string }} ContentBlock
 * @typedef {{ kind?: string }} EventSource
 * @typedef {{
 *   id?: string,
 *   content?: string | ContentBlock[],
 *   message?: { content?: string | ContentBlock[] },
 *   name?: string,
 *   input?: unknown,
 *   arguments?: unknown,
 *   source?: EventSource,
 *   title?: string,
 * }} SessionEventData
 * @typedef {{
 *   seq?: number,
 *   time?: number | string,
 *   type?: string,
 *   data?: SessionEventData,
 * }} SessionEvent
 */

/** @type {Record<string, string>} */
const ROLE_PREFIX = {
  'user/message': '[User]',
  'assistant/message': '[Assistant]',
  'tool/call': '[Tool]',
}

const SEPARATOR = '\n---\n'

/**
 * 从字符串或内容块数组中抽取纯文本。
 * @param {unknown} raw
 * @returns {string}
 */
function extractContent(raw) {
  if (typeof raw === 'string') return raw
  if (!Array.isArray(raw)) return ''
  return raw
    .filter(
      /** @returns {b is { type: 'text', text: string }} */
      (b) => b && typeof b === 'object' && b.type === 'text' && typeof b.text === 'string',
    )
    .map((b) => b.text)
    .join('\n')
}

/**
 * 将工具调用参数压缩为紧凑单行文本。
 * @param {unknown} rawInput
 * @returns {string}
 */
function compactToolInput(rawInput) {
  if (rawInput === undefined || rawInput === null) return ''
  if (typeof rawInput === 'string') return rawInput.replace(/\s+/g, ' ').trim()
  try {
    return JSON.stringify(rawInput)
  } catch {
    return ''
  }
}

/**
 * 从工具调用事件载荷中构造紧凑文本。
 * @param {SessionEventData} data
 * @returns {string}
 */
function formatToolCall(data) {
  const name = typeof data.name === 'string' ? data.name : ''
  const compact = compactToolInput(data.input ?? data.arguments)
  return compact ? `[tool: ${name}] ${compact}` : `[tool: ${name}]`
}

/**
 * 从消息事件载荷中提取文本。
 * @param {SessionEventData} data
 * @returns {string}
 */
function extractMessageText(data) {
  if (data.content !== undefined && data.content !== null) return extractContent(data.content)
  if (data.message && typeof data.message === 'object') return extractContent(data.message.content)
  return ''
}

/**
 * 从会话事件里抽取纯文本。
 *
 * 支持 `user/message`、`assistant/message`（兼容 `data.content` 与 `data.message.content`，
 * 字符串或 `{ type: 'text', text }` 块数组）以及 `tool/call`（`[tool: <name>] <compact input>`）。
 * 其他事件类型返回空串。
 *
 * @param {SessionEvent | null | undefined} event 会话事件
 * @returns {string} 纯文本，可能为空
 */
export function extractText(event) {
  if (!event || typeof event !== 'object') return ''
  const data = event.data
  if (!data || typeof data !== 'object') return ''

  if (event.type === 'user/message' || event.type === 'assistant/message') {
    return extractMessageText(data)
  }
  if (event.type === 'tool/call') return formatToolCall(data)
  return ''
}

/**
 * 判断一条事件是否是用户主动发的消息。
 *
 * `source.kind === 'user'` 直接为真；当 `source === undefined` 时仅在文本非空时为真。
 * `source.kind` 为 `system` / `tool` / `subagent` / `plugin` 等注入消息一律为假。
 *
 * @param {SessionEvent | null | undefined} event 会话事件
 * @returns {boolean}
 */
export function isUserMessage(event) {
  if (event?.type !== 'user/message') return false
  const source = event?.data?.source
  if (source === undefined) return extractText(event).trim() !== ''
  return source?.kind === 'user'
}

/**
 * 将分叉切点归一化为非负整数。
 * @param {unknown} value
 * @returns {number}
 */
function normalizeCut(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0
  return Math.floor(value)
}

/**
 * 统计分叉切点（`inheritedEventCount`）之后的用户消息数。
 * @param {SessionEvent[]} events 会话事件列表
 * @param {number} [inheritedEventCount=0] 分叉切点序号
 * @returns {number}
 */
export function countUserMessagesAfterFork(events, inheritedEventCount = 0) {
  if (!Array.isArray(events)) return 0
  const cut = normalizeCut(inheritedEventCount)
  let count = 0
  for (const event of events) {
    if (typeof event?.seq === 'number' && event.seq >= cut && isUserMessage(event)) {
      count += 1
    }
  }
  return count
}

/**
 * 以 `inheritedEventCount` 作为唯一分叉切点，将事件切分为继承段与本分支自有段。
 * 优先按 `event.seq < cut` / `>= cut` 划分，缺失 `seq` 时回退到数组下标。
 *
 * @param {SessionEvent[]} events 会话事件列表
 * @param {number} [inheritedEventCount=0] 分叉切点
 * @returns {{ inherited: SessionEvent[], own: SessionEvent[] }}
 */
export function splitInheritedAndOwn(events, inheritedEventCount = 0) {
  if (!Array.isArray(events) || events.length === 0) return { inherited: [], own: [] }
  const cut = normalizeCut(inheritedEventCount)
  if (cut === 0) return { inherited: [], own: [...events] }

  /** @type {SessionEvent[]} */
  const inherited = []
  /** @type {SessionEvent[]} */
  const own = []
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i]
    const pos = typeof event?.seq === 'number' ? event.seq : i
    if (pos < cut) inherited.push(event)
    else own.push(event)
  }
  return { inherited, own }
}

/**
 * 将单条文本按上限裁剪。
 * @param {string} text
 * @param {number} limit
 * @returns {string}
 */
function clipText(text, limit) {
  if (limit <= 0) return ''
  if (text.length <= limit) return text
  return limit > 1 ? `${text.slice(0, limit - 1)}…` : text.slice(0, limit)
}

/**
 * 将事件列表转为带角色前缀的非空条目。
 * @param {SessionEvent[]} events
 * @param {number} maxEventChars
 * @returns {string[]}
 */
function collectEntries(events, maxEventChars) {
  /** @type {string[]} */
  const entries = []
  for (const event of events) {
    const text = extractText(event).trim()
    if (!text) continue
    const prefix = typeof event.type === 'string' ? ROLE_PREFIX[event.type] : undefined
    if (!prefix) continue
    entries.push(clipText(`${prefix} ${text}`, maxEventChars))
  }
  return entries
}

/**
 * 从前向后在预算内收集头部条目。
 * @param {string[]} entries
 * @param {number} budget
 * @returns {{ items: string[], count: number }}
 */
function takeHead(entries, budget) {
  /** @type {string[]} */
  const items = []
  let used = 0
  for (const entry of entries) {
    const cost = entry.length + (items.length > 0 ? SEPARATOR.length : 0)
    if (used + cost > budget) break
    items.push(entry)
    used += cost
  }
  if (items.length === 0 && budget > 0 && entries.length > 0) {
    items.push(clipText(entries[0], budget))
  }
  return { items, count: items.length }
}

/**
 * 从后向前在预算内收集尾部条目（不与头部重叠）。
 * @param {string[]} entries
 * @param {number} startIndex
 * @param {number} budget
 * @returns {{ items: string[], count: number }}
 */
function takeTail(entries, startIndex, budget) {
  /** @type {string[]} */
  const reversed = []
  let used = 0
  for (let i = entries.length - 1; i >= startIndex; i -= 1) {
    const entry = entries[i]
    const cost = entry.length + (reversed.length > 0 ? SEPARATOR.length : 0)
    if (used + cost > budget) break
    reversed.push(entry)
    used += cost
  }
  if (reversed.length === 0 && budget > 0 && entries.length > startIndex) {
    reversed.push(clipText(entries[entries.length - 1], budget))
  }
  reversed.reverse()
  return { items: reversed, count: reversed.length }
}

/**
 * 用省略标记拼接头尾摘录片段。
 * @param {string[]} headItems
 * @param {string[]} tailItems
 * @param {number} omitted
 * @returns {string}
 */
function joinFolded(headItems, tailItems, omitted) {
  if (omitted <= 0) return [...headItems, ...tailItems].join(SEPARATOR)
  /** @type {string[]} */
  const parts = []
  if (headItems.length > 0) parts.push(headItems.join(SEPARATOR))
  parts.push(`[… omitted ${omitted} earlier events …]`)
  if (tailItems.length > 0) parts.push(tailItems.join(SEPARATOR))
  return parts.join(SEPARATOR)
}

/**
 * 按预算头尾折叠事件列表为文本摘录。
 *
 * 总长不超过 `maxChars` 时完整保留；超预算时约 35% 预算保留开头、约 60% 预算保留末尾，
 * 中间插入省略计数标记，兼顾开篇目标与最新进展。
 *
 * @param {SessionEvent[]} events 会话事件列表
 * @param {number} [maxChars=60000] 总字符预算
 * @param {number} [maxEventChars=1500] 单条事件上限
 * @returns {string} 摘录文本
 */
export function foldEvents(events, maxChars = 60000, maxEventChars = 1500) {
  if (!Array.isArray(events) || maxChars <= 0) return ''
  const entries = collectEntries(events, maxEventChars)
  if (entries.length === 0) return ''

  const full = entries.join(SEPARATOR)
  if (full.length <= maxChars) return full
  if (entries.length === 1) return clipText(entries[0], maxChars)

  const reserve = Math.max(50, Math.floor(maxChars * 0.05))
  const usable = maxChars - reserve
  if (usable <= 0) return clipText(entries[entries.length - 1], maxChars)

  const headBudget = Math.floor((usable * 35) / 95)
  const head = takeHead(entries, headBudget)
  const tail = takeTail(entries, head.count, usable - headBudget)
  return joinFolded(head.items, tail.items, entries.length - head.count - tail.count)
}
