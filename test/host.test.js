/**
 * Host-side unit tests for dsh-session-recap:
 * - Recap generation (ordinary & fork), persistence, freshness & failure preservation
 * - 64 KiB streaming body limit, 429 busy concurrency lock, fork-tree lookup
 * - Fork lineage capture & auto-rename (threshold, sanitization, ledger order, fallback, subagent)
 * - Feature flags & effect disposal
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../packages/dsh-session-recap/index.js'
import {
  checkAndRename,
  isInheritedForkTitle,
} from '../packages/dsh-session-recap/src/fork/rename.mjs'
import { openRecapStore } from '../packages/dsh-session-recap/src/shared/host_utils.mjs'

/** Create a user message event. */
function userMsg(seq, text, kind = 'user') {
  return {
    seq,
    type: 'user/message',
    data: { source: { kind }, content: [{ type: 'text', text }] },
  }
}

/** Create an assistant reply event. */
function assistantMsg(seq, text) {
  return {
    seq,
    type: 'assistant/message',
    data: { content: [{ type: 'text', text }] },
  }
}

/** Create a session fixture object. */
function makeSession(id, opts = {}) {
  const events = opts.events ?? []
  const inheritedEventCount = opts.inheritedEventCount ?? 0
  const header = {
    id,
    title: opts.title ?? '',
    parentSession: opts.parentSession,
    origin: opts.origin,
    isSeeded: opts.isSeeded,
    createdAt: opts.createdAt ?? 1000,
    inheritedEventCount,
  }
  return {
    id,
    header,
    inheritedEventCount,
    events,
    ownEvents: () => events.slice(inheritedEventCount),
    requestHeader: () => ({ config: opts.route }),
  }
}

/** Create a DSH JSON KvUnit mock backed by an in-memory tables object. */
function createKvUnit(diskTables) {
  return {
    loadAll: async () => {
      const tables = {}
      for (const [tableName, records] of Object.entries(diskTables)) {
        tables[tableName] = { ...records }
      }
      return { tables }
    },
    putRecord: async (table, key, value) => {
      if (!diskTables[table]) diskTables[table] = {}
      diskTables[table][key] = value
    },
    deleteRecord: async (table, key) => {
      if (diskTables[table]) delete diskTables[table][key]
    },
    close: async () => {},
  }
}

/** Build a mock `ctx.storage` service matching `storage.get('json').kv.open(...)`. */
function createMockStorage(sharedDomains = new Map()) {
  return {
    sharedDomains,
    storage: {
      get: (backend) => {
        if (backend !== 'json') return undefined
        return {
          kv: {
            open: async (spec) => {
              const key = spec?.name ?? 'default'
              if (!sharedDomains.has(key)) sharedDomains.set(key, {})
              return createKvUnit(sharedDomains.get(key))
            },
          },
        }
      },
    },
  }
}

/** Build a mock LLM service whose response/behavior is configurable per call. */
function createMockLlm(handler) {
  const calls = []
  const stream = async function* (options) {
    calls.push(options)
    const result = await handler(options, calls.length)
    if (typeof result === 'string') {
      yield { type: 'text-delta', text: result }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (result?.error) {
      yield { type: 'finish', reason: { kind: 'error', failure: { message: result.error } } }
    }
  }
  return { calls, service: { stream } }
}

/** Seed session & title maps from mock ctx options. */
function seedFixtures(opts) {
  const sessionMap = new Map()
  const titleMap = new Map()
  const defaultKind = opts.titleKind ?? 'provider'
  for (const s of opts.sessions ?? []) {
    sessionMap.set(s.id, s)
    if (s.header.title) titleMap.set(s.id, { title: s.header.title, source: { kind: defaultKind } })
  }
  for (const [id, entry] of Object.entries(opts.titles ?? {})) {
    titleMap.set(id, entry)
  }
  return { sessionMap, titleMap }
}

/** Build a mock `sessionQuery` service backed by fixture maps. */
function createSessionQueryMock(sessionMap, titleMap) {
  const listRecords = () => [...sessionMap.values()].map((s) => ({ id: s.id, header: s.header }))
  return {
    readSession: async (id) => {
      const s = sessionMap.get(id)
      if (!s) return undefined
      return { session: s.header, inheritedEventCount: s.inheritedEventCount, events: s.events }
    },
    readTitle: async (id) => titleMap.get(id),
    listSessions: async () => listRecords(),
    filterSessions: async (filters = []) => {
      const parentFilter = filters.find((f) => f.kind === 'parent')
      const all = listRecords()
      return parentFilter
        ? all.filter((r) => parentFilter.values.includes(r.header.parentSession))
        : all
    },
  }
}

/** Build a mock event bus supporting `on` + `emit`. */
function createEventBus() {
  const listeners = new Map()
  return {
    listeners,
    on: (event, listener) => {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const cur = listeners.get(event) ?? []
        listeners.set(
          event,
          cur.filter((item) => item !== listener),
        )
      }
    },
    emit: (event, ...args) => {
      for (const fn of listeners.get(event) ?? []) fn(...args)
    },
  }
}

/** Build a comprehensive mock Host ctx for unit testing. */
function createMockCtx(opts = {}) {
  const routes = new Map()
  const disposers = []
  const renameCalls = []
  const { sessionMap, titleMap } = seedFixtures(opts)
  const { storage, sharedDomains } = createMockStorage(opts.sharedDomains)
  const llmPack = opts.llm === null ? null : createMockLlm(opts.llm ?? (() => '默认模型输出'))
  const bus = createEventBus()

  const sessionTitle = {
    get: (session) => titleMap.get(session?.id),
    rename: async (session, newTitle) => {
      opts.onBeforeRename?.(session.id, newTitle)
      renameCalls.push({ sessionId: session.id, title: newTitle })
      session.header.title = newTitle
      titleMap.set(session.id, { title: newTitle, source: { kind: 'user' } })
    },
  }

  const defaultModel =
    opts.defaultModel === null
      ? undefined
      : {
          currentSelection: () =>
            opts.defaultModel ?? { provider: 'deepseek', model: 'deepseek-chat' },
        }

  const ctx = {
    routes,
    listeners: bus.listeners,
    disposers,
    sessionMap,
    titleMap,
    renameCalls,
    sharedDomains,
    llmCalls: llmPack?.calls ?? [],
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
    },
    effect: (fn) => {
      const cleanup = fn()
      if (typeof cleanup === 'function') disposers.push(cleanup)
    },
    on: bus.on,
    emit: bus.emit,
    sessions: {
      get: (id) => sessionMap.get(id),
      list: () => [...sessionMap.values()],
    },
    sessionQuery: createSessionQueryMock(sessionMap, titleMap),
    sessionTitle,
    storage,
    llm: llmPack?.service,
    agentDefaultModel: defaultModel,
    get(serviceName) {
      return ctx[serviceName]
    },
    disposeAll() {
      for (const fn of disposers) fn()
    },
  }
  return ctx
}

