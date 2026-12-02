import { assert, test } from 'orca/testing'
import {
  TALK_BOW_BASE,
  TALK_BOW_MAX,
  TALK_BOW_RATIO,
  TALK_LINGER_MS,
  TALK_MIN_GAP_MS,
  TALK_QUEUE_MAX,
  TALK_STALE_MS,
  TALK_TRAVEL_MS
} from '../constants'
import type { TalkEvent } from '../protocol'
import { keyString, type ProjectKey } from './canvas-model'
import { TALK_IDLE, talkCurve, talkReduce, talkWakeAt, type TalkCtx, type TalkState } from './talk-machine'

const k = (projectId: string): ProjectKey => ({ hostId: 'local', projectId })
let seq = 0
function ev(from: string | null, to: string, at: number): TalkEvent {
  seq += 1
  return { id: `e${seq}`, from: from === null ? null : k(from), to: k(to), text: 'hi', at, source: 'hook' }
}
function ctx(now: number, extra: Partial<TalkCtx> & { hidden?: string[] } = {}): TalkCtx {
  const hidden = new Set((extra.hidden ?? []).map((id) => keyString(k(id))))
  return {
    now,
    enabled: true,
    view: 'canvas',
    panelVisible: true,
    dragging: false,
    tileVisible: (key) => !hidden.has(keyString(key)),
    ...extra
  }
}
const tick = { type: 'tick' } as const

test('travel then arrived then idle with the mockup timings', () => {
  let s: TalkState = talkReduce(TALK_IDLE, { type: 'event', event: ev('a', 'b', 1000) }, ctx(1000))
  assert.equal(s.phase, 'travel')
  assert.equal(s.parity, 'B')
  assert.equal(s.current?.travel, true)
  assert.equal(talkWakeAt(s), 1000 + TALK_TRAVEL_MS)
  s = talkReduce(s, tick, ctx(1000 + TALK_TRAVEL_MS - 1))
  assert.equal(s.phase, 'travel')
  s = talkReduce(s, tick, ctx(1000 + TALK_TRAVEL_MS))
  assert.equal(s.phase, 'arrived')
  assert.equal(talkWakeAt(s), 1000 + TALK_TRAVEL_MS + TALK_LINGER_MS)
  s = talkReduce(s, tick, ctx(1000 + TALK_TRAVEL_MS + TALK_LINGER_MS))
  assert.equal(s.phase, 'idle')
  assert.equal(s.current, null)
  assert.equal(s.idleUntil, 1000 + TALK_TRAVEL_MS + TALK_LINGER_MS + TALK_MIN_GAP_MS)
  assert.equal(talkWakeAt(s), null)
})

test('unknown or hidden sender skips travel', () => {
  for (const event of [ev(null, 'b', 0), ev('a', 'b', 0), ev('b', 'b', 0)]) {
    const s = talkReduce(TALK_IDLE, { type: 'event', event }, ctx(0, { hidden: ['a'] }))
    assert.equal(s.phase, 'arrived')
    assert.equal(s.current?.travel, false)
    assert.equal(s.phaseEndsAt, TALK_LINGER_MS)
  }
})

test('hidden receiver is dropped', () => {
  const s = talkReduce(TALK_IDLE, { type: 'event', event: ev('a', 'b', 0) }, ctx(0, { hidden: ['b'] }))
  assert.equal(s.phase, 'idle')
  assert.equal(s.queue.length, 0)
})

test('queue is capped and stale events are dropped', () => {
  let s: TalkState = talkReduce(TALK_IDLE, { type: 'event', event: ev('a', 'b', 0) }, ctx(0))
  for (let i = 0; i < 10; i += 1) s = talkReduce(s, { type: 'event', event: ev('a', 'b', i) }, ctx(10))
  assert.equal(s.queue.length, TALK_QUEUE_MAX)
  assert.deepEqual(s.queue.map((e) => e.at), [5, 6, 7, 8, 9])

  let stale: TalkState = { ...TALK_IDLE, queue: [ev('a', 'b', 0), ev('a', 'b', 5000)] }
  stale = talkReduce(stale, tick, ctx(TALK_STALE_MS + 1))
  assert.equal(stale.current?.event.at, 5000)
  assert.equal(stale.queue.length, 0)
})

test('events wait while dragging', () => {
  let s = talkReduce(TALK_IDLE, { type: 'event', event: ev('a', 'b', 0) }, ctx(0, { dragging: true }))
  assert.equal(s.phase, 'idle')
  assert.equal(s.queue.length, 1)
  s = talkReduce(s, tick, ctx(100))
  assert.equal(s.phase, 'travel')
})

test('disabled, list view or hidden panel resets at once', () => {
  const busy = talkReduce(
    { ...TALK_IDLE, queue: [ev('a', 'c', 0)] },
    { type: 'event', event: ev('a', 'b', 0) },
    ctx(0)
  )
  assert.equal(busy.phase, 'travel')
  for (const extra of [{ enabled: false }, { view: 'list' as const }, { panelVisible: false }]) {
    const s = talkReduce(busy, tick, ctx(1, extra))
    assert.deepEqual(s, { ...TALK_IDLE, parity: busy.parity })
  }
  assert.deepEqual(talkReduce(busy, { type: 'reset' }, ctx(1)), { ...TALK_IDLE, parity: busy.parity })
})

test('talkCurve bows upward and caps at TALK_BOW_MAX', () => {
  const short = talkCurve({ x: 0, y: 100 }, { x: 100, y: 100 })
  assert.equal(short.control.x, 50)
  assert.equal(short.control.y, 100 - (100 * TALK_BOW_RATIO + TALK_BOW_BASE))
  assert.equal(short.path, `M 0 100 Q 50 ${100 - (100 * TALK_BOW_RATIO + TALK_BOW_BASE)} 100 100`)
  // Right to left still bows up.
  assert.ok(talkCurve({ x: 100, y: 100 }, { x: 0, y: 100 }).control.y < 100)
  const long = talkCurve({ x: 0, y: 500 }, { x: 2000, y: 500 })
  assert.equal(long.control.y, 500 - TALK_BOW_MAX)
  // Vertical: the normal is horizontal; it never points down.
  const vertical = talkCurve({ x: 0, y: 0 }, { x: 0, y: 300 })
  assert.equal(vertical.control.y, 150)
})
