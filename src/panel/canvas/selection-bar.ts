// `{n} selected · Group · Clear` (design §10.2; FR-CANVAS-07, FR-GROUP-01). Shown in the overlay
// while two or more drawn tiles are selected and the picker is closed (FR-CANVAS-07 A1). `Group`
// is the bar's one primary action and shows its shortcut as the OS spells it.
import { S } from '../../strings'
import { el, modLabel } from '../dom'

export type SelectionBar = {
  update(count: number, show: boolean): void
  dispose(): void
}

export function createSelectionBar(options: { overlay: HTMLElement; group(): void; clear(): void }): SelectionBar {
  const shortcut = S.shortcut.group(modLabel())
  const count = el('span', { class: 'selection-count' })
  const group = el(
    'button',
    {
      class: 'primary-button',
      attrs: { 'aria-keyshortcuts': modLabel() === '⌘' ? 'Meta+G' : 'Control+G' },
      on: { click: () => options.group() }
    },
    [el('span', { text: S.selection.group }), el('kbd', { class: 'shortcut', text: shortcut, attrs: { 'aria-hidden': 'true' } })]
  )
  const clear = el('button', { class: 'text-button', text: S.selection.clear, on: { click: () => options.clear() } })
  const root = el('div', { class: 'selection-bar', attrs: { role: 'toolbar', 'aria-label': S.selection.count(0) } }, [
    count,
    group,
    clear
  ])
  root.hidden = true
  options.overlay.append(root)

  return {
    update(n, show) {
      const visible = show && n >= 2
      if (root.hidden === visible) root.hidden = !visible
      if (!visible) return
      const text = S.selection.count(n)
      if (count.textContent !== text) {
        count.textContent = text
        root.setAttribute('aria-label', text)
      }
    },
    dispose() {
      root.remove()
    }
  }
}
