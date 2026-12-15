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

// 真实 DSH 浏览器端到端验证（同时兼容 DSH 0.3+ 原生 SessionPanel 与 DSH 0.2.2/无 SessionPanel 独立同位右侧卡片）：
// 绝不在右上角顶栏塞状态胶囊，始终在右侧卡片原位折叠展示、可舒展可伸缩，并验证侧栏菜单与 Fork 树/自动起名。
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

  // 2. 验证右上角顶栏无状态胶囊，右侧卡片原位可见并默认折叠
  expect(
    (await page.locator('[data-dsh-recap-pill]').count()) === 0,
    '不得在右上角顶栏渲染状态胶囊',
  )

  const panel = page.locator('[data-dsh-recap-panel]').first()
  await panel.waitFor({ state: 'visible', timeout: 15_000 })
  const panelBox = await panel.boundingBox()
  expect(
    panelBox && panelBox.x > 720 && panelBox.y >= 72,
    `回顾卡片应位于正文右侧边栏卡片原位（y>=72），实际 ${JSON.stringify(panelBox)}`,
  )
  expect((await panel.locator('[data-dsh-recap-panel-expanded]').count()) === 0, '默认应处于折叠态')

  // 点击「生成会话回顾」就地生成并展开
  const genBtn = panel.locator('[data-dsh-recap-panel-gen]')
  await genBtn.waitFor({ state: 'visible', timeout: 10_000 })
  await genBtn.click()

  const expanded = panel.locator('[data-dsh-recap-panel-expanded]')
  await expanded.waitFor({ state: 'visible', timeout: 20_000 })
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-dsh-recap-panel-expanded]')
      return el && el.textContent && el.textContent.includes('在做什么')
    },
    { timeout: 20_000 },
  )
  await page.waitForTimeout(300)

  expect(
    (await expanded.locator('[data-dsh-recap-statusbar]').count()) === 1,
    '展开态底部应含状态栏',
  )
  expect((await expanded.locator('[data-dsh-recap-copy]').count()) === 1, '展开态应含一键复制按钮')
  expect(
    await expanded.locator('[data-dsh-recap-regen]').isDisabled(),
    '刚生成完无新动态时「重新生成」按钮应置灰',
  )

  // 关键非模态验证：卡片展开时，主输入框依然可以直接输入，不被遮罩拦截
  await h.typeDraft(page, '卡片展开时继续输入')
  await page.waitForTimeout(200)
  expect((await expanded.isVisible()) === true, '在主输入框打字时右侧回顾卡片应保持展开')
  await h.shot('recap-card')
  await h.typeDraft(page, '')

  // 3. 点击「^ 收起」回到右侧原位紧凑预览态，再用 Esc 忽略隐藏 menu 验证收起
  await expanded.locator('[data-dsh-recap-panel-toggle]').click()
  await page.waitForTimeout(250)
  expect(
    (await panel.locator('[data-dsh-recap-panel-expanded]').count()) === 0,
    '点击收起后应折叠回预览态',
  )
  const preview = panel.locator('[data-dsh-recap-panel-preview]')
  await preview.waitFor({ state: 'visible', timeout: 5_000 })
  const previewText = (await preview.innerText()).trim()
  expect(
    previewText.includes('排查登录页') || /已回顾|Recapped/.test(previewText),
    `折叠预览应显示首句摘要，实际: ${previewText}`,
  )

  // 4. 在侧栏找到该会话行，打开「…」菜单，验证「回顾会话」入口命中缓存秒开
  const sessionRow = page.locator('[data-row-key^="session:"]').first()
  await sessionRow.waitFor({ state: 'visible', timeout: 15_000 })
  await openRowMenu(page, sessionRow)

  const menuRecap = page.locator('[data-dsh-recap-menu-recap]').first()
  await menuRecap.waitFor({ state: 'visible', timeout: 10_000 })
  await h.shot('sidebar-menu')
  await menuRecap.click()
  await expanded.waitFor({ state: 'visible', timeout: 10_000 })
  await page.waitForTimeout(300)
  expect((await expanded.innerText()).includes('在做什么'), '从侧栏菜单打开应立即展开已保存回顾')

  // 隐藏的 [role="menu"] 不得拦截 Esc，按 Esc 应把展开态收起回原位折叠卡片
  await page.evaluate(() => {
    const ghost = document.createElement('div')
    ghost.setAttribute('role', 'menu')
    ghost.setAttribute('data-dsh-recap-test-ghost-menu', 'true')
    ghost.style.display = 'none'
    document.body.appendChild(ghost)
  })
  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  expect(
    (await panel.locator('[data-dsh-recap-panel-expanded]').count()) === 0,
    '按 Esc 应折叠回右侧紧凑卡片',
  )
  await page.evaluate(() => {
    document.querySelector('[data-dsh-recap-test-ghost-menu]')?.remove()
  })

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

  // 切换到 fork 分支后，右侧卡片即刻显示可点击的父会话血缘跳转与 ⑂ 角标
  await page.waitForFunction(
    () => (document.querySelector('[data-dsh-recap-panel-count]')?.textContent ?? '').includes('⑂'),
    { timeout: 10_000 },
  )
  await h.shot('fork-after-two-msgs')

  // 点击生成并展开 fork 会话回顾，验证父会话跳转同步
  const forkGen = panel.locator('[data-dsh-recap-panel-gen]')
  if ((await forkGen.count()) > 0) await forkGen.click()
  else await panel.locator('[data-dsh-recap-panel-toggle]').click()

  await expanded.waitFor({ state: 'visible', timeout: 15_000 })
  await page.waitForTimeout(1000)
  const forkSessionId = await panel.getAttribute('data-dsh-recap-session')
  await h.shot('fork-recap-card')

  const jumpBtn = expanded.locator('[data-dsh-recap-jump]').first()
  expect((await jumpBtn.count()) > 0, 'fork 回顾卡片应包含可点击的父会话跳转按钮')
  await jumpBtn.click()
  await page.waitForTimeout(500)
  const afterJumpSessionId = await panel.getAttribute('data-dsh-recap-session')
  expect(
    afterJumpSessionId && afterJumpSessionId !== forkSessionId,
    '点击父会话跳转后，右侧回顾卡片应自动同步至父会话内容',
  )

  const fatal = consoleErrors.filter((e) => !e.includes('favicon') && !e.includes('ResizeObserver'))
  expect(fatal.length === 0, `不应有前端控制台报错，实际: ${fatal.join(' | ')}`)
}
