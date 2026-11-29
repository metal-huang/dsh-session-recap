/**
 * Host half of the session-relay plugin.
 *
 * 三个功能模块：
 * - fork/lineage-host：血缘读取（只读）
 * - fork/rename：分支自动起名
 * - recap/host：回顾卡片生成与持久化
 */

import { registerAutoRename } from './src/fork/rename.mjs'
import { registerRecapRoutes } from './src/recap/host.mjs'

export const name = '@local/dsh-session-relay'

const DEFAULTS = {
  autoRename: true,
  autoRenameUserMessages: 2,
  maxTranscriptChars: 60000,
  maxEventChars: 1500,
  maxSiblings: 5,
  maxOutputTokens: 4096,
  language: 'auto',
  model: null,
}

function resolveConfig(config) {
  return { ...DEFAULTS, ...config }
}

/**
 * Mount the Host half.
 * @param ctx - Host context.
 * @param config - Plugin config from cordis.patch.yml.
 */
export function apply(ctx, config) {
  const cfg = resolveConfig(config)
  if (cfg.autoRename) registerAutoRename(ctx, cfg)
  registerRecapRoutes(ctx, cfg)
}
