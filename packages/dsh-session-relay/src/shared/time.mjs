/**
 * 格式化相对时间。
 * @param {number} timestamp 时间戳（ms）
 * @param {number} now 当前时间戳（ms）
 * @returns {string} 如「3 天前」「2 小时前」「刚刚」
 */
export function relativeTime(timestamp, now = Date.now()) {
  const diff = now - timestamp
  if (diff < 0) return '刚刚'

  const seconds = Math.floor(diff / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)

  if (days > 0) return `${days} 天前`
  if (hours > 0) return `${hours} 小时前`
  if (minutes > 0) return `${minutes} 分钟前`
  return '刚刚'
}
