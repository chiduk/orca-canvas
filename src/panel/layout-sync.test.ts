import { assert, test } from 'orca/testing'
import { LAYOUT_SAVE_DEBOUNCE_MS, LAYOUT_WRITE_TIMEOUT_MS, STORAGE_POLL_MS } from '../constants'
import type { Clock } from '../shared/clock'
import { emptyLayout, LAYOUT_KEY, LAYOUT_UNREADABLE_KEY, type CanvasLayout } from '../shared/canvas-model'
import { createLayoutSync, presentKeysOf, type LayoutSyncDeps } from './layout-sync'
import type { LayoutStatus } from './store'

type Timer = { at: number; fn: () => void; id: number }

function fakeClock(): Clock & { advance(ms: number): Promise<void> } {
  let now = 1_000_000
  let seq = 0
  let timers: Timer[] = []
  return {
    now: () => now,
    setTimeout(fn, ms) {
      seq += 1
      timers.push({ at: now + ms, fn, id: seq })
      return seq
    },
    clearTimeout(handle) {
      timers = timers.filter((t) => t.id !== handle)
    },
    async advance(ms) {
      const end = now + ms
      for (;;) {
        await settle()
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0]
        if (!due) break
        timers = timers.filter((t) => t !== due)
        now = due.at
        due.fn()
      }
      now = end
      await settle()
    }
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve()
}

function fakeStorage(initial: Record<string, unknown> = {}, opts: { failGet?: string; failSet?: string; noEvents?: boolean } = {}) {
  const data = new Map<string, unknown>(Object.entries(initial))
  const listeners = new Set<(change: { key: string }) => void>()
  const writes: { key: string; value: unknown }[] = []
  const storage: LayoutSyncDeps['storage'] = {
    async get(key) {
      if (opts.failGet) throw Object.assign(new Error('get failed'), { code: opts.failGet })
      return data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : null
    },
    async set(key, value) {
      if (opts.failSet) throw Object.assign(new Error('set failed'), { code: opts.failSet })
      writes.push({ key, value })
      data.set(key, JSON.parse(JSON.stringify(value)))
      for (const listener of listeners) listener({ key })
    }
  }
  if (!opts.noEvents) {
    storage.onDidChange = (listener) => {
      listeners.add(listener)
      return { dispose: () => void listeners.delete(listener) }
    }
  }
  /** Another window writes the value. */
  function remoteWrite(value: unknown): void {
    data.set(LAYOUT_KEY, value)
    for (const listener of listeners) listener({ key: LAYOUT_KEY })
  }
  return { storage, data, writes, remoteWrite }
}

function setup(store: ReturnType<typeof fakeStorage>, extra: Partial<LayoutSyncDeps> = {}) {
  const clock = fakeClock()
  const remotes: CanvasLayout[] = []
  const statuses: LayoutStatus[] = []
  const sync = createLayoutSync({
    storage: store.storage,
    clock,
    writerId: 'p-mine',
    onRemote: (layout) => remotes.push(layout),
    onStatus: (status) => statuses.push(status),
    presentKeys: () => null,
    visible: () => true,
    ...extra
  })
  return { sync, clock, remotes, statuses, last: () => statuses[statuses.length - 1] }
}

function layoutAt(x: number, writerId = 'p-mine'): CanvasLayout {
  return {
    ...emptyLayout(writerId),
    updatedAt: 5,
    projects: [{ hostId: 'local', projectId: 'a', x, y: 40, groupId: null, lastSeenAt: 1 }]
  }
}

test('I5: a newer layout is never written', async () => {
  const store = fakeStorage({ [LAYOUT_KEY]: { ...layoutAt(10, 'p-other'), schemaVersion: 2 } })
  const t = setup(store)
  const layout = await t.sync.load()
  assert.equal(layout.projects[0].x, 10)
  assert.deepEqual(t.last(), { mode: 'readonly', reason: 'newer', saveError: false })
  t.sync.save(layoutAt(99), 'now')
  t.sync.save(layoutAt(98), 'debounced')
  t.sync.retry()
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 3)
  assert.equal(store.writes.length, 0)
})

