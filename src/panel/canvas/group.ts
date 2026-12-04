// Group frame + header, and the folder tile of a collapsed group (design §10.2; FR-GROUP-03/04).
// Geometry comes from canvas-model (groupBounds, anchor); this file only draws it. The frame body
// lets presses through to the board (area select); only the header and the border handles take
// pointer input.
import { S } from '../../strings'
import type { AvatarPalette, ProjectStatus, Rect, SpriteId } from '../../shared/canvas-model'
import { avatarElement } from '../avatars'
import { el, svgIcon } from '../dom'

const CHEVRON_ICON = ['m6 9 6 6 6-6']
const MORE_ICON = ['M5 12h.01', 'M12 12h.01', 'M19 12h.01']
const UNGROUP_ICON = [
  'M6 4h6a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z',
  'M12 14h6a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1z'
]

export type GroupActions = {
  collapse(groupId: string): void
  actions(groupId: string, button: HTMLElement): void
  ungroup(groupId: string): void
}

export type FrameModel = {
  name: string
  count: number
  bounds: Rect
  /** A dragged tile would land in this group (frame turns solid). */
  dropTarget: boolean
}

export type FrameHandle = {
  readonly id: string
  readonly root: HTMLElement
  /** Focusable header title: F2, Enter, arrows, Delete, menu key (keyboard.ts). */
  readonly title: HTMLElement
  /** The name text; rename.ts hides it while the input is shown. */
  readonly nameText: HTMLElement
  readonly head: HTMLElement
  update(model: FrameModel): void
  setPosition(x: number, y: number): void
  /** Position and size, for a resize preview. */
  setBounds(bounds: Rect): void
}

/** Border handles: pointer only (the keyboard path is Alt+arrows on the title, keyboard.ts). */
export const RESIZE_EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const
export type ResizeEdge = (typeof RESIZE_EDGES)[number]

export type FolderModel = {
  name: string
  count: number
  x: number
  y: number
  avatars: readonly { sprite: SpriteId; palette: AvatarPalette }[]
  /** folderStatus over the drawn members; only working / attention draw a dot. */
  status: ProjectStatus
  dropTarget: boolean
}

export type FolderHandle = {
  readonly id: string
  /** Positioned slot; holds the button and, while renaming, the input. */
  readonly root: HTMLDivElement
  readonly button: HTMLButtonElement
  readonly nameText: HTMLElement
  update(model: FolderModel): void
  setPosition(x: number, y: number): void
}

function setAttr(node: Element, name: string, value: string): void {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value)
}

function setText(node: Node, text: string): void {
  if (node.textContent !== text) node.textContent = text
}

function positioner(root: HTMLElement): (x: number, y: number) => void {
  let x = Number.NaN
  let y = Number.NaN
  return (nextX, nextY) => {
    if (nextX === x && nextY === y) return
    x = nextX
    y = nextY
    root.style.transform = `translate(${x}px, ${y}px)`
  }
}

export function createFrame(id: string, actions: GroupActions): FrameHandle {
  const nameText = el('span', { class: 'group-name' })
  const count = el('span', { class: 'group-count', attrs: { 'aria-hidden': 'true' } })
  const title = el('span', { class: 'group-title', attrs: { tabindex: '0', role: 'button', 'data-group': id } }, [
    nameText,
    count
  ])
  const collapse = el('button', { class: 'icon-button group-button', on: { click: () => actions.collapse(id) } }, [
    svgIcon(CHEVRON_ICON, 14)
  ])
  const more = el(
    'button',
    {
      class: 'icon-button group-button',
      attrs: { 'aria-label': S.group.actions, 'aria-haspopup': 'menu' },
      on: { click: () => actions.actions(id, more) }
    },
    [svgIcon(MORE_ICON, 14)]
  )
  const ungroup = el('button', { class: 'icon-button group-button', on: { click: () => actions.ungroup(id) } }, [
    svgIcon(UNGROUP_ICON, 14)
  ])
  const head = el('div', { class: 'group-head', attrs: { 'data-group': id } }, [title, collapse, more, ungroup])
  const handles = RESIZE_EDGES.map((edge) =>
    el('div', { class: `group-resize ${edge}`, attrs: { 'aria-hidden': 'true', 'data-group': id, 'data-edge': edge } })
  )
  const root = el('section', { class: 'group', attrs: { role: 'group' } }, [head, ...handles])
  const setPosition = positioner(root)
  let size = ''
  function setBounds(bounds: Rect): void {
    setPosition(bounds.x, bounds.y)
    const nextSize = `${bounds.w}x${bounds.h}`
    if (nextSize === size) return
    size = nextSize
    root.style.width = `${bounds.w}px`
    root.style.height = `${bounds.h}px`
  }

  return {
    id,
    root,
    title,
    nameText,
    head,
    setPosition,
    setBounds,
    update(m) {
      setBounds(m.bounds)
      setText(nameText, m.name)
      setText(count, String(m.count))
      setAttr(root, 'aria-label', m.name)
      setAttr(title, 'aria-label', S.group.header(m.name, m.count))
      setAttr(collapse, 'aria-label', S.group.collapse(m.name))
      setAttr(ungroup, 'aria-label', S.group.ungroup(m.name))
      root.classList.toggle('drop', m.dropTarget)
    }
  }
}

export function createFolder(id: string): FolderHandle {
  const stack = el('span', { class: 'folder-stack', attrs: { 'aria-hidden': 'true' } })
  const dot = el('span', { class: 'dot', attrs: { 'aria-hidden': 'true' } })
  const nameText = el('span', { class: 'folder-name' })
  const label = el('span', { class: 'folder-label', attrs: { 'aria-hidden': 'true' } }, [nameText])
  const button = el('button', { class: 'folder', attrs: { 'data-group': id } }, [stack, dot, label])
  const root = el('div', { class: 'folder-slot', attrs: { 'data-group': id } }, [button])
  const setPosition = positioner(root)
  let stackId = ''

  return {
    id,
    root,
    button,
    nameText,
    setPosition,
    update(m) {
      setPosition(m.x, m.y)
      const nextStack = m.avatars.map((a) => `${a.sprite}/${a.palette}`).join(',')
      if (nextStack !== stackId) {
        stackId = nextStack
        stack.replaceChildren(
          ...m.avatars.map((a) => {
            const mini = avatarElement(a.sprite, a.palette)
            mini.classList.add('mini')
            return mini
          })
        )
      }
      setText(nameText, `${m.name} · ${m.count}`)
      // W4: the folder's name carries its status, as a tile's does (FR-A11Y-02).
      setAttr(button, 'aria-label', S.group.folderWithStatus(m.name, m.count, m.status))
      const shown = m.status === 'working' || m.status === 'attention'
      dot.className = shown ? `dot ${m.status}` : 'dot'
      dot.hidden = !shown
      button.classList.toggle('drop', m.dropTarget)
    }
  }
}
