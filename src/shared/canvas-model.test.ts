import { assert, test } from 'orca/testing'
import {
  autoPlace,
  emptyLayout,
  readLayout,
  representativeWorkspace,
  TILE_H,
  TILE_W,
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
  const start = autoPlace(emptyLayout(), [{ hostId: 'local', projectId: 'fixed' }], 1)
  start.projects[0].x = 156
  const keys = ['fixed', 'a', 'b', 'c', 'd', 'e'].map((projectId) => ({ hostId: 'local', projectId }))
  const { projects } = autoPlace(start, keys, 2)
  assert.deepEqual([projects[0].x, projects[0].y], [156, 28])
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