test('a newer unreadable value is not moved either', async () => {
  const store = fakeStorage({ [LAYOUT_KEY]: { schemaVersion: 9, projects: 'later' } })
  const t = setup(store)
  await t.sync.load()
  assert.equal(t.last().mode, 'readonly')
  assert.equal(store.writes.length, 0)
})

test('debounced saves collapse into one write', async () => {
  const store = fakeStorage()
  const t = setup(store)
  await t.sync.load()
  for (let x = 10; x < 15; x += 1) t.sync.save(layoutAt(x), 'debounced')
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS - 1)
  assert.equal(store.writes.length, 0)
  await t.clock.advance(1)
  assert.equal(store.writes.length, 1)
  const written = store.writes[0].value as CanvasLayout
  assert.equal(written.projects[0].x, 14)
  assert.equal(written.writerId, 'p-mine')
  assert.equal(written.updatedAt, t.clock.now())
  // 'now' cancels a pending debounce and writes at once.
  t.sync.save(layoutAt(20), 'debounced')
  t.sync.save(layoutAt(21), 'now')
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.deepEqual(store.writes.map((w) => (w.value as CanvasLayout).projects[0].x), [14, 21])
})

test('a remote write is adopted, our own echo ignored', async () => {
  const store = fakeStorage()
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(30), 'now')
  await t.clock.advance(0)
  assert.equal(store.writes.length, 1)
  assert.equal(t.remotes.length, 0)

  t.sync.save(layoutAt(31), 'debounced')
  store.remoteWrite(layoutAt(77, 'p-other'))
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(t.remotes.length, 1)
  assert.equal(t.remotes[0].projects[0].x, 77)
  // Last write wins: our pending debounced write was dropped.
  assert.equal(store.writes.length, 1)
})

test('no write while held; the remote layout is delivered before the gesture commits', async () => {
  const store = fakeStorage()
  const t = setup(store)
  await t.sync.load()
  t.sync.hold()
  t.sync.save(layoutAt(40), 'now')
  store.remoteWrite(layoutAt(88, 'p-other'))
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(store.writes.length, 0)
  assert.equal(t.remotes.length, 0)

  const order: string[] = []
  const originalLength = t.remotes.length
  t.sync.release()
  order.push(t.remotes.length > originalLength ? 'remote' : 'none')
  // The caller commits its gesture on top of the adopted layout.
  t.sync.save(layoutAt(41), 'now')
  order.push('commit')
  await t.clock.advance(0)
  assert.deepEqual(order, ['remote', 'commit'])
  assert.equal(t.remotes[0].projects[0].x, 88)
  assert.deepEqual(store.writes.map((w) => (w.value as CanvasLayout).projects[0].x), [41])
})

test('release performs the latest pending save', async () => {
  const store = fakeStorage()
  const t = setup(store)
  await t.sync.load()
  t.sync.hold()
  t.sync.save(layoutAt(1), 'debounced')
  t.sync.save(layoutAt(2), 'debounced')
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(store.writes.length, 0)
  t.sync.release()
  await t.clock.advance(0)
  assert.deepEqual(store.writes.map((w) => (w.value as CanvasLayout).projects[0].x), [2])
})

test('an unreadable value is moved, not dropped', async () => {
  const store = fakeStorage({ [LAYOUT_KEY]: 'garbage' })
  const t = setup(store)
  const layout = await t.sync.load()
  assert.deepEqual(layout.projects, [])
  assert.equal(store.data.get(LAYOUT_UNREADABLE_KEY), 'garbage')
  assert.equal(t.last().mode, 'ok')
  // A second unreadable value does not replace the first one kept.
  const again = fakeStorage({ [LAYOUT_KEY]: 'second', [LAYOUT_UNREADABLE_KEY]: 'first' })
  await setup(again).sync.load()
  assert.equal(again.data.get(LAYOUT_UNREADABLE_KEY), 'first')
  assert.equal(again.writes.length, 0)
})

