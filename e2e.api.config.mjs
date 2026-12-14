export default {
  lane: 'http',
  plugin: 'packages/dsh-session-recap',
  spec: 'e2e/api.spec.mjs',
  out: '.tmp/e2e-api',
  mock: {
    successText:
      '## 在做什么\n验证会话回顾接口。\n\n## 最近进展\n- 完成了首轮对话\n\n## 未完成事项\n- 补充更多边界测试',
  },
}
