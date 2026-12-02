import { assert, test } from 'orca/testing'
import { WATCH_KEYS_MAX } from '../constants'
import type { ProjectView } from '../protocol'
import { keyString, type ProjectStatus } from './canvas-model'
import { bubbleVisible, hostLabels, messageKeysFor, resolveOpenProject, type FocusFacts } from './focus'

function view(projectId: string, extra: Partial<ProjectView> = {}): ProjectView {
  return {
    hostId: 'local',
    projectId,
    name: projectId,
    kind: 'git',
    hidden: false,
    status: 'none',
    workspaceCount: 1,
    workspaceIds: [],
    terminalIds: [],
    canOpen: true,
    ...extra
  }
}
const ks = (projectId: string) => keyString({ hostId: 'local', projectId })

function facts(views: ProjectView[], extra: Partial<FocusFacts> = {}): FocusFacts {
  return {
    mode: 'active',
    view: 'canvas',
    projects: new Map(views.map((v) => [keyString(v), v])),
    visible: new Set(views.map((v) => keyString(v))),
    collapsedMembers: new Set(),
    hoverKey: null,
    openKey: null,
    selection: new Set(),
    ...extra
  }
}

test('host labels only for names shared across hosts', () => {
  const labels = hostLabels([
    view('a', { name: 'api' }),
    view('b', { name: 'api', hostId: 'ssh:box' }),
    view('c', { name: 'web', hostId: 'ssh:box' }),
    view('d', { name: 'web', hostId: 'ssh:box', projectId: 'd2' })
  ])
  assert.deepEqual([...labels], [[keyString({ hostId: 'ssh:box', projectId: 'b' }), 'ssh:box']])
})

test('resolveOpenProject: workspace id, then a unique terminal match, else null', () => {
  const projects = [
    view('a', { workspaceIds: ['w1', 'w2'], terminalIds: ['t1'] }),
    view('b', { workspaceIds: ['w3'], terminalIds: ['t2', 't3'] }),
    view('c', { workspaceIds: ['w4'], terminalIds: ['t3'] })
  ]
  assert.equal(resolveOpenProject(null, projects), null)
  assert.equal(resolveOpenProject({ workspaceId: 'w3', terminals: [{ id: 't1' }] }, projects), ks('b'))
  assert.equal(resolveOpenProject({ branch: 'main', displayName: 'x', terminals: [{ id: 't1' }] }, projects), ks('a'))
  assert.equal(resolveOpenProject({ workspaceId: 'nope', terminals: [{ id: 't2' }] }, projects), ks('b'))
  // t3 is in two projects: no marker rather than a guess.
  assert.equal(resolveOpenProject({ terminals: [{ id: 't3' }] }, projects), null)
  assert.equal(resolveOpenProject({ terminals: [{ id: 'zz' }, 'junk', { id: 5 }] }, projects), null)
})

test('bubbleVisible per mode', () => {
  const views = [view('idle'), view('busy', { status: 'working' }), view('ask', { status: 'attention' }), view('folded', { status: 'working' })]
  const base = facts(views, { collapsedMembers: new Set([ks('folded')]), hoverKey: ks('idle') })
  assert.equal(bubbleVisible(ks('idle'), { ...base, hoverKey: null }), false)
  assert.equal(bubbleVisible(ks('idle'), base), true)
  assert.equal(bubbleVisible(ks('busy'), base), true)
  assert.equal(bubbleVisible(ks('folded'), base), false)
  assert.equal(bubbleVisible(ks('idle'), { ...base, hoverKey: null, mode: 'all' }), true)
  assert.equal(bubbleVisible(ks('folded'), { ...base, mode: 'all' }), false)
  for (const key of [ks('idle'), ks('busy'), ks('ask')]) assert.equal(bubbleVisible(key, { ...base, mode: 'off' }), false)
  assert.equal(bubbleVisible(ks('idle'), { ...base, hoverKey: null, selection: new Set([ks('idle')]) }), true)
  assert.equal(bubbleVisible(ks('idle'), { ...base, hoverKey: null, openKey: ks('idle') }), true)
})

test('messageKeysFor: off is empty, priority order, WATCH_KEYS_MAX', () => {
  const statuses: [string, ProjectStatus][] = [['rest', 'none'], ['sel', 'none'], ['open', 'none'], ['hov', 'none'], ['busy', 'working'], ['ask', 'attention']]
  const views = statuses.map(([id, status]) => view(id, { status }))
  const base = facts(views, { mode: 'all', hoverKey: ks('hov'), openKey: ks('open'), selection: new Set([ks('sel')]) })
  assert.deepEqual(messageKeysFor({ ...base, mode: 'off' }), [])
  assert.deepEqual(messageKeysFor(base).map((k) => k.projectId), ['ask', 'busy', 'hov', 'open', 'sel', 'rest'])
  // Active drops 'rest'; list view ignores hover.
  assert.deepEqual(messageKeysFor({ ...base, mode: 'active' }).map((k) => k.projectId), ['ask', 'busy', 'hov', 'open', 'sel'])
  assert.deepEqual(messageKeysFor({ ...base, mode: 'active', view: 'list' }).map((k) => k.projectId), ['ask', 'busy', 'open', 'sel'])
  // Only {hostId, projectId} goes over the wire.
  assert.deepEqual(Object.keys(messageKeysFor(base)[0]).sort(), ['hostId', 'projectId'])

  const many = Array.from({ length: WATCH_KEYS_MAX + 20 }, (_, i) => view(`p${String(i).padStart(4, '0')}`))
  const cut = messageKeysFor(facts(many, { mode: 'all' }))
  assert.equal(cut.length, WATCH_KEYS_MAX)
})