test('a failed load never writes', async () => {
  const store = fakeStorage({ [LAYOUT_KEY]: layoutAt(5) }, { failGet: 'unavailable' })
  const t = setup(store)
  await t.sync.load()
  assert.deepEqual(t.last(), { mode: 'memory', reason: 'load_failed', saveError: false })
  t.sync.save(layoutAt(6), 'now')
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(store.writes.length, 0)

  const denied = fakeStorage({}, { failGet: 'capability_denied' })
  const d = setup(denied)
  await d.sync.load()
  assert.deepEqual(d.last(), { mode: 'memory', reason: 'not_granted', saveError: false })
})

test('a failed write keeps the layout dirty and retry writes it again', async () => {
  const store = fakeStorage()
  let fail = true
  const original = store.storage.set
  store.storage.set = async (key, value) => {
    if (fail) throw Object.assign(new Error('nope'), { code: 'unavailable' })
    return original(key, value)
  }
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(50), 'now')
  await t.clock.advance(0)
  assert.equal(t.last().saveError, true)
  fail = false
  t.sync.retry()
  await t.clock.advance(0)
  assert.deepEqual(store.writes.map((w) => (w.value as CanvasLayout).projects[0].x), [50])
  assert.equal(t.last().saveError, false)
})

test('too large to save switches to memory; nothing is written', async () => {
  const store = fakeStorage()
  const big: CanvasLayout = {
    ...emptyLayout('p-mine'),
    projects: Array.from({ length: 3000 }, (_, i) => ({
      hostId: 'local', projectId: `project-${i}-${'x'.repeat(40)}`, x: 4, y: 4, groupId: null, lastSeenAt: i
    }))
  }
  const t = setup(store, { presentKeys: () => null })
  await t.sync.load()
  t.sync.save(big, 'now')
  await t.clock.advance(0)
  assert.deepEqual(t.last(), { mode: 'memory', reason: 'too_large', saveError: false })
  assert.equal(store.writes.length, 0)
})

test('polling stands in when onDidChange is missing', async () => {
  const store = fakeStorage({}, { noEvents: true })
  const t = setup(store)
  await t.sync.load()
  store.data.set(LAYOUT_KEY, layoutAt(66, 'p-other'))
  await t.clock.advance(STORAGE_POLL_MS)
  assert.equal(t.remotes.length, 1)
  assert.equal(t.remotes[0].projects[0].x, 66)
  await t.clock.advance(STORAGE_POLL_MS * 3)
  assert.equal(t.remotes.length, 1)
  t.sync.dispose()
})

// --- fix pass 1 -------------------------------------------------------------------------------

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('W1: an older write that fails after a newer one was issued does not come back', async () => {
  const store = fakeStorage()
  const original = store.storage.set
  const first = deferred()
  let calls = 0
  store.storage.set = async (key, value) => {
    calls += 1
    if (calls === 1) {
      await first.promise // A is slow, then fails
      throw Object.assign(new Error('nope'), { code: 'unavailable' })
    }
    return original(key, value)
  }
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(1), 'now') // A, in flight
  await t.clock.advance(0)
  t.sync.save(layoutAt(2), 'now') // B, queued behind A
  await t.clock.advance(0)
  assert.equal(calls, 1, 'one write in flight at a time')
  first.resolve()
  await t.clock.advance(0)
  assert.equal(calls, 2)
  assert.equal((store.data.get(LAYOUT_KEY) as CanvasLayout).projects[0].x, 2)
  // Nothing is left to write: a retry does not bring A back.
  t.sync.retry()
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(calls, 2)
  assert.equal((store.data.get(LAYOUT_KEY) as CanvasLayout).projects[0].x, 2)
})

