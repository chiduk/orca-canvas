// The canvas view (design §10, G1). Composes viewport, renderer, pointer, keyboard, selection bar,
// menus, rename and picker. Geometry and membership always come from canvas-model ops; this
// folder owns DOM, input and CSS only. Its only top-level side effect is registerView.
import { S } from '../../strings'
import {
  avatarFor,
  collapseGroup,
  createGroup,
  expandGroup,
  fitGroup,
  groupMembers,
  keyString,
  readingOrder,
  setViewport,
  tidyGroup,
  ungroup,
  type Point
} from '../../shared/canvas-model'
import { el } from '../dom'
import { openMenu, type MenuHandle } from '../menu/menu'
import { groupMenuItems, type GroupMenuActions } from '../menu/group-menu'
import { tileMenuItems } from '../menu/tile-menu'
import { openPicker, type PickerHandle } from '../picker/picker'
import type { PanelState, Topic } from '../store'
import { TALK_IDLE } from '../../shared/talk-machine'
import { registerView, type View, type ViewContext } from '../views'
import { createKeyboard } from './keyboard'
import { createPointer } from './pointer'
import { createRenderer } from './render'
import { createTalkLayer, TALK_CSS_VARS, type TalkFacts } from './talk'
import { FEEDBACK_TEXT } from './tile'
import { startRename, type RenameHandle } from './rename'
import { createSelectionBar } from './selection-bar'
import { createViewport } from './viewport'

type FocusTarget = { kind: 'tile' | 'title' | 'folder'; id: string }

function below(node: HTMLElement): Point {
  const rect = node.getBoundingClientRect()
  return { x: rect.left, y: rect.bottom + 4 }
}

const NO_TALK_FACTS: TalkFacts = { at: () => null, name: () => '', avatar: () => null, slot: () => null, viewTop: () => 0 }

