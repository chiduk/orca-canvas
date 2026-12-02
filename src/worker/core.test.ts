import { assert, test } from 'orca/testing'
import {
  AGENTS_LIST_BUDGET,
  BUDGET_WINDOW_MS,
  EVENT_DEBOUNCE_MS,
  HOST_CALL_TIMEOUT_MS,
  MESSAGE_POST_DEBOUNCE_MS,
  SNAPSHOT_POLL_MS,
  STATUS_MAX_LAG_MS,
  TERMINAL_READ_MIN_INTERVAL_MS,
  POST_BUDGET,
  WATCH_KEYS_MAX,
  WATCH_LEASE_MS,
  WATCH_RENEW_MS
} from '../constants'
import type { MessagesChanged, WatchInput } from '../protocol'
import { CLAUDE_WORKING } from '../shared/fixtures/claude-code'
import { EXPECTED } from '../shared/fixtures/expected'
import { createCanvasWorker, sanitizeWatch } from './core'
import { errorCode } from './errors'
import { ALL_GRANTS, FakeHost, type FakeHostOptions } from './testing/fake'

type WsSpec = { id: string; project: string; state?: string; lastActivityAt?: number }

function world(projectIds: string[], workspaces: WsSpec[], options: FakeHostOptions = {}) {
  const fake = new FakeHost(options)
  fake.respond('project.list', {
    projects: projectIds.map((id) => ({ id, name: `name-${id}`, kind: 'git', hostId: null, path: `/secret/${id}` })),
    truncated: false
  })
  fake.respond('workspace.list', {
    workspaces: workspaces.map((w) => ({
      id: w.id,
      name: w.id,
      projectId: w.project,
      hostId: null,
      path: `/secret/${w.id}`,
      status: { state: w.state ?? 'inactive', unread: false, lastActivityAt: w.lastActivityAt ?? null }
    })),
    truncated: false,
    statusTruncated: false
  })
  const worker = createCanvasWorker(fake.deps)
  return { fake, worker }
}

const key = (projectId: string) => ({ hostId: 'local', projectId })
const watchInput = (keys: string[], hover: string | null = null): WatchInput => ({
  messageKeys: keys.map(key),
  hoverKey: hover === null ? null : key(hover)
})
const READ_METHODS = new Set(['project.list', 'workspace.list', 'agents.list', 'terminal.read'])

function agentsBy(map: Record<string, unknown[]>) {
  return (params: unknown) => ({ agents: map[(params as { workspaceId: string }).workspaceId] ?? [] })
}

test('I1: a whole session calls only read methods; workspace.open and commands.run only inside their requests', async () => {
  const { fake, worker } = world(['a', 'b'], [
    { id: 'wa', project: 'a', state: 'working' },
    { id: 'wb', project: 'b' }
  ])
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: 't1', agent: 'claude', title: 'x', state: 'working', stateStartedAt: 1 }] }))
  fake.respond('terminal.read', { lines: CLAUDE_WORKING, truncated: false })
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a', 'b'], 'b'))
  worker.onEvent('agent.status.changed', { workspaceId: 'wb', terminalId: 't1', state: 'waiting' })
  worker.onEvent('workspace.created', { workspaceId: 'wc' })
  await fake.clock.advance(SNAPSHOT_POLL_MS * 3)
  const beforeOpen = fake.calls.length
  assert.ok(fake.calls.every((c) => READ_METHODS.has(c.method)), 'only reads before any user action')

  const opened = await worker.open(key('a'))
  assert.deepEqual(opened, { opened: true, workspaceId: 'wa' })
  const openCalls = fake.calls.slice(beforeOpen)
  assert.deepEqual(openCalls.map((c) => c.method), ['workspace.open'])

  const beforeToggle = fake.calls.length
  assert.deepEqual(await worker.toggleLeftSidebar(), { ran: true })
  assert.deepEqual(fake.calls.slice(beforeToggle).map((c) => c.method), ['commands.run'])
  assert.deepEqual(fake.calls[beforeToggle].params, { action: 'sidebar.left.toggle' })

  const afterToggle = fake.calls.length
  await fake.clock.advance(SNAPSHOT_POLL_MS * 3)
  assert.ok(fake.calls.slice(afterToggle).every((c) => READ_METHODS.has(c.method)))
  assert.equal(fake.countOf('workspace.open'), 1)
  assert.equal(fake.countOf('commands.run'), 1)
  worker.dispose()
})

test('I10: no host read without a lease, even when events arrive', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', state: 'waiting' })
  worker.onEvent('workspace.created', { workspaceId: 'wb' })
  await fake.clock.advance(SNAPSHOT_POLL_MS * 6)
  assert.equal(fake.calls.length, 0)

  // a snapshot alone reads once but starts nothing periodic
  await worker.snapshot('p')
  const afterSnapshot = fake.calls.length
  assert.ok(afterSnapshot > 0)
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', state: 'waiting' })
  await fake.clock.advance(SNAPSHOT_POLL_MS * 6)
  assert.equal(fake.calls.length, afterSnapshot)

  // a lease, then let it expire
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(WATCH_LEASE_MS)
  const atExpiry = fake.calls.length
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', state: 'waiting' })
  worker.onEvent('workspace.removed', { workspaceId: 'wa' })
  await fake.clock.advance(SNAPSHOT_POLL_MS * 6)
  assert.equal(fake.calls.length, atExpiry)
  assert.equal(fake.clock.pending(), 0, 'no timer survives the lease')
  worker.dispose()
})

test('canvas.open calls workspace.open once with the target', async () => {
  const { fake, worker } = world(['a'], [
    { id: 'old', project: 'a', lastActivityAt: 1 },
    { id: 'new', project: 'a', lastActivityAt: 9 }
  ])
  // no snapshot yet: one full refresh finds the target
  const result = await worker.open(key('a'))
  assert.deepEqual(result, { opened: true, workspaceId: 'new' })
  assert.equal(fake.countOf('project.list'), 1)
  assert.equal(fake.countOf('workspace.open'), 1)
  assert.deepEqual(fake.calls.find((c) => c.method === 'workspace.open')?.params, { workspaceId: 'new' })
  worker.dispose()
})

