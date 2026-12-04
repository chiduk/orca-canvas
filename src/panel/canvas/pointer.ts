// Pointer input on the board (design §10.3; SRS §4.5). Distances are Manhattan, in client px.
// A drag is a preview (renderer.setPreview) between beginGesture and endGesture; on release the
// gesture ends first and exactly one updateLayout commits it (§8.1), so a remote layout that
// arrived mid-drag is adopted before the person's change is applied on top (SRS §5.4).
// Right press and macOS Ctrl+press both arrive as `contextmenu` (PD3), so no modifier is read here.
import { CANVAS_MIN_XY, DOUBLE_CLICK_MS, DRAG_THRESHOLD_PX } from '../../constants'
import {
  dropProject,
  dropTargetAt,
  keyString,
  groupBounds,
  moveGroup,
  resizeGroup,
  tilesInRect,
  type Point,
  type Rect
} from '../../shared/canvas-model'
import type { PanelStore } from '../store'
import type { Renderer } from './render'
import type { Viewport } from './viewport'

export type PointerDeps = {
  board: HTMLElement
  viewport: Viewport
  renderer: Renderer
  store: PanelStore
  openPicker(key: string): void
  closePicker(): void
  expand(groupId: string): void
  tileMenu(key: string, invoker: HTMLElement, at: Point): void
  groupMenu(groupId: string, invoker: HTMLElement, at: Point): void
  menuOpen(): boolean
  /** Space is held (keyboard.ts): a press pans. */
  spaceHeld(): boolean
  /** A Space+drag pan happened, so releasing Space must not toggle the selection. */
  panned(): void
}

export type PointerController = {
  /** A tile or group drag is in progress. */
  dragging(): boolean
  /** Ends any press without committing. True when a drag was cancelled (Esc order, §10.4). */
  cancel(): boolean
  dispose(): void
}

type Press =
  | { kind: 'tile'; key: string; start: Point; offset: Point; shift: boolean; at: number; moved: boolean; last: Point }
  | { kind: 'group'; groupId: string; folder: boolean; start: Point; origin: Point; moved: boolean; delta: Point }
  | { kind: 'resize'; groupId: string; edge: string; start: Point; origin: Point; from: Rect; moved: boolean; rect: Rect }
  | { kind: 'empty'; start: Point; origin: Point; shift: boolean; moved: boolean; keys: string[] }
  | { kind: 'pan'; last: Point }

function distance(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
}

/** The frame `from` with the dragged edges (n/s/e/w letters of `edge`) moved by (dx, dy). */
function resized(from: Rect, edge: string, dx: number, dy: number): Rect {
  let { x, y, w, h } = from
  if (edge.includes('w')) {
    x += dx
    w -= dx
  } else if (edge.includes('e')) {
    w += dx
  }
  if (edge.includes('n')) {
    y += dy
    h -= dy
  } else if (edge.includes('s')) {
    h += dy
  }
  return { x, y, w, h }
}

