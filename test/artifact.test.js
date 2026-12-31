/**
 * Guards the one thing the repo cannot see in a diff: the browser artifact is
 * generated, reproducible, correctly enveloped, and never tracked by git.
 *
 * This is why each package's built client.js is gitignored — a reviewer
 * reading a pull request sees src/, and this test is what proves the artifact
 * those sources produce is still loadable.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLUGIN_DIR, ROOT } from '../gate/lib.mjs'

const ID = 'dsh-session-recap'

/**
 * Build the artifact to a scratch path.
 * @param out - absolute output path.
 * @returns nothing; throws when the build fails.
 */
function buildTo(out) {
  execFileSync(process.execPath, ['build.mjs', out], { cwd: PLUGIN_DIR, stdio: 'pipe' })
}

const dir = mkdtempSync(join(tmpdir(), 'recap-artifact-'))
const first = join(dir, 'first.js')
const second = join(dir, 'second.js')
buildTo(first)
buildTo(second)
const artifact = readFileSync(first, 'utf8')

test.after(() => rmSync(dir, { recursive: true, force: true }))

test('the artifact is byte-for-byte reproducible', () => {
  assert.equal(readFileSync(second, 'utf8'), artifact)
})

test('the artifact carries the loader envelope and the package id', () => {
  assert.match(artifact, /GENERATED FILE/)
  assert.ok(artifact.includes('window.__ModuleLoader__.load({'))
  assert.ok(artifact.includes(`id: ${JSON.stringify(ID)}`))
  assert.match(artifact, /factory\(require\)/)
  assert.match(artifact, /return module\.exports;/)
})

test('the artifact exports the plugin surface the loader calls', () => {
  assert.ok(artifact.includes('apply'), 'the Client half must export apply')
})

function loadClientModule(code) {
  let loaded = null
  const mockWindow = {
    __ModuleLoader__: {
      load(entry) {
        loaded = entry
      },
    },
  }
  const exec = new Function('window', 'globalThis', code)
  exec(mockWindow, globalThis)
  assert.equal(loaded?.id, ID)
  const reactStub = {
    useState: (v) => [v, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useRef: (v) => ({ current: v }),
    useSyncExternalStore: (_sub, snap) => snap(),
    createElement: () => null,
    Fragment: Symbol('Fragment'),
  }
  return loaded.factory((spec) => {
    if (spec === 'react') return reactStub
    if (spec === 'react/jsx-runtime') {
      return { jsx: () => null, jsxs: () => null, Fragment: reactStub.Fragment }
    }
    throw new Error(`unexpected require: ${spec}`)
  })
}

test('the artifact registers native SessionPanel slots alongside DSH 0.2 fallback slots', async () => {
  const mod = loadClientModule(artifact)
  const prevTransport = globalThis.__DSH_TRANSPORT__
  const cleanups = []
  globalThis.__DSH_TRANSPORT__ = {
    fetch: async () => ({
      ok: true,
      json: async () => ({ ok: true, features: { fork: false, recap: true }, autoRecap: false }),
    }),
  }

  try {
    const injected = new Map()
    const registered = []
    const ctx = {
      effect(fn) {
        const dispose = fn?.()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      slots: {
        inject(name, cb) {
          injected.set(name, cb)
        },
        register(meta, component) {
          registered.push({ meta, component })
          return () => {}
        },
      },
    }
    mod.apply(ctx)
    await new Promise((resolve) => setImmediate(resolve))

    for (const slotName of [
      'conversation.session.panel.section',
      'conversation.session.panel.section.actions',
      'conversation.session.header.utilities',
      'conversation.input.right',
      'sidebar.workspaces.session.menu.item',
      'shell.overlay',
    ]) {
      assert.ok(injected.has(slotName), `missing slot injection: ${slotName}`)
      const dispose = injected.get(slotName)()
      if (typeof dispose === 'function') cleanups.push(dispose)
    }

    const panelSection = registered.find(
      (r) => r.meta.name === 'conversation.session.panel.section',
    )
    assert.equal(panelSection?.meta.id, 'session-recap')
    assert.equal(panelSection?.meta.order, 300)
    assert.equal(typeof panelSection?.meta.label, 'function')
    assert.ok(panelSection.meta.label().length > 0)

    const panelActions = registered.find(
      (r) => r.meta.name === 'conversation.session.panel.section.actions',
    )
    assert.equal(panelActions?.meta.key, 'session-recap')
  } finally {
    for (const dispose of cleanups) dispose()
    if (prevTransport === undefined) delete globalThis.__DSH_TRANSPORT__
    else globalThis.__DSH_TRANSPORT__ = prevTransport
  }
})

test('the package uses prepublishOnly instead of prepare so npm pack --json stays pure JSON', () => {
  const pkg = JSON.parse(readFileSync(join(PLUGIN_DIR, 'package.json'), 'utf8'))
  assert.equal(pkg.scripts?.prepare, undefined, 'prepare pollutes npm pack --dry-run --json stdout')
  assert.equal(pkg.scripts?.prepublishOnly, 'node build.mjs')
})

test('the artifact is not tracked by git', () => {
  let tracked = true
  try {
    execFileSync('git', ['ls-files', '--error-unmatch', 'packages/dsh-session-recap/client.js'], {
      cwd: ROOT,
      stdio: 'pipe',
    })
  } catch {
    tracked = false
  }
  assert.equal(tracked, false, 'client.js is generated; committing it defeats the point')
})

test('core modules enable // @ts-check and pass tsconfig.check.json cleanly', () => {
  const coreFiles = [
    'packages/dsh-session-recap/index.js',
    'packages/dsh-session-recap/src/shared/extract.mjs',
    'packages/dsh-session-recap/src/shared/host_utils.mjs',
    'packages/dsh-session-recap/src/shared/lineage.mjs',
    'packages/dsh-session-recap/src/shared/time.mjs',
    'packages/dsh-session-recap/src/fork/rename.mjs',
    'packages/dsh-session-recap/src/recap/host.mjs',
  ]
  for (const rel of coreFiles) {
    const firstLine = readFileSync(join(ROOT, rel), 'utf8').split(/\r?\n/, 1)[0]
    assert.equal(firstLine, '// @ts-check', `${rel} must opt into // @ts-check`)
  }
  const tscBin = join(
    ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'tsc.cmd' : 'tsc',
  )
  execFileSync(tscBin, ['-p', 'tsconfig.check.json'], {
    cwd: ROOT,
    stdio: 'pipe',
    shell: process.platform === 'win32',
  })
})