test('W2: an edit made while the load failed is not written after a successful retry', async () => {
  const store = fakeStorage({ [LAYOUT_KEY]: layoutAt(500, 'p-other') })
  const original = store.storage.get
  let failGet = true
  store.storage.get = async (key) => {
    if (failGet) throw Object.assign(new Error('nope'), { code: 'unavailable' })
    return original(key)
  }
  const t = setup(store)
  await t.sync.load()
  assert.equal(t.last().reason, 'load_failed')
  t.sync.save(layoutAt(1), 'now')
  t.sync.save(layoutAt(2), 'debounced')
  failGet = false
  t.sync.retry()
  await t.clock.advance(0)
  assert.equal(t.last().mode, 'ok')
  assert.equal(t.remotes[t.remotes.length - 1].projects[0].x, 500)
  t.sync.hold()
  t.sync.release()
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(store.writes.length, 0)
  assert.equal((store.data.get(LAYOUT_KEY) as CanvasLayout).projects[0].x, 500)
})

test('a remote read that overlaps one of our writes is read again, not adopted', async () => {
  const store = fakeStorage()
  const t = setup(store)
  await t.sync.load()
  const original = store.storage.get
  const gate = deferred()
  let gets = 0
  store.storage.get = async (key) => {
    gets += 1
    const value = await original(key) // the value before our write
    if (gets === 1) await gate.promise
    return value
  }
  store.remoteWrite(layoutAt(77, 'p-other')) // starts a remote read
  await t.clock.advance(0)
  t.sync.save(layoutAt(5), 'now') // our write lands while that read is pending
  await t.clock.advance(0)
  gate.resolve()
  await t.clock.advance(0)
  // The stale 77 read was discarded; the re-read sees our own write (an echo) and adopts nothing.
  assert.ok(gets >= 2)
  assert.equal(t.remotes.length, 0)
  assert.equal((store.data.get(LAYOUT_KEY) as CanvasLayout).projects[0].x, 5)
})

test('CRITICAL: a truncated or failed snapshot never lets the size guard drop projects', async () => {
  const orphans: CanvasLayout = {
    ...emptyLayout('p-mine'),
    projects: Array.from({ length: 3000 }, (_, i) => ({
      hostId: 'local', projectId: `project-${i}-${'x'.repeat(40)}`, x: 4, y: 4, groupId: null, lastSeenAt: i
    }))
  }
  const projects = new Map([[`local\nproject-0-${'x'.repeat(40)}`, {} as never]])
  const base = { features: { projects: true } as never, projects }
  const snapshot = { phase: 'ok' as const, fetchedAt: 1, truncated: false, error: null, delayed: false }
  assert.equal(presentKeysOf({ ...base, snapshot: { ...snapshot, fetchedAt: null } }), null)
  assert.equal(presentKeysOf({ ...base, snapshot: { ...snapshot, truncated: true } }), null)
  assert.equal(presentKeysOf({ ...base, features: { projects: false } as never, snapshot }), null)
  assert.equal(presentKeysOf({ ...base, snapshot })?.size, 1)

  // Truncated: the oversized layout is not trimmed and nothing is written.
  const store = fakeStorage()
  const t = setup(store, { presentKeys: () => presentKeysOf({ ...base, snapshot: { ...snapshot, truncated: true } }) })
  await t.sync.load()
  t.sync.save(orphans, 'now')
  await t.clock.advance(0)
  assert.equal(store.writes.length, 0)
  assert.deepEqual(t.last(), { mode: 'memory', reason: 'too_large', saveError: false })
})

// --- fix pass 2 -------------------------------------------------------------------------------

/** set() waits for `gate` before it lands, so a write stays in flight. */
function slowFirstSet(store: ReturnType<typeof fakeStorage>) {
  const original = store.storage.set
  const gate = deferred()
  let calls = 0
  store.storage.set = async (key, value) => {
    calls += 1
    if (calls === 1) await gate.promise
    return original(key, value)
  }
  return { gate, calls: () => calls }
}

