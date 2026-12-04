// Canvas data shared by the panel and the worker (SRS §4, §5.1): the persisted layout and the
// pure rules over it. Every op returns a new layout, or the input object itself when nothing
// changed (design §6.3). A "visible" set holds the keyStrings that are drawn.
import {
  AUTO_MAX_COLS,
  AUTO_ORIGIN,
  BUBBLE_RESERVE_H,
  CANVAS_MAX_XY,
  CANVAS_MIN_XY,
  FOLDER_H,
  FOLDER_W,
  GRID_COL,
  GRID_ROW,
  GROUP_HEAD_H,
  GROUP_NAME_MAX,
  GROUP_PAD,
  GROUP_SIDE_INSET,
  LAST_SEEN_REFRESH_MS,
  LAYOUT_MAX_BYTES,
  TIDY_MAX_COLS,
  TILE_H,
  TILE_W,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP
} from '../constants'
import { S } from '../strings'

export const LAYOUT_KEY = 'canvas.v1'
export const LAYOUT_UNREADABLE_KEY = 'canvas.v1.unreadable'
export const SCHEMA_VERSION = 1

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
export const PALETTE_IDS = [
  'mono',
  'ocean',
  'moss',
  'ember',
  'grape',
  'sun',
  'rose',
  'teal',
  'mint',
  'slate',
  'coral',
  'lilac'
] as const
/** Defaults are hashed over the original six only, so adding presets never repaints a project
 *  that has no stored choice. */
const DEFAULT_PALETTE_IDS = PALETTE_IDS.slice(0, 6)

export type SpriteId = (typeof SPRITE_IDS)[number]
export type PaletteId = (typeof PALETTE_IDS)[number]
/** A colour the person picked, stored in `avatar.palette` as lower-case `#rrggbb`. */
export type CustomColor = `#${string}`
export type AvatarPalette = PaletteId | CustomColor

/** `#rrggbb` (any case) → lower-case; anything else → null. Older versions keep the value and
 *  draw their default, as for any unknown palette name. */
export function customColor(value: unknown): CustomColor | null {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)
    ? (value.toLowerCase() as CustomColor)
    : null
}

export function isCustomColor(palette: AvatarPalette): palette is CustomColor {
  return palette.startsWith('#')
}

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
  /** The frame as the person sized it by dragging its border (canvas units). The drawn frame is
   *  its union with the members' bounds, so it never cuts a tile off. Absent = fit to members. */
  box?: Rect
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

export type Point = { x: number; y: number }
export type Rect = { x: number; y: number; w: number; h: number }
/** listOrder.projects section id of tiles in no group (SRS §5.1). */
export const UNGROUPED_SECTION = '_'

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

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i])
}

// --- I4/I5: migration runner (production table is empty, design G10) ---------------------

export type Migration = (raw: Record<string, unknown>) => Record<string, unknown>
export const MIGRATIONS: Readonly<Record<number, Migration>> = {}

/** Applies table[n] for n = raw.schemaVersion … target-1. Returns raw untouched when the version is
 *  missing, not finite, >= target, or a step is missing. Never drops a key it does not know. */
export function runMigrations(
  raw: unknown,
  table: Readonly<Record<number, Migration>> = MIGRATIONS,
  target: number = SCHEMA_VERSION
): unknown {
  if (!isRecord(raw) || !finite(raw.schemaVersion) || raw.schemaVersion >= target) return raw
  for (let n = raw.schemaVersion; n < target; n += 1) {
    if (typeof table[n] !== 'function') return raw
  }
  let current: Record<string, unknown> = raw
  for (let n = raw.schemaVersion; n < target; n += 1) {
    current = { ...current, ...table[n]({ ...current }), schemaVersion: n + 1 }
  }
  return current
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

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function readGroup(value: unknown): CanvasGroup | null {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id) return null
  if (typeof value.name !== 'string') return null
  const name = value.name.trim().slice(0, GROUP_NAME_MAX)
  if (!name) return null
  const anchor = isRecord(value.anchor) && finite(value.anchor.x) && finite(value.anchor.y)
    ? { x: clampCoord(value.anchor.x), y: clampCoord(value.anchor.y) }
    : { x: CANVAS_MIN_XY, y: CANVAS_MIN_XY }
  const group: CanvasGroup = { id: value.id, name, collapsed: value.collapsed === true, anchor }
  const box = isRecord(value.box) ? normalizeBox(value.box) : null
  if (box) group.box = box
  return group
}

// A frame reaches this far past the members' coordinates (groupBounds), so a box may too.
const BOX_MIN = CANVAS_MIN_XY - GROUP_PAD - GROUP_SIDE_INSET - GROUP_HEAD_H - BUBBLE_RESERVE_H
const BOX_MAX = CANVAS_MAX_XY + TILE_W + TILE_H + GROUP_PAD + GROUP_SIDE_INSET

/** Rounded edges kept in [BOX_MIN, BOX_MAX]; null when not finite or empty. */
function normalizeBox(value: Record<string, unknown>): Rect | null {
  const { x, y, w, h } = value
  if (!finite(x) || !finite(y) || !finite(w) || !finite(h)) return null
  const left = clamp(Math.round(x), BOX_MIN, BOX_MAX)
  const top = clamp(Math.round(y), BOX_MIN, BOX_MAX)
  const right = clamp(Math.round(x + w), BOX_MIN, BOX_MAX)
  const bottom = clamp(Math.round(y + h), BOX_MIN, BOX_MAX)
  if (right <= left || bottom <= top) return null
  return { x: left, y: top, w: right - left, h: bottom - top }
}

