// List view (design §11, FR-LIST-01..03). The only top-level side effect is registerView (§8.2).
// No selection, no menu, no hover reporting: setHover is never called from the list (§11.3), so the
// list never makes the worker read more (FR-LIST-02 A3).
import { LIST_AVATAR_PX, LIST_ROW_H } from '../../constants'
import { S } from '../../strings'
import { el } from '../dom'
import type { Topic } from '../store'
import { registerView } from '../views'
import { createListRenderer } from './render'
import { createReorder, type Reorder } from './reorder'

const RENDER_TOPICS: readonly Topic[] = ['layout', 'projects', 'messages', 'open', 'settings', 'feedback']

registerView('list', ({ store, shell }) => {
  const root = el('main', { class: 'list', attrs: { 'aria-label': S.regions.list, tabindex: '-1' } })
  root.style.setProperty('--pc-list-row-h', `${LIST_ROW_H}px`)
  root.style.setProperty('--pc-list-avatar', `${LIST_AVATAR_PX}px`)
  const dropLine = el('div', { class: 'list-drop-line', attrs: { 'aria-hidden': 'true' } })
  dropLine.hidden = true

  let reorder: Reorder | null = null
  const renderer = createListRenderer(root, dropLine, {
    open: (key) => void store.openProject(key),
    retry: (key) => void store.openProject(key),
    changeAvatar: (key) => shell.showAvatarPicker(key),
    shouldIgnoreClick: () => reorder?.shouldIgnoreClick() ?? false
  })
  reorder = createReorder({ root, dropLine, renderer, store })

  let subscription: { dispose(): void } | null = null

  return {
    id: 'list',
    root,
    activate() {
      if (subscription) return
      subscription = store.subscribe((state, topics) => {
        if (RENDER_TOPICS.some((topic) => topics.has(topic))) renderer.render(state)
      })
      renderer.render(store.getState())
    },
    deactivate() {
      reorder?.cancel()
      subscription?.dispose()
      subscription = null
    },
    focus() {
      const state = store.getState()
      const current = state.openKey !== null ? renderer.rowButton(state.openKey) : null
      const target = current ?? renderer.rowButtons()[0] ?? root
      target.focus()
    }
  }
})
