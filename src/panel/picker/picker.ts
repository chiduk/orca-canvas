// Avatar picker dialog (design §10.2; FR-AVATAR-02). 10 characters × 12 preset colours plus a
// custom colour, each with aria-pressed on the current value; every change is saved at once with
// setAvatar (no undo, [목업]); Shuffle picks both at random from the presets. Focus is trapped
// inside; Esc, an outside press, Done and Close all close it and return focus to the tile.
import { S } from '../../strings'
import {
  PALETTE_IDS,
  SPRITE_IDS,
  avatarFor,
  customColor,
  isCustomColor,
  keyString,
  randomAvatar,
  setAvatar,
  type AvatarPalette,
  type SpriteId
} from '../../shared/canvas-model'
import { PALETTES, avatarElement, shadesOf } from '../avatars'

/** The custom swatch's chip before a colour is picked: a wheel of the presets' body colours. */
const CUSTOM_WHEEL = `conic-gradient(${[...PALETTE_IDS, PALETTE_IDS[1]].map((id) => PALETTES[id].a).join(', ')})`
import { el, svgIcon } from '../dom'
import type { PanelState, PanelStore } from '../store'

const CLOSE_ICON = ['M18 6 6 18', 'm6 6 12 12']

export type PickerHandle = {
  readonly key: string
  update(state: PanelState): void
  close(): void
}

