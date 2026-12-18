/**
 * Client-side recap interaction & robustness tests:
 * - Bilingual error code mapping & fallback safety
 * - Clipboard copy with non-HTTPS execCommand fallback and zero unhandled rejections
 * - Composer toggle behavior while peeking another session or when native SessionPanel is collapsed
 * - Request payload sends uiLanguage without overriding Host config.language, and consumes panelGenerateReq once
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { PLUGIN_DIR } from '../gate/lib.mjs'

const REACT_STUB_CODE = `
const states = []
const refs = []
const effectRecords = []
let pendingEffects = []
let stateIdx = 0
let refIdx = 0
let effectIdx = 0

function depsChanged(prev, next) {
  if (!prev || !next || prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true
  }
  return false
}

export function __resetHooks() {
  for (const rec of effectRecords) rec?.cleanup?.()
  states.length = 0
  refs.length = 0
  effectRecords.length = 0
  pendingEffects = []
  stateIdx = 0
  refIdx = 0
  effectIdx = 0
}
export function __beginRender() {
  stateIdx = 0
  refIdx = 0
  effectIdx = 0
  pendingEffects = []
}
export function __flushEffects() {
  const list = pendingEffects
  pendingEffects = []
  for (const item of list) {
    effectRecords[item.idx]?.cleanup?.()
    const cleanup = item.fn()
    effectRecords[item.idx] = { deps: item.deps, cleanup: typeof cleanup === 'function' ? cleanup : null }
  }
}

export default {
  useState(init) {
    const idx = stateIdx++
    if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init
    return [
      states[idx],
      (next) => {
        states[idx] = typeof next === 'function' ? next(states[idx]) : next
      },
    ]
  },
  useEffect(fn, deps) {
    const idx = effectIdx++
    if (deps === undefined || depsChanged(effectRecords[idx]?.deps, deps)) {
      pendingEffects.push({ idx, fn, deps })
    }
  },
  useCallback(fn, deps) {
    const idx = refIdx++
    if (!refs[idx] || depsChanged(refs[idx].deps, deps)) {
      refs[idx] = { current: fn, deps }
    }
    return refs[idx].current
  },
  useRef(init) {
    const idx = refIdx++
    if (!(idx in refs)) refs[idx] = { current: init }
    return refs[idx]
  },
  useSyncExternalStore(_sub, snap) {
    return snap()
  },
  createElement(type, props, ...children) {
    return { type, props: { ...(props ?? {}), children } }
  },
  Fragment: Symbol('Fragment'),
}
`

const JSX_STUB_CODE = `
export const Fragment = Symbol('Fragment')
export function jsx(type, props) {
  return { type, props: props ?? {} }
}
export function jsxs(type, props) {
  return { type, props: props ?? {} }
}
`

/** Bundle src/recap/client.jsx into a scratch ESM module with a lightweight React hook stub. */
async function loadRecapClientModule() {
  const dir = mkdtempSync(join(tmpdir(), 'recap-client-unit-'))
  const out = join(dir, 'recap-client.mjs')
  const reactPath = join(dir, 'react-stub.mjs')
  await build({
    stdin: { contents: REACT_STUB_CODE, loader: 'js' },
    format: 'esm',
    outfile: reactPath,
  })
  await build({
    entryPoints: [join(PLUGIN_DIR, 'src/recap/client.jsx')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'es2022',
    outfile: out,
    plugins: [
      {
        name: 'stub-react',
        setup(b) {
          b.onResolve({ filter: /^react$/ }, () => ({
            path: pathToFileURL(reactPath).href,
            external: true,
          }))
          b.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
            path: 'jsx-runtime',
            namespace: 'stub',
          }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: JSX_STUB_CODE,
            loader: 'js',
          }))
        },
      },
    ],
  })
  const reactStub = await import(pathToFileURL(reactPath).href)
  const mod = await import(`${pathToFileURL(out).href}?t=${Date.now()}`)
  return { mod, reactStub, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const loaded = await loadRecapClientModule()
test.after(() => loaded.cleanup())

function renderTree(node) {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(renderTree)
  if (typeof node.type === 'function') return renderTree(node.type(node.props ?? {}))
  const children = node.props?.children
  if (children === undefined) return node
  return { ...node, props: { ...node.props, children: renderTree(children) } }
}

function findNode(node, predicate) {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findNode(item, predicate)
      if (hit) return hit
    }
    return null
  }
  if (predicate(node)) return node
  return findNode(node.props?.children, predicate)
}

