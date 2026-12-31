// @ts-check
/**
 * Host half of the session-recap plugin.
 *
 * 三个职责：
 * - shared/host_utils：持久化存储与模型调用适配
 * - fork/rename：分支血缘记录与分支自动起名
 * - recap/host：回顾卡片生成、新鲜度计算与分叉树查询路由
 */

import { openRecapStore } from './src/shared/host_utils.mjs'
import { registerForkTracking } from './src/fork/rename.mjs'
import { registerRecapRoutes } from './src/recap/host.mjs'

export const name = 'dsh-session-recap'
export const inject = ['connection']

const DEFAULTS = {
  features: {
    fork: true,
    recap: true,
  },
  autoRename: true,
  autoRenameUserMessages: 2,
  autoRenameMaxChars: 16,
  autoRecap: true,
  autoRecapIdleMinutes: 3,
  maxTranscriptChars: 60000,
  maxEventChars: 1500,
  maxSiblings: 5,
  maxOutputTokens: 4096,
  language: 'auto',
  /** @type {{ provider: string, model: string, reasoningEffort?: string } | null} */
  model: null,
}

/**
 * 合并用户配置与默认值（保留嵌套 features 开关）。
 * @param {Record<string, any> | null | undefined} config 插件配置
 * @returns {typeof DEFAULTS}
 */
function resolveConfig(config) {
  const raw = config && typeof config === 'object' ? config : {}
  const rawFeatures = raw.features && typeof raw.features === 'object' ? raw.features : {}
  return {
    ...DEFAULTS,
    ...raw,
    features: {
      ...DEFAULTS.features,
      ...rawFeatures,
    },
  }
}

/**
 * Mount the Host half.
 * @param {any} ctx - Host context.
 * @param {Record<string, any> | null | undefined} [config] - Plugin config from cordis.patch.yml.
 */
export function apply(ctx, config) {
  const cfg = resolveConfig(config)
  const store = cfg.features.fork || cfg.features.recap ? openRecapStore(ctx) : undefined
  if (store && typeof ctx.effect === 'function') {
    ctx.effect(() => () => store.close(), 'session-recap: store')
  }

  if (cfg.features.fork) registerForkTracking(ctx, cfg, store)
  registerRecapRoutes(ctx, cfg, store)
}
