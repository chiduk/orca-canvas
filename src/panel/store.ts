// PanelStore (design §8.1): the panel's single state, read by the shell and the views. Views change
// the layout only through updateLayout with a pure canvas-model op; bridge.ts feeds everything
// that comes from Orca through StoreInternals.
import { DEFAULT_SETTINGS, nextBubbleMode } from '../shared/settings'
import {
  emptyLayout,
  keyString,
  newGroupId,
  normalizeZoom,
  setView,
  setViewport,
  type CanvasLayout,
  type ProjectKey
} from '../shared/canvas-model'
import { TALK_IDLE, type TalkState } from '../shared/talk-machine'
import type {
  BubbleMessage,
  BubbleMode,
  Features,
  OpenResult,
  PluginSettings,
  ProjectView
} from '../protocol'

export type Topic =
  | 'layout'
  | 'projects'
  | 'messages'
  | 'selection'
  | 'hover'
  | 'open'
  | 'settings'
  | 'snapshot'
  | 'feedback'
  | 'talk'
  | 'clock'
export type OpenFeedback = { kind: 'no_workspace' | 'needs_desktop' | 'not_granted' | 'failed' }
export type PanelErrorKind = 'consent' | 'worker_unreachable' | 'load_failed' | 'newer_orca'
export type LayoutStatus = {
  /** readonly: newer schema; memory: nothing is written */
  mode: 'loading' | 'ok' | 'readonly' | 'memory'
  reason: 'newer' | 'not_granted' | 'load_failed' | 'too_large' | null
  saveError: boolean
}
export type PanelState = {
  readonly layout: CanvasLayout
  readonly layoutStatus: LayoutStatus
  /** By keyString; empty before the first snapshot. */
  readonly projects: ReadonlyMap<string, ProjectView>
  /** Keys to draw. After a snapshot: present && (!hidden || settings.showHiddenProjects).
   *  Before the first snapshot: every stored key (G6). */
  readonly visible: ReadonlySet<string>
  readonly snapshot: {
    phase: 'none' | 'loading' | 'ok' | 'failed'
    fetchedAt: number | null
    truncated: boolean
    error: PanelErrorKind | null
    delayed: boolean
  }
  readonly features: Features
  readonly settings: PluginSettings
  readonly messages: ReadonlyMap<string, BubbleMessage>
  readonly openKey: string | null
  readonly selection: ReadonlySet<string>
  readonly hoverKey: string | null
  readonly openFeedback: ReadonlyMap<string, OpenFeedback>
  readonly gesture: 'none' | 'drag' | 'rename'
  readonly talk: TalkState
  /** Refreshed every RELATIVE_TIME_TICK_MS while the document is visible. */
  readonly now: number
}
export type PanelStore = {
  getState(): PanelState
  /** Called after each change with the topics that changed (batched per microtask). */
  subscribe(listener: (state: PanelState, topics: ReadonlySet<Topic>) => void): { dispose(): void }
  /** Applies a pure op from canvas-model. Ignored (returns false) when layoutStatus.mode is
   *  'readonly' or 'loading'. save: 'now' for structural edits (move end, group ops, avatar),
   *  'debounced' for viewport/view, 'none' for callers that save later. Default 'now'. */
  updateLayout(
    op: (layout: CanvasLayout, state: PanelState) => CanvasLayout,
    options?: { save?: 'now' | 'debounced' | 'none' }
  ): boolean
  setSelection(keys: Iterable<string>): void
  toggleSelection(key: string): void
  setHover(key: string | null): void
  /** Between begin and end no storage write happens and remote layouts are deferred (§9). The
   *  gesture's result is committed by one updateLayout call made **after** endGesture(). */
  beginGesture(kind: 'drag' | 'rename'): void
  endGesture(): void
  /** clears selection (FR-LIST-01 A1); saves debounced */
  setView(view: 'canvas' | 'list'): void
  /** normalizeZoom; saves debounced */
  setZoom(zoom: number): void
  /** canvas.open; records openFeedback for failures, clears it on success. Never throws. */
  openProject(key: string): Promise<void>
  dismissOpenFeedback(key: string): void
  /** settings.set('bubbleMode', next) */
  cycleBubbleMode(): void
  /** settings.set('talkAnimation', !current) */
  toggleTalk(): void
  retrySnapshot(): void
  retrySave(): void
  toggleLeftSidebar(): void
  newGroupId(): string
  random(): number
}

