// Agent-to-agent message playback (SRS §4.7, design §6.7). Pure state machine, driven by canvas.talk
// events from the worker's hook source (src/worker/hook-talk.ts) and drawn by canvas/talk.ts.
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
import { sameProject, type Point, type ProjectKey } from './canvas-model'

export type TalkPhase = 'idle' | 'travel' | 'arrived'
export type TalkCtx = {
  now: number
  /** talkAnimation && features.talkSource !== 'none' */
  enabled: boolean
  view: 'canvas' | 'list'
  panelVisible: boolean
  dragging: boolean
  /** drawn on the canvas: not hidden, not in a collapsed group */
  tileVisible(key: ProjectKey): boolean
}
export type TalkState = {
  phase: TalkPhase
  current: { event: TalkEvent; travel: boolean } | null
  /** flips on every start so the same CSS animation can restart */
  parity: 'A' | 'B'
  phaseEndsAt: number
  idleUntil: number
  queue: readonly TalkEvent[]
}
export const TALK_IDLE: TalkState = {
  phase: 'idle',
  current: null,
  parity: 'A',
  phaseEndsAt: 0,
  idleUntil: 0,
  queue: []
}
export type TalkInput = { type: 'event'; event: TalkEvent } | { type: 'tick' } | { type: 'reset' }

export function talkReduce(state: TalkState, input: TalkInput, ctx: TalkCtx): TalkState {
  // 1. Talk off, list view, hidden panel or reset: immediate idle, queue cleared.
  if (!ctx.enabled || ctx.view !== 'canvas' || !ctx.panelVisible || input.type === 'reset') {
    return { ...TALK_IDLE, parity: state.parity }
  }
  let s = state
  // 2. Queue, capped; the oldest is dropped.
  if (input.type === 'event') {
    const queue = [...s.queue, input.event]
    s = { ...s, queue: queue.length > TALK_QUEUE_MAX ? queue.slice(-TALK_QUEUE_MAX) : queue }
  }
  // 3. travel → arrived
  if (s.phase === 'travel' && ctx.now >= s.phaseEndsAt) {
    s = { ...s, phase: 'arrived', phaseEndsAt: s.phaseEndsAt + TALK_LINGER_MS }
  }
  // 4. arrived → idle
  if (s.phase === 'arrived' && ctx.now >= s.phaseEndsAt) {
    s = { ...s, phase: 'idle', current: null, idleUntil: ctx.now + TALK_MIN_GAP_MS }
  }
  // 5. idle → next playable event (events wait while dragging)
  if (s.phase === 'idle' && ctx.now >= s.idleUntil && !ctx.dragging && s.queue.length > 0) {
    const queue = [...s.queue]
    let next: TalkEvent | undefined
    while (queue.length > 0) {
      const candidate = queue.shift() as TalkEvent
      if (ctx.now - candidate.at > TALK_STALE_MS || !ctx.tileVisible(candidate.to)) continue
      next = candidate
      break
    }
    if (!next) return { ...s, queue }
    const travel = next.from !== null && !sameProject(next.from, next.to) && ctx.tileVisible(next.from)
    s = {
      phase: travel ? 'travel' : 'arrived',
      current: { event: next, travel },
      parity: s.parity === 'A' ? 'B' : 'A',
      phaseEndsAt: ctx.now + (travel ? TALK_TRAVEL_MS : TALK_LINGER_MS),
      idleUntil: s.idleUntil,
      queue
    }
  }
  return s
}

/** When the caller must send the next 'tick': phaseEndsAt, idleUntil while the queue is non-empty,
 *  or null. */
export function talkWakeAt(state: TalkState): number | null {
  if (state.phase !== 'idle') return state.phaseEndsAt
  return state.queue.length > 0 ? state.idleUntil : null
}

function fmt(n: number): string {
  return String(Math.round(n * 10) / 10)
}

/** Quadratic Bézier between two avatar centres; control = midpoint + normal *
 *  min(TALK_BOW_MAX, distance * TALK_BOW_RATIO + TALK_BOW_BASE), normal flipped to point up. */
export function talkCurve(from: Point, to: Point): { control: Point; path: string } {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  let nx = 0
  let ny = -1
  if (distance > 0) {
    nx = -dy / distance
    ny = dx / distance
    // Screen y grows downwards: "up" is a negative y component.
    if (ny > 0 || (ny === 0 && nx > 0)) {
      nx = -nx
      ny = -ny
    }
  }
  const bow = Math.min(TALK_BOW_MAX, distance * TALK_BOW_RATIO + TALK_BOW_BASE)
  const control = { x: (from.x + to.x) / 2 + nx * bow, y: (from.y + to.y) / 2 + ny * bow }
  const path = `M ${fmt(from.x)} ${fmt(from.y)} Q ${fmt(control.x)} ${fmt(control.y)} ${fmt(to.x)} ${fmt(to.y)}`
  return { control, path }
}