/**
 * SRS §5.2. Storage is shared by every surface and survives plugin updates, so anything
 * malformed is dropped rather than trusted, and a newer schema is never overwritten.
 */
export function readLayout(input: unknown, writerId = ''): LayoutRead {
  const raw = runMigrations(input)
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
        // Prototype keys and sections of groups that do not exist are not kept.
        if (UNSAFE_KEYS.has(section)) continue
        if (section !== UNGROUPED_SECTION && !used.has(section)) continue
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

// --- I8 --------------------------------------------------------------------------------------

/** Rounded and kept in [CANVAS_MIN_XY, CANVAS_MAX_XY]; a non-finite value becomes the minimum. */
export function clampCoord(value: number): number {
  if (!Number.isFinite(value)) return CANVAS_MIN_XY
  return clamp(Math.round(value), CANVAS_MIN_XY, CANVAS_MAX_XY)
}

/** Clamped to [ZOOM_MIN, ZOOM_MAX] and snapped to a ZOOM_STEP multiple, one decimal. */
export function normalizeZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  const snapped = Math.round(clamp(zoom, ZOOM_MIN, ZOOM_MAX) / ZOOM_STEP) * ZOOM_STEP
  return Number(clamp(snapped, ZOOM_MIN, ZOOM_MAX).toFixed(1))
}

export function setViewport(
  layout: CanvasLayout,
  patch: Partial<CanvasLayout['viewport']>
): CanvasLayout {
  const current = layout.viewport
  const next = {
    zoom: patch.zoom === undefined ? current.zoom : normalizeZoom(patch.zoom),
    panX: finite(patch.panX) ? patch.panX : current.panX,
    panY: finite(patch.panY) ? patch.panY : current.panY
  }
  if (next.zoom === current.zoom && next.panX === current.panX && next.panY === current.panY) {
    return layout
  }
  return { ...layout, viewport: next }
}

export function setView(layout: CanvasLayout, view: 'canvas' | 'list'): CanvasLayout {
  return layout.view === view ? layout : { ...layout, view }
}

// --- reading order (list default order, tab order, Tidy up) -----------------------------------

/** Rows are formed top to bottom: a tile joins the current row while its y is within TILE_H / 2 of
 *  the row's first tile; inside a row, x ascending; ties by keyString. */
export function readingOrder<T extends ProjectKey & Point>(placements: readonly T[]): T[] {
  const byPosition = (a: T, b: T): number =>
    a.y - b.y || a.x - b.x || compareText(keyString(a), keyString(b))
  const sorted = [...placements].sort(byPosition)
  const out: T[] = []
  let row: T[] = []
  const flush = (): void => {
    row.sort((a, b) => a.x - b.x || compareText(keyString(a), keyString(b)))
    out.push(...row)
    row = []
  }
  for (const item of sorted) {
    if (row.length > 0 && Math.abs(item.y - row[0].y) > TILE_H / 2) flush()
    row.push(item)
  }
  flush()
  return out
}

// --- tiles ------------------------------------------------------------------------------------

function mapProjects(
  layout: CanvasLayout,
  fn: (placement: ProjectPlacement) => ProjectPlacement
): CanvasLayout {
  let changed = false
  const projects = layout.projects.map((placement) => {
    const next = fn(placement)
    if (next !== placement) changed = true
    return next
  })
  return changed ? { ...layout, projects } : layout
}

function placedAt(placement: ProjectPlacement, x: number, y: number): ProjectPlacement {
  return placement.x === x && placement.y === y ? placement : { ...placement, x, y }
}

export function moveProject(layout: CanvasLayout, key: string, to: Point): CanvasLayout {
  return mapProjects(layout, (p) =>
    keyString(p) === key ? placedAt(p, clampCoord(to.x), clampCoord(to.y)) : p
  )
}

export function nudgeProjects(
  layout: CanvasLayout,
  keys: readonly string[],
  dx: number,
  dy: number
): CanvasLayout {
  const set = new Set(keys)
  return mapProjects(layout, (p) =>
    set.has(keyString(p)) ? placedAt(p, clampCoord(p.x + dx), clampCoord(p.y + dy)) : p
  )
}

export function setAvatar(layout: CanvasLayout, key: string, avatar: AvatarChoice): CanvasLayout {
  return mapProjects(layout, (p) => {
    if (keyString(p) !== key) return p
    if (p.avatar?.sprite === avatar.sprite && p.avatar.palette === avatar.palette) return p
    return { ...p, avatar: { sprite: avatar.sprite, palette: avatar.palette } }
  })
}

function pick<T>(items: readonly T[], random: () => number): T {
  const index = Math.floor(random() * items.length)
  return items[clamp(Number.isFinite(index) ? index : 0, 0, items.length - 1)]
}

export function randomAvatar(random: () => number): { sprite: SpriteId; palette: PaletteId } {
  return { sprite: pick(SPRITE_IDS, random), palette: pick(PALETTE_IDS, random) }
}

