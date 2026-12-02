import { assert, test } from 'orca/testing'
import {
  emptyLayout,
  keyString,
  listSections,
  moveListRow,
  moveListSection,
  UNGROUPED_SECTION,
  type CanvasGroup,
  type CanvasLayout,
  type ListSection,
  type ProjectPlacement
} from '../../shared/canvas-model'
import {
  keyboardRowTarget,
  keyboardSectionTarget,
  rowDropIsNoop,
  rowDropTarget,
  sectionDropTarget,
  type RowGeometry
} from './reorder'

const ks = (projectId: string) => keyString({ hostId: 'local', projectId })
function place(projectId: string, x: number, y: number, groupId: string | null = null): ProjectPlacement {
  return { hostId: 'local', projectId, x, y, groupId, lastSeenAt: 0 }
}
function group(id: string): CanvasGroup {
  return { id, name: id, collapsed: false, anchor: { x: 0, y: 0 } }
}
function layoutWith(projects: ProjectPlacement[], groups: CanvasGroup[] = []): CanvasLayout {
  return { ...emptyLayout('p-test'), projects, groups }
}

const SECTIONS: ListSection[] = [
  { id: 'g1', name: 'One', keys: ['a', 'b'] },
  { id: 'g2', name: 'Two', keys: ['c'] },
  { id: UNGROUPED_SECTION, name: null, keys: ['d', 'e'] }
]

test('keyboardRowTarget moves one place inside a section', () => {
  assert.deepEqual(keyboardRowTarget(SECTIONS, 'b', -1), { section: 'g1', index: 0 })
  assert.deepEqual(keyboardRowTarget(SECTIONS, 'a', 1), { section: 'g1', index: 1 })
  assert.deepEqual(keyboardRowTarget(SECTIONS, 'd', 1), { section: UNGROUPED_SECTION, index: 1 })
})

test('keyboardRowTarget crosses a section edge to the end / start of the neighbour', () => {
  assert.deepEqual(keyboardRowTarget(SECTIONS, 'b', 1), { section: 'g2', index: 0 })
  assert.deepEqual(keyboardRowTarget(SECTIONS, 'c', -1), { section: 'g1', index: 2 })
  assert.deepEqual(keyboardRowTarget(SECTIONS, 'c', 1), { section: UNGROUPED_SECTION, index: 0 })
  assert.deepEqual(keyboardRowTarget(SECTIONS, 'd', -1), { section: 'g2', index: 1 })
})

test('keyboardRowTarget is null at the first and last row and for an unknown key', () => {
  assert.equal(keyboardRowTarget(SECTIONS, 'a', -1), null)
  assert.equal(keyboardRowTarget(SECTIONS, 'e', 1), null)
  assert.equal(keyboardRowTarget(SECTIONS, 'zz', 1), null)
})

test('keyboardSectionTarget moves among groups only; Ungrouped never moves', () => {
  assert.equal(keyboardSectionTarget(SECTIONS, 'g2', -1), 0)
  assert.equal(keyboardSectionTarget(SECTIONS, 'g1', 1), 1)
  assert.equal(keyboardSectionTarget(SECTIONS, 'g1', -1), null)
  assert.equal(keyboardSectionTarget(SECTIONS, 'g2', 1), null)
  assert.equal(keyboardSectionTarget(SECTIONS, UNGROUPED_SECTION, -1), null)
})

test('Mod+ArrowDown on the last row of a group moves it to Ungrouped through moveListRow', () => {
  const layout = layoutWith(
    [place('a', 40, 40, 'g1'), place('b', 200, 40, 'g1'), place('c', 40, 400)],
    [group('g1')]
  )
  const visible = new Set(['a', 'b', 'c'].map(ks))
  const target = keyboardRowTarget(listSections(layout, visible), ks('b'), 1)
  assert.deepEqual(target, { section: UNGROUPED_SECTION, index: 0 })
  if (!target) return
  const next = moveListRow(layout, ks('b'), target.section, target.index, visible)
  const after = listSections(next, visible)
  assert.deepEqual(after.map((s) => [s.id, s.keys]), [
    ['g1', [ks('a')]],
    [UNGROUPED_SECTION, [ks('b'), ks('c')]]
  ])
  assert.equal(next.projects.find((p) => p.projectId === 'b')?.groupId, null)
})

test('Mod+ArrowUp on a group title reorders listOrder.groups through moveListSection', () => {
  const layout = layoutWith([place('a', 40, 40, 'g1'), place('b', 40, 300, 'g2')], [group('g1'), group('g2')])
  const visible = new Set(['a', 'b'].map(ks))
  const index = keyboardSectionTarget(listSections(layout, visible), 'g2', -1)
  assert.equal(index, 0)
  if (index === null) return
  assert.deepEqual(moveListSection(layout, 'g2', index, visible).listOrder.groups, ['g2', 'g1'])
})

// Two sections: g1 rows at 0–32, 32–64; Ungrouped rows at 100–132, 132–164.
const GEOMETRY: RowGeometry[] = [
  { id: 'g1', box: { top: 0, bottom: 64 }, rows: [{ key: 'a', top: 0, bottom: 32 }, { key: 'b', top: 32, bottom: 64 }] },
  {
    id: UNGROUPED_SECTION,
    box: { top: 80, bottom: 164 },
    rows: [{ key: 'c', top: 100, bottom: 132 }, { key: 'd', top: 132, bottom: 164 }]
  }
]

test('rowDropTarget counts rows above the pointer without the dragged one', () => {
  assert.deepEqual(rowDropTarget(GEOMETRY, 'a', 50), { section: 'g1', index: 1, lineY: 64 })
  assert.deepEqual(rowDropTarget(GEOMETRY, 'b', 10), { section: 'g1', index: 0, lineY: 0 })
  assert.deepEqual(rowDropTarget(GEOMETRY, 'a', 120), { section: UNGROUPED_SECTION, index: 1, lineY: 132 })
})

test('rowDropTarget takes the nearest section outside every section box', () => {
  assert.equal(rowDropTarget(GEOMETRY, 'c', -40)?.section, 'g1')
  assert.equal(rowDropTarget(GEOMETRY, 'c', 70)?.section, 'g1')
  assert.equal(rowDropTarget(GEOMETRY, 'a', 78)?.section, UNGROUPED_SECTION)
  assert.deepEqual(rowDropTarget(GEOMETRY, 'a', 900), { section: UNGROUPED_SECTION, index: 2, lineY: 164 })
  assert.equal(rowDropTarget([], 'a', 0), null)
})

test('sectionDropTarget indexes among the other groups', () => {
  const groups = [
    { id: 'g1', box: { top: 0, bottom: 100 } },
    { id: 'g2', box: { top: 100, bottom: 200 } },
    { id: 'g3', box: { top: 200, bottom: 300 } }
  ]
  assert.deepEqual(sectionDropTarget(groups, 'g3', 10), { index: 0, lineY: 0 })
  assert.deepEqual(sectionDropTarget(groups, 'g1', 260), { index: 2, lineY: 300 })
  assert.deepEqual(sectionDropTarget(groups, 'g1', 160), { index: 1, lineY: 200 })
  assert.equal(sectionDropTarget(groups, UNGROUPED_SECTION, 10), null)
})

test('rowDropIsNoop only for the row’s own place', () => {
  assert.equal(rowDropIsNoop(SECTIONS, 'b', { section: 'g1', index: 1 }), true)
  assert.equal(rowDropIsNoop(SECTIONS, 'b', { section: 'g1', index: 0 }), false)
  assert.equal(rowDropIsNoop(SECTIONS, 'b', { section: 'g2', index: 1 }), false)
})