export function openPicker(options: {
  overlay: HTMLElement
  store: PanelStore
  key: string
  /** Where focus goes when the picker closes (the tile, looked up at close time). */
  returnFocus(): HTMLElement | null
  onClose(): void
}): PickerHandle {
  const { store, key } = options
  let open = true
  let sprite: SpriteId | null = null
  let palette: AvatarPalette | null = null

  function choose(next: { sprite: SpriteId; palette: AvatarPalette }): void {
    store.updateLayout((layout) => setAvatar(layout, key, next))
  }

  const preview = el('span', { class: 'picker-preview' })
  const title = el('span', { class: 'picker-title' })
  const current = el('span', { class: 'picker-current' })
  const closeButton = el(
    'button',
    { class: 'icon-button', attrs: { 'aria-label': S.picker.close }, on: { click: () => close() } },
    [svgIcon(CLOSE_ICON, 14)]
  )
  const head = el('div', { class: 'picker-head' }, [
    preview,
    el('div', { class: 'picker-heading' }, [title, current]),
    closeButton
  ])

  const spriteButtons = SPRITE_IDS.map((id) =>
    el('button', {
      class: 'picker-sprite',
      attrs: { 'aria-label': S.sprite[id], 'aria-pressed': 'false' },
      on: { click: () => palette && choose({ sprite: id, palette }) }
    })
  )
  const paletteButtons = PALETTE_IDS.map((id) => {
    const chip = el('span', { class: 'picker-chip' })
    chip.style.background = PALETTES[id].a
    const button = el(
      'button',
      {
        class: 'picker-swatch',
        attrs: { 'aria-label': S.palette[id], 'aria-pressed': 'false' },
        on: { click: () => sprite && choose({ sprite, palette: id }) }
      },
      [chip]
    )
    button.style.background = PALETTES[id].bg
    return button
  })
  // Custom colour: the native colour input does the picking; the swatch button opens it. The
  // value is saved on `change` (when the person settles), not on every `input` while dragging.
  const customInput = el('input', {
    class: 'picker-color-input',
    attrs: { type: 'color', tabindex: '-1', 'aria-hidden': 'true' }
  })
  customInput.addEventListener('change', () => {
    const color = customColor(customInput.value)
    if (color && sprite) choose({ sprite, palette: color })
  })
  const customChip = el('span', { class: 'picker-chip' })
  const customButton = el(
    'button',
    {
      class: 'picker-swatch picker-custom',
      attrs: { 'aria-label': S.picker.custom, 'aria-pressed': 'false' },
      on: {
        click: () => {
          customInput.value = palette ? shadesOf(palette).a : PALETTES.ocean.a
          const opener = customInput as HTMLInputElement & { showPicker?: () => void }
          try {
            if (opener.showPicker) opener.showPicker()
            else opener.click()
          } catch {
            opener.click()
          }
        }
      }
    },
    [customChip]
  )
  const shuffle = el('button', {
    class: 'text-button',
    text: S.picker.shuffle,
    on: { click: () => choose(randomAvatar(() => store.random())) }
  })
  const done = el('button', { class: 'primary-button', text: S.picker.done, on: { click: () => close() } })

  const root = el('div', { class: 'picker', attrs: { role: 'dialog', 'aria-modal': 'true', tabindex: '-1' } }, [
    head,
    el('div', { class: 'picker-label', text: S.picker.character, attrs: { 'aria-hidden': 'true' } }),
    el('div', { class: 'picker-sprites', attrs: { role: 'group', 'aria-label': S.picker.character } }, spriteButtons),
    el('div', { class: 'picker-label', text: S.picker.colors, attrs: { 'aria-hidden': 'true' } }),
    el('div', { class: 'picker-row' }, [
      el('div', { class: 'picker-swatches', attrs: { role: 'group', 'aria-label': S.picker.colors } }, [
        ...paletteButtons,
        customButton,
        customInput
      ]),
      el('span', { class: 'spacer' }),
      shuffle,
      done
    ])
  ])

  function focusables(): HTMLButtonElement[] {
    return [closeButton, ...spriteButtons, ...paletteButtons, customButton, shuffle, done]
  }

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'Tab') {
      const items = focusables()
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      // From the dialog itself (index -1), Tab goes to the first item and Shift+Tab to the last.
      const next = index < 0 ? (event.shiftKey ? -1 : 0) : event.shiftKey ? index - 1 : index + 1
      event.preventDefault()
      items[(next + items.length) % items.length].focus()
    }
  })

  // Focus that lands outside the open dialog (e.g. a programmatic focus) is brought back.
  function onFocusIn(event: FocusEvent): void {
    if (event.target instanceof Node && root.contains(event.target)) return
    const pressed = spriteButtons.find((b) => b.getAttribute('aria-pressed') === 'true')
    ;(pressed ?? root).focus()
  }

  function onOutside(event: PointerEvent): void {
    if (event.target instanceof Node && root.contains(event.target)) return
    close()
  }

  function close(): void {
    if (!open) return
    open = false
    document.removeEventListener('pointerdown', onOutside, true)
    document.removeEventListener('focusin', onFocusIn, true)
    root.remove()
    const target = options.returnFocus()
    if (target?.isConnected) target.focus()
    options.onClose()
  }

  function update(state: PanelState): void {
    if (!open) return
    const project = state.projects.get(key)
    const placement = state.layout.projects.find((p) => keyString(p) === key)
    if (!project || !placement || !state.visible.has(key)) {
      close()
      return
    }
    const choice = avatarFor(placement)
    if (title.textContent !== S.picker.title(project.name)) {
      title.textContent = S.picker.title(project.name)
      root.setAttribute('aria-label', S.picker.title(project.name))
    }
    if (choice.sprite === sprite && choice.palette === palette) return
    const paletteChanged = choice.palette !== palette
    sprite = choice.sprite
    palette = choice.palette
    current.textContent = S.picker.current(S.sprite[choice.sprite], S.paletteName(choice.palette))
    preview.replaceChildren(avatarElement(choice.sprite, choice.palette))
    spriteButtons.forEach((button, i) => {
      if (paletteChanged) button.replaceChildren(avatarElement(SPRITE_IDS[i], choice.palette))
      button.setAttribute('aria-pressed', String(SPRITE_IDS[i] === choice.sprite))
    })
    paletteButtons.forEach((button, i) => {
      button.setAttribute('aria-pressed', String(PALETTE_IDS[i] === choice.palette))
    })
    const custom = isCustomColor(choice.palette)
    customButton.setAttribute('aria-pressed', String(custom))
    customButton.setAttribute('aria-label', custom ? S.paletteName(choice.palette) : S.picker.custom)
    customButton.style.background = custom ? shadesOf(choice.palette).bg : ''
    customChip.style.background = custom ? choice.palette : CUSTOM_WHEEL
  }

  options.overlay.append(root)
  update(store.getState())
  if (open) {
    const pressed = spriteButtons.find((b) => b.getAttribute('aria-pressed') === 'true')
    ;(pressed ?? closeButton).focus()
    // Registered after this turn so the press that opened the picker does not close it.
    setTimeout(() => {
      if (open) {
        document.addEventListener('pointerdown', onOutside, true)
        document.addEventListener('focusin', onFocusIn, true)
      }
    }, 0)
  }

  return { key, update, close }
}
