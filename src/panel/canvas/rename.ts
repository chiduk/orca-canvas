// Inline group rename (design §10.4; FR-GROUP-05). The name becomes an input; the store holds the
// 'rename' gesture meanwhile, so no layout is written and remote layouts wait (§9). Enter or blur
// commits renameGroup (empty → unchanged, A1), Esc cancels. The commit is one updateLayout made
// after endGesture (§8.1).
import { GROUP_NAME_MAX } from '../../constants'
import { S } from '../../strings'
import { renameGroup } from '../../shared/canvas-model'
import { el } from '../dom'
import type { PanelStore } from '../store'

export type RenameHandle = {
  readonly groupId: string
  commit(): void
  cancel(): void
}

export function startRename(options: {
  store: PanelStore
  groupId: string
  initial: string
  /** The element that shows the name; hidden while the input is shown. */
  host: HTMLElement
  /** Puts the input in the DOM next to the name. */
  place(input: HTMLInputElement): void
  /** Called once, after the input is gone. */
  onEnd(committed: boolean): void
}): RenameHandle {
  const { store, groupId, host } = options
  const input = el('input', {
    class: 'rename-input',
    attrs: { type: 'text', 'aria-label': S.group.nameInput, maxlength: String(GROUP_NAME_MAX), spellcheck: 'false' }
  })
  input.value = options.initial
  let done = false

  function end(commit: boolean): void {
    if (done) return
    done = true
    const value = input.value
    input.removeEventListener('blur', onBlur)
    input.remove()
    host.hidden = false
    store.endGesture()
    if (commit) store.updateLayout((layout) => renameGroup(layout, groupId, value))
    options.onEnd(commit)
  }

  function onBlur(): void {
    end(true)
  }

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      end(true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      end(false)
    }
  })
  // Presses inside the input must not start a header drag or an area select.
  input.addEventListener('pointerdown', (event) => event.stopPropagation())
  input.addEventListener('blur', onBlur)

  store.beginGesture('rename')
  host.hidden = true
  options.place(input)
  input.focus()
  input.select()

  return {
    groupId,
    commit: () => end(true),
    cancel: () => end(false)
  }
}