export function createPointer(deps: PointerDeps): PointerController {
  const { board, viewport, renderer, store } = deps
  let press: Press | null = null
  let pointerId: number | null = null
  let lastTilePress: { key: string; at: number } | null = null

  function client(event: PointerEvent | MouseEvent): Point {
    return { x: event.clientX, y: event.clientY }
  }

  function startListening(event: PointerEvent): void {
    pointerId = event.pointerId
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
  }

  function stopListening(): void {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    window.removeEventListener('keydown', onKey, true)
    if (pointerId !== null && board.hasPointerCapture(pointerId)) board.releasePointerCapture(pointerId)
    pointerId = null
  }

  function onDown(event: PointerEvent): void {
    // A press whose release never arrived (pointer left the frame, lost capture) is stale:
    // drop it without committing and take the new one.
    if (press !== null) cancel()
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    if (event.button === 1 || (event.button === 0 && deps.spaceHeld())) {
      event.preventDefault()
      if (event.button === 0) deps.panned()
      press = { kind: 'pan', last: client(event) }
      startListening(event)
      board.setPointerCapture(event.pointerId)
      return
    }
    if (event.button !== 0) return
    // Controls with their own click handling.
    if (target.closest('.pencil, .open-feedback, .group-button, .rename-input')) return
    const start = client(event)
    const point = viewport.toCanvas(start.x, start.y)
    const handle = target.closest<HTMLElement>('.group-resize')
    const slot = target.closest<HTMLElement>('.tile-slot')
    if (handle?.dataset.group && handle.dataset.edge) {
      const state = store.getState()
      const group = state.layout.groups.find((g) => g.id === handle.dataset.group)
      const from = group && !group.collapsed ? groupBounds(state.layout, group, { visible: state.visible }) : null
      if (!group || !from) return
      event.preventDefault()
      press = { kind: 'resize', groupId: group.id, edge: handle.dataset.edge, start, origin: point, from, moved: false, rect: from }
    } else if (slot?.dataset.key) {
      const key = slot.dataset.key
      const placement = store.getState().layout.projects.find((p) => keyString(p) === key)
      if (!placement) return
      press = {
        kind: 'tile',
        key,
        start,
        offset: { x: point.x - placement.x, y: point.y - placement.y },
        shift: event.shiftKey,
        at: event.timeStamp,
        moved: false,
        last: point
      }
    } else {
      const groupNode = target.closest<HTMLElement>('.folder-slot, .group-head')
      if (groupNode?.dataset.group) {
        press = {
          kind: 'group',
          groupId: groupNode.dataset.group,
          folder: groupNode.classList.contains('folder-slot'),
          start,
          origin: point,
          moved: false,
          delta: { x: 0, y: 0 }
        }
      } else {
        press = { kind: 'empty', start, origin: point, shift: event.shiftKey, moved: false, keys: [] }
      }
    }
    startListening(event)
  }

  function beginDrag(): void {
    if (pointerId !== null) board.setPointerCapture(pointerId)
    if (press?.kind === 'tile' || press?.kind === 'group' || press?.kind === 'resize') {
      store.setHover(null)
      store.beginGesture('drag')
    }
  }

  function onMove(event: PointerEvent): void {
    if (event.pointerId !== pointerId || !press) return
    if (press.kind === 'pan') {
      const now = client(event)
      viewport.panBy(press.last.x - now.x, press.last.y - now.y)
      press.last = now
      return
    }
    if (!press.moved) {
      if (distance(client(event), press.start) < DRAG_THRESHOLD_PX) return
      press.moved = true
      beginDrag()
    }
    const point = viewport.toCanvas(event.clientX, event.clientY)
    const state = store.getState()
    if (press.kind === 'tile') {
      press.last = point
      renderer.setPreview({
        kind: 'tile',
        key: press.key,
        x: Math.max(CANVAS_MIN_XY, point.x - press.offset.x),
        y: Math.max(CANVAS_MIN_XY, point.y - press.offset.y),
        target: dropTargetAt(state.layout, point, { excludeKey: press.key, visible: state.visible })
      })
    } else if (press.kind === 'group') {
      press.delta = { x: point.x - press.origin.x, y: point.y - press.origin.y }
      renderer.setPreview({ kind: 'group', groupId: press.groupId, dx: press.delta.x, dy: press.delta.y })
    } else if (press.kind === 'resize') {
      press.rect = resized(press.from, press.edge, point.x - press.origin.x, point.y - press.origin.y)
      renderer.setPreview({ kind: 'resize', groupId: press.groupId, rect: press.rect })
    } else {
      const rect = { x: press.origin.x, y: press.origin.y, w: point.x - press.origin.x, h: point.y - press.origin.y }
      press.keys = tilesInRect(state.layout, rect, state.visible)
      renderer.setMarquee(rect, new Set(press.keys))
    }
  }

  function onUp(event: PointerEvent): void {
    if (event.pointerId !== pointerId || !press) return
    const done = press
    press = null
    stopListening()
    if (done.kind === 'pan') return

    if (done.kind === 'tile') {
      if (done.moved) {
        const key = done.key
        const point = done.last
        const to = { x: point.x - done.offset.x, y: point.y - done.offset.y }
        store.endGesture()
        store.updateLayout((layout, s) =>
          dropProject(
            layout,
            key,
            to,
            dropTargetAt(layout, point, { excludeKey: key, visible: s.visible }),
            s.visible
          )
        )
        renderer.setPreview(null)
        return
      }
      const state = store.getState()
      const loaded = state.snapshot.fetchedAt !== null && state.projects.has(done.key)
      if (done.shift) {
        lastTilePress = null
        store.toggleSelection(done.key)
      } else if (lastTilePress?.key === done.key && done.at - lastTilePress.at <= DOUBLE_CLICK_MS) {
        // Second press of a double click: the first one already selected and opened (FR-AVATAR-02 A2).
        lastTilePress = null
        if (loaded) deps.openPicker(done.key)
      } else {
        lastTilePress = { key: done.key, at: done.at }
        store.setSelection([done.key])
        if (loaded) void store.openProject(done.key)
      }
      return
    }

    if (done.kind === 'group') {
      if (done.moved) {
        const { groupId, delta } = done
        store.endGesture()
        store.updateLayout((layout) => moveGroup(layout, groupId, delta.x, delta.y))
        renderer.setPreview(null)
      } else if (done.folder) {
        deps.expand(done.groupId)
      }
      return
    }

    if (done.kind === 'resize') {
      if (done.moved) {
        const { groupId, rect } = done
        store.endGesture()
        store.updateLayout((layout, s) => resizeGroup(layout, groupId, rect, s.visible))
        renderer.setPreview(null)
      }
      return
    }

    // Empty board.
    if (done.moved) {
      renderer.setMarquee(null, new Set())
      const selection = done.shift ? new Set([...store.getState().selection, ...done.keys]) : done.keys
      store.setSelection(selection)
    } else {
      store.setSelection([])
      deps.closePicker()
      board.focus({ preventScroll: true })
    }
  }

  function cancel(): boolean {
    const done = press
    if (!done) return false
    press = null
    stopListening()
    if (done.kind === 'empty') {
      if (done.moved) renderer.setMarquee(null, new Set())
      return false
    }
    if (done.kind === 'pan' || !done.moved) return false
    store.endGesture()
    renderer.setPreview(null)
    return true
  }

  function onCancel(event: PointerEvent): void {
    if (event.pointerId === pointerId) cancel()
  }

  function onKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !press) return
    if (cancel()) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  function onContextMenu(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    const slot = target.closest<HTMLElement>('.tile-slot')
    const groupNode = target.closest<HTMLElement>('.folder-slot, .group-head')
    if (!slot?.dataset.key && !groupNode?.dataset.group) return
    event.preventDefault()
    // A keyboard-opened menu is already showing (keyboard.ts handles the menu key itself).
    if (deps.menuOpen()) return
    cancel()
    const at = client(event)
    if (slot?.dataset.key) {
      const button = renderer.tile(slot.dataset.key)?.button ?? slot
      deps.tileMenu(slot.dataset.key, button, at)
    } else if (groupNode?.dataset.group) {
      const id = groupNode.dataset.group
      const invoker = renderer.frame(id)?.title ?? renderer.folder(id)?.button ?? groupNode
      deps.groupMenu(id, invoker, at)
    }
  }

  board.addEventListener('pointerdown', onDown)
  board.addEventListener('contextmenu', onContextMenu)

  return {
    dragging: () => press !== null && press.kind !== 'pan' && press.kind !== 'empty' && press.moved,
    cancel,
    dispose() {
      cancel()
      board.removeEventListener('pointerdown', onDown)
      board.removeEventListener('contextmenu', onContextMenu)
    }
  }
}
