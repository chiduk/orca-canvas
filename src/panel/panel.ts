// The canvas panel (SRS §3.3). It owns the layout in storage (`canvas.v1`) and asks the worker
// for projects and status. Groups, bubbles, the avatar picker and the talk animation come next.
import type { ProjectView, Snapshot } from '../protocol'
import { paintAvatar, SPRITES } from './avatars'
import {
  autoPlace,
  avatarFor,
  GRID_COL,
  GRID_ORIGIN,
  keyString,
  LAYOUT_KEY,
  LAYOUT_UNREADABLE_KEY,
  readLayout,
  sameProject,
  SPRITE_IDS,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
  type CanvasLayout,
  type ProjectPlacement
} from '../shared/canvas-model'

const DRAG_THRESHOLD_PX = 4
const NUDGE_PX = 8
const REFRESH_DEBOUNCE_MS = 300
const ZOOM_SAVE_DEBOUNCE_MS = 400

const board = document.getElementById('board') as HTMLElement
const layer = document.getElementById('layer') as HTMLElement
const notice = document.getElementById('notice') as HTMLElement
const count = document.getElementById('count') as HTMLElement
const zoomReset = document.getElementById('zoom-reset') as HTMLButtonElement

const writerId = `p-${Math.random().toString(16).slice(2, 6)}`
let layout: CanvasLayout = readLayout(null, writerId).layout
let readOnly = false
let projects: ProjectView[] = []
let dragging: { key: string; offsetX: number; offsetY: number; startX: number; startY: number; moved: boolean } | null = null

function showNotice(text: string | null): void {
  notice.hidden = text === null
  notice.textContent = text ?? ''
}

function columns(): number {
  return Math.max(1, Math.floor((board.clientWidth / layout.viewport.zoom - GRID_ORIGIN) / GRID_COL))
}

async function saveLayout(): Promise<void> {
  if (readOnly) return
  layout = { ...layout, updatedAt: Date.now(), writerId }
  await orca.storage.set(LAYOUT_KEY, layout)
}

async function loadLayout(): Promise<void> {
  const raw = await orca.storage.get(LAYOUT_KEY)
  const read = readLayout(raw, writerId)
  readOnly = read.kind === 'newer'
  if (read.kind === 'unreadable') {
    // Keep what could not be read; never silently drop someone's layout (SRS §5.2).
    if ((await orca.storage.get(LAYOUT_UNREADABLE_KEY)) === null) {
      await orca.storage.set(LAYOUT_UNREADABLE_KEY, raw)
    }
  }
  layout = read.layout
  if (readOnly) showNotice('This layout was saved by a newer version of Project Canvas.')
}

function placementOf(key: string): ProjectPlacement | undefined {
  return layout.projects.find((p) => keyString(p) === key)
}

function render(): void {
  layer.style.transform = `scale(${layout.viewport.zoom})`
  zoomReset.textContent = `${Math.round(layout.viewport.zoom * 100)}%`
  const visible = projects.filter((p) => !p.hidden)
  count.textContent = String(visible.length)
  layer.replaceChildren(
    ...visible.flatMap((project) => {
      const placement = layout.projects.find((p) => sameProject(p, project))
      return placement ? [renderTile(project, placement)] : []
    })
  )
}

function renderTile(project: ProjectView, placement: ProjectPlacement): HTMLElement {
  const key = keyString(project)
  const tile = document.createElement('button')
  tile.type = 'button'
  tile.className = 'tile'
  if (!project.canOpen) tile.classList.add('disabled')
  if (dragging?.key === key) tile.classList.add('dragging')
  tile.dataset.key = key
  tile.style.left = `${placement.x}px`
  tile.style.top = `${placement.y}px`
  tile.setAttribute('aria-label', `${project.name}${statusLabel(project)}`)

  const { sprite, palette } = avatarFor(placement)
  const avatar = document.createElement('span')
  avatar.className = 'avatar'
  const pixels = document.createElement('canvas')
  paintAvatar(pixels, sprite, palette)
  avatar.append(pixels)
  if (project.status === 'working' || project.status === 'attention') {
    const dot = document.createElement('span')
    dot.className = `dot ${project.status}`
    avatar.append(dot)
  }
  const name = document.createElement('span')
  name.className = 'name'
  name.textContent = project.name

  tile.append(avatar, name)
  tile.addEventListener('pointerdown', (event) => startDrag(event, key))
  tile.addEventListener('dblclick', () => void cycleAvatar(key))
  tile.addEventListener('keydown', (event) => void onTileKey(event, project, key))
  return tile
}

function statusLabel(project: ProjectView): string {
  if (project.status === 'attention') return ', needs you'
  if (project.status === 'working') return ', agent working'
  return ''
}

function canvasPoint(event: PointerEvent): { x: number; y: number } {
  const rect = board.getBoundingClientRect()
  const zoom = layout.viewport.zoom
  return { x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom }
}