function intersects(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

function tileRect(p: Point): Rect {
  return { x: p.x, y: p.y, w: TILE_W, h: TILE_H }
}

function collapsedIds(layout: CanvasLayout): Set<string> {
  return new Set(layout.groups.filter((g) => g.collapsed).map((g) => g.id))
}

/** Visible, non-collapsed tiles whose box intersects rect (FR-CANVAS-08; folders and frames never). */
export function tilesInRect(
  layout: CanvasLayout,
  rect: Rect,
  visible: ReadonlySet<string>
): string[] {
  const area: Rect = {
    x: Math.min(rect.x, rect.x + rect.w),
    y: Math.min(rect.y, rect.y + rect.h),
    w: Math.abs(rect.w),
    h: Math.abs(rect.h)
  }
  const collapsed = collapsedIds(layout)
  return layout.projects
    .filter((p) => visible.has(keyString(p)))
    .filter((p) => p.groupId === null || !collapsed.has(p.groupId))
    .filter((p) => intersects(tileRect(p), area))
    .map((p) => keyString(p))
}

// --- groups (SRS §4.4) ------------------------------------------------------------------------

export function groupMembers(
  layout: CanvasLayout,
  groupId: string,
  visible?: ReadonlySet<string>
): ProjectPlacement[] {
  return layout.projects.filter(
    (p) => p.groupId === groupId && (visible === undefined || visible.has(keyString(p)))
  )
}

/** Collapsed: anchor + FOLDER_W×FOLDER_H. Expanded: the §4.4 formula over members (visible ones when
 *  a set is given), minus opts.excludeKey; null when no member is left to measure. */
export function groupBounds(
  layout: CanvasLayout,
  group: CanvasGroup,
  opts: { excludeKey?: string; visible?: ReadonlySet<string> } = {}
): Rect | null {
  if (group.collapsed) return { x: group.anchor.x, y: group.anchor.y, w: FOLDER_W, h: FOLDER_H }
  const members = groupMembers(layout, group.id, opts.visible).filter(
    (p) => keyString(p) !== opts.excludeKey
  )
  if (members.length === 0) return null
  const minX = Math.min(...members.map((p) => p.x))
  const minY = Math.min(...members.map((p) => p.y))
  const maxX = Math.max(...members.map((p) => p.x))
  const maxY = Math.max(...members.map((p) => p.y))
  const fit = {
    x: minX - GROUP_PAD - GROUP_SIDE_INSET,
    y: minY - GROUP_PAD - GROUP_HEAD_H - BUBBLE_RESERVE_H,
    w: maxX + TILE_W - minX + 2 * GROUP_PAD + 2 * GROUP_SIDE_INSET,
    h: maxY + TILE_H - minY + 2 * GROUP_PAD + GROUP_HEAD_H + BUBBLE_RESERVE_H
  }
  return group.box ? union(fit, group.box) : fit
}

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y
  }
}

function withBox(group: CanvasGroup, box: Rect | null): CanvasGroup {
  const { box: _old, ...rest } = group
  return box ? { ...rest, box } : rest
}

/** Border drag: the frame becomes `rect`, grown where needed so it still holds every member (the
 *  visible ones when a set is given). A rect that fits the members exactly clears the box.
 *  Collapsed group or no member to measure → no-op. */
export function resizeGroup(
  layout: CanvasLayout,
  groupId: string,
  rect: Rect,
  visible?: ReadonlySet<string>
): CanvasLayout {
  const group = layout.groups.find((g) => g.id === groupId)
  if (!group || group.collapsed) return layout
  const fit = groupBounds(layout, withBox(group, null), { visible })
  const want = normalizeBox(rect)
  if (!fit || !want) return layout
  const next = union(fit, want)
  const fits = next.x === fit.x && next.y === fit.y && next.w === fit.w && next.h === fit.h
  const box = fits ? null : next
  const same = box === null
    ? group.box === undefined
    : group.box !== undefined &&
      group.box.x === box.x && group.box.y === box.y && group.box.w === box.w && group.box.h === box.h
  return same ? layout : mapGroup(layout, groupId, (g) => withBox(g, box))
}

/** Keyboard resize: moves the right and bottom edges by (dw, dh). */
export function resizeGroupBy(
  layout: CanvasLayout,
  groupId: string,
  dw: number,
  dh: number,
  visible?: ReadonlySet<string>
): CanvasLayout {
  const group = layout.groups.find((g) => g.id === groupId)
  const bounds = group ? groupBounds(layout, group, { visible }) : null
  if (!bounds) return layout
  return resizeGroup(layout, groupId, { ...bounds, w: bounds.w + dw, h: bounds.h + dh }, visible)
}

/** `Fit to tiles`: drops the sized box so the frame hugs its members again. */
export function fitGroup(layout: CanvasLayout, groupId: string): CanvasLayout {
  return mapGroup(layout, groupId, (g) => (g.box ? withBox(g, null) : g))
}

/** The group whose bounds contain point; the last in layout.groups wins. Edges are inside. */
export function dropTargetAt(
  layout: CanvasLayout,
  point: Point,
  opts: { excludeKey?: string; visible?: ReadonlySet<string> } = {}
): string | null {
  let found: string | null = null
  for (const group of layout.groups) {
    const r = groupBounds(layout, group, opts)
    if (!r) continue
    if (point.x >= r.x && point.x <= r.x + r.w && point.y >= r.y && point.y <= r.y + r.h) {
      found = group.id
    }
  }
  return found
}