test('no workspace → no_workspace and no host call', async () => {
  const { fake, worker } = world(['a', 'empty'], [{ id: 'wa', project: 'a' }])
  await worker.snapshot('p')
  const before = fake.calls.length
  assert.deepEqual(await worker.open(key('empty')), { opened: false, reason: 'no_workspace' })
  assert.deepEqual(await worker.open(key('missing')), { opened: false, reason: 'no_workspace' })
  assert.deepEqual(await worker.open({ bogus: true }), { opened: false, reason: 'no_workspace' })
  assert.equal(fake.calls.length, before)
  worker.dispose()
})

test('canvas.open is not retried', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a' }])
  await worker.snapshot('p')
  fake.fail('workspace.open', 'unavailable')
  let code: string | null = null
  const pending = worker.open(key('a')).catch((e) => (code = errorCode(e)))
  await fake.clock.advance(60_000)
  await pending
  assert.equal(code, 'unavailable')
  assert.equal(fake.countOf('workspace.open'), 1)

  fake.fail('workspace.open', 'not_permitted')
  assert.deepEqual(await worker.open(key('a')), { opened: false, reason: 'needs_desktop' })
  const snap = await worker.snapshot('p')
  assert.equal(snap.features.open, false)
  assert.equal(snap.projects[0].canOpen, false)
  worker.dispose()
})

test('a missing workspace:write grant answers not_granted without a call', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a' }], {
    granted: ALL_GRANTS.filter((g) => g !== 'workspace:write')
  })
  await worker.snapshot('p')
  assert.deepEqual(await worker.open(key('a')), { opened: false, reason: 'not_granted' })
  assert.deepEqual(await worker.toggleLeftSidebar(), { ran: false })
  assert.equal(fake.countOf('workspace.open') + fake.countOf('commands.run'), 0)
  worker.dispose()
})

test('toggleLeftSidebar runs commands.run; not_permitted answers ran:false and turns the feature off', async () => {
  const { fake, worker } = world([], [])
  assert.deepEqual(await worker.toggleLeftSidebar(), { ran: true })
  fake.fail('commands.run', 'not_permitted')
  assert.deepEqual(await worker.toggleLeftSidebar(), { ran: false })
  assert.deepEqual(await worker.toggleLeftSidebar(), { ran: false })
  assert.equal(fake.countOf('commands.run'), 2)
  assert.equal((await worker.snapshot('p')).features.leftSidebarToggle, false)
  assert.ok(fake.logs.includes('feature.off name=leftSidebar code=not_permitted'))
  worker.dispose()
})

test('events are debounced into one status refresh', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a' }])
  await worker.snapshot('p')
  await worker.watch('p', watchInput([]))
  await fake.clock.advance(1)
  const t0 = fake.clock.now()
  for (let i = 0; i < 5; i++) {
    worker.onEvent('agent.status.changed', { workspaceId: 'wa', state: 'working' })
    await fake.clock.advance(50)
  }
  await fake.clock.advance(EVENT_DEBOUNCE_MS)
  assert.equal(fake.countOf('workspace.list', t0), 1)
  assert.equal(fake.countOf('project.list', t0), 0)

  // a steady stream still refreshes within STATUS_MAX_LAG_MS / 2 of its first event
  const t1 = fake.clock.now()
  for (let i = 0; i < 8; i++) {
    worker.onEvent('agent.status.changed', { workspaceId: 'wa', state: 'working' })
    await fake.clock.advance(EVENT_DEBOUNCE_MS - 100)
  }
  const first = fake.calls.find((c) => c.method === 'workspace.list' && c.at >= t1)
  assert.ok(first !== undefined && first.at - t1 <= STATUS_MAX_LAG_MS / 2)
  worker.dispose()
})

test('N2: an idle minute costs at most one list pair per SNAPSHOT_POLL_MS', async () => {
  const { fake, worker } = world(['a', 'b'], [{ id: 'wa', project: 'a' }])
  await worker.snapshot('p')
  await worker.watch('p', watchInput([]))
  await fake.clock.advance(1)
  const t0 = fake.clock.now()
  for (let elapsed = 0; elapsed < 60_000; elapsed += WATCH_RENEW_MS) {
    await fake.clock.advance(WATCH_RENEW_MS)
    await worker.watch('p', watchInput([]))
  }
  const max = 60_000 / SNAPSHOT_POLL_MS
  assert.ok(fake.countOf('project.list', t0) <= max, `${fake.countOf('project.list', t0)}`)
  assert.ok(fake.countOf('workspace.list', t0) <= max)
  assert.ok(fake.countOf('project.list', t0) >= max - 1, 'polling continues while leased')
  worker.dispose()
})

test('N7: no change, no post', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a' }])
  const first = await worker.snapshot('p')
  await worker.watch('p', watchInput([]))
  const posts = fake.posts.length
  for (let i = 0; i < 3; i++) {
    await fake.clock.advance(WATCH_RENEW_MS)
    await worker.watch('p', watchInput([]))
  }
  assert.ok(fake.countOf('project.list') >= 6, 'polls ran')
  assert.equal(fake.posts.length, posts)
  const again = await worker.snapshot('p')
  assert.equal(again.rev, first.rev)

  // a change posts exactly one diff with rev + 1
  fake.respond('workspace.list', {
    workspaces: [{ id: 'wa', projectId: 'a', hostId: null, name: 'wa', status: { state: 'working', unread: false, lastActivityAt: 1 } }],
    truncated: false,
    statusTruncated: false
  })
  await fake.clock.advance(SNAPSHOT_POLL_MS)
  const diffs = fake.postsOf('canvas.projects.changed').slice(-1)
  assert.equal(diffs.length, 1)
  const diff = diffs[0]
  assert.ok(!('full' in diff))
  if (!('full' in diff)) {
    assert.equal(diff.rev, first.rev + 1)
    assert.equal(diff.upserts[0].status, 'working')
    assert.equal(diff.epoch, first.epoch)
  }
  worker.dispose()
})

