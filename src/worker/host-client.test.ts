import { assert, test } from 'orca/testing'
import { HOST_CALL_TIMEOUT_MS, RATE_LIMIT_NOTICE_AFTER, RETRY_MAX, SNAPSHOT_POLL_MS, WATCH_RENEW_MS } from '../constants'
import { createCanvasWorker } from './core'
import { errorCode } from './errors'
import { createHostClient } from './host-client'
import { ALL_GRANTS, FakeHost } from './testing/fake'

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise
    return null
  } catch (error) {
    return errorCode(error)
  }
}

test('a missing grant turns its feature off without a call', async () => {
  const fake = new FakeHost({ granted: ALL_GRANTS.filter((g) => g !== 'terminal:read') })
  const host = createHostClient(fake.deps)
  assert.equal(host.enabled('terminal'), false)
  assert.equal(host.enabled('projects'), true)
  assert.equal(await codeOf(host.call('terminal.read', { terminalId: 't' }, { retry: false })), 'capability_denied')
  assert.equal(fake.countOf('terminal.read'), 0)
})

test('agents needs host API minor 10 and a missing method turns its feature off', () => {
  const old = createHostClient(new FakeHost({ api: { major: 1, minor: 9 } }).deps)
  assert.equal(old.enabled('agents'), false)
  const noToggle = createHostClient(new FakeHost({ methods: ['project.list', 'workspace.list'] }).deps)
  assert.equal(noToggle.enabled('leftSidebar'), false)
  assert.equal(noToggle.enabled('open'), false)
  assert.equal(noToggle.enabled('workspaces'), true)
})

test('capability_denied is never called again', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  fake.fail('terminal.read', 'capability_denied')
  assert.equal(await codeOf(host.call('terminal.read', { terminalId: 't' }, { retry: true })), 'capability_denied')
  assert.equal(await codeOf(host.call('terminal.read', { terminalId: 't' }, { retry: true })), 'capability_denied')
  assert.equal(fake.countOf('terminal.read'), 1)
  assert.equal(host.enabled('terminal'), false)
  assert.equal(fake.logs.filter((l) => l === 'feature.off name=terminal code=capability_denied').length, 1)
})

test('rate_limited pauses the method for retryAfterMs', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  fake.fail('project.list', 'rate_limited', 3000)
  const t0 = fake.clock.now()
  assert.equal(await codeOf(host.call('project.list', {}, { retry: true })), 'rate_limited')
  assert.equal(host.pausedUntil('project.list'), t0 + 3000)
  fake.respond('project.list', { projects: [] })
  await fake.clock.advance(2999)
  assert.equal(await codeOf(host.call('project.list', {}, { retry: true })), 'rate_limited')
  assert.equal(fake.countOf('project.list'), 1)
  // another method is not paused
  assert.equal(await codeOf(host.call('workspace.list', {}, { retry: false })), null)
  await fake.clock.advance(1)
  assert.equal(await codeOf(host.call('project.list', {}, { retry: true })), null)
  assert.equal(fake.countOf('project.list'), 2)
  assert.ok(fake.logs.includes('call.rate method=project.list retryAfterMs=3000 streak=1'))
})

test('unavailable retries at most RETRY_MAX times', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  fake.fail('project.list', 'unavailable')
  const result = codeOf(host.call('project.list', {}, { retry: true }))
  await fake.clock.advance(120_000)
  assert.equal(await result, 'unavailable')
  assert.equal(fake.countOf('project.list'), RETRY_MAX + 1)

  const before = fake.countOf('workspace.open')
  fake.fail('workspace.open', 'unavailable')
  const open = codeOf(host.call('workspace.open', { workspaceId: 'w' }, { retry: false }))
  await fake.clock.advance(120_000)
  assert.equal(await open, 'unavailable')
  assert.equal(fake.countOf('workspace.open') - before, 1)
})

test('three rate limits in a row post delayed, the next success posts recovered', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  const notices: string[] = []
  host.onNotice((kind) => notices.push(kind))
  fake.fail('project.list', 'rate_limited', 100)
  for (let i = 0; i < RATE_LIMIT_NOTICE_AFTER; i++) {
    await codeOf(host.call('project.list', {}, { retry: false }))
    await fake.clock.advance(100)
  }
  assert.deepEqual(notices, ['delayed'])
  fake.respond('project.list', { projects: [] })
  await host.call('project.list', {}, { retry: false })
  assert.deepEqual(notices, ['delayed', 'recovered'])
  await host.call('project.list', {}, { retry: false })
  assert.deepEqual(notices, ['delayed', 'recovered'])
})

test('identical in-flight calls share one host call', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  let release: (value: unknown) => void = () => {}
  fake.respond('agents.list', () => new Promise((resolve) => (release = resolve)))
  const a = host.call('agents.list', { workspaceId: 'w1' }, { retry: false })
  const b = host.call('agents.list', { workspaceId: 'w1' }, { retry: false })
  const c = host.call('agents.list', { workspaceId: 'w2' }, { retry: false })
  assert.equal(a, b)
  assert.notEqual(a, c)
  assert.equal(fake.countOf('agents.list'), 2)
  release({ agents: [] })
})

