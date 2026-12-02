// Generic in-frame menu (design §10.2; FR-GROUP-05: menus are drawn inside the panel frame).
// role="menu" in the shell overlay; roving focus with arrows / Home / End, Enter or Space to run,
// ArrowRight opens a submenu and ArrowLeft closes it, Esc closes one level, Tab or an outside
// press closes everything. An outside press is consumed so it changes nothing (FR-GROUP-05 AC4).
import { el, svgIcon } from '../dom'

const SUBMENU_ICON = ['m9 18 6-6-6-6']

export type MenuItem =
  | { kind: 'item'; label: string; shortcut?: string; danger?: boolean; disabled?: boolean; run(): void }
  | { kind: 'submenu'; label: string; items(): readonly MenuItem[] }
  | { kind: 'separator' }

export type MenuHandle = {
  /** Closes every level; focus goes back to `returnFocus` only when asked. */
  close(restoreFocus?: boolean): void
  isOpen(): boolean
}

type Level = {
  root: HTMLElement
  buttons: HTMLButtonElement[]
  parentButton: HTMLButtonElement | null
}

export function openMenu(options: {
  overlay: HTMLElement
  label: string
  items: readonly MenuItem[]
  /** Client point for the top-left corner. */
  at: { x: number; y: number }
  /** Gets focus back when the menu closes by Esc, Tab or running an item. */
  returnFocus: HTMLElement | null
  onClose(): void
}): MenuHandle {
  const { overlay } = options
  const levels: Level[] = []
  let open = true

  function enabled(level: Level): HTMLButtonElement[] {
    return level.buttons.filter((b) => b.getAttribute('aria-disabled') !== 'true')
  }

  function focusItem(level: Level, index: number): void {
    const items = enabled(level)
    if (items.length === 0) return
    const wrapped = ((index % items.length) + items.length) % items.length
    items[wrapped].focus()
  }

  function place(menu: HTMLElement, x: number, y: number, flipFrom: number | null): void {
    const area = overlay.getBoundingClientRect()
    let left = x - area.left
    let top = y - area.top
    const w = menu.offsetWidth
    const h = menu.offsetHeight
    if (left + w > area.width) left = flipFrom !== null ? flipFrom - area.left - w : area.width - w
    if (top + h > area.height) top = area.height - h
    menu.style.left = `${Math.max(0, left)}px`
    menu.style.top = `${Math.max(0, top)}px`
  }

  function closeFrom(depth: number): void {
    while (levels.length > depth) {
      const level = levels.pop()
      if (!level) break
      level.root.remove()
      level.parentButton?.setAttribute('aria-expanded', 'false')
    }
  }

  function close(restoreFocus: boolean): void {
    if (!open) return
    open = false
    closeFrom(0)
    document.removeEventListener('pointerdown', onOutside, true)
    if (restoreFocus && options.returnFocus?.isConnected) options.returnFocus.focus()
    options.onClose()
  }

  function openSubmenu(depth: number, button: HTMLButtonElement, items: readonly MenuItem[], focus: boolean): void {
    if (levels[depth + 1]?.parentButton === button) {
      if (focus) focusItem(levels[depth + 1], 0)
      return
    }
    closeFrom(depth + 1)
    const parent = levels[depth].root.getBoundingClientRect()
    const rect = button.getBoundingClientRect()
    const level = build(items, depth + 1, button)
    button.setAttribute('aria-expanded', 'true')
    place(level.root, parent.right, rect.top, parent.left)
    if (focus) focusItem(level, 0)
  }

  function build(items: readonly MenuItem[], depth: number, parentButton: HTMLButtonElement | null): Level {
    const root = el('div', {
      class: 'menu',
      attrs: { role: 'menu', 'aria-label': parentButton?.textContent ?? options.label, 'aria-orientation': 'vertical' }
    })
    const level: Level = { root, buttons: [], parentButton }
    levels.push(level)
    for (const item of items) {
      if (item.kind === 'separator') {
        root.append(el('div', { class: 'menu-separator', attrs: { role: 'separator' } }))
        continue
      }
      const button = el('button', {
        class: item.kind === 'item' && item.danger ? 'menu-item danger' : 'menu-item',
        attrs: { role: 'menuitem', tabindex: '-1' }
      })
      button.append(el('span', { class: 'menu-label', text: item.label }))
      if (item.kind === 'item') {
        if (item.shortcut) {
          button.append(el('span', { class: 'menu-shortcut', text: item.shortcut, attrs: { 'aria-hidden': 'true' } }))
          button.setAttribute('aria-keyshortcuts', item.shortcut)
        }
        if (item.disabled) button.setAttribute('aria-disabled', 'true')
        button.addEventListener('click', () => {
          if (item.disabled) return
          close(true)
          item.run()
        })
        button.addEventListener('pointerenter', () => {
          closeFrom(depth + 1)
          button.focus()
        })
      } else {
        button.setAttribute('aria-haspopup', 'menu')
        button.setAttribute('aria-expanded', 'false')
        button.append(svgIcon(SUBMENU_ICON, 14))
        button.addEventListener('click', () => openSubmenu(depth, button, item.items(), true))
        button.addEventListener('pointerenter', () => {
          button.focus()
          openSubmenu(depth, button, item.items(), false)
        })
      }
      level.buttons.push(button)
      root.append(button)
    }
    root.addEventListener('keydown', (event) => onKey(event, depth))
    overlay.append(root)
    return level
  }

  function onKey(event: KeyboardEvent, depth: number): void {
    const level = levels[depth]
    if (!level) return
    const items = enabled(level)
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    let handled = true
    switch (event.key) {
      case 'ArrowDown':
        focusItem(level, index + 1)
        break
      case 'ArrowUp':
        focusItem(level, index < 0 ? -1 : index - 1)
        break
      case 'Home':
        focusItem(level, 0)
        break
      case 'End':
        focusItem(level, -1)
        break
      case 'ArrowRight': {
        const button = items[index]
        if (button?.getAttribute('aria-haspopup') === 'menu') button.click()
        break
      }
      case 'ArrowLeft':
        if (depth > 0) {
          const parent = level.parentButton
          closeFrom(depth)
          parent?.focus()
        }
        break
      case 'Escape':
        if (depth > 0) {
          const parent = level.parentButton
          closeFrom(depth)
          parent?.focus()
        } else {
          close(true)
        }
        break
      case 'Tab':
        close(true)
        break
      case 'Enter':
      case ' ':
        items[index]?.click()
        break
      default:
        handled = false
    }
    if (handled) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  function onOutside(event: PointerEvent): void {
    const target = event.target
    if (target instanceof Node && levels.some((level) => level.root.contains(target))) return
    event.preventDefault()
    event.stopPropagation()
    close(false)
  }

  const first = build(options.items, 0, null)
  place(first.root, options.at.x, options.at.y, null)
  focusItem(first, 0)
  document.addEventListener('pointerdown', onOutside, true)

  return {
    close: (restoreFocus = false) => close(restoreFocus),
    isOpen: () => open
  }
}
