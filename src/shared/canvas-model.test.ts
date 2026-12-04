import { assert, test } from 'orca/testing'
import { TILE_H, TILE_W } from '../constants'
import {
  autoPlace,
  emptyLayout,
  readLayout,
  representativeWorkspace,
  type CanvasLayout
} from './canvas-model'

const stored: CanvasLayout = {
  schemaVersion: 1,
  updatedAt: 1796083200000,
  writerId: 'p-7f3a',
  view: 'list',
  viewport: { zoom: 1.2, panX: 10, panY: 20 },
  projects: [
    {
      hostId: 'local',
      projectId: 'a',
      x: 28,
      y: 110,
      groupId: 'g1',
      avatar: { sprite: 'cat', palette: 'ember' },
      lastSeenAt: 1796083200000
    },
    { hostId: 'ssh:box', projectId: 'a', x: 156, y: 110, groupId: null, lastSeenAt: 5 }
  ],
  groups: [{ id: 'g1', name: 'Product', collapsed: true, anchor: { x: 16, y: 4 } }],
  listOrder: { groups: ['g1'], projects: { g1: ['local\na'] } }
}

test('a stored layout reads back unchanged', () => {
  const read = readLayout(JSON.parse(JSON.stringify(stored)))
  assert.equal(read.kind, 'ok')
  assert.deepEqual(read.layout, stored)
})

test('a newer schema is drawn but marked read-only', () => {
  assert.equal(readLayout({ ...stored, schemaVersion: 2 }).kind, 'newer')
})

test('malformed storage never reaches the canvas', () => {
  assert.equal(readLayout(undefined).kind, 'empty')
  assert.equal(readLayout('junk').kind, 'unreadable')
  const read = readLayout({
    schemaVersion: 1,
    projects: [
      { hostId: 'local', projectId: 'ok', x: 10.4, y: -5, groupId: 'missing' },
      { hostId: 'local', projectId: 'ok', x: 50, y: 50 },
      { hostId: 'local', projectId: 'nan', x: Number.NaN, y: 0 },
      { hostId: 1, projectId: 'bad', x: 1, y: 1 }
    ],
    groups: [{ id: 'empty', name: 'Nobody', collapsed: false }],
    viewport: { zoom: 9 }
  })
  assert.deepEqual(
    read.layout.projects.map((p) => [p.projectId, p.x, p.y, p.groupId]),
    [['ok', 10, 4, null]]
  )
  assert.deepEqual(read.layout.groups, [])
  assert.equal(read.layout.viewport.zoom, 1.4)
})

test('auto-placed tiles never overlap placed ones', () => {
  const start = autoPlace(emptyLayout(), [{ hostId: 'local', projectId: 'fixed', name: 'fixed' }], 1, 3)
  start.projects[0].x = 156
  const keys = ['fixed', 'a', 'b', 'c', 'd', 'e'].map((projectId) => ({ hostId: 'local', projectId, name: projectId }))
  const { projects } = autoPlace(start, keys, 2, 3)
  assert.deepEqual([projects[0].x, projects[0].y], [156, 4])
  for (let i = 0; i < projects.length; i += 1) {
    for (let j = i + 1; j < projects.length; j += 1) {
      const apart =
        Math.abs(projects[i].x - projects[j].x) >= TILE_W ||
        Math.abs(projects[i].y - projects[j].y) >= TILE_H
      assert.ok(apart, `${projects[i].projectId} overlaps ${projects[j].projectId}`)
    }
  }
})

test('opening prefers the workspace that needs a person, then the most recent', () => {
  const pick = representativeWorkspace([
    { id: 'w1', name: 'main', state: 'working', lastActivityAt: 300, needsPerson: false },
    { id: 'w2', name: 'fix', state: 'done', lastActivityAt: 100, needsPerson: true },
    { id: 'w3', name: 'old', state: 'inactive', lastActivityAt: null, needsPerson: false }
  ])
  assert.equal(pick?.id, 'w2')
  const recent = representativeWorkspace([
    { id: 'w1', name: 'a', state: 'inactive', lastActivityAt: null, needsPerson: false },
    { id: 'w2', name: 'b', state: 'done', lastActivityAt: 100, needsPerson: false }
  ])
  assert.equal(recent?.id, 'w2')
})

// --- design §6.3 ops ---------------------------------------------------------------------------

import {
  CANVAS_MAX_XY,
  CANVAS_MIN_XY,
  GROUP_NAME_MAX,
  LAST_SEEN_REFRESH_MS,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP
} from '../constants'
import {
  avatarFor,
  customColor,
  collapseGroup,
  createGroup,
  defaultAvatar,
  dropProject,
  dropTargetAt,
  expandGroup,
  fitGroup,
  fitLayout,
  folderStatus,
  groupBounds,
  keyString,
  layoutBytes,
  listSections,
  moveGroup,
  moveListRow,
  moveListSection,
  moveProject,
  newGroupId,
  nextGroupSlot,
  normalizeZoom,
  nudgeProjects,
  PALETTE_IDS,
  randomAvatar,
  reconcileSnapshot,
  renameGroup,
  resizeGroup,
  resizeGroupBy,
  runMigrations,
  setAvatar,
  setProjectsGroup,
  setView,
  setViewport,
  SPRITE_IDS,
  tidyGroup,
  tilesInRect,
  ungroup,
  UNGROUPED_SECTION,
  type CanvasGroup,
  type Migration,
  type ProjectPlacement
} from './canvas-model'

