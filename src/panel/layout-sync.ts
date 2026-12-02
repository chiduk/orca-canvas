// Layout storage: read, write and multi-window sync of `canvas.v1` (design §9, SRS §5.2–§5.4).
// DOM-free and host-free: everything arrives through LayoutSyncDeps so it runs under test.
// The panel is the only writer; the worker never calls storage.
import { LAYOUT_SAVE_DEBOUNCE_MS, LAYOUT_WRITE_TIMEOUT_MS, STORAGE_POLL_MS } from '../constants'
import type { Clock } from '../shared/clock'
import {
  emptyLayout,
  fitLayout,
  LAYOUT_KEY,
  LAYOUT_UNREADABLE_KEY,
  readLayout,
  type CanvasLayout,
  type LayoutRead
} from '../shared/canvas-model'
import type { LayoutStatus, PanelState } from './store'

/** The keys the size guard may treat as present (fitLayout contract): only from a complete
 *  snapshot — fetched, not truncated, project.list available. Otherwise null, so nothing is
 *  dropped for being missing from a list that was cut short (I6). */
export function presentKeysOf(
  state: Pick<PanelState, 'snapshot' | 'features' | 'projects'>
): ReadonlySet<string> | null {
  const complete =
    state.snapshot.fetchedAt !== null && !state.snapshot.truncated && state.features.projects
  return complete ? new Set(state.projects.keys()) : null
}

export type LayoutSyncDeps = {
  storage: {
    get(key: string): Promise<unknown>
    set(key: string, value: unknown): Promise<void>
    onDidChange?: (listener: (change: { key: string }) => void) => { dispose(): void }
  }
  clock: Clock
  /** 'p-' + 8 hex, made at panel start */
  writerId: string
  /** a layout written elsewhere, to adopt whole */
  onRemote(layout: CanvasLayout): void
  onStatus(status: LayoutStatus): void
  /** for the size guard; null before a snapshot */
  presentKeys(): ReadonlySet<string> | null
  /** document visible (polling only) */
  visible(): boolean
}
export type LayoutSync = {
  load(): Promise<CanvasLayout>
  save(layout: CanvasLayout, when: 'now' | 'debounced'): void
  hold(): void
  release(): void
  retry(): void
  dispose(): void
}

function codeOf(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

function stampOf(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null) return JSON.stringify(raw ?? null)
  const value = raw as Record<string, unknown>
  return `${String(value.writerId)}\n${String(value.updatedAt)}`
}