test('snapshot: no path leaves the worker; epoch is 8 hex chars; features follow the host', async () => {
  const { worker } = world(['a'], [{ id: 'wa', project: 'a' }])
  const snap = await worker.snapshot('p')
  assert.equal(JSON.stringify(snap).includes('/secret/'), false)
  assert.ok(/^[0-9a-f]{8}$/.test(snap.epoch))
  assert.deepEqual(snap.features, { projects: true, open: true, agents: true, terminal: true, leftSidebarToggle: true, talkSource: 'none' })
  assert.deepEqual(snap.projects.map((p) => [p.hostId, p.projectId, p.name]), [['local', 'a', 'name-a']])
  worker.dispose()
})

test('snapshot without project.list: no host read, empty and not truncated', async () => {
  const { fake, worker } = world(['a'], [], { methods: ['workspace.list'] })
  const snap = await worker.snapshot('p')
  assert.equal(fake.calls.length, 0)
  assert.deepEqual(snap.projects, [])
  assert.equal(snap.truncated, false)
  assert.equal(snap.features.projects, false)
  worker.dispose()
})

test('snapshot rejects with the host code; rate_limited after a snapshot returns the cached one', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a' }])
  fake.fail('project.list', 'unavailable')
  let code: string | null = null
  const first = worker.snapshot('p').catch((e) => (code = errorCode(e)))
  await fake.clock.advance(60_000)
  await first
  assert.equal(code, 'unavailable')
  fake.respond('project.list', { projects: [{ id: 'a', name: 'a', kind: 'git', hostId: null }], truncated: false })
  const ok = await worker.snapshot('p')
  fake.fail('project.list', 'rate_limited', 5000)
  const cached = await worker.snapshot('p')
  assert.deepEqual(cached.projects, ok.projects)
  worker.dispose()
})

test('N3: agents.list only for working, permission, hinted and watched workspaces, within the budget', async () => {
  const projectIds = Array.from({ length: 100 }, (_, i) => `p${i}`)
  const specs: WsSpec[] = []
  for (const [i, p] of projectIds.entries()) {
    for (let j = 0; j < 3; j++) {
      const id = `${p}-w${j}`
      const state = j === 0 && i < 10 ? 'working' : j === 0 && i < 15 ? 'permission' : 'inactive'
      specs.push({ id, project: p, state, lastActivityAt: j === 1 ? 100 : 1 })
    }
  }
  const { fake, worker } = world(projectIds, specs)
  const snapshot = worker.snapshot('p')
  await fake.clock.advance(3000)
  await snapshot
  await worker.watch('p', watchInput(['p50', 'p51', 'p52']))
  worker.onEvent('agent.status.changed', { workspaceListId: 'p60-w2', workspaceId: 'other-id', state: 'waiting' })
  worker.onEvent('agent.status.changed', { workspaceId: 'p61-w2', state: 'blocked' })
  await fake.clock.advance(SNAPSHOT_POLL_MS * 4)

  const expected = new Set<string>()
  for (let i = 0; i < 15; i++) expected.add(`p${i}-w0`)
  for (const i of [50, 51, 52]) expected.add(`p${i}-w1`) // watched → open target (most recent)
  expected.add('p60-w2')
  expected.add('p61-w2')
  const asked = new Set(fake.calls.filter((c) => c.method === 'agents.list').map((c) => (c.params as { workspaceId: string }).workspaceId))
  assert.deepEqual([...asked].sort(), [...expected].sort())

  const times = fake.calls.filter((c) => c.method === 'agents.list').map((c) => c.at)
  for (const start of times) {
    const inWindow = times.filter((t) => t >= start && t < start + BUDGET_WINDOW_MS).length
    assert.ok(inWindow <= AGENTS_LIST_BUDGET, `${inWindow} agents.list calls in one window`)
  }
  worker.dispose()
})

function messagePosts(fake: FakeHost): MessagesChanged['changes'] {
  return fake.postsOf('canvas.message.changed').flatMap((p) => p.changes)
}

test('a watched working session posts its parsed message', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: 't1', agent: 'claude', title: 'Title', state: 'working', stateStartedAt: 77 }] }))
  fake.respond('terminal.read', (params: unknown) => {
    assert.deepEqual(params, { terminalId: 't1', maxLines: 80 })
    return { lines: CLAUDE_WORKING, truncated: false }
  })
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  const changes = messagePosts(fake)
  assert.equal(changes.length, 1)
  assert.deepEqual(changes[0].key, key('a'))
  assert.equal(changes[0].message?.text, EXPECTED.claudeWorking)
  assert.equal(changes[0].message?.source, 'terminal')
  assert.equal(changes[0].message?.observedAt, 77)
  assert.equal(fake.logs.some((l) => l.includes('Tax') || l.includes('/secret/') || l.includes('name-a')), false)
  // the next snapshot carries it
  const snap = await worker.snapshot('p')
  assert.equal(snap.messages[0]?.message.text, EXPECTED.claudeWorking)
  worker.dispose()
})

test('N4: an idle session is read once', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'active' }])
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: 't1', agent: 'claude', title: 'x', state: 'done', stateStartedAt: 5 }] }))
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  for (let i = 0; i < 6; i++) {
    await fake.clock.advance(WATCH_RENEW_MS)
    await worker.watch('p', watchInput(['a']))
  }
  assert.equal(fake.countOf('terminal.read'), 1)
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', terminalId: 't1', state: 'done' })
  await fake.clock.advance(EVENT_DEBOUNCE_MS + 100)
  assert.equal(fake.countOf('terminal.read'), 2)
  worker.dispose()
})

test('a working session is re-read no faster than TERMINAL_READ_MIN_INTERVAL_MS', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: 't1', agent: 'claude', title: 'x', state: 'working', stateStartedAt: 5 }] }))
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  const t0 = fake.clock.now()
  await fake.clock.advance(WATCH_RENEW_MS)
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(WATCH_RENEW_MS)
  const reads = fake.calls.filter((c) => c.method === 'terminal.read').map((c) => c.at)
  assert.ok(reads.length >= 2)
  for (let i = 1; i < reads.length; i++) assert.ok(reads[i] - reads[i - 1] >= TERMINAL_READ_MIN_INTERVAL_MS)
  assert.ok(reads[0] <= t0)
  worker.dispose()
})

