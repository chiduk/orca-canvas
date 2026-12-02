// List reorder (design §11.2, §11.3, FR-LIST-03): rows and group sections, by pointer drag and by
// keyboard. Where a row or section goes is decided by the pure functions at the top (tested in
// reorder.test.ts); the layout change itself is always moveListRow / moveListSection from
// canvas-model, committed by one updateLayout after endGesture() (design §8.1).
import { DRAG_THRESHOLD_PX } from '../../constants'
import { moveListRow, moveListSection, UNGROUPED_SECTION, type ListSection } from '../../shared/canvas-model'
import { isMod, isTextInput } from '../dom'
import type { PanelStore } from '../store'
import type { ListRenderer } from './render'

// --- pure targets -----------------------------------------------------------------------------

export type RowTarget = { section: string; index: number }

/** Mod+ArrowUp / ArrowDown on a row: one place within the section; at a section edge, the end /
 *  start of the neighbouring section (the keyboard path for changing group). null = nowhere to go. */
export function keyboardRowTarget(
  sections: readonly ListSection[],
  key: string,
  direction: -1 | 1
): RowTarget | null {
  const si = sections.findIndex((s) => s.keys.includes(key))
  if (si < 0) return null
  const section = sections[si]
  const index = section.keys.indexOf(key)
  if (direction < 0) {
    if (index > 0) return { section: section.id, index: index - 1 }
    const previous = sections[si - 1]
    return previous ? { section: previous.id, index: previous.keys.length } : null
  }
  if (index < section.keys.length - 1) return { section: section.id, index: index + 1 }
  const following = sections[si + 1]
  return following ? { section: following.id, index: 0 } : null
}

/** Mod+ArrowUp / ArrowDown on a group title: its new index among the group sections, or null at
 *  the edge. Ungrouped never moves and is never passed over (it is always last). */
export function keyboardSectionTarget(
  sections: readonly ListSection[],
  groupId: string,
  direction: -1 | 1
): number | null {
  const ids = sections.map((s) => s.id).filter((id) => id !== UNGROUPED_SECTION)
  const index = ids.indexOf(groupId)
  if (index < 0) return null
  const target = index + direction
  return target >= 0 && target < ids.length ? target : null
}

export type Span = { top: number; bottom: number }
export type RowGeometry = { id: string; box: Span; rows: ({ key: string } & Span)[] }
export type DropTarget = RowTarget & { lineY: number }

function nearest<T extends { box: Span }>(items: readonly T[], y: number): T {
  let best = items[0]
  let bestDistance = Infinity
  for (const item of items) {
    const distance = y < item.box.top ? item.box.top - y : y > item.box.bottom ? y - item.box.bottom : 0
    if (distance < bestDistance) {
      best = item
      bestDistance = distance
    }
  }
  return best
}

/** Pointer row drop: the section nearest to y, and the index among that section's rows without
 *  the dragged one (what moveListRow's insert expects). lineY is where the insertion line goes. */
export function rowDropTarget(sections: readonly RowGeometry[], key: string, y: number): DropTarget | null {
  if (sections.length === 0) return null
  const section = nearest(sections, y)
  const others = section.rows.filter((r) => r.key !== key)
  const index = others.filter((r) => (r.top + r.bottom) / 2 < y).length
  let lineY: number
  if (index < others.length) lineY = others[index].top
  else if (others.length > 0) lineY = others[others.length - 1].bottom
  else lineY = section.rows[0]?.top ?? section.box.bottom
  return { section: section.id, index, lineY }
}

/** Pointer section drop: the index among the other group sections (Ungrouped excluded by the
 *  caller). lineY is the top of the section it lands before, or the bottom of the last one. */
export function sectionDropTarget(
  groups: readonly { id: string; box: Span }[],
  groupId: string,
  y: number
): { index: number; lineY: number } | null {
  const self = groups.find((g) => g.id === groupId)
  if (!self) return null
  const others = groups.filter((g) => g.id !== groupId)
  const index = others.filter((g) => (g.box.top + g.box.bottom) / 2 < y).length
  const lineY =
    index < others.length
      ? others[index].box.top
      : others.length > 0
        ? others[others.length - 1].box.bottom
        : self.box.top
  return { index, lineY }
}

/** True when dropping at the target would leave the order as it is. */
export function rowDropIsNoop(sections: readonly ListSection[], key: string, target: RowTarget): boolean {
  const from = sections.find((s) => s.keys.includes(key))
  return !!from && from.id === target.section && from.keys.indexOf(key) === target.index
}