test('W3: a poll while our write is in flight adopts nothing', async () => {
  const store = fakeStorage({ [LAYOUT_KEY]: layoutAt(77, 'p-other') }, { noEvents: true })
  const slow = slowFirstSet(store)
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(5), 'now')
  await t.clock.advance(STORAGE_POLL_MS) // the poll reads 77 while our write is pending
  assert.equal(t.remotes.length, 0)
  slow.gate.resolve()
  await t.clock.advance(STORAGE_POLL_MS * 2)
  assert.equal(t.remotes.length, 0)
  assert.equal((store.data.get(LAYOUT_KEY) as CanvasLayout).projects[0].x, 5)
  t.sync.dispose()
})

test('W3: a change event while our write is in flight adopts nothing', async () => {
  const store = fakeStorage()
  const slow = slowFirstSet(store)
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(5), 'now')
  await t.clock.advance(0)
  store.remoteWrite(layoutAt(77, 'p-other')) // lands before ours does
  await t.clock.advance(0)
  assert.equal(t.remotes.length, 0)
  slow.gate.resolve()
  await t.clock.advance(0)
  // Ours landed last: the re-read sees our own echo.
  assert.equal(t.remotes.length, 0)
  assert.equal((store.data.get(LAYOUT_KEY) as CanvasLayout).projects[0].x, 5)
})

test('I5: a write that never settles fails after LAYOUT_WRITE_TIMEOUT_MS and the next one goes out', async () => {
  const store = fakeStorage()
  const original = store.storage.set
  let calls = 0
  store.storage.set = (key, value) => {
    calls += 1
    if (calls === 1) return new Promise<void>(() => {}) // never settles
    return original(key, value)
  }
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(1), 'now')
  await t.clock.advance(LAYOUT_WRITE_TIMEOUT_MS - 1)
  assert.equal(t.last().saveError, false)
  t.sync.save(layoutAt(2), 'now') // queued behind the hung write
  await t.clock.advance(1)
  assert.equal(calls, 2, 'single flight went on after the timeout')
  assert.deepEqual(store.writes.map((w) => (w.value as CanvasLayout).projects[0].x), [2])
  assert.equal(t.last().saveError, false)

  // Alone, a hung write shows the save error and keeps the layout for Retry.
  const lone = fakeStorage()
  const loneOriginal = lone.storage.set
  let loneCalls = 0
  lone.storage.set = (key, value) => {
    loneCalls += 1
    return loneCalls === 1 ? new Promise<void>(() => {}) : loneOriginal(key, value)
  }
  const u = setup(lone)
  await u.sync.load()
  u.sync.save(layoutAt(9), 'now')
  await u.clock.advance(LAYOUT_WRITE_TIMEOUT_MS)
  assert.equal(u.last().saveError, true)
  u.sync.retry()
  await u.clock.advance(0)
  assert.deepEqual(lone.writes.map((w) => (w.value as CanvasLayout).projects[0].x), [9])
})

// --- fix pass 3 -------------------------------------------------------------------------------

test('W-1: polling after a write that never settles adopts nothing; retry writes', async () => {
  const store = fakeStorage({ [LAYOUT_KEY]: layoutAt(77, 'p-other') }, { noEvents: true })
  const original = store.storage.set
  let calls = 0
  store.storage.set = (key, value) => {
    calls += 1
    return calls === 1 ? new Promise<void>(() => {}) : original(key, value)
  }
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(5), 'now')
  await t.clock.advance(LAYOUT_WRITE_TIMEOUT_MS + STORAGE_POLL_MS * 3)
  assert.equal(t.remotes.length, 0)
  assert.equal(t.last().saveError, true)
  t.sync.retry()
  await t.clock.advance(0)
  assert.deepEqual(store.writes.map((w) => (w.value as CanvasLayout).projects[0].x), [5])
  await t.clock.advance(STORAGE_POLL_MS * 3)
  assert.equal(t.remotes.length, 0)
  t.sync.dispose()
})