test('N5: bubbleMode off reads no terminal', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }], { settings: { bubbleMode: 'off' } })
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: 't1', agent: 'claude', title: 'x', state: 'working', stateStartedAt: 5 }] }))
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', terminalId: 't1', state: 'working' })
  await fake.clock.advance(SNAPSHOT_POLL_MS * 3)
  assert.equal(fake.countOf('terminal.read'), 0)
  worker.dispose()
})

test('N6: a duplicate terminal read is merged', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: 't1', agent: 'claude', title: 'x', state: 'blocked', stateStartedAt: 5 }] }))
  let release: (value: unknown) => void = () => {}
  fake.respond('terminal.read', () => new Promise((resolve) => (release = resolve)))
  await worker.snapshot('p')
  await worker.watch('p1', watchInput(['a']))
  await worker.watch('p2', watchInput(['a'], 'a'))
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', terminalId: 't1', state: 'blocked' })
  await fake.clock.advance(EVENT_DEBOUNCE_MS + 100)
  assert.equal(fake.countOf('terminal.read'), 1)
  release({ lines: ['Can I run the tests?', '1. Yes', '2. No'], truncated: false })
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  const last = messagePosts(fake).at(-1)
  assert.equal(last?.message?.text, 'Can I run the tests?')
  assert.equal(last?.message?.attention, true)
  worker.dispose()
})

test('readTerminalOutput off reads no terminal and still posts title messages', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }], {
    settings: { readTerminalOutput: false }
  })
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: 't1', agent: 'codex', title: 'Pagination', task: { title: 'Add cursors' }, state: 'working', stateStartedAt: 5 }] }))
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(SNAPSHOT_POLL_MS * 2)
  assert.equal(fake.countOf('terminal.read'), 0)
  const changes = messagePosts(fake)
  assert.equal(changes.length, 1)
  assert.deepEqual(changes[0].message && [changes[0].message.text, changes[0].message.source, changes[0].message.agent], ['Add cursors', 'task', 'codex'])
  worker.dispose()
})

test('no terminal:read grant behaves the same', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }], {
    granted: ALL_GRANTS.filter((g) => g !== 'terminal:read')
  })
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: 't1', agent: 'codex', title: 'Pagination', state: 'working', stateStartedAt: 5 }] }))
  const snap = await worker.snapshot('p')
  assert.equal(snap.features.terminal, false)
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(SNAPSHOT_POLL_MS * 2)
  assert.equal(fake.countOf('terminal.read'), 0)
  const changes = messagePosts(fake)
  assert.equal(changes.length, 1)
  assert.equal(changes[0].message?.source, 'title')
  assert.equal(changes[0].message?.text, 'Pagination')
  worker.dispose()
})

test('turning terminal reading off replaces terminal messages by title messages', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: 't1', agent: 'claude', title: 'Title', state: 'working', stateStartedAt: 5 }] }))
  fake.respond('terminal.read', { lines: CLAUDE_WORKING, truncated: false })
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  assert.equal(messagePosts(fake).at(-1)?.message?.source, 'terminal')
  fake.settings = { readTerminalOutput: false }
  worker.onSettingsChanged()
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  assert.deepEqual(messagePosts(fake).at(-1)?.message?.text, 'Title')
  const reads = fake.countOf('terminal.read')
  await fake.clock.advance(SNAPSHOT_POLL_MS * 3)
  assert.equal(fake.countOf('terminal.read'), reads)
  worker.dispose()
})

test('a removed project posts its message removal', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }], { settings: { readTerminalOutput: false } })
  fake.respond('agents.list', agentsBy({ wa: [{ terminalId: null, agent: 'claude', title: 'Title', state: 'working', stateStartedAt: 5 }] }))
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  assert.equal(messagePosts(fake).at(-1)?.message?.text, 'Title')
  fake.respond('project.list', { projects: [], truncated: false })
  fake.respond('workspace.list', { workspaces: [], truncated: false })
  await fake.clock.advance(SNAPSHOT_POLL_MS)
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  const last = messagePosts(fake).at(-1)
  assert.deepEqual(last, { key: key('a'), message: null })
  const removed = fake.postsOf('canvas.projects.changed').at(-1)
  assert.ok(removed && 'removed' in removed && removed.removed.length === 1)
  worker.dispose()
})

test('a restarted worker has a new epoch and rebuilds from the host', async () => {
  const fake = new FakeHost({ random: () => 0.25 })
  const first = createCanvasWorker(fake.deps)
  const a = await first.snapshot('p')
  first.dispose()
  const second = createCanvasWorker({ ...fake.deps, random: () => 0.75 })
  const b = await second.snapshot('p')
  assert.notEqual(a.epoch, b.epoch)
  assert.equal(b.rev, 0)
  second.dispose()
})

test('the start line is logged once with key=value tokens only', async () => {
  const { fake, worker } = world([], [])
  await worker.snapshot('p')
  await worker.watch('p', watchInput([]))
  assert.deepEqual(fake.logs.filter((l) => l.startsWith('start ')), [
    `start api=1.10 caps=${ALL_GRANTS.join(',')} talk=none`
  ])
  worker.dispose()
})

test('watch drops malformed keys and caps them', async () => {
  const clean = sanitizeWatch({
    messageKeys: [{ hostId: 'local' }, 'x', null, { hostId: '', projectId: 'p' }, { hostId: 'local', projectId: 7 }, key('a')],
    hoverKey: 7
  })
  assert.deepEqual(clean, { messageKeys: [key('a')], hoverKey: null })
  const many = Array.from({ length: WATCH_KEYS_MAX + 25 }, (_, i) => key(`p${i}`))
  const capped = sanitizeWatch({ messageKeys: [null, ...many], hoverKey: key('p1') })
  assert.equal(capped.messageKeys.length, WATCH_KEYS_MAX)
  assert.deepEqual(capped.messageKeys[0], key('p0'))
  assert.deepEqual(capped.hoverKey, key('p1'))
  assert.deepEqual(sanitizeWatch(undefined), { messageKeys: [], hoverKey: null })

  const { fake, worker } = world([], [])
  const out = await worker.watch('p', { messageKeys: many, hoverKey: 7 })
  assert.equal(out.rev, 0)
  assert.equal(out.leaseUntil, fake.clock.now() + WATCH_LEASE_MS)
  worker.dispose()
})