/** origin + (GROUP_PAD + GROUP_SIDE_INSET + (i % 2) * GRID_COL,
 *            GROUP_PAD + GROUP_HEAD_H + BUBBLE_RESERVE_H + floor(i / 2) * GRID_ROW) */
export function groupSlot(origin: Point, index: number): Point {
  return {
    x: origin.x + GROUP_PAD + GROUP_SIDE_INSET + (index % 2) * GRID_COL,
    y: origin.y + GROUP_PAD + GROUP_HEAD_H + BUBBLE_RESERVE_H + Math.floor(index / 2) * GRID_ROW
  }
}

/** Design G8. origin = anchor (collapsed) or groupBounds(...).{x,y} (expanded); start at index =
 *  current member count; advance while |dx| < TILE_W && |dy| < TILE_H + BUBBLE_RESERVE_H against
 *  any member. */
export function nextGroupSlot(
  layout: CanvasLayout,
  groupId: string,
  visible?: ReadonlySet<string>
): Point {
  const group = layout.groups.find((g) => g.id === groupId)
  if (!group) return { x: AUTO_ORIGIN.x, y: AUTO_ORIGIN.y }
  const members = groupMembers(layout, groupId, visible)
  // W2 (fix pass 2): the grid comes from the members' bounds (the expanded formula) whether or
  // not the group is collapsed — a clamped anchor would put the tile off the members' grid. The
  // anchor is the fallback only when no member can be measured.
  const bounds = groupBounds(layout, { ...group, collapsed: false }, { visible })
  const origin = bounds ? { x: bounds.x, y: bounds.y } : group.anchor
  const taken = (slot: Point): boolean =>
    members.some(
      (m) => Math.abs(m.x - slot.x) < TILE_W && Math.abs(m.y - slot.y) < TILE_H + BUBBLE_RESERVE_H
    )
  let index = members.length
  let slot = groupSlot(origin, index)
  while (taken(slot)) {
    index += 1
    slot = groupSlot(origin, index)
  }
  return { x: clampCoord(slot.x), y: clampCoord(slot.y) }
}

function withMembership(
  layout: CanvasLayout,
  key: string,
  groupId: string | null,
  at?: Point
): CanvasLayout {
  return mapProjects(layout, (p) => {
    if (keyString(p) !== key) return p
    const x = at ? at.x : p.x
    const y = at ? at.y : p.y
    if (p.groupId === groupId && p.x === x && p.y === y) return p
    return { ...p, groupId, x, y }
  })
}

/** End of a tile drag: position = to (clamped); membership = target; a collapsed target places the
 *  tile at nextGroupSlot instead of `to`; then pruneEmptyGroups. */
export function dropProject(
  layout: CanvasLayout,
  key: string,
  to: Point,
  targetGroupId: string | null,
  visible?: ReadonlySet<string>
): CanvasLayout {
  if (!layout.projects.some((p) => keyString(p) === key)) return layout
  const target = layout.groups.find((g) => g.id === targetGroupId) ?? null
  let at: Point = { x: clampCoord(to.x), y: clampCoord(to.y) }
  if (target?.collapsed) {
    at = nextGroupSlot(withMembership(layout, key, null), target.id, visible)
  }
  return pruneEmptyGroups(withMembership(layout, key, target ? target.id : null, at))
}

/** Keyboard `Move to group` / list move: keys join groupId at nextGroupSlot each (in the order
 *  given); null leaves the group and keeps coordinates; then pruneEmptyGroups. */
export function setProjectsGroup(
  layout: CanvasLayout,
  keys: readonly string[],
  groupId: string | null,
  visible?: ReadonlySet<string>
): CanvasLayout {
  if (groupId !== null && !layout.groups.some((g) => g.id === groupId)) return layout
  let next = layout
  for (const key of keys) {
    const placement = next.projects.find((p) => keyString(p) === key)
    if (!placement || placement.groupId === groupId) continue
    if (groupId === null) {
      next = withMembership(next, key, null)
    } else {
      const slot = nextGroupSlot(withMembership(next, key, null), groupId, visible)
      next = withMembership(next, key, groupId, slot)
    }
  }
  return pruneEmptyGroups(next)
}

/** S.group.defaultName with the smallest unused n. */
export function nextGroupName(groups: readonly CanvasGroup[]): string {
  const names = new Set(groups.map((g) => g.name))
  let n = 1
  while (names.has(S.group.defaultName(n))) n += 1
  return S.group.defaultName(n)
}

/** Members keep their coordinates; id is supplied by the caller (random, never reused); name =
 *  nextGroupName; appended last; then pruneEmptyGroups. No-op when keys is empty. */
export function createGroup(layout: CanvasLayout, keys: readonly string[], id: string): CanvasLayout {
  const set = new Set(keys)
  if (set.size === 0 || layout.groups.some((g) => g.id === id)) return layout
  if (!layout.projects.some((p) => set.has(keyString(p)))) return layout
  const group: CanvasGroup = {
    id,
    name: nextGroupName(layout.groups),
    collapsed: false,
    anchor: { x: CANVAS_MIN_XY, y: CANVAS_MIN_XY }
  }
  return pruneEmptyGroups({
    ...layout,
    projects: layout.projects.map((p) => (set.has(keyString(p)) ? { ...p, groupId: id } : p)),
    groups: [...layout.groups, group]
  })
}