function createCanvasView({ store, shell }: ViewContext): View {
  const root = el('main', { class: 'board', attrs: { 'aria-label': S.regions.board, tabindex: '-1' } })
  let subscription: { dispose(): void } | null = null
  let menu: MenuHandle | null = null
  let picker: PickerHandle | null = null
  let rename: RenameHandle | null = null
  let needsRestore = false
  let pendingFocus: FocusTarget | null = null
  let lastFeedback: PanelState['openFeedback'] = new Map()

  const viewport = createViewport({
    board: root,
    onPan: (panX, panY) =>
      void store.updateLayout((l) => setViewport(l, { panX: Math.round(panX), panY: Math.round(panY) }), {
        save: 'debounced'
      }),
    onZoom: (zoom) => store.setZoom(zoom),
    onScroll: () => renderer.cull()
  })

  // --- group actions (header buttons, menu, keys, folder press) --------------------------------

  /** Applies a layout op; moves focus afterwards only when the op really changed the layout
   *  (a refused or no-op edit leaves focus where it is). */
  function applyThenFocus(op: Parameters<typeof store.updateLayout>[0], focus: FocusTarget | null): void {
    const before = store.getState().layout
    store.updateLayout(op)
    if (focus && store.getState().layout !== before) pendingFocus = focus
  }

  const groupActions: GroupMenuActions = {
    rename: (id) => beginRename(id),
    collapse: (id) => applyThenFocus((l, s) => collapseGroup(l, id, s.visible), { kind: 'folder', id }),
    expand: (id) => applyThenFocus((l) => expandGroup(l, id), { kind: 'title', id }),
    tidy: (id) => void store.updateLayout((l, s) => tidyGroup(l, id, s.visible)),
    fit: (id) => void store.updateLayout((l) => fitGroup(l, id)),
    ungroup(id) {
      const state = store.getState()
      const first = readingOrder(groupMembers(state.layout, id, state.visible))[0]
      applyThenFocus((l) => ungroup(l, id), first ? { kind: 'tile', id: keyString(first) } : null)
    }
  }

  const talk = createTalkLayer({ announce: (text) => shell.announce(text) })
  for (const [name, value] of Object.entries(TALK_CSS_VARS)) viewport.layer.style.setProperty(name, value)

  /** Plays what the talk state machine says, over the tiles (FR-TALK). */
  function drawTalk(state: PanelState): void {
    if (talk.root.parentNode !== viewport.layer || viewport.layer.lastChild !== talk.root) {
      viewport.layer.append(talk.root)
    }
    talk.update(state.talk, {
      at: (key) => (state.visible.has(key) ? renderer.at(key) : null),
      name: (key) => state.projects.get(key)?.name ?? '',
      avatar: (key) => {
        const placement = state.layout.projects.find((p) => keyString(p) === key)
        return placement ? avatarFor(placement) : null
      },
      slot: (key) => renderer.tile(key)?.root ?? null,
      viewTop: () => viewport.viewRect().y
    })
  }

  const renderer = createRenderer({
    viewport,
    tileActions: {
      pencil: (key) => openAvatarPicker(key),
      retry: (key) => void store.openProject(key),
      hover: (key) => {
        if (!pointer.dragging()) store.setHover(key)
      }
    },
    groupActions: {
      collapse: (id) => groupActions.collapse(id),
      actions: (id, button) => openGroupMenu(id, button, below(button)),
      ungroup: (id) => groupActions.ungroup(id)
    }
  })

  const keyboard = createKeyboard({
    board: root,
    store,
    escape,
    group: groupSelection,
    tileMenu: (key, invoker) => openTileMenu(key, invoker, below(invoker)),
    groupMenu: (id, invoker) => openGroupMenu(id, invoker, below(invoker)),
    rename: (id) => beginRename(id),
    collapse: (id) => groupActions.collapse(id),
    expand: (id) => groupActions.expand(id),
    ungroup: (id) => groupActions.ungroup(id)
  })

  const pointer = createPointer({
    board: root,
    viewport,
    renderer,
    store,
    openPicker: (key) => openAvatarPicker(key),
    closePicker: () => picker?.close(),
    expand: (id) => groupActions.expand(id),
    tileMenu: openTileMenu,
    groupMenu: openGroupMenu,
    menuOpen: () => menu?.isOpen() === true,
    spaceHeld: () => keyboard.spaceHeld(),
    panned: () => keyboard.panned()
  })

  const bar = createSelectionBar({
    overlay: shell.overlay,
    group: groupSelection,
    clear: () => store.setSelection([])
  })

  // A click without a pointer press (assistive technology, detail 0) activates like Enter / Space.
  root.addEventListener('click', (event) => {
    if (event.detail !== 0 || !(event.target instanceof Element)) return
    const folder = event.target.closest<HTMLElement>('.folder')
    if (folder?.dataset.group) {
      groupActions.expand(folder.dataset.group)
      return
    }
    const tile = event.target.closest<HTMLElement>('.tile')
    const key = tile?.dataset.key
    const state = store.getState()
    if (key && state.snapshot.fetchedAt !== null && state.projects.has(key)) void store.openProject(key)
  })
  root.addEventListener('pointerleave', () => {
    if (!pointer.dragging()) store.setHover(null)
  })

  // --- actions ---------------------------------------------------------------------------------

  function visibleSelection(state: PanelState): string[] {
    return [...state.selection].filter((key) => state.visible.has(key))
  }

  function groupSelection(): void {
    const keys = visibleSelection(store.getState())
    if (keys.length < 2) return
    const id = store.newGroupId()
    store.updateLayout((l) => createGroup(l, keys, id))
    store.setSelection([])
  }

  function escape(): void {
    if (pointer.cancel()) return
    if (menu) menu.close(true)
    else if (picker) picker.close()
    else if (rename) rename.cancel()
    else store.setSelection([])
  }

  function closeMenu(): void {
    menu?.close()
    menu = null
  }

  function showMenu(label: string, items: ReturnType<typeof tileMenuItems>, invoker: HTMLElement, at: Point): void {
    closeMenu()
    if (items.length === 0) return
    const handle = openMenu({
      overlay: shell.overlay,
      label,
      items,
      at,
      returnFocus: invoker,
      onClose: () => {
        if (menu === handle) menu = null
      }
    })
    menu = handle
  }

  function openTileMenu(key: string, invoker: HTMLElement, at: Point): void {
    const name = store.getState().projects.get(key)?.name ?? S.tile.loadingName
    showMenu(name, tileMenuItems({ store, key, openPicker: openAvatarPicker }), invoker, at)
  }

  function openGroupMenu(groupId: string, invoker: HTMLElement, at: Point): void {
    showMenu(S.group.actions, groupMenuItems({ store, groupId, actions: groupActions }), invoker, at)
  }

  function beginRename(groupId: string): void {
    rename?.commit()
    closeMenu()
    const group = store.getState().layout.groups.find((g) => g.id === groupId)
    if (!group) return
    const frame = group.collapsed ? undefined : renderer.frame(groupId)
    const folder = group.collapsed ? renderer.folder(groupId) : undefined
    const host = frame?.title ?? folder?.button
    if (!host) return
    const handle = startRename({
      store,
      groupId,
      initial: group.name,
      host,
      place: (input) => (frame ? frame.title.after(input) : folder?.root.append(input)),
      onEnd: () => {
        if (rename === handle) rename = null
        const target = renderer.frame(groupId)?.title ?? renderer.folder(groupId)?.button
        if (target) target.focus()
        else root.focus({ preventScroll: true })
      }
    })
    rename = handle
  }

  function openAvatarPicker(key: string): void {
    closeMenu()
    if (picker?.key === key) return
    picker?.close()
    const state = store.getState()
    if (!state.visible.has(key) || !state.projects.has(key)) return
    let handle: PickerHandle | null = null
    handle = openPicker({
      overlay: shell.overlay,
      store,
      key,
      returnFocus: () => renderer.tile(key)?.button ?? null,
      onClose: () => {
        if (picker === handle) picker = null
        syncBar(store.getState())
      }
    })
    picker = handle
    syncBar(state)
  }

  // --- rendering ---------------------------------------------------------------------------------

  function syncBar(state: PanelState): void {
    bar.update(visibleSelection(state).length, subscription !== null && picker === null)
  }

  function applyPendingFocus(): void {
    if (!pendingFocus) return
    const { kind, id } = pendingFocus
    pendingFocus = null
    const target =
      kind === 'tile' ? renderer.tile(id)?.button : kind === 'title' ? renderer.frame(id)?.title : renderer.folder(id)?.button
    if (target) target.focus()
    else root.focus({ preventScroll: true })
  }

  /** A focused tile that is no longer drawn (moved into a collapsed group, removed by a
   *  snapshot): focus its folder, else the board, so focus never falls back to the document. */
  function keepFocus(focusedKey: string | null, state: PanelState): void {
    if (focusedKey === null || renderer.tile(focusedKey)) return
    const placement = state.layout.projects.find((p) => keyString(p) === focusedKey)
    const folder = placement?.groupId ? renderer.folder(placement.groupId) : undefined
    ;(folder?.button ?? root).focus({ preventScroll: true })
  }

  /** A failed open is announced as well as shown under the tile (FR-A11Y-02). */
  function announceFeedback(state: PanelState): void {
    for (const [key, feedback] of state.openFeedback) {
      if (lastFeedback.get(key) !== feedback) shell.announce(FEEDBACK_TEXT[feedback.kind])
    }
    lastFeedback = state.openFeedback
  }

  function draw(state: PanelState): void {
    const active = document.activeElement
    const focusedKey =
      active instanceof HTMLElement && active.classList.contains('tile') && root.contains(active)
        ? (active.dataset.key ?? null)
        : null
    renderer.render(state)
    drawTalk(state)
    keepFocus(focusedKey, state)
    announceFeedback(state)
    if (needsRestore && state.layoutStatus.mode !== 'loading') {
      needsRestore = false
      viewport.restorePan(state.layout.viewport.panX, state.layout.viewport.panY)
    }
    picker?.update(state)
    if (rename) {
      const group = state.layout.groups.find((g) => g.id === rename?.groupId)
      const drawn = group && (group.collapsed ? renderer.folder(group.id) : renderer.frame(group.id))
      if (!drawn) rename.cancel()
    }
    syncBar(state)
    applyPendingFocus()
  }

  /** Topics that only change bubbles (who is hovered, relative time). */
  const BUBBLE_TOPICS: ReadonlySet<Topic> = new Set<Topic>(['hover', 'clock', 'talk'])

  function onState(state: PanelState, topics: ReadonlySet<Topic>): void {
    if ([...topics].every((topic) => topic === 'talk')) {
      drawTalk(state)
      return
    }
    if ([...topics].every((topic) => BUBBLE_TOPICS.has(topic))) {
      renderer.bubbles(state)
      return
    }
    draw(state)
  }

  return {
    id: 'canvas',
    root,
    activate() {
      if (subscription) return
      subscription = store.subscribe(onState)
      lastFeedback = store.getState().openFeedback
      needsRestore = true
      draw(store.getState())
    },
    deactivate() {
      subscription?.dispose()
      subscription = null
      pointer.cancel()
      viewport.cancelPending()
      closeMenu()
      picker?.close()
      rename?.cancel()
      store.setHover(null)
      bar.update(0, false)
      talk.update(TALK_IDLE, NO_TALK_FACTS)
    },
    focus() {
      ;(renderer.first() ?? root).focus()
    },
    openAvatarPicker
  }
}

registerView('canvas', createCanvasView)