// --- fix pass 1 -------------------------------------------------------------------------------

async function keepAlive(fake: FakeHost, worker: ReturnType<typeof createCanvasWorker>, keys: string[], ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += WATCH_RENEW_MS) {
    await fake.clock.advance(WATCH_RENEW_MS)
    await worker.watch('p', watchInput(keys))
  }
}
const sessionAgent = (state: string, extra: Record<string, unknown> = {}) => ({
  terminalId: 't1',
  agent: 'claude',
  title: 'Title',
  state,
  stateStartedAt: 5,
  ...extra
})

test('W1: a failed terminal.read is retried after the minimum interval (timeout, then recovery)', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'permission' }])
  fake.respond('agents.list', { agents: [sessionAgent('blocked')] })
  fake.respond('terminal.read', () => new Promise(() => {}))
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(HOST_CALL_TIMEOUT_MS)
  const failedAt = fake.clock.now()
  assert.equal(fake.countOf('terminal.read'), 1)
  fake.respond('terminal.read', { lines: ['Can I run the tests?', '1. Yes', '2. No'] })
  // a watch every second re-plans reads far more often than the poll, so the retry time is exact
  for (let elapsed = 0; elapsed < 30_000; elapsed += 1000) {
    await fake.clock.advance(1000)
    await worker.watch('p', watchInput(['a']))
  }
  const reads = fake.calls.filter((c) => c.method === 'terminal.read')
  assert.ok(reads.length >= 2)
  const gap = reads[1].at - failedAt
  assert.ok(gap >= TERMINAL_READ_MIN_INTERVAL_MS && gap <= TERMINAL_READ_MIN_INTERVAL_MS + 1000, `${gap}`)
  const snap = await worker.snapshot('p')
  assert.equal(snap.messages[0]?.message.text, 'Can I run the tests?')
  assert.equal(snap.messages[0]?.message.source, 'terminal')
  worker.dispose()
})

test('W1: a rate-limited terminal.read is retried after the pause', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'permission' }])
  fake.respond('agents.list', { agents: [sessionAgent('blocked')] })
  fake.fail('terminal.read', 'rate_limited', 30_000)
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  const t0 = fake.clock.now()
  fake.respond('terminal.read', { lines: ['Can I run the tests?', '1. Yes', '2. No'] })
  await keepAlive(fake, worker, ['a'], 80_000)
  const reads = fake.calls.filter((c) => c.method === 'terminal.read')
  assert.ok(reads.length >= 2)
  assert.ok(reads[1].at - t0 >= 30_000, 'waits for the pause, not just the interval')
  worker.dispose()
})

test('W2: agents.list slower than terminal.read; the bubble follows working → blocked', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  let agents: unknown = { agents: [sessionAgent('working')] }
  fake.respond('agents.list', () => agents)
  fake.latency('agents.list', 100)
  fake.respond('terminal.read', { lines: ['Running the tests now.'] })
  const s = worker.snapshot('p')
  await fake.clock.advance(3000)
  await s
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(1000)
  agents = { agents: [sessionAgent('blocked', { stateStartedAt: 50 })] }
  fake.respond('terminal.read', { lines: ['Allow this command?', '1. Yes', '2. No', '', 'Tip: use /help for commands'] })
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', terminalId: 't1', state: 'blocked' })
  await keepAlive(fake, worker, ['a'], 40_000)
  const s2 = worker.snapshot('p')
  await fake.clock.advance(3000)
  const snap = await s2
  assert.equal(snap.projects[0].status, 'attention')
  assert.equal(snap.messages[0]?.message.text, 'Allow this command?')
  assert.equal(snap.messages[0]?.message.attention, true)
  worker.dispose()
})

test('W2: an event without terminalId still re-reads when the session state changes', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', { agents: [sessionAgent('working')] })
  fake.respond('terminal.read', { lines: ['Running the tests now.'] })
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(1000)
  fake.respond('agents.list', { agents: [sessionAgent('blocked', { stateStartedAt: 50 })] })
  fake.respond('terminal.read', { lines: ['Can I delete the branch?', '1. Yes', '2. No'] })
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', state: 'blocked' })
  await keepAlive(fake, worker, ['a'], 20_000)
  const snap = await worker.snapshot('p')
  assert.equal(snap.messages[0]?.message.text, 'Can I delete the branch?')
  assert.equal(snap.messages[0]?.message.attention, true)
  worker.dispose()
})

test('W2: without a read, agent and attention of the stored text follow the session', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', { agents: [sessionAgent('working')] })
  fake.respond('terminal.read', { lines: ['Same text'] })
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  // the state change makes a read due, but it never answers: only the re-derivation on the next
  // planning pass can change agent and attention
  fake.respond('terminal.read', () => new Promise(() => {}))
  fake.respond('agents.list', { agents: [sessionAgent('blocked', { agent: 'codex', stateStartedAt: 50 })] })
  await fake.clock.advance(SNAPSHOT_POLL_MS)
  assert.equal(fake.countOf('terminal.read'), 2)
  await fake.clock.advance(SNAPSHOT_POLL_MS)
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  const last = messagePosts(fake).at(-1)?.message
  assert.equal(last?.text, 'Same text')
  assert.equal(last?.attention, true)
  assert.equal(last?.agent, 'codex')
  worker.dispose()
})

