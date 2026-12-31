import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  extractText,
  isUserMessage,
  countUserMessagesAfterFork,
  splitInheritedAndOwn,
  foldEvents,
} from '../packages/dsh-session-recap/src/shared/extract.mjs'
import {
  isOrdinaryFork,
  prefixFingerprint,
  matchesPrefix,
  inferParent,
  inferParentId,
  clearInferenceCache,
  readSessionLog,
  readSessionLogResult,
  readAuthoritativeTitle,
  readAuthoritativeTitleResult,
  listSessionSummaries,
  listSessionSummariesDetailed,
  buildForkTree,
  findParent,
  findSiblings,
  getLineage,
} from '../packages/dsh-session-recap/src/shared/lineage.mjs'
import {
  MAX_REQUEST_BYTES,
  readBoundedJson,
  jsonResponse,
  drainOptionalJson,
  registerStreamingRoute,
  resolveLlmRoute,
  resolveLlmRouteDetailed,
  streamLlmText,
  openRecapStore,
} from '../packages/dsh-session-recap/src/shared/host_utils.mjs'
import { relativeTime } from '../packages/dsh-session-recap/src/shared/time.mjs'

function makeUserEvent(seq, text, source = { kind: 'user' }, time = 1000 + seq) {
  return {
    seq,
    time,
    type: 'user/message',
    data: {
      id: `m-${seq}-${text.slice(0, 8)}`,
      content: [{ type: 'text', text }],
      ...(source !== 'omit' ? { source } : {}),
    },
  }
}

function makeAssistantEvent(seq, text, nested = false) {
  const payload = nested
    ? { id: `a-${seq}`, message: { content: [{ type: 'text', text }] } }
    : { id: `a-${seq}`, content: [{ type: 'text', text }] }
  return { seq, time: 1000 + seq, type: 'assistant/message', data: payload }
}

function makeQueryCtx(records, logs, readSessionOverride) {
  return {
    get(name) {
      if (name !== 'sessionQuery') return undefined
      return {
        async listSessions() {
          return [...records]
        },
        async readSession(id) {
          if (readSessionOverride) return readSessionOverride(id)
          if (!logs[id]) throw new Error('not found')
          return logs[id]
        },
        async readTitleSnapshots(ids) {
          return ids.map((id) => ({
            sessionId: id,
            status: 'fulfilled',
            value: { session: logs[id].session, title: { title: id, source: { kind: 'user' } } },
          }))
        },
      }
    },
  }
}

function makeMockKvHarness(initialTables = {}) {
  const disk = {
    recaps: { ...(initialTables.recaps ?? {}) },
    titles: { ...(initialTables.titles ?? {}) },
    lineage: { ...(initialTables.lineage ?? {}) },
  }
  const ops = []
  let failNextPut = false
  let openedDescriptor = null
  let closedCount = 0

  const unit = {
    async loadAll() {
      ops.push('loadAll')
      return {
        tables: {
          recaps: { ...disk.recaps },
          titles: { ...disk.titles },
          lineage: { ...disk.lineage },
        },
        global: null,
      }
    },
    async putRecord(table, key, value) {
      ops.push(`put:${table}:${key}`)
      if (failNextPut) {
        failNextPut = false
        throw new Error('disk full')
      }
      disk[table][key] = structuredClone(value)
    },
    async deleteRecord(table, key) {
      ops.push(`del:${table}:${key}`)
      delete disk[table][key]
    },
    async close() {
      ops.push('close')
      closedCount += 1
    },
  }

  const ctx = {
    get(name) {
      if (name !== 'storage') return undefined
      return {
        get(backend) {
          if (backend !== 'json') return undefined
          return {
            kv: {
              async open(desc) {
                openedDescriptor = desc
                return unit
              },
            },
          }
        },
      }
    },
  }

  return {
    ctx,
    disk,
    ops,
    getDescriptor: () => openedDescriptor,
    getClosedCount: () => closedCount,
    failNextPut: () => {
      failNextPut = true
    },
  }
}

// ---------- extract.mjs ----------

test('extractText handles user, assistant (flat & nested), tool/call, and ignores others', () => {
  assert.equal(extractText(makeUserEvent(0, 'hello world')), 'hello world')
  assert.equal(
    extractText({ type: 'user/message', data: { content: 'plain string' } }),
    'plain string',
  )
  assert.equal(extractText(makeAssistantEvent(1, 'reply flat', false)), 'reply flat')
  assert.equal(extractText(makeAssistantEvent(2, 'reply v4', true)), 'reply v4')
  assert.equal(
    extractText({
      type: 'assistant/message',
      data: {
        message: {
          content: [
            { type: 'reasoning', text: 'hidden' },
            { type: 'text', text: 'part1' },
            { type: 'text', text: 'part2' },
          ],
        },
      },
    }),
    'part1\npart2',
  )
  assert.equal(
    extractText({ type: 'tool/call', data: { name: 'read_file', input: { path: 'a.js' } } }),
    '[tool: read_file] {"path":"a.js"}',
  )
  assert.equal(
    extractText({ type: 'tool/call', data: { name: 'bash', arguments: '{\n  "cmd": "ls"\n}' } }),
    '[tool: bash] { "cmd": "ls" }',
  )
  assert.equal(extractText({ type: 'turn/start', data: { turn: 1 } }), '')
  assert.equal(extractText(null), '')
})