export function createLayoutSync(deps: LayoutSyncDeps): LayoutSync {
  const { storage, clock, writerId } = deps
  let status: LayoutStatus = { mode: 'loading', reason: null, saveError: false }
  /** The latest layout that still has to be written. */
  let dirty: CanvasLayout | null = null
  /** Rises each time `dirty` is set, so a failed write never restores over a newer layout (W1). */
  let dirtyVersion = 0
  /** One write in flight at a time; the latest dirty layout follows it. */
  let writing = false
  /** Rises with each write issued; a remote read that saw one start is read again (race). */
  let localWrites = 0
  /** Settles (never rejects) when the write in flight finishes or times out. */
  let currentWrite: Promise<void> | null = null
  let debounce: unknown = null
  let held = false
  let heldRemote: CanvasLayout | null = null
  let lastStamp: string | null = null
  let subscription: { dispose(): void } | null = null
  let pollTimer: unknown = null
  let watching = false
  let disposed = false
  /** W-A: an unreadable remote value is being moved to canvas.v1.unreadable; nothing is written
   *  over canvas.v1 until that has finished (or failed, which leaves writing off). */
  let adopting = false
  /** W-B: the layout storage should hold — the last one we wrote successfully, loaded or
   *  adopted — with its stamp. */
  let known: { layout: CanvasLayout; stamp: string } | null = null
  /** W-B: stamps of our writes that timed out; the host may still complete them later. */
  const abandoned = new Set<string>()
  const ABANDONED_MAX = 32

  function setStatus(next: LayoutStatus): void {
    if (
      next.mode === status.mode &&
      next.reason === status.reason &&
      next.saveError === status.saveError
    ) {
      return
    }
    status = next
    deps.onStatus(status)
  }

  function canWrite(): boolean {
    return status.mode === 'ok' || (status.mode === 'memory' && status.reason === 'too_large')
  }

  function cancelDebounce(): void {
    if (debounce !== null) clock.clearTimeout(debounce)
    debounce = null
  }

  /** Never overwrite what could not be read: the raw value goes to canvas.v1.unreadable once. */
  async function keepUnreadable(raw: unknown): Promise<void> {
    if ((await storage.get(LAYOUT_UNREADABLE_KEY)) === null) {
      await storage.set(LAYOUT_UNREADABLE_KEY, raw)
    }
  }

  function statusFor(read: LayoutRead): LayoutStatus {
    return read.kind === 'newer'
      ? { mode: 'readonly', reason: 'newer', saveError: false }
      : { mode: 'ok', reason: null, saveError: false }
  }

  /** I5: a write that has not settled after LAYOUT_WRITE_TIMEOUT_MS counts as failed, so the
   *  single flight goes on; whatever the late answer is, it is ignored. */
  function withTimeout(write: Promise<void>): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = clock.setTimeout(() => {
        reject(Object.assign(new Error('layout write timed out'), { code: 'timeout' }))
      }, LAYOUT_WRITE_TIMEOUT_MS)
      write.then(
        () => {
          clock.clearTimeout(timer)
          resolve()
        },
        (error: unknown) => {
          clock.clearTimeout(timer)
          reject(error)
        }
      )
    })
  }

  function markDirty(layout: CanvasLayout): void {
    dirty = layout
    dirtyVersion += 1
  }

  async function write(): Promise<void> {
    if (disposed || held || writing || adopting || dirty === null || !canWrite()) return
    const fitted = fitLayout(dirty, deps.presentKeys())
    if (!fitted.fits) {
      setStatus({ mode: 'memory', reason: 'too_large', saveError: false })
      return
    }
    const layout = dirty
    const version = dirtyVersion
    const stamped: CanvasLayout = { ...fitted.layout, updatedAt: clock.now(), writerId }
    dirty = null
    // W-1 (fix pass 3): the stamp seen before this write comes back if the write fails, so the
    // poll does not take the unchanged stored value for a new remote one.
    const previousStamp = lastStamp
    const ourStamp = stampOf(stamped)
    lastStamp = ourStamp
    writing = true
    localWrites += 1
    // W-2: a set() that throws synchronously becomes a rejected attempt, handled below.
    const attempt = withTimeout(Promise.resolve().then(() => storage.set(LAYOUT_KEY, stamped)))
    currentWrite = attempt.then(
      () => undefined,
      () => undefined
    )
    try {
      await attempt
      known = { layout: stamped, stamp: ourStamp }
      // W-A: only a writable state clears to ok; load_failed / not_granted / readonly stay.
      if (canWrite()) {
        setStatus({ mode: 'ok', reason: null, saveError: false })
      }
    } catch (error) {
      // W1: restore only when nothing newer was queued while this write was in flight.
      if (dirtyVersion === version) dirty = layout
      // Still our stamp: nothing was read since. A late landing of this write is recognised by
      // its stamp (W-B, lateLanding), so restoring the previous stamp is safe.
      if (lastStamp === ourStamp) lastStamp = previousStamp
      if (codeOf(error) === 'timeout') {
        abandoned.add(ourStamp)
        if (abandoned.size > ABANDONED_MAX) abandoned.delete(abandoned.values().next().value as string)
      }
      if (codeOf(error) === 'capability_denied') {
        setStatus({ mode: 'memory', reason: 'not_granted', saveError: false })
      } else {
        setStatus({ ...status, saveError: true })
      }
    } finally {
      writing = false
      currentWrite = null
    }
    // A newer layout queued while this one was in flight is written now (when not held).
    if (dirty !== null && dirtyVersion !== version) void write()
  }

  /** W-B: storage now holds a write of ours that had timed out. Write back the layout storage
   *  should hold: a pending edit if there is one, else the last known layout when it differs. */
  function lateLanding(stamp: string): void {
    if (dirty === null && known !== null && known.stamp !== stamp) markDirty(known.layout)
    void write()
  }

  /** A value someone else wrote: adopt it whole (last write wins), or keep it for release(). */
  async function adoptRemote(raw: unknown): Promise<void> {
    if (disposed) return
    lastStamp = stampOf(raw)
    if (typeof raw === 'object' && raw !== null && (raw as { writerId?: unknown }).writerId === writerId) {
      // Our own echo. If it is a write we had given up on, it landed late and may have replaced
      // a newer layout (W-B).
      if (abandoned.delete(lastStamp)) lateLanding(lastStamp)
      return
    }
    const read = readLayout(raw, writerId)
    if (read.kind === 'unreadable') {
      adopting = true
      try {
        await keepUnreadable(read.raw)
      } catch {
        setStatus({ mode: 'memory', reason: 'load_failed', saveError: false })
        return
      } finally {
        adopting = false
      }
      if (disposed) return
    }
    known = { layout: read.layout, stamp: stampOf(raw) }
    setStatus(statusFor(read))
    if (held) {
      heldRemote = read.layout
      return
    }
    cancelDebounce()
    dirty = null
    dirtyVersion += 1
    deps.onRemote(read.layout)
  }

  const REREAD_MAX = 3

  /** Reads canvas.v1. A value read while one of our writes was in flight, or issued during the
   *  read, may predate that write: it is not adopted; the read is repeated once the write has
   *  completed (W3). */
  async function readSettled(): Promise<{ raw: unknown } | null> {
    for (let attempt = 0; attempt < REREAD_MAX; attempt += 1) {
      if (currentWrite) await currentWrite
      const before = localWrites
      const raw = await storage.get(LAYOUT_KEY)
      if (localWrites === before && !writing) return { raw }
    }
    return null
  }

  async function readChange(): Promise<void> {
    try {
      const read = await readSettled()
      if (read) await adoptRemote(read.raw)
    } catch {
      // A failed re-read leaves the current layout in place; the next change or poll tries again.
    }
  }

  function schedulePoll(): void {
    if (disposed) return
    pollTimer = clock.setTimeout(() => void poll(), STORAGE_POLL_MS)
  }

  async function poll(): Promise<void> {
    pollTimer = null
    if (disposed) return
    if (deps.visible() && !held) {
      try {
        const read = await readSettled()
        if (read && stampOf(read.raw) !== lastStamp) await adoptRemote(read.raw)
      } catch {
        // Try again on the next tick.
      }
    }
    schedulePoll()
  }

  function watch(): void {
    if (watching || disposed) return
    watching = true
    try {
      if (typeof storage.onDidChange !== 'function') throw new Error('no onDidChange')
      subscription = storage.onDidChange((change) => {
        if (change.key === LAYOUT_KEY) void readChange()
      })
    } catch {
      // OI-14: polling stands in when the frame cannot tell us about changes.
      subscription = null
      schedulePoll()
    }
  }

  async function load(): Promise<CanvasLayout> {
    // W2: nothing edited before (or during a failed) load may be written over the loaded value.
    cancelDebounce()
    dirty = null
    dirtyVersion += 1
    heldRemote = null
    known = null
    abandoned.clear()
    setStatus({ mode: 'loading', reason: null, saveError: false })
    let raw: unknown
    try {
      raw = await storage.get(LAYOUT_KEY)
    } catch (error) {
      const reason = codeOf(error) === 'capability_denied' ? 'not_granted' : 'load_failed'
      setStatus({ mode: 'memory', reason, saveError: false })
      return emptyLayout(writerId)
    }
    lastStamp = stampOf(raw)
    const read = readLayout(raw, writerId)
    if (read.kind === 'unreadable') {
      try {
        await keepUnreadable(read.raw)
      } catch (error) {
        const reason = codeOf(error) === 'capability_denied' ? 'not_granted' : 'load_failed'
        setStatus({ mode: 'memory', reason, saveError: false })
        return read.layout
      }
    }
    known = { layout: read.layout, stamp: stampOf(raw) }
    setStatus(statusFor(read))
    watch()
    return read.layout
  }

  return {
    load,
    save(layout, when) {
      // W2: while nothing may be written, nothing is kept to write later either.
      if (disposed || !canWrite()) return
      markDirty(layout)
      if (held) return
      if (when === 'now') {
        cancelDebounce()
        void write()
        return
      }
      cancelDebounce()
      debounce = clock.setTimeout(() => {
        debounce = null
        void write()
      }, LAYOUT_SAVE_DEBOUNCE_MS)
    },
    hold() {
      held = true
      cancelDebounce()
    },
    release() {
      if (!held) return
      held = false
      if (heldRemote) {
        const remote = heldRemote
        heldRemote = null
        dirty = null
        dirtyVersion += 1
        deps.onRemote(remote)
      }
      if (dirty) void write()
    },
    retry() {
      if (status.mode === 'memory' && status.reason === 'load_failed') {
        void load().then((layout) => {
          if (!disposed && status.mode !== 'memory') deps.onRemote(layout)
        })
        return
      }
      if (status.saveError || (status.mode === 'memory' && status.reason === 'too_large')) {
        cancelDebounce()
        void write()
      }
    },
    dispose() {
      disposed = true
      cancelDebounce()
      if (pollTimer !== null) clock.clearTimeout(pollTimer)
      pollTimer = null
      subscription?.dispose()
      subscription = null
    }
  }
}
