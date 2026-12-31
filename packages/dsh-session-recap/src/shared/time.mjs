// @ts-check
/**
 * 格式化相对时间（浏览器安全：零 `node:*` 导入，零本地依赖）。
 */

const UNITS = [
  { ms: 86_400_000, zh: ' 天前', en: 'd ago' },
  { ms: 3_600_000, zh: ' 小时前', en: 'h ago' },
  { ms: 60_000, zh: ' 分钟前', en: 'm ago' },
]

const JUST_NOW = { zh: '刚刚', en: 'just now' }

/**
 * 归一化语言代码为 `'zh'` 或 `'en'`。
 * @param {unknown} locale
 * @returns {'zh' | 'en'}
 */
function normalizeLang(locale) {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('en') ? 'en' : 'zh'
}

/**
 * 格式化相对时间。
 * @param {number} timestamp 时间戳（ms）
 * @param {number} [now=Date.now()] 当前时间戳（ms）
 * @param {'zh' | 'en' | string} [locale='zh'] 语言代码
 * @returns {string} 如「3 天前」「2 小时前」「刚刚」或「3d ago」「2h ago」「just now」
 */
export function relativeTime(timestamp, now = Date.now(), locale = 'zh') {
  const lang = normalizeLang(locale)
  const diff = now - timestamp
  if (!Number.isFinite(diff) || diff < 0) return JUST_NOW[lang]

  for (const unit of UNITS) {
    const count = Math.floor(diff / unit.ms)
    if (count > 0) return `${count}${unit[lang]}`
  }
  return JUST_NOW[lang]
}
