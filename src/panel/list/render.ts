// List view rendering (design §11.1, FR-LIST-02): one <section> per listSections entry, an <h2> and
// a <ul> of rows. Sections and rows are keyed and patched in place, so focus survives a re-render
// and 300 rows do not rebuild on every snapshot. All text goes through textContent (S4).
import { S } from '../../strings'
import {
  avatarFor,
  keyString,
  listSections,
  UNGROUPED_SECTION,
  type ListSection,
  type ProjectPlacement
} from '../../shared/canvas-model'
import { hostLabels } from '../../shared/focus'
import { avatarElement } from '../avatars'
import { el, svgIcon } from '../dom'
import type { OpenFeedback, PanelState } from '../store'

const PENCIL_ICON = ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z']

const FEEDBACK_TEXT: Record<OpenFeedback['kind'], string> = {
  no_workspace: S.open.noWorkspace,
  needs_desktop: S.open.needsDesktop,
  not_granted: S.open.notGranted,
  failed: S.open.failed
}

export type ListHandlers = {
  /** A row was activated (click, Enter, Space) and is not a loading row. */
  open(key: string): void
  /** `Retry` under a failed open. */
  retry(key: string): void
  /** The row's `Change avatar for {name}` button. */
  changeAvatar(key: string): void
  /** Lets reorder.ts swallow the click that ends a drag. */
  shouldIgnoreClick(): boolean
}

type RowParts = {
  item: HTMLLIElement
  button: HTMLButtonElement
  avatar: HTMLSpanElement
  avatarId: string
  name: HTMLSpanElement
  host: HTMLSpanElement
  message: HTMLSpanElement
  dot: HTMLSpanElement
  pencil: HTMLButtonElement
  feedback: HTMLParagraphElement
  feedbackText: HTMLSpanElement
  retry: HTMLButtonElement
  loading: boolean
}

type SectionParts = {
  section: HTMLElement
  title: HTMLHeadingElement
  rows: HTMLUListElement
}

export type ListRenderer = {
  render(state: PanelState): void
  /** The sections as last rendered (what reorder.ts computes targets from). */
  sections(): readonly ListSection[]
  rowButton(key: string): HTMLButtonElement | null
  /** Key of the row button containing `node` (not its avatar button or feedback line). */
  rowKeyOf(node: EventTarget | null): string | null
  /** Group id of a section title, or null (Ungrouped / not a title). */
  titleGroupOf(node: EventTarget | null): string | null
  sectionTitle(id: string): HTMLHeadingElement | null
  sectionElement(id: string): HTMLElement | null
  /** Row buttons in DOM (= reading) order, across sections. */
  rowButtons(): HTMLButtonElement[]
}

let feedbackSerial = 0

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text
}

function setAttr(node: Element, name: string, value: string | null): void {
  if (value === null) {
    if (node.hasAttribute(name)) node.removeAttribute(name)
  } else if (node.getAttribute(name) !== value) {
    node.setAttribute(name, value)
  }
}

function hideIf(node: HTMLElement, hidden: boolean): void {
  if (node.hidden !== hidden) node.hidden = hidden
}

/** Puts `nodes` as the children of `parent` in this order, moving only what is out of place. */
function syncChildren(parent: HTMLElement, nodes: readonly Node[]): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const current = parent.childNodes[i] ?? null
    if (current !== nodes[i]) parent.insertBefore(nodes[i], current)
  }
  while (parent.childNodes.length > nodes.length) parent.lastChild?.remove()
}