// --- controller -------------------------------------------------------------------------------

type Pending = {
  kind: 'row' | 'section'
  id: string
  pointerId: number
  startX: number
  startY: number
  dragging: boolean
  target: RowTarget | null
}

export type Reorder = {
  /** True while the click that ends (or follows a cancelled) drag must be ignored. */
  shouldIgnoreClick(): boolean
  /** Esc / deactivate: drop any drag without committing. */
  cancel(): void
  dispose(): void
}

export function createReorder(options: {
  root: HTMLElement
  dropLine: HTMLElement
  renderer: ListRenderer
  store: PanelStore
}): Reorder {
  const { root, dropLine, renderer, store } = options
  let pending: Pending | null = null
  let ignoreClick = false
  let swallowUntilUp = false

  function editable(): boolean {
    const mode = store.getState().layoutStatus.mode
    return mode !== 'readonly' && mode !== 'loading'
  }

  function swallowNextClick(): void {
    ignoreClick = true
    setTimeout(() => {
      ignoreClick = false
    }, 0)
  }

  function showLine(clientY: number): void {
    const top = clientY - root.getBoundingClientRect().top + root.scrollTop
    dropLine.style.top = `${Math.round(top)}px`
    dropLine.hidden = false
  }

  function clearVisuals(): void {
    dropLine.hidden = true
    root.classList.remove('dragging')
    root.querySelectorAll('.row.dragging, .list-title.dragging').forEach((node) => node.classList.remove('dragging'))
  }

  function span(node: Element): Span {
    const rect = node.getBoundingClientRect()
    return { top: rect.top, bottom: rect.bottom }
  }

  function rowGeometry(): RowGeometry[] {
    const out: RowGeometry[] = []
    for (const section of renderer.sections()) {
      const element = renderer.sectionElement(section.id)
      if (!element) continue
      const rows: RowGeometry['rows'] = []
      for (const key of section.keys) {
        const button = renderer.rowButton(key)
        if (button) rows.push({ key, ...span(button) })
      }
      out.push({ id: section.id, box: span(element), rows })
    }
    return out
  }

  function sectionGeometry(): { id: string; box: Span }[] {
    const out: { id: string; box: Span }[] = []
    for (const section of renderer.sections()) {
      if (section.id === UNGROUPED_SECTION) continue
      const element = renderer.sectionElement(section.id)
      if (element) out.push({ id: section.id, box: span(element) })
    }
    return out
  }

  function draggedElement(drag: Pending): HTMLElement | null {
    return drag.kind === 'row' ? renderer.rowButton(drag.id) : renderer.sectionTitle(drag.id)
  }

  function update(drag: Pending, clientY: number): void {
    if (drag.kind === 'row') {
      const target = rowDropTarget(rowGeometry(), drag.id, clientY)
      drag.target = target ? { section: target.section, index: target.index } : null
      if (target) showLine(target.lineY)
      else dropLine.hidden = true
    } else {
      const target = sectionDropTarget(sectionGeometry(), drag.id, clientY)
      drag.target = target ? { section: drag.id, index: target.index } : null
      if (target) showLine(target.lineY)
      else dropLine.hidden = true
    }
  }

  function releaseCapture(drag: Pending): void {
    if (root.hasPointerCapture?.(drag.pointerId)) root.releasePointerCapture(drag.pointerId)
  }

  function stopDrag(): Pending | null {
    const drag = pending
    pending = null
    document.removeEventListener('keydown', onEscape, true)
    if (!drag) return null
    clearVisuals()
    if (drag.dragging) {
      releaseCapture(drag)
      store.endGesture()
    }
    return drag
  }

  function onEscape(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !pending?.dragging) return
    event.preventDefault()
    event.stopPropagation()
    stopDrag()
    // The release that follows must not count as a click on the row.
    swallowUntilUp = true
  }

  function onPointerDown(event: PointerEvent): void {
    // A press released outside the list before the threshold leaves a stale `pending`; only a
    // drag in progress blocks a new press.
    if (event.button !== 0 || !event.isPrimary || pending?.dragging) return
    const target = event.target
    const key = renderer.rowKeyOf(target)
    const groupId = key === null ? renderer.titleGroupOf(target) : null
    if (key === null && groupId === null) return
    swallowUntilUp = false
    pending = {
      kind: key !== null ? 'row' : 'section',
      id: (key ?? groupId) as string,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dragging: false,
      target: null
    }
  }

  function onPointerMove(event: PointerEvent): void {
    const drag = pending
    if (!drag || event.pointerId !== drag.pointerId) return
    if (!drag.dragging) {
      const moved = Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY)
      if (moved < DRAG_THRESHOLD_PX) return
      if (!editable()) {
        pending = null
        return
      }
      drag.dragging = true
      store.beginGesture('drag')
      try {
        root.setPointerCapture(drag.pointerId)
      } catch {
        // The pointer is already gone; pointerup / pointercancel will end the drag.
      }
      root.classList.add('dragging')
      draggedElement(drag)?.classList.add('dragging')
      document.addEventListener('keydown', onEscape, true)
    }
    event.preventDefault()
    update(drag, event.clientY)
  }

  function onPointerUp(event: PointerEvent): void {
    if (swallowUntilUp) {
      swallowUntilUp = false
      swallowNextClick()
    }
    const drag = pending
    if (!drag || event.pointerId !== drag.pointerId) return
    if (!drag.dragging) {
      pending = null // a press: the button's click opens the project
      return
    }
    update(drag, event.clientY)
    const target = drag.target
    stopDrag()
    swallowNextClick()
    if (!target) return
    if (drag.kind === 'row') {
      if (rowDropIsNoop(renderer.sections(), drag.id, target)) return
      store.updateLayout((layout, state) =>
        moveListRow(layout, drag.id, target.section, target.index, state.visible)
      )
    } else {
      store.updateLayout((layout, state) => moveListSection(layout, drag.id, target.index, state.visible))
    }
  }

  function onPointerCancel(event: PointerEvent): void {
    if (pending && event.pointerId === pending.pointerId) stopDrag()
  }

  /** After a keyboard move the store re-renders in a microtask; focus the moved element after it. */
  function focusAfterRender(find: () => HTMLElement | null): void {
    queueMicrotask(() => {
      const node = find()
      if (!node) return
      if (document.activeElement !== node) node.focus({ preventScroll: true })
      node.scrollIntoView?.({ block: 'nearest' })
    })
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || isTextInput(event.target) || pending?.dragging) return
    const key = renderer.rowKeyOf(event.target)
    const isRow = key !== null && event.target === renderer.rowButton(key)
    if (isRow && key !== null) {
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault() // A6: never removes a project
        return
      }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      const direction = event.key === 'ArrowUp' ? -1 : 1
      event.preventDefault()
      if (isMod(event)) {
        const target = keyboardRowTarget(renderer.sections(), key, direction)
        if (!target) return
        store.updateLayout((layout, state) =>
          moveListRow(layout, key, target.section, target.index, state.visible)
        )
        focusAfterRender(() => renderer.rowButton(key))
        return
      }
      if (event.altKey || event.shiftKey) return
      const buttons = renderer.rowButtons()
      const next = buttons[buttons.indexOf(event.target as HTMLButtonElement) + direction]
      if (next) {
        next.focus({ preventScroll: true })
        next.scrollIntoView?.({ block: 'nearest' })
      }
      return
    }
    const groupId = renderer.titleGroupOf(event.target)
    if (groupId === null || !isMod(event)) return
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    const index = keyboardSectionTarget(renderer.sections(), groupId, event.key === 'ArrowUp' ? -1 : 1)
    if (index === null) return
    store.updateLayout((layout, state) => moveListSection(layout, groupId, index, state.visible))
    focusAfterRender(() => renderer.sectionTitle(groupId))
  }

  root.addEventListener('pointerdown', onPointerDown)
  root.addEventListener('pointermove', onPointerMove)
  root.addEventListener('pointerup', onPointerUp)
  root.addEventListener('pointercancel', onPointerCancel)
  root.addEventListener('lostpointercapture', onPointerCancel)
  root.addEventListener('keydown', onKeyDown)

  return {
    shouldIgnoreClick: () => ignoreClick,
    cancel() {
      stopDrag()
    },
    dispose() {
      stopDrag()
      root.removeEventListener('pointerdown', onPointerDown)
      root.removeEventListener('pointermove', onPointerMove)
      root.removeEventListener('pointerup', onPointerUp)
      root.removeEventListener('pointercancel', onPointerCancel)
      root.removeEventListener('lostpointercapture', onPointerCancel)
      root.removeEventListener('keydown', onKeyDown)
    }
  }
}