test('isUserMessage filters injected sources strictly and accepts user or non-empty sourceless', () => {
  assert.equal(isUserMessage(makeUserEvent(0, 'hi', { kind: 'user' })), true)
  assert.equal(isUserMessage(makeUserEvent(1, 'hi', 'omit')), true)
  assert.equal(isUserMessage(makeUserEvent(2, '   ', 'omit')), false)

  for (const kind of ['system', 'tool', 'subagent', 'plugin', 'model-selection']) {
    assert.equal(isUserMessage(makeUserEvent(3, 'injected', { kind })), false)
  }
  assert.equal(isUserMessage(makeAssistantEvent(4, 'assistant text')), false)
})

test('countUserMessagesAfterFork and splitInheritedAndOwn use inheritedEventCount as sole cut', () => {
  const events = [
    makeUserEvent(0, 'inherited u0'),
    makeAssistantEvent(1, 'inherited a1'),
    makeUserEvent(2, 'own u2'),
    makeUserEvent(3, 'injected', { kind: 'system' }),
    makeUserEvent(4, 'own u4'),
  ]

  assert.equal(countUserMessagesAfterFork(events, 2), 2)
  assert.equal(countUserMessagesAfterFork(events, 0), 3)

  const split = splitInheritedAndOwn(events, 2)
  assert.deepEqual(
    split.inherited.map((e) => e.seq),
    [0, 1],
  )
  assert.deepEqual(
    split.own.map((e) => e.seq),
    [2, 3, 4],
  )

  const noSeq = [{ type: 'user/message' }, { type: 'assistant/message' }, { type: 'user/message' }]
  const byIndex = splitInheritedAndOwn(noSeq, 1)
  assert.equal(byIndex.inherited.length, 1)
  assert.equal(byIndex.own.length, 2)
})

test('foldEvents preserves head and tail with omission marker when exceeding budget', () => {
  const events = []
  for (let i = 0; i < 20; i += 1) {
    const label = `EVENT_${String(i).padStart(2, '0')}_` + 'x'.repeat(40)
    events.push(i % 2 === 0 ? makeUserEvent(i, label) : makeAssistantEvent(i, label, true))
  }

  const smallFit = foldEvents(events.slice(0, 2), 1000, 1500)
  assert.ok(smallFit.includes('[User] EVENT_00_'))
  assert.ok(smallFit.includes('[Assistant] EVENT_01_'))
  assert.ok(!smallFit.includes('omitted'))

  const folded = foldEvents(events, 500, 1500)
  assert.ok(folded.length <= 500, `expected folded length <= 500, got ${folded.length}`)
  assert.ok(folded.includes('[User] EVENT_00_'), 'opening event must survive')
  assert.ok(folded.includes('[Assistant] EVENT_19_'), 'latest event must survive')
  assert.match(folded, /\n---\n\[… omitted \d+ earlier events …\]\n---\n/)
})

// ---------- lineage.mjs ----------

test('isOrdinaryFork, prefixFingerprint, matchesPrefix, and inferParentId handle DSH v4 forks', () => {
  assert.equal(isOrdinaryFork({ isSeeded: true }, 4), true)
  assert.equal(isOrdinaryFork({ parentSession: 'p1', isSeeded: false }, 0), true)
  assert.equal(
    isOrdinaryFork({ origin: 'subagent', parentSession: 'p1', isSeeded: true }, 4),
    false,
  )
  assert.equal(isOrdinaryFork({ isSeeded: false }, 0), false)

  const sharedPrefix = [makeUserEvent(0, 'root q'), makeAssistantEvent(1, 'root a', true)]
  const forkAOwn = makeUserEvent(2, 'fork-A own turn')
  const rootSnap = {
    id: 'root',
    header: { id: 'root', createdAt: 100, isSeeded: false },
    inheritedEventCount: 0,
    events: [...sharedPrefix, makeUserEvent(2, 'root follow-up')],
  }
  const forkASnap = {
    id: 'fork-A',
    header: { id: 'fork-A', createdAt: 200, isSeeded: true },
    inheritedEventCount: 2,
    events: [...sharedPrefix, forkAOwn],
  }
  const forkBSnap = {
    id: 'fork-B',
    header: { id: 'fork-B', createdAt: 300, isSeeded: true },
    inheritedEventCount: 2,
    events: [...sharedPrefix, makeUserEvent(2, 'fork-B own turn')],
  }
  const forkCSnap = {
    id: 'fork-C',
    header: { id: 'fork-C', createdAt: 300, isSeeded: true },
    inheritedEventCount: 3,
    events: [...sharedPrefix, forkAOwn, makeUserEvent(3, 'fork-C grandchild')],
  }
  const subagentSnap = {
    id: 'sub',
    header: { id: 'sub', createdAt: 250, isSeeded: true, origin: 'subagent' },
    inheritedEventCount: 2,
    events: [...sharedPrefix, forkAOwn],
  }

  const fp2 = prefixFingerprint(forkBSnap.events, 2)
  assert.ok(fp2)
  assert.equal(matchesPrefix(rootSnap.events, fp2), true)
  assert.equal(matchesPrefix(forkASnap.events, fp2), true)
  assert.equal(matchesPrefix(sharedPrefix.slice(0, 1), fp2), false)

  const all = [rootSnap, forkASnap, forkBSnap, subagentSnap, forkCSnap]
  // 1) Same-cut siblings: fork-B (cut=2) MUST NOT pick sibling fork-A (cut=2); root (cut=0) wins.
  assert.equal(inferParentId(forkASnap, all), 'root')
  assert.equal(inferParentId(forkBSnap, all), 'root')
  // 2) True fork-of-a-fork: fork-C (cut=3) inherits fork-A's own e2 -> fork-A (cut=2 < 3) wins.
  assert.equal(inferParentId(forkCSnap, all), 'fork-A')
  // Subagent is excluded as target and as candidate.
  assert.equal(inferParentId(subagentSnap, all), undefined)
  assert.equal(
    inferParentId({ id: 'legacy', header: { parentSession: 'explicit-p' }, events: [] }, all),
    'explicit-p',
  )
})

