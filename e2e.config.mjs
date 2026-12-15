export default {
  plugin: 'packages/dsh-session-recap',
  spec: 'e2e/recap.spec.mjs',
  out: '.tmp/e2e',
  channel: 'msedge',
  mock: {
    successText:
      '## 在做什么\n排查登录页按钮样式偏移与指数退避重试逻辑。\n\n## 最近进展\n- **按钮对齐**：定位 `LoginButton.tsx` 图标基线偏移并统一为 `inline-flex` 居中\n- **重试退避**：在 `authClient.ts` 加入 429/503 抖动指数退避（上限 3 次，基数 400ms）\n- **流式护栏**：`POST /api/session-recap/config` 补齐 `drainOptionalJson` 防连接重置\n- **单测验证**：`test/host.test.js` 与 `test/shared.test.js` 共 53 条全部通过\n\n## 未完成事项\n- 补充弱网超时取消与并发刷新竞态的集成用例\n- 确认暗色模式下按钮禁用态对比度是否达标',
  },
}