/** What the store asks bridge.ts (and through it layout-sync.ts) to do. */
export type StoreActions = {
  saveLayout(layout: CanvasLayout, when: 'now' | 'debounced'): void
  holdLayout(): void
  releaseLayout(): void
  open(key: ProjectKey): Promise<OpenResult>
  writeBubbleMode(mode: BubbleMode): void
  writeTalkAnimation(on: boolean): void
  retrySnapshot(): void
  retrySave(): void
  toggleLeftSidebar(): void
}

type Writable<T> = { -readonly [K in keyof T]: T[K] }
export type StatePatch = Partial<Writable<PanelState>>

/** Used by bridge.ts and main.ts only. */
export type StoreInternals = {
  setActions(actions: StoreActions): void
  /** Replaces the given fields; the changed topics are derived from the keys. `visible` is
   *  recomputed whenever layout, projects, settings or snapshot change. */
  patch(changes: StatePatch): void
}

const TOPIC_OF: Record<keyof PanelState, Topic> = {
  layout: 'layout',
  layoutStatus: 'layout',
  projects: 'projects',
  visible: 'projects',
  snapshot: 'snapshot',
  features: 'snapshot',
  settings: 'settings',
  messages: 'messages',
  openKey: 'open',
  selection: 'selection',
  hoverKey: 'hover',
  openFeedback: 'feedback',
  gesture: 'layout',
  talk: 'talk',
  now: 'clock'
}

export const NO_FEATURES: Features = {
  projects: false,
  open: false,
  agents: false,
  terminal: false,
  leftSidebarToggle: false,
  talkSource: 'none'
}

function computeVisible(state: PanelState): Set<string> {
  if (state.snapshot.fetchedAt === null) return new Set(state.layout.projects.map((p) => keyString(p)))
  const visible = new Set<string>()
  for (const [key, project] of state.projects) {
    if (!project.hidden || state.settings.showHiddenProjects) visible.add(key)
  }
  return visible
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false
  for (const value of a) if (!b.has(value)) return false
  return true
}

function keyOf(key: string, projects: ReadonlyMap<string, ProjectView>): ProjectKey {
  const view = projects.get(key)
  if (view) return { hostId: view.hostId, projectId: view.projectId }
  const cut = key.indexOf('\n')
  return { hostId: key.slice(0, cut), projectId: key.slice(cut + 1) }
}