test('inferParent returns explicit four-state outcomes and never auto-attributes ambiguous ties', () => {
  const shared3 = [
    makeUserEvent(0, 'u0'),
    makeAssistantEvent(1, 'a1', true),
    makeUserEvent(2, 'u2'),
  ]
  const rootLate = {
    id: 'root-late',
    header: { id: 'root-late', createdAt: 200, isSeeded: false },
    inheritedEventCount: 0,
    events: shared3,
  }
  const rootEarlyB = {
    id: 'root-b',
    header: { id: 'root-b', createdAt: 100, isSeeded: false },
    inheritedEventCount: 0,
    events: shared3,
  }
  const rootEarlyA = {
    id: 'root-a',
    header: { id: 'root-a', createdAt: 100, isSeeded: false },
    inheritedEventCount: 0,
    events: shared3,
  }
  const midFork = {
    id: 'mid-fork',
    header: { id: 'mid-fork', createdAt: 250, isSeeded: true },
    inheritedEventCount: 2,
    events: shared3,
  }
  const child = {
    id: 'child',
    header: { id: 'child', createdAt: 300, isSeeded: true },
    inheritedEventCount: 3,
    events: [...shared3, makeUserEvent(3, 'own')],
  }

  // Authoritative header parentSession.
  assert.deepEqual(
    inferParent({ id: 'auth', header: { parentSession: 'p-auth' }, events: [] }, []),
    {
      status: 'authoritative',
      parentId: 'p-auth',
      candidates: ['p-auth'],
      reason: 'header_parent_session',
    },
  )

  // Unique highest inheritedEventCount (midFork: 2 < 3) beats roots (0 < 3) -> exact.
  assert.deepEqual(inferParent(child, [rootEarlyA, rootLate, midFork]), {
    status: 'exact',
    parentId: 'mid-fork',
    candidates: ['mid-fork'],
    reason: 'prefix_unique',
  })
  assert.equal(inferParentId(child, [rootEarlyA, rootLate, midFork]), 'mid-fork')

  // Multiple tied top-tier candidates -> ambiguous, parentId MUST be undefined (never auto-attributed).
  assert.deepEqual(inferParent(child, [rootLate, rootEarlyB, rootEarlyA]), {
    status: 'ambiguous',
    parentId: undefined,
    candidates: ['root-a', 'root-b', 'root-late'],
    reason: 'multiple_candidates',
  })
  assert.equal(inferParentId(child, [rootLate, rootEarlyB, rootEarlyA]), undefined)

  // Unknown states distinguish subagent, no inherited events, insufficient events, and no match.
  assert.equal(inferParent(null, []).reason, 'missing_target')
  assert.equal(
    inferParent({ id: 'sub', header: { origin: 'subagent' }, events: [] }, []).reason,
    'subagent_excluded',
  )
  assert.equal(inferParent(rootEarlyA, [rootLate]).reason, 'no_inherited_events')
  assert.equal(
    inferParent(
      { id: 'short', header: { isSeeded: true }, inheritedEventCount: 5, events: shared3 },
      [],
    ).reason,
    'insufficient_events',
  )
  assert.equal(inferParent(child, []).reason, 'no_matching_candidate')
})

test('listSessionSummariesDetailed and getLineage distinguish ambiguous forks, host read errors, missing data, and parentless sessions', async () => {
  const shared = [makeUserEvent(0, 'dup q'), makeAssistantEvent(1, 'dup a', true)]
  const records = [
    { header: { id: 'r-a', createdAt: 100, isSeeded: false } },
    { header: { id: 'r-b', createdAt: 120, isSeeded: false } },
    { header: { id: 'f-ambig', createdAt: 200, isSeeded: true } },
    { header: { id: 'f-orphan', createdAt: 220, isSeeded: true } },
  ]
  const logs = {
    'r-a': { session: records[0].header, inheritedEventCount: 0, events: shared },
    'r-b': { session: records[1].header, inheritedEventCount: 0, events: shared },
    'f-ambig': {
      session: records[2].header,
      inheritedEventCount: 2,
      events: [...shared, makeUserEvent(2, 'ambig own')],
    },
    'f-orphan': {
      session: records[3].header,
      inheritedEventCount: 2,
      events: [
        makeUserEvent(0, 'gone q'),
        makeAssistantEvent(1, 'gone a'),
        makeUserEvent(2, 'own'),
      ],
    },
  }
  let reads = 0
  const ctx = makeQueryCtx(records, logs, (id) => {
    reads += 1
    return logs[id]
  })

  const first = await listSessionSummariesDetailed(ctx)
  assert.equal(first.diagnostics.length, 0)
  const ambig = first.summaries.find((s) => s.id === 'f-ambig')
  assert.equal(ambig?.parentSession, undefined)
  assert.equal(ambig?.lineageStatus, 'ambiguous')
  assert.equal(ambig?.lineageReason, 'multiple_candidates')
  assert.deepEqual(ambig?.lineageCandidates, ['r-a', 'r-b'])

  const orphan = first.summaries.find((s) => s.id === 'f-orphan')
  assert.equal(orphan?.lineageStatus, 'unknown')
  assert.equal(orphan?.lineageReason, 'no_matching_candidate')
  assert.equal(first.summaries.find((s) => s.id === 'r-a')?.lineageReason, 'not_a_fork')

  // Cached repeat preserves ambiguous state without re-reading logs.
  const lineage = await getLineage(ctx, 'f-ambig')
  assert.equal(reads, 4)
  assert.equal(lineage.parent, undefined)
  assert.equal(lineage.lineageStatus, 'ambiguous')
  assert.deepEqual(lineage.lineageCandidates, ['r-a', 'r-b'])

  // Host error vs missing candidate log are distinguished in lineageReason & diagnostics.
  const errCtx = makeQueryCtx(records.slice(0, 3), logs, (id) => {
    if (id === 'r-a') throw new Error('disk EIO')
    return logs[id]
  })
  const errRes = await listSessionSummariesDetailed(errCtx)
  assert.equal(
    errRes.summaries.find((s) => s.id === 'f-ambig')?.lineageReason,
    'candidate_read_failed',
  )
  assert.ok(
    errRes.diagnostics.some(
      (d) => d.code === 'session_read_failed' && d.sessionId === 'r-a' && d.message.includes('EIO'),
    ),
  )

  const missCtx = makeQueryCtx(records.slice(0, 3), logs, (id) =>
    id === 'r-a' ? undefined : logs[id],
  )
  const missRes = await listSessionSummariesDetailed(missCtx)
  assert.equal(
    missRes.summaries.find((s) => s.id === 'f-ambig')?.lineageReason,
    'candidate_missing',
  )
  assert.equal(missRes.diagnostics.length, 0)
})