/** 'g-' + 6 base36 chars. */
export function newGroupId(random: () => number): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz'
  let id = 'g-'
  for (let i = 0; i < 6; i += 1) id += pick(alphabet.split(''), random)
  return id
}

function mapGroup(
  layout: CanvasLayout,
  groupId: string,
  fn: (group: CanvasGroup) => CanvasGroup
): CanvasLayout {
  let changed = false
  const groups = layout.groups.map((g) => {
    if (g.id !== groupId) return g
    const next = fn(g)
    if (next !== g) changed = true
    return next
  })
  return changed ? { ...layout, groups } : layout
}

/** trim, cut to GROUP_NAME_MAX; empty → unchanged (FR-GROUP-05 A1). */
export function renameGroup(layout: CanvasLayout, groupId: string, name: string): CanvasLayout {
  const clean = name.trim().slice(0, GROUP_NAME_MAX)
  if (!clean) return layout
  return mapGroup(layout, groupId, (g) => (g.name === clean ? g : { ...g, name: clean }))
}

/** anchor = groupBounds(expanded).{x,y}; no-op when there are no bounds. Member coordinates untouched. */
export function collapseGroup(
  layout: CanvasLayout,
  groupId: string,
  visible?: ReadonlySet<string>
): CanvasLayout {
  return mapGroup(layout, groupId, (g) => {
    if (g.collapsed) return g
    const bounds = groupBounds(layout, g, { visible })
    if (!bounds) return g
    // I8 (lead decision): the anchor is the bounds origin, clamped onto the canvas.
    return { ...g, collapsed: true, anchor: { x: clampCoord(bounds.x), y: clampCoord(bounds.y) } }
  })
}

export function expandGroup(layout: CanvasLayout, groupId: string): CanvasLayout {
  return mapGroup(layout, groupId, (g) => (g.collapsed ? { ...g, collapsed: false } : g))
}

/** Every stored member (orphans too) and the anchor move by the same delta; the delta is reduced
 *  uniformly so no member goes below CANVAS_MIN_XY (shape is preserved). */
export function moveGroup(layout: CanvasLayout, groupId: string, dx: number, dy: number): CanvasLayout {
  const group = layout.groups.find((g) => g.id === groupId)
  if (!group || !Number.isFinite(dx) || !Number.isFinite(dy)) return layout
  const members = groupMembers(layout, groupId)
  let ddx = Math.round(dx)
  let ddy = Math.round(dy)
  // A collapsed group's folder sits at its anchor, so the anchor is kept on the canvas too.
  const xs = members.map((p) => p.x)
  const ys = members.map((p) => p.y)
  if (group.collapsed) {
    xs.push(group.anchor.x)
    ys.push(group.anchor.y)
  }
  if (xs.length > 0) {
    ddx = clamp(ddx, CANVAS_MIN_XY - Math.min(...xs), CANVAS_MAX_XY - Math.max(...xs))
    ddy = clamp(ddy, CANVAS_MIN_XY - Math.min(...ys), CANVAS_MAX_XY - Math.max(...ys))
  }
  if (ddx === 0 && ddy === 0) return layout
  const moved = mapProjects(layout, (p) =>
    p.groupId === groupId ? { ...p, x: p.x + ddx, y: p.y + ddy } : p
  )
  return mapGroup(moved, groupId, (g) => ({
    ...g,
    anchor: { x: clampCoord(g.anchor.x + ddx), y: clampCoord(g.anchor.y + ddy) },
    ...(g.box ? { box: { ...g.box, x: g.box.x + ddx, y: g.box.y + ddy } } : {})
  }))
}

function withoutListOrder(layout: CanvasLayout, ids: ReadonlySet<string>): CanvasLayout['listOrder'] {
  const projects: Record<string, string[]> = {}
  for (const [section, keys] of Object.entries(layout.listOrder.projects)) {
    if (!ids.has(section)) projects[section] = keys
  }
  return { groups: layout.listOrder.groups.filter((id) => !ids.has(id)), projects }
}

/** Design D3: the group is removed, members keep coordinates with groupId = null; listOrder is
 *  cleaned. */
export function ungroup(layout: CanvasLayout, groupId: string): CanvasLayout {
  if (!layout.groups.some((g) => g.id === groupId)) return layout
  return {
    ...layout,
    projects: layout.projects.map((p) => (p.groupId === groupId ? { ...p, groupId: null } : p)),
    groups: layout.groups.filter((g) => g.id !== groupId),
    listOrder: withoutListOrder(layout, new Set([groupId]))
  }
}

/** Removes groups with zero stored members (an orphan member keeps its group, SRS §4.4/§5.3) and
 *  their listOrder entries. */
export function pruneEmptyGroups(layout: CanvasLayout): CanvasLayout {
  const used = new Set(layout.projects.map((p) => p.groupId))
  const empty = new Set(layout.groups.filter((g) => !used.has(g.id)).map((g) => g.id))
  if (empty.size === 0) return layout
  return {
    ...layout,
    groups: layout.groups.filter((g) => !empty.has(g.id)),
    listOrder: withoutListOrder(layout, empty)
  }
}

