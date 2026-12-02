import { assert, test } from 'orca/testing'
import { keyString } from '../shared/canvas-model'
import { foldProjects, neededWorkspaces, representativeAgent, type AgentsEntry, type FoldInput } from './fold'
import type { AgentRow, ProjectRow, WorkspaceRow } from './host-types'

function project(id: string, extra: Partial<ProjectRow> = {}): ProjectRow {
  return { id, name: id, kind: 'git', hostId: 'local', hidden: false, ...extra }
}
function ws(id: string, projectId: string | null, extra: Partial<WorkspaceRow> = {}): WorkspaceRow {
  return {
    id,
    projectKey: projectId === null ? null : keyString({ hostId: 'local', projectId }),
    name: id,
    state: 'inactive',
    lastActivityAt: null,
    ...extra
  }
}
function agent(state: AgentRow['state'], extra: Partial<AgentRow> = {}): AgentRow {
  return { terminalId: null, agent: 'claude', title: null, taskTitle: null, state, stateStartedAt: 0, ...extra }
}
function input(extra: Partial<FoldInput>): FoldInput {
  return { projects: [], workspaces: [], statusKnown: true, agents: new Map(), openEnabled: true, ...extra }
}
const ok = (...agents: AgentRow[]): AgentsEntry => ({ ok: true, agents, at: 0 })
const k = (projectId: string) => keyString({ hostId: 'local', projectId })

test('one view per project, folder and remote hosts included', () => {
  const folded = foldProjects(
    input({
      projects: [project('a'), project('f', { kind: 'folder' }), project('r', { hostId: 'ssh:box', hidden: true })],
      workspaces: [ws('w1', 'a'), ws('w2', 'a'), ws('orphan', null)]
    })
  )
  assert.deepEqual(
    folded.views.map((v) => [v.hostId, v.projectId, v.kind, v.hidden, v.workspaceCount]),
    [
      ['local', 'a', 'git', false, 2],
      ['local', 'f', 'folder', false, 0],
      ['ssh:box', 'r', 'git', true, 0]
    ]
  )
  assert.deepEqual(folded.views[0].workspaceIds, ['w1', 'w2'])
  assert.equal(folded.views[1].canOpen, false)
  assert.equal(folded.views[0].canOpen, true)
  assert.equal('path' in folded.views[0], false)
})

test('I3: the open target is independent of workspace order', () => {
  const list = [
    ws('w1', 'a', { lastActivityAt: 5, state: 'done' }),
    ws('w2', 'a', { lastActivityAt: 5, state: 'working' }),
    ws('w3', 'a', { lastActivityAt: null, state: 'working' }),
    ws('w4', 'a', { lastActivityAt: 5, state: 'working', name: 'a-first' })
  ]
  const expected = foldProjects(input({ projects: [project('a')], workspaces: list })).openTargets.get(k('a'))
  for (let shift = 1; shift < list.length; shift++) {
    const rotated = [...list.slice(shift), ...list.slice(0, shift)]
    const reversed = [...rotated].reverse()
    for (const order of [rotated, reversed]) {
      const folded = foldProjects(input({ projects: [project('a')], workspaces: order }))
      assert.equal(folded.openTargets.get(k('a')), expected)
      assert.deepEqual(folded.views[0].workspaceIds, ['w1', 'w2', 'w3', 'w4'])
    }
  }
  assert.equal(expected, 'w4')
})

test('the open target prefers permission, then recency', () => {
  const recent = ws('recent', 'a', { lastActivityAt: 100 })
  const asking = ws('asking', 'a', { lastActivityAt: 1, state: 'permission' })
  const waiting = ws('waiting', 'b', { lastActivityAt: 1 })
  const newer = ws('newer', 'b', { lastActivityAt: 100 })
  const folded = foldProjects(
    input({
      projects: [project('a'), project('b')],
      workspaces: [recent, asking, waiting, newer],
      agents: new Map([['waiting', ok(agent('waiting'))]])
    })
  )
  assert.equal(folded.openTargets.get(k('a')), 'asking')
  assert.equal(folded.openTargets.get(k('b')), 'waiting')
  const plain = foldProjects(input({ projects: [project('a')], workspaces: [ws('old', 'a', { lastActivityAt: 1 }), recent] }))
  assert.equal(plain.openTargets.get(k('a')), 'recent')
})

