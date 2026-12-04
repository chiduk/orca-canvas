// Canvas key map (design §10.4; FR-A11Y-01). Ignored while a text input has focus (A2). Every drag
// has a keyboard path: arrows move tiles and groups, Alt+arrows resize a group's frame (right and
// bottom edges), the tile menu changes groups. Delete and
// Backspace never remove a project (A6): on a tile they do nothing; on a group they ungroup only.
import { NUDGE_LARGE_PX, NUDGE_PX } from '../../constants'
import { moveGroup, nudgeProjects, resizeGroupBy } from '../../shared/canvas-model'
import { isMod, isTextInput } from '../dom'
import type { PanelStore } from '../store'

export type KeyboardDeps = {
  board: HTMLElement
  store: PanelStore
  /** Esc order: cancel drag → close menu → close picker → cancel rename → clear selection. */
  escape(): void
  /** Mod+G with two or more drawn tiles selected. */
  group(): void
  tileMenu(key: string, invoker: HTMLElement): void
  groupMenu(groupId: string, invoker: HTMLElement): void
  rename(groupId: string): void
  collapse(groupId: string): void
  expand(groupId: string): void
  ungroup(groupId: string): void
}

export type KeyboardController = {
  /** Space is held down (Space + drag pans, §10.3). */
  spaceHeld(): boolean
  /** A pan used this Space press; releasing Space then does not toggle the selection. */
  panned(): void
  dispose(): void
}

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
}

export function createKeyboard(deps: KeyboardDeps): KeyboardController {
  const { board, store } = deps
  let spaceDown = false
  let spaceTile: string | null = null
  let spacePanned = false

  function visibleSelection(): string[] {
    const state = store.getState()
    return [...state.selection].filter((key) => state.visible.has(key))
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (isTextInput(event.target)) return
    const target = event.target instanceof HTMLElement ? event.target : null
    if (!target) return
    const key = event.key

    if (key === 'Escape') {
      event.preventDefault()
      deps.escape()
      return
    }
    if ((key === 'g' || key === 'G') && isMod(event) && !event.altKey && !event.shiftKey) {
      if (visibleSelection().length >= 2) {
        event.preventDefault()
        deps.group()
      }
      return
    }

    const isTile = target.classList.contains('tile') && target.dataset.key !== undefined
    const groupId = target.dataset.group
    const isGroup = groupId !== undefined && (target.classList.contains('group-title') || target.classList.contains('folder'))
    const isFolder = isGroup && target.classList.contains('folder')
    const menuKey = key === 'ContextMenu' || (key === 'F10' && event.shiftKey)
    const arrow = ARROWS[key]
    const step = event.shiftKey ? NUDGE_LARGE_PX : NUDGE_PX

    // A held Enter / Space on a group title or folder must not flip it open and shut repeatedly.
    if (isGroup && event.repeat && (key === 'Enter' || key === ' ')) {
      event.preventDefault()
      return
    }

    // Space on a group title acts like Enter (it is a role="button").
    if (key === ' ' && isGroup && !isFolder && groupId !== undefined) {
      event.preventDefault()
      deps.collapse(groupId)
      return
    }

    if (key === ' ') {
      if (!spaceDown) {
        spaceDown = true
        spacePanned = false
        spaceTile = isTile ? (target.dataset.key ?? null) : null
      }
      // Space on the board or a tile must not scroll the board or click the tile button.
      if (isTile || target === board) event.preventDefault()
      return
    }

    if (isTile) {
      const tileKey = target.dataset.key as string
      if (key === 'Enter') {
        event.preventDefault()
        const state = store.getState()
        if (state.snapshot.fetchedAt !== null && state.projects.has(tileKey)) void store.openProject(tileKey)
      } else if (arrow) {
        event.preventDefault()
        const keys = store.getState().selection.has(tileKey) ? visibleSelection() : [tileKey]
        store.updateLayout((layout) => nudgeProjects(layout, keys, arrow[0] * step, arrow[1] * step), {
          save: 'debounced'
        })
      } else if (menuKey) {
        event.preventDefault()
        deps.tileMenu(tileKey, target)
      } else if (key === 'Delete' || key === 'Backspace') {
        event.preventDefault() // A6: nothing.
      }
      return
    }

    if (isGroup && groupId !== undefined) {
      if (key === 'F2') {
        event.preventDefault()
        deps.rename(groupId)
      } else if (key === 'Enter') {
        event.preventDefault()
        if (isFolder) deps.expand(groupId)
        else deps.collapse(groupId)
      } else if (arrow && event.altKey && !isFolder) {
        event.preventDefault()
        store.updateLayout(
          (layout, s) => resizeGroupBy(layout, groupId, arrow[0] * step, arrow[1] * step, s.visible),
          { save: 'debounced' }
        )
      } else if (arrow) {
        event.preventDefault()
        store.updateLayout((layout) => moveGroup(layout, groupId, arrow[0] * step, arrow[1] * step), {
          save: 'debounced'
        })
      } else if (key === 'Delete' || key === 'Backspace') {
        event.preventDefault()
        deps.ungroup(groupId)
      } else if (menuKey) {
        event.preventDefault()
        deps.groupMenu(groupId, target)
      }
    }
  }

  // On window: Space may be released after focus left the board (a pan, a click elsewhere).
  function onKeyUp(event: KeyboardEvent): void {
    if (event.key !== ' ' || !spaceDown) return
    spaceDown = false
    const tile = spaceTile
    spaceTile = null
    if (tile === null) return
    // No native click on the tile button: Space selects, it never opens (FR-A11Y-01).
    if (event.target instanceof HTMLElement && event.target.dataset.key === tile) event.preventDefault()
    if (!spacePanned && !isTextInput(event.target)) store.toggleSelection(tile)
  }

  function onBlur(): void {
    spaceDown = false
    spaceTile = null
  }

  board.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)

  return {
    spaceHeld: () => spaceDown,
    panned() {
      spacePanned = true
    },
    dispose() {
      board.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }
}