/** FR-GROUP-07. Visible members in readingOrder go to (minX + (i % cols) * GRID_COL,
 *  minY + floor(i / cols) * GRID_ROW), cols = min(TIDY_MAX_COLS, ceil(sqrt(n))); minX/minY are the
 *  visible members' minima before the op. Collapsed group or n = 0 → no-op. */
export function tidyGroup(
  layout: CanvasLayout,
  groupId: string,
  visible: ReadonlySet<string>
): CanvasLayout {
  const group = layout.groups.find((g) => g.id === groupId)
  if (!group || group.collapsed) return layout
  const members = readingOrder(groupMembers(layout, groupId, visible))
  if (members.length === 0) return layout
  const cols = Math.min(TIDY_MAX_COLS, Math.ceil(Math.sqrt(members.length)))
  const minX = Math.min(...members.map((p) => p.x))
  const minY = Math.min(...members.map((p) => p.y))
  const target = new Map<string, Point>()
  members.forEach((p, i) => {
    target.set(keyString(p), {
      x: clampCoord(minX + (i % cols) * GRID_COL),
      y: clampCoord(minY + Math.floor(i / cols) * GRID_ROW)
    })
  })
  return mapProjects(layout, (p) => {
    const to = target.get(keyString(p))
    return to ? placedAt(p, to.x, to.y) : p
  })
}

const FOLDER_RANK: Record<ProjectStatus, number> = { attention: 3, working: 2, unknown: 1, none: 0 }

/** attention > working > unknown > none (SRS §4.2). */
export function folderStatus(statuses: readonly ProjectStatus[]): ProjectStatus {
  let best: ProjectStatus = 'none'
  for (const status of statuses) if (FOLDER_RANK[status] > FOLDER_RANK[best]) best = status
  return best
}

// --- auto placement (SRS §4.6) ----------------------------------------------------------------

/** max(1, min(AUTO_MAX_COLS, floor((w / zoom - AUTO_ORIGIN.x) / GRID_COL))) */
export function autoColumns(panelWidthPx: number, zoom: number): number {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const cols = Math.floor((panelWidthPx / z - AUTO_ORIGIN.x) / GRID_COL)
  return Number.isFinite(cols) ? Math.max(1, Math.min(AUTO_MAX_COLS, cols)) : 1
}

/** New keys are sorted by (hostId, name, projectId), code-point order, then each takes the first
 *  cell, row-major from AUTO_ORIGIN, whose box (tile + BUBBLE_RESERVE_H above) intersects no stored
 *  tile box of a non-collapsed group, no expanded group bounds and no folder rect. Ungrouped.
 *  Placed tiles never move. */
export function autoPlace(
  layout: CanvasLayout,
  keys: readonly (ProjectKey & { name: string })[],
  now: number,
  columns: number
): CanvasLayout {
  const placed = new Set(layout.projects.map((p) => keyString(p)))
  const fresh = new Map<string, ProjectKey & { name: string }>()
  for (const key of keys) {
    const id = keyString(key)
    if (!placed.has(id) && !fresh.has(id)) fresh.set(id, key)
  }
  if (fresh.size === 0) return layout
  const order = [...fresh.values()].sort(
    (a, b) =>
      compareText(a.hostId, b.hostId) ||
      compareText(a.name, b.name) ||
      compareText(a.projectId, b.projectId)
  )

  const collapsed = collapsedIds(layout)
  const obstacles: Rect[] = layout.projects
    .filter((p) => p.groupId === null || !collapsed.has(p.groupId))
    .map((p) => tileRect(p))
  for (const group of layout.groups) {
    const bounds = groupBounds(layout, group)
    if (bounds) obstacles.push(bounds)
  }

  const cols = Math.max(1, Math.floor(Number.isFinite(columns) ? columns : 1))
  const projects = [...layout.projects]
  // Cells are never clamped back onto the canvas (that would stack tiles on one spot). The grid is
  // filled in bands of `cols` columns, row-major; when a band runs past CANVAS_MAX_XY in y the next
  // band starts to its right (W4). Only when x is exhausted too do keys stay unplaced.
  const rowsPerBand = Math.floor((CANVAS_MAX_XY - AUTO_ORIGIN.y) / GRID_ROW) + 1
  const cellsPerBand = rowsPerBand * cols
  placing: for (const key of order) {
    for (let cell = 0; ; cell += 1) {
      const band = Math.floor(cell / cellsPerBand)
      const inBand = cell % cellsPerBand
      const spot = {
        x: AUTO_ORIGIN.x + (band * cols + (inBand % cols)) * GRID_COL,
        y: AUTO_ORIGIN.y + Math.floor(inBand / cols) * GRID_ROW
      }
      if (spot.x > CANVAS_MAX_XY) break placing
      const box: Rect = {
        x: spot.x,
        y: spot.y - BUBBLE_RESERVE_H,
        w: TILE_W,
        h: TILE_H + BUBBLE_RESERVE_H
      }
      if (obstacles.some((o) => intersects(o, box))) continue
      projects.push({
        hostId: key.hostId,
        projectId: key.projectId,
        x: spot.x,
        y: spot.y,
        groupId: null,
        lastSeenAt: now
      })
      obstacles.push(tileRect(spot))
      break
    }
  }
  return { ...layout, projects }
}

