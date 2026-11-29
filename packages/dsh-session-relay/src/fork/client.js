/**
 * Client 侧：分叉标记。
 *
 * 在侧栏会话列表里，fork 分支行显示一个小分叉符号（⑂），
 * 鼠标悬停时显示「分叉自：父会话名 · 同族共 N 个」。
 *
 * 用 DOM 锚定方式：按 data-row-key 找行，在标题前插标记。
 * 与 dsh-autofork 的做法一致（官方没有常驻徽标插槽）。
 */

const MARK_ATTR = 'data-relay-fork-mark'
const ROW_KEY_ATTR = 'data-row-key'

/** 分叉符号 */
const FORK_SYMBOL = '⑂'

/** 主题色 */
const ACCENT_COLOR = 'var(--dsw-alias-accent, #89b4fa)'

/**
 * 同步所有行的分叉标记。
 * @param {Record<string, { parentTitle?: string, siblingCount?: number }>} marks
 */
function syncRowMarks(marks) {
  if (typeof document === 'undefined') return
  let rows
  try {
    rows = document.querySelectorAll(`[${ROW_KEY_ATTR}]`)
  } catch {
    return
  }
  for (const row of rows) {
    try {
      syncRowMark(row, marks)
    } catch {
      // 单行失败不影响其他行
    }
  }
}

/**
 * 同步一行的分叉标记。
 * @param {Element} row 行元素
 * @param {Record<string, { parentTitle?: string, siblingCount?: number }>} marks
 */
function syncRowMark(row, marks) {
  if (!row) return
  const key = String(row.getAttribute(ROW_KEY_ATTR) ?? '')
  const sessionId = key.startsWith('session:') ? key.slice('session:'.length) : ''
  const existing = row.querySelector(`[${MARK_ATTR}]`)
  const info = marks[sessionId]

  if (!info) {
    if (existing) existing.remove()
    return
  }
  if (existing) {
    existing.title = buildTooltip(info)
    return
  }
  insertBadge(row, sessionId, info)
}

/** 在行里插入分叉徽标。 */
function insertBadge(row, sessionId, info) {
  const kids = row.children
  if (!kids || kids.length < 2) return
  const title = kids[1]
  if (!title) return

  const titleText = String(title.textContent ?? '')
  if (titleText.startsWith(FORK_SYMBOL)) return

  const badge = document.createElement('span')
  badge.setAttribute(MARK_ATTR, sessionId)
  badge.setAttribute('aria-hidden', 'true')
  badge.textContent = FORK_SYMBOL
  badge.title = buildTooltip(info)
  Object.assign(badge.style, {
    flex: 'none',
    marginRight: '4px',
    fontSize: '12px',
    color: ACCENT_COLOR,
    cursor: 'help',
    userSelect: 'none',
  })
  row.insertBefore(badge, title)
}

/**
 * 构建 tooltip 文本。
 * @param {{ parentTitle?: string, siblingCount?: number }} info
 * @returns {string}
 */
function buildTooltip(info) {
  const parts = []
  if (info.parentTitle) parts.push(`分叉自：${info.parentTitle}`)
  if (typeof info.siblingCount === 'number' && info.siblingCount > 0) {
    parts.push(`同族共 ${info.siblingCount + 1} 个`)
  }
  return parts.join(' · ') || 'fork 分支'
}

/**
 * 从 Host 获取分叉树数据，构建 marks 映射。
 * @returns {Promise<Record<string, { parentTitle?: string, siblingCount?: number }>>}
 */
async function fetchForkMarks() {
  const transport = globalThis.__DSH_TRANSPORT__
  if (!transport?.fetch) return {}
  try {
    const resp = await transport.fetch('/api/session-relay/fork-tree', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    const data = await resp.json()
    if (!data.ok || !Array.isArray(data.tree)) return {}

    const marks = {}
    function walk(nodes, parentTitle) {
      for (const node of nodes) {
        if (parentTitle) {
          marks[node.id] = {
            parentTitle,
            siblingCount: countSiblings(nodes, node.id),
          }
        }
        walk(node.children, node.title || parentTitle)
      }
    }
    walk(data.tree)
    return marks
  } catch {
    return {}
  }
}

function countSiblings(nodes, selfId) {
  return nodes.filter((n) => n.id !== selfId).length
}

/**
 * 注册分叉标记。
 * 用定时轮询同步（与 dsh-autofork 的做法一致）。
 * @param ctx Client context
 */
export function applyForkClient(ctx) {
  // 首次加载
  void fetchForkMarks().then((marks) => syncRowMarks(marks))

  // 定时同步（会话列表会变化）
  const timer = setInterval(() => {
    void fetchForkMarks().then((marks) => syncRowMarks(marks))
  }, 5000)

  ctx.effect(() => () => clearInterval(timer), 'fork-marks: cleanup')
}