const DAY = 86_400_000
const k = (projectId: string, hostId = 'local') => ({ hostId, projectId })
const ks = (projectId: string, hostId = 'local') => keyString(k(projectId, hostId))
function place(projectId: string, x: number, y: number, groupId: string | null = null, lastSeenAt = 0): ProjectPlacement {
  return { hostId: 'local', projectId, x, y, groupId, lastSeenAt }
}
function group(id: string, name = id, collapsed = false, anchor = { x: 0, y: 0 }): CanvasGroup {
  return { id, name, collapsed, anchor }
}
function layoutWith(projects: ProjectPlacement[], groups: CanvasGroup[] = []): CanvasLayout {
  return { ...emptyLayout('p-test'), projects, groups }
}
function pos(layout: CanvasLayout, projectId: string): [number, number, string | null] {
  const p = layout.projects.find((q) => q.projectId === projectId)
  if (!p) throw new Error(`no ${projectId}`)
  return [p.x, p.y, p.groupId]
}
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('I4: a migration chain keeps every project, group and unknown field', () => {
  const table: Record<number, Migration> = {
    1: (raw) => ({ ...raw, stepOne: true }),
    2: (raw) => ({ ...raw, stepTwo: true })
  }
  const raw = { ...JSON.parse(JSON.stringify(stored)), schemaVersion: 1, extra: { keep: 'me' } }
  const out = runMigrations(raw, table, 3) as Record<string, unknown>
  assert.equal(out.schemaVersion, 3)
  assert.deepEqual(out.projects, stored.projects)
  assert.deepEqual(out.groups, stored.groups)
  assert.deepEqual(out.extra, { keep: 'me' })
  assert.equal(out.stepOne, true)
  assert.equal(out.stepTwo, true)
  // A missing step, a missing version or an up-to-date version leave the value untouched.
  assert.equal(runMigrations(raw, { 1: table[1] }, 3), raw)
  const noVersion = { projects: [] }
  assert.equal(runMigrations(noVersion, table, 3), noVersion)
  const current = { schemaVersion: 1 }
  assert.equal(runMigrations(current), current)
  // The production table is empty: an older version still reads as unreadable, never dropped.
  assert.equal(readLayout({ schemaVersion: 0 }).kind, 'unreadable')
})

test('I5: a newer schemaVersion reads as newer', () => {
  const read = readLayout({ ...JSON.parse(JSON.stringify(stored)), schemaVersion: 7 })
  assert.equal(read.kind, 'newer')
  assert.equal(read.layout.projects.length, 2)
})

test('moveProject clamps to CANVAS_MIN_XY', () => {
  const layout = layoutWith([place('a', 50, 50)])
  assert.deepEqual(pos(moveProject(layout, ks('a'), { x: -30, y: 12.6 }), 'a'), [CANVAS_MIN_XY, 13, null])
  assert.equal(moveProject(layout, ks('a'), { x: 50, y: 50 }), layout)
  assert.equal(moveProject(layout, ks('missing'), { x: 1, y: 1 }), layout)
})

test('nudgeProjects moves by the given delta and clamps', () => {
  const layout = layoutWith([place('a', 50, 50), place('b', 100, 10), place('c', 7, 7)])
  const next = nudgeProjects(layout, [ks('a'), ks('b')], 16, -64)
  assert.deepEqual(pos(next, 'a'), [66, CANVAS_MIN_XY, null])
  assert.deepEqual(pos(next, 'b'), [116, CANVAS_MIN_XY, null])
  assert.deepEqual(pos(next, 'c'), [7, 7, null])
})

test('normalizeZoom clamps and snaps', () => {
  assert.equal(normalizeZoom(9), ZOOM_MAX)
  assert.equal(normalizeZoom(0.1), ZOOM_MIN)
  assert.equal(normalizeZoom(1.04), 1)
  assert.equal(normalizeZoom(1.06), 1.1)
  assert.equal(normalizeZoom(0.7 + 0.1), 0.8)
  assert.equal(normalizeZoom(Number.NaN), 1)
})

test('setViewport never changes placements', () => {
  const layout = layoutWith([place('a', 50, 50)])
  const next = setViewport(layout, { zoom: 1.23, panX: 40, panY: Number.NaN })
  assert.equal(next.projects, layout.projects)
  assert.deepEqual(next.viewport, { zoom: 1.2, panX: 40, panY: 0 })
  assert.equal(setViewport(next, { zoom: 1.2 }), next)
})

test('setView persists the view', () => {
  const layout = layoutWith([])
  const next = setView(layout, 'list')
  assert.equal(next.view, 'list')
  assert.equal(setView(next, 'list'), next)
  assert.equal(readLayout(JSON.parse(JSON.stringify(next))).layout.view, 'list')
})

test('setAvatar changes one project', () => {
  const layout = layoutWith([place('a', 50, 50), place('b', 200, 50)])
  const next = setAvatar(layout, ks('a'), { sprite: 'fox', palette: 'grape' })
  assert.deepEqual(next.projects[0].avatar, { sprite: 'fox', palette: 'grape' })
  assert.equal(next.projects[1], layout.projects[1])
  assert.equal(setAvatar(next, ks('a'), { sprite: 'fox', palette: 'grape' }), next)
})

test('randomAvatar stays inside the 10 × 6 set', () => {
  const random = rng(7)
  for (const r of [() => 0, () => 0.9999999, () => 1, random]) {
    for (let i = 0; i < 50; i += 1) {
      const { sprite, palette } = randomAvatar(r)
      assert.ok(SPRITE_IDS.includes(sprite), sprite)
      assert.ok(PALETTE_IDS.includes(palette), palette)
    }
  }
  assert.match(newGroupId(rng(3)), /^g-[0-9a-z]{6}$/)
})

test('avatarFor draws unknown names as the default and keeps the stored value', () => {
  const placement: ProjectPlacement = { ...place('a', 50, 50), avatar: { sprite: 'dragon', palette: 'ember' } }
  const read = readLayout({ schemaVersion: 1, projects: [placement] })
  assert.deepEqual(read.layout.projects[0].avatar, { sprite: 'dragon', palette: 'ember' })
  const drawn = avatarFor(read.layout.projects[0])
  assert.ok(SPRITE_IDS.includes(drawn.sprite))
  assert.equal(drawn.palette, 'ember')
})

test('tilesInRect ignores folders, frames and collapsed members', () => {
  const layout = layoutWith(
    [place('free', 40, 40), place('open', 200, 40, 'g1'), place('shut', 360, 40, 'g2'), place('hidden', 500, 40)],
    [group('g1'), group('g2', 'g2', true, { x: 600, y: 300 })]
  )
  const visible = new Set([ks('free'), ks('open'), ks('shut')])
  assert.deepEqual(tilesInRect(layout, { x: 0, y: 0, w: 700, h: 300 }, visible), [ks('free'), ks('open')])
  // A rectangle over a frame or the folder only, with no tile box, selects nothing.
  assert.deepEqual(tilesInRect(layout, { x: 600, y: 300, w: 80, h: 96 }, visible), [])
  assert.deepEqual(tilesInRect(layout, { x: 172, y: 130, w: 20, h: 20 }, visible), [])
  // Negative extents (drag up-left) are normalised.
  assert.deepEqual(tilesInRect(layout, { x: 120, y: 120, w: -90, h: -90 }, visible), [ks('free')])
})

