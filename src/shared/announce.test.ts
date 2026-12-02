import { assert, test } from 'orca/testing'
import { ANNOUNCE_MIN_GAP_MS } from '../constants'
import { ANNOUNCE_IDLE, announceReduce, announceWakeAt, type AnnounceGate } from './announce'

test('five offers in a second emit once, then the latest after the gap', () => {
  let gate: AnnounceGate = ANNOUNCE_IDLE
  const emitted: string[] = []
  for (let i = 0; i < 5; i += 1) {
    const out = announceReduce(gate, { type: 'offer', text: `p${i} needs you` }, 1000 + i * 200)
    gate = out.gate
    if (out.emit) emitted.push(out.emit)
  }
  assert.deepEqual(emitted, ['p0 needs you'])
  assert.equal(announceWakeAt(gate), 1000 + ANNOUNCE_MIN_GAP_MS)

  const early = announceReduce(gate, { type: 'tick' }, 1000 + ANNOUNCE_MIN_GAP_MS - 1)
  assert.equal(early.emit, null)
  const due = announceReduce(early.gate, { type: 'tick' }, 1000 + ANNOUNCE_MIN_GAP_MS)
  assert.equal(due.emit, 'p4 needs you')
  assert.equal(announceWakeAt(due.gate), null)
  assert.equal(announceReduce(due.gate, { type: 'tick' }, 99_999).emit, null)
})
