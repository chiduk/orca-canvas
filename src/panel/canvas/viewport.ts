// Scroll/pan, zoom, extent and canvas-point conversion (design §10.1, §10.3; SRS §4.5).
// The board scrolls a sizer of `extent × zoom`; the layer inside it is scaled by `zoom`, so a
// canvas point is `(client − layer origin) / zoom`. This file and dom.ts are the only places that
// read a modifier key: the pinch check below reads `ctrlKey` (SC7 exception).
//
// Canvas (0,0) is drawn at a fixed inset inside the layer (fix pass 1, F2-1): an expanded group's
// header and bubble reserve sit above and left of its top-left member, so a member at
// CANVAS_MIN_XY would otherwise put them off-canvas. Renderer content goes into `layer`, which is
// the inset origin; the stored pan stays `scroll / zoom` (design §10.1), so save and restore agree.
import {
  BUBBLE_RESERVE_H,
  CANVAS_GRID_PX,
  GROUP_HEAD_H,
  GROUP_PAD,
  GROUP_SIDE_INSET,
  LAYOUT_SAVE_DEBOUNCE_MS,
  VIEWPORT_MARGIN_PX,
  ZOOM_STEP
} from '../../constants'
import { normalizeZoom, type Point, type Rect } from '../../shared/canvas-model'
import { el, isMod } from '../dom'

/** Where canvas (0,0) is drawn inside the scaled layer, in canvas units. */
export const LAYER_INSET = {
  x: GROUP_PAD + GROUP_SIDE_INSET,
  y: GROUP_PAD + GROUP_HEAD_H + BUBBLE_RESERVE_H
} as const

export type Viewport = {
  readonly board: HTMLElement
  /** The canvas origin: children are positioned in canvas units. */
  readonly layer: HTMLElement
  zoom(): number
  /** Sizes the sizer and the layer for this zoom and extent (canvas units). When the zoom
   *  changed, the anchor — the pointer of the wheel that asked for it, else the board centre —
   *  stays under the same canvas point. */
  apply(zoom: number, extent: { w: number; h: number }): void
  /** Extent = max over the given rects + VIEWPORT_MARGIN_PX, at least the board's client size. */
  extentOf(rects: Iterable<Rect>, zoom: number): { w: number; h: number }
  toCanvas(clientX: number, clientY: number): Point
  /** The canvas-space area scrolled into view. */
  viewRect(): Rect
  /** viewRect grown by VIEWPORT_MARGIN_PX (bubble culling, N9). */
  cullRect(): Rect
  /** Scrolls to a stored pan (`scroll / zoom`, the inset included). */
  restorePan(panX: number, panY: number): void
  /** Pans by client pixels (middle-button / Space drag). */
  panBy(dx: number, dy: number): void
  /** Drops a pending pan save (the view is being hidden). */
  cancelPending(): void
  dispose(): void
}

