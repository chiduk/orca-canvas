// Keyed reconciliation of tiles, group frames and folder tiles (design §10.1). Elements are created
// once per key and patched in place; DOM order = tab order = frames (creation order) → folders →
// tiles in readingOrder. A drag is drawn as a preview over the stored layout and never written
// until pointer.ts commits it (§8.1). A group drag leaves the group in place and draws a dotted
// outline where it will land; the group moves when the drag is released. Hover, clock and scroll only touch bubbles (`bubbles`).
import { FOLDER_H, FOLDER_MAX_AVATARS, FOLDER_W, TILE_H, TILE_W } from '../../constants'
import { S } from '../../strings'
import {
  avatarFor,
  clampCoord,
  folderStatus,
  groupBounds,
  groupMembers,
  keyString,
  moveGroup,
  resizeGroup,
  readingOrder,
  type CanvasLayout,
  type Point,
  type Rect
} from '../../shared/canvas-model'
import { bubbleVisible, hostLabels, type FocusFacts } from '../../shared/focus'
import { avatarElement } from '../avatars'
import { el } from '../dom'
import type { PanelState } from '../store'
import { createFolder, createFrame, type FolderHandle, type FrameHandle, type GroupActions } from './group'
import { createTile, type TileActions, type TileBubble, type TileHandle, type TileModel } from './tile'
import type { Viewport } from './viewport'

export type Preview =
  | { kind: 'tile'; key: string; x: number; y: number; target: string | null }
  | { kind: 'group'; groupId: string; dx: number; dy: number }
  /** A border drag: the frame the pointer asks for (resizeGroup clamps it to the members). */
  | { kind: 'resize'; groupId: string; rect: Rect }

export type Renderer = {
  render(state: PanelState): void
  /** Bubbles and raise only, for hover / clock changes (N8). */
  bubbles(state: PanelState): void
  /** Draws a drag preview; null ends it. Only the affected elements are patched while the same
   *  drag continues. */
  setPreview(preview: Preview | null): void
  /** Area select: the rectangle (canvas units) and the keys it touches; null hides it. */
  setMarquee(rect: Rect | null, keys: ReadonlySet<string>): void
  /** Re-cull bubbles after a scroll. */
  cull(): void
  tile(key: string): TileHandle | undefined
  /** Where a tile is drawn now (canvas units, drag preview included), or null. */
  at(key: string): Point | null
  frame(groupId: string): FrameHandle | undefined
  folder(groupId: string): FolderHandle | undefined
  /** The first focusable element in tab order. */
  first(): HTMLElement | null
  dispose(): void
}

function collapsedIds(layout: CanvasLayout): Set<string> {
  return new Set(layout.groups.filter((g) => g.collapsed).map((g) => g.id))
}

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** The delta moveGroup would really apply (it keeps members and the anchor in range). */
function groupDelta(layout: CanvasLayout, groupId: string, dx: number, dy: number): Point {
  const before = layout.groups.find((g) => g.id === groupId)
  const after = moveGroup(layout, groupId, dx, dy).groups.find((g) => g.id === groupId)
  if (!before || !after) return { x: 0, y: 0 }
  return { x: after.anchor.x - before.anchor.x, y: after.anchor.y - before.anchor.y }
}

function shown(status: string | undefined): 'working' | 'attention' | null {
  return status === 'working' || status === 'attention' ? status : null
}

function focusFacts(state: PanelState): FocusFacts {
  const collapsed = collapsedIds(state.layout)
  const collapsedMembers = new Set<string>()
  for (const p of state.layout.projects) {
    if (p.groupId !== null && collapsed.has(p.groupId)) collapsedMembers.add(keyString(p))
  }
  return {
    mode: state.settings.bubbleMode,
    view: 'canvas',
    projects: state.projects,
    visible: state.visible,
    collapsedMembers,
    hoverKey: state.hoverKey,
    openKey: state.openKey,
    selection: state.selection
  }
}

