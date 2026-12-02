import { assert, test } from 'orca/testing'
import { WATCH_LEASE_MS } from '../constants'
import { keyString } from '../shared/canvas-model'
import { createLease } from './lease'

const a = { hostId: 'local', projectId: 'a' }
const b = { hostId: 'ssh:box', projectId: 'b' }

test('a lease is active until WATCH_LEASE_MS after the last renewal', () => {
  const lease = createLease()
  assert.equal(lease.active(0), false)
  assert.equal(lease.expiresAt(0), null)
  assert.equal(lease.renew('p1', { messageKeys: [], hoverKey: null }, 1000), 1000 + WATCH_LEASE_MS)
  assert.equal(lease.active(1000 + WATCH_LEASE_MS - 1), true)
  assert.equal(lease.active(1000 + WATCH_LEASE_MS), false)
})

test('two panels: the latest expiry wins and keys are the union, hover from any panel', () => {
  const lease = createLease()
  lease.renew('p1', { messageKeys: [a], hoverKey: null }, 0)
  lease.renew('p2', { messageKeys: [a, b], hoverKey: a }, 10_000)
  assert.equal(lease.expiresAt(0), 10_000 + WATCH_LEASE_MS)
  const keys = lease.messageKeys(1)
  assert.deepEqual([...keys.keys()].sort(), [keyString(a), keyString(b)].sort())
  assert.equal(keys.get(keyString(a))?.hover, true)
  assert.equal(keys.get(keyString(b))?.hover, false)
  // p1 expires; p2's keys remain
  const later = lease.messageKeys(WATCH_LEASE_MS + 1)
  assert.equal(later.size, 2)
  assert.equal(lease.messageKeys(10_000 + WATCH_LEASE_MS).size, 0)
})

test('a hover key outside messageKeys does not add a key', () => {
  const lease = createLease()
  lease.renew('p1', { messageKeys: [], hoverKey: a }, 0)
  assert.equal(lease.messageKeys(1).size, 0)
})