test('W-1: polling after a write that rejects adopts nothing; retry writes', async () => {
  const store = fakeStorage({ [LAYOUT_KEY]: layoutAt(77, 'p-other') }, { noEvents: true })
  const original = store.storage.set
  let calls = 0
  store.storage.set = async (key, value) => {
    calls += 1
    if (calls === 1) throw Object.assign(new Error('nope'), { code: 'unavailable' })
    return original(key, value)
  }
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(5), 'now')
  await t.clock.advance(STORAGE_POLL_MS * 3)
  assert.equal(t.remotes.length, 0)
  assert.equal(t.last().saveError, true)
  t.sync.retry()
  await t.clock.advance(0)
  assert.deepEqual(store.writes.map((w) => (w.value as CanvasLayout).projects[0].x), [5])
  assert.equal(t.last().saveError, false)
  t.sync.dispose()
})

test('W-2: a set that throws synchronously is a failed write; the next save writes', async () => {
  const store = fakeStorage()
  const original = store.storage.set
  let calls = 0
  store.storage.set = (key, value) => {
    calls += 1
    if (calls === 1) throw Object.assign(new Error('sync throw'), { code: 'action_failed' })
    return original(key, value)
  }
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(1), 'now')
  await t.clock.advance(0)
  assert.equal(t.last().saveError, true)
  t.sync.save(layoutAt(2), 'now')
  await t.clock.advance(0)
  assert.equal(calls, 2, 'the single flight was released')
  assert.deepEqual(store.writes.map((w) => (w.value as CanvasLayout).projects[0].x), [2])
  assert.equal(t.last().saveError, false)
})

test('I-1: a remote value present when our hung write gives up is read again and adopted', async () => {
  const store = fakeStorage()
  store.storage.set = () => new Promise<void>(() => {}) // our write never lands
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(5), 'now')
  await t.clock.advance(0)
  store.remoteWrite(layoutAt(77, 'p-other')) // one change event, while our write is in flight
  await t.clock.advance(0)
  assert.equal(t.remotes.length, 0, 'not adopted while our write is in flight')
  await t.clock.advance(LAYOUT_WRITE_TIMEOUT_MS)
  // After the write gave up, the re-read finds 77 still stored: that is the layout now.
  assert.equal(t.remotes.length, 1)
  assert.equal(t.remotes[0].projects[0].x, 77)
})

test('W-A: a save during the move of an unreadable value waits; a failed move never lets it overwrite', async () => {
  const store = fakeStorage()
  const t = setup(store)
  await t.sync.load()
  // Hold the read of canvas.v1.unreadable open, then fail it.
  const originalGet = store.storage.get
  let failKeep: (() => void) | null = null
  store.storage.get = (key) =>
    key === LAYOUT_UNREADABLE_KEY
      ? new Promise((_, reject) => {
          failKeep = () => reject(Object.assign(new Error('get failed'), { code: 'unavailable' }))
        })
      : originalGet(key)
  store.remoteWrite('garbage')
  await t.clock.advance(0)
  assert.equal(failKeep !== null, true, 'the unreadable value is being moved')
  t.sync.save(layoutAt(9), 'now')
  await t.clock.advance(0)
  assert.equal(store.writes.length, 0, 'no write while the unreadable value is being moved')
  failKeep!()
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(store.data.get(LAYOUT_KEY), 'garbage', 'the unreadable value is not overwritten')
  assert.equal(store.writes.length, 0)
  assert.deepEqual(t.last(), { mode: 'memory', reason: 'load_failed', saveError: false })
})