export function createStore(): PanelStore & StoreInternals {
  let state: PanelState = {
    layout: emptyLayout(),
    layoutStatus: { mode: 'loading', reason: null, saveError: false },
    projects: new Map(),
    visible: new Set(),
    snapshot: { phase: 'none', fetchedAt: null, truncated: false, error: null, delayed: false },
    features: NO_FEATURES,
    settings: DEFAULT_SETTINGS,
    messages: new Map(),
    openKey: null,
    selection: new Set(),
    hoverKey: null,
    openFeedback: new Map(),
    gesture: 'none',
    talk: TALK_IDLE,
    now: Date.now()
  }
  let actions: StoreActions | null = null
  const listeners = new Set<(state: PanelState, topics: ReadonlySet<Topic>) => void>()
  let pending: Set<Topic> | null = null

  function flush(): void {
    const topics = pending
    pending = null
    if (!topics || topics.size === 0) return
    for (const listener of [...listeners]) listener(state, topics)
  }

  function patch(changes: StatePatch): void {
    const keys = Object.keys(changes) as (keyof PanelState)[]
    if (keys.length === 0) return
    const next = { ...state, ...changes } as Writable<PanelState>
    const topics = new Set(keys.map((key) => TOPIC_OF[key]))
    if (
      !('visible' in changes) &&
      ('layout' in changes || 'projects' in changes || 'settings' in changes || 'snapshot' in changes)
    ) {
      const visible = computeVisible(next)
      if (!sameSet(visible, state.visible)) {
        next.visible = visible
        topics.add('projects')
      }
    }
    state = next
    if (!pending) {
      pending = new Set()
      queueMicrotask(flush)
    }
    for (const topic of topics) pending.add(topic)
  }

  function editable(): boolean {
    return state.layoutStatus.mode !== 'readonly' && state.layoutStatus.mode !== 'loading'
  }

  /** View and zoom are the person's local view of the layout: they change on screen even when
   *  the layout cannot be written; layout-sync decides whether anything is saved. */
  function applyViewChange(next: CanvasLayout, extra: StatePatch = {}): void {
    if (state.layoutStatus.mode === 'loading') return
    const changed = next !== state.layout
    patch(changed ? { ...extra, layout: next } : extra)
    if (changed) actions?.saveLayout(next, 'debounced')
  }

  const store: PanelStore & StoreInternals = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return { dispose: () => void listeners.delete(listener) }
    },
    updateLayout(op, options = {}) {
      if (!editable()) return false
      const next = op(state.layout, state)
      if (next === state.layout) return true
      patch({ layout: next })
      const save = options.save ?? 'now'
      if (save !== 'none') actions?.saveLayout(next, save)
      return true
    },
    setSelection(keys) {
      const next = new Set(keys)
      if (!sameSet(next, state.selection)) patch({ selection: next })
    },
    toggleSelection(key) {
      const next = new Set(state.selection)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      patch({ selection: next })
    },
    setHover(key) {
      if (key !== state.hoverKey) patch({ hoverKey: key })
    },
    beginGesture(kind) {
      if (state.gesture === kind) return
      patch({ gesture: kind })
      actions?.holdLayout()
    },
    endGesture() {
      if (state.gesture === 'none') return
      patch({ gesture: 'none' })
      actions?.releaseLayout()
    },
    setView(view) {
      const selection = state.selection.size > 0 ? { selection: new Set<string>() } : {}
      applyViewChange(setView(state.layout, view), selection)
    },
    setZoom(zoom) {
      applyViewChange(setViewport(state.layout, { zoom: normalizeZoom(zoom) }))
    },
    async openProject(key) {
      const feedback = new Map(state.openFeedback)
      try {
        if (!actions) throw new Error('not started')
        const result = await actions.open(keyOf(key, state.projects))
        if (result.opened) feedback.delete(key)
        else feedback.set(key, { kind: result.reason })
      } catch {
        feedback.set(key, { kind: 'failed' })
      }
      const current = new Map(state.openFeedback)
      const value = feedback.get(key)
      if (value) current.set(key, value)
      else current.delete(key)
      patch({ openFeedback: current })
    },
    dismissOpenFeedback(key) {
      if (!state.openFeedback.has(key)) return
      const next = new Map(state.openFeedback)
      next.delete(key)
      patch({ openFeedback: next })
    },
    cycleBubbleMode() {
      const mode = nextBubbleMode(state.settings.bubbleMode)
      patch({ settings: { ...state.settings, bubbleMode: mode } })
      actions?.writeBubbleMode(mode)
    },
    toggleTalk() {
      const on = !state.settings.talkAnimation
      patch({ settings: { ...state.settings, talkAnimation: on } })
      actions?.writeTalkAnimation(on)
    },
    retrySnapshot: () => actions?.retrySnapshot(),
    retrySave: () => actions?.retrySave(),
    toggleLeftSidebar: () => actions?.toggleLeftSidebar(),
    newGroupId() {
      const used = new Set(state.layout.groups.map((g) => g.id))
      let id = newGroupId(Math.random)
      while (used.has(id)) id = newGroupId(Math.random)
      return id
    },
    random: () => Math.random(),
    setActions(next) {
      actions = next
    },
    patch
  }
  return store
}
