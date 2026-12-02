import { assert, test } from 'orca/testing'
import { errorCode } from './errors'
import { createScheduler, type Priority } from './scheduler'
import { FakeClock, flush } from './testing/fake'

function deferred<T = void>() {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>((res) => (resolve = res))
  return { promise, resolve }
}

const limits = {
  agents: { limit: 3, windowMs: 10_000, concurrency: 2 },
  terminal: { limit: 2, windowMs: 10_000, concurrency: 1 }
}

test('concurrency caps running jobs; the rest wait, none are dropped', async () => {
  const clock = new FakeClock()
  const s = createScheduler(clock, limits)
  const gates = [deferred(), deferred(), deferred()]
  const done: number[] = []
  gates.forEach((g, i) => {
    void s.enqueue({ lane: 'agents', id: `w${i}`, priority: 3, run: () => g.promise }).then(() => done.push(i))
  })
  assert.equal(s.started('agents'), 2)
  assert.equal(s.queued('agents'), 1)
  gates[0].resolve()
  await flush()
  assert.equal(s.started('agents'), 3)
  gates[1].resolve()
  gates[2].resolve()
  await flush()
  assert.deepEqual(done.sort(), [0, 1, 2])
})

test('the window budget delays starts until the oldest start leaves it', async () => {
  const clock = new FakeClock()
  const waits: number[] = []
  const s = createScheduler(clock, limits, (_lane, queued) => waits.push(queued))
  const results: string[] = []
  for (const id of ['a', 'b', 'c']) {
    void s.enqueue({ lane: 'terminal', id, priority: 3, run: async () => id }).then((v) => results.push(v))
  }
  await flush()
  assert.deepEqual(results, ['a', 'b'])
  assert.equal(s.queued('terminal'), 1)
  assert.deepEqual(waits, [1])
  await clock.advance(9_999)
  assert.deepEqual(results, ['a', 'b'])
  await clock.advance(1)
  assert.deepEqual(results, ['a', 'b', 'c'])
})

test('priority first, then FIFO', async () => {
  const clock = new FakeClock()
  const s = createScheduler(clock, { ...limits, agents: { limit: 100, windowMs: 10_000, concurrency: 1 } })
  const gate = deferred()
  const order: string[] = []
  void s.enqueue({ lane: 'agents', id: 'blocker', priority: 3, run: () => gate.promise })
  const add = (id: string, priority: Priority) =>
    void s.enqueue({ lane: 'agents', id, priority, run: async () => void order.push(id) })
  add('other1', 3)
  add('working', 1)
  add('other2', 3)
  add('attention', 0)
  add('hover', 2)
  gate.resolve()
  await flush()
  assert.deepEqual(order, ['attention', 'working', 'hover', 'other1', 'other2'])
})

test('a duplicate id shares the promise and raises its priority', async () => {
  const clock = new FakeClock()
  const s = createScheduler(clock, { ...limits, agents: { limit: 100, windowMs: 10_000, concurrency: 1 } })
  const gate = deferred()
  const order: string[] = []
  void s.enqueue({ lane: 'agents', id: 'blocker', priority: 0, run: () => gate.promise })
  let runs = 0
  const first = s.enqueue({ lane: 'agents', id: 'x', priority: 3, run: async () => void (runs++, order.push('x')) })
  void s.enqueue({ lane: 'agents', id: 'y', priority: 2, run: async () => void order.push('y') })
  const second = s.enqueue({ lane: 'agents', id: 'x', priority: 1, run: async () => void (runs++, order.push('x')) })
  assert.equal(first, second)
  // a running job with the same id is shared too
  const third = s.enqueue({ lane: 'agents', id: 'blocker', priority: 3, run: async () => undefined })
  gate.resolve()
  await Promise.all([first, third])
  await flush()
  assert.equal(runs, 1)
  assert.deepEqual(order, ['x', 'y'])
})

test('clear rejects queued jobs with cancelled; running jobs finish', async () => {
  const clock = new FakeClock()
  const s = createScheduler(clock, limits)
  const gate = deferred<string>()
  const running = s.enqueue({ lane: 'terminal', id: 'a', priority: 0, run: () => gate.promise })
  const queued = s.enqueue({ lane: 'terminal', id: 'b', priority: 0, run: async () => 'b' })
  const other = s.enqueue({ lane: 'agents', id: 'c', priority: 0, run: () => new Promise(() => {}) })
  void other
  s.clear('terminal')
  let code: string | null = null
  await queued.catch((e) => (code = errorCode(e)))
  assert.equal(code, 'cancelled')
  gate.resolve('a')
  assert.equal(await running, 'a')
  assert.equal(s.started('agents'), 1)
  s.dispose()
  let afterDispose: string | null = null
  await s.enqueue({ lane: 'agents', id: 'd', priority: 0, run: async () => 'd' }).catch((e) => (afterDispose = errorCode(e)))
  assert.equal(afterDispose, 'cancelled')
})

test('aging: a job that waited serves ahead of a steady stream of more urgent ones', async () => {
  const clock = new FakeClock()
  const s = createScheduler(clock, { ...limits, agents: { limit: 2, windowMs: 10_000, concurrency: 2 } })
  const served: string[] = []
  const add = (id: string, priority: Priority) =>
    void s.enqueue({ lane: 'agents', id, priority, run: async () => void served.push(id) }).catch(() => {})
  add('idle', 3)
  // every window, more working jobs than the budget arrive
  for (let window = 0; window < 6 && !served.includes('idle'); window++) {
    for (let i = 0; i < 3; i++) add(`w${window}-${i}`, 1)
    await clock.advance(10_000)
  }
  assert.ok(served.includes('idle'), served.join(','))
  s.dispose()
})