test('groupBounds follows the SRS formula', () => {
  const layout = layoutWith([place('a', 100, 200, 'g'), place('b', 228, 356, 'g')], [group('g')])
  assert.deepEqual(groupBounds(layout, layout.groups[0]), { x: 72, y: 94, w: 256, h: 358 })
  assert.deepEqual(groupBounds(layout, layout.groups[0], { excludeKey: ks('b') }), {
    x: 72, y: 94, w: 128, h: 202
  })
  assert.equal(groupBounds(layout, layout.groups[0], { visible: new Set() }), null)
  const shut = { ...layout.groups[0], collapsed: true, anchor: { x: 5, y: 6 } }
  assert.deepEqual(groupBounds(layout, shut), { x: 5, y: 6, w: 80, h: 96 })
})

test('resizeGroup stores a box that never cuts a member off; fitting clears it', () => {
  const layout = layoutWith([place('a', 100, 200, 'g'), place('b', 228, 356, 'g')], [group('g')])
  const fit = { x: 72, y: 94, w: 256, h: 358 }
  // Grow right and down.
  const grown = resizeGroup(layout, 'g', { ...fit, w: 400, h: 500 })
  assert.deepEqual(grown.groups[0].box, { x: 72, y: 94, w: 400, h: 500 })
  assert.deepEqual(groupBounds(grown, grown.groups[0]), { x: 72, y: 94, w: 400, h: 500 })
  // Shrinking past the members stops at them; landing exactly on the fit clears the box.
  const shrunk = resizeGroup(grown, 'g', { x: 200, y: 300, w: 10, h: 10 })
  assert.equal(shrunk.groups[0].box, undefined)
  assert.deepEqual(groupBounds(shrunk, shrunk.groups[0]), fit)
  // Same box again → same object.
  assert.equal(resizeGroup(grown, 'g', { x: 72, y: 94, w: 400, h: 500 }), grown)
  // Left edge out, right edge in: only the left side grows.
  const left = resizeGroup(layout, 'g', { x: 20, y: 94, w: 100, h: 358 })
  assert.deepEqual(left.groups[0].box, { x: 20, y: 94, w: 308, h: 358 })
  // Collapsed → no-op.
  const shut = layoutWith(layout.projects, [group('g', 'g', true)])
  assert.equal(resizeGroup(shut, 'g', { ...fit, w: 900 }), shut)
})

test('a resized group moves its box, keeps it when a member moves, and fits on request', () => {
  const layout = layoutWith([place('a', 100, 200, 'g'), place('b', 228, 356, 'g')], [group('g')])
  const grown = resizeGroupBy(layout, 'g', 64, 16)
  assert.deepEqual(grown.groups[0].box, { x: 72, y: 94, w: 320, h: 374 })
  const moved = moveGroup(grown, 'g', 10, 20)
  assert.deepEqual(moved.groups[0].box, { x: 82, y: 114, w: 320, h: 374 })
  // A member dragged past the box widens the frame (union) without changing the box.
  const out = moveProject(grown, ks('b'), { x: 500, y: 356 })
  assert.deepEqual(out.groups[0].box, grown.groups[0].box)
  assert.deepEqual(groupBounds(out, out.groups[0]), { x: 72, y: 94, w: 528, h: 374 })
  // A tile dropped in the empty part of the box joins the group.
  const withFree = layoutWith([...grown.projects, place('c', 900, 900)], grown.groups)
  assert.equal(dropTargetAt(withFree, { x: 380, y: 450 }), 'g')
  const fitted = fitGroup(grown, 'g')
  assert.equal(fitted.groups[0].box, undefined)
  assert.equal(fitGroup(fitted, 'g'), fitted)
  // Collapse puts the folder at the box's origin.
  assert.deepEqual(collapseGroup(resizeGroup(layout, 'g', { x: 40, y: 50, w: 300, h: 400 }), 'g').groups[0].anchor, {
    x: 40,
    y: 50
  })
})

test('readLayout keeps a valid group box and drops a broken one', () => {
  const base = JSON.parse(JSON.stringify(stored))
  base.groups[0].box = { x: 10.4, y: 20, w: 300, h: 200 }
  assert.deepEqual(readLayout(base).layout.groups[0].box, { x: 10, y: 20, w: 300, h: 200 })
  base.groups[0].box = { x: 10, y: 20, w: -5, h: 200 }
  assert.equal('box' in readLayout(base).layout.groups[0], false)
  base.groups[0].box = { x: 'a', y: 20, w: 5, h: 200 }
  assert.equal('box' in readLayout(base).layout.groups[0], false)
})

test('createGroup keeps coordinates and names Group n with the smallest unused n', () => {
  const layout = layoutWith(
    [place('a', 50, 50), place('b', 200, 50), place('x', 9, 9, 'g1'), place('y', 9, 300, 'g3')],
    [group('g1', 'Group 1'), group('g3', 'Group 3')]
  )
  const next = createGroup(layout, [ks('a'), ks('b')], 'g-new')
  assert.deepEqual(next.groups.map((g) => g.name), ['Group 1', 'Group 3', 'Group 2'])
  assert.deepEqual(pos(next, 'a'), [50, 50, 'g-new'])
  assert.deepEqual(pos(next, 'b'), [200, 50, 'g-new'])
  assert.equal(createGroup(layout, [], 'g-empty'), layout)
})

test('regrouping every member of a group removes that group', () => {
  const layout = layoutWith([place('a', 50, 50, 'g1'), place('b', 200, 50, 'g1')], [group('g1', 'Group 1')])
  const next = createGroup(layout, [ks('a'), ks('b')], 'g2')
  assert.deepEqual(next.groups.map((g) => g.id), ['g2'])
  // The name is chosen before pruneEmptyGroups (design §6.3), so 'Group 1' was still taken.
  assert.equal(next.groups[0].name, 'Group 2')
})

