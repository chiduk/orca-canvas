// The panel's link to its worker and to Orca (design §8.4): snapshot, posts, the watch lease,
// settings, the open marker and announcements. With layout-sync.ts, the only panel module that
// touches the global `orca`.
import type { JsonValue } from 'orca/host'
import {
  RELATIVE_TIME_TICK_MS,
  REQUEST_OPEN_TIMEOUT_MS,
  REQUEST_SNAPSHOT_TIMEOUT_MS,
  REQUEST_TOGGLE_TIMEOUT_MS,
  REQUEST_WATCH_TIMEOUT_MS,
  WATCH_CHANGE_DEBOUNCE_MS,
  WATCH_RENEW_MS
} from '../constants'
import type { MessagesChanged, ProjectsChanged, ProjectView, Snapshot, TalkEvent } from '../protocol'
import { S } from '../strings'
import {
  autoColumns,
  keyString,
  reconcileSnapshot,
  type ProjectKey
} from '../shared/canvas-model'
import { systemClock } from '../shared/clock'
import { messageKeysFor, resolveOpenProject, type FocusFacts } from '../shared/focus'
import { readSettings } from '../shared/settings'
import { talkReduce, talkWakeAt, type TalkCtx, type TalkInput } from '../shared/talk-machine'
import type { LayoutSync } from './layout-sync'
import type { PanelErrorKind, PanelState, PanelStore, StatePatch, StoreInternals } from './store'
import type { ShellApi } from './views'

type Disposable = { dispose(): void }