test('a slow call times out without blocking another method', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  fake.respond('terminal.read', () => new Promise(() => {}))
  const slow = codeOf(host.call('terminal.read', { terminalId: 't' }, { retry: false }))
  assert.equal(await codeOf(host.call('workspace.list', {}, { retry: false })), null)
  await fake.clock.advance(HOST_CALL_TIMEOUT_MS)
  assert.equal(await slow, 'timeout')
  assert.ok(fake.logs.some((l) => l.startsWith('call.fail method=terminal.read code=timeout ')))
  // a timeout is not a feature failure
  assert.equal(host.enabled('terminal'), true)
})

test('consent_required is remembered until a success', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  fake.fail('project.list', 'consent_required')
  assert.equal(await codeOf(host.call('project.list', {}, { retry: true })), 'consent_required')
  assert.equal(host.consentBlocked(), true)
  assert.equal(fake.countOf('project.list'), 1)
  fake.respond('project.list', { projects: [] })
  await host.call('project.list', {}, { retry: true })
  assert.equal(host.consentBlocked(), false)
})

test('consent_required stops periodic reads', async () => {
  const fake = new FakeHost()
  const worker = createCanvasWorker(fake.deps)
  await worker.snapshot('p')
  await worker.watch('p', { messageKeys: [], hoverKey: null })
  fake.fail('project.list', 'consent_required')
  await fake.clock.advance(SNAPSHOT_POLL_MS)
  const blocked = fake.calls.length
  for (let i = 0; i < 3; i++) {
    await fake.clock.advance(WATCH_RENEW_MS)
    await worker.watch('p', { messageKeys: [], hoverKey: null })
    worker.onEvent('agent.status.changed', { workspaceId: 'w', state: 'waiting' })
  }
  assert.equal(fake.calls.length, blocked, 'nothing periodic while consent is missing')
  let code: string | null = null
  await worker.snapshot('p').catch((e) => (code = errorCode(e)))
  assert.equal(code, 'consent_required')
  // a successful panel request resumes polling
  fake.respond('project.list', { projects: [] })
  await worker.snapshot('p')
  const resumed = fake.countOf('project.list')
  await fake.clock.advance(SNAPSHOT_POLL_MS)
  assert.equal(fake.countOf('project.list'), resumed + 1)
  worker.dispose()
})

test('I3: the rate-limit streak is per method; another method succeeding does not reset it', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  const notices: string[] = []
  host.onNotice((kind) => notices.push(kind))
  fake.fail('terminal.read', 'rate_limited', 100)
  for (let i = 0; i < RATE_LIMIT_NOTICE_AFTER; i++) {
    await codeOf(host.call('terminal.read', { terminalId: 't' }, { retry: false }))
    await host.call('project.list', {}, { retry: false })
    await fake.clock.advance(100)
  }
  assert.deepEqual(notices, ['delayed'])
  assert.ok(fake.logs.includes(`call.rate method=terminal.read retryAfterMs=100 streak=${RATE_LIMIT_NOTICE_AFTER}`))
  fake.respond('terminal.read', { lines: [] })
  await host.call('terminal.read', { terminalId: 't' }, { retry: false })
  assert.deepEqual(notices, ['delayed', 'recovered'])
})

test('I2: a feature turned off by a call answers later calls with that code', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  fake.fail('workspace.open', 'not_permitted')
  assert.equal(await codeOf(host.call('workspace.open', { workspaceId: 'w' }, { retry: false })), 'not_permitted')
  assert.equal(await codeOf(host.call('workspace.open', { workspaceId: 'w' }, { retry: false })), 'not_permitted')
  assert.equal(fake.countOf('workspace.open'), 1)
})

test('W4: dispose rejects pending backoff waits and live calls with cancelled and leaves no timer', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  fake.fail('project.list', 'unavailable')
  const backoff = codeOf(host.call('project.list', {}, { retry: true }))
  fake.respond('terminal.read', () => new Promise(() => {}))
  const live = codeOf(host.call('terminal.read', { terminalId: 't' }, { retry: false }))
  await fake.clock.advance(10)
  host.dispose()
  assert.equal(await backoff, 'cancelled')
  assert.equal(await live, 'cancelled')
  assert.equal(fake.clock.pending(), 0)
  assert.equal(await codeOf(host.call('project.list', {}, { retry: false })), 'cancelled')
})

test('a method turned off no longer holds recovered back', async () => {
  const fake = new FakeHost()
  const host = createHostClient(fake.deps)
  const notices: string[] = []
  host.onNotice((kind) => notices.push(kind))
  fake.fail('terminal.read', 'rate_limited', 100)
  for (let i = 0; i < RATE_LIMIT_NOTICE_AFTER; i++) {
    await codeOf(host.call('terminal.read', { terminalId: 't' }, { retry: false }))
    await fake.clock.advance(100)
  }
  assert.deepEqual(notices, ['delayed'])
  fake.fail('terminal.read', 'capability_denied')
  await codeOf(host.call('terminal.read', { terminalId: 't' }, { retry: false }))
  assert.equal(host.enabled('terminal'), false)
  await host.call('project.list', {}, { retry: false })
  assert.deepEqual(notices, ['delayed', 'recovered'])
})