export function createListRenderer(root: HTMLElement, dropLine: HTMLElement, handlers: ListHandlers): ListRenderer {
  const rows = new Map<string, RowParts>()
  const sections = new Map<string, SectionParts>()
  const keyOfNode = new WeakMap<Element, string>()
  const groupOfTitle = new WeakMap<Element, string>()
  let lastSections: ListSection[] = []

  function createRow(key: string): RowParts {
    const avatar = el('span', { class: 'avatar' })
    const name = el('span', { class: 'row-name' })
    const host = el('span', { class: 'row-host' })
    const message = el('span', { class: 'row-message' })
    const fill = el('span', { class: 'row-fill' })
    const dot = el('span', { class: 'dot', attrs: { 'aria-hidden': 'true' } })
    const button = el('button', { class: 'row' }, [avatar, name, host, message, fill, dot])
    button.addEventListener('click', () => {
      if (handlers.shouldIgnoreClick()) return
      if (rows.get(key)?.loading) return
      handlers.open(key)
    })
    const pencil = el(
      'button',
      { class: 'icon-button row-avatar-button', on: { click: () => handlers.changeAvatar(key) } },
      [svgIcon(PENCIL_ICON, 14)]
    )
    const feedbackText = el('span')
    const retry = el('button', {
      class: 'text-button',
      text: S.error.retry,
      on: { click: () => handlers.retry(key) }
    })
    feedbackSerial += 1
    const feedback = el('p', { class: 'row-feedback', attrs: { id: `list-feedback-${feedbackSerial}` } }, [
      feedbackText,
      retry
    ])
    const item = el('li', { class: 'list-item' }, [button, pencil, feedback])
    keyOfNode.set(button, key)
    return {
      item,
      button,
      avatar,
      avatarId: '',
      name,
      host,
      message,
      dot,
      pencil,
      feedback,
      feedbackText,
      retry,
      loading: false
    }
  }

  function patchRow(
    parts: RowParts,
    key: string,
    placement: ProjectPlacement,
    state: PanelState,
    labels: ReadonlyMap<string, string>,
    groupName: string | null
  ): void {
    const project = state.projects.get(key) ?? null
    parts.loading = project === null

    // Avatar: rebuilt only when the choice changes.
    const choice = avatarFor(placement)
    const avatarId = `${choice.sprite}/${choice.palette}`
    if (avatarId !== parts.avatarId) {
      const next = avatarElement(choice.sprite, choice.palette)
      parts.avatar.replaceWith(next)
      parts.avatar = next
      parts.avatarId = avatarId
    }

    // Name, host label, placeholder before the first snapshot (G6).
    parts.name.classList.toggle('placeholder', project === null)
    setText(parts.name, project?.name ?? '')
    const host = project ? labels.get(key) ?? '' : ''
    setText(parts.host, host)
    hideIf(parts.host, host === '')

    // Message: one line, only when bubbles are not Off and one is held (FR-LIST-02 A2/A3).
    const held = project && state.settings.bubbleMode !== 'off' ? state.messages.get(key) ?? null : null
    setText(parts.message, held?.text ?? '')
    hideIf(parts.message, held === null)

    // Status dot (A5 shape in CSS); the state itself is carried by the accessible name.
    const status = project?.status === 'working' || project?.status === 'attention' ? project.status : null
    parts.dot.className = status ? `dot ${status}` : 'dot'
    hideIf(parts.dot, status === null)

    // Accessible name (FR-A11Y-02) and the open marker.
    const label = project
      ? S.tile.name({
          name: project.name,
          status: status ?? undefined,
          agent: held?.agent ?? null,
          message: held?.text,
          group: groupName ?? undefined,
          host: host || undefined
        })
      : S.tile.loadingName
    setAttr(parts.button, 'aria-label', label)
    setAttr(parts.button, 'aria-current', project && key === state.openKey ? 'true' : null)
    setAttr(parts.button, 'aria-disabled', project ? null : 'true')

    // Change avatar: only for a known project.
    hideIf(parts.pencil, project === null)
    parts.item.classList.toggle('has-pencil', project !== null)
    if (project) {
      const pencilLabel = S.tile.changeAvatar(project.name)
      setAttr(parts.pencil, 'aria-label', pencilLabel)
      setAttr(parts.pencil, 'title', pencilLabel)
    }

    // Open feedback: one line under the row, same strings as the canvas.
    const feedback = state.openFeedback.get(key) ?? null
    hideIf(parts.feedback, feedback === null)
    if (feedback) {
      setText(parts.feedbackText, FEEDBACK_TEXT[feedback.kind])
      parts.feedback.classList.toggle('error', feedback.kind === 'failed')
      hideIf(parts.retry, feedback.kind !== 'failed')
    }
    setAttr(parts.button, 'aria-describedby', feedback ? parts.feedback.id : null)
  }

  function createSection(id: string): SectionParts {
    const title = el('h2', { class: 'list-title' })
    const list = el('ul', { class: 'list-rows' })
    const section = el('section', { class: 'list-section' }, [title, list])
    if (id !== UNGROUPED_SECTION) {
      // Focusable so the keyboard can reorder sections (§11.3); Ungrouped is fixed last.
      title.tabIndex = 0
      groupOfTitle.set(title, id)
    }
    return { section, title, rows: list }
  }

  function render(state: PanelState): void {
    const active = document.activeElement
    const hadFocus = active instanceof HTMLElement && root.contains(active) ? active : null

    const next = listSections(state.layout, state.visible)
    const placements = new Map<string, ProjectPlacement>()
    for (const p of state.layout.projects) placements.set(keyString(p), p)
    const labels = hostLabels(state.projects.values())

    const liveSections = new Set<string>()
    const liveRows = new Set<string>()
    const sectionNodes: HTMLElement[] = []
    for (const entry of next) {
      liveSections.add(entry.id)
      let parts = sections.get(entry.id)
      if (!parts) {
        parts = createSection(entry.id)
        sections.set(entry.id, parts)
      }
      const groupName = entry.id === UNGROUPED_SECTION ? null : entry.name ?? ''
      setText(parts.title, groupName ?? S.list.ungrouped)

      const items: HTMLLIElement[] = []
      for (const key of entry.keys) {
        const placement = placements.get(key)
        if (!placement) continue
        liveRows.add(key)
        let row = rows.get(key)
        if (!row) {
          row = createRow(key)
          rows.set(key, row)
        }
        patchRow(row, key, placement, state, labels, groupName)
        items.push(row.item)
      }
      syncChildren(parts.rows, items)
      sectionNodes.push(parts.section)
    }
    for (const id of [...sections.keys()]) if (!liveSections.has(id)) sections.delete(id)
    for (const key of [...rows.keys()]) if (!liveRows.has(key)) rows.delete(key)
    syncChildren(root, [...sectionNodes, dropLine])
    lastSections = next

    // A node moved by syncChildren can drop focus; put it back where it was.
    if (hadFocus && hadFocus.isConnected && document.activeElement !== hadFocus) {
      hadFocus.focus({ preventScroll: true })
    }
  }

  return {
    render,
    sections: () => lastSections,
    rowButton: (key) => rows.get(key)?.button ?? null,
    rowKeyOf(node) {
      let current = node instanceof Element ? node : null
      while (current && current !== root) {
        const key = keyOfNode.get(current)
        if (key !== undefined) return key
        current = current.parentElement
      }
      return null
    },
    titleGroupOf: (node) => (node instanceof Element ? groupOfTitle.get(node) ?? null : null),
    sectionTitle: (id) => sections.get(id)?.title ?? null,
    sectionElement: (id) => sections.get(id)?.section ?? null,
    rowButtons() {
      const out: HTMLButtonElement[] = []
      for (const entry of lastSections) {
        for (const key of entry.keys) {
          const button = rows.get(key)?.button
          if (button) out.push(button)
        }
      }
      return out
    }
  }
}
