// The panel chrome (design §8.3): header, the active view, centred states, the notice line, the
// footer and the live region. Built with DOM APIs only; views fill the main area.
import { LOADING_INDICATOR_DELAY_MS, STALE_NOTICE_MS, ZOOM_STEP } from '../constants'
import { S } from '../strings'
import { ANNOUNCE_IDLE, announceReduce, announceWakeAt, type AnnounceGate } from '../shared/announce'
import { el, svgIcon } from './dom'
import type { PanelState, PanelStore } from './store'
import type { ShellApi, View, ViewId } from './views'

const SIDEBAR_ICON = ['M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z', 'M9 4v16']

type Notice = { text: string; error: boolean; retry: (() => void) | null }

function noticeFor(state: PanelState, store: PanelStore): Notice | null {
  const { layoutStatus: layout, snapshot } = state
  if (layout.mode === 'readonly') return { text: S.error.layoutNewer, error: false, retry: null }
  if (layout.mode === 'memory' && layout.reason === 'load_failed') {
    // Fix pass 1: Retry reloads the layout (layoutSync.retry() via the store).
    return { text: S.error.layoutLoadFailed, error: true, retry: () => store.retrySave() }
  }
  if (layout.mode === 'memory' && layout.reason === 'not_granted') {
    return { text: S.error.layoutNotGranted, error: false, retry: null }
  }
  if (layout.mode === 'memory' && layout.reason === 'too_large') {
    return { text: S.error.layoutTooLarge, error: false, retry: null }
  }
  if (layout.saveError) return { text: S.error.layoutSaveFailed, error: true, retry: () => store.retrySave() }
  if (snapshot.error === 'worker_unreachable') {
    return { text: S.error.workerUnreachable, error: true, retry: () => store.retrySnapshot() }
  }
  if (snapshot.error === 'load_failed') {
    return { text: S.error.loadFailed, error: true, retry: () => store.retrySnapshot() }
  }
  if (snapshot.phase === 'failed' && snapshot.fetchedAt !== null && state.now - snapshot.fetchedAt > STALE_NOTICE_MS) {
    return { text: S.error.stale(Math.floor((state.now - snapshot.fetchedAt) / 60_000)), error: false, retry: null }
  }
  return null
}

