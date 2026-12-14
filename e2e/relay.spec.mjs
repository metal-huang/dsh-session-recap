/* global document */
async function openRowMenu(page, row) {
  await row.hover()
  await page.waitForTimeout(300)
  const rowButtons = row.locator('button')
  const btnCount = await rowButtons.count()
  for (let i = btnCount - 1; i >= 0; i -= 1) {
    const b = rowButtons.nth(i)
    if (await b.isVisible()) {
      const hasPopup = await b.getAttribute('aria-haspopup')
      const label = (await b.getAttribute('aria-label')) ?? ''
      if (hasPopup === 'menu' || /更多|菜单|more|menu/i.test(label)) {
        await b.click()
        await page.waitForTimeout(400)
        return
      }
    }
  }
  const fallback = row.locator('button[aria-haspopup="menu"], button').first()
  if ((await fallback.count()) > 0) {
    await fallback.click({ force: true })
    await page.waitForTimeout(400)
  }
}

// 真实 DSH 浏览器端到端验证：回顾按钮 + 浮层 Markdown 卡片 + 新鲜度置灰 + 侧栏菜单入口 + Fork 血缘嵌套与自动起名。
export default async function relayE2e({ page, h, expect }) {
  const consoleErrors = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })
  page.on('pageerror', (err) => consoleErrors.push(String(err)))

  await page.setViewportSize({ width: 1440, height: 900 })

  // 1. 发送一条真实用户消息，形成真实会话
  await h.typeDraft(page, '检查一下登录页按钮样式和重试逻辑')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(2500)

  // 2. 验证输入框右侧回顾按钮出现并点击弹出浮层卡片
  const recapBtn = page.locator('[data-dsh-relay-recap-btn]').first()
  await recapBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await recapBtn.click()

  const card = page.locator('[data-dsh-relay-card]')
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  // 等待模型返回并渲染 Markdown 内容（非 loading）
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-dsh-relay-card]')
      return el && el.textContent && el.textContent.includes('在做什么')
    },
    { timeout: 20_000 },
  )
  await page.waitForTimeout(300)
  await h.shot('recap-card')

  // 无新动态时「重新生成」应置灰
  const regenDisabled = await page
    .locator('[data-dsh-relay-card] button')
    .filter({ hasText: /重新生成|Regenerate/ })
    .first()
    .isDisabled()
  expect(regenDisabled === true, '刚生成完无新动态时「重新生成」按钮应置灰')

  // 3. 隐藏的 [role="menu"] 不得拦截 Esc，按 Esc 必须能关闭回顾卡片
  await page.evaluate(() => {
    const ghost = document.createElement('div')
    ghost.setAttribute('role', 'menu')
    ghost.setAttribute('data-dsh-relay-test-ghost-menu', 'true')
    ghost.style.display = 'none'
    document.body.appendChild(ghost)
  })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  expect((await card.count()) === 0, '存在隐藏 [role="menu"] 时按 Esc 仍应关闭回顾卡片')
  await page.evaluate(() => {
    document.querySelector('[data-dsh-relay-test-ghost-menu]')?.remove()
  })

  // 4. 在侧栏找到该会话行，打开「…」菜单，验证「回顾会话」入口并测试 Fork
  const sessionRow = page.locator('[data-row-key^="session:"]').first()
  await sessionRow.waitFor({ state: 'visible', timeout: 15_000 })
  await openRowMenu(page, sessionRow)

  const menuRecap = page.locator('[data-dsh-relay-menu-recap]').first()
  await menuRecap.waitFor({ state: 'visible', timeout: 10_000 })
  await h.shot('sidebar-menu')
  await menuRecap.click()
  await card.waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForTimeout(300)
  // 命中缓存立即展示旧卡片
  const cardText = await card.innerText()
  expect(cardText.includes('在做什么'), '从侧栏菜单打开应立即显示已保存回顾')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  expect((await card.count()) === 0, '从菜单打开的回顾卡片按 Esc 应关闭')

  // 5. 触发真实 DSH Fork（打开同一菜单点 Fork/分叉）并验证分叉嵌套、空父分支叉中叉与 2 条消息自动起名
  await openRowMenu(page, sessionRow)
  const forkItem = page
    .locator('[role="menuitem"]')
    .filter({ hasText: /分支|分叉|Fork/i })
    .first()
  await forkItem.waitFor({ state: 'visible', timeout: 10_000 })
  await forkItem.click()
  await page.waitForTimeout(1500)

  const rowsAfterFork = page.locator('[data-row-key^="session:"]')
  const rowCount = await rowsAfterFork.count()
  expect(rowCount >= 2, `Fork 后会话列表应至少有 2 条会话，实际 ${rowCount}`)

  // 验证侧栏父子嵌套与折叠/展开按钮
  const childRow = page.locator('[data-row-key^="session:"][data-dsh-relay-child="true"]').first()
  await childRow.waitFor({ state: 'visible', timeout: 15_000 })
  const toggleBtn = page.locator('[data-dsh-relay-toggle]').first()
  await toggleBtn.waitFor({ state: 'visible', timeout: 10_000 })
  expect((await toggleBtn.getAttribute('aria-expanded')) === 'true', '初始分叉节点应处于展开状态')

  await toggleBtn.click()
  await childRow.waitFor({ state: 'hidden', timeout: 5_000 })
  expect((await toggleBtn.getAttribute('aria-expanded')) === 'false', '点击折叠按钮后子分支应隐藏')

  await toggleBtn.click()
  await childRow.waitFor({ state: 'visible', timeout: 5_000 })
  expect((await toggleBtn.getAttribute('aria-expanded')) === 'true', '再次点击后子分支应重新展开')

  // 5b. 空父分支叉中叉：对尚无自有消息的 childRow 立即再次 Fork，验证孙分支深度=2 且挂在 childRow 下
  await openRowMenu(page, childRow)
  await forkItem.waitFor({ state: 'visible', timeout: 10_000 })
  await forkItem.click()
  await page.waitForFunction(
    () => {
      const children = [
        ...document.querySelectorAll('[data-row-key^="session:"][data-dsh-relay-child="true"]'),
      ]
      return children.some((el) => el.style.getPropertyValue('--dsh-relay-depth').trim() === '2')
    },
    { timeout: 15_000 },
  )
  expect(
    (await childRow.getAttribute('data-dsh-relay-parent')) === 'true',
    '空父分支再次分叉后，childRow 应成为孙分支的直接父节点',
  )

  // 点选子分支行并发送 2 条分支自身消息触发自动起名
  const initialForkTitle = (await childRow.innerText()).trim()
  await childRow.click()
  await page.waitForTimeout(500)
  await h.typeDraft(page, '这条分支专门重构支付网关的指数退避逻辑')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(2000)
  await h.typeDraft(page, '顺便把超时重试的单元测试补齐')
  await page.keyboard.press('Enter')
  // 等待自动起名触发并回写标题（不再带 (1) 后缀）
  await page.waitForFunction(
    (before) => {
      const child = document.querySelector(
        '[data-row-key^="session:"][data-dsh-relay-child="true"]',
      )
      const text = child?.textContent ?? ''
      return text.includes('在做什么') && !text.includes('(1)') && text.trim() !== before
    },
    initialForkTitle,
    { timeout: 15_000 },
  )
  await page.waitForTimeout(400)
  await h.shot('fork-after-two-msgs')

  // 点开 fork 会话的回顾卡片，验证包含分支关系与可点击跳转按钮
  await recapBtn.click()
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  await page.waitForTimeout(1500)
  await h.shot('fork-recap-card')

  // 点击父会话跳转按钮应关闭卡片并切回父会话
  const jumpBtn = card.locator('[data-dsh-relay-jump]').first()
  expect((await jumpBtn.count()) > 0, 'fork 回顾卡片应包含可点击的父会话跳转按钮')
  await jumpBtn.click()
  await page.waitForTimeout(400)
  expect((await card.count()) === 0, '点击父会话跳转后回顾卡片应自动关闭')

  const fatal = consoleErrors.filter((e) => !e.includes('favicon') && !e.includes('ResizeObserver'))
  expect(fatal.length === 0, `不应有前端控制台报错，实际: ${fatal.join(' | ')}`)
}
