import { assert, test } from 'orca/testing'
import { POST_MAX_BYTES } from '../constants'
import type { ProjectView } from '../protocol'
import { keyString } from '../shared/canvas-model'
import { diffProjects, jsonBytes, projectsPost } from './diff'

function view(projectId: string, extra: Partial<ProjectView> = {}): ProjectView {
  return {
    hostId: 'local',
    projectId,
    name: projectId,
    kind: 'git',
    hidden: false,
    status: 'none',
    workspaceCount: 1,
    workspaceIds: ['w'],
    terminalIds: [],
    canOpen: true,
    ...extra
  }
}
const byKey = (views: ProjectView[]) => new Map(views.map((v) => [keyString(v), v]))

test('diffProjects: changed and new views are upserts, missing ones are removed', () => {
  const previous = byKey([view('a'), view('b'), view('c')])
  const diff = diffProjects(previous, [view('a'), view('b', { status: 'working' }), view('d')])
  assert.deepEqual(diff.upserts.map((v) => v.projectId), ['b', 'd'])
  assert.deepEqual(diff.removed, [{ hostId: 'local', projectId: 'c' }])
})

test('N7: projectsPost is null when nothing changed', () => {
  const previous = byKey([view('a')])
  const diff = diffProjects(previous, [view('a')])
  assert.equal(projectsPost('e', 1, diff, false, false), null)
  const post = projectsPost('e', 2, diff, true, true)
  assert.deepEqual(post, { epoch: 'e', rev: 2, upserts: [], removed: [], truncated: true })
})

test('a diff larger than POST_MAX_BYTES becomes full: true', () => {
  const big = Array.from({ length: 400 }, (_, i) => view(`p${i}`, { name: 'x'.repeat(600) }))
  const diff = diffProjects(new Map(), big)
  assert.ok(jsonBytes(diff) > POST_MAX_BYTES)
  assert.deepEqual(projectsPost('e', 3, diff, false, false), { epoch: 'e', rev: 3, full: true })
})

test('jsonBytes counts UTF-8 bytes', () => {
  assert.equal(jsonBytes('a'), 3)
  assert.equal(jsonBytes('é'), 4)
  assert.equal(jsonBytes(undefined), 0)
})