function startDrag(event: PointerEvent, key: string): void {
  const placement = placementOf(key)
  if (!placement || event.button !== 0) return
  const point = canvasPoint(event)
  dragging = {
    key,
    offsetX: point.x - placement.x,
    offsetY: point.y - placement.y,
    startX: event.clientX,
    startY: event.clientY,
    moved: false
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

board.addEventListener('pointermove', (event) => {
  if (!dragging) return
  const distance = Math.abs(event.clientX - dragging.startX) + Math.abs(event.clientY - dragging.startY)
  if (!dragging.moved && distance < DRAG_THRESHOLD_PX) return
  if (readOnly) return
  dragging.moved = true
  const point = canvasPoint(event)
  const { key, offsetX, offsetY } = dragging
  layout = {
    ...layout,
    projects: layout.projects.map((p) =>
      keyString(p) === key
        ? { ...p, x: Math.max(4, Math.round(point.x - offsetX)), y: Math.max(4, Math.round(point.y - offsetY)) }
        : p
    )
  }
  render()
})

board.addEventListener('pointerup', () => {
  const finished = dragging
  dragging = null
  if (!finished) return
  if (finished.moved) {
    render()
    void saveLayout()
    return
  }
  const project = projects.find((p) => keyString(p) === finished.key)
  if (project) void openProject(project)
})

async function onTileKey(event: KeyboardEvent, project: ProjectView, key: string): Promise<void> {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    await openProject(project)
    return
  }
  const delta: Record<string, [number, number]> = {
    ArrowLeft: [-NUDGE_PX, 0],
    ArrowRight: [NUDGE_PX, 0],
    ArrowUp: [0, -NUDGE_PX],
    ArrowDown: [0, NUDGE_PX]
  }
  const move = delta[event.key]
  if (!move || readOnly) return
  event.preventDefault()
  layout = {
    ...layout,
    projects: layout.projects.map((p) =>
      keyString(p) === key ? { ...p, x: Math.max(4, p.x + move[0]), y: Math.max(4, p.y + move[1]) } : p
    )
  }
  render()
  ;(layer.querySelector(`[data-key="${CSS.escape(key)}"]`) as HTMLElement | null)?.focus()
  await saveLayout()
}

async function cycleAvatar(key: string): Promise<void> {
  if (readOnly) return
  // Placeholder for the avatar picker (FRS FR-AVATAR): step to the next character.
  const placement = placementOf(key)
  if (!placement) return
  const current = avatarFor(placement)
  const next = SPRITE_IDS[(SPRITE_IDS.indexOf(current.sprite) + 1) % SPRITE_IDS.length]
  if (!(next in SPRITES)) return
  layout = {
    ...layout,
    projects: layout.projects.map((p) =>
      keyString(p) === key ? { ...p, avatar: { sprite: next, palette: current.palette } } : p
    )
  }
  render()
  await saveLayout()
}

async function openProject(project: ProjectView): Promise<void> {
  try {
    const result = await orca.plugin.request('canvas.open', {
      hostId: project.hostId,
      projectId: project.projectId
    })
    if (result.opened) {
      showNotice(null)
    } else if (result.reason === 'no_workspace') {
      showNotice(`${project.name} has no workspace to open.`)
    } else if (result.reason === 'needs_desktop') {
      showNotice('Opening this project needs the Orca desktop app.')
    } else {
      showNotice('Project Canvas is not allowed to open workspaces.')
    }
  } catch (error) {
    showNotice(`Could not open ${project.name}: ${(error as Error).message}`)
  }
}

async function refresh(): Promise<void> {
  try {
    const snapshot: Snapshot = await orca.plugin.request('canvas.snapshot', undefined, { timeoutMs: 15_000 })
    projects = snapshot.projects
    const before = layout.projects.length
    layout = autoPlace(layout, projects, Date.now(), columns())
    if (layout.projects.length !== before) await saveLayout()
    if (!readOnly) showNotice(projects.length === 0 && snapshot.truncated ? 'Project Canvas needs Orca 1.4.259 or newer.' : null)
    render()
  } catch (error) {
    showNotice(`Could not load projects: ${(error as Error).message}`)
  }
}

let refreshTimer: ReturnType<typeof setTimeout> | undefined
function scheduleRefresh(): void {
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => void refresh(), REFRESH_DEBOUNCE_MS)
}

let zoomTimer: ReturnType<typeof setTimeout> | undefined
function setZoom(zoom: number): void {
  const next = Number(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom)).toFixed(1))
  layout = { ...layout, viewport: { ...layout.viewport, zoom: next } }
  render()
  clearTimeout(zoomTimer)
  zoomTimer = setTimeout(() => void saveLayout(), ZOOM_SAVE_DEBOUNCE_MS)
}

document.getElementById('zoom-in')?.addEventListener('click', () => setZoom(layout.viewport.zoom + ZOOM_STEP))
document.getElementById('zoom-out')?.addEventListener('click', () => setZoom(layout.viewport.zoom - ZOOM_STEP))
zoomReset.addEventListener('click', () => setZoom(1))
document.getElementById('toggle-list')?.addEventListener('click', () => {
  void orca.plugin.request('canvas.toggleLeftSidebar').catch((error: Error) => showNotice(error.message))
})

orca.storage.onDidChange(async ({ key }) => {
  if (key !== LAYOUT_KEY || dragging) return
  const raw = await orca.storage.get(LAYOUT_KEY)
  const read = readLayout(raw, writerId)
  if (read.layout.writerId === writerId) return
  layout = read.layout
  readOnly = read.kind === 'newer'
  render()
})
orca.on('agent.status.changed', scheduleRefresh)
orca.on('workspace.changed', scheduleRefresh)

await loadLayout()
await refresh()