test('W3: an idle session is read again after a new lease', async () => {
  // a working workspace keeps its agents entry (and the terminal's read state) across the gap, so
  // only endLease() forgetting the reads makes the second lease read again (fix pass 2 N3)
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', { agents: [sessionAgent('done')] })
  fake.respond('terminal.read', { lines: ['old text'] })
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(WATCH_LEASE_MS + 1000)
  fake.respond('terminal.read', { lines: ['new text'] })
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', terminalId: 't1', state: 'done' })
  await fake.clock.advance(3_600_000)
  assert.equal(fake.countOf('terminal.read'), 1, 'nothing read while closed (I10)')
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  const snap = await worker.snapshot('p')
  assert.equal(fake.countOf('terminal.read'), 2)
  assert.equal(snap.messages[0]?.message.text, 'new text')
  worker.dispose()
})

test('W4: no timer survives dispose, even mid-snapshot or on a later watch', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', () => new Promise(() => {}))
  const snap = worker.snapshot('p').catch(() => null)
  await fake.clock.advance(10)
  worker.dispose()
  await snap
  assert.equal(fake.clock.pending(), 0)
  let code: string | null = null
  await worker.watch('p', watchInput(['a'])).catch((e) => (code = errorCode(e)))
  assert.equal(code, 'cancelled')
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', state: 'blocked' })
  assert.equal(fake.clock.pending(), 0)
})

test('W4: dispose during an unavailable backoff leaves no timer', async () => {
  const { fake, worker } = world(['a'], [])
  fake.fail('project.list', 'unavailable')
  const snap = worker.snapshot('p').catch((e) => errorCode(e))
  await fake.clock.advance(10)
  worker.dispose()
  assert.equal(await snap, 'cancelled')
  assert.equal(fake.clock.pending(), 0)
})

test('W5: a watched idle workspace is served behind 45 working ones', async () => {
  const ids = Array.from({ length: 46 }, (_, i) => `p${i}`)
  const { fake, worker } = world(ids, ids.map((p, i) => ({ id: `w${i}`, project: p, state: i < 45 ? 'working' : 'active' })))
  const s = worker.snapshot('p')
  await fake.clock.advance(3000)
  await s
  await worker.watch('p', watchInput(['p45']))
  await keepAlive(fake, worker, ['p45'], 120_000)
  const asked = fake.calls.filter((c) => c.method === 'agents.list' && (c.params as { workspaceId: string }).workspaceId === 'w45')
  assert.ok(asked.length >= 1)
  worker.dispose()
})

test('W6: agents are refreshed every poll under 50 ms host latency', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', { agents: [sessionAgent('working')] })
  fake.latency('agents.list', 50)
  const s = worker.snapshot('p')
  await fake.clock.advance(3000)
  await s
  await worker.watch('p', watchInput([]))
  const t0 = fake.clock.now()
  await keepAlive(fake, worker, [], 120_000)
  assert.ok(fake.countOf('agents.list', t0) >= 120_000 / SNAPSHOT_POLL_MS - 1, `${fake.countOf('agents.list', t0)}`)
  worker.dispose()
})

test('W8: over POST_BUDGET posts in a window collapse into one full: true and latest-per-key messages', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'active' }], { settings: { readTerminalOutput: false } })
  let n = 0
  fake.respond('workspace.list', () => ({
    workspaces: [{ id: 'wa', name: 'wa', projectId: 'a', hostId: null, status: { state: n % 2 ? 'working' : 'active', lastActivityAt: 1 } }],
    truncated: false,
    statusTruncated: false
  }))
  fake.respond('agents.list', () => ({ agents: [sessionAgent('done', { terminalId: null, title: `title ${n}` })] }))
  await worker.watch('p', watchInput(['a']))
  const t0 = fake.clock.now()
  for (n = 0; n < POST_BUDGET + 20; n++) await worker.snapshot('p')
  const inWindow = fake.posts.filter((p) => p.event === 'canvas.projects.changed').length
  assert.ok(inWindow <= POST_BUDGET, `${inWindow}`)
  const before = fake.posts.length
  await fake.clock.advance(BUDGET_WINDOW_MS + MESSAGE_POST_DEBOUNCE_MS)
  const later = fake.posts.slice(before)
  const fulls = later.filter((p) => p.event === 'canvas.projects.changed')
  assert.equal(fulls.length, 1)
  assert.ok('full' in (fulls[0].payload as object))
  const finalRev = (await worker.snapshot('p')).rev
  assert.equal((fulls[0].payload as { rev: number }).rev, finalRev)
  const messageBatches = later.filter((p) => p.event === 'canvas.message.changed').map((p) => p.payload as MessagesChanged)
  assert.equal(messageBatches.length, 1)
  assert.equal(messageBatches[0].changes.length, 1)
  // the latest title, including the one the lease's poll read during the wait
  assert.equal(messageBatches[0].changes[0].message?.text, `title ${n}`)
  assert.ok(fake.logs.some((l) => l.startsWith('budget.wait lane=post ')))
  assert.ok(fake.clock.now() - t0 >= BUDGET_WINDOW_MS)
  worker.dispose()
})

test('W8/N11: a slow terminal does not block another terminal read (concurrency 2)', async () => {
  const { fake, worker } = world(['a', 'b'], [
    { id: 'wa', project: 'a', state: 'working' },
    { id: 'wb', project: 'b', state: 'working' }
  ])
  fake.respond('agents.list', (params: unknown) => {
    const id = (params as { workspaceId: string }).workspaceId
    return { agents: [sessionAgent('working', { terminalId: id === 'wa' ? 'slow' : 'fast' })] }
  })
  fake.respond('terminal.read', (params: unknown) =>
    (params as { terminalId: string }).terminalId === 'slow' ? new Promise(() => {}) : { lines: ['fast text'] }
  )
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a', 'b']))
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  const changes = messagePosts(fake)
  assert.deepEqual(changes.map((c) => [c.key.projectId, c.message?.text]), [['b', 'fast text']])
  await fake.clock.advance(HOST_CALL_TIMEOUT_MS)
  assert.ok(fake.logs.some((l) => l.startsWith('call.fail method=terminal.read code=timeout ')))
  worker.dispose()
})