test('permission or a waiting agent gives attention', () => {
  const folded = foldProjects(
    input({
      projects: [project('a'), project('b'), project('c'), project('d')],
      workspaces: [ws('wa', 'a', { state: 'permission' }), ws('wb', 'b'), ws('wc', 'c', { state: 'working' }), ws('wd', 'd')],
      agents: new Map([
        ['wb', ok(agent('waiting'))],
        ['wd', ok(agent('blocked'))]
      ])
    })
  )
  assert.deepEqual(folded.views.map((v) => v.status), ['attention', 'attention', 'working', 'attention'])
  // G9: positive attention evidence wins over unknown
  const unknownStatus = foldProjects(
    input({ statusKnown: false, projects: [project('b')], workspaces: [ws('wb', 'b')], agents: new Map([['wb', ok(agent('blocked'))]]) })
  )
  assert.equal(unknownStatus.views[0].status, 'attention')
})

test('inactive and done give none', () => {
  const folded = foldProjects(
    input({
      projects: [project('a'), project('b'), project('empty')],
      workspaces: [ws('w1', 'a', { state: 'inactive' }), ws('w2', 'b', { state: 'done' })],
      agents: new Map([['w2', ok(agent('done'))]])
    })
  )
  assert.deepEqual(folded.views.map((v) => v.status), ['none', 'none', 'none'])
})

test('a failed agents.list gives unknown, not none', () => {
  const folded = foldProjects(
    input({
      projects: [project('a'), project('b')],
      workspaces: [ws('w1', 'a', { state: 'active' }), ws('w2', 'b', { state: 'inactive' })],
      agents: new Map([['w1', { ok: false, at: 0 }]])
    })
  )
  assert.deepEqual(folded.views.map((v) => v.status), ['unknown', 'none'])
  const truncated = foldProjects(input({ statusKnown: false, projects: [project('a')], workspaces: [ws('w1', 'a')] }))
  assert.equal(truncated.views[0].status, 'unknown')
})

test('representativeAgent: blocked before working, then newest', () => {
  const working = { workspaceId: 'w', agent: agent('working', { stateStartedAt: 900, terminalId: 't1' }) }
  const blockedOld = { workspaceId: 'w', agent: agent('blocked', { stateStartedAt: 100, terminalId: 't2' }) }
  const waitingNew = { workspaceId: 'w', agent: agent('waiting', { stateStartedAt: 200, terminalId: 't3' }) }
  const done = { workspaceId: 'w', agent: agent('done', { stateStartedAt: 999, terminalId: 't0' }) }
  assert.equal(representativeAgent([working, blockedOld, done, waitingNew]), waitingNew)
  assert.equal(representativeAgent([done, working]), working)
  const nullTerminal = { workspaceId: 'w', agent: agent('working', { stateStartedAt: 900 }) }
  assert.equal(representativeAgent([nullTerminal, working]), working)
  assert.equal(representativeAgent([nullTerminal]), nullTerminal)
  assert.equal(representativeAgent([]), null)
})

test('terminalIds are the sorted terminals of ok agents entries', () => {
  const folded = foldProjects(
    input({
      projects: [project('a')],
      workspaces: [ws('w1', 'a'), ws('w2', 'a')],
      agents: new Map([
        ['w1', ok(agent('done', { terminalId: 'tz' }), agent('working'))],
        ['w2', ok(agent('working', { terminalId: 'ta' }))]
      ])
    })
  )
  assert.deepEqual(folded.views[0].terminalIds, ['ta', 'tz'])
  assert.equal(folded.repAgents.get(k('a'))?.agent.terminalId, 'ta')
})

test('neededWorkspaces: working, permission, hinted and watched only', () => {
  const list = [
    ws('busy', 'a', { state: 'working' }),
    ws('asks', 'b', { state: 'permission' }),
    ws('quiet', 'c', { state: 'inactive' }),
    ws('hinted', 'd', { state: 'active' }),
    ws('watched', 'e', { state: 'active' }),
    ws('done-hint', 'f', { state: 'active' }),
    ws('nobody', null, { state: 'working' })
  ]
  const targets = new Map([
    [k('e'), 'watched'],
    [k('c'), 'quiet']
  ])
  const needed = neededWorkspaces(list, targets, new Set([k('e')]), new Map([['hinted', 'waiting'], ['done-hint', 'done']]))
  assert.deepEqual(needed, ['asks', 'busy', 'hinted', 'watched'])
})