test('readSessionLogResult and readAuthoritativeTitleResult surface structured diagnostics and distinguish missing from host errors', async () => {
  assert.equal((await readSessionLogResult({}, '')).reason, 'invalid_id')
  assert.equal((await readSessionLogResult({}, 's1')).reason, 'service_unavailable')
  assert.equal((await readAuthoritativeTitleResult({}, 's1')).reason, 'service_unavailable')

  const missingCtx = {
    get(name) {
      if (name === 'sessionQuery') {
        return { readSession: async () => undefined, readTitle: async () => undefined }
      }
      return undefined
    },
  }
  const missLog = await readSessionLogResult(missingCtx, 's-missing')
  assert.equal(missLog.ok, false)
  assert.equal(missLog.reason, 'not_found')
  assert.equal(missLog.diagnostics.length, 0)

  const missTitle = await readAuthoritativeTitleResult(missingCtx, 's-missing')
  assert.equal(missTitle.ok, false)
  assert.equal(missTitle.reason, 'not_found')
  assert.equal(missTitle.diagnostics.length, 0)

  // Query fails, live fallback rescues -> ok: true, source: 'live', diagnostics retains query failure.
  const fallbackCtx = {
    get(name) {
      if (name === 'sessionQuery') {
        return {
          readSession: async () => {
            throw new Error('query boom')
          },
          readTitle: async () => {
            throw new Error('title boom')
          },
        }
      }
      if (name === 'sessionTitle') {
        return { get: () => ({ title: 'Live Title', source: { kind: 'user' } }) }
      }
      return undefined
    },
    sessions: {
      get: (id) => ({ id, header: { id }, inheritedEventCount: 0, events: [] }),
    },
  }
  const rescuedLog = await readSessionLogResult(fallbackCtx, 's1')
  assert.equal(rescuedLog.ok, true)
  assert.equal(rescuedLog.source, 'live')
  assert.equal(rescuedLog.diagnostics[0]?.code, 'session_read_failed')

  const rescuedTitle = await readAuthoritativeTitleResult(fallbackCtx, 's1')
  assert.equal(rescuedTitle.ok, true)
  assert.equal(rescuedTitle.source, 'live')
  assert.equal(rescuedTitle.diagnostics[0]?.code, 'title_read_failed')

  // Query throws with no live fallback -> host_error with diagnostic.
  const failOnlyCtx = {
    get: (name) => (name === 'sessionQuery' ? fallbackCtx.get('sessionQuery') : undefined),
  }
  const failedLog = await readSessionLogResult(failOnlyCtx, 's1')
  assert.equal(failedLog.ok, false)
  assert.equal(failedLog.reason, 'host_error')
  assert.equal(failedLog.diagnostics[0]?.source, 'sessionQuery.readSession')
})

test('listSessionSummaries negatively caches unresolvable orphans until corpus changes or cache clears', async () => {
  const orphanEvents = [makeUserEvent(0, 'lost parent q'), makeAssistantEvent(1, 'lost parent a')]
  const otherEvents = [makeUserEvent(0, 'unrelated q'), makeAssistantEvent(1, 'unrelated a')]
  const records = [
    { header: { id: 'other', createdAt: 100, isSeeded: false } },
    { header: { id: 'orphan', createdAt: 200, isSeeded: true } },
  ]
  const logs = {
    other: { session: records[0].header, inheritedEventCount: 0, events: otherEvents },
    orphan: {
      session: records[1].header,
      inheritedEventCount: 2,
      events: [...orphanEvents, makeUserEvent(2, 'orphan own')],
    },
  }
  let readCount = 0
  const ctx = makeQueryCtx(records, logs, (id) => {
    readCount += 1
    return logs[id]
  })

  const first = await listSessionSummaries(ctx)
  assert.equal(first.find((s) => s.id === 'orphan')?.parentSession, undefined)
  assert.equal(first.find((s) => s.id === 'orphan')?.inheritedEventCount, 2)
  assert.equal(readCount, 2)

  // Second call on unchanged corpus must skip all candidate/orphan log reads.
  const second = await listSessionSummaries(ctx)
  assert.equal(second.find((s) => s.id === 'orphan')?.parentSession, undefined)
  assert.equal(second.find((s) => s.id === 'orphan')?.inheritedEventCount, 2)
  assert.equal(readCount, 2)

  // Explicit cache clear triggers re-evaluation even without corpus changes.
  clearInferenceCache(ctx)
  await listSessionSummaries(ctx)
  assert.equal(readCount, 4)

  // Adding the real parent changes corpusStamp and resolves the orphan automatically.
  const parentHeader = { id: 'real-parent', createdAt: 150, isSeeded: false }
  records.push({ header: parentHeader })
  logs['real-parent'] = { session: parentHeader, inheritedEventCount: 0, events: orphanEvents }
  const third = await listSessionSummaries(ctx)
  assert.equal(third.find((s) => s.id === 'orphan')?.parentSession, 'real-parent')
  assert.ok(readCount > 4)
})