test('I2: once not_permitted turned open off, later opens still answer needs_desktop', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a' }])
  await worker.snapshot('p')
  fake.fail('workspace.open', 'not_permitted')
  assert.deepEqual(await worker.open(key('a')), { opened: false, reason: 'needs_desktop' })
  assert.deepEqual(await worker.open(key('a')), { opened: false, reason: 'needs_desktop' })
  assert.equal(fake.countOf('workspace.open'), 1)
  worker.dispose()
})

test('I6: a snapshot without a lease drops the agents jobs it could not start', async () => {
  const ids = Array.from({ length: 40 }, (_, i) => `p${i}`)
  const { fake, worker } = world(ids, ids.map((p, i) => ({ id: `w${i}`, project: p, state: 'working' })))
  fake.latency('agents.list', 3000)
  const s = worker.snapshot('p')
  await fake.clock.advance(5000)
  await s
  const afterSnapshot = fake.countOf('agents.list')
  assert.ok(afterSnapshot <= AGENTS_LIST_BUDGET)
  await fake.clock.advance(BUDGET_WINDOW_MS * 3)
  assert.equal(fake.countOf('agents.list'), afterSnapshot)
  worker.dispose()
})

test('I8: bubble mode off drops terminal text from the worker', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', { agents: [sessionAgent('working')] })
  fake.respond('terminal.read', { lines: CLAUDE_WORKING, truncated: false })
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  assert.equal(messagePosts(fake).at(-1)?.message?.source, 'terminal')
  fake.settings = { bubbleMode: 'off' }
  worker.onSettingsChanged()
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  assert.deepEqual(messagePosts(fake).at(-1), { key: key('a'), message: null })
  assert.deepEqual((await worker.snapshot('p')).messages, [])
  // back on: the session is read again
  const reads = fake.countOf('terminal.read')
  fake.settings = {}
  worker.onSettingsChanged()
  await worker.watch('p', watchInput(['a']))
  assert.equal(fake.countOf('terminal.read'), reads + 1)
  worker.dispose()
})

test('I7: hints of workspaces the host no longer lists are dropped', async () => {
  const listed = (ids: string[]) => ({
    workspaces: ids.map((id) => ({ id, name: id, projectId: 'a', hostId: null, status: { state: 'inactive', unread: false, lastActivityAt: null } })),
    truncated: false,
    statusTruncated: false
  })
  const { fake, worker } = world(['a'], [])
  fake.respond('workspace.list', listed(['wa', 'wb']))
  await worker.snapshot('p')
  await worker.watch('p', watchInput([]))
  worker.onEvent('agent.status.changed', { workspaceId: 'wb', state: 'waiting' })
  await fake.clock.advance(EVENT_DEBOUNCE_MS)
  assert.equal(fake.calls.filter((c) => c.method === 'agents.list').length, 1, 'the hint makes wb needed')
  fake.respond('workspace.list', listed(['wa']))
  await fake.clock.advance(SNAPSHOT_POLL_MS)
  fake.respond('workspace.list', listed(['wa', 'wb']))
  const before = fake.countOf('agents.list')
  await keepAlive(fake, worker, [], 40_000)
  assert.equal(fake.countOf('agents.list'), before, 'an idle returning workspace is not hinted any more')
  worker.dispose()
})

test('N1: agents are refreshed every poll when project.list latency varies (80 / 20 ms)', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', { agents: [sessionAgent('working')] })
  let slow = true
  const projects = { projects: [{ id: 'a', name: 'a', kind: 'git', hostId: null }], truncated: false }
  fake.respond('project.list', () => {
    const ms = slow ? 80 : 20
    slow = !slow
    return new Promise((resolve) => fake.clock.setTimeout(() => resolve(projects), ms))
  })
  const s = worker.snapshot('p')
  await fake.clock.advance(3000)
  await s
  await worker.watch('p', watchInput([]))
  const t0 = fake.clock.now()
  await keepAlive(fake, worker, [], 120_000)
  const polls = fake.countOf('project.list', t0)
  assert.ok(polls >= 11)
  assert.ok(fake.countOf('agents.list', t0) >= polls - 1, `${fake.countOf('agents.list', t0)} agents.list for ${polls} polls`)
  worker.dispose()
})

test('N2: a state change during a read is read again at once, not at the next poll', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  let agents: unknown = { agents: [sessionAgent('working')] }
  fake.respond('agents.list', () => agents)
  fake.latency('agents.list', 50)
  fake.latency('terminal.read', 200)
  fake.respond('terminal.read', { lines: ['Running the tests now.'] })
  const s = worker.snapshot('p')
  await fake.clock.advance(3000)
  await s
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(1000)
  agents = { agents: [sessionAgent('blocked', { stateStartedAt: 50 })] }
  fake.respond('terminal.read', { lines: ['Allow this command?', '1. Yes', '2. No', '', 'Tip: use /help for commands'] })
  worker.onEvent('agent.status.changed', { workspaceId: 'wa', terminalId: 't1', state: 'blocked' })
  // debounce, then one read parsed for 'working' (200 ms) and one for 'blocked' (200 ms)
  await fake.clock.advance(EVENT_DEBOUNCE_MS + 600)
  const last = messagePosts(fake).at(-1)?.message
  assert.equal(last?.text, 'Allow this command?')
  assert.equal(last?.attention, true)
  worker.dispose()
})

test('N4: a re-derive without a read keeps the state, so the new state\'s first text gets stateStartedAt', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', { agents: [sessionAgent('working', { stateStartedAt: 5 })] })
  fake.latency('terminal.read', 200)
  fake.respond('terminal.read', { lines: ['Running the tests now.'] })
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(300)
  assert.equal(messagePosts(fake).at(-1)?.message?.observedAt, 5)
  const blockedSince = fake.clock.now() + 1000
  fake.respond('agents.list', { agents: [sessionAgent('blocked', { stateStartedAt: blockedSince })] })
  fake.respond('terminal.read', { lines: ['Can I push?', '1. Yes', '2. No'] })
  // the poll at +10 000 starts a read for 'blocked'; a watch during it re-derives the old text
  await fake.clock.advance(SNAPSHOT_POLL_MS - 300 + 50)
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  const restyled = messagePosts(fake).at(-1)?.message
  assert.equal(restyled?.text, 'Running the tests now.')
  assert.equal(restyled?.attention, true)
  await fake.clock.advance(300)
  const question = messagePosts(fake).at(-1)?.message
  assert.equal(question?.text, 'Can I push?')
  assert.equal(question?.observedAt, blockedSince)
  worker.dispose()
})