function createSlotCtx() {
  const registered = new Map()
  const cleanups = []
  const ctx = {
    effect(fn) {
      const stop = fn?.()
      if (typeof stop === 'function') cleanups.push(stop)
    },
    slots: {
      inject(_name, cb) {
        const stop = cb()
        if (typeof stop === 'function') cleanups.push(stop)
      },
      register(meta, component) {
        registered.set(meta.name, component)
        return () => {}
      },
    },
  }
  return { ctx, registered, dispose: () => cleanups.forEach((fn) => fn()) }
}

test('extractErrorMessage localizes known host error codes and preserves custom fallback errors', () => {
  const { extractErrorMessage } = loaded.mod
  const enDict = {
    'recap.failed': 'Generation failed',
    'recap.errEmptySession': 'No conversation content to recap yet',
    'recap.errNoModel': 'No available model route — configure a default model first',
    'recap.errEmptyResponse': 'Model returned an empty response — please retry',
    'recap.errBusy': 'Recap is already generating for this session',
  }
  const tEn = (key) => enDict[key] ?? key

  assert.equal(
    extractErrorMessage({ ok: false, code: 'empty_session', error: '会话没有内容' }, tEn),
    'No conversation content to recap yet',
  )
  assert.equal(
    extractErrorMessage({ ok: false, code: 'no_model', error: '没有可用的模型路由' }, tEn),
    'No available model route — configure a default model first',
  )
  assert.equal(
    extractErrorMessage({ ok: false, code: 'empty_response', error: '模型没有返回内容' }, tEn),
    'Model returned an empty response — please retry',
  )
  assert.equal(
    extractErrorMessage({ ok: false, code: 'busy', error: '该会话正在生成回顾，请稍候' }, tEn),
    'Recap is already generating for this session',
  )
  assert.equal(
    extractErrorMessage({ ok: false, code: 'llm_error', error: 'rate limit 429' }, tEn),
    'rate limit 429',
  )
  assert.equal(
    extractErrorMessage({ ok: false, code: 'empty_session', error: '会话没有内容' }, (k) => k),
    '会话没有内容',
  )
  assert.equal(extractErrorMessage(null, tEn), 'Generation failed')
})

/** Temporarily override global navigator/document descriptors for DOM/clipboard tests. */
async function withMockDom(overrides, fn) {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
  if ('navigator' in overrides) {
    Object.defineProperty(globalThis, 'navigator', {
      value: overrides.navigator,
      configurable: true,
      writable: true,
    })
  }
  if ('document' in overrides) {
    Object.defineProperty(globalThis, 'document', {
      value: overrides.document,
      configurable: true,
      writable: true,
    })
  }
  try {
    await fn()
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav)
    else delete globalThis.navigator
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc)
    else delete globalThis.document
  }
}

function createFakeClipboardDocument(execResult = true) {
  let copiedValue = ''
  let removed = false
  let restoredFocus = false
  const doc = {
    activeElement: {
      focus() {
        restoredFocus = true
      },
    },
    body: {
      appendChild() {},
    },
    createElement() {
      const el = {
        value: '',
        style: {},
        setAttribute() {},
        focus() {},
        select() {
          copiedValue = el.value
        },
        remove() {
          removed = true
        },
      }
      return el
    },
    execCommand(cmd) {
      return cmd === 'copy' && execResult
    },
  }
  return {
    doc,
    getState: () => ({ copiedValue, removed, restoredFocus }),
  }
}

test('copyTextToClipboard prefers clipboard API, falls back to execCommand on rejection, and never throws', async () => {
  const { copyTextToClipboard } = loaded.mod

  let written = ''
  await withMockDom(
    {
      navigator: {
        clipboard: {
          async writeText(val) {
            written = val
          },
        },
      },
      document: undefined,
    },
    async () => {
      assert.equal(await copyTextToClipboard('recap body'), true)
      assert.equal(written, 'recap body')
      assert.equal(await copyTextToClipboard(''), false)
    },
  )

  const fake = createFakeClipboardDocument(true)
  await withMockDom(
    {
      navigator: {
        clipboard: {
          async writeText() {
            throw new Error('NotAllowedError')
          },
        },
      },
      document: fake.doc,
    },
    async () => {
      assert.equal(await copyTextToClipboard('fallback markdown'), true)
      assert.deepEqual(fake.getState(), {
        copiedValue: 'fallback markdown',
        removed: true,
        restoredFocus: true,
      })
    },
  )

  await withMockDom({ navigator: {}, document: undefined }, async () => {
    assert.equal(await copyTextToClipboard('no clipboard'), false)
  })
})

