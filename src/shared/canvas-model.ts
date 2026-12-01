// Canvas data shared by the panel and the worker (SRS §4, §5.1): the persisted layout and the
// pure rules over it.

export const LAYOUT_KEY = 'canvas.v1'
export const LAYOUT_UNREADABLE_KEY = 'canvas.v1.unreadable'
export const SCHEMA_VERSION = 1

export const TILE_W = 72
export const TILE_H = 84
export const GRID_COL = 128
export const GRID_ROW = 148
export const GRID_ORIGIN = 28
export const CANVAS_MIN_XY = 4
export const CANVAS_MAX_XY = 20000
export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 1.4
export const ZOOM_STEP = 0.1
export const GROUP_NAME_MAX = 40

export const SPRITE_IDS = [
  'orca',
  'cat',
  'robot',
  'ghost',
  'slime',
  'mushroom',
  'frog',
  'fox',
  'alien',
  'duck'
] as const
export const PALETTE_IDS = ['mono', 'ocean', 'moss', 'ember', 'grape', 'sun'] as const

export type SpriteId = (typeof SPRITE_IDS)[number]
export type PaletteId = (typeof PALETTE_IDS)[number]

export type ProjectKey = { hostId: string; projectId: string }
export type ProjectStatus = 'attention' | 'working' | 'none' | 'unknown'

export type AvatarChoice = { sprite: string; palette: string }
export type ProjectPlacement = ProjectKey & {
  x: number
  y: number
  groupId: string | null
  /** Unknown names are kept so a newer plugin's choice survives; they draw as the default. */
  avatar?: AvatarChoice
  lastSeenAt: number
}
export type CanvasGroup = {
  id: string
  name: string
  collapsed: boolean
  /** The folder tile's place while collapsed. */
  anchor: { x: number; y: number }
}
export type CanvasLayout = {
  schemaVersion: typeof SCHEMA_VERSION
  updatedAt: number
  writerId: string
  view: 'canvas' | 'list'
  viewport: { zoom: number; panX: number; panY: number }
  projects: ProjectPlacement[]
  groups: CanvasGroup[]
  listOrder: { groups: string[]; projects: Record<string, string[]> }
}

/** What reading storage found: a layout to use, and whether it may be written back. */
export type LayoutRead =
  | { kind: 'ok'; layout: CanvasLayout }
  | { kind: 'empty'; layout: CanvasLayout }
  | { kind: 'unreadable'; layout: CanvasLayout; raw: unknown }
  | { kind: 'newer'; layout: CanvasLayout }

export function emptyLayout(writerId = ''): CanvasLayout {
  return {
    schemaVersion: SCHEMA_VERSION,
    updatedAt: 0,
    writerId,
    view: 'canvas',
    viewport: { zoom: 1, panX: 0, panY: 0 },
    projects: [],
    groups: [],
    listOrder: { groups: [], projects: {} }
  }
}

/** `project.list` may report a null host for this machine. */
export function normalizeHostId(hostId: string | null | undefined): string {
  return hostId ? hostId : 'local'
}

export function keyString(key: ProjectKey): string {
  return `${key.hostId}\n${key.projectId}`
}

export function sameProject(a: ProjectKey, b: ProjectKey): boolean {
  return a.hostId === b.hostId && a.projectId === b.projectId
}

/** SRS §4.2: workspace and agent states folded into one project status, most urgent first. */
export function aggregateStatus(
  workspaceStates: readonly string[],
  agentStates: readonly string[] = []
): Exclude<ProjectStatus, 'unknown'> {
  if (workspaceStates.includes('permission')) return 'attention'
  if (agentStates.includes('blocked') || agentStates.includes('waiting')) return 'attention'
  if (workspaceStates.includes('working') || agentStates.includes('working')) return 'working'
  return 'none'
}

export type WorkspaceForOpen = {
  id: string
  name: string
  state: string | null
  lastActivityAt: number | null
  needsPerson: boolean
}