test('listSessionSummaries does not negatively cache when any candidate readSessionLog fails', async () => {
  const shared = [makeUserEvent(0, 'root q'), makeAssistantEvent(1, 'root a', true)]
  const records = [
    { header: { id: 'root', createdAt: 100, isSeeded: false } },
    { header: { id: 'orphan', createdAt: 200, isSeeded: true } },
  ]
  const logs = {
    root: { session: records[0].header, inheritedEventCount: 0, events: shared },
    orphan: {
      session: records[1].header,
      inheritedEventCount: 2,
      events: [...shared, makeUserEvent(2, 'fork own')],
    },
  }
  let failRootRead = true
  const ctx = makeQueryCtx(records, logs, (id) => {
    if (id === 'root' && failRootRead) throw new Error('transient IO error')
    return logs[id]
  })

  // 1st call: root read fails -> parent unresolved, must NOT populate negative cache.
  const first = await listSessionSummaries(ctx)
  assert.equal(first.find((s) => s.id === 'orphan')?.parentSession, undefined)

  // 2nd call on the EXACT SAME session list after root read recovers -> retries and resolves!
  failRootRead = false
  const second = await listSessionSummaries(ctx)
  assert.equal(second.find((s) => s.id === 'orphan')?.parentSession, 'root')
})

test('listSessionSummaries skips inference when a closer candidate read fails instead of picking an older ancestor', async () => {
  const e0 = makeUserEvent(0, 'root q')
  const e1 = makeAssistantEvent(1, 'root a', true)
  const e2 = makeUserEvent(2, 'mid q')
  const records = [
    { header: { id: 'root', createdAt: 100, isSeeded: false } },
    { header: { id: 'mid', createdAt: 200, isSeeded: true } },
    { header: { id: 'child', createdAt: 300, isSeeded: true } },
  ]
  const logs = {
    root: { session: records[0].header, inheritedEventCount: 0, events: [e0, e1, e2] },
    mid: { session: records[1].header, inheritedEventCount: 2, events: [e0, e1, e2] },
    child: {
      session: records[2].header,
      inheritedEventCount: 3,
      events: [e0, e1, e2, makeUserEvent(3, 'child own')],
    },
  }
  let failMidRead = true
  const ctx = makeQueryCtx(records, logs, (id) => {
    if (id === 'mid' && failMidRead) throw new Error('transient mid IO error')
    return logs[id]
  })

  // While mid fails, child must NOT mis-select root and must NOT be negatively cached.
  const first = await listSessionSummaries(ctx)
  assert.equal(first.find((s) => s.id === 'child')?.parentSession, undefined)

  // Once mid recovers on unchanged corpus, child resolves to mid (not root).
  failMidRead = false
  const second = await listSessionSummaries(ctx)
  assert.equal(second.find((s) => s.id === 'child')?.parentSession, 'mid')
})

