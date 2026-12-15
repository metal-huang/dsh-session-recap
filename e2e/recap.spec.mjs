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

// 真实 DSH 浏览器端到端验证：正文右上角常驻状态栏 + 非模态悬浮回顾卡片（不阻塞主对话输入）+ 侧栏菜单入口 + Fork 嵌套与自动起名。
export default async function recapE2e({ page, h, expect }) {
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

  // 2. 验证正文右上角常驻状态栏默认收起可见，点击展开右上角非模态悬浮卡片
  const pill = page.locator('[data-dsh-recap-pill]').first()
  await pill.waitFor({ state: 'visible', timeout: 15_000 })
  expect((await pill.getAttribute('aria-expanded')) === 'false', '默认状态栏应处于收起态')
  const pillBox = await pill.boundingBox()
  expect(pillBox && pillBox.x > 720 && pillBox.y < 100, '常驻状态栏应位于正文右上方顶栏区域')

  await pill.click()

  const card = page.locator('[data-dsh-recap-card]')
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  expect(
    (await pill.getAttribute('aria-expanded')) === 'true',
    '展开后状态栏应标记 aria-expanded=true',
  )
  expect((await page.locator('.dsh-recap-backdrop').count()) === 0, '非模态卡片不得存在全屏遮罩层')
  expect((await card.getAttribute('aria-modal')) !== 'true', '非模态卡片不得声明 aria-modal=true')

  // 等待模型返回并渲染 Markdown 内容（非 loading）
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-dsh-recap-card]')
      return el && el.textContent && el.textContent.includes('在做什么')
    },
    { timeout: 20_000 },
  )
  await page.waitForTimeout(300)

  const cardBox = await card.boundingBox()
  expect(
    cardBox && pillBox && cardBox.x > 720 && cardBox.y >= pillBox.y + pillBox.height,
    '非模态回顾卡片应贴靠在右上角状态栏正下方',
  )
  expect((await card.locator('[data-dsh-recap-statusbar]').count()) === 1, '卡片底部应含常驻状态栏')

  // 关键非模态验证：卡片保持展开时，主输入框依然可以直接输入，不被遮罩拦截
  await h.typeDraft(page, '卡片展开时继续输入')
  await page.waitForTimeout(200)
  expect((await card.isVisible()) === true, '在主输入框打字时非模态回顾卡片应保持展开')
  await h.shot('recap-card')
  await h.typeDraft(page, '')

  // 生成完成后常驻状态栏应展示高密度摘要句与新鲜度徽章，且卡片头含轮次/模型元信息与复制按钮
  const pillText = (await pill.innerText()).trim()
  expect(
    pillText.includes('排查登录页') || /已回顾|Recapped/.test(pillText),
    `生成后右上角状态栏应展示首句摘要，实际: ${pillText}`,
  )
  expect(
    (await card.locator('[data-dsh-recap-telemetry]').count()) === 1,
    '卡片顶栏应展示轮次与模型元信息',
  )
  expect((await card.locator('[data-dsh-recap-copy]').count()) === 1, '卡片顶栏应提供一键复制按钮')
  const regenDisabled = await card.locator('[data-dsh-recap-regen]').isDisabled()
  expect(regenDisabled === true, '刚生成完无新动态时「重新生成」按钮应置灰')

  // 3. 隐藏的 [role="menu"] 不得拦截 Esc，按 Esc 应将卡片收起回状态栏
  await page.evaluate(() => {
    const ghost = document.createElement('div')
    ghost.setAttribute('role', 'menu')
    ghost.setAttribute('data-dsh-recap-test-ghost-menu', 'true')
    ghost.style.display = 'none'
    document.body.appendChild(ghost)
  })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  expect((await card.count()) === 0, '存在隐藏 [role="menu"] 时按 Esc 仍应收起回顾卡片')
  expect((await pill.getAttribute('aria-expanded')) === 'false', '收起后状态栏应恢复收起态')
  await page.evaluate(() => {
    document.querySelector('[data-dsh-recap-test-ghost-menu]')?.remove()
  })

  // 4. 在侧栏找到该会话行，打开「…」菜单，验证「回顾会话」入口命中缓存秒开
  const sessionRow = page.locator('[data-row-key^="session:"]').first()
  await sessionRow.waitFor({ state: 'visible', timeout: 15_000 })
  await openRowMenu(page, sessionRow)

  const menuRecap = page.locator('[data-dsh-recap-menu-recap]').first()
  await menuRecap.waitFor({ state: 'visible', timeout: 10_000 })
  await h.shot('sidebar-menu')
  await menuRecap.click()
  await card.waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForTimeout(300)
  const cardText = await card.innerText()
  expect(cardText.includes('在做什么'), '从侧栏菜单打开应立即显示已保存回顾')
  await pill.click()
  await page.waitForTimeout(300)
  expect((await card.count()) === 0, '再次点击右上角状态栏应可收起卡片')

  // 5. 触发真实 DSH Fork 并验证侧栏父子嵌套、折叠/展开、空父分支叉中叉与 2 条消息自动起名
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

  const childRow = page.locator('[data-row-key^="session:"][data-dsh-recap-child="true"]').first()
  await childRow.waitFor({ state: 'visible', timeout: 15_000 })
  const toggleBtn = page.locator('[data-dsh-recap-toggle]').first()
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
        ...document.querySelectorAll('[data-row-key^="session:"][data-dsh-recap-child="true"]'),
      ]
      return children.some((el) => el.style.getPropertyValue('--dsh-recap-depth').trim() === '2')
    },
    { timeout: 15_000 },
  )
  expect(
    (await childRow.getAttribute('data-dsh-recap-parent')) === 'true',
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
  await page.waitForFunction(
    (before) => {
      const child = document.querySelector(
        '[data-row-key^="session:"][data-dsh-recap-child="true"]',
      )
      const text = child?.textContent ?? ''
      return text.includes('在做什么') && !text.includes('(1)') && text.trim() !== before
    },
    initialForkTitle,
    { timeout: 15_000 },
  )
  await page.waitForTimeout(400)
  // 切换到 fork 分支后，右上角常驻状态栏应立即显示 ⑂ 分叉标记
  await page.waitForFunction(
    () => (document.querySelector('[data-dsh-recap-pill]')?.textContent ?? '').includes('⑂'),
    { timeout: 10_000 },
  )
  await h.shot('fork-after-two-msgs')

  // 点开 fork 会话右上角状态栏，验证分支关系与非模态跳转同步
  await pill.click()
  await card.waitFor({ state: 'visible', timeout: 15_000 })
  await page.waitForTimeout(1500)
  const forkSessionId = await card.getAttribute('data-dsh-recap-session')
  await h.shot('fork-recap-card')

  const jumpBtn = card.locator('[data-dsh-recap-jump]').first()
  expect((await jumpBtn.count()) > 0, 'fork 回顾卡片应包含可点击的父会话跳转按钮')
  await jumpBtn.click()
  await page.waitForTimeout(500)
  const afterJumpSessionId = await card.getAttribute('data-dsh-recap-session')
  expect(
    afterJumpSessionId && afterJumpSessionId !== forkSessionId,
    '点击父会话跳转后，非模态回顾卡片应自动同步至父会话内容',
  )

  await pill.click()
  await page.waitForTimeout(300)
  expect((await card.count()) === 0, '点击状态栏应能收起卡片')

  const fatal = consoleErrors.filter((e) => !e.includes('favicon') && !e.includes('ResizeObserver'))
  expect(fatal.length === 0, `不应有前端控制台报错，实际: ${fatal.join(' | ')}`)
}