test('W-A: once the unreadable value is moved, a save made meanwhile follows last-write-wins', async () => {
  const store = fakeStorage()
  const t = setup(store)
  await t.sync.load()
  const originalGet = store.storage.get
  let finishKeep: (() => void) | null = null
  store.storage.get = (key) =>
    key === LAYOUT_UNREADABLE_KEY
      ? new Promise((resolve) => {
          finishKeep = () => resolve(null)
        })
      : originalGet(key)
  store.remoteWrite('garbage')
  await t.clock.advance(0)
  t.sync.save(layoutAt(9), 'now')
  await t.clock.advance(0)
  assert.equal(store.writes.length, 0)
  finishKeep!()
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(store.data.get(LAYOUT_UNREADABLE_KEY), 'garbage', 'moved, not dropped')
  assert.equal(t.last().mode, 'ok')
  // The remote (unreadable → empty) value was adopted after our save was made: it wins.
  assert.equal(t.remotes.length, 1)
  assert.deepEqual(t.remotes[0].projects, [])
  assert.deepEqual(
    store.writes.map((w) => w.key),
    [LAYOUT_UNREADABLE_KEY]
  )
})

/** The first set() hangs; land() later completes it in storage, as a host that finishes it late. */
function hangFirstSet(store: ReturnType<typeof fakeStorage>) {
  const original = store.storage.set
  let calls = 0
  let pending: (() => Promise<void>) | null = null
  store.storage.set = (key, value) => {
    calls += 1
    if (calls === 1) {
      return new Promise<void>((resolve) => {
        pending = async () => {
          await original(key, value)
          resolve()
        }
      })
    }
    return original(key, value)
  }
  return {
    land: async () => {
      assert.equal(pending !== null, true, 'the first write is pending')
      await pending!()
    }
  }
}

const xOf = (value: unknown): number => (value as CanvasLayout).projects[0]?.x ?? -1

test('W-B: a timed-out write that lands after a newer one is overwritten again', async () => {
  const store = fakeStorage()
  const hung = hangFirstSet(store)
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(1), 'now')
  await t.clock.advance(LAYOUT_WRITE_TIMEOUT_MS)
  t.sync.save(layoutAt(2), 'now')
  await t.clock.advance(0)
  assert.equal(xOf(store.data.get(LAYOUT_KEY)), 2)
  await hung.land()
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(xOf(store.data.get(LAYOUT_KEY)), 2, 'the newer layout is back in storage')
  assert.equal(t.remotes.length, 0)
  assert.equal(t.last().saveError, false)
})

test('W-B: a timed-out write that lands after an adopted remote value restores the remote value', async () => {
  const store = fakeStorage()
  const hung = hangFirstSet(store)
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(5), 'now')
  await t.clock.advance(LAYOUT_WRITE_TIMEOUT_MS)
  store.remoteWrite(layoutAt(77, 'p-other'))
  await t.clock.advance(0)
  assert.equal(t.remotes.length, 1)
  await hung.land()
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(xOf(store.data.get(LAYOUT_KEY)), 77, 'storage matches the screen again')
  assert.equal(t.remotes.length, 1, 'nothing else is adopted')
})

test('W-B: with polling, a late landing after a newer write is overwritten again', async () => {
  const store = fakeStorage({}, { noEvents: true })
  const hung = hangFirstSet(store)
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(1), 'now')
  await t.clock.advance(LAYOUT_WRITE_TIMEOUT_MS)
  t.sync.save(layoutAt(2), 'now')
  await t.clock.advance(0)
  await hung.land()
  await t.clock.advance(STORAGE_POLL_MS * 3)
  assert.equal(xOf(store.data.get(LAYOUT_KEY)), 2)
  assert.equal(t.remotes.length, 0)
})

test('W-B: a late landing with nothing newer leaves that layout and clears the save error', async () => {
  const store = fakeStorage()
  const hung = hangFirstSet(store)
  const t = setup(store)
  await t.sync.load()
  t.sync.save(layoutAt(1), 'now')
  await t.clock.advance(LAYOUT_WRITE_TIMEOUT_MS)
  assert.equal(t.last().saveError, true)
  await hung.land()
  await t.clock.advance(LAYOUT_SAVE_DEBOUNCE_MS * 2)
  assert.equal(xOf(store.data.get(LAYOUT_KEY)), 1)
  assert.equal(t.last().saveError, false)
  assert.equal(t.remotes.length, 0)
})