const STATE_RANK: Record<string, number> = { working: 0, done: 1, active: 2, inactive: 3 }

/** SRS §4.3: the workspace a tile opens. Deterministic for the same input. */
export function representativeWorkspace(
  workspaces: readonly WorkspaceForOpen[]
): WorkspaceForOpen | null {
  const sorted = [...workspaces].sort((a, b) => {
    const needs = Number(b.needsPerson || b.state === 'permission') -
      Number(a.needsPerson || a.state === 'permission')
    if (needs !== 0) return needs
    const at = (b.lastActivityAt ?? -Infinity) - (a.lastActivityAt ?? -Infinity)
    if (at !== 0 && Number.isFinite(at)) return at
    if (a.lastActivityAt === null && b.lastActivityAt !== null) return 1
    if (b.lastActivityAt === null && a.lastActivityAt !== null) return -1
    const rank = (STATE_RANK[a.state ?? ''] ?? 9) - (STATE_RANK[b.state ?? ''] ?? 9)
    if (rank !== 0) return rank
    if (a.name !== b.name) return a.name < b.name ? -1 : 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
  return sorted[0] ?? null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function readPlacement(value: unknown, seen: Set<string>): ProjectPlacement | null {
  if (!isRecord(value)) return null
  const { hostId, projectId, x, y } = value
  if (typeof hostId !== 'string' || typeof projectId !== 'string' || !projectId) return null
  if (!finite(x) || !finite(y)) return null
  const id = keyString({ hostId, projectId })
  if (seen.has(id)) return null
  seen.add(id)
  const placement: ProjectPlacement = {
    hostId,
    projectId,
    x: clamp(Math.round(x), CANVAS_MIN_XY, CANVAS_MAX_XY),
    y: clamp(Math.round(y), CANVAS_MIN_XY, CANVAS_MAX_XY),
    groupId: typeof value.groupId === 'string' ? value.groupId : null,
    lastSeenAt: finite(value.lastSeenAt) ? value.lastSeenAt : 0
  }
  const avatar = value.avatar
  if (isRecord(avatar) && typeof avatar.sprite === 'string' && typeof avatar.palette === 'string') {
    placement.avatar = { sprite: avatar.sprite, palette: avatar.palette }
  }
  return placement
}

function readGroup(value: unknown): CanvasGroup | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) return null
  if (typeof value.name !== 'string') return null
  const name = value.name.trim().slice(0, GROUP_NAME_MAX)
  if (!name) return null
  const anchor = isRecord(value.anchor) && finite(value.anchor.x) && finite(value.anchor.y)
    ? { x: value.anchor.x, y: value.anchor.y }
    : { x: 0, y: 0 }
  return { id: value.id, name, collapsed: value.collapsed === true, anchor }
}

/**
 * SRS §5.2. Storage is shared by every surface and survives plugin updates, so anything
 * malformed is dropped rather than trusted, and a newer schema is never overwritten.
 */
export function readLayout(raw: unknown, writerId = ''): LayoutRead {
  const layout = emptyLayout(writerId)
  if (raw === null || raw === undefined) return { kind: 'empty', layout }
  if (!isRecord(raw) || !finite(raw.schemaVersion)) return { kind: 'unreadable', layout, raw }

  const newer = raw.schemaVersion > SCHEMA_VERSION
  if (raw.schemaVersion < SCHEMA_VERSION) return { kind: 'unreadable', layout, raw }

  const groups: CanvasGroup[] = []
  if (Array.isArray(raw.groups)) {
    const ids = new Set<string>()
    for (const value of raw.groups) {
      const group = readGroup(value)
      if (group && !ids.has(group.id)) {
        ids.add(group.id)
        groups.push(group)
      }
    }
  }
  const groupIds = new Set(groups.map((group) => group.id))

  const seen = new Set<string>()
  const projects: ProjectPlacement[] = []
  if (Array.isArray(raw.projects)) {
    for (const value of raw.projects) {
      const placement = readPlacement(value, seen)
      if (!placement) continue
      if (placement.groupId && !groupIds.has(placement.groupId)) placement.groupId = null
      projects.push(placement)
    }
  }
  // A group with no member left is gone (SRS §4.4).
  const used = new Set(projects.map((p) => p.groupId).filter((id): id is string => id !== null))
  layout.groups = groups.filter((group) => used.has(group.id))
  layout.projects = projects

  if (raw.view === 'list') layout.view = 'list'
  if (isRecord(raw.viewport)) {
    const { zoom, panX, panY } = raw.viewport
    if (finite(zoom)) {
      layout.viewport.zoom = Math.round(clamp(zoom, ZOOM_MIN, ZOOM_MAX) / ZOOM_STEP) * ZOOM_STEP
      layout.viewport.zoom = Number(layout.viewport.zoom.toFixed(1))
    }
    if (finite(panX)) layout.viewport.panX = panX
    if (finite(panY)) layout.viewport.panY = panY
  }
  if (isRecord(raw.listOrder)) {
    const order = raw.listOrder
    if (Array.isArray(order.groups)) {
      layout.listOrder.groups = order.groups.filter(
        (id): id is string => typeof id === 'string' && used.has(id)
      )
    }
    if (isRecord(order.projects)) {
      for (const [section, keys] of Object.entries(order.projects)) {
        if (Array.isArray(keys)) {
          layout.listOrder.projects[section] = keys.filter((k): k is string => typeof k === 'string')
        }
      }
    }
  }
  if (finite(raw.updatedAt)) layout.updatedAt = raw.updatedAt
  if (typeof raw.writerId === 'string') layout.writerId = raw.writerId
  return newer ? { kind: 'newer', layout } : { kind: 'ok', layout }
}

function overlaps(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return Math.abs(a.x - b.x) < TILE_W && Math.abs(a.y - b.y) < TILE_H
}

/**
 * SRS §4.6: every project in the snapshot without a placement gets the first free grid cell,
 * ungrouped. Placed tiles never move.
 */
export function autoPlace(
  layout: CanvasLayout,
  keys: readonly ProjectKey[],
  now: number,
  columns = 3
): CanvasLayout {
  const projects = [...layout.projects]
  const taken = projects.map((p) => ({ x: p.x, y: p.y }))
  let cell = 0
  for (const key of keys) {
    if (projects.some((p) => sameProject(p, key))) continue
    let spot: { x: number; y: number }
    do {
      spot = {
        x: GRID_ORIGIN + (cell % columns) * GRID_COL,
        y: GRID_ORIGIN + Math.floor(cell / columns) * GRID_ROW
      }
      cell += 1
    } while (taken.some((placed) => overlaps(placed, spot)))
    projects.push({ ...key, ...spot, groupId: null, lastSeenAt: now })
    taken.push(spot)
  }
  return { ...layout, projects }
}

/** A stable default, so a project keeps its look until the person picks one. */
export function defaultAvatar(key: ProjectKey): { sprite: SpriteId; palette: PaletteId } {
  const text = keyString(key)
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return {
    sprite: SPRITE_IDS[hash % SPRITE_IDS.length],
    palette: PALETTE_IDS[Math.floor(hash / SPRITE_IDS.length) % PALETTE_IDS.length]
  }
}

/** The avatar to draw: the stored choice when this version knows it, else the default. */
export function avatarFor(placement: ProjectPlacement): { sprite: SpriteId; palette: PaletteId } {
  const fallback = defaultAvatar(placement)
  const sprite = SPRITE_IDS.find((id) => id === placement.avatar?.sprite) ?? fallback.sprite
  const palette = PALETTE_IDS.find((id) => id === placement.avatar?.palette) ?? fallback.palette
  return { sprite, palette }
}