test('readSessionLog, readAuthoritativeTitle, listSessionSummaries, and getLineage integrate', async () => {
  const shared = [makeUserEvent(0, 'start'), makeAssistantEvent(1, 'ack', true)]
  const mainExtra = makeUserEvent(2, 'main progress')
  const logs = {
    s1: {
      session: { id: 's1', createdAt: 100, isSeeded: false },
      inheritedEventCount: 0,
      events: [...shared, mainExtra, makeAssistantEvent(3, 'main reply', true)],
    },
    s2: {
      session: { id: 's2', createdAt: 200, isSeeded: true },
      inheritedEventCount: 2,
      events: [...shared, makeUserEvent(2, 'fork a')],
    },
    s3: {
      session: { id: 's3', createdAt: 300, isSeeded: true },
      inheritedEventCount: 3,
      events: [...shared, mainExtra, makeUserEvent(3, 'fork b')],
    },
  }
  const records = [
    { header: logs.s1.session },
    { header: logs.s2.session },
    { header: logs.s3.session },
    { header: { id: 'sub1', createdAt: 250, origin: 'subagent', parentSession: 's1' } },
  ]
  const baseQueryCtx = makeQueryCtx(records, logs)
  const ctx = {
    get(name) {
      if (name === 'sessionQuery') {
        return {
          ...baseQueryCtx.get('sessionQuery'),
          async readTitle(id) {
            if (!logs[id]) return undefined
            return { title: `Title ${id}`, source: { kind: 'user' } }
          },
        }
      }
      if (name === 'sessionTitle') {
        return { get: (s) => ({ title: `Live ${s.id}`, source: { kind: 'fallback' } }) }
      }
      return undefined
    },
    sessions: {
      get(id) {
        if (id !== 'live-only') return undefined
        return {
          id,
          header: { id, createdAt: 400 },
          displayTitle: 'MUST_NOT_USE',
          inheritedEventCount: 1,
          snapshotEvents: () => [makeUserEvent(0, 'live')],
        }
      },
    },
  }

  const liveSnap = await readSessionLog(ctx, 'live-only')
  assert.equal(liveSnap?.events.length, 1)
  assert.equal(liveSnap?.inheritedEventCount, 1)

  const liveTitle = await readAuthoritativeTitle(ctx, 'live-only')
  assert.equal(liveTitle?.title, 'Live live-only')

  const noTitleCtx = { sessions: ctx.sessions }
  assert.equal(await readAuthoritativeTitle(noTitleCtx, 'live-only'), undefined)

  const summaries = await listSessionSummaries(ctx)
  assert.deepEqual(
    summaries.map((s) => s.id),
    ['s1', 's2', 's3'],
  )
  assert.equal(summaries.find((s) => s.id === 's2')?.parentSession, 's1')
  assert.equal(summaries.find((s) => s.id === 's3')?.parentSession, 's1')

  const lineage = await getLineage(ctx, 's2', new Map(), 5)
  assert.equal(lineage.isFork, true)
  assert.equal(lineage.parent?.id, 's1')
  assert.deepEqual(
    lineage.siblings.map((s) => s.id),
    ['s3'],
  )
  assert.equal(findParent(summaries, 's2')?.id, 's1')
  assert.equal(findSiblings(summaries, 's2', 1).length, 1)
})

test('buildForkTree attaches isFork, sorts by createdAt, and breaks cycles safely', () => {
  const summaries = [
    { id: 'c2', title: 'C2', parentSession: 'r', createdAt: 300, inheritedEventCount: 2 },
    { id: 'r', title: 'Root', createdAt: 100 },
    { id: 'c1', title: 'C1', parentSession: 'r', createdAt: 200, isSeeded: true },
    { id: 'self', title: 'Self', parentSession: 'self', createdAt: 400 },
    { id: 'cycA', title: 'Cycle A', parentSession: 'cycB', createdAt: 500 },
    { id: 'cycB', title: 'Cycle B', parentSession: 'cycA', createdAt: 600 },
    { id: 'orphan', title: 'Orphan', parentSession: 'missing', createdAt: 700, isSeeded: true },
  ]

  const roots = buildForkTree(summaries)
  assert.deepEqual(
    roots.map((n) => n.id),
    ['r', 'self', 'cycA', 'orphan'],
  )
  assert.equal(roots[0].isFork, false)
  assert.deepEqual(
    roots[0].children.map((n) => [n.id, n.depth, n.isFork]),
    [
      ['c1', 1, true],
      ['c2', 1, true],
    ],
  )
  assert.equal(roots[2].depth, 0)
  assert.deepEqual(
    roots[2].children.map((n) => [n.id, n.depth]),
    [['cycB', 1]],
  )
  assert.equal(roots[3].isFork, true)
})

// ---------- host_utils.mjs ----------

test('readBoundedJson cancels stream immediately past maxBytes and validates plain JSON objects', async () => {
  assert.equal(MAX_REQUEST_BYTES, 64 * 1024)

  const okReq = new Request('http://localhost/test', {
    method: 'POST',
    body: JSON.stringify({ sessionId: 's1' }),
  })
  assert.deepEqual(await readBoundedJson(okReq, 1024), { sessionId: 's1' })

  const emptyReq = new Request('http://localhost/test', { method: 'GET' })
  assert.deepEqual(await readBoundedJson(emptyReq, 1024), {})

  const arrayReq = new Request('http://localhost/test', { method: 'POST', body: '[1,2,3]' })
  assert.equal(await readBoundedJson(arrayReq, 1024), undefined)

  const headerOverReq = {
    headers: new Headers({ 'content-length': '2048' }),
    body: {
      getReader() {
        throw new Error('should not read body when content-length exceeds maxBytes')
      },
    },
  }
  assert.equal(await readBoundedJson(headerOverReq, 1024), undefined)

  let pulls = 0
  let cancelled = false
  const stream = new ReadableStream({
    pull(controller) {
      pulls += 1
      controller.enqueue(new Uint8Array(64).fill(97))
    },
    cancel() {
      cancelled = true
    },
  })
  const overStreamReq = { headers: new Headers(), body: stream }
  const res = await readBoundedJson(overStreamReq, 100)
  assert.equal(res, undefined)
  assert.equal(cancelled, true)
  assert.ok(pulls <= 3, `expected early cancel, got ${pulls} pulls`)
})