// --- snapshot reconciliation, orphans (SRS §5.3, I6) ------------------------------------------

export type SnapshotFacts = {
  /** Every project in the snapshot, hidden ones included. */
  present: readonly (ProjectKey & { name: string })[]
  /** Keys to auto-place when they have no placement (present and drawn). */
  placeable: ReadonlySet<string>
  /** !truncated and the calls succeeded. */
  complete: boolean
}
export type ReconcileResult = { layout: CanvasLayout; added: number; removed: number; touched: number }

const DAY_MS = 86_400_000

/** 1. present entries older than LAST_SEEN_REFRESH_MS get lastSeenAt = now (design G7).
 *  2. autoPlace for placeable keys without a placement.
 *  3. only when complete: remove entries that are not present and
 *     now - lastSeenAt > retentionDays * 86_400_000, then pruneEmptyGroups.
 *  Returns the input layout object when all three counters are 0. */
export function reconcileSnapshot(
  layout: CanvasLayout,
  facts: SnapshotFacts,
  opts: { now: number; columns: number; retentionDays: number }
): ReconcileResult {
  const present = new Set(facts.present.map((p) => keyString(p)))
  let touched = 0
  let next = mapProjects(layout, (p) => {
    if (!present.has(keyString(p)) || opts.now - p.lastSeenAt <= LAST_SEEN_REFRESH_MS) return p
    touched += 1
    return { ...p, lastSeenAt: opts.now }
  })

  const before = next.projects.length
  next = autoPlace(
    next,
    facts.present.filter((p) => facts.placeable.has(keyString(p))),
    opts.now,
    opts.columns
  )
  const added = next.projects.length - before

  let removed = 0
  if (facts.complete) {
    const limit = opts.retentionDays * DAY_MS
    const kept = next.projects.filter(
      (p) => present.has(keyString(p)) || !(opts.now - p.lastSeenAt > limit)
    )
    removed = next.projects.length - kept.length
    if (removed > 0) next = pruneEmptyGroups({ ...next, projects: kept })
  }

  if (added === 0 && removed === 0 && touched === 0) return { layout, added, removed, touched }
  return { layout: next, added, removed, touched }
}

// --- size guard (SRS §5.6) --------------------------------------------------------------------