export function createRenderer(options: {
  viewport: Viewport
  tileActions: TileActions
  groupActions: GroupActions
}): Renderer {
  const { viewport } = options
  const layer = viewport.layer
  const tiles = new Map<string, TileHandle>()
  const frames = new Map<string, FrameHandle>()
  const folders = new Map<string, FolderHandle>()
  /** Where each drawn tile is right now (preview included), for bubble culling. */
  const drawnAt = new Map<string, Point>()

  // Non-focusable decorations, drawn above frames and below folders and tiles. The fills are
  // opaque (colours mix over the background), so they must not cover a tile.
  const marquee = el('div', { class: 'marquee' })
  marquee.hidden = true
  const ghost = el('div', { class: 'tile-ghost', attrs: { 'aria-hidden': 'true' } })
  ghost.hidden = true
  let ghostKey: string | null = null
  const slot = el('div', { class: 'landing-slot', attrs: { 'aria-hidden': 'true' } })
  slot.hidden = true
  const groupShadow = el('div', { class: 'group-shadow', attrs: { 'aria-hidden': 'true' } })
  groupShadow.hidden = true
  const decorations = [marquee, ghost, slot, groupShadow]

  let last: PanelState | null = null
  let preview: Preview | null = null
  let marqueeKeys: ReadonlySet<string> = new Set()

  function place(node: HTMLElement, x: number, y: number): void {
    const value = `translate(${x}px, ${y}px)`
    if (node.style.transform !== value) node.style.transform = value
  }

  function arrange(nodes: readonly HTMLElement[]): void {
    const active = document.activeElement
    let cursor: ChildNode | null = layer.firstChild
    for (const node of nodes) {
      if (node === cursor) {
        cursor = cursor.nextSibling
        continue
      }
      layer.insertBefore(node, cursor)
    }
    // Moving a focused node blurs it in some engines; keep focus where the person left it.
    if (active instanceof HTMLElement && active.isConnected && document.activeElement !== active) {
      active.focus({ preventScroll: true })
    }
  }

  /** Where a dragged group would land: its frame (or folder tile) moved by the clamped delta. */
  function groupShadowRect(state: PanelState, groupId: string, dx: number, dy: number): Rect | null {
    const { layout, visible } = state
    const group = layout.groups.find((g) => g.id === groupId)
    if (!group) return null
    const d = groupDelta(layout, groupId, dx, dy)
    if (group.collapsed) return { x: group.anchor.x + d.x, y: group.anchor.y + d.y, w: FOLDER_W, h: FOLDER_H }
    const bounds = groupBounds(layout, group, { visible })
    return bounds ? { ...bounds, x: bounds.x + d.x, y: bounds.y + d.y } : null
  }

  function drawGroupShadow(rect: Rect | null): void {
    if (rect) {
      place(groupShadow, rect.x, rect.y)
      const w = `${rect.w}px`
      const h = `${rect.h}px`
      if (groupShadow.style.width !== w) groupShadow.style.width = w
      if (groupShadow.style.height !== h) groupShadow.style.height = h
    }
    if (groupShadow.hidden !== (rect === null)) groupShadow.hidden = rect === null
  }

  /** Mockup drag cues: the origin ghost and, over an expanded group, the landing slot; for a
   *  group drag, the dotted outline of where it lands. */
  function drawCues(state: PanelState, shadow: Rect | null): void {
    drawGroupShadow(shadow)
    if (preview?.kind !== 'tile') {
      ghost.hidden = true
      slot.hidden = true
      ghostKey = null
      return
    }
    const key = preview.key
    const placement = state.layout.projects.find((p) => keyString(p) === key)
    if (placement && ghostKey !== key) {
      const { sprite, palette } = avatarFor(placement)
      const avatar = avatarElement(sprite, palette)
      avatar.classList.add('tile-avatar')
      ghost.replaceChildren(avatar)
      ghostKey = key
    }
    if (placement) place(ghost, placement.x, placement.y)
    ghost.hidden = !placement
    drawSlot(state.layout)
  }

  function drawSlot(layout: CanvasLayout): void {
    if (preview?.kind !== 'tile') return
    const target = preview.target
    const group = target === null ? undefined : layout.groups.find((g) => g.id === target)
    const show = group !== undefined && !group.collapsed
    if (show) place(slot, clampCoord(preview.x), clampCoord(preview.y))
    if (slot.hidden === show) slot.hidden = !show
  }

  function bubbleFor(key: string, state: PanelState, facts: FocusFacts, view: Rect): TileBubble {
    const message = state.messages.get(key)
    const at = drawnAt.get(key)
    if (!message || !at || !bubbleVisible(key, facts)) return null
    // Bubbles only for tiles inside the scrolled view ± VIEWPORT_MARGIN_PX (N9).
    if (!intersects({ x: at.x, y: at.y, w: TILE_W, h: TILE_H }, view)) return null
    return { message, attention: state.projects.get(key)?.status === 'attention' }
  }

  function bubbles(state: PanelState): void {
    last = state
    const facts = focusFacts(state)
    const view = viewport.cullRect()
    for (const [key, handle] of tiles) {
      handle.setBubble(bubbleFor(key, state, facts, view), state.hoverKey === key, state.now)
    }
  }

  function render(state: PanelState): void {
    last = state
    const { layout, visible } = state
    const collapsed = collapsedIds(layout)
    const groupById = new Map(layout.groups.map((g) => [g.id, g]))
    const hasSnapshot = state.snapshot.fetchedAt !== null
    const labels = hostLabels(state.projects.values())
    const facts = focusFacts(state)
    const dragKey = preview?.kind === 'tile' ? preview.key : undefined
    const dropTarget = preview?.kind === 'tile' ? preview.target : null
    // A group drag draws only its landing outline; the group itself stays put until release.
    const shadow =
      preview?.kind === 'group' ? groupShadowRect(state, preview.groupId, preview.dx, preview.dy) : null
    // A resize preview changes only that group's box.
    const framed =
      preview?.kind === 'resize' ? resizeGroup(layout, preview.groupId, preview.rect, visible) : layout
    const only = state.selection.size === 1 ? [...state.selection][0] : null
    const extentRects: Rect[] = []
    const frameNodes: HTMLElement[] = []
    const otherNodes: HTMLElement[] = []
    const keep = { tiles: new Set<string>(), frames: new Set<string>(), folders: new Set<string>() }

    // Group frames, in creation order.
    const frameModels: { handle: FrameHandle; bounds: Rect; name: string; count: number; id: string }[] = []
    for (const group of framed.groups) {
      if (group.collapsed) continue
      const bounds = groupBounds(framed, group, { visible, excludeKey: dragKey })
      if (!bounds) continue
      let handle = frames.get(group.id)
      if (!handle) {
        handle = createFrame(group.id, options.groupActions)
        frames.set(group.id, handle)
      }
      keep.frames.add(group.id)
      frameModels.push({
        handle,
        bounds,
        name: group.name,
        count: groupMembers(layout, group.id, visible).length,
        id: group.id
      })
      extentRects.push(bounds)
      frameNodes.push(handle.root)
    }

    // Folder tiles of collapsed groups with a drawn member.
    for (const group of layout.groups) {
      if (!group.collapsed) continue
      const members = groupMembers(layout, group.id, visible)
      if (members.length === 0) continue
      let handle = folders.get(group.id)
      if (!handle) {
        handle = createFolder(group.id)
        folders.set(group.id, handle)
      }
      keep.folders.add(group.id)
      const { x, y } = group.anchor
      handle.update({
        name: group.name,
        count: members.length,
        x,
        y,
        avatars: readingOrder(members).slice(0, FOLDER_MAX_AVATARS).map((p) => avatarFor(p)),
        status: folderStatus(members.map((p) => state.projects.get(keyString(p))?.status ?? 'unknown')),
        dropTarget: dropTarget === group.id
      })
      extentRects.push({ x, y, w: FOLDER_W, h: FOLDER_H })
      otherNodes.push(handle.root)
    }

    // Tiles in reading order (stored positions, so a drag never reorders tab order).
    const drawn = readingOrder(
      layout.projects.filter((p) => visible.has(keyString(p)) && (p.groupId === null || !collapsed.has(p.groupId)))
    )
    const tileModels: { handle: TileHandle; model: TileModel; key: string }[] = []
    drawnAt.clear()
    for (const p of drawn) {
      const key = keyString(p)
      let handle = tiles.get(key)
      if (!handle) {
        handle = createTile(key, options.tileActions)
        tiles.set(key, handle)
      }
      keep.tiles.add(key)
      let x = p.x
      let y = p.y
      if (preview?.kind === 'tile' && preview.key === key) {
        x = preview.x
        y = preview.y
      }
      drawnAt.set(key, { x, y })
      const project = hasSnapshot ? state.projects.get(key) : undefined
      const name = project?.name ?? null
      const status = shown(project?.status)
      const message = state.messages.get(key)
      const groupName = p.groupId !== null ? groupById.get(p.groupId)?.name : undefined
      const host = labels.get(key)
      const { sprite, palette } = avatarFor(p)
      const label =
        name === null
          ? S.tile.loadingName
          : S.tile.name({
              name,
              status: status ?? undefined,
              agent: message?.agent,
              message: state.settings.bubbleMode !== 'off' ? message?.text : undefined,
              group: groupName,
              host
            })
      tileModels.push({
        handle,
        key,
        model: {
          x,
          y,
          name,
          sprite,
          palette,
          status,
          label,
          hostLabel: host ?? null,
          selected: state.selection.has(key),
          open: state.openKey === key,
          pencil: only === key && dragKey !== key,
          marquee: marqueeKeys.has(key),
          dragging: dragKey === key,
          raised: state.hoverKey === key,
          feedback: state.openFeedback.get(key) ?? null,
          bubble: null,
          now: state.now
        }
      })
      extentRects.push({ x, y, w: TILE_W, h: TILE_H })
      otherNodes.push(handle.root)
    }

    // Drop what is no longer drawn.
    for (const [key, handle] of tiles) {
      if (keep.tiles.has(key)) continue
      handle.root.remove()
      tiles.delete(key)
    }
    for (const [id, handle] of frames) {
      if (keep.frames.has(id)) continue
      handle.root.remove()
      frames.delete(id)
    }
    for (const [id, handle] of folders) {
      if (keep.folders.has(id)) continue
      handle.root.remove()
      folders.delete(id)
    }

    if (shadow) extentRects.push(shadow)
    const zoom = state.layout.viewport.zoom
    viewport.apply(zoom, viewport.extentOf(extentRects, zoom))

    const view = viewport.cullRect()
    for (const f of frameModels) {
      f.handle.update({ name: f.name, count: f.count, bounds: f.bounds, dropTarget: dropTarget === f.id })
    }
    for (const t of tileModels) {
      t.model.bubble = bubbleFor(t.key, state, facts, view)
      t.handle.update(t.model)
    }
    drawCues(state, shadow)

    arrange([...frameNodes, ...decorations, ...otherNodes])
  }

  function samePreviewTarget(a: Preview | null, b: Preview | null): boolean {
    if (a === null || b === null) return a === b
    if (a.kind === 'tile' && b.kind === 'tile') return a.key === b.key
    if (a.kind === 'group' && b.kind === 'group') return a.groupId === b.groupId
    if (a.kind === 'resize' && b.kind === 'resize') return a.groupId === b.groupId
    return false
  }

  function setDrop(id: string | null, on: boolean): void {
    if (id === null) return
    frames.get(id)?.root.classList.toggle('drop', on)
    folders.get(id)?.button.classList.toggle('drop', on)
  }

  return {
    render,
    bubbles,
    at: (key) => drawnAt.get(key) ?? null,
    setPreview(next) {
      const previous = preview
      preview = next
      if (!last) return
      if (!samePreviewTarget(previous, next)) {
        render(last)
        return
      }
      if (next?.kind === 'tile') {
        tiles.get(next.key)?.setPosition(next.x, next.y)
        drawnAt.set(next.key, { x: next.x, y: next.y })
        const before = previous?.kind === 'tile' ? previous.target : null
        if (before !== next.target) {
          setDrop(before, false)
          setDrop(next.target, true)
        }
        drawSlot(last.layout)
      } else if (next?.kind === 'group') {
        drawGroupShadow(groupShadowRect(last, next.groupId, next.dx, next.dy))
      } else if (next?.kind === 'resize') {
        const layout = resizeGroup(last.layout, next.groupId, next.rect, last.visible)
        const group = layout.groups.find((g) => g.id === next.groupId)
        const bounds = group ? groupBounds(layout, group, { visible: last.visible }) : null
        if (bounds) frames.get(next.groupId)?.setBounds(bounds)
      }
    },
    setMarquee(rect, keys) {
      const before = marqueeKeys
      marqueeKeys = keys
      if (rect) {
        const x = Math.min(rect.x, rect.x + rect.w)
        const y = Math.min(rect.y, rect.y + rect.h)
        place(marquee, x, y)
        marquee.style.width = `${Math.abs(rect.w)}px`
        marquee.style.height = `${Math.abs(rect.h)}px`
      }
      marquee.hidden = rect === null
      for (const key of before) if (!keys.has(key)) tiles.get(key)?.button.classList.remove('marquee')
      for (const key of keys) tiles.get(key)?.button.classList.add('marquee')
    },
    cull() {
      if (last) bubbles(last)
    },
    tile: (key) => tiles.get(key),
    frame: (id) => frames.get(id),
    folder: (id) => folders.get(id),
    first() {
      for (const child of Array.from(layer.children)) {
        if (!(child instanceof HTMLElement) || decorations.includes(child as HTMLDivElement)) continue
        const target = child.querySelector<HTMLElement>('.group-title, .folder, .tile')
        if (target) return target
      }
      return null
    },
    dispose() {
      for (const handle of tiles.values()) handle.root.remove()
      for (const handle of frames.values()) handle.root.remove()
      for (const handle of folders.values()) handle.root.remove()
      tiles.clear()
      frames.clear()
      folders.clear()
      drawnAt.clear()
    }
  }
}