test('dropTargetAt excludes the dragged tile and prefers the newest group', () => {
  const layout = layoutWith([place('a', 100, 200, 'g1'), place('b', 120, 220, 'g2')], [group('g1'), group('g2')])
  assert.equal(dropTargetAt(layout, { x: 130, y: 230 }), 'g2')
  assert.equal(dropTargetAt(layout, { x: 130, y: 230 }, { excludeKey: ks('b') }), 'g1')
  // Edges are inside: g1's bounds start at (72, 94).
  assert.equal(dropTargetAt(layout, { x: 72, y: 94 }), 'g1')
  assert.equal(dropTargetAt(layout, { x: 71, y: 94 }), null)
})

test('dropProject keeps the drop position', () => {
  const layout = layoutWith([place('a', 50, 50), place('m', 400, 400, 'g')], [group('g')])
  assert.deepEqual(pos(dropProject(layout, ks('a'), { x: 300.4, y: 2 }, null), 'a'), [300, CANVAS_MIN_XY, null])
  assert.deepEqual(pos(dropProject(layout, ks('a'), { x: 390, y: 420 }, 'g'), 'a'), [390, 420, 'g'])
  assert.deepEqual(pos(dropProject(layout, ks('a'), { x: 390, y: 420 }, 'nope'), 'a'), [390, 420, null])
})

test('a drop on a folder takes the next free slot', () => {
  const anchor = { x: 500, y: 500 }
  // Members sit at slot 0 and slot 2 (G8): index 2 is taken, so the new tile goes to slot 3.
  const layout = layoutWith(
    [place('a', 528, 606, 'g'), place('b', 528, 762, 'g'), place('c', 40, 40)],
    [group('g', 'g', true, anchor)]
  )
  assert.deepEqual(nextGroupSlot(layout, 'g'), { x: 656, y: 762 })
  assert.deepEqual(pos(dropProject(layout, ks('c'), { x: 510, y: 510 }, 'g'), 'c'), [656, 762, 'g'])
})

test('setProjectsGroup joins a group at the next slot', () => {
  const layout = layoutWith([place('m', 100, 200, 'g'), place('a', 600, 600), place('b', 700, 700)], [group('g')])
  const next = setProjectsGroup(layout, [ks('a'), ks('b')], 'g')
  assert.deepEqual(pos(next, 'a'), [228, 200, 'g'])
  assert.deepEqual(pos(next, 'b'), [100, 356, 'g'])
  const out = setProjectsGroup(next, [ks('a')], null)
  assert.deepEqual(pos(out, 'a'), [228, 200, null])
})

test('the last member leaving removes the group', () => {
  const layout = layoutWith([place('a', 100, 200, 'g')], [group('g')])
  const withOrder = { ...layout, listOrder: { groups: ['g'], projects: { g: [ks('a')] } } }
  const next = dropProject(withOrder, ks('a'), { x: 600, y: 600 }, null)
  assert.deepEqual(next.groups, [])
  assert.deepEqual(next.listOrder, { groups: [], projects: {} })
})

test('moveGroup shifts every member and the anchor by the same delta', () => {
  const layout = layoutWith(
    [place('a', 100, 200, 'g'), place('b', 228, 356, 'g'), place('c', 10, 10)],
    [group('g', 'g', false, { x: 5, y: 5 })]
  )
  const next = moveGroup(layout, 'g', 10, -500)
  assert.deepEqual(pos(next, 'a'), [110, CANVAS_MIN_XY, 'g'])
  assert.deepEqual(pos(next, 'b'), [238, 160, 'g'])
  assert.deepEqual(pos(next, 'c'), [10, 10, null])
  // The anchor moves by the same delta and is clamped onto the canvas (I8, fix pass 1).
  assert.deepEqual(next.groups[0].anchor, { x: 15, y: CANVAS_MIN_XY })
  assert.equal(moveGroup(next, 'g', 0, 0), next)
})

test('collapse records the anchor at the bounds origin', () => {
  const layout = layoutWith([place('a', 100, 200, 'g'), place('b', 228, 356, 'g')], [group('g')])
  const next = collapseGroup(layout, 'g')
  assert.equal(next.groups[0].collapsed, true)
  assert.deepEqual(next.groups[0].anchor, { x: 72, y: 94 })
  assert.equal(collapseGroup(next, 'g'), next)
})

test('collapse then expand leaves member coordinates unchanged', () => {
  const layout = layoutWith([place('a', 100, 200, 'g'), place('b', 228, 356, 'g')], [group('g')])
  const round = expandGroup(collapseGroup(layout, 'g'), 'g')
  assert.equal(round.groups[0].collapsed, false)
  assert.deepEqual(round.projects, layout.projects)
})

test('moving a collapsed group moves its members', () => {
  const layout = collapseGroup(layoutWith([place('a', 100, 200, 'g'), place('b', 228, 356, 'g')], [group('g')]), 'g')
  const next = moveGroup(layout, 'g', 30, 40)
  assert.deepEqual(pos(next, 'a'), [130, 240, 'g'])
  assert.deepEqual(next.groups[0].anchor, { x: 102, y: 134 })
})

test('folderStatus: attention > working > unknown > none', () => {
  assert.equal(folderStatus([]), 'none')
  assert.equal(folderStatus(['none', 'unknown']), 'unknown')
  assert.equal(folderStatus(['unknown', 'working', 'none']), 'working')
  assert.equal(folderStatus(['working', 'attention', 'unknown']), 'attention')
})

test('renameGroup trims, cuts to GROUP_NAME_MAX and ignores an empty name', () => {
  const layout = layoutWith([place('a', 100, 200, 'g')], [group('g', 'Old')])
  assert.equal(renameGroup(layout, 'g', '  Product  ').groups[0].name, 'Product')
  assert.equal(renameGroup(layout, 'g', 'x'.repeat(50)).groups[0].name.length, GROUP_NAME_MAX)
  assert.equal(renameGroup(layout, 'g', '   '), layout)
  assert.equal(renameGroup(layout, 'g', 'Old'), layout)
})