test('jsonResponse sets UTF-8 JSON content-type and no-store cache header', async () => {
  const resp = jsonResponse({ ok: true, msg: '你好' }, 201)
  assert.equal(resp.status, 201)
  assert.equal(resp.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.equal(resp.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await resp.json(), { ok: true, msg: '你好' })
})

test('drainOptionalJson accepts empty or valid JSON objects and rejects invalid or oversized bodies', async () => {
  const emptyReq = new Request('http://localhost/x', { method: 'POST' })
  assert.equal(await drainOptionalJson(emptyReq), null)

  const okReq = new Request('http://localhost/x', { method: 'POST', body: '{}' })
  assert.equal(await drainOptionalJson(okReq), null)

  const badJsonReq = new Request('http://localhost/x', { method: 'POST', body: '{broken' })
  const badResp = await drainOptionalJson(badJsonReq)
  assert.equal(badResp?.status, 400)
  assert.deepEqual(await badResp?.json(), {
    ok: false,
    code: 'invalid_request',
    error: '请求体非法',
  })

  const oversizedReq = new Request('http://localhost/x', {
    method: 'POST',
    body: JSON.stringify({ data: 'a'.repeat(200) }),
  })
  const overResp = await drainOptionalJson(oversizedReq, 64)
  assert.equal(overResp?.status, 400)
})

test('registerStreamingRoute mounts POST streaming route, wraps errors to 500, and disposes via effect', async () => {
  const registered = []
  const cleanups = []
  let disposed = 0
  const host = {
    connection: {
      fetch: {
        register(route) {
          registered.push(route)
          return async () => {
            disposed += 1
          }
        },
      },
    },
    effect(fn, label) {
      cleanups.push({ stop: fn(), label })
    },
  }

  registerStreamingRoute(
    host,
    '/api/session-recap/test',
    async (req) => {
      if (req.url.endsWith('/boom')) throw new Error('boom failed')
      return jsonResponse({ ok: true })
    },
    'custom-label',
  )

  assert.equal(registered.length, 1)
  assert.equal(registered[0].path, '/api/session-recap/test')
  assert.deepEqual(registered[0].methods, ['POST'])
  assert.equal(registered[0].requestBody, 'streaming')

  const okRes = await registered[0].fetch(new Request('http://localhost/ok', { method: 'POST' }))
  assert.equal(okRes.status, 200)

  const errRes = await registered[0].fetch(new Request('http://localhost/boom', { method: 'POST' }))
  assert.equal(errRes.status, 500)
  assert.deepEqual(await errRes.json(), {
    ok: false,
    code: 'internal_error',
    error: 'boom failed',
  })

  assert.equal(cleanups[0].label, 'custom-label')
  cleanups[0].stop()
  await new Promise((r) => setImmediate(r))
  assert.equal(disposed, 1)

  // Also works through ctx.inject(['connection'], ...) with default label.
  const injectedCtx = {
    inject(deps, cb) {
      assert.deepEqual(deps, ['connection'])
      cb(host)
    },
  }
  registerStreamingRoute(injectedCtx, '/api/session-recap/injected', () => jsonResponse({ ok: 1 }))
  assert.equal(registered.length, 2)
  assert.equal(cleanups[1].label, 'session-recap: POST /api/session-recap/injected')
})

test('resolveLlmRoute follows config -> header -> projection -> default precedence', () => {
  const session = {
    requestHeader: () => ({
      config: { provider: 'hdr-p', model: 'hdr-m', reasoningEffort: 'low' },
    }),
  }
  const baseCtx = {
    sessions: { get: (id) => (id === 's1' ? session : undefined) },
    get(name) {
      if (name === 'sessionProjections') {
        return {
          stateOf: () => ({
            pending: { provider: 'proj-p', model: 'proj-m' },
            lastUsed: { provider: 'last-p', model: 'last-m' },
          }),
        }
      }
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'def-p', model: 'def-m' }) }
      }
      return undefined
    },
  }

  assert.deepEqual(resolveLlmRoute(baseCtx, 's1', { provider: 'cfg-p', model: 'cfg-m' }), {
    provider: 'cfg-p',
    model: 'cfg-m',
  })
  assert.deepEqual(resolveLlmRoute(baseCtx, 's1', null), {
    provider: 'hdr-p',
    model: 'hdr-m',
    reasoningEffort: 'low',
  })

  session.requestHeader = () => undefined
  assert.deepEqual(resolveLlmRoute(baseCtx, 's1', null), {
    provider: 'proj-p',
    model: 'proj-m',
  })
  assert.deepEqual(resolveLlmRoute(baseCtx, 'unknown', null), {
    provider: 'def-p',
    model: 'def-m',
  })
})