export function createViewport(options: {
  board: HTMLElement
  /** Debounced after scrolling stops: the pan to store, in canvas units. */
  onPan(panX: number, panY: number): void
  /** Mod+wheel or pinch asks for this zoom. */
  onZoom(zoom: number): void
  /** Every scroll, at most once per frame (bubble culling). */
  onScroll(): void
}): Viewport {
  const { board } = options
  const layer = el('div', { class: 'origin' })
  layer.style.left = `${LAYER_INSET.x}px`
  layer.style.top = `${LAYER_INSET.y}px`
  const scaled = el('div', { class: 'layer' }, [layer])
  const sizer = el('div', { class: 'sizer' }, [scaled])
  board.append(sizer)

  let zoom = 1
  let sized = { w: 0, h: 0 }
  let anchor: { clientX: number; clientY: number } | null = null
  let panTimer: ReturnType<typeof setTimeout> | null = null
  let frame: number | null = null

  function toCanvas(clientX: number, clientY: number): Point {
    const origin = layer.getBoundingClientRect()
    return { x: (clientX - origin.left) / zoom, y: (clientY - origin.top) / zoom }
  }

  function viewRect(): Rect {
    return {
      x: board.scrollLeft / zoom - LAYER_INSET.x,
      y: board.scrollTop / zoom - LAYER_INSET.y,
      w: board.clientWidth / zoom,
      h: board.clientHeight / zoom
    }
  }

  function onScroll(): void {
    if (frame === null) {
      frame = requestAnimationFrame(() => {
        frame = null
        options.onScroll()
      })
    }
    if (panTimer !== null) clearTimeout(panTimer)
    panTimer = setTimeout(() => {
      panTimer = null
      // A hidden board reports scroll 0; never store that as the pan.
      if (!board.isConnected || board.clientWidth === 0) return
      options.onPan(board.scrollLeft / zoom, board.scrollTop / zoom)
    }, LAYOUT_SAVE_DEBOUNCE_MS)
  }

  function onWheel(event: WheelEvent): void {
    // Mod+wheel zooms; a trackpad pinch arrives as a wheel with ctrlKey set on every platform.
    if (!isMod(event) && !event.ctrlKey) return
    event.preventDefault()
    if (event.deltaY === 0) return
    const next = normalizeZoom(zoom + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP))
    if (next === zoom) return
    anchor = { clientX: event.clientX, clientY: event.clientY }
    options.onZoom(next)
  }

  board.addEventListener('scroll', onScroll, { passive: true })
  board.addEventListener('wheel', onWheel, { passive: false })

  return {
    board,
    layer,
    zoom: () => zoom,
    apply(nextZoom, extent) {
      const zoomChanged = nextZoom !== zoom
      let keep: { canvas: Point; offsetX: number; offsetY: number } | null = null
      if (zoomChanged) {
        const rect = board.getBoundingClientRect()
        const clientX = anchor?.clientX ?? rect.left + board.clientWidth / 2
        const clientY = anchor?.clientY ?? rect.top + board.clientHeight / 2
        keep = { canvas: toCanvas(clientX, clientY), offsetX: clientX - rect.left, offsetY: clientY - rect.top }
      }
      anchor = null
      if (zoomChanged || extent.w !== sized.w || extent.h !== sized.h) {
        zoom = nextZoom
        sized = extent
        sizer.style.width = `${Math.ceil(extent.w * zoom)}px`
        sizer.style.height = `${Math.ceil(extent.h * zoom)}px`
        scaled.style.width = `${extent.w}px`
        scaled.style.height = `${extent.h}px`
        scaled.style.transform = `scale(${zoom})`
        board.style.setProperty('--pc-grid', `${CANVAS_GRID_PX * zoom}px`)
      }
      if (keep) {
        board.scrollLeft = (keep.canvas.x + LAYER_INSET.x) * zoom - keep.offsetX
        board.scrollTop = (keep.canvas.y + LAYER_INSET.y) * zoom - keep.offsetY
      }
    },
    extentOf(rects, forZoom) {
      let w = 0
      let h = 0
      for (const r of rects) {
        w = Math.max(w, r.x + r.w)
        h = Math.max(h, r.y + r.h)
      }
      return {
        w: Math.ceil(Math.max(LAYER_INSET.x + w + VIEWPORT_MARGIN_PX, board.clientWidth / forZoom)),
        h: Math.ceil(Math.max(LAYER_INSET.y + h + VIEWPORT_MARGIN_PX, board.clientHeight / forZoom))
      }
    },
    toCanvas,
    viewRect,
    cullRect() {
      const view = viewRect()
      return {
        x: view.x - VIEWPORT_MARGIN_PX,
        y: view.y - VIEWPORT_MARGIN_PX,
        w: view.w + 2 * VIEWPORT_MARGIN_PX,
        h: view.h + 2 * VIEWPORT_MARGIN_PX
      }
    },
    restorePan(panX, panY) {
      board.scrollLeft = panX * zoom
      board.scrollTop = panY * zoom
    },
    panBy(dx, dy) {
      board.scrollLeft += dx
      board.scrollTop += dy
    },
    cancelPending() {
      if (panTimer !== null) clearTimeout(panTimer)
      panTimer = null
    },
    dispose() {
      board.removeEventListener('scroll', onScroll)
      board.removeEventListener('wheel', onWheel)
      if (panTimer !== null) clearTimeout(panTimer)
      if (frame !== null) cancelAnimationFrame(frame)
    }
  }
}