test('ungroup keeps member coordinates and removes the group', () => {
  const layout = {
    ...layoutWith([place('a', 100, 200, 'g'), place('b', 228, 356, 'g')], [group('g')]),
    listOrder: { groups: ['g'], projects: { g: [ks('b'), ks('a')] } }
  }
  const next = ungroup(layout, 'g')
  assert.deepEqual(pos(next, 'a'), [100, 200, null])
  assert.deepEqual(pos(next, 'b'), [228, 356, null])
  assert.deepEqual(next.groups, [])
  assert.deepEqual(next.listOrder, { groups: [], projects: {} })
})

test('tidyGroup puts members on the grid in reading order and leaves others alone', () => {
  const layout = layoutWith(
    [
      place('a', 300, 500, 'g'),
      place('b', 100, 520, 'g'),
      place('c', 200, 300, 'g'),
      place('d', 400, 310, 'g'),
      place('e', 999, 999, 'g'),
      place('loose', 50, 50)
    ],
    [group('g')]
  )
  const visible = new Set(['a', 'b', 'c', 'd', 'loose'].map((id) => ks(id)))
  const next = tidyGroup(layout, 'g', visible)
  assert.deepEqual(pos(next, 'c'), [100, 300, 'g'])
  assert.deepEqual(pos(next, 'd'), [228, 300, 'g'])
  assert.deepEqual(pos(next, 'b'), [100, 456, 'g'])
  assert.deepEqual(pos(next, 'a'), [228, 456, 'g'])
  assert.deepEqual(pos(next, 'e'), [999, 999, 'g'])
  assert.deepEqual(pos(next, 'loose'), [50, 50, null])
  assert.equal(tidyGroup(collapseGroup(layout, 'g'), 'g', visible).projects, collapseGroup(layout, 'g').projects)
})

test('auto-placed tiles avoid tiles, group bounds and folders', () => {
  const layout = layoutWith(
    [
      place('tile', 4, 4),
      place('member', 160, 120, 'open'),
      place('folded', 388, 4, 'shut')
    ],
    [group('open'), group('shut', 'shut', true, { x: 280, y: 20 })]
  )
  const next = autoPlace(layout, [{ ...k('n1'), name: 'alpha' }, { ...k('n2'), name: 'beta' }], 5, 4)
  // Cell 0 has a tile, cell 1 the expanded group's bounds, cell 2 the folder; a member of a
  // collapsed group does not block cell 3.
  assert.deepEqual(pos(next, 'n1'), [388, 4, null])
  assert.deepEqual(pos(next, 'n2'), [4, 160, null])
  assert.equal(next.projects.find((p) => p.projectId === 'n1')?.lastSeenAt, 5)
})

test('placed tiles never move', () => {
  const layout = layoutWith([place('a', 600, 600), place('b', 28, 110, null, 3)])
  const next = autoPlace(layout, [{ ...k('a'), name: 'a' }, { ...k('c'), name: 'c' }], 9, 3)
  assert.deepEqual(next.projects.slice(0, 2), layout.projects)
  assert.equal(autoPlace(next, [{ ...k('c'), name: 'c' }], 10, 3), next)
})

test('I3: autoPlace is independent of input order', () => {
  const base = layoutWith([place('x', 156, 110)])
  const keys = ['m', 'b', 'z', 'a', 'q'].map((id, i) => ({ ...k(id, i % 2 ? 'ssh:box' : 'local'), name: `n${5 - i}` }))
  const one = autoPlace(base, keys, 1, 3)
  const two = autoPlace(base, [...keys].reverse(), 1, 3)
  assert.deepEqual(one, two)
})

test('I6: an incomplete snapshot removes nothing', () => {
  const now = 400 * DAY
  const layout = layoutWith([place('gone', 50, 50, null, 0), place('here', 200, 50, null, now)])
  const facts = { present: [{ ...k('here'), name: 'here' }], placeable: new Set([ks('here')]), complete: false }
  const result = reconcileSnapshot(layout, facts, { now, columns: 3, retentionDays: 30 })
  assert.equal(result.removed, 0)
  assert.equal(result.layout, layout)
  const complete = reconcileSnapshot(layout, { ...facts, complete: true }, { now, columns: 3, retentionDays: 30 })
  assert.equal(complete.removed, 1)
  assert.deepEqual(complete.layout.projects.map((p) => p.projectId), ['here'])
})

test('an orphan returns to its place inside the retention window', () => {
  const now = 100 * DAY
  const layout = layoutWith([place('away', 333, 444, null, now - 10 * DAY)])
  const without = reconcileSnapshot(layout, { present: [], placeable: new Set(), complete: true }, {
    now, columns: 3, retentionDays: 30
  })
  assert.equal(without.layout, layout)
  const back = reconcileSnapshot(
    without.layout,
    { present: [{ ...k('away'), name: 'away' }], placeable: new Set([ks('away')]), complete: true },
    { now: now + DAY, columns: 3, retentionDays: 30 }
  )
  assert.equal(back.added, 0)
  assert.deepEqual(pos(back.layout, 'away'), [333, 444, null])
})

test('an orphan-only group is kept', () => {
  const now = 100 * DAY
  const layout = layoutWith([place('orphan', 100, 200, 'g', now - 5 * DAY)], [group('g')])
  const facts = { present: [], placeable: new Set<string>(), complete: true }
  const kept = reconcileSnapshot(layout, facts, { now, columns: 3, retentionDays: 30 })
  assert.deepEqual(kept.layout.groups.map((g) => g.id), ['g'])
  const later = reconcileSnapshot(layout, facts, { now: now + 40 * DAY, columns: 3, retentionDays: 30 })
  assert.equal(later.removed, 1)
  assert.deepEqual(later.layout.groups, [])
})

test('lastSeenAt is rewritten at most every LAST_SEEN_REFRESH_MS', () => {
  const now = 10 * DAY
  const facts = { present: [{ ...k('a'), name: 'a' }], placeable: new Set([ks('a')]), complete: true }
  const fresh = layoutWith([place('a', 50, 50, null, now - 3_600_000)])
  const same = reconcileSnapshot(fresh, facts, { now, columns: 3, retentionDays: 30 })
  assert.equal(same.layout, fresh)
  assert.equal(same.touched, 0)
  const old = layoutWith([place('a', 50, 50, null, now - LAST_SEEN_REFRESH_MS - 1)])
  const touched = reconcileSnapshot(old, facts, { now, columns: 3, retentionDays: 30 })
  assert.equal(touched.touched, 1)
  assert.equal(touched.layout.projects[0].lastSeenAt, now)
})