test('streamLlmText assembles text-delta, retries on UNSUPPORTED_REASONING_EFFORT, and surfaces errors', async () => {
  const calls = []
  const ctx = {
    get(name) {
      if (name !== 'llm') return undefined
      return {
        async *stream(req) {
          calls.push(req)
          if (req.reasoningEffort) {
            yield {
              type: 'finish',
              reason: {
                kind: 'error',
                failure: { code: 'UNSUPPORTED_REASONING_EFFORT', message: 'not supported' },
              },
            }
            return
          }
          yield { type: 'text-delta', text: '  Hello ' }
          yield { type: 'text-delta', delta: 'world' }
          yield { type: 'text', text: '!  ' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }

  const out = await streamLlmText(ctx, {
    provider: 'p',
    model: 'm',
    system: 'sys',
    prompt: 'hi',
    maxTokens: 128,
  })
  assert.equal(out, 'Hello world!')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].reasoningEffort, 'off')
  assert.equal('reasoningEffort' in calls[1], false)

  const errCtx = {
    llm: {
      async *stream() {
        yield { type: 'finish', reason: 'error', failure: { message: 'rate limited' } }
      },
    },
  }
  await assert.rejects(
    () => streamLlmText(errCtx, { provider: 'p', model: 'm', prompt: 'hi' }),
    /rate limited/,
  )
})

test('openRecapStore falls back to in-memory Maps and roundtrips through mock KvUnit', async () => {
  const memStore = openRecapStore({})
  await memStore.ready
  await memStore.put('recaps', 's1', { markdown: 'hi' })
  assert.deepEqual(memStore.get('recaps', 's1'), { markdown: 'hi' })
  assert.deepEqual(memStore.entries('recaps'), [['s1', { markdown: 'hi' }]])
  assert.equal(memStore.mapOf('recaps').get('s1')?.markdown, 'hi')
  await memStore.delete('recaps', 's1')
  assert.equal(memStore.get('recaps', 's1'), undefined)
  await memStore.close()

  const harness = makeMockKvHarness({
    recaps: { old: { markdown: 'from disk' } },
    titles: { old: { title: 'kept' } },
  })
  const store1 = openRecapStore(harness.ctx, 'session_recap')
  // Synchronous write before ready resolves must not be clobbered by loadAll.
  store1.put('titles', 'old', { title: 'override' })
  await store1.ready
  assert.deepEqual(harness.getDescriptor(), {
    name: 'session_recap',
    version: 1,
    tables: ['recaps', 'titles', 'lineage'],
    hasGlobal: false,
    layout: 'per-record',
  })
  assert.deepEqual(store1.get('recaps', 'old'), { markdown: 'from disk' })
  assert.deepEqual(store1.get('titles', 'old'), { title: 'override' })

  harness.failNextPut()
  await store1.put('lineage', 's2', { parentId: 's1' })
  assert.deepEqual(store1.get('lineage', 's2'), { parentId: 's1' })

  store1.put('recaps', 's2', { markdown: 'persisted' })
  store1.delete('recaps', 'old')
  await store1.close()
  assert.equal(harness.getClosedCount(), 1)

  const store2 = openRecapStore(harness.ctx, 'session_recap')
  await store2.ready
  assert.equal(store2.get('recaps', 'old'), undefined)
  assert.deepEqual(store2.get('recaps', 's2'), { markdown: 'persisted' })
  assert.deepEqual(store2.get('titles', 'old'), { title: 'override' })
  await store2.close()
})

test('openRecapStore.getDiagnostics distinguishes unavailable backend, open failure, and write failure', async () => {
  const unavailable = openRecapStore({}, 'dom_unavail')
  await unavailable.ready
  const unavailDiag = unavailable.getDiagnostics()
  assert.equal(unavailDiag.mode, 'memory_unavailable')
  assert.equal(unavailDiag.healthy, false)
  assert.equal(unavailDiag.diagnostics[0]?.code, 'storage_unavailable')
  await unavailable.close()

  const brokenStorageCtx = {
    get(name) {
      if (name !== 'storage') return undefined
      return {
        get: () => ({
          kv: {
            open: async () => {
              throw new Error('corrupt index')
            },
          },
        }),
      }
    },
  }
  const openFailed = openRecapStore(brokenStorageCtx, 'dom_broken')
  await openFailed.ready
  const openFailDiag = openFailed.getDiagnostics()
  assert.equal(openFailDiag.mode, 'memory_fallback')
  assert.equal(openFailDiag.healthy, false)
  assert.equal(openFailDiag.diagnostics[0]?.code, 'storage_open_failed')
  assert.match(openFailDiag.diagnostics[0]?.message ?? '', /corrupt index/)
  await openFailed.close()

  const harness = makeMockKvHarness()
  const okStore = openRecapStore(harness.ctx, 'dom_ok')
  await okStore.ready
  assert.equal(okStore.getDiagnostics().mode, 'persistent')
  assert.equal(okStore.getDiagnostics().healthy, true)

  harness.failNextPut()
  await okStore.put('lineage', 's-err', { parentId: 'p1' })
  const afterFail = okStore.getDiagnostics()
  assert.equal(afterFail.healthy, false)
  assert.equal(afterFail.diagnostics[0]?.code, 'storage_write_failed')
  assert.equal(afterFail.diagnostics[0]?.table, 'lineage')
  assert.equal(afterFail.diagnostics[0]?.key, 's-err')
  await okStore.close()
})

test('resolveLlmRouteDetailed captures probe failures while falling back to default model', () => {
  const ctx = {
    sessions: {
      get: () => ({
        requestHeader: () => {
          throw new Error('header unreadable')
        },
      }),
    },
    get(name) {
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => ({ provider: 'def-p', model: 'def-m' }) }
      }
      return undefined
    },
  }
  const res = resolveLlmRouteDetailed(ctx, 's1', null)
  assert.deepEqual(res.route, { provider: 'def-p', model: 'def-m' })
  assert.equal(res.source, 'default')
  assert.equal(res.diagnostics.length, 1)
  assert.equal(res.diagnostics[0].code, 'route_probe_failed')
  assert.equal(res.diagnostics[0].source, 'session.requestHeader')
})

// ---------- time.mjs ----------

test('relativeTime formats zh (default) and en across all ranges', () => {
  const now = 1_700_000_000_000
  assert.equal(relativeTime(now + 5000, now), '刚刚')
  assert.equal(relativeTime(now - 30_000, now), '刚刚')
  assert.equal(relativeTime(now - 5 * 60_000, now), '5 分钟前')
  assert.equal(relativeTime(now - 2 * 3600_000, now), '2 小时前')
  assert.equal(relativeTime(now - 3 * 86400_000, now), '3 天前')

  assert.equal(relativeTime(now + 5000, now, 'en'), 'just now')
  assert.equal(relativeTime(now - 30_000, now, 'en'), 'just now')
  assert.equal(relativeTime(now - 5 * 60_000, now, 'en'), '5m ago')
  assert.equal(relativeTime(now - 2 * 3600_000, now, 'en-US'), '2h ago')
  assert.equal(relativeTime(now - 3 * 86400_000, now, 'en'), '3d ago')
})
