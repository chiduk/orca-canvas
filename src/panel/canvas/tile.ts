// One project tile (design §10.2): avatar, status dot, label (+ host label), selected / open state,
// inline open feedback and the pencil. The tile is a <button>; everything else that is
// interactive (pencil, Retry) sits beside it in the positioned slot, never inside it.
// Every write is guarded so a re-render that changes nothing touches nothing (N8).
import { TILE_W } from '../../constants'
import { S } from '../../strings'
import type { AvatarPalette, SpriteId } from '../../shared/canvas-model'
import type { BubbleMessage } from '../../protocol'
import { avatarElement } from '../avatars'
import { el, svgIcon } from '../dom'
import type { OpenFeedback } from '../store'
import { createBubble, type BubbleHandle } from './bubble'

const PENCIL_ICON = ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z']

export type TileBubble = { message: BubbleMessage; attention: boolean } | null

export type TileModel = {
  x: number
  y: number
  /** null before the first snapshot (G6): placeholder label, not openable. */
  name: string | null
  sprite: SpriteId
  palette: AvatarPalette
  status: 'working' | 'attention' | null
  /** Accessible name (S.tile.name / S.tile.loadingName). */
  label: string
  hostLabel: string | null
  selected: boolean
  open: boolean
  /** The pencil shows when this is the only selected tile. */
  pencil: boolean
  /** Inside the area-select rectangle right now. */
  marquee: boolean
  dragging: boolean
  /** Pointer over: this tile's bubble draws on top. */
  raised: boolean
  feedback: OpenFeedback | null
  bubble: TileBubble
  now: number
}

export type TileActions = {
  pencil(key: string): void
  retry(key: string): void
  hover(key: string | null): void
}

export type TileHandle = {
  readonly key: string
  readonly root: HTMLDivElement
  readonly button: HTMLButtonElement
  update(model: TileModel): void
  setPosition(x: number, y: number): void
  /** Bubble and raise only (hover, clock, scroll) — no other element is touched (N8). */
  setBubble(bubble: TileBubble, raised: boolean, now: number): void
}

export const FEEDBACK_TEXT: Record<OpenFeedback['kind'], string> = {
  no_workspace: S.open.noWorkspace,
  needs_desktop: S.open.needsDesktop,
  not_granted: S.open.notGranted,
  failed: S.open.failed
}

let nextId = 0

function setAttr(node: Element, name: string, value: string | null): void {
  if (value === null) {
    if (node.hasAttribute(name)) node.removeAttribute(name)
  } else if (node.getAttribute(name) !== value) {
    node.setAttribute(name, value)
  }
}

function setText(node: Node, text: string): void {
  if (node.textContent !== text) node.textContent = text
}

function hideIf(node: HTMLElement, hidden: boolean): void {
  if (node.hidden !== hidden) node.hidden = hidden
}

function setClass(node: Element, value: string): void {
  if (node.className !== value) node.className = value
}

export function createTile(key: string, actions: TileActions): TileHandle {
  const dot = el('span', { class: 'dot', attrs: { 'aria-hidden': 'true' } })
  let avatar: HTMLSpanElement | null = null
  let avatarId = ''
  const name = el('span', { class: 'tile-name' })
  const host = el('span', { class: 'tile-host' })
  const labelLine = el('span', { class: 'tile-label' }, [name, host])
  const button = el('button', { class: 'tile', attrs: { 'data-key': key } }, [labelLine])

  const pencil = el(
    'button',
    { class: 'pencil icon-button', on: { click: () => actions.pencil(key) } },
    [svgIcon(PENCIL_ICON, 14)]
  )
  pencil.style.left = `${TILE_W}px`
  const feedbackId = `pc-open-feedback-${(nextId += 1)}`
  const feedbackText = el('span', { class: 'feedback-text' })
  const retry = el('button', { class: 'text-button', text: S.error.retry, on: { click: () => actions.retry(key) } })
  const feedback = el('div', { class: 'open-feedback', attrs: { id: feedbackId } }, [feedbackText, retry])
  let bubble: BubbleHandle | null = null

  const root = el('div', { class: 'tile-slot', attrs: { 'data-key': key } }, [button, pencil, feedback])
  root.addEventListener('pointerenter', () => actions.hover(key))
  root.addEventListener('pointerleave', () => actions.hover(null))

  let x = Number.NaN
  let y = Number.NaN

  function setPosition(nextX: number, nextY: number): void {
    if (nextX === x && nextY === y) return
    x = nextX
    y = nextY
    root.style.transform = `translate(${x}px, ${y}px)`
  }

  function setBubble(next: TileBubble, raised: boolean, now: number): void {
    if (root.classList.contains('raised') !== raised) root.classList.toggle('raised', raised)
    if (next) {
      if (!bubble) {
        bubble = createBubble()
        root.append(bubble.root)
      }
      bubble.update(next.message, next.attention, now)
    } else if (bubble) {
      bubble.root.remove()
      bubble = null
    }
  }

  function toggle(node: Element, name: string, on: boolean): void {
    if (node.classList.contains(name) !== on) node.classList.toggle(name, on)
  }

  return {
    key,
    root,
    button,
    setPosition,
    setBubble,
    update(m) {
      setPosition(m.x, m.y)
      const id = `${m.sprite}/${m.palette}`
      if (id !== avatarId) {
        const next = avatarElement(m.sprite, m.palette)
        next.classList.add('tile-avatar')
        next.append(dot)
        if (avatar) avatar.replaceWith(next)
        else button.prepend(next)
        avatar = next
        avatarId = id
      }
      setClass(dot, m.status ? `dot ${m.status}` : 'dot')
      hideIf(dot, m.status === null)

      setText(name, m.name ?? '')
      toggle(name, 'placeholder', m.name === null)
      setText(host, m.hostLabel ?? '')
      hideIf(host, m.hostLabel === null)

      setAttr(button, 'aria-label', m.label)
      setAttr(button, 'aria-pressed', String(m.selected))
      setAttr(button, 'aria-current', m.open ? 'true' : null)
      setAttr(button, 'aria-disabled', m.name === null ? 'true' : null)
      setAttr(button, 'aria-describedby', m.feedback ? feedbackId : null)
      toggle(button, 'selected', m.selected)
      toggle(button, 'open', m.open)
      toggle(button, 'marquee', m.marquee)
      toggle(root, 'dragging', m.dragging)

      hideIf(pencil, !m.pencil || m.name === null)
      if (!pencil.hidden) setAttr(pencil, 'aria-label', S.tile.changeAvatar(m.name ?? ''))

      hideIf(feedback, m.feedback === null)
      if (m.feedback) {
        setText(feedbackText, FEEDBACK_TEXT[m.feedback.kind])
        toggle(feedback, 'error', m.feedback.kind === 'failed')
        hideIf(retry, m.feedback.kind !== 'failed')
      }

      setBubble(m.bubble, m.raised, m.now)
    }
  }
}