test('consent_required on a read: forgetting the reads wins over the retry gate', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a', state: 'working' }])
  fake.respond('agents.list', { agents: [sessionAgent('working')] })
  fake.fail('terminal.read', 'consent_required')
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(100)
  assert.equal(fake.countOf('terminal.read'), 1)
  fake.respond('terminal.read', { lines: ['after consent'] })
  await worker.snapshot('p')
  await worker.watch('p', watchInput(['a']))
  await fake.clock.advance(MESSAGE_POST_DEBOUNCE_MS)
  assert.equal(fake.countOf('terminal.read'), 2, 'read again at once, not after TERMINAL_READ_MIN_INTERVAL_MS')
  assert.equal(messagePosts(fake).at(-1)?.message?.text, 'after consent')
  worker.dispose()
})

function talkWorld() {
  const fake = new FakeHost()
  fake.respond('project.list', {
    projects: ['a', 'b'].map((id) => ({ id, name: `name-${id}`, kind: 'git', hostId: null, path: `/secret/${id}` })),
    truncated: false
  })
  fake.respond('workspace.list', {
    workspaces: ['a', 'b'].map((p) => ({
      id: `w${p}`,
      name: `w${p}`,
      projectId: p,
      hostId: null,
      path: `/secret/w${p}`,
      status: { state: 'inactive', unread: false, lastActivityAt: null }
    })),
    truncated: false,
    statusTruncated: false
  })
  fake.respond('agents.list', () => ({ agents: [] }))
  const worker = createCanvasWorker({ ...fake.deps, talkHooks: true })
  return { fake, worker }
}

test('hook talk: a send then a receive posts canvas.talk with sender and receiver', async () => {
  const { fake, worker } = talkWorld()
  const snap = await worker.snapshot('p')
  assert.equal(snap.features.talkSource, 'hook')
  await worker.watch('p', watchInput([]))
  // The receiver's terminal maps to project b through its status event.
  worker.onEvent('agent.status.changed', { workspaceListId: 'wb', terminalId: 'tB', state: 'working' })
  worker.onEvent('agent.status.changed', { workspaceListId: 'wa', terminalId: 'tA', state: 'working' })
  worker.onHook('agent.tool.before', {
    agent: 'claude',
    workspaceId: null,
    terminalId: 'tA',
    tool: 'Bash',
    input: { command: 'orca orchestration send --to term_b "review please"' }
  })
  worker.onHook('agent.prompt.before', {
    agent: 'claude',
    terminalId: 'tB',
    prompt: 'review please',
    inputKind: 'orchestration'
  })
  await fake.clock.advance(EVENT_DEBOUNCE_MS)
  const talks = fake.postsOf('canvas.talk')
  assert.equal(talks.length, 1)
  assert.deepEqual(talks[0].from, key('a'))
  assert.deepEqual(talks[0].to, key('b'))
  assert.equal(talks[0].text, 'review please')
  worker.dispose()
})

test('hook talk: nothing is copied or posted without a lease, or with talk turned off', async () => {
  const { fake, worker } = talkWorld()
  await worker.snapshot('p')
  // No watch → no lease.
  worker.onHook('agent.prompt.before', { agent: null, terminalId: 'tB', prompt: 'x', inputKind: 'orchestration' })
  await fake.clock.advance(EVENT_DEBOUNCE_MS)
  assert.equal(fake.postsOf('canvas.talk').length, 0)

  fake.settings = { talkAnimation: false }
  worker.onSettingsChanged()
  await worker.watch('p', watchInput([]))
  worker.onEvent('agent.status.changed', { workspaceListId: 'wb', terminalId: 'tB', state: 'working' })
  worker.onHook('agent.prompt.before', { agent: null, terminalId: 'tB', prompt: 'x', inputKind: 'orchestration' })
  await fake.clock.advance(EVENT_DEBOUNCE_MS)
  assert.equal(fake.postsOf('canvas.talk').length, 0)
  worker.dispose()
})

test('without hooks the talk source stays none and onHook does nothing', async () => {
  const { fake, worker } = world(['a'], [{ id: 'wa', project: 'a' }])
  assert.equal((await worker.snapshot('p')).features.talkSource, 'none')
  worker.onHook('agent.prompt.before', { agent: null, terminalId: 't', prompt: 'x', inputKind: 'orchestration' })
  await fake.clock.advance(EVENT_DEBOUNCE_MS)
  assert.equal(fake.postsOf('canvas.talk').length, 0)
  worker.dispose()
})

test('hook talk: a SendMessage maps the session name to a project by its folder', async () => {
  const { fake, worker } = talkWorld()
  await worker.snapshot('p')
  await worker.watch('p', watchInput([]))
  worker.onEvent('agent.status.changed', { workspaceListId: 'wa', terminalId: 'tA', state: 'working' })
  const sendTo = (to: string) =>
    worker.onHook('agent.tool.before', {
      agent: 'claude',
      workspaceId: null,
      terminalId: 'tA',
      tool: 'SendMessage',
      input: { to, message: 'private' }
    })
  sendTo('wb-32') // a workspace folder (/secret/wb)
  sendTo('b-0d') // the project folder (/secret/b)
  sendTo('elsewhere-1f') // no project
  await fake.clock.advance(EVENT_DEBOUNCE_MS)
  const talks = fake.postsOf('canvas.talk')
  assert.equal(talks.length, 2)
  for (const talk of talks) {
    assert.deepEqual(talk.from, key('a'))
    assert.deepEqual(talk.to, key('b'))
    assert.equal(talk.text, '')
  }
  worker.dispose()
})