export function createShell(
  root: HTMLElement,
  store: PanelStore
): ShellApi & { mount(views: Partial<Record<ViewId, View>>): void } {
  let views: Partial<Record<ViewId, View>> = {}
  let active: View | null = null
  let loadingDue = false
  let focusNextView = false
  let gate: AnnounceGate = ANNOUNCE_IDLE
  let announceTimer: ReturnType<typeof setTimeout> | null = null

  // Header
  const count = el('span', { class: 'count' })
  const viewButton = (id: ViewId, label: string) =>
    el('button', {
      class: 'segment',
      text: label,
      attrs: { 'aria-pressed': 'false' },
      on: {
        click: (event) => {
          // A click from the keyboard (detail 0) moves focus into the new view.
          focusNextView = (event as MouseEvent).detail === 0
          store.setView(id)
        }
      }
    })
  const listButton = viewButton('list', S.header.list)
  const canvasButton = viewButton('canvas', S.header.canvas)
  const toggleButton = el(
    'button',
    {
      class: 'icon-button',
      attrs: { 'aria-label': S.header.toggleLeftList, title: S.header.toggleLeftList },
      on: { click: () => store.toggleLeftSidebar() }
    },
    [svgIcon(SIDEBAR_ICON, 14)]
  )
  const header = el('header', { class: 'bar header' }, [
    el('span', { class: 'label', text: S.header.title }),
    count,
    el('span', { class: 'spacer' }),
    el('div', { class: 'segmented', attrs: { role: 'group', 'aria-label': S.header.viewGroup } }, [
      listButton,
      canvasButton
    ]),
    toggleButton
  ])

  // Main
  const overlay = el('div', { class: 'overlay' })
  const center = el('div', { class: 'center-state' })
  const content = el('div', { class: 'content' }, [center, overlay])

  // Notice line
  const noticeText = el('span', { class: 'notice-text' })
  const noticeRetry = el('button', { class: 'text-button', text: S.error.retry })
  let retryAction: (() => void) | null = null
  noticeRetry.addEventListener('click', () => retryAction?.())
  const notice = el('p', { class: 'notice', attrs: { role: 'status' } }, [noticeText, noticeRetry])

  // Footer
  const hint = el('span', { class: 'hint', text: S.footer.hintAvatar })
  const partial = el('span', { class: 'footnote', text: S.footer.partial })
  const delayed = el('span', { class: 'footnote', text: S.footer.delayed })
  const bubbleButton = el('button', { class: 'text-button', on: { click: () => store.cycleBubbleMode() } })
  const talkButton = el('button', {
    class: 'text-button',
    attrs: { 'aria-label': S.talk.label },
    on: { click: () => store.toggleTalk() }
  })
  const zoom = () => store.getState().layout.viewport.zoom
  const zoomOut = el('button', {
    class: 'icon-button',
    text: '−',
    attrs: { 'aria-label': S.footer.zoomOut },
    on: { click: () => store.setZoom(zoom() - ZOOM_STEP) }
  })
  const zoomReset = el('button', {
    class: 'icon-button zoom',
    attrs: { 'aria-label': S.footer.zoomReset },
    on: { click: () => store.setZoom(1) }
  })
  const zoomIn = el('button', {
    class: 'icon-button',
    text: '+',
    attrs: { 'aria-label': S.footer.zoomIn },
    on: { click: () => store.setZoom(zoom() + ZOOM_STEP) }
  })
  const zoomGroup = el('span', { class: 'zoom-group' }, [zoomOut, zoomReset, zoomIn])
  const footer = el('footer', { class: 'bar footer' }, [
    hint,
    partial,
    delayed,
    el('span', { class: 'spacer' }),
    talkButton,
    bubbleButton,
    zoomGroup
  ])

  const live = el('div', { class: 'visually-hidden', attrs: { 'aria-live': 'polite' } })

  root.replaceChildren(header, content, notice, footer, live)

  function hideIf(node: HTMLElement, hidden: boolean): void {
    if (node.hidden !== hidden) node.hidden = hidden
  }

  function setText(node: HTMLElement, text: string): void {
    if (node.textContent !== text) node.textContent = text
  }

  function blocked(state: PanelState): boolean {
    return state.snapshot.error === 'consent' || state.snapshot.error === 'newer_orca'
  }

  function syncViews(state: PanelState): void {
    const wanted = blocked(state) ? null : views[state.layout.view] ?? null
    if (wanted === active) return
    if (active) {
      active.deactivate()
      active.root.hidden = true
    }
    active = wanted
    if (active) {
      active.root.hidden = false
      active.activate()
      if (focusNextView) active.focus()
    }
    focusNextView = false
  }

  function render(state: PanelState): void {
    const hasSnapshot = state.snapshot.fetchedAt !== null
    const consent = state.snapshot.error === 'consent'
    const isCanvas = state.layout.view === 'canvas'

    setText(count, hasSnapshot && !blocked(state) ? String(state.visible.size) : '')
    listButton.setAttribute('aria-pressed', String(!isCanvas))
    canvasButton.setAttribute('aria-pressed', String(isCanvas))
    hideIf(toggleButton, !state.features.leftSidebarToggle || consent)

    syncViews(state)
    hideIf(overlay, blocked(state))

    let centerText: string[] = []
    if (consent) centerText = [S.error.consent]
    else if (state.snapshot.error === 'newer_orca') centerText = [S.error.newerOrca]
    else if (state.snapshot.phase === 'ok' && state.visible.size === 0) centerText = [S.empty.title, S.empty.body]
    else if (!hasSnapshot && loadingDue && state.snapshot.error === null) centerText = [S.loading]
    const lines = centerText.map((text, i) => el('p', { class: i === 0 ? 'center-title' : 'center-body', text }))
    if (center.textContent !== centerText.join('')) center.replaceChildren(...lines)
    hideIf(center, centerText.length === 0)

    const line = consent ? null : noticeFor(state, store)
    hideIf(notice, line === null)
    notice.classList.toggle('error', line?.error === true)
    setText(noticeText, line?.text ?? '')
    retryAction = line?.retry ?? null
    hideIf(noticeRetry, retryAction === null)

    hideIf(footer, consent)
    hideIf(hint, !isCanvas)
    hideIf(partial, !state.snapshot.truncated)
    hideIf(delayed, !state.snapshot.delayed)
    setText(bubbleButton, S.bubbleMode[state.settings.bubbleMode])
    bubbleButton.setAttribute('aria-label', S.bubbleModeLabel(state.settings.bubbleMode))
    // FR-TALK-03: only when a talk source exists, on the canvas.
    hideIf(talkButton, !isCanvas || state.features.talkSource === 'none')
    setText(talkButton, state.settings.talkAnimation ? S.talk.on : S.talk.off)
    talkButton.setAttribute('aria-pressed', String(state.settings.talkAnimation))
    hideIf(zoomGroup, !isCanvas)
    setText(zoomReset, S.zoomPercent(state.layout.viewport.zoom))
  }

  function flushAnnounce(input: { type: 'offer'; text: string } | { type: 'tick' }): void {
    const out = announceReduce(gate, input, Date.now())
    gate = out.gate
    if (out.emit !== null) {
      live.textContent = ''
      live.textContent = out.emit
    }
    if (announceTimer !== null) clearTimeout(announceTimer)
    announceTimer = null
    const wake = announceWakeAt(gate)
    if (wake !== null) {
      announceTimer = setTimeout(() => flushAnnounce({ type: 'tick' }), Math.max(0, wake - Date.now()))
    }
  }

  setTimeout(() => {
    loadingDue = true
    render(store.getState())
  }, LOADING_INDICATOR_DELAY_MS)
  store.subscribe((state) => render(state))

  return {
    overlay,
    announce(text) {
      flushAnnounce({ type: 'offer', text })
    },
    showAvatarPicker(key) {
      store.setView('canvas')
      const state = store.getState()
      syncViews(state)
      render(state)
      views.canvas?.openAvatarPicker?.(key)
    },
    mount(next) {
      views = next
      for (const view of Object.values(views)) {
        if (!view) continue
        view.root.hidden = true
        content.insertBefore(view.root, center)
      }
      render(store.getState())
    }
  }
}