test('fitLayout drops the oldest orphans first and only after a snapshot', () => {
  const projects = Array.from({ length: 40 }, (_, i) => place(`p${i}`, 10 + i, 10, null, i))
  const layout = layoutWith(projects)
  const present = new Set([ks('p0'), ks('p1')])
  const max = layoutBytes(layout) - 200
  const fitted = fitLayout(layout, present, max)
  assert.ok(fitted.fits)
  assert.ok(fitted.dropped > 0)
  const kept = new Set(fitted.layout.projects.map((p) => p.projectId))
  assert.ok(kept.has('p0') && kept.has('p1') && kept.has('p39'))
  assert.ok(!kept.has('p2'))
  assert.deepEqual(fitLayout(layout, null, max), { layout, dropped: 0, fits: false })
  assert.deepEqual(fitLayout(layout, present), { layout, dropped: 0, fits: true })
})

test('listSections: stored order, then creation order; Ungrouped last and only when non-empty; collapsed groups listed', () => {
  const layout: CanvasLayout = {
    ...layoutWith(
      [
        place('a1', 40, 40, 'g1'),
        place('b1', 300, 40, 'g2'),
        place('b2', 200, 40, 'g2'),
        place('b3', 100, 40, 'g2'),
        place('c1', 40, 400, 'g3'),
        place('loose', 600, 40)
      ],
      [group('g1', 'One'), group('g2', 'Two'), group('g3', 'Three', true, { x: 9, y: 9 })]
    ),
    listOrder: { groups: ['g2'], projects: { g2: [ks('b1'), 'ghost\nkey'] } }
  }
  const visible = new Set(['b1', 'b2', 'b3', 'c1', 'loose'].map((id) => ks(id)))
  const sections = listSections(layout, visible)
  assert.deepEqual(sections.map((s) => [s.id, s.name]), [['g2', 'Two'], ['g3', 'Three'], [UNGROUPED_SECTION, null]])
  assert.deepEqual(sections[0].keys, [ks('b1'), ks('b3'), ks('b2')])
  const noLoose = listSections(layout, new Set([ks('b1')]))
  assert.deepEqual(noLoose.map((s) => s.id), ['g2'])
})

test('moveListRow inside a section leaves coordinates untouched', () => {
  const layout = layoutWith([place('a', 40, 40), place('b', 200, 40), place('c', 400, 40)])
  const visible = new Set(['a', 'b', 'c'].map((id) => ks(id)))
  const next = moveListRow(layout, ks('c'), UNGROUPED_SECTION, 0, visible)
  assert.equal(next.projects, layout.projects)
  assert.deepEqual(next.listOrder.projects[UNGROUPED_SECTION], [ks('c'), ks('a'), ks('b')])
  assert.equal(moveListRow(next, ks('c'), UNGROUPED_SECTION, -5, visible), next)
})

test('moveListRow to another section changes the group and takes the next slot', () => {
  const layout = layoutWith([place('m', 100, 200, 'g'), place('a', 600, 600), place('b', 700, 600)], [group('g')])
  const visible = new Set(['m', 'a', 'b'].map((id) => ks(id)))
  const next = moveListRow(layout, ks('a'), 'g', 0, visible)
  assert.deepEqual(pos(next, 'a'), [228, 200, 'g'])
  assert.deepEqual(next.listOrder.projects.g, [ks('a'), ks('m')])
  assert.deepEqual(next.listOrder.projects[UNGROUPED_SECTION], [ks('b')])
})

test('moveListSection reorders listOrder.groups', () => {
  const layout = layoutWith(
    [place('a', 40, 40, 'g1'), place('b', 40, 300, 'g2'), place('c', 40, 600, 'g3')],
    [group('g1'), group('g2'), group('g3')]
  )
  const visible = new Set(['a', 'b', 'c'].map((id) => ks(id)))
  const next = moveListSection(layout, 'g3', 0, visible)
  assert.deepEqual(next.listOrder.groups, ['g3', 'g1', 'g2'])
  assert.deepEqual(listSections(next, visible).map((s) => s.id), ['g3', 'g1', 'g2'])
  assert.equal(moveListSection(next, 'missing', 0, visible), next)
})

test('I2: after any sequence of group ops every groupId is null or a stored group', () => {
  const random = rng(42)
  const ids = Array.from({ length: 12 }, (_, i) => `p${i}`)
  let layout = layoutWith(ids.map((id, i) => place(id, 40 + (i % 4) * 128, 110 + Math.floor(i / 4) * 156)))
  const visible = new Set(ids.slice(0, 10).map((id) => ks(id)))
  const anyKey = () => ks(ids[Math.floor(random() * ids.length)])
  const anyGroup = () => (layout.groups.length ? layout.groups[Math.floor(random() * layout.groups.length)].id : 'none')
  for (let step = 0; step < 400; step += 1) {
    const op = Math.floor(random() * 11)
    if (op === 0) layout = createGroup(layout, [anyKey(), anyKey()], newGroupId(random))
    else if (op === 1) layout = dropProject(layout, anyKey(), { x: random() * 900 - 100, y: random() * 900 - 100 }, random() < 0.3 ? null : anyGroup(), visible)
    else if (op === 2) layout = setProjectsGroup(layout, [anyKey(), anyKey()], random() < 0.3 ? null : anyGroup(), visible)
    else if (op === 3) layout = ungroup(layout, anyGroup())
    else if (op === 4) layout = collapseGroup(layout, anyGroup(), visible)
    else if (op === 5) layout = expandGroup(layout, anyGroup())
    else if (op === 6) layout = moveGroup(layout, anyGroup(), random() * 600 - 300, random() * 600 - 300)
    else if (op === 7) layout = tidyGroup(layout, anyGroup(), visible)
    else if (op === 8) layout = moveListRow(layout, anyKey(), random() < 0.3 ? UNGROUPED_SECTION : anyGroup(), Math.floor(random() * 5), visible)
    else if (op === 9) layout = nudgeProjects(layout, [anyKey()], random() * 200 - 100, random() * 200 - 100)
    else layout = setViewport(layout, { zoom: random() * 3 - 0.5, panX: random() * 100 })
    const groupIds = new Set(layout.groups.map((g) => g.id))
    for (const p of layout.projects) {
      assert.ok(p.groupId === null || groupIds.has(p.groupId), `step ${step}: ${p.projectId} → ${p.groupId}`)
    }
    for (const g of layout.groups) {
      assert.ok(layout.projects.some((p) => p.groupId === g.id), `step ${step}: empty group ${g.id}`)
    }
  }
  assert.equal(layout.projects.length, ids.length)
})