test('toggleActiveRecap clears peek state and reveals collapsed native SessionPanel', async () => {
  const { applyRecapClient, openRecapFor, closeRecap, toggleActiveRecap } = loaded.mod
  const { ctx, registered, dispose } = createSlotCtx()

  let panelExpandedAttr = 'false'
  let toggleClicks = 0
  const fakePanelToggle = {
    getAttribute: (name) => (name === 'aria-expanded' ? panelExpandedAttr : null),
    click() {
      toggleClicks += 1
      panelExpandedAttr = 'true'
    },
  }

  await withMockDom(
    {
      document: {
        getElementById: (id) => (id === 'dsh-session-panel-toggle-s-main' ? fakePanelToggle : null),
        querySelector: () => null,
      },
    },
    async () => {
      applyRecapClient(ctx, { t: (k) => k })
      openRecapFor('s-other', 'Other Session', { autoGenerate: true })
      toggleActiveRecap('s-main')
      assert.equal(toggleClicks, 1, 'should reveal collapsed native SessionPanel')

      const Overlay = registered.get('shell.overlay')
      assert.equal(Overlay(), null, 'toggleActiveRecap must clear peekSessionId for other session')

      closeRecap()
    },
  )

  dispose()
})

test('SessionPanelRecapSection sends uiLanguage without overriding language and consumes panelGenerateReq once', async () => {
  const { applyRecapClient, openRecapFor, closeRecap } = loaded.mod
  const { reactStub } = loaded
  const { ctx, registered, dispose } = createSlotCtx()
  const calls = []
  let hasContent = false
  const apiFetch = async (path, body) => {
    calls.push({ path, body })
    if (path === '/api/session-recap/recap/get') {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          exists: false,
          hasContent,
          newEventCount: hasContent ? 1 : 0,
        }),
      }
    }
    return {
      ok: true,
      json: async () => ({ ok: false, code: 'empty_session', error: '会话没有内容' }),
    }
  }

  const enDict = {
    'recap.failed': 'Generation failed',
    'recap.errEmptySession': 'No conversation content to recap yet',
  }
  applyRecapClient(ctx, {
    apiFetch,
    getLang: () => 'en',
    t: (key) => enDict[key] ?? key,
    autoRecap: false,
  })
  const Section = registered.get('conversation.session.panel.section')

  const runMountCycle = async (sessionId) => {
    reactStub.__resetHooks()
    for (let i = 0; i < 2; i += 1) {
      reactStub.__beginRender()
      renderTree(Section({ sessionId }))
      reactStub.__flushEffects()
      await new Promise((r) => setImmediate(r))
    }
  }

  openRecapFor('s-once', 'Once', { autoGenerate: true })
  await runMountCycle('s-once')

  const recapCalls = calls.filter((c) => c.path === '/api/session-recap/recap')
  assert.equal(recapCalls.length, 1)
  assert.equal(recapCalls[0].body.uiLanguage, 'en')
  assert.equal('language' in recapCalls[0].body, false, 'must not override Host config.language')

  // Render displays localized English error rather than raw Chinese host message.
  reactStub.__beginRender()
  const treeWithErr = renderTree(Section({ sessionId: 's-once' }))
  const errNode = findNode(treeWithErr, (n) => n.props?.['data-dsh-recap-error'] !== undefined)
  assert.deepEqual(errNode?.props?.children, ['No conversation content to recap yet'])

  // Once real content arrives and activity changes, silent probe clears stale empty_session error.
  hasContent = true
  reactStub.__beginRender()
  renderTree(Section({ sessionId: 's-once', useSession: () => 'open:0:1' }))
  reactStub.__flushEffects()
  await new Promise((r) => setImmediate(r))
  reactStub.__beginRender()
  const treeAfterContent = renderTree(
    Section({ sessionId: 's-once', useSession: () => 'open:0:1' }),
  )
  assert.equal(
    findNode(treeAfterContent, (n) => n.props?.['data-dsh-recap-error'] !== undefined),
    null,
    'stale empty_session alert should clear once real content arrives',
  )

  // Simulating remount (resetting component hooks) MUST NOT fire a second /recap request.
  await runMountCycle('s-once')

  assert.equal(
    calls.filter((c) => c.path === '/api/session-recap/recap').length,
    1,
    'remounting after failed generation must not replay consumed panelGenerateReq',
  )

  closeRecap()
  dispose()
})
