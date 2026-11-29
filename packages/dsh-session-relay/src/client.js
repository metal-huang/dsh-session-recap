/**
 * Client half of the session-relay plugin.
 *
 * ESM source: `client.js` next to this package's manifest is the bundled
 * artifact that `dsh.client` points at. Three modules live beside this entry —
 * `shared/`, `fork/` and `recap/` — and `gate/import_rules.mjs` forbids the two
 * feature modules from importing each other.
 */

export const inject = ['slots']

/**
 * Mount the Client half.
 * @param ctx - Client context.
 */
export function apply(ctx) {
  // 分叉标记（纯 DOM 操作，不依赖 slots）
  import('./fork/client.js')
    .then(({ applyForkClient }) => {
      applyForkClient(ctx)
    })
    .catch(() => {
      // fork 模块加载失败不影响其他功能
    })

  // 回顾按钮 + 卡片（依赖 slots）
  ctx.slots.inject('conversation.input.right', () => {
    import('./recap/client.jsx')
      .then(({ applyRecapClient }) => {
        applyRecapClient(ctx)
      })
      .catch(() => {
        // recap 模块加载失败不影响其他功能
      })
  })
}