test('I8: coordinates stay finite and >= CANVAS_MIN_XY; zoom is a ZOOM_STEP multiple in range', () => {
  const random = rng(8)
  const ids = ['a', 'b', 'c', 'd']
  const visible = new Set(ids.map((id) => ks(id)))
  let layout = layoutWith(
    [place('a', 50, 50, 'g'), place('b', 300, 300, 'g'), place('c', 600, 40), place('d', 900, 900)],
    [group('g', 'g', false, { x: CANVAS_MIN_XY, y: CANVAS_MIN_XY })]
  )
  const inRange = (v: number) => Number.isFinite(v) && v >= CANVAS_MIN_XY && v <= CANVAS_MAX_XY
  for (let step = 0; step < 600; step += 1) {
    const d = () => (random() < 0.05 ? Number.NaN : random() * 4000 - 2000)
    const anyKey = () => ks(ids[Math.floor(random() * ids.length)])
    const g = layout.groups[0]?.id ?? 'g'
    const op = Math.floor(random() * 11)
    if (op === 0) layout = moveProject(layout, anyKey(), { x: d(), y: d() })
    else if (op === 1) layout = nudgeProjects(layout, [anyKey(), anyKey()], d(), d())
    else if (op === 2) layout = moveGroup(layout, g, d(), d())
    // A drop onto the group: a folder drop when it is collapsed.
    else if (op === 3) layout = dropProject(layout, anyKey(), { x: d(), y: d() }, random() < 0.6 ? g : null, visible)
    else if (op === 4) layout = collapseGroup(layout, g, visible)
    else if (op === 5) layout = expandGroup(layout, g)
    else if (op === 6) layout = tidyGroup(layout, g, visible)
    else if (op === 7) layout = setProjectsGroup(layout, [anyKey(), anyKey()], random() < 0.7 ? g : null, visible)
    else if (op === 8) layout = layout.groups.length === 0 ? createGroup(layout, [anyKey(), anyKey()], `g${step}`) : layout
    else if (op === 9) layout = moveProject(layout, anyKey(), { x: 1e9, y: -1e9 })
    else layout = setViewport(layout, { zoom: d() / 500 })
    for (const p of layout.projects) {
      assert.ok(inRange(p.x) && inRange(p.y), `step ${step}: ${p.projectId} ${p.x},${p.y}`)
    }
    for (const grp of layout.groups) {
      assert.ok(inRange(grp.anchor.x) && inRange(grp.anchor.y), `step ${step}: anchor ${grp.anchor.x},${grp.anchor.y}`)
    }
    const zoom = layout.viewport.zoom
    assert.ok(zoom >= ZOOM_MIN && zoom <= ZOOM_MAX, `zoom ${zoom}`)
    assert.ok(Math.abs(zoom / ZOOM_STEP - Math.round(zoom / ZOOM_STEP)) < 1e-9, `zoom ${zoom}`)
  }
})

test('anchors are clamped on read and on collapse', () => {
  const read = readLayout({
    schemaVersion: 1,
    projects: [{ hostId: 'local', projectId: 'a', x: 10, y: 10, groupId: 'g' }],
    groups: [{ id: 'g', name: 'G', collapsed: true, anchor: { x: -24, y: 1e12 } }]
  })
  assert.deepEqual(read.layout.groups[0].anchor, { x: CANVAS_MIN_XY, y: CANVAS_MAX_XY })
  // Members at the top-left corner: the bounds origin is off-canvas (-24, -102).
  const layout = layoutWith([place('a', 4, 4, 'g')], [group('g')])
  assert.deepEqual(collapseGroup(layout, 'g').groups[0].anchor, { x: CANVAS_MIN_XY, y: CANVAS_MIN_XY })
  // A collapsed group cannot be moved so its folder leaves the canvas.
  const folded = layoutWith([place('a', 500, 500, 'g')], [group('g', 'g', true, { x: 10, y: 400 })])
  const moved = moveGroup(folded, 'g', -100, 0)
  assert.deepEqual(moved.groups[0].anchor, { x: CANVAS_MIN_XY, y: 400 })
  assert.deepEqual(pos(moved, 'a'), [494, 500, 'g'])
})

test('autoPlace never stacks: 300 keys in one column are all distinct', () => {
  const keys = Array.from({ length: 300 }, (_, i) => ({ ...k(`p${String(i).padStart(3, '0')}`), name: `p${i}` }))
  const next = autoPlace(layoutWith([]), keys, 1, 1)
  assert.equal(next.projects.length, 300)
  const spots = new Set(next.projects.map((p) => `${p.x},${p.y}`))
  assert.equal(spots.size, 300)
  for (const p of next.projects) assert.ok(p.y <= CANVAS_MAX_XY)
})

test('autoPlace continues in the next band of columns past CANVAS_MAX_XY (500 keys, 1 column)', () => {
  const keys = Array.from({ length: 500 }, (_, i) => ({ ...k(`q${String(i).padStart(4, '0')}`), name: `q${String(i).padStart(4, '0')}` }))
  const next = autoPlace(layoutWith([]), keys, 1, 1)
  assert.equal(next.projects.length, 500)
  assert.equal(new Set(next.projects.map((p) => `${p.x},${p.y}`)).size, 500)
  for (const p of next.projects) {
    assert.ok(p.x >= CANVAS_MIN_XY && p.x <= CANVAS_MAX_XY && p.y >= CANVAS_MIN_XY && p.y <= CANVAS_MAX_XY, `${p.x},${p.y}`)
  }
  // The first band holds every row that fits; the next key starts the band to its right.
  const rows = Math.floor((CANVAS_MAX_XY - CANVAS_MIN_XY) / 156) + 1
  assert.deepEqual(pos(next, `q${String(rows - 1).padStart(4, '0')}`), [CANVAS_MIN_XY, CANVAS_MIN_XY + (rows - 1) * 156, null])
  assert.deepEqual(pos(next, `q${String(rows).padStart(4, '0')}`), [CANVAS_MIN_XY + 128, CANVAS_MIN_XY, null])
})

