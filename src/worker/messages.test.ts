import { assert, test } from 'orca/testing'
import type { RepAgent } from './fold'
import type { AgentRow } from './host-types'
import { candidateFor, createMessageStore, type MessageCandidate } from './messages'

function rep(extra: Partial<AgentRow> = {}): RepAgent {
  return {
    workspaceId: 'w',
    agent: { terminalId: 't', agent: 'claude', title: 'Title', taskTitle: 'Task', state: 'working', stateStartedAt: 500, ...extra }
  }
}
function candidate(text: string, firstSeenAt: number, extra: Partial<MessageCandidate> = {}): MessageCandidate {
  return { agent: 'claude', text, source: 'terminal', attention: false, firstSeenAt, stateKey: 's1', now: 9999, ...extra }
}

test('the same text keeps observedAt', () => {
  const store = createMessageStore()
  assert.equal(store.set('k', candidate('hello', 100)), true)
  assert.equal(store.get('k')?.observedAt, 100)
  assert.equal(store.set('k', candidate('hello', 900)), false)
  assert.equal(store.get('k')?.observedAt, 100)
  assert.equal(store.set('k', candidate('hello', 900, { attention: true })), true)
  assert.equal(store.get('k')?.observedAt, 100)
  // a new state: its first text takes the state's start
  assert.equal(store.set('k', candidate('bye', 900, { stateKey: 's2' })), true)
  assert.equal(store.get('k')?.observedAt, 900)
  assert.equal(store.set('k', null), true)
  assert.equal(store.set('k', null), false)
  assert.equal(store.get('k'), undefined)
})

test('prune removes keys outside the keep set', () => {
  const store = createMessageStore()
  store.set('a', candidate('x', 1))
  store.set('b', candidate('y', 1))
  assert.deepEqual(store.prune(new Set(['a'])), ['b'])
  assert.deepEqual(store.all().map((m) => m.key), ['a'])
})

test('falls back to task title, then title', () => {
  assert.equal(candidateFor(rep(), 'parsed text', null, 9)?.source, 'terminal')
  assert.equal(candidateFor(rep(), 'parsed text', null, 9)?.text, 'parsed text')
  const task = candidateFor(rep(), null, null, 9)
  assert.equal(task?.source, 'task')
  assert.equal(task?.text, 'Task')
  const title = candidateFor(rep({ taskTitle: '  \u001b[1m ' }), null, null, 9)
  assert.equal(title?.source, 'title')
  assert.equal(title?.text, 'Title')
  assert.equal(candidateFor(rep({ taskTitle: null, title: null }), null, null, 9), null)
})

test('firstSeenAt: stateStartedAt, else lastActivityAt, else now; attention for blocked and waiting', () => {
  assert.equal(candidateFor(rep(), 'x', 300, 9)?.firstSeenAt, 500)
  assert.equal(candidateFor(rep({ stateStartedAt: 0 }), 'x', 300, 9)?.firstSeenAt, 300)
  assert.equal(candidateFor(rep({ stateStartedAt: 0 }), 'x', null, 9)?.firstSeenAt, 9)
  assert.equal(candidateFor(rep({ state: 'waiting' }), 'x', null, 9)?.attention, true)
  assert.equal(candidateFor(rep({ state: 'blocked' }), 'x', null, 9)?.attention, true)
  assert.equal(candidateFor(rep({ state: 'done' }), 'x', null, 9)?.attention, false)
})

test('W7: the first text of a state keeps stateStartedAt; a later change in the same state uses now', () => {
  const store = createMessageStore()
  const first = candidateFor(rep(), 'one', null, 1000)
  assert.ok(first)
  store.set('k', first)
  assert.equal(store.get('k')?.observedAt, 500)
  store.set('k', candidateFor(rep(), 'two', null, 2000))
  assert.equal(store.get('k')?.observedAt, 2000)
  store.set('k', candidateFor(rep(), 'two', null, 3000))
  assert.equal(store.get('k')?.observedAt, 2000)
  // a new state (blocked since 2500): its first text gets the state's start again
  store.set('k', candidateFor(rep({ state: 'blocked', stateStartedAt: 2500 }), 'three', null, 4000))
  assert.equal(store.get('k')?.observedAt, 2500)
})

test('the agent name is sanitized and cut like titles', () => {
  assert.equal(candidateFor(rep({ agent: '\u001b[1mcla\u0007ude' }), 'x', null, 9)?.agent, 'claude')
  assert.equal(candidateFor(rep({ agent: '   ' }), 'x', null, 9)?.agent, null)
})
