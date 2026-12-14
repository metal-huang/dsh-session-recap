export default {
  plugin: 'packages/dsh-session-recap',
  spec: 'e2e/recap.spec.mjs',
  out: '.tmp/e2e',
  channel: 'msedge',
  mock: {
    successText:
      '## 在做什么\n验证会话回顾卡片与分支可见性。\n\n## 最近进展\n- 首轮对话已完成\n- 回顾卡片支持 Markdown 与新鲜度标注\n\n## 未完成事项\n- 验证分支嵌套与自动起名',
  },
}