test('a drop on a folder whose members sit at the top-left edge lands on their grid', () => {
  // Members at (4,4) and (132,4): the expanded origin is (-24,-102), the clamped anchor (4,4).
  const layout = collapseGroup(
    layoutWith([place('a', 4, 4, 'g'), place('b', 132, 4, 'g'), place('c', 900, 900)], [group('g')]),
    'g'
  )
  assert.deepEqual(layout.groups[0].anchor, { x: CANVAS_MIN_XY, y: CANVAS_MIN_XY })
  // Slot 2 of the members' grid: (minX, minY + GRID_ROW) — not anchor-relative (32, 266).
  assert.deepEqual(nextGroupSlot(layout, 'g'), { x: 4, y: 160 })
  assert.deepEqual(pos(dropProject(layout, ks('c'), { x: 10, y: 10 }, 'g'), 'c'), [4, 160, 'g'])
  // With no member to measure, the anchor is the fallback.
  const lone = layoutWith([place('z', 50, 50, 'h')], [group('h', 'h', true, { x: 300, y: 300 })])
  assert.deepEqual(nextGroupSlot(lone, 'h', new Set()), { x: 328, y: 406 })
})

test('defaultAvatar determinism', () => {
  const key = k('checkout', 'ssh:box')
  const first = defaultAvatar(key)
  assert.deepEqual(defaultAvatar({ ...key }), first)
  assert.deepEqual(defaultAvatar(JSON.parse(JSON.stringify(key))), first)
  assert.ok(SPRITE_IDS.includes(first.sprite) && PALETTE_IDS.includes(first.palette))
  // The default does not depend on anything but the key.
  assert.deepEqual(avatarFor(place('x', 50, 50)), defaultAvatar(k('x')))
  const seen = new Set(Array.from({ length: 60 }, (_, i) => JSON.stringify(defaultAvatar(k(`p${i}`)))))
  assert.ok(seen.size > 1, 'different keys spread over the set')
})

test('listOrder drops prototype keys and sections of missing groups on read', () => {
  const raw = JSON.parse(
    '{"schemaVersion":1,"projects":[{"hostId":"local","projectId":"a","x":10,"y":10,"groupId":"g"}],' +
      '"groups":[{"id":"g","name":"G","collapsed":false,"anchor":{"x":4,"y":4}}],' +
      '"listOrder":{"groups":["g"],"projects":{"__proto__":["x"],"constructor":["y"],"prototype":["z"],' +
      '"gone":["local\\na"],"g":["local\\na"],"_":["local\\nb"]}}}'
  )
  const read = readLayout(raw)
  assert.deepEqual(Object.keys(read.layout.listOrder.projects).sort(), ['_', 'g'])
  assert.equal(Object.getPrototypeOf(read.layout.listOrder.projects), Object.prototype)
})

test('adding presets does not change any default avatar', () => {
  // Recorded before rose/teal/mint/slate/coral/lilac were added: defaults hash over the first six.
  const recorded: [string, string, string, string][] = [
    ['local', 'a', 'mushroom', 'mono'],
    ['local', 'b', 'alien', 'mono'],
    ['ssh:box', 'a', 'cat', 'ocean'],
    ['local', 'checkout', 'slime', 'sun'],
    ['wsl:ubuntu', 'api', 'alien', 'moss'],
    ['local', 'p0', 'frog', 'mono'],
    ['local', 'p1', 'mushroom', 'mono'],
    ['local', 'p17', 'robot', 'mono'],
    ['local', 'p42', 'slime', 'grape'],
    ['pair:x', 'web', 'mushroom', 'ocean']
  ]
  for (const [hostId, projectId, sprite, palette] of recorded) {
    assert.deepEqual(defaultAvatar({ hostId, projectId }), { sprite, palette }, `${hostId}/${projectId}`)
  }
  const original = new Set(PALETTE_IDS.slice(0, 6))
  for (let i = 0; i < 500; i += 1) {
    assert.ok(original.has(defaultAvatar(k(`q${i}`)).palette), 'defaults only use the original six')
  }
})

test('a custom colour is kept as lower-case #rrggbb; anything else draws the default', () => {
  assert.equal(customColor('#3A7BD5'), '#3a7bd5')
  for (const bad of ['#3a7bd', '#3a7bd5f', '#3a7bdg', 'red', '3a7bd5', '', null, 42]) {
    assert.equal(customColor(bad), null, String(bad))
  }
  const withColor: ProjectPlacement = { ...place('x', 10, 10), avatar: { sprite: 'fox', palette: '#3A7BD5' } }
  assert.deepEqual(avatarFor(withColor), { sprite: 'fox', palette: '#3a7bd5' })
  const withBad: ProjectPlacement = { ...place('x', 10, 10), avatar: { sprite: 'fox', palette: '#zzzzzz' } }
  assert.deepEqual(avatarFor(withBad), { sprite: 'fox', palette: defaultAvatar(k('x')).palette })
  // Stored as written: readLayout keeps the raw value, as for any unknown palette name.
  const read = readLayout({ schemaVersion: 1, projects: [withColor] })
  assert.equal(read.layout.projects[0].avatar?.palette, '#3A7BD5')
  // A new preset round-trips by name.
  const lilac: ProjectPlacement = { ...place('x', 10, 10), avatar: { sprite: 'duck', palette: 'lilac' } }
  assert.deepEqual(avatarFor(lilac), { sprite: 'duck', palette: 'lilac' })
})

test('Shuffle can pick the new presets', () => {
  assert.equal(randomAvatar(() => 0.999).palette, 'lilac')
  assert.equal(randomAvatar(() => 0).palette, 'mono')
})