function codeOf(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

function errorKind(error: unknown): PanelErrorKind {
  const code = codeOf(error)
  if (code === 'consent_required') return 'consent'
  if (code === 'unavailable') return 'worker_unreachable'
  return 'load_failed'
}

function isVisible(): boolean {
  return document.visibilityState === 'visible'
}

function collapsedMembers(state: PanelState): Set<string> {
  const collapsed = new Set(state.layout.groups.filter((g) => g.collapsed).map((g) => g.id))
  const keys = new Set<string>()
  for (const p of state.layout.projects) {
    if (p.groupId !== null && collapsed.has(p.groupId)) keys.add(keyString(p))
  }
  return keys
}

function focusFacts(state: PanelState): FocusFacts {
  return {
    mode: state.settings.bubbleMode,
    view: state.layout.view,
    projects: state.projects,
    visible: state.visible,
    collapsedMembers: collapsedMembers(state),
    hoverKey: state.hoverKey,
    openKey: state.openKey,
    selection: state.selection
  }
}

function toKey(key: string, projects: ReadonlyMap<string, ProjectView>): ProjectKey | null {
  const view = projects.get(key)
  return view ? { hostId: view.hostId, projectId: view.projectId } : null
}

/** `announce` is the shell's live region; the bridge offers attention changes to it (§8.4). */
export function startBridge(
  store: PanelStore & StoreInternals,
  layoutSync: LayoutSync,
  shell: Pick<ShellApi, 'announce'>
): { dispose(): void } {
  const clock = systemClock
  const disposables: Disposable[] = []
  let disposed = false
  let epoch: string | null = null
  let rev = 0
  let snapshotInFlight = false
  let snapshotAgain = false
  let lastContext: unknown = null
  let renewTimer: unknown = null
  let changeTimer: unknown = null
  let clockTimer: unknown = null
  let talkTimer: unknown = null
  let watchSignature = ''

  const state = (): PanelState => store.getState()

  function clear(handle: unknown): null {
    if (handle !== null) clock.clearTimeout(handle)
    return null
  }

  // --- projects, reconciliation, open marker, announcements ------------------------------------

  function reconcile(): void {
    const s = state()
    if (s.snapshot.fetchedAt === null || !s.features.projects) return
    const views = [...s.projects.values()]
    const facts = {
      present: views.map((v) => ({ hostId: v.hostId, projectId: v.projectId, name: v.name })),
      placeable: new Set(
        views.filter((v) => !v.hidden || s.settings.showHiddenProjects).map((v) => keyString(v))
      ),
      complete: !s.snapshot.truncated
    }
    const width = document.documentElement.clientWidth
    store.updateLayout(
      (layout) =>
        reconcileSnapshot(layout, facts, {
          now: Date.now(),
          columns: autoColumns(width, layout.viewport.zoom),
          retentionDays: s.settings.orphanRetentionDays
        }).layout,
      { save: 'debounced' }
    )
  }

  function applyProjects(views: readonly ProjectView[], extra: StatePatch): void {
    const s = state()
    const hadSnapshot = s.snapshot.fetchedAt !== null
    const projects = new Map(views.map((v) => [keyString(v), v]))
    if (hadSnapshot) {
      for (const [key, view] of projects) {
        if (view.status === 'attention' && s.projects.get(key)?.status !== 'attention') {
          shell.announce(S.announce.attention(view.name))
        }
      }
    }
    store.patch({
      ...extra,
      projects,
      openKey: resolveOpenProject(lastContext, projects.values())
    })
    reconcile()
  }

  function applySnapshot(snap: Snapshot): void {
    const prev = state().snapshot
    epoch = snap.epoch
    rev = snap.rev
    if (!snap.features.projects) {
      // Orca too old: nothing to reconcile against (a failed request never reconciles, I6).
      store.patch({
        features: snap.features,
        snapshot: { ...prev, phase: 'failed', error: 'newer_orca' }
      })
      return
    }
    const messages = new Map(snap.messages.map((m) => [keyString(m.key), m.message]))
    applyProjects(snap.projects, {
      features: snap.features,
      messages,
      snapshot: {
        phase: 'ok',
        fetchedAt: snap.fetchedAt,
        truncated: snap.truncated,
        error: null,
        delayed: prev.delayed
      }
    })
  }

  async function requestSnapshot(): Promise<void> {
    if (disposed) return
    if (snapshotInFlight) {
      snapshotAgain = true
      return
    }
    snapshotInFlight = true
    store.patch({ snapshot: { ...state().snapshot, phase: 'loading' } })
    try {
      const snap = await orca.plugin.request('canvas.snapshot', undefined, {
        timeoutMs: REQUEST_SNAPSHOT_TIMEOUT_MS
      })
      if (!disposed) applySnapshot(snap)
    } catch (error) {
      if (!disposed) {
        store.patch({ snapshot: { ...state().snapshot, phase: 'failed', error: errorKind(error) } })
      }
    } finally {
      snapshotInFlight = false
      if (snapshotAgain && !disposed) {
        snapshotAgain = false
        void requestSnapshot()
      }
    }
  }

  // --- posts (§5.2) ----------------------------------------------------------------------------

  function onProjectsChanged(post: ProjectsChanged): void {
    if (epoch === null) return
    if (post.epoch !== epoch || 'full' in post) {
      void requestSnapshot()
      return
    }
    if (post.rev <= rev) return
    if (post.rev !== rev + 1) {
      void requestSnapshot()
      return
    }
    rev = post.rev
    const s = state()
    const projects = new Map(s.projects)
    for (const view of post.upserts) projects.set(keyString(view), view)
    for (const key of post.removed) projects.delete(keyString(key))
    applyProjects([...projects.values()], { snapshot: { ...s.snapshot, truncated: post.truncated } })
  }

  function onMessagesChanged(post: MessagesChanged): void {
    if (epoch === null) return
    if (post.epoch !== epoch) {
      void requestSnapshot()
      return
    }
    const messages = new Map(state().messages)
    for (const change of post.changes) {
      if (change.message === null) messages.delete(keyString(change.key))
      else messages.set(keyString(change.key), change.message)
    }
    store.patch({ messages })
  }

  // --- talk (§6.7; source: worker hooks, see src/worker/hook-talk.ts) --------------------------

  function talkCtx(s: PanelState): TalkCtx {
    const hiddenInFolder = collapsedMembers(s)
    return {
      now: Date.now(),
      enabled: s.settings.talkAnimation && s.features.talkSource !== 'none',
      view: s.layout.view,
      panelVisible: isVisible(),
      dragging: s.gesture === 'drag',
      tileVisible: (key) => s.visible.has(keyString(key)) && !hiddenInFolder.has(keyString(key))
    }
  }

  function stepTalk(input: TalkInput): void {
    if (disposed) return
    const s = state()
    const ctx = talkCtx(s)
    const next = talkReduce(s.talk, input, ctx)
    if (next !== s.talk) store.patch({ talk: next })
    talkTimer = clear(talkTimer)
    const wake = talkWakeAt(next)
    // A due wake-up that changed nothing (events waiting for a drag to end) waits for a store change.
    if (wake === null || (next === s.talk && wake <= ctx.now)) return
    talkTimer = clock.setTimeout(() => stepTalk({ type: 'tick' }), Math.max(0, wake - ctx.now))
  }

  // --- lease and settings ----------------------------------------------------------------------

  function watchInput(s: PanelState): { messageKeys: ProjectKey[]; hoverKey: ProjectKey | null } {
    const hover = s.layout.view === 'canvas' && s.hoverKey !== null ? toKey(s.hoverKey, s.projects) : null
    return { messageKeys: messageKeysFor(focusFacts(s)), hoverKey: hover }
  }

  async function watch(): Promise<void> {
    if (disposed || !isVisible()) return
    const input = watchInput(state())
    watchSignature = JSON.stringify(input)
    try {
      const out = await orca.plugin.request('canvas.watch', input, { timeoutMs: REQUEST_WATCH_TIMEOUT_MS })
      if (epoch !== null && (out.epoch !== epoch || out.rev > rev)) void requestSnapshot()
    } catch {
      // The next renewal tries again; a lapsed lease only costs freshness (N12).
    }
  }

  async function rereadSettings(): Promise<void> {
    let raw: unknown
    try {
      raw = await orca.settings.get()
    } catch {
      return
    }
    if (disposed) return
    const next = readSettings(raw)
    const current = state().settings
    if (JSON.stringify(next) === JSON.stringify(current)) return
    store.patch({ settings: next })
    reconcile()
  }

  function scheduleRenew(): void {
    renewTimer = clear(renewTimer)
    if (disposed || !isVisible()) return
    renewTimer = clock.setTimeout(() => {
      void watch()
      void rereadSettings()
      scheduleRenew()
    }, WATCH_RENEW_MS)
  }

  function scheduleClock(): void {
    clockTimer = clear(clockTimer)
    if (disposed || !isVisible()) return
    clockTimer = clock.setTimeout(() => {
      store.patch({ now: Date.now() })
      scheduleClock()
    }, RELATIVE_TIME_TICK_MS)
  }

  function onStoreChange(s: PanelState): void {
    if (disposed) return
    if (isVisible() && JSON.stringify(watchInput(s)) !== watchSignature) {
      changeTimer = clear(changeTimer)
      changeTimer = clock.setTimeout(() => {
        changeTimer = null
        void watch()
      }, WATCH_CHANGE_DEBOUNCE_MS)
    }
    if (s.talk.phase !== 'idle' || s.talk.queue.length > 0) {
      const wake = talkWakeAt(s.talk)
      if (talkTimer === null && wake !== null) stepTalk({ type: 'tick' })
    }
  }

  function onVisibility(): void {
    if (disposed) return
    if (!isVisible()) {
      renewTimer = clear(renewTimer)
      changeTimer = clear(changeTimer)
      clockTimer = clear(clockTimer)
      stepTalk({ type: 'tick' })
      return
    }
    store.patch({ now: Date.now() })
    void requestSnapshot()
    void watch()
    void rereadSettings()
    scheduleRenew()
    scheduleClock()
  }

  // --- wiring ----------------------------------------------------------------------------------

  store.setActions({
    saveLayout: (layout, when) => layoutSync.save(layout, when),
    holdLayout: () => layoutSync.hold(),
    releaseLayout: () => layoutSync.release(),
    open: (key) => orca.plugin.request('canvas.open', key, { timeoutMs: REQUEST_OPEN_TIMEOUT_MS }),
    writeBubbleMode(mode) {
      orca.settings.set('bubbleMode', mode as JsonValue).catch(() => void rereadSettings())
    },
    writeTalkAnimation(on) {
      orca.settings.set('talkAnimation', on).catch(() => void rereadSettings())
    },
    retrySnapshot: () => void requestSnapshot(),
    retrySave: () => layoutSync.retry(),
    toggleLeftSidebar() {
      orca.plugin
        .request('canvas.toggleLeftSidebar', undefined, { timeoutMs: REQUEST_TOGGLE_TIMEOUT_MS })
        .then((out) => {
          if (!out.ran) store.patch({ features: { ...state().features, leftSidebarToggle: false } })
        })
        .catch(() => shell.announce(S.error.toggleFailed))
    }
  })

  function guard(subscribe: () => Disposable): void {
    try {
      disposables.push(subscribe())
    } catch {
      // A missing grant or an older frame: the feature stays off for this run.
    }
  }

  guard(() => orca.plugin.on('canvas.projects.changed', onProjectsChanged))
  guard(() => orca.plugin.on('canvas.message.changed', onMessagesChanged))
  guard(() =>
    orca.plugin.on('canvas.notice', (post) => {
      store.patch({ snapshot: { ...state().snapshot, delayed: post.kind === 'delayed' } })
    })
  )
  guard(() => orca.plugin.on('canvas.talk', (event: TalkEvent) => stepTalk({ type: 'event', event })))
  guard(() =>
    orca.on('workspace.changed', (payload) => {
      lastContext = payload?.context ?? null
      const openKey = resolveOpenProject(lastContext, state().projects.values())
      if (openKey !== state().openKey) store.patch({ openKey })
    })
  )
  if (typeof orca.settings?.onDidChange === 'function') {
    guard(() => orca.settings.onDidChange(() => void rereadSettings()))
  }
  disposables.push(store.subscribe((s) => onStoreChange(s)))
  document.addEventListener('visibilitychange', onVisibility)

  void (async () => {
    const layout = await layoutSync.load()
    if (disposed) return
    store.patch({ layout })
    try {
      store.patch({ settings: readSettings(await orca.settings.get()) })
    } catch {
      // DEFAULT_SETTINGS stay (FR-PLUGIN-04 A1).
    }
    await requestSnapshot()
    void watch()
    scheduleRenew()
    scheduleClock()
  })()

  return {
    dispose() {
      disposed = true
      renewTimer = clear(renewTimer)
      changeTimer = clear(changeTimer)
      clockTimer = clear(clockTimer)
      talkTimer = clear(talkTimer)
      document.removeEventListener('visibilitychange', onVisibility)
      for (const d of disposables.splice(0)) d.dispose()
      layoutSync.dispose()
    }
  }
}