function utf8Length(text: string): number {
  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xdc00 && low <= 0xdfff) {
        bytes += 4
        i += 1
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

/** UTF-8 length of JSON.stringify. */
export function layoutBytes(layout: CanvasLayout): number {
  return utf8Length(JSON.stringify(layout))
}

/** While layoutBytes > maxBytes: drop the non-present entry with the smallest lastSeenAt.
 *  Contract: presentKeys must come from a COMPLETE snapshot (fetched, not truncated, project.list
 *  available). Pass null otherwise — no snapshot yet, truncated or failed — and nothing is dropped
 *  (I6: a project cut from a truncated list is not missing). fits = final size <= maxBytes. */
export function fitLayout(
  layout: CanvasLayout,
  presentKeys: ReadonlySet<string> | null,
  maxBytes: number = LAYOUT_MAX_BYTES
): { layout: CanvasLayout; dropped: number; fits: boolean } {
  let bytes = layoutBytes(layout)
  if (bytes <= maxBytes || presentKeys === null) {
    return { layout, dropped: 0, fits: bytes <= maxBytes }
  }
  const candidates = layout.projects
    .filter((p) => !presentKeys.has(keyString(p)))
    .sort((a, b) => a.lastSeenAt - b.lastSeenAt || compareText(keyString(a), keyString(b)))
  const drop = new Set<string>()
  for (const p of candidates) {
    if (bytes <= maxBytes) break
    drop.add(keyString(p))
    // One entry plus its separating comma; checked exactly below.
    bytes -= utf8Length(JSON.stringify(p)) + 1
  }
  if (drop.size === 0) return { layout, dropped: 0, fits: false }
  const next = pruneEmptyGroups({
    ...layout,
    projects: layout.projects.filter((p) => !drop.has(keyString(p)))
  })
  return { layout: next, dropped: drop.size, fits: layoutBytes(next) <= maxBytes }
}

// --- list order (FR-LIST-02/03) ---------------------------------------------------------------

/** id = group id or UNGROUPED_SECTION */
export type ListSection = { id: string; name: string | null; keys: string[] }

function sectionKeys(stored: readonly string[] | undefined, members: readonly ProjectPlacement[]): string[] {
  const memberKeys = new Set(members.map((p) => keyString(p)))
  const keys: string[] = []
  const seen = new Set<string>()
  for (const key of stored ?? []) {
    if (memberKeys.has(key) && !seen.has(key)) {
      seen.add(key)
      keys.push(key)
    }
  }
  for (const p of readingOrder(members)) {
    const key = keyString(p)
    if (!seen.has(key)) {
      seen.add(key)
      keys.push(key)
    }
  }
  return keys
}

/** Sections: listOrder.groups first, then remaining groups in creation order; only groups with a
 *  visible member; UNGROUPED_SECTION last and only when non-empty. Rows: the stored order filtered
 *  to current visible members, then the rest in readingOrder. Collapsed groups are listed too. */
export function listSections(layout: CanvasLayout, visible: ReadonlySet<string>): ListSection[] {
  const byId = new Map(layout.groups.map((g) => [g.id, g]))
  const order: CanvasGroup[] = []
  const seen = new Set<string>()
  for (const id of layout.listOrder.groups) {
    const group = byId.get(id)
    if (group && !seen.has(id)) {
      seen.add(id)
      order.push(group)
    }
  }
  for (const group of layout.groups) {
    if (!seen.has(group.id)) {
      seen.add(group.id)
      order.push(group)
    }
  }
  const sections: ListSection[] = []
  for (const group of order) {
    const members = groupMembers(layout, group.id, visible)
    if (members.length === 0) continue
    sections.push({
      id: group.id,
      name: group.name,
      keys: sectionKeys(layout.listOrder.projects[group.id], members)
    })
  }
  const loose = layout.projects.filter(
    (p) => visible.has(keyString(p)) && (p.groupId === null || !byId.has(p.groupId))
  )
  if (loose.length > 0) {
    sections.push({
      id: UNGROUPED_SECTION,
      name: null,
      keys: sectionKeys(layout.listOrder.projects[UNGROUPED_SECTION], loose)
    })
  }
  return sections
}

function insertAt(keys: readonly string[], key: string, index: number): string[] {
  const out = keys.filter((k) => k !== key)
  out.splice(clamp(Math.floor(Number.isFinite(index) ? index : out.length), 0, out.length), 0, key)
  return out
}

function withSectionOrders(layout: CanvasLayout, orders: Record<string, string[]>): CanvasLayout {
  const current = layout.listOrder.projects
  const changed = Object.entries(orders).some(([id, keys]) => !sameStrings(current[id] ?? [], keys) || !(id in current))
  if (!changed) return layout
  return {
    ...layout,
    listOrder: { ...layout.listOrder, projects: { ...current, ...orders } }
  }
}

/** Same section: only listOrder.projects[section] changes (coordinates untouched, FR-LIST-03 AC3).
 *  Other section: setProjectsGroup, then the key is inserted at toIndex. Both sections' full current
 *  orders are written to listOrder.projects. toIndex is clamped. */
export function moveListRow(
  layout: CanvasLayout,
  key: string,
  toSection: string,
  toIndex: number,
  visible: ReadonlySet<string>
): CanvasLayout {
  const sections = listSections(layout, visible)
  const from = sections.find((s) => s.keys.includes(key))
  if (!from) return layout
  if (from.id === toSection) {
    return withSectionOrders(layout, { [from.id]: insertAt(from.keys, key, toIndex) })
  }
  const targetGroup = toSection === UNGROUPED_SECTION ? null : toSection
  if (targetGroup !== null && !layout.groups.some((g) => g.id === targetGroup)) return layout
  const moved = setProjectsGroup(layout, [key], targetGroup, visible)
  if (moved === layout) return layout
  const to = sections.find((s) => s.id === toSection)
  const orders: Record<string, string[]> = { [toSection]: insertAt(to ? to.keys : [], key, toIndex) }
  const fromStillExists = from.id === UNGROUPED_SECTION || moved.groups.some((g) => g.id === from.id)
  if (fromStillExists) orders[from.id] = from.keys.filter((k) => k !== key)
  return withSectionOrders(moved, orders)
}

/** Writes the full current section order to listOrder.groups with groupId moved to toIndex. */
export function moveListSection(
  layout: CanvasLayout,
  groupId: string,
  toIndex: number,
  visible: ReadonlySet<string>
): CanvasLayout {
  const ids = listSections(layout, visible)
    .map((s) => s.id)
    .filter((id) => id !== UNGROUPED_SECTION)
  if (!ids.includes(groupId)) return layout
  const groups = insertAt(ids, groupId, toIndex)
  if (sameStrings(groups, layout.listOrder.groups)) return layout
  return { ...layout, listOrder: { ...layout.listOrder, groups } }
}

// --- avatars ----------------------------------------------------------------------------------

/** A stable default, so a project keeps its look until the person picks one. */
export function defaultAvatar(key: ProjectKey): { sprite: SpriteId; palette: PaletteId } {
  // Hashed over DEFAULT_PALETTE_IDS (the original six): new presets must not change a default.
  const text = keyString(key)
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return {
    sprite: SPRITE_IDS[hash % SPRITE_IDS.length],
    palette: DEFAULT_PALETTE_IDS[Math.floor(hash / SPRITE_IDS.length) % DEFAULT_PALETTE_IDS.length]
  }
}

/** The avatar to draw: the stored choice when this version knows it (a preset name or a custom
 *  `#rrggbb`), else the default. */
export function avatarFor(placement: ProjectPlacement): { sprite: SpriteId; palette: AvatarPalette } {
  const fallback = defaultAvatar(placement)
  const stored = placement.avatar?.palette
  const sprite = SPRITE_IDS.find((id) => id === placement.avatar?.sprite) ?? fallback.sprite
  const palette = PALETTE_IDS.find((id) => id === stored) ?? customColor(stored) ?? fallback.palette
  return { sprite, palette }
}