/** Invoke a registered route with a JSON body Request and return { status, data }. */
async function postJson(ctx, path, payload, signal) {
  const route = ctx.routes.get(path)
  assert.ok(route, `route ${path} should be registered`)
  const bodyText = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const request = new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: bodyText,
    signal,
  })
  const response = await route.fetch(request)
  return { status: response.status, data: await response.json() }
}

/** Flush queued microtasks so async event listeners finish cleanly. */
async function flushAsync(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

test('generates ordinary session recap without mutating session log and tracks freshness', async () => {
  const session = makeSession('s-1', {
    title: '插件重构',
    events: [userMsg(0, '帮我梳理回顾卡片的持久化'), assistantMsg(1, '建议使用持久存储域')],
  })
  const ctx = createMockCtx({
    sessions: [session],
    llm: () =>
      '## 在做什么\n重构回顾卡片持久化\n## 最近进展\n- 明确存储方案\n## 未完成事项\n- 补测试',
  })

  apply(ctx, {})
  const first = await postJson(ctx, '/api/session-recap/recap', { sessionId: 's-1' })
  assert.equal(first.status, 200)
  assert.equal(first.data.ok, true)
  assert.equal(first.data.cached, false)
  assert.equal(first.data.newEventCount, 0)
  assert.equal(first.data.stale, false)
  assert.equal(first.data.meta.isFork, false)
  assert.equal(first.data.meta.eventCount, 2)
  assert.equal(first.data.meta.coveredSeq, 1)
  assert.equal(first.data.meta.model, 'deepseek/deepseek-chat')
  assert.equal(session.events.length, 2, 'recap must never append events to the session')

  const cached = await postJson(ctx, '/api/session-recap/recap', { sessionId: 's-1' })
  assert.equal(cached.data.cached, true)
  assert.equal(cached.data.stale, false)
  assert.equal(ctx.llmCalls.length, 1, 'cached recap should not call LLM again')

  session.events.push(userMsg(2, '再加一条并发锁'), assistantMsg(3, '好的，加上每会话并发锁'))
  const getResp = await postJson(ctx, '/api/session-recap/recap/get', { sessionId: 's-1' })
  assert.equal(getResp.data.exists, true)
  assert.equal(getResp.data.newEventCount, 2)
  assert.equal(getResp.data.stale, true)

  const refreshed = await postJson(ctx, '/api/session-recap/recap', {
    sessionId: 's-1',
    refresh: true,
  })
  assert.equal(refreshed.data.cached, false)
  assert.equal(refreshed.data.meta.eventCount, 4)
  assert.equal(refreshed.data.newEventCount, 0)
  assert.equal(refreshed.data.stale, false)
  assert.equal(ctx.llmCalls.length, 2)
})

test('generates fork-aware recap with parent, siblings, and English prompt support', async () => {
  const parent = makeSession('p-1', {
    title: 'Session Recap Main',
    events: [
      userMsg(0, 'Plan the architecture'),
      assistantMsg(1, 'Split into shared, fork, recap'),
    ],
  })
  const forkA = makeSession('f-a', {
    title: 'Recap Route Work',
    parentSession: 'p-1',
    inheritedEventCount: 2,
    events: [
      userMsg(0, 'Plan the architecture'),
      assistantMsg(1, 'Split into shared, fork, recap'),
      userMsg(2, 'Implement recap HTTP routes'),
      assistantMsg(3, 'Added streaming routes and lock'),
    ],
  })
  const forkB = makeSession('f-b', {
    title: 'Sidebar Fork Tree',
    parentSession: 'p-1',
    inheritedEventCount: 2,
    events: [userMsg(0, 'Plan the architecture'), userMsg(2, 'Render nested sidebar rows')],
  })

  const ctx = createMockCtx({
    sessions: [parent, forkA, forkB],
    llm: () =>
      "## What it's doing\nRecap routes\n## Branch context\nForked from Session Recap Main",
  })

  apply(ctx, {})
  const res = await postJson(ctx, '/api/session-recap/recap', {
    sessionId: 'f-a',
    language: 'en',
  })
  assert.equal(res.status, 200)
  assert.equal(res.data.ok, true)
  assert.equal(res.data.meta.isFork, true)
  assert.equal(res.data.meta.inheritedEventCount, 2)
  assert.deepEqual(res.data.meta.parent, { id: 'p-1', title: 'Session Recap Main' })
  assert.deepEqual(res.data.meta.siblings, [{ id: 'f-b', title: 'Sidebar Fork Tree' }])

  const promptText =
    ctx.llmCalls[0].messages?.[0]?.content?.[0]?.text ?? ctx.llmCalls[0].prompt ?? ''
  assert.match(promptText, /## Branch context/)
  assert.match(promptText, /Session Recap Main/)
  assert.match(promptText, /Sidebar Fork Tree/)
})

test('preserves saved recap when regeneration fails', async () => {
  let shouldFail = false
  const session = makeSession('s-fail', {
    title: '容错测试',
    events: [userMsg(0, '先生成一次正常回顾'), assistantMsg(1, '已完成第一版')],
  })
  const ctx = createMockCtx({
    sessions: [session],
    llm: () => {
      if (shouldFail) throw new Error('upstream rate limited')
      return '## 在做什么\n第一版有效卡片'
    },
  })

  apply(ctx, {})
  const first = await postJson(ctx, '/api/session-recap/recap', { sessionId: 's-fail' })
  assert.equal(first.data.ok, true)

  session.events.push(userMsg(2, '新增动态后刷新失败'))
  shouldFail = true

  const failed = await postJson(ctx, '/api/session-recap/recap', {
    sessionId: 's-fail',
    refresh: true,
  })
  assert.equal(failed.status, 200)
  assert.equal(failed.data.ok, false)
  assert.match(failed.data.error, /rate limited/)
  assert.equal(failed.data.saved.markdown, '## 在做什么\n第一版有效卡片')
  assert.equal(failed.data.newEventCount, 1)
  assert.equal(failed.data.stale, true)

  const stillSaved = await postJson(ctx, '/api/session-recap/recap/get', { sessionId: 's-fail' })
  assert.equal(stillSaved.data.exists, true)
  assert.equal(stillSaved.data.markdown, '## 在做什么\n第一版有效卡片')
})

test('enforces 64 KiB request limit, missing sessionId validation, and 429 concurrency lock', async () => {
  let releaseLlm
  const llmGate = new Promise((resolve) => {
    releaseLlm = resolve
  })
  const session = makeSession('s-lock', {
    events: [userMsg(0, '并发测试消息'), assistantMsg(1, '收到')],
  })
  const ctx = createMockCtx({
    sessions: [session],
    llm: async () => {
      await llmGate
      return '## 在做什么\n并发测试完成'
    },
  })

  apply(ctx, {})

  const missing = await postJson(ctx, '/api/session-recap/recap', {})
  assert.equal(missing.status, 400)
  assert.equal(missing.data.code, 'invalid_request')

  const oversized = JSON.stringify({ sessionId: 's-lock', pad: 'x'.repeat(70 * 1024) })
  const tooLarge = await postJson(ctx, '/api/session-recap/recap', oversized)
  assert.equal(tooLarge.status, 400)
  assert.equal(tooLarge.data.code, 'invalid_request')

  const firstPromise = postJson(ctx, '/api/session-recap/recap', { sessionId: 's-lock' })
  await flushAsync(2)
  const second = await postJson(ctx, '/api/session-recap/recap', { sessionId: 's-lock' })
  assert.equal(second.status, 429)
  assert.equal(second.data.code, 'busy')

  releaseLlm()
  const first = await firstPromise
  assert.equal(first.status, 200)
  assert.equal(first.data.ok, true)
})

test('fork-tree route returns tree and flat byId preserving orphan fork flags', async () => {
  const root = makeSession('root-1', { title: '主会话', createdAt: 100 })
  const child = makeSession('child-1', {
    title: '子分支',
    parentSession: 'root-1',
    createdAt: 200,
  })
  const orphan = makeSession('orphan-1', {
    title: '孤儿分支',
    parentSession: 'archived-parent',
    createdAt: 300,
  })
  const ctx = createMockCtx({ sessions: [root, child, orphan] })

  apply(ctx, {})
  const res = await postJson(ctx, '/api/session-recap/fork-tree', {})
  assert.equal(res.status, 200)
  assert.equal(res.data.ok, true)
  assert.equal(res.data.byId['root-1'].isFork, false)
  assert.deepEqual(res.data.byId['root-1'].childrenIds, ['child-1'])
  assert.equal(res.data.byId['child-1'].isFork, true)
  assert.equal(res.data.byId['child-1'].parentId, 'root-1')
  assert.equal(res.data.byId['child-1'].parentTitle, '主会话')
  assert.equal(res.data.byId['child-1'].depth, 1)
  assert.equal(res.data.byId['orphan-1'].isFork, true)
  assert.equal(res.data.byId['orphan-1'].parentId, 'archived-parent')
  assert.equal(res.data.byId['orphan-1'].parentTitle, null)
  assert.equal(res.data.byId['orphan-1'].depth, 0)
})

test('auto-rename waits for 2nd own message, strips (fork), respects maxChars, and writes ledger first', async () => {
  let storeRef
  let ledgerBeforeRename
  const fork = makeSession('fork-1', {
    title: '主会话 (fork)',
    parentSession: 'parent-1',
    inheritedEventCount: 2,
    events: [
      userMsg(0, '继承问题'),
      assistantMsg(1, '继承回答'),
      userMsg(2, '修复鉴权缓存失效问题'),
    ],
  })
  const ctx = createMockCtx({
    sessions: [fork],
    llm: () => '「修复鉴权缓存失效并补充单元测试覆盖范围 (fork)」',
    onBeforeRename: (id) => {
      ledgerBeforeRename = storeRef.get('titles', id)
    },
  })

  storeRef = openRecapStore(ctx)
  const cfg = { autoRename: true, autoRenameUserMessages: 2, autoRenameMaxChars: 16 }

  const onFirst = await checkAndRename(ctx, 'fork-1', cfg, storeRef)
  assert.equal(onFirst, false, 'must NEVER rename on 1st own user message')
  assert.equal(ctx.renameCalls.length, 0)

  fork.events.push(userMsg(3, '顺便验证一下并发重试逻辑'))
  const onSecond = await checkAndRename(ctx, 'fork-1', cfg, storeRef)
  assert.equal(onSecond, true)
  assert.equal(ctx.renameCalls.length, 1)
  assert.ok(ledgerBeforeRename, 'ledger must be written BEFORE sessionTitle.rename')
  assert.equal(ledgerBeforeRename.via, 'auto')
  assert.equal(ctx.renameCalls[0].title.includes('(fork)'), false)
  assert.ok(Array.from(ctx.renameCalls[0].title).length <= 16)

  fork.events.push(userMsg(4, '第三条消息不应再次自动改名'))
  const onThird = await checkAndRename(ctx, 'fork-1', cfg, storeRef)
  assert.equal(onThird, false)
  assert.equal(ctx.renameCalls.length, 1)
})

test('auto-rename skips user-pinned titles, ignores subagents, and falls back when LLM unavailable', async () => {
  const pinnedFork = makeSession('fork-pinned', {
    title: '我手动定的标题',
    parentSession: 'p-1',
    inheritedEventCount: 1,
    events: [userMsg(0, '继承'), userMsg(1, '第一条'), userMsg(2, '第二条')],
  })
  const subagent = makeSession('sub-1', {
    title: '子代理',
    parentSession: 'p-1',
    origin: 'subagent',
    inheritedEventCount: 1,
    events: [userMsg(0, '继承'), userMsg(1, '第一条'), userMsg(2, '第二条')],
  })
  const fallbackFork = makeSession('fork-fallback', {
    title: '父标题',
    parentSession: 'p-1',
    inheritedEventCount: 1,
    events: [
      userMsg(0, '继承消息'),
      userMsg(1, '排查移动端登录页白屏崩溃与路由异常问题\n附日志'),
      userMsg(2, '这是第二条分支消息'),
    ],
  })

  const ctx = createMockCtx({
    sessions: [pinnedFork, subagent, fallbackFork],
    titles: { 'fork-pinned': { title: '我手动定的标题', source: { kind: 'user' } } },
    llm: null,
  })
  const store = openRecapStore(ctx)
  const cfg = { autoRename: true, autoRenameUserMessages: 2, autoRenameMaxChars: 12 }

  assert.equal(await checkAndRename(ctx, 'fork-pinned', cfg, store), false)
  assert.equal(await checkAndRename(ctx, 'sub-1', cfg, store), false)
  assert.equal(await checkAndRename(ctx, 'fork-fallback', cfg, store), true)

  assert.equal(ctx.renameCalls.length, 1)
  assert.equal(ctx.renameCalls[0].sessionId, 'fork-fallback')
  assert.equal(ctx.renameCalls[0].title, '排查移动端登录页白屏崩溃')
})

test('captures lineage on session/created and triggers auto-rename via session/event', async () => {
  const fork = makeSession('fork-evt', {
    title: '父标题',
    parentSession: 'p-live',
    isSeeded: true,
    inheritedEventCount: 1,
    events: [userMsg(0, '继承上下文')],
  })
  const ctx = createMockCtx({
    sessions: [makeSession('p-live', { title: '主会话' }), fork],
    llm: () => '日志压缩优化',
  })

  apply(ctx, { autoRenameUserMessages: 2, autoRenameMaxChars: 16 })
  ctx.emit('session/created', fork)
  await flushAsync()

  const firstMsg = userMsg(1, '分析日志压缩性能瓶颈')
  fork.events.push(firstMsg)
  ctx.emit('session/event', fork, firstMsg)
  await flushAsync()
  assert.equal(ctx.renameCalls.length, 0)

  const secondMsg = userMsg(2, '对比 zstd 级别')
  fork.events.push(secondMsg)
  ctx.emit('session/event', fork, { seq: 3, type: 'turn/end', data: {} })
  await flushAsync()

  assert.equal(ctx.renameCalls.length, 1)
  assert.equal(ctx.renameCalls[0].title, '日志压缩优化')
})

test('respects features.fork and features.recap flags and cleans up via effect', async () => {
  const ctxRecapOnly = createMockCtx()
  apply(ctxRecapOnly, { features: { fork: false, recap: true } })
  assert.equal(ctxRecapOnly.routes.has('/api/session-recap/recap'), true)
  assert.equal(ctxRecapOnly.routes.has('/api/session-recap/recap/get'), true)
  assert.equal(ctxRecapOnly.routes.has('/api/session-recap/fork-tree'), false)
  assert.equal(ctxRecapOnly.routes.has('/api/session-recap/fork-meta'), false)
  assert.equal(ctxRecapOnly.listeners.has('session/created'), false)
  assert.equal(ctxRecapOnly.listeners.has('session/event'), false)

  ctxRecapOnly.disposeAll()
  await flushAsync(1)
  assert.equal(ctxRecapOnly.routes.size, 0)

  const ctxForkOnly = createMockCtx()
  apply(ctxForkOnly, { features: { fork: true, recap: false } })
  assert.equal(ctxForkOnly.routes.has('/api/session-recap/recap'), false)
  assert.equal(ctxForkOnly.routes.has('/api/session-recap/recap/get'), false)
  assert.equal(ctxForkOnly.routes.has('/api/session-recap/fork-tree'), true)
  assert.equal(ctxForkOnly.routes.has('/api/session-recap/fork-meta'), true)
  assert.equal(ctxForkOnly.listeners.has('session/created'), true)
  assert.equal(ctxForkOnly.listeners.has('session/event'), true)

  const ctxDisabled = createMockCtx()
  apply(ctxDisabled, {
    features: { fork: false, recap: false },
    autoRecap: false,
    autoRecapIdleMinutes: 7,
    language: 'en',
  })
  assert.equal(ctxDisabled.routes.has('/api/session-recap/config'), true)
  assert.equal(ctxDisabled.routes.has('/api/session-recap/recap'), false)
  assert.equal(ctxDisabled.routes.has('/api/session-recap/recap/get'), false)
  assert.equal(ctxDisabled.routes.has('/api/session-recap/fork-tree'), false)
  assert.equal(ctxDisabled.routes.has('/api/session-recap/fork-meta'), false)
  assert.equal(ctxDisabled.listeners.size, 0)

  const cfgRes = await postJson(ctxDisabled, '/api/session-recap/config', {})
  assert.equal(cfgRes.status, 200)
  assert.deepEqual(cfgRes.data, {
    ok: true,
    features: { fork: false, recap: false },
    autoRecap: false,
    autoRecapIdleMinutes: 7,
    language: 'en',
  })
})

test('persists recaps and inferred seeded-fork lineage across plugin restarts', async () => {
  const sharedDomains = new Map()
  const sharedPrefix = [
    {
      seq: 0,
      time: 100,
      type: 'user/message',
      data: { id: 'm0', source: { kind: 'user' }, content: [{ type: 'text', text: '设计分叉树' }] },
    },
    {
      seq: 1,
      time: 110,
      type: 'assistant/message',
      data: { id: 'm1', content: [{ type: 'text', text: '用前缀指纹推断父会话' }] },
    },
  ]
  const parent = makeSession('p-seed', {
    title: '根会话',
    createdAt: 100,
    events: [...sharedPrefix],
  })
  const seededFork = makeSession('f-seed', {
    title: '根会话',
    isSeeded: true,
    createdAt: 200,
    inheritedEventCount: 2,
    events: [...sharedPrefix, userMsg(2, '开始做分叉持久化')],
  })

  const ctx1 = createMockCtx({
    sessions: [parent, seededFork],
    sharedDomains,
    llm: () => '## 在做什么\n持久化回顾卡片',
  })
  apply(ctx1, {})
  ctx1.emit('session/created', seededFork)
  await flushAsync()

  const gen = await postJson(ctx1, '/api/session-recap/recap', { sessionId: 'f-seed' })
  assert.equal(gen.data.ok, true)
  assert.equal(gen.data.meta.isFork, true)
  assert.deepEqual(gen.data.meta.parent, { id: 'p-seed', title: '根会话' })
  ctx1.disposeAll()
  await flushAsync()

  const ctx2 = createMockCtx({ sessions: [parent, seededFork], sharedDomains, llm: null })
  apply(ctx2, {})
  const restored = await postJson(ctx2, '/api/session-recap/recap/get', { sessionId: 'f-seed' })
  assert.equal(restored.data.exists, true)
  assert.equal(restored.data.markdown, '## 在做什么\n持久化回顾卡片')
  assert.equal(restored.data.stale, false)

  const treeRes = await postJson(ctx2, '/api/session-recap/fork-tree', {})
  assert.equal(treeRes.data.byId['f-seed'].parentId, 'p-seed')
  assert.equal(treeRes.data.byId['f-seed'].isFork, true)
})

test('handles empty sessions, missing model routes, and unsaved recap/get cleanly', async () => {
  const empty = makeSession('s-empty', { events: [] })
  const filled = makeSession('s-nomodel', { events: [userMsg(0, '没有配置模型')] })
  const parentRef = makeSession('p-ref', { title: '原始主会话' })
  const seededFork = makeSession('s-seeded-fork', {
    isSeeded: true,
    parentSession: 'p-ref',
    inheritedEventCount: 1,
    events: [userMsg(0, '继承')],
  })
  const ctx = createMockCtx({
    sessions: [empty, filled, parentRef, seededFork],
    defaultModel: null,
  })

  apply(ctx, {})

  const emptyRes = await postJson(ctx, '/api/session-recap/recap', { sessionId: 's-empty' })
  assert.equal(emptyRes.data.ok, false)
  assert.equal(emptyRes.data.code, 'empty_session')

  const noModelRes = await postJson(ctx, '/api/session-recap/recap', { sessionId: 's-nomodel' })
  assert.equal(noModelRes.data.ok, false)
  assert.equal(noModelRes.data.code, 'no_model')

  const unsaved = await postJson(ctx, '/api/session-recap/recap/get', { sessionId: 's-nomodel' })
  assert.equal(unsaved.data.ok, true)
  assert.equal(unsaved.data.exists, false)
  assert.equal(unsaved.data.isFork, false)
  assert.equal(unsaved.data.totalTurns, 1)
  assert.equal(unsaved.data.newEventCount, 1)
  assert.equal(unsaved.data.stale, true)

  const forkUnsaved = await postJson(ctx, '/api/session-recap/recap/get', {
    sessionId: 's-seeded-fork',
  })
  assert.equal(forkUnsaved.data.ok, true)
  assert.equal(forkUnsaved.data.exists, false)
  assert.equal(forkUnsaved.data.isFork, true)
  assert.deepEqual(forkUnsaved.data.parent, { id: 'p-ref', title: '原始主会话' })
})

/** Create a session/title event fixture. */
function titleEvent(seq, title, time = 210) {
  return { seq, time, type: 'session/title', data: { title, source: { kind: 'user' } } }
}

test('auto-renames fork-meta recorded DSH increaseTitle while blocking unrecorded manual renames', async () => {
  assert.equal(isInheritedForkTitle('登录页排查 (1)', '登录页排查'), true)
  assert.equal(isInheritedForkTitle('登录页排查 （1）', '登录页排查'), true)
  assert.equal(isInheritedForkTitle('登录页排查 (fork)', '登录页排查'), true)
  assert.equal(isInheritedForkTitle('登录页排查 (fork 2)', '登录页排查'), true)
  assert.equal(isInheritedForkTitle('登录页排查 (2)', '登录页排查 (1)'), true)
  assert.equal(isInheritedForkTitle('登录页排查（2）', '登录页排查（1）'), true)
  assert.equal(isInheritedForkTitle('登录页排查 (1)', '登录页排查 (2)'), false)
  assert.equal(isInheritedForkTitle('登录页排查 (1)', '登录页排查 (1)'), false)
  assert.equal(isInheritedForkTitle('登录页排查', '登录页排查'), false)
  assert.equal(isInheritedForkTitle('方案 (1)', undefined), false)
  assert.equal(isInheritedForkTitle('方案 (1)', '登录页排查'), false)

  const rootEvt = {
    seq: 0,
    time: 100,
    type: 'user/message',
    data: { id: 'u0', source: { kind: 'user' }, content: [{ type: 'text', text: '继承问题' }] },
  }
  const parent = makeSession('p-ui', { title: '登录页排查', createdAt: 100, events: [rootEvt] })
  const dshTitleEvt = titleEvent(1, '登录页排查 (1)', 210)
  const uiFork = makeSession('f-ui-1', {
    title: '登录页排查 (1)',
    parentSession: 'p-ui',
    isSeeded: true,
    createdAt: 200,
    inheritedEventCount: 1,
    events: [rootEvt, dshTitleEvt],
  })
  // Kimi P0 #1 attack: NO fork-meta, user manually renamed to "登录页排查 (1)" 10ms after fork.
  const manualFast = makeSession('f-manual-fast', {
    title: '登录页排查 (1)',
    parentSession: 'p-ui',
    isSeeded: true,
    createdAt: 200,
    inheritedEventCount: 1,
    events: [rootEvt, titleEvent(1, '登录页排查 (1)', 210), userMsg(2, '一'), userMsg(3, '二')],
  })
  const twiceRenamed = makeSession('f-twice-renamed', {
    title: '登录页排查 (2)',
    parentSession: 'p-ui',
    isSeeded: true,
    createdAt: 207,
    inheritedEventCount: 1,
    events: [
      rootEvt,
      titleEvent(1, '登录页排查 (1)', 210),
      titleEvent(2, '登录页排查 (2)', 220),
      userMsg(3, '一'),
      userMsg(4, '二'),
    ],
  })

  const ctx = createMockCtx({
    sessions: [parent, uiFork, manualFast, twiceRenamed],
    titles: {
      'p-ui': { title: '登录页排查', source: { kind: 'provider' } },
      'f-ui-1': { title: '登录页排查 (1)', source: { kind: 'user' } },
      'f-manual-fast': { title: '登录页排查 (1)', source: { kind: 'user' } },
      'f-twice-renamed': { title: '登录页排查 (2)', source: { kind: 'user' } },
    },
    llm: () => '## - "修复验证码校验 (1)"\n额外说明行不应保留',
  })

  apply(ctx, { autoRenameUserMessages: 2, autoRenameMaxChars: 16 })
  const metaRes = await postJson(ctx, '/api/session-recap/fork-meta', {
    sessionId: 'f-ui-1',
    parentId: 'p-ui',
    increaseTitle: true,
  })
  assert.equal(metaRes.status, 200)
  assert.deepEqual(metaRes.data, { ok: true, parentId: 'p-ui', recordedTitle: true })

  const m1 = userMsg(2, '排查登录页验证码接口 403')
  uiFork.events.push(m1)
  ctx.emit('session/event', uiFork, m1)
  await flushAsync()
  assert.equal(ctx.renameCalls.length, 0)

  const m2 = userMsg(3, '确认 token 过期时钟偏移')
  uiFork.events.push(m2)
  ctx.emit('session/event', uiFork, m2)
  ctx.emit('session/event', manualFast, { seq: 4, type: 'turn/end', data: {} })
  ctx.emit('session/event', twiceRenamed, { seq: 5, type: 'turn/end', data: {} })
  await flushAsync()

  assert.equal(ctx.renameCalls.length, 1)
  assert.equal(ctx.renameCalls[0].sessionId, 'f-ui-1')
  assert.equal(ctx.renameCalls[0].title, '修复验证码校验')
  assert.equal(ctx.titleMap.get('f-manual-fast').title, '登录页排查 (1)')
  assert.equal(ctx.titleMap.get('f-twice-renamed').title, '登录页排查 (2)')
})

test('upgrades empty-parent fork-of-fork lineage via fork-meta and auto-renames incremented chain titles', async () => {
  const prefix = [
    {
      seq: 0,
      time: 100,
      type: 'user/message',
      data: { id: 'p0', source: { kind: 'user' }, content: [{ type: 'text', text: '初始化任务' }] },
    },
    {
      seq: 1,
      time: 110,
      type: 'assistant/message',
      data: { id: 'p1', content: [{ type: 'text', text: '收到' }] },
    },
  ]
  const root = makeSession('root', { title: '登录页排查', createdAt: 100, events: [...prefix] })
  const forkA = makeSession('fork-A', {
    title: '登录页排查 (1)',
    isSeeded: true,
    createdAt: 200,
    inheritedEventCount: 2,
    events: [...prefix, titleEvent(2, '登录页排查 (1)', 205)],
  })
  const forkB = makeSession('fork-B', {
    title: '登录页排查 (2)',
    isSeeded: true,
    createdAt: 300,
    inheritedEventCount: 2,
    events: [...prefix, titleEvent(2, '登录页排查 (2)', 305)],
  })

  const ctx = createMockCtx({
    sessions: [root, forkA, forkB],
    titles: {
      root: { title: '登录页排查', source: { kind: 'provider' } },
      'fork-A': { title: '登录页排查 (1)', source: { kind: 'user' } },
      'fork-B': { title: '登录页排查 (2)', source: { kind: 'user' } },
    },
    llm: () => '二次分叉专项调试',
  })

  apply(ctx, { autoRenameUserMessages: 2, autoRenameMaxChars: 16 })
  // session/created runs first and speculatively infers 'root' for fork-B.
  ctx.emit('session/created', forkA)
  ctx.emit('session/created', forkB)
  await flushAsync()

  const metaA = await postJson(ctx, '/api/session-recap/fork-meta', {
    sessionId: 'fork-A',
    parentId: 'root',
    increaseTitle: true,
  })
  assert.deepEqual(metaA.data, { ok: true, parentId: 'root', recordedTitle: true })

  const metaB = await postJson(ctx, '/api/session-recap/fork-meta', {
    sessionId: 'fork-B',
    parentId: 'fork-A',
    increaseTitle: true,
  })
  assert.deepEqual(metaB.data, { ok: true, parentId: 'fork-A', recordedTitle: true })

  const treeRes = await postJson(ctx, '/api/session-recap/fork-tree', {})
  assert.equal(treeRes.data.byId['fork-B'].parentId, 'fork-A')
  assert.equal(treeRes.data.byId['fork-B'].depth, 2)

  forkB.events.push(userMsg(3, '验证二级分支独立行为'), userMsg(4, '补充回归用例'))
  ctx.emit('session/event', forkB, { seq: 5, type: 'turn/end', data: {} })
  await flushAsync()

  assert.equal(ctx.renameCalls.length, 1)
  assert.equal(ctx.renameCalls[0].sessionId, 'fork-B')
  assert.equal(ctx.renameCalls[0].title, '二次分叉专项调试')
})

test('fork-meta rejects missing fields, forged prefix, self-parent, and lineage cycles', async () => {
  const eRoot = {
    seq: 0,
    time: 100,
    type: 'user/message',
    data: { id: 'e0', source: { kind: 'user' }, content: [{ type: 'text', text: '根消息' }] },
  }
  const eOther = {
    seq: 0,
    time: 105,
    type: 'user/message',
    data: { id: 'x0', source: { kind: 'user' }, content: [{ type: 'text', text: '无关消息' }] },
  }
  const parent = makeSession('p-val', { createdAt: 100, events: [eRoot] })
  const unrelated = makeSession('p-other', { createdAt: 105, events: [eOther] })
  const child = makeSession('c-val', {
    isSeeded: true,
    createdAt: 200,
    inheritedEventCount: 1,
    events: [eRoot],
  })
  const grandChild = makeSession('gc-val', {
    isSeeded: true,
    createdAt: 300,
    inheritedEventCount: 1,
    events: [eRoot],
  })

  const ctx = createMockCtx({ sessions: [parent, unrelated, child, grandChild] })
  apply(ctx, { autoRename: false })

  const missing = await postJson(ctx, '/api/session-recap/fork-meta', { sessionId: 'c-val' })
  assert.equal(missing.status, 400)

  const selfRef = await postJson(ctx, '/api/session-recap/fork-meta', {
    sessionId: 'c-val',
    parentId: 'c-val',
  })
  assert.equal(selfRef.status, 400)

  const forged = await postJson(ctx, '/api/session-recap/fork-meta', {
    sessionId: 'c-val',
    parentId: 'p-other',
  })
  assert.equal(forged.status, 400)

  const okEdge = await postJson(ctx, '/api/session-recap/fork-meta', {
    sessionId: 'gc-val',
    parentId: 'c-val',
  })
  assert.equal(okEdge.status, 200)

  const cyclic = await postJson(ctx, '/api/session-recap/fork-meta', {
    sessionId: 'c-val',
    parentId: 'gc-val',
  })
  assert.equal(cyclic.status, 400)
})

test('acquires inFlight lock synchronously so concurrent checkAndRename calls invoke LLM once', async () => {
  const fork = makeSession('f-race', {
    title: '并发基名',
    parentSession: 'p-race',
    inheritedEventCount: 1,
    events: [userMsg(0, '继承'), userMsg(1, '第一条消息'), userMsg(2, '第二条消息')],
  })
  const ctx = createMockCtx({
    sessions: [fork],
    llm: async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
      return '单次起名结果'
    },
  })
  const store = openRecapStore(ctx)
  const cfg = { autoRename: true, autoRenameUserMessages: 2, autoRenameMaxChars: 16 }

  const results = await Promise.all([
    checkAndRename(ctx, 'f-race', cfg, store),
    checkAndRename(ctx, 'f-race', cfg, store),
  ])
  assert.deepEqual(results, [true, false])
  assert.equal(ctx.llmCalls.length, 1)
  assert.equal(ctx.renameCalls.length, 1)
  assert.equal(ctx.renameCalls[0].title, '单次起名结果')
})

test('deduplicates concurrent fork-tree requests into a single session list scan', async () => {
  const root = makeSession('p-dedup', { title: '根会话', createdAt: 100 })
  const child = makeSession('c-dedup', {
    title: '子分支',
    parentSession: 'p-dedup',
    createdAt: 200,
  })
  const ctx = createMockCtx({ sessions: [root, child] })

  let listCount = 0
  const origList = ctx.sessionQuery.listSessions
  ctx.sessionQuery.listSessions = async () => {
    listCount += 1
    await new Promise((resolve) => setTimeout(resolve, 25))
    return origList()
  }

  apply(ctx, {})
  const [res1, res2] = await Promise.all([
    postJson(ctx, '/api/session-recap/fork-tree', {}),
    postJson(ctx, '/api/session-recap/fork-tree', {}),
  ])

  assert.equal(listCount, 1)
  assert.equal(res1.status, 200)
  assert.equal(res2.status, 200)
  assert.equal(res1.data.byId['c-dedup'].parentId, 'p-dedup')
  assert.equal(res2.data.byId['c-dedup'].parentId, 'p-dedup')
})

test('does not persist wrong ancestor on session/created when a closer candidate read fails transiently', async () => {
  const e0 = userMsg(0, '根问题')
  const e1 = assistantMsg(1, '根回答')
  const e2 = userMsg(2, '中间分支问题')
  const root = makeSession('root-p1', {
    title: '根会话',
    createdAt: 100,
    events: [e0, e1, e2],
  })
  const mid = makeSession('mid-p1', {
    title: '中分支',
    createdAt: 200,
    isSeeded: true,
    inheritedEventCount: 2,
    events: [e0, e1, e2],
  })
  const child = makeSession('child-p1', {
    title: '子分支',
    createdAt: 300,
    isSeeded: true,
    inheritedEventCount: 3,
    events: [e0, e1, e2, userMsg(3, '子分支消息')],
  })
  const ctx = createMockCtx({ sessions: [root, mid, child] })

  let failMid = true
  const origLiveGet = ctx.sessions.get
  ctx.sessions.get = (id) => (id === 'mid-p1' ? undefined : origLiveGet(id))
  const origRead = ctx.sessionQuery.readSession
  ctx.sessionQuery.readSession = async (id) => {
    if (id === 'mid-p1' && failMid) throw new Error('transient read error')
    return origRead(id)
  }

  apply(ctx, {})
  ctx.emit('session/created', child)
  await flushAsync()

  // During failure, fork-tree must not freeze root-p1 as child-p1's parent.
  const duringFailure = await postJson(ctx, '/api/session-recap/fork-tree', {})
  assert.equal(duringFailure.data.byId['child-p1'].parentId, null)
  assert.equal(duringFailure.data.byId['child-p1'].lineageStatus, 'unknown')
  assert.equal(duringFailure.data.byId['child-p1'].lineageReason, 'candidate_read_failed')
  assert.ok(
    duringFailure.data.diagnostics.some(
      (d) => d.code === 'session_read_failed' && d.sessionId === 'mid-p1',
    ),
  )

  // After mid-p1 read recovers, child-p1 resolves to mid-p1 (not root-p1).
  failMid = false
  const afterRecovery = await postJson(ctx, '/api/session-recap/fork-tree', {})
  assert.equal(afterRecovery.data.byId['child-p1'].parentId, 'mid-p1')
  assert.equal(afterRecovery.data.byId['child-p1'].lineageStatus, 'exact')
  assert.equal(afterRecovery.data.byId['mid-p1'].parentId, 'root-p1')
  assert.deepEqual(afterRecovery.data.diagnostics, [])
})

test('honors config.language and auto-detects session language using uiLanguage only as fallback', async () => {
  const zhSession = makeSession('s-zh', {
    events: [userMsg(0, '排查登录页回调异常'), assistantMsg(1, '已定位鉴权缓存问题')],
  })
  const enSession = makeSession('s-en', {
    events: [userMsg(0, 'Fix OAuth retry backoff'), assistantMsg(1, 'Added exponential jitter')],
  })
  const numSession = makeSession('s-num', {
    events: [userMsg(0, '404 / 502'), assistantMsg(1, '200')],
  })

  const cfgEnCtx = createMockCtx({
    sessions: [zhSession],
    llm: () => "## What it's doing\nAuth fix",
  })
  apply(cfgEnCtx, { language: 'en' })
  const cfgEnRes = await postJson(cfgEnCtx, '/api/session-recap/recap', {
    sessionId: 's-zh',
    uiLanguage: 'zh',
  })
  assert.equal(cfgEnRes.data.ok, true)
  const cfgEnPrompt = cfgEnCtx.llmCalls[0].messages[0].content[0].text
  assert.match(cfgEnPrompt, /## What it's doing/)

  const explicitZhRes = await postJson(cfgEnCtx, '/api/session-recap/recap', {
    sessionId: 's-zh',
    refresh: true,
    language: 'zh',
    uiLanguage: 'en',
  })
  assert.equal(explicitZhRes.data.ok, true)
  const explicitZhPrompt = cfgEnCtx.llmCalls[1].messages[0].content[0].text
  assert.match(explicitZhPrompt, /## 在做什么/)

  const autoCtx = createMockCtx({
    sessions: [enSession, numSession],
    llm: () => '## Recap\nDone',
  })
  apply(autoCtx, { language: 'auto' })

  await postJson(autoCtx, '/api/session-recap/recap', {
    sessionId: 's-en',
    uiLanguage: 'zh',
  })
  assert.match(autoCtx.llmCalls[0].messages[0].content[0].text, /## What it's doing/)

  await postJson(autoCtx, '/api/session-recap/recap', {
    sessionId: 's-num',
    uiLanguage: 'zh',
  })
  assert.match(autoCtx.llmCalls[1].messages[0].content[0].text, /## 在做什么/)

  await postJson(autoCtx, '/api/session-recap/recap', {
    sessionId: 's-num',
    refresh: true,
    uiLanguage: 'en',
  })
  assert.match(autoCtx.llmCalls[2].messages[0].content[0].text, /## What it's doing/)
})

test('rejects metadata-only sessions as empty_session without calling LLM and exposes hasContent', async () => {
  const metaOnly = makeSession('s-meta-only', {
    events: [
      titleEvent(0, '新建会话', 100),
      { seq: 1, time: 101, type: 'turn/start', data: {} },
      userMsg(2, '   '),
    ],
  })
  const ctx = createMockCtx({
    sessions: [metaOnly],
    llm: () => '## 在做什么\n完成排查',
  })
  apply(ctx, {})

  const beforeGet = await postJson(ctx, '/api/session-recap/recap/get', {
    sessionId: 's-meta-only',
  })
  assert.equal(beforeGet.status, 200)
  assert.equal(beforeGet.data.ok, true)
  assert.equal(beforeGet.data.exists, false)
  assert.equal(beforeGet.data.hasContent, false)

  const emptyRecap = await postJson(ctx, '/api/session-recap/recap', { sessionId: 's-meta-only' })
  assert.equal(emptyRecap.status, 200)
  assert.equal(emptyRecap.data.ok, false)
  assert.equal(emptyRecap.data.code, 'empty_session')
  assert.equal(ctx.llmCalls.length, 0)

  metaOnly.events.push(userMsg(3, '现在补充一条有效对话'))
  const afterGet = await postJson(ctx, '/api/session-recap/recap/get', {
    sessionId: 's-meta-only',
  })
  assert.equal(afterGet.data.hasContent, true)

  const okRecap = await postJson(ctx, '/api/session-recap/recap', { sessionId: 's-meta-only' })
  assert.equal(okRecap.data.ok, true)
  assert.equal(ctx.llmCalls.length, 1)
})

test('does not auto-attribute ambiguous multi-candidate forks on session/created or fork-tree until fork-meta resolves them', async () => {
  const shared = [
    {
      seq: 0,
      time: 100,
      type: 'user/message',
      data: {
        id: 'dup-0',
        source: { kind: 'user' },
        content: [{ type: 'text', text: '共享问题' }],
      },
    },
    {
      seq: 1,
      time: 110,
      type: 'assistant/message',
      data: { id: 'dup-1', content: [{ type: 'text', text: '共享回答' }] },
    },
  ]
  const root1 = makeSession('root-1', { title: '根会话一', createdAt: 100, events: [...shared] })
  const root2 = makeSession('root-2', { title: '根会话二', createdAt: 120, events: [...shared] })
  const ambigFork = makeSession('fork-ambig', {
    title: '歧义分支',
    isSeeded: true,
    createdAt: 200,
    inheritedEventCount: 2,
    events: [...shared, userMsg(2, '本分支独立问题')],
  })
  const ctx = createMockCtx({ sessions: [root1, root2, ambigFork] })
  apply(ctx, { autoRename: false })

  ctx.emit('session/created', ambigFork)
  await flushAsync()

  const beforeMeta = await postJson(ctx, '/api/session-recap/fork-tree', {})
  assert.equal(beforeMeta.status, 200)
  assert.equal(beforeMeta.data.byId['fork-ambig'].parentId, null)
  assert.equal(beforeMeta.data.byId['fork-ambig'].isFork, true)
  assert.equal(beforeMeta.data.byId['fork-ambig'].lineageStatus, 'ambiguous')
  assert.equal(beforeMeta.data.byId['fork-ambig'].lineageReason, 'multiple_candidates')
  assert.deepEqual(beforeMeta.data.byId['fork-ambig'].lineageCandidates, ['root-1', 'root-2'])

  const metaRes = await postJson(ctx, '/api/session-recap/fork-meta', {
    sessionId: 'fork-ambig',
    parentId: 'root-2',
  })
  assert.equal(metaRes.status, 200)

  const afterMeta = await postJson(ctx, '/api/session-recap/fork-tree', {})
  assert.equal(afterMeta.data.byId['fork-ambig'].parentId, 'root-2')
  assert.equal(afterMeta.data.byId['fork-ambig'].lineageStatus, 'authoritative')
  assert.equal(afterMeta.data.byId['fork-ambig'].lineageReason, 'persisted_explicit')
})

test('HTTP routes distinguish host read errors from missing and genuinely empty sessions with structured diagnostics', async () => {
  const empty = makeSession('s-empty-ok', { title: '空会话', createdAt: 100, events: [] })
  const broken = makeSession('s-broken', {
    title: '故障会话',
    createdAt: 200,
    events: [userMsg(0, '正常内容')],
  })
  const ctx = createMockCtx({ sessions: [empty, broken], llm: () => '## 在做什么\n完成' })

  const origLiveGet = ctx.sessions.get
  ctx.sessions.get = (id) => (id === 's-broken' ? undefined : origLiveGet(id))
  const origRead = ctx.sessionQuery.readSession
  ctx.sessionQuery.readSession = async (id) => {
    if (id === 's-broken') throw new Error('storage IO timeout')
    return origRead(id)
  }

  apply(ctx, {})

  const brokenGet = await postJson(ctx, '/api/session-recap/recap/get', { sessionId: 's-broken' })
  assert.equal(brokenGet.data.ok, true)
  assert.equal(brokenGet.data.sessionReadStatus, 'host_error')
  assert.equal(brokenGet.data.diagnostics[0]?.code, 'session_read_failed')

  const missingGet = await postJson(ctx, '/api/session-recap/recap/get', { sessionId: 's-none' })
  assert.equal(missingGet.data.sessionReadStatus, 'not_found')
  assert.deepEqual(missingGet.data.diagnostics, [])

  const emptyGet = await postJson(ctx, '/api/session-recap/recap/get', { sessionId: 's-empty-ok' })
  assert.equal(emptyGet.data.sessionReadStatus, 'ok')
  assert.equal(emptyGet.data.hasContent, false)
  assert.deepEqual(emptyGet.data.diagnostics, [])

  const brokenRecap = await postJson(ctx, '/api/session-recap/recap', { sessionId: 's-broken' })
  assert.equal(brokenRecap.data.ok, false)
  assert.equal(brokenRecap.data.code, 'session_read_failed')
  assert.equal(brokenRecap.data.diagnostics[0]?.code, 'session_read_failed')
})
